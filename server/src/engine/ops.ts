import {
  compile,
  isIsoLike,
  parseDate,
  toNum,
  type AggregateConfig,
  type AggregateFn,
  type CompiledExpr,
  type DedupeConfig,
  type FilterConfig,
  type JoinConfig,
  type MapConfig,
  type Row,
  type SortConfig,
} from '@conflux/shared';
import type { LineageTracker, Tag } from './lineage.ts';

export const MAX_JOIN_ROWS = 500_000;

/** Thrown for problems that fail the whole node (bad config, compile errors). */
export class NodeFailure extends Error {}

/** Collects row-level problems that must not abort a node. */
export class RowErrors {
  count = 0;
  first?: string;
  readonly samples: string[] = [];

  add(message: string, rowIndex?: number): void {
    this.count++;
    this.first ??= message;
    if (this.samples.length < 5) this.samples.push(rowIndex === undefined ? message : `Row ${rowIndex + 1}: ${message}`);
  }
}

export interface OpContext {
  lineage: LineageTracker;
  errors: RowErrors;
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface Compiled {
  label: string;
  expr: CompiledExpr;
}

export function compileExpr(label: string, src: unknown): Compiled {
  if (typeof src !== 'string' || src.trim() === '') throw new NodeFailure(`${label}: expression is empty`);
  try {
    return { label, expr: compile(src) };
  } catch (e) {
    const pos = (e as { pos?: unknown }).pos;
    throw new NodeFailure(`${label}: ${errorMessage(e)}${positionSuffix(errorMessage(e), pos)}`);
  }
}

const FAILED = Symbol('failed');

function tryEval(c: Compiled, row: Row, errors: RowErrors, rowIndex: number): unknown {
  try {
    const v = c.expr.evaluate(row);
    return v === undefined ? null : v;
  } catch (e) {
    errors.add(`${c.label}: ${errorMessage(e)}`, rowIndex);
    return FAILED;
  }
}

function evalOrNull(c: Compiled, row: Row, errors: RowErrors, rowIndex: number): unknown {
  const v = tryEval(c, row, errors, rowIndex);
  return v === FAILED ? null : v;
}

// ───────────── value helpers ─────────────

function keyPart(v: unknown): string {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
  if (typeof v === 'object' && v !== null) return JSON.stringify(v);
  return String(v);
}

function toNumeric(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Where a value sits in the total order used for sorting: numbers (and numeric strings) first,
 * then dates, then text, then everything else. Within a class the order matches the expression
 * language's comparison operators, so `sort`, `dedupe` and `min`/`max` agree with `<` and `>`.
 */
function sortKey(v: unknown): [0 | 1, number] | [2 | 3, string] {
  if (v instanceof Date || isIsoLike(v)) {
    const d = parseDate(v);
    if (d !== null) return [1, d.getTime()];
  } else if (typeof v !== 'object') {
    const n = toNum(v);
    if (n !== null) return [0, n];
  }
  return typeof v === 'string' ? [2, v] : [3, keyPart(v)];
}

/** Orders two non-null values consistently (a total order, so mixed columns still sort deterministically). */
export function compareValues(a: unknown, b: unknown): number {
  const ka = sortKey(a);
  const kb = sortKey(b);
  if (ka[0] !== kb[0]) return ka[0] - kb[0];
  const x: number | string = ka[1];
  const y: number | string = kb[1];
  return x < y ? -1 : x > y ? 1 : 0;
}

function compareNullsLast(a: unknown, b: unknown, dir: 1 | -1): number {
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an || bn) return an && bn ? 0 : an ? 1 : -1;
  return dir * compareValues(a, b);
}

// ───────────── filter ─────────────

export function filterOp(rows: Row[], config: FilterConfig, ctx: OpContext): Row[] {
  const expr = compileExpr('Filter expression', config.expression);
  const out: Row[] = [];
  for (let i = 0; i < rows.length; i++) {
    const v = tryEval(expr, rows[i], ctx.errors, i);
    if (v !== FAILED && v) out.push(rows[i]);
  }
  return out;
}

// ───────────── map ─────────────

export function mapOp(rows: Row[], config: MapConfig, ctx: OpContext): Row[] {
  const fields = (config.fields ?? []).map((f) => {
    if (!f.name || !f.name.trim()) throw new NodeFailure('A mapped field has no name');
    return { name: f.name, compiled: compileExpr(`Field "${f.name}"`, f.expression) };
  });
  const replace = config.mode === 'replace';
  const drop = replace ? [] : (config.drop ?? []);
  const out: Row[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    // Evaluating against the row-in-progress lets later fields see earlier ones.
    const scope: Row = { ...row };
    const result: Row = replace ? {} : scope;
    for (const f of fields) {
      const v = evalOrNull(f.compiled, scope, ctx.errors, i);
      scope[f.name] = v;
      if (replace) result[f.name] = v;
    }
    for (const d of drop) delete result[d];
    out[i] = ctx.lineage.tag(result, ctx.lineage.get(row));
  }
  return out;
}

// ───────────── join ─────────────

function columnsOf(rows: Row[]): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < rows.length && i < 200; i++) for (const k of Object.keys(rows[i])) seen.add(k);
  return [...seen];
}

export function joinOp(left: Row[], right: Row[], config: JoinConfig, ctx: OpContext): Row[] {
  const leftKey = compileExpr('Left key', config.leftKey);
  const rightKey = compileExpr('Right key', config.rightKey);
  const type = config.type ?? 'inner';
  const prefix = config.rightPrefix ?? '';
  const { lineage, errors } = ctx;

  const keyOf = (c: Compiled, row: Row, i: number): string | null => {
    const v = evalOrNull(c, row, errors, i);
    return v === null ? null : keyPart(v);
  };

  const index = new Map<string, number[]>();
  for (let i = 0; i < right.length; i++) {
    const k = keyOf(rightKey, right[i], i);
    if (k === null) continue;
    const bucket = index.get(k);
    if (bucket) bucket.push(i);
    else index.set(k, [i]);
  }

  const withPrefix = (row: Row): Row => {
    if (!prefix) return row;
    const o: Row = {};
    for (const k of Object.keys(row)) o[prefix + k] = row[k];
    return o;
  };
  // Unmatched rows get explicit nulls so every output row has the same columns.
  const leftNulls = Object.fromEntries(columnsOf(left).map((c) => [c, null]));
  const rightNulls = Object.fromEntries(columnsOf(right).map((c) => [prefix + c, null]));

  const out: Row[] = [];
  const emit = (row: Row, tag: Tag) => {
    if (out.length >= MAX_JOIN_ROWS) {
      throw new NodeFailure(
        `Join would produce more than ${MAX_JOIN_ROWS.toLocaleString('en-US')} rows (${left.length.toLocaleString('en-US')} left × ${right.length.toLocaleString('en-US')} right). ` +
          'The join keys are probably not unique enough — check the key expressions or dedupe/aggregate one side first.',
      );
    }
    out.push(lineage.tag(row, tag));
  };

  const matchedRight = type === 'full' ? new Uint8Array(right.length) : null;
  for (let i = 0; i < left.length; i++) {
    const l = left[i];
    const k = keyOf(leftKey, l, i);
    const matches = k === null ? undefined : index.get(k);
    if (matches) {
      for (const ri of matches) {
        if (matchedRight) matchedRight[ri] = 1;
        emit({ ...l, ...withPrefix(right[ri]) }, lineage.merge(lineage.get(l), lineage.get(right[ri])));
      }
    } else if (type !== 'inner') {
      // Left values win over the null padding when names clash.
      emit({ ...rightNulls, ...l }, lineage.get(l));
    }
  }
  if (matchedRight) {
    for (let ri = 0; ri < right.length; ri++) {
      if (!matchedRight[ri]) emit({ ...leftNulls, ...withPrefix(right[ri]) }, lineage.get(right[ri]));
    }
  }
  return out;
}

// ───────────── aggregate ─────────────

interface Accumulator {
  add(value: unknown): void;
  result(): unknown;
}

function accumulator(fn: AggregateFn, hasExpr: boolean, onBad: (v: unknown) => void): Accumulator {
  switch (fn) {
    case 'count': {
      let n = 0;
      return { add: (v) => void ((!hasExpr || v !== null) && n++), result: () => n };
    }
    case 'sum':
    case 'avg': {
      let sum = 0;
      let n = 0;
      return {
        add: (v) => {
          if (v === null) return;
          const num = toNumeric(v);
          if (num === null) return onBad(v);
          sum += num;
          n++;
        },
        result: () => (fn === 'sum' ? sum : n === 0 ? null : sum / n),
      };
    }
    case 'min':
    case 'max': {
      let best: unknown = null;
      const sign = fn === 'min' ? 1 : -1;
      return {
        add: (v) => {
          if (v !== null && (best === null || sign * compareValues(v, best) < 0)) best = v;
        },
        result: () => best,
      };
    }
    case 'first': {
      let seen = false;
      let value: unknown = null;
      return {
        add: (v) => {
          if (!seen) {
            seen = true;
            value = v;
          }
        },
        result: () => value,
      };
    }
    case 'last': {
      let value: unknown = null;
      return { add: (v) => void (value = v), result: () => value };
    }
    case 'collect': {
      const items: unknown[] = [];
      return { add: (v) => void (v !== null && items.push(v)), result: () => items };
    }
    default:
      throw new NodeFailure(`Unknown aggregate function "${String(fn)}"`);
  }
}

/**
 * Output column of a group-by expression: a plain field reference is named after the field itself
 * (`\`order id\`` → "order id", so it stays addressable downstream); anything else keeps its source text.
 */
export function groupByName(src: string, expr?: CompiledExpr): string {
  let compiled = expr;
  if (!compiled) {
    try {
      compiled = compile(src);
    } catch {
      return src;
    }
  }
  return compiled.fieldPath ? compiled.fieldPath.join('.') : src.trim();
}

export function aggregateOp(rows: Row[], config: AggregateConfig, ctx: OpContext): Row[] {
  const groupBy = (config.groupBy ?? []).map((g) => {
    const compiled = compileExpr(`Group by "${g}"`, g);
    return { name: groupByName(g, compiled.expr), compiled };
  });
  const aggs = (config.aggregations ?? []).map((a) => {
    if (!a.name || !a.name.trim()) throw new NodeFailure('An aggregation has no output name');
    const hasExpr = typeof a.expression === 'string' && a.expression.trim() !== '';
    if (!hasExpr && a.fn !== 'count') throw new NodeFailure(`Aggregation "${a.name}": ${a.fn} needs an expression`);
    return { ...a, compiled: hasExpr ? compileExpr(`Aggregation "${a.name}"`, a.expression) : null };
  });
  const { lineage, errors } = ctx;

  interface Group {
    keys: unknown[];
    accs: Accumulator[];
    tags: Set<Tag>;
  }
  const groups = new Map<string, Group>();
  const newGroup = (keys: unknown[]): Group => ({
    keys,
    accs: aggs.map((a) =>
      accumulator(a.fn, a.compiled !== null, (v) => errors.add(`Aggregation "${a.name}": ${a.fn} skipped non-numeric value ${JSON.stringify(v)}`)),
    ),
    tags: new Set(),
  });
  if (groupBy.length === 0) groups.set('', newGroup([]));

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let group: Group;
    if (groupBy.length === 0) {
      group = groups.get('')!;
    } else {
      const keys = groupBy.map((g) => evalOrNull(g.compiled, row, errors, i));
      const id = JSON.stringify(keys.map((k) => (k === null ? null : keyPart(k))));
      group = groups.get(id) ?? newGroup(keys);
      groups.set(id, group);
    }
    group.tags.add(lineage.get(row));
    for (let a = 0; a < aggs.length; a++) {
      const c = aggs[a].compiled;
      group.accs[a].add(c ? evalOrNull(c, row, errors, i) : null);
    }
  }

  const out: Row[] = [];
  for (const g of groups.values()) {
    const row: Row = {};
    groupBy.forEach((gb, i) => (row[gb.name] = g.keys[i]));
    aggs.forEach((a, i) => (row[a.name] = g.accs[i].result()));
    out.push(lineage.tag(row, lineage.mergeAll(g.tags)));
  }
  return out;
}

// ───────────── sort / dedupe ─────────────

interface Decorated {
  row: Row;
  k: unknown[];
}

function decorateSorted(rows: Row[], keys: { compiled: Compiled; dir: 1 | -1 }[], errors: RowErrors): Decorated[] {
  const decorated = rows.map((row, i) => ({ row, k: keys.map((key) => evalOrNull(key.compiled, row, errors, i)) }));
  decorated.sort((a, b) => {
    for (let i = 0; i < keys.length; i++) {
      const c = compareNullsLast(a.k[i], b.k[i], keys[i].dir);
      if (c !== 0) return c;
    }
    return 0;
  });
  return decorated;
}

export function sortOp(rows: Row[], config: SortConfig, ctx: OpContext): Row[] {
  const keys = (config.by ?? []).map((b, i) => ({
    compiled: compileExpr(`Sort key ${i + 1}`, b.expression),
    dir: (b.dir === 'desc' ? -1 : 1) as 1 | -1,
  }));
  const sorted = keys.length ? decorateSorted(rows, keys, ctx.errors).map((d) => d.row) : rows;
  const limit = config.limit;
  return typeof limit === 'number' && limit >= 0 ? sorted.slice(0, Math.floor(limit)) : sorted;
}

export function dedupeOp(rows: Row[], config: DedupeConfig, ctx: OpContext): Row[] {
  const keys = (config.keys ?? []).map((k) => compileExpr(`Dedupe key "${k}"`, k));
  const hasOrder = typeof config.orderBy === 'string' && config.orderBy.trim() !== '';
  // Ascending with nulls last: rows without an order value come after every row that has one.
  const ordered: Decorated[] = hasOrder
    ? decorateSorted(rows, [{ compiled: compileExpr('Order by', config.orderBy), dir: 1 }], ctx.errors)
    : rows.map((row) => ({ row, k: [] }));
  const keepLast = config.keep === 'last';
  const survivors = new Map<string, Decorated>();
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    const id = JSON.stringify(
      keys.map((k) => {
        const v = evalOrNull(k, entry.row, ctx.errors, i);
        return v === null ? null : keyPart(v);
      }),
    );
    const current = survivors.get(id);
    if (!current) {
      survivors.set(id, entry);
    } else if (keepLast) {
      // "Last" means the greatest order value; a missing value never beats a real one.
      const unordered = hasOrder && (entry.k[0] === null || entry.k[0] === undefined);
      const currentOrdered = hasOrder && current.k[0] !== null && current.k[0] !== undefined;
      if (unordered && currentOrdered) continue;
      survivors.delete(id);
      survivors.set(id, entry);
    }
  }
  return [...survivors.values()].map((d) => d.row);
}

/** Expression errors usually name their position already; add it only when they do not. */
export function positionSuffix(message: string, pos: unknown): string {
  return typeof pos === 'number' && !/position \d+/.test(message) ? ` (at position ${pos})` : '';
}

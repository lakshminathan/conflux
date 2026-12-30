import { parseDate, type DataModel, type DestinationConfig, type DomainConfig, type FieldType, type Lineage, type Row } from '@conflux/shared';
import type { WriteRecord } from '../contracts.ts';
import { resolverFor } from '../domain.ts';
import type { Tag } from './lineage.ts';
import { compileExpr, errorMessage, NodeFailure, type OpContext } from './ops.ts';

type Coerced = { ok: true; value: unknown } | { ok: false };

const TRUE_WORDS = new Set(['true', '1', 'yes', 'y', 't']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'n', 'f']);

function isoOrFail(d: Date): Coerced {
  return Number.isNaN(d.getTime()) ? { ok: false } : { ok: true, value: d.toISOString() };
}

export function coerce(value: unknown, type: FieldType): Coerced {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === 'string' && value.trim() === '' && type !== 'string' && type !== 'json') return { ok: true, value: null };
  switch (type) {
    case 'string':
      if (typeof value === 'string') return { ok: true, value };
      if (value instanceof Date) return isoOrFail(value);
      if (typeof value === 'object') return { ok: true, value: JSON.stringify(value) };
      return { ok: true, value: String(value) };
    case 'number': {
      if (typeof value === 'number') return Number.isFinite(value) ? { ok: true, value } : { ok: false };
      if (typeof value === 'bigint') return { ok: true, value: Number(value) };
      if (typeof value === 'boolean') return { ok: true, value: value ? 1 : 0 };
      if (typeof value === 'string') {
        const n = Number(value);
        return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
      }
      return { ok: false };
    }
    case 'boolean': {
      if (typeof value === 'boolean') return { ok: true, value };
      if (typeof value === 'number') return { ok: true, value: value !== 0 };
      if (typeof value === 'string') {
        const s = value.trim().toLowerCase();
        if (TRUE_WORDS.has(s)) return { ok: true, value: true };
        if (FALSE_WORDS.has(s)) return { ok: true, value: false };
      }
      return { ok: false };
    }
    case 'datetime': {
      // The same reading as toDate(): zone-less strings are UTC, numbers are epoch seconds or milliseconds.
      if (!(value instanceof Date) && typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'string') return { ok: false };
      const d = parseDate(value);
      return d === null ? { ok: false } : isoOrFail(d);
    }
    case 'json':
      return { ok: true, value: typeof value === 'bigint' ? Number(value) : value };
    default:
      return { ok: true, value };
  }
}

function show(value: unknown): string {
  const s = typeof value === 'string' ? JSON.stringify(value) : value instanceof Date ? String(value) : (JSON.stringify(value) ?? String(value));
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

export interface DestinationOutput {
  /** One model-shaped row per input row (shown in previews). */
  rows: Row[];
  /**
   * Rows that may be written: excludes rows with an unusable primary key. Each carries only the fields
   * whose mapping produced a value, so the store keeps what other pipelines wrote to the remaining fields.
   */
  records: WriteRecord[];
  /** Model validation problems, first few only. */
  warnings: string[];
  /** Input rows left out of `records` (unusable primary key). */
  dropped: number;
}

export function destinationOp(
  rows: Row[],
  config: DestinationConfig,
  model: DataModel,
  ctx: OpContext,
  lineageFor: (tag: Tag) => Lineage,
  /** The current domain configuration; without it stage / mode / place-type values are not checked. */
  getDomain?: () => DomainConfig,
): DestinationOutput {
  const checksRoles = model.fields.some((f) => f.role === 'stage' || f.role === 'mode' || f.role === 'placeType');
  const domain = getDomain && checksRoles ? resolverFor(getDomain()) : undefined;
  const known = (list: { id: string }[]) => `${list.map((e) => e.id).join(', ')} (or one of their labels or aliases)`;
  const fieldsByName = new Map(model.fields.map((f) => [f.name, f]));
  const mappings = (config.mappings ?? []).map((m) => {
    const field = fieldsByName.get(m.field);
    if (!field) throw new NodeFailure(`Mapping targets "${m.field}", which is not a field of model "${model.name}"`);
    return { field, compiled: compileExpr(`Field "${m.field}"`, m.expression) };
  });
  const keyFields = config.writeMode === 'append' ? [] : model.primaryKey;
  const { errors, lineage } = ctx;

  const warnings: string[] = [];
  let warned = 0;
  const warn = (i: number, message: string) => {
    if (warned++ < 5) warnings.push(`Row ${i + 1}: ${message}`);
  };

  const out: Row[] = [];
  const records: WriteRecord[] = [];
  let dropped = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const data: Row = {};
    for (const f of model.fields) data[f.name] = null;
    const mapped: Row = {};

    for (const { field, compiled } of mappings) {
      let value: unknown;
      try {
        value = compiled.expr.evaluate(row);
      } catch (e) {
        errors.add(`${compiled.label}: ${errorMessage(e)}`, i);
        continue;
      }
      const c = coerce(value, field.type);
      if (!c.ok) {
        const message = `Field "${field.name}": cannot convert ${show(value)} to ${field.type}`;
        errors.add(message, i);
        warn(i, message);
        continue;
      }
      data[field.name] = c.value;
      mapped[field.name] = c.value;
    }

    for (const f of model.fields) {
      const v = data[f.name];
      if (v === null) {
        if (f.required && !keyFields.includes(f.name)) warn(i, `Required field "${f.name}" is null`);
      } else if (domain && f.role === 'stage' && !domain.matchStage(v)) {
        warn(i, `Field "${f.name}" (stage) has value ${show(v)}, which is no configured stage; it will count as "${domain.stage(v).id}". Expected one of ${known(domain.config.stages)}`);
      } else if (domain && f.role === 'mode' && !domain.matchMode(v)) {
        warn(i, `Field "${f.name}" (mode) has value ${show(v)}, which is no configured mode; it will count as "${domain.mode(v).id}". Expected one of ${known(domain.config.modes)}`);
      } else if (domain && f.role === 'placeType' && !domain.matchPlaceType(v)) {
        warn(i, `Field "${f.name}" (place type) has value ${show(v)}, which is no configured place type; it will count as "${domain.placeType(v).id}". Expected one of ${known(domain.config.placeTypes)}`);
      }
    }

    const tag = lineage.get(row);
    out.push(lineage.tag(data, tag));
    const nullKey = keyFields.find((k) => data[k] === null || data[k] === undefined);
    if (nullKey !== undefined) {
      const message = `Primary key "${nullKey}" is null — row skipped`;
      errors.add(message, i);
      warn(i, message);
      dropped++;
      continue;
    }
    records.push({ data: mapped, lineage: lineageFor(tag) });
  }
  return { rows: out, records, warnings, dropped };
}

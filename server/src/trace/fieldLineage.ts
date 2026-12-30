import { compile } from '@conflux/shared';
import type { FieldLineage, PipelineEdge, PipelineNode } from '@conflux/shared';
import { buildGraph, type Graph } from '../engine/graph.ts';
import { groupByName } from '../engine/ops.ts';

/**
 * Field-level lineage, derived statically: every destination mapping is parsed and the columns it
 * references are followed upstream through the graph until they reach a source node.
 *
 * It is best effort. Expressions are followed by the top-level names they reference (`carrier.name`
 * → column `carrier`), and a join can only tell which side a column comes from when the columns of
 * the sources are known (`sourceColumns`); without that, every side that could supply it is listed.
 */

type Origin = FieldLineage['origins'][number];

export interface LineageInputs {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  /** Display name of the connection behind a source node (by connection id). */
  connectionName(connectionId: string): string | undefined;
  /** Top-level columns each source node is known to produce; absent when unknown. */
  sourceColumns?: Map<string, Set<string>>;
}

const MAX_DEPTH = 64;

interface Found {
  origins: Origin[];
  /** Ids of the steps that computed or reshaped the value, in no particular order. */
  via: string[];
  /** False when a source accepted the column only because its columns are unknown. */
  certain: boolean;
}

function fieldsOf(expression: unknown): string[] | null {
  if (typeof expression !== 'string' || !expression.trim()) return null;
  try {
    return compile(expression).fields;
  } catch {
    return null;
  }
}

function merge(parts: Found[], stepId?: string): Found {
  const origins: Origin[] = [];
  const seen = new Set<string>();
  const via = new Set<string>();
  let certain = true;
  for (const part of parts) {
    for (const o of part.origins) {
      const key = `${o.sourceNodeId}\u0000${o.column}`;
      if (!seen.has(key)) {
        seen.add(key);
        origins.push(o);
      }
    }
    for (const v of part.via) via.add(v);
    certain &&= part.certain;
  }
  if (stepId !== undefined) via.add(stepId);
  return { origins, via: [...via], certain };
}

class Resolver {
  /** Questions being answered right now, with their position on the stack: asking one again is a cycle. */
  private readonly active = new Map<string, number>();
  /**
   * Answers already worked out. Without this every path to a (node, column) is walked again, which is
   * exponential when derived fields build on each other (f3 = f2 + g2, g3 = f2 - g2, ...) or steps form diamonds.
   * A Found is never mutated once returned, so sharing it is safe.
   */
  private readonly memo = new Map<string, Found | null>();
  /** Shallowest stack position at which the answer in progress was cut short by the cycle guard. */
  private cutAt = Infinity;

  constructor(
    private readonly graph: Graph,
    private readonly inputs: LineageInputs,
    /** Lenient mode ignores what is known about source columns, for fields that otherwise resolve to nothing. */
    private readonly lenient: boolean,
  ) {}

  private inputsOf(nodeId: string, handle?: 'left' | 'right'): string[] {
    const edges = this.graph.incoming.get(nodeId) ?? [];
    return (handle ? edges.filter((e) => e.targetHandle === handle) : edges).map((e) => e.source);
  }

  /** Resolves each referenced column on the inputs of `nodeId` and combines what was found. */
  private fromInputs(nodeId: string, columns: string[], depth: number, handle?: 'left' | 'right'): Found | null {
    const parts: Found[] = [];
    for (const column of columns) {
      const options = this.inputsOf(nodeId, handle)
        .map((input) => this.resolve(input, column, depth + 1))
        .filter((f): f is Found => f !== null);
      if (options.length) parts.push(pick(options));
    }
    return parts.length ? merge(parts) : null;
  }

  /** Where the value of `column` in the output of `nodeId` comes from; null when that node cannot supply it. */
  resolve(nodeId: string, column: string, depth: number, mapLimit?: number): Found | null {
    const node = this.graph.nodes.get(nodeId);
    if (!node || depth > MAX_DEPTH) return null;
    const guard = `${nodeId}\u0000${column}\u0000${mapLimit ?? ''}`;
    if (this.memo.has(guard)) return this.memo.get(guard) ?? null;
    const cycle = this.active.get(guard);
    if (cycle !== undefined) {
      this.cutAt = Math.min(this.cutAt, cycle);
      return null;
    }
    const position = this.active.size;
    const outer = this.cutAt;
    this.cutAt = Infinity;
    this.active.set(guard, position);
    try {
      const found = this.step(node, column, depth, mapLimit);
      // An answer cut short by a question further up the stack depends on how it was reached, so only an
      // answer whose cycles (if any) close at or below this question is kept.
      if (this.cutAt >= position) {
        this.memo.set(guard, found);
        this.cutAt = Infinity;
      }
      return found;
    } finally {
      this.active.delete(guard);
      this.cutAt = Math.min(outer, this.cutAt);
    }
  }

  private step(node: PipelineNode, column: string, depth: number, mapLimit?: number): Found | null {
    switch (node.kind) {
      case 'source': {
        const known = this.lenient ? undefined : this.inputs.sourceColumns?.get(node.id);
        if (known && !known.has(column)) return null;
        const connectionName = this.inputs.connectionName(node.config?.connectionId ?? '') ?? node.label;
        return { origins: [{ sourceNodeId: node.id, connectionName, column }], via: [], certain: known !== undefined };
      }

      case 'map': {
        const fields = Array.isArray(node.config?.fields) ? node.config.fields : [];
        // Fields are evaluated in order against the row in progress, so an expression sees the fields defined before it.
        const limit = mapLimit ?? fields.length;
        let index = -1;
        for (let i = limit - 1; i >= 0; i--) {
          if (fields[i]?.name === column) {
            index = i;
            break;
          }
        }
        if (index >= 0) {
          // A literal (or an expression that does not compile) has no origins; the step that defines it is still named.
          const refs = fieldsOf(fields[index].expression) ?? [];
          const parts = refs.map((ref) => this.resolve(node.id, ref, depth + 1, index)).filter((f): f is Found => f !== null);
          return merge(parts, node.id);
        }
        if (mapLimit === undefined) {
          if (node.config?.mode === 'replace') return null;
          if ((node.config?.drop ?? []).includes(column)) return null;
        }
        return this.fromInputs(node.id, [column], depth);
      }

      case 'join': {
        const prefix = node.config?.rightPrefix ?? '';
        const options: Found[] = [];
        const left = this.fromInputs(node.id, [column], depth, 'left');
        if (left) options.push(left);
        if (!prefix || column.startsWith(prefix)) {
          const right = this.fromInputs(node.id, [prefix ? column.slice(prefix.length) : column], depth, 'right');
          // The value was brought in by the join, which makes the join part of its story.
          if (right) options.push(merge([right], node.id));
        }
        return options.length ? pick(options) : null;
      }

      case 'aggregate': {
        for (const g of node.config?.groupBy ?? []) {
          if (groupByName(g) !== column) continue;
          const refs = fieldsOf(g) ?? [];
          const found = this.fromInputs(node.id, refs, depth);
          return merge(found ? [found] : [], node.id);
        }
        for (const a of node.config?.aggregations ?? []) {
          if (a.name !== column) continue;
          const refs = fieldsOf(a.expression) ?? [];
          const found = refs.length ? this.fromInputs(node.id, refs, depth) : null;
          return merge(found ? [found] : [], node.id);
        }
        return null;
      }

      case 'filter':
      case 'dedupe':
      case 'sort':
      case 'union':
        return this.fromInputs(node.id, [column], depth);

      case 'destination':
        return null;
    }
  }
}

/** Among the inputs that can supply a column, the ones known to have it win over the ones that merely might. */
function pick(options: Found[]): Found {
  const certain = options.filter((o) => o.certain);
  return merge(certain.length ? certain : options);
}

/** Lineage of every mapped field of every destination node, in mapping order. */
export function fieldLineage(inputs: LineageInputs): FieldLineage[] {
  const graph = buildGraph(inputs.nodes, inputs.edges);
  const out: FieldLineage[] = [];
  // Steps are reported upstream first: in the order the graph would run them.
  const rank = new Map([...graph.order, ...graph.blocked].map((id, i) => [id, i]));
  const labels = (ids: string[]): string[] => {
    const sorted = [...new Set(ids)].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
    return [...new Set(sorted.map((id) => graph.nodes.get(id)?.label ?? id))];
  };
  for (const node of inputs.nodes) {
    if (node.kind !== 'destination') continue;
    const upstream = (graph.incoming.get(node.id) ?? []).map((e) => e.source);
    for (const mapping of Array.isArray(node.config?.mappings) ? node.config.mappings : []) {
      if (!mapping || typeof mapping.field !== 'string') continue;
      const expression = typeof mapping.expression === 'string' ? mapping.expression : '';
      const refs = fieldsOf(expression) ?? [];
      let found: Found = { origins: [], via: [], certain: true };
      for (const lenient of [false, true]) {
        const resolver = new Resolver(graph, inputs, lenient);
        const parts: Found[] = [];
        for (const ref of refs) {
          const options = upstream.map((id) => resolver.resolve(id, ref, 0)).filter((f): f is Found => f !== null);
          if (options.length) parts.push(pick(options));
        }
        found = merge(parts);
        // Known source columns come from a sample; a sparse column may be missing from it, so retry without them.
        if (found.origins.length > 0 || refs.length === 0 || !inputs.sourceColumns?.size) break;
      }
      // An expression that computes (anything but a bare column reference) makes the destination itself a step.
      const computed = refs.length > 0 && expression.trim() !== refs[0];
      out.push({
        modelId: node.config?.modelId ?? '',
        field: mapping.field,
        expression,
        origins: found.origins,
        via: labels(computed ? [...found.via, node.id] : found.via),
      });
    }
  }
  return out;
}

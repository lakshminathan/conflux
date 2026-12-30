import type { Lineage, LineageSource, Row } from '@conflux/shared';
import { downstreamClosure, upstreamClosure, type Graph } from './graph.ts';

/** An interned, immutable set of source node ids. Compare by identity. */
export interface Tag {
  readonly ids: readonly string[];
}

/**
 * Remembers which source nodes contributed to each row without touching the row.
 * Tags are interned so a million rows from two sources share a handful of objects.
 */
export class LineageTracker {
  private readonly rows = new WeakMap<Row, Tag>();
  private readonly interned = new Map<string, Tag>();
  private readonly merges = new Map<Tag, Map<Tag, Tag>>();
  readonly empty: Tag = this.intern([]);

  private intern(ids: string[]): Tag {
    const sorted = [...new Set(ids)].sort();
    const key = JSON.stringify(sorted);
    let tag = this.interned.get(key);
    if (!tag) {
      tag = { ids: sorted };
      this.interned.set(key, tag);
    }
    return tag;
  }

  forSource(nodeId: string): Tag {
    return this.intern([nodeId]);
  }

  get(row: Row): Tag {
    return this.rows.get(row) ?? this.empty;
  }

  tag<T extends Row>(row: T, tag: Tag): T {
    this.rows.set(row, tag);
    return row;
  }

  merge(a: Tag, b: Tag): Tag {
    if (a === b || b.ids.length === 0) return a;
    if (a.ids.length === 0) return b;
    let inner = this.merges.get(a);
    if (!inner) this.merges.set(a, (inner = new Map()));
    let out = inner.get(b);
    if (!out) inner.set(b, (out = this.intern([...a.ids, ...b.ids])));
    return out;
  }

  mergeAll(tags: Iterable<Tag>): Tag {
    let out = this.empty;
    for (const t of tags) out = this.merge(out, t);
    return out;
  }
}

export interface LineageContext {
  pipelineId: string;
  pipelineName: string;
  runId: string;
  graph: Graph;
  /** Resolved connection info per executed source node. */
  sources: Map<string, LineageSource>;
}

/** Builds (and caches per tag) the Lineage of rows arriving at one destination node. */
export function lineageBuilder(ctx: LineageContext, destinationId: string): (tag: Tag) => Lineage {
  const { graph } = ctx;
  const ancestors = upstreamClosure(graph, destinationId);
  const descendants = new Map<string, Set<string>>();
  const cache = new Map<Tag, Lineage>();

  return (tag) => {
    let lineage = cache.get(tag);
    if (lineage) return lineage;

    const reachable = new Set<string>();
    for (const id of tag.ids) {
      let d = descendants.get(id);
      if (!d) descendants.set(id, (d = downstreamClosure(graph, id)));
      for (const n of d) if (ancestors.has(n)) reachable.add(n);
    }
    // A row with no contributing source (e.g. a global aggregate over zero rows) still passed through the destination.
    reachable.add(destinationId);

    const sourceOrder = graph.order.filter((id) => tag.ids.includes(id));
    lineage = {
      pipelineId: ctx.pipelineId,
      pipelineName: ctx.pipelineName,
      runId: ctx.runId,
      sources: sourceOrder.flatMap((id) => {
        const s = ctx.sources.get(id);
        return s ? [s] : [];
      }),
      steps: graph.order
        .filter((id) => reachable.has(id))
        .map((id) => {
          const n = graph.nodes.get(id)!;
          return { nodeId: n.id, label: n.label, kind: n.kind };
        }),
    };
    cache.set(tag, lineage);
    return lineage;
  };
}

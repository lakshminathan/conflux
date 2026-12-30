import type { PipelineEdge, PipelineNode } from '@conflux/shared';

export interface Graph {
  nodes: Map<string, PipelineNode>;
  /** Incoming edges per node, in the order they appear in the pipeline. */
  incoming: Map<string, PipelineEdge[]>;
  outgoing: Map<string, PipelineEdge[]>;
  /** Topological order of every node that is not on, or downstream of, a cycle. */
  order: string[];
  /** Nodes Kahn's algorithm could not place: on a cycle or fed by one. */
  blocked: Set<string>;
  /** The subset of `blocked` that actually sits on a cycle. */
  cyclic: Set<string>;
  /** Edges whose source or target does not exist. */
  dangling: PipelineEdge[];
}

export function buildGraph(nodes: PipelineNode[], edges: PipelineEdge[]): Graph {
  const byId = new Map<string, PipelineNode>();
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n);

  const incoming = new Map<string, PipelineEdge[]>();
  const outgoing = new Map<string, PipelineEdge[]>();
  for (const id of byId.keys()) {
    incoming.set(id, []);
    outgoing.set(id, []);
  }
  const dangling: PipelineEdge[] = [];
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) {
      dangling.push(e);
      continue;
    }
    incoming.get(e.target)!.push(e);
    outgoing.get(e.source)!.push(e);
  }

  const indegree = new Map<string, number>();
  for (const [id, ins] of incoming) indegree.set(id, ins.length);
  const queue = [...byId.keys()].filter((id) => indegree.get(id) === 0);
  const order: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    order.push(id);
    for (const e of outgoing.get(id)!) {
      const d = indegree.get(e.target)! - 1;
      indegree.set(e.target, d);
      if (d === 0) queue.push(e.target);
    }
  }

  const placed = new Set(order);
  const blocked = new Set([...byId.keys()].filter((id) => !placed.has(id)));

  // Peel off blocked nodes that have no blocked successor; what remains lies on (or between) cycles.
  const cyclic = new Set(blocked);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of cyclic) {
      if (!outgoing.get(id)!.some((e) => cyclic.has(e.target))) {
        cyclic.delete(id);
        changed = true;
      }
    }
  }

  return { nodes: byId, incoming, outgoing, order, blocked, cyclic, dangling };
}

function walk(start: Iterable<string>, next: (id: string) => string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...start];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...next(id));
  }
  return seen;
}

/** The node itself plus everything it depends on. */
export function upstreamClosure(graph: Graph, nodeId: string): Set<string> {
  if (!graph.nodes.has(nodeId)) return new Set();
  return walk([nodeId], (id) => graph.incoming.get(id)!.map((e) => e.source));
}

/** The node itself plus everything that depends on it. */
export function downstreamClosure(graph: Graph, nodeId: string): Set<string> {
  if (!graph.nodes.has(nodeId)) return new Set();
  return walk([nodeId], (id) => graph.outgoing.get(id)!.map((e) => e.target));
}

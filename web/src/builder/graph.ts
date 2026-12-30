import type { Edge, Node } from '@xyflow/react';
import type { ColumnInfo, NodeConfigMap, NodeKind, PipelineEdge, PipelineNode } from '@conflux/shared';

/** Everything of a PipelineNode that xyflow does not own itself (id, position). */
export type FlowData = { kind: NodeKind; label: string; config: NodeConfigMap[NodeKind] };
export type FlowNode = Node<FlowData, 'step'>;
export type FlowEdge = Edge;
export type KindConfig = { [K in NodeKind]: { kind: K; config: NodeConfigMap[K] } }[NodeKind];

export function toFlowNodes(nodes: PipelineNode[]): FlowNode[] {
  return nodes.map((n) => ({
    id: n.id,
    type: 'step',
    position: { x: n.position?.x ?? 0, y: n.position?.y ?? 0 },
    data: { kind: n.kind, label: n.label, config: n.config },
  }));
}

export function toFlowEdges(edges: PipelineEdge[]): FlowEdge[] {
  return edges.map((e) => ({ id: e.id, source: e.source, target: e.target, targetHandle: e.targetHandle ?? null }));
}

export function toPipelineNodes(nodes: FlowNode[]): PipelineNode[] {
  return nodes.map(
    (n) =>
      ({
        id: n.id,
        kind: n.data.kind,
        label: n.data.label,
        position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
        config: n.data.config,
      }) as PipelineNode,
  );
}

export function toPipelineEdges(edges: FlowEdge[]): PipelineEdge[] {
  return edges.map((e) => ({ id: e.id, source: e.source, target: e.target, targetHandle: e.targetHandle ?? null }));
}

/** True when adding source→target would close a loop. */
export function wouldCycle(edges: { source: string; target: string }[], source: string, target: string): boolean {
  if (source === target) return true;
  const out = new Map<string, string[]>();
  for (const e of edges) {
    const list = out.get(e.source);
    if (list) list.push(e.target);
    else out.set(e.source, [e.target]);
  }
  const seen = new Set<string>();
  const stack = [target];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === source) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of out.get(cur) ?? []) stack.push(next);
  }
  return false;
}

const COL_W = 300;
const ROW_H = 132;

/** Layered left-to-right layout: column = longest path from any root. */
export function layeredLayout(nodes: FlowNode[], edges: FlowEdge[]): Record<string, { x: number; y: number }> {
  const ids = new Set(nodes.map((n) => n.id));
  const incoming = new Map<string, string[]>();
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    const list = incoming.get(e.target);
    if (list) list.push(e.source);
    else incoming.set(e.target, [e.source]);
  }
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let d = 0;
    for (const src of incoming.get(id) ?? []) d = Math.max(d, depthOf(src) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const d = depthOf(n.id);
    const layer = layers.get(d);
    if (layer) layer.push(n);
    else layers.set(d, [n]);
  }
  const tallest = Math.max(1, ...[...layers.values()].map((l) => l.length));
  const out: Record<string, { x: number; y: number }> = {};
  for (const [d, layer] of layers) {
    layer.sort((a, b) => a.position.y - b.position.y);
    const offset = ((tallest - layer.length) * ROW_H) / 2;
    layer.forEach((n, i) => {
      out[n.id] = { x: d * COL_W, y: Math.round(offset + i * ROW_H) };
    });
  }
  return out;
}

export function mergeColumns(lists: (ColumnInfo[] | undefined)[]): ColumnInfo[] {
  const seen = new Set<string>();
  const out: ColumnInfo[] = [];
  for (const list of lists) {
    for (const c of list ?? []) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      out.push(c);
    }
  }
  return out;
}

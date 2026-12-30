/**
 * View-model for the data-flow map: pure derivations from the trace API
 * (IntegrationTrace / IntegrationTraceDetail) plus connections, connector specs and models.
 */
import type {
  Connection,
  ConnectorSpec,
  DataModel,
  FieldLineage,
  HealthStatus,
  IntegrationTrace,
  IntegrationTraceDetail,
  NodeKind,
  PipelineNode,
  PipelineSchedule,
  TraceDestination,
  TraceSource,
  TraceStep,
} from '@conflux/shared';

export const HEALTH_LABEL: Record<HealthStatus, string> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  failing: 'Failing',
  idle: 'Idle',
};

export const HEALTH_BADGE: Record<HealthStatus, string> = {
  healthy: 'badge green',
  degraded: 'badge amber',
  failing: 'badge red',
  idle: 'badge',
};

export const STEP_NOUN: Record<NodeKind, [string, string]> = {
  source: ['source', 'sources'],
  filter: ['filter', 'filters'],
  map: ['map', 'maps'],
  join: ['join', 'joins'],
  aggregate: ['aggregate', 'aggregates'],
  union: ['union', 'unions'],
  dedupe: ['dedupe', 'dedupes'],
  sort: ['sort', 'sorts'],
  destination: ['destination', 'destinations'],
};

const STEP_ORDER: NodeKind[] = ['join', 'union', 'dedupe', 'filter', 'map', 'aggregate', 'sort'];

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "2 joins · 3 dedupes · 1 map" */
export function condensedSteps(steps: TraceStep[]): { kind: NodeKind; count: number; text: string }[] {
  const counts = new Map<NodeKind, number>();
  for (const s of steps) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  return STEP_ORDER.filter((k) => counts.has(k)).map((kind) => {
    const count = counts.get(kind)!;
    return { kind, count, text: plural(count, ...STEP_NOUN[kind]) };
  });
}

export function scheduleText(schedule: PipelineSchedule, enabled: boolean): string {
  if (!enabled) return 'paused';
  if (schedule.mode !== 'interval' || !schedule.intervalSec) return 'runs manually';
  const s = schedule.intervalSec;
  if (s < 60) return `every ${s}s`;
  if (s < 3600) return `every ${Math.round((s / 60) * 10) / 10}m`;
  return `every ${Math.round((s / 3600) * 10) / 10}h`;
}

/** How rows get out of a system, in plain words. */
export function mechanismText(kind: string, mode: 'batch' | 'stream' | undefined): string {
  if (mode === 'stream') return kind === 'kafka' ? 'stream · read incrementally by offset' : 'stream · read incrementally by cursor';
  if (mode === 'batch') return 'batch · re-read each run';
  return 'mode unknown';
}

export function runDurationMs(run: { startedAt: string; finishedAt?: string } | undefined): number | undefined {
  if (!run?.finishedAt) return undefined;
  const ms = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

export interface SystemUsage {
  integration: IntegrationTrace;
  sources: TraceSource[];
  rows: number;
}

export interface SystemView {
  connection: Connection;
  spec: ConnectorSpec | undefined;
  mode: 'batch' | 'stream' | undefined;
  usedBy: SystemUsage[];
  rowsLastRun: number;
}

export interface ModelUsage {
  integration: IntegrationTrace;
  destinations: TraceDestination[];
  rows: number;
}

export interface ModelView {
  model: DataModel;
  builtBy: ModelUsage[];
}

export interface FlowView {
  systems: SystemView[];
  integrations: IntegrationTrace[];
  models: ModelView[];
  totals: { systems: number; integrations: number; models: number; rows24h: number; failing: number; openAlerts: number };
  maxRows: number;
}

/**
 * Orders systems and models by the first integration that touches them so links cross as little as possible;
 * systems feeding nothing and models written by nothing go last.
 */
export function buildFlowView(
  connections: Connection[],
  specs: ConnectorSpec[],
  models: DataModel[],
  integrations: IntegrationTrace[],
): FlowView {
  const specByKind = new Map(specs.map((s) => [s.kind, s]));
  const systems: SystemView[] = connections.map((connection) => {
    const spec = specByKind.get(connection.kind);
    const usedBy: SystemUsage[] = [];
    for (const integration of integrations) {
      const sources = integration.sources.filter((s) => s.connectionId === connection.id);
      if (sources.length) usedBy.push({ integration, sources, rows: sources.reduce((n, s) => n + (s.rowsLastRun || 0), 0) });
    }
    const mode = spec?.mode ?? usedBy[0]?.sources[0]?.mode;
    return { connection, spec, mode, usedBy, rowsLastRun: usedBy.reduce((n, u) => n + u.rows, 0) };
  });
  const firstUse = (ids: (i: IntegrationTrace) => boolean) => {
    const idx = integrations.findIndex(ids);
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  const sysRank = new Map(
    systems.map((s, i) => {
      const integ = firstUse((it) => it.sources.some((x) => x.connectionId === s.connection.id));
      const within = integrations[integ]?.sources.findIndex((x) => x.connectionId === s.connection.id) ?? 0;
      return [s.connection.id, [integ, within, i] as const];
    }),
  );
  const cmp = (a: readonly number[], b: readonly number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
  systems.sort((a, b) => cmp(sysRank.get(a.connection.id)!, sysRank.get(b.connection.id)!));

  const modelViews: ModelView[] = models.map((model) => {
    const builtBy: ModelUsage[] = [];
    for (const integration of integrations) {
      const destinations = integration.destinations.filter((d) => d.modelId === model.id);
      if (destinations.length) builtBy.push({ integration, destinations, rows: destinations.reduce((n, d) => n + (d.rowsLastRun || 0), 0) });
    }
    return { model, builtBy };
  });
  const modelRank = new Map(modelViews.map((m, i) => [m.model.id, [firstUse((it) => it.destinations.some((d) => d.modelId === m.model.id)), 0, i] as const]));
  modelViews.sort((a, b) => cmp(modelRank.get(a.model.id)!, modelRank.get(b.model.id)!));

  let maxRows = 1;
  for (const s of systems) for (const u of s.usedBy) maxRows = Math.max(maxRows, u.rows);
  for (const m of modelViews) for (const u of m.builtBy) maxRows = Math.max(maxRows, u.rows);

  return {
    systems,
    integrations,
    models: modelViews,
    totals: {
      systems: connections.length,
      integrations: integrations.length,
      models: models.length,
      rows24h: integrations.reduce((n, i) => n + (i.stats?.rowsWritten || 0), 0),
      failing: integrations.filter((i) => i.health === 'failing').length,
      openAlerts: integrations.reduce((n, i) => n + (i.openAlerts || 0), 0),
    },
    maxRows,
  };
}

/** The integration focused when the user has not picked one: the enabled one that moved most rows, else the first. */
export function defaultFocus(integrations: IntegrationTrace[]): string | undefined {
  let best: IntegrationTrace | undefined;
  for (const i of integrations) {
    if (!best) best = i;
    else if (Number(i.enabled) > Number(best.enabled)) best = i;
    else if (i.enabled === best.enabled && (i.stats?.rowsWritten || 0) > (best.stats?.rowsWritten || 0)) best = i;
  }
  return best?.id;
}

/** Stroke width in px for a link carrying `rows` in the last run (log scale so one huge feed does not flatten the rest). */
export function linkWidth(rows: number, maxRows: number): number {
  if (!(rows > 0)) return 1.5;
  return 1.5 + 5 * (Math.log1p(rows) / Math.log1p(Math.max(maxRows, 1)));
}

// ───────────── field lineage ─────────────

export interface ResolvedLineage {
  lineage: FieldLineage;
  /** Distinct origin systems, in first-seen order. */
  systems: { connectionId: string | undefined; connectionName: string; kind: string | undefined; columns: string[] }[];
  connectionIds: Set<string>;
  /** Pipeline node ids involved: origin source nodes, steps named in `via`, and the destination node. */
  nodeIds: Set<string>;
}

export function resolveLineage(detail: IntegrationTraceDetail): Map<string, ResolvedLineage> {
  const out = new Map<string, ResolvedLineage>();
  const sourceByNode = new Map(detail.sources.map((s) => [s.nodeId, s]));
  const sourceByName = new Map(detail.sources.map((s) => [s.connectionName, s]));
  const nodesByLabel = new Map<string, string[]>();
  for (const n of detail.nodes) nodesByLabel.set(n.label, [...(nodesByLabel.get(n.label) ?? []), n.id]);
  for (const s of detail.steps) if (!nodesByLabel.has(s.label)) nodesByLabel.set(s.label, [s.nodeId]);

  for (const lineage of detail.fieldLineage ?? []) {
    const systems: ResolvedLineage['systems'] = [];
    const connectionIds = new Set<string>();
    const nodeIds = new Set<string>();
    for (const o of lineage.origins ?? []) {
      const src = sourceByNode.get(o.sourceNodeId) ?? sourceByName.get(o.connectionName);
      if (src) {
        connectionIds.add(src.connectionId);
        nodeIds.add(src.nodeId);
      } else if (o.sourceNodeId) nodeIds.add(o.sourceNodeId);
      const name = src?.connectionName ?? o.connectionName;
      let entry = systems.find((s) => (src ? s.connectionId === src.connectionId : s.connectionName === name));
      if (!entry) {
        entry = { connectionId: src?.connectionId, connectionName: name, kind: src?.kind, columns: [] };
        systems.push(entry);
      }
      if (o.column && !entry.columns.includes(o.column)) entry.columns.push(o.column);
    }
    for (const label of lineage.via ?? []) for (const id of nodesByLabel.get(label) ?? []) nodeIds.add(id);
    for (const d of detail.destinations) if (d.modelId === lineage.modelId) nodeIds.add(d.nodeId);
    out.set(lineageKey(lineage.modelId, lineage.field), { lineage, systems, connectionIds, nodeIds });
  }
  return out;
}

export const lineageKey = (modelId: string, field: string): string => `${modelId}\u0000${field}`;

// ───────────── layered graph of one integration ─────────────

export interface GraphLayout {
  /** Columns left to right; node ids top to bottom. */
  layers: string[][];
  edges: { id: string; source: string; target: string }[];
}

/**
 * Longest-path layering of the real pipeline graph: sources in the first column, every step one column right of its
 * furthest input, destinations in the last column. Rows inside a column follow the inputs they read (barycentre),
 * falling back to the position the author gave the node in the builder.
 */
export function layoutGraph(nodes: PipelineNode[], edges: { id: string; source: string; target: string }[]): GraphLayout {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const live = edges.filter((e) => byId.has(e.source) && byId.has(e.target) && e.source !== e.target);
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const n of nodes) {
    preds.set(n.id, []);
    succs.set(n.id, []);
  }
  for (const e of live) {
    preds.get(e.target)!.push(e.source);
    succs.get(e.source)!.push(e.target);
  }
  const layer = new Map<string, number>();
  const indeg = new Map(nodes.map((n) => [n.id, preds.get(n.id)!.length]));
  const queue = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  for (const id of queue) layer.set(id, byId.get(id)!.kind === 'source' ? 0 : 1);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    for (const t of succs.get(id)!) {
      layer.set(t, Math.max(layer.get(t) ?? 0, layer.get(id)! + 1));
      indeg.set(t, indeg.get(t)! - 1);
      if (indeg.get(t) === 0) queue.push(t);
    }
  }
  // anything left is part of a cycle (the builder rejects those, but never drop a node from the picture)
  for (const n of nodes) if (!queue.includes(n.id)) layer.set(n.id, Math.max(1, layer.get(n.id) ?? 1));
  let last = 0;
  for (const n of nodes) if (n.kind !== 'destination') last = Math.max(last, layer.get(n.id)!);
  for (const n of nodes) if (n.kind === 'destination') layer.set(n.id, Math.max(last + 1, layer.get(n.id)!));

  const count = Math.max(0, ...nodes.map((n) => layer.get(n.id)!)) + 1;
  const layers: string[][] = Array.from({ length: nodes.length ? count : 0 }, () => []);
  for (const n of nodes) layers[layer.get(n.id)!]!.push(n.id);
  const row = new Map<string, number>();
  layers.forEach((ids, li) => {
    const key = (id: string): number => {
      const ps = preds.get(id)!.filter((p) => row.has(p));
      if (li === 0 || ps.length === 0) return Number.NaN;
      return ps.reduce((n, p) => n + row.get(p)!, 0) / ps.length;
    };
    const keyed = ids.map((id) => ({ id, k: key(id), y: byId.get(id)!.position?.y ?? 0 }));
    keyed.sort((a, b) => {
      if (Number.isNaN(a.k) || Number.isNaN(b.k) || a.k === b.k) return a.y - b.y;
      return a.k - b.k;
    });
    // rows are expressed as a 0..1 share of the column so short and tall columns compare
    keyed.forEach((n, i) => row.set(n.id, (i + 0.5) / keyed.length));
    layers[li] = keyed.map((n) => n.id);
  });
  return { layers: layers.filter((l) => l.length > 0), edges: live.map((e) => ({ id: e.id, source: e.source, target: e.target })) };
}

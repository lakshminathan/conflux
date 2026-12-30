import type {
  Alert,
  ConfigField,
  HealthStatus,
  IntegrationTrace,
  NodeStats,
  Pipeline,
  PipelineNode,
  PipelineRun,
  TraceDestination,
  TraceSource,
  TraceStep,
} from '@conflux/shared';
import type { ConnectorRegistry, Store } from '../contracts.ts';
import { buildGraph } from '../engine/graph.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The store keeps a bounded number of runs per pipeline; this is more than it keeps. */
const RUNS_SCANNED = 500;
const NO_STATS: NodeStats = { rowsIn: 0, rowsOut: 0, errors: 0, ms: 0 };

function clip(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function valueText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value).trim();
}

/** Source options that say *what* is read, most telling first; anything else is a detail of how. */
const IDENTIFYING_KEYS = ['topic', 'feed', 'query', 'path', 'url', 'table'];

/** "topic orders", "feed vessel_positions", "SELECT … FROM po" — from the connector's own description of its source options. */
export function sourceDetail(sourceFields: ConfigField[], options: Record<string, unknown>): string {
  const withValue = sourceFields.filter((f) => !f.secret && valueText(options?.[f.key]) !== '');
  const field =
    IDENTIFYING_KEYS.map((key) => withValue.find((f) => f.key === key)).find((f) => f !== undefined) ??
    withValue.find((f) => f.required) ??
    withValue[0];
  if (!field) {
    // File sources can carry their content inline.
    if (valueText(options?.content) !== '') return 'inline content';
    return 'default source options';
  }
  const text = valueText(options[field.key]);
  // A query speaks for itself; other options need their name to mean anything.
  return field.type === 'sql' ? clip(text) : clip(`${field.key} ${text}`);
}

const list = (items: string[], max = 4) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));

/** One line saying what a transform step does, from its configuration. */
export function stepSummary(node: PipelineNode, inputCount: number): string {
  const config = node.config ?? {};
  switch (node.kind) {
    case 'filter':
      return clip(`keeps rows where ${node.config?.expression || '(no expression)'}`, 140);
    case 'map': {
      const fields = (node.config?.fields ?? []).map((f) => f.name);
      const dropped = node.config?.mode !== 'replace' && node.config?.drop?.length ? `; drops ${list(node.config.drop)}` : '';
      if (fields.length === 0) return `passes rows through${dropped}`;
      const verb = node.config?.mode === 'replace' ? 'outputs' : 'adds or overwrites';
      return `${verb} ${fields.length} field${fields.length === 1 ? '' : 's'}: ${list(fields)}${dropped}`;
    }
    case 'join': {
      const prefix = node.config?.rightPrefix ? `; right fields prefixed "${node.config.rightPrefix}"` : '';
      return clip(`${node.config?.type ?? 'inner'} join on ${node.config?.leftKey || '?'} = ${node.config?.rightKey || '?'}${prefix}`, 140);
    }
    case 'aggregate': {
      const groups = node.config?.groupBy ?? [];
      const aggs = (node.config?.aggregations ?? []).map((a) => `${a.fn}(${a.expression?.trim() || (a.fn === 'count' ? '*' : '?')}) as ${a.name}`);
      return clip(`${groups.length ? `groups by ${list(groups)}` : 'aggregates all rows'}${aggs.length ? ` → ${list(aggs, 3)}` : ''}`, 160);
    }
    case 'union':
      return `concatenates the rows of ${inputCount} input${inputCount === 1 ? '' : 's'}`;
    case 'dedupe': {
      const keys = node.config?.keys ?? [];
      const order = node.config?.orderBy?.trim() ? ` ordered by ${node.config.orderBy.trim()}` : '';
      return clip(`keeps the ${node.config?.keep === 'first' ? 'first' : 'last'} row per ${keys.length ? list(keys) : '(no key)'}${order}`, 140);
    }
    case 'sort': {
      const by = (node.config?.by ?? []).map((b) => `${b.expression} ${b.dir === 'desc' ? 'desc' : 'asc'}`);
      const limit = typeof node.config?.limit === 'number' ? `, first ${node.config.limit} rows` : '';
      return clip(`sorts by ${by.length ? list(by) : '(nothing)'}${limit}`, 140);
    }
    default:
      return `${node.kind} (${Object.keys(config).length} settings)`;
  }
}

export function traceSources(pipeline: Pipeline, store: Store, connectors: ConnectorRegistry, lastRun?: PipelineRun): TraceSource[] {
  const out: TraceSource[] = [];
  for (const node of pipeline.nodes) {
    if (node.kind !== 'source') continue;
    const connectionId = node.config?.connectionId ?? '';
    const connection = connectionId ? store.getConnection(connectionId) : undefined;
    const spec = connection ? connectors[connection.kind]?.spec : undefined;
    out.push({
      nodeId: node.id,
      nodeLabel: node.label,
      connectionId,
      connectionName: connection?.name ?? (connectionId ? `missing connection ${connectionId}` : 'no connection selected'),
      // A source whose connection is gone has no kind; the simulator is the only kind that claims nothing external.
      kind: connection?.kind ?? 'simulator',
      mode: spec?.mode ?? 'batch',
      detail: spec ? sourceDetail(spec.sourceFields, node.config?.options ?? {}) : 'connection not available',
      rowsLastRun: lastRun?.nodeStats[node.id]?.rowsOut ?? 0,
    });
  }
  return out;
}

/** Active alerts that concern an integration: about the pipeline itself, a connection it reads or a model it writes. */
export function alertsFor(pipeline: Pipeline, active: Alert[]): Alert[] {
  const connections = new Set<string>();
  const models = new Set<string>();
  for (const node of pipeline.nodes) {
    if (node.kind === 'source' && node.config?.connectionId) connections.add(node.config.connectionId);
    if (node.kind === 'destination' && node.config?.modelId) models.add(node.config.modelId);
  }
  return active.filter(
    (a) =>
      a.target.pipelineId === pipeline.id ||
      (a.target.connectionId !== undefined && connections.has(a.target.connectionId)) ||
      (a.target.modelId !== undefined && models.has(a.target.modelId)),
  );
}

/**
 * idle      disabled, or never ran
 * failing   the last run failed, or a critical alert is active about the integration's own machinery
 *           (the pipeline or one of the connections it reads)
 * degraded  the last run had row errors, or any other alert is active for it — a warning about its machinery,
 *           or an alert of any severity about the data in a model it writes
 * healthy   otherwise
 * A critical data-quality alert (say, a business rule on the model) therefore degrades the integration but
 * does not mark it failing: the integration delivered the data; it is the data that needs attention.
 */
export function healthOf(pipeline: Pipeline, lastRun: PipelineRun | undefined, related: Alert[]): HealthStatus {
  const finished = lastRun && lastRun.status !== 'running' ? lastRun : undefined;
  if (!pipeline.enabled || !lastRun) return 'idle';
  const machinery = related.filter((a) => a.target.modelId === undefined);
  if (finished?.status === 'failed' || machinery.some((a) => a.severity === 'critical')) return 'failing';
  const rowErrors = Object.values(lastRun.nodeStats ?? {}).some((s) => s.errors > 0);
  const degrading = related.some((a) => a.severity !== 'info' && (a.target.modelId !== undefined || a.severity === 'warning'));
  return rowErrors || degrading ? 'degraded' : 'healthy';
}

export interface TraceContext {
  store: Store;
  connectors: ConnectorRegistry;
  /** Open and acknowledged alerts. */
  activeAlerts: Alert[];
  now?: number;
}

export function integrationTrace(pipeline: Pipeline, ctx: TraceContext): IntegrationTrace & { related: Alert[] } {
  const { store, connectors } = ctx;
  const now = ctx.now ?? Date.now();
  const runs = store.listRuns(pipeline.id, RUNS_SCANNED);
  // While a run is in progress the last finished one still describes the integration.
  const lastRun = runs.find((r) => r.status !== 'running') ?? runs[0];
  const stats = (id: string) => lastRun?.nodeStats[id] ?? NO_STATS;
  const graph = buildGraph(pipeline.nodes, pipeline.edges);
  const ordered = [...graph.order, ...graph.blocked].map((id) => graph.nodes.get(id)!);

  const steps: TraceStep[] = [];
  const destinations: TraceDestination[] = [];
  for (const node of ordered) {
    if (node.kind === 'source') continue;
    const s = stats(node.id);
    if (node.kind === 'destination') {
      const modelId = node.config?.modelId ?? '';
      destinations.push({
        nodeId: node.id,
        modelId,
        modelName: (modelId && store.getModel(modelId)?.name) || (modelId ? `missing model ${modelId}` : 'no model selected'),
        writeMode: node.config?.writeMode === 'append' ? 'append' : 'upsert',
        mappedFields: Array.isArray(node.config?.mappings) ? node.config.mappings.length : 0,
        rowsLastRun: s.rowsOut,
      });
    } else {
      steps.push({
        nodeId: node.id,
        label: node.label,
        kind: node.kind,
        summary: stepSummary(node, graph.incoming.get(node.id)?.length ?? 0),
        rowsIn: s.rowsIn,
        rowsOut: s.rowsOut,
        errors: s.errors,
      });
    }
  }

  const recent = runs.filter((r) => r.status !== 'running' && now - Date.parse(r.startedAt) <= DAY_MS);
  const durations = recent.filter((r) => r.finishedAt).map((r) => Date.parse(r.finishedAt!) - Date.parse(r.startedAt));
  const related = alertsFor(pipeline, ctx.activeAlerts);

  const trace: IntegrationTrace & { related: Alert[] } = {
    id: pipeline.id,
    name: pipeline.name,
    enabled: pipeline.enabled,
    schedule: pipeline.schedule,
    health: healthOf(pipeline, lastRun, related),
    sources: traceSources(pipeline, store, connectors, lastRun),
    steps,
    destinations,
    stats: {
      runs: recent.length,
      succeeded: recent.filter((r) => r.status === 'success').length,
      failed: recent.filter((r) => r.status === 'failed').length,
      rowsWritten: recent.reduce((n, r) => n + (r.rowsWritten || 0), 0),
      avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
    },
    openAlerts: related.length,
    related,
  };
  if (pipeline.description) trace.description = pipeline.description;
  if (lastRun) trace.lastRun = lastRun;
  return trace;
}

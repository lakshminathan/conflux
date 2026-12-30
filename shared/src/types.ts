/**
 * Conflux shared contracts. Server and web both import from '@conflux/shared'.
 * This file is the single source of truth for every DTO that crosses the API.
 */

import type { DomainConfig, ItemPlaceLinkRole, PlaceRole, Site } from './domain.ts';

export type Row = Record<string, unknown>;
export type FieldType = 'string' | 'number' | 'boolean' | 'datetime' | 'json';

// ───────────────────────────── Connectors ─────────────────────────────

export type ConnectorKind = 'kafka' | 'postgres' | 'mysql' | 'rest' | 'bigquery' | 'file' | 'simulator';

/** One input in a generically rendered config form. */
export interface ConfigField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'boolean' | 'select' | 'textarea' | 'json' | 'sql';
  required?: boolean;
  /** Secret values are stored server-side and returned as SECRET_MASK. */
  secret?: boolean;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
  default?: unknown;
}

export interface ConnectorSpec {
  kind: ConnectorKind;
  label: string;
  description: string;
  category: 'stream' | 'database' | 'api' | 'warehouse' | 'file' | 'demo';
  /** stream connectors are read incrementally with a cursor; batch ones are re-read each run. */
  mode: 'batch' | 'stream';
  /** Fields that define the connection itself (host, credentials…). */
  connectionFields: ConfigField[];
  /** Fields set per source node in a pipeline (topic, SQL query, path…). */
  sourceFields: ConfigField[];
}

/** Sent back in place of any secret config value. Sending it back on update means "keep existing". */
export const SECRET_MASK = '••••••••';

export interface TestResult {
  ok: boolean;
  message: string;
  at: string;
}

export interface Connection {
  id: string;
  name: string;
  kind: ConnectorKind;
  description?: string;
  config: Record<string, unknown>;
  lastTest?: TestResult;
  createdAt: string;
  updatedAt: string;
}

export interface ColumnInfo {
  name: string;
  type: FieldType;
}

export interface SampleResult {
  columns: ColumnInfo[];
  rows: Row[];
}

// ───────────────────────────── Destination models ─────────────────────────────

export const JOURNEY_STAGES = [
  'origin',
  'origin_port',
  'in_transit',
  'dest_port',
  'customs',
  'last_mile',
  'delivered',
] as const;
export type JourneyStage = (typeof JOURNEY_STAGES)[number];

export const STAGE_LABELS: Record<JourneyStage, string> = {
  origin: 'At origin',
  origin_port: 'Origin port',
  in_transit: 'In transit',
  dest_port: 'Destination port',
  customs: 'Customs',
  last_mile: 'Last mile',
  delivered: 'Delivered',
};

export const TRANSPORT_MODES = ['sea', 'air', 'road', 'rail'] as const;
export type TransportMode = (typeof TRANSPORT_MODES)[number];

/**
 * A semantic role tells the tracker what a model field means. A model is
 * "trackable" when it maps at least: trackingId, originLat, originLng, destLat, destLng.
 * `stage` and `mode` values are resolved against the domain configuration (StageDef / ModeDef id, label or alias;
 * see domain.ts). JOURNEY_STAGES / TRANSPORT_MODES above are only the ids of the default configuration.
 */
export const SEMANTIC_ROLES = [
  'trackingId',
  'description',
  'status',
  'stage',
  'mode',
  'originName',
  'originCountry',
  'originLat',
  'originLng',
  'destName',
  'destCountry',
  'destLat',
  'destLng',
  'currentLat',
  'currentLng',
  'departedAt',
  'eta',
  'carrier',
  'vehicleId',
  'quantity',
  'weightKg',
] as const;
export type SemanticRole = (typeof SEMANTIC_ROLES)[number];

export const REQUIRED_TRACKING_ROLES: SemanticRole[] = ['trackingId', 'originLat', 'originLng', 'destLat', 'destLng'];

export interface ModelField {
  name: string;
  type: FieldType;
  required?: boolean;
  /** Item roles (SEMANTIC_ROLES + ITEM_PLACE_LINK_ROLES) make a model trackable; PLACE_ROLES make it a place model. See domain.ts. */
  role?: SemanticRole | ItemPlaceLinkRole | PlaceRole;
  description?: string;
}

export interface DataModel {
  id: string;
  name: string;
  description?: string;
  /** Field names forming the upsert key. */
  primaryKey: string[];
  fields: ModelField[];
  createdAt: string;
  updatedAt: string;
  /** Server-computed. */
  recordCount?: number;
  /** Server-computed: all REQUIRED_TRACKING_ROLES are mapped. */
  trackable?: boolean;
  /** Server-computed: all REQUIRED_PLACE_ROLES are mapped, so its records are places (see domain.ts). */
  placeModel?: boolean;
}

export interface RecordsPage {
  rows: Row[];
  total: number;
}

// ───────────────────────────── Pipelines ─────────────────────────────

export type NodeKind = 'source' | 'filter' | 'map' | 'join' | 'aggregate' | 'union' | 'dedupe' | 'sort' | 'destination';

export interface SourceConfig {
  connectionId: string;
  /** Values for the connector's ConnectorSpec.sourceFields. */
  options: Record<string, unknown>;
  /** Max rows read per run (default 5000). */
  limit?: number;
}
export interface FilterConfig {
  /** Rows are kept when this expression is truthy. */
  expression: string;
}
export interface MapConfig {
  /** extend = keep incoming fields and add/overwrite; replace = output only the listed fields. */
  mode: 'extend' | 'replace';
  fields: { name: string; expression: string }[];
  /** Field names removed from the output (extend mode). */
  drop?: string[];
}
export interface JoinConfig {
  type: 'inner' | 'left' | 'full';
  /** Expression evaluated on rows arriving at target handle "left". */
  leftKey: string;
  /** Expression evaluated on rows arriving at target handle "right". */
  rightKey: string;
  /** Prefix for right-side fields; when empty, right fields overwrite left on name clash. */
  rightPrefix?: string;
}
export type AggregateFn = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'first' | 'last' | 'collect';
export interface AggregateConfig {
  groupBy: string[];
  aggregations: { name: string; fn: AggregateFn; expression?: string }[];
}
export interface UnionConfig {}
export interface DedupeConfig {
  keys: string[];
  keep: 'first' | 'last';
  /** Optional expression; rows are ordered by it before keep is applied. */
  orderBy?: string;
}
export interface SortConfig {
  by: { expression: string; dir: 'asc' | 'desc' }[];
  limit?: number;
}
export interface DestinationConfig {
  modelId: string;
  /** One entry per model field that should be written. */
  mappings: { field: string; expression: string }[];
  writeMode: 'upsert' | 'append';
}

export interface NodeConfigMap {
  source: SourceConfig;
  filter: FilterConfig;
  map: MapConfig;
  join: JoinConfig;
  aggregate: AggregateConfig;
  union: UnionConfig;
  dedupe: DedupeConfig;
  sort: SortConfig;
  destination: DestinationConfig;
}

export type PipelineNode = {
  [K in NodeKind]: {
    id: string;
    kind: K;
    label: string;
    position: { x: number; y: number };
    config: NodeConfigMap[K];
  };
}[NodeKind];

export interface PipelineEdge {
  id: string;
  source: string;
  target: string;
  /** Only meaningful for join targets: 'left' | 'right'. */
  targetHandle?: string | null;
}

export interface PipelineSchedule {
  mode: 'manual' | 'interval';
  intervalSec?: number;
}

export interface Pipeline {
  id: string;
  name: string;
  description?: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  schedule: PipelineSchedule;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** Server-computed. */
  lastRun?: PipelineRun;
}

/** Body for create/update: server assigns id and timestamps. */
export type PipelineDraft = Omit<Pipeline, 'id' | 'createdAt' | 'updatedAt' | 'lastRun'> & { id?: string };

export interface NodeStats {
  rowsIn: number;
  rowsOut: number;
  errors: number;
  ms: number;
  /** First error message, when errors > 0 or the node failed. */
  error?: string;
}

export interface PipelineRun {
  id: string;
  pipelineId: string;
  status: 'running' | 'success' | 'failed';
  trigger: 'manual' | 'schedule';
  startedAt: string;
  finishedAt?: string;
  nodeStats: Record<string, NodeStats>;
  rowsWritten: number;
  error?: string;
}

export interface PreviewRequest {
  pipeline: PipelineDraft;
  /** Preview everything upstream of (and including) this node; all nodes when omitted. */
  nodeId?: string;
  /** Rows returned per node (default 50). */
  limit?: number;
}

export interface NodePreview {
  columns: ColumnInfo[];
  rows: Row[];
  rowCount: number;
  ms: number;
  error?: string;
  /** Per-row problems (expression failures, model validation) — first few only. */
  warnings?: string[];
}

export interface PreviewResult {
  nodes: Record<string, NodePreview>;
}

export interface ValidationIssue {
  nodeId?: string;
  severity: 'error' | 'warning';
  message: string;
}

// ───────────────────────────── Lineage & tracking ─────────────────────────────

export interface LineageSource {
  nodeId: string;
  nodeLabel: string;
  connectionId: string;
  connectionName: string;
  kind: ConnectorKind;
}

/** How one stored record was produced. */
export interface Lineage {
  pipelineId: string;
  pipelineName: string;
  runId: string;
  /** The source nodes whose rows contributed to this record. */
  sources: LineageSource[];
  /** Ordered node labels the record passed through, source(s) first, destination last. */
  steps: { nodeId: string; label: string; kind: NodeKind }[];
}

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface Place extends GeoPoint {
  name?: string;
  /** ISO 3166-1 alpha-2. */
  country?: string;
}

export interface Shipment {
  /** Value of the trackingId role. */
  id: string;
  modelId: string;
  /** Primary-key string of the underlying record. */
  recordKey: string;
  description?: string;
  status?: string;
  /** Resolved StageDef.id from the domain configuration (see domain.ts). */
  stage: string;
  /** Resolved ModeDef.id from the domain configuration. */
  mode: string;
  /** `${modelId}|${recordKey}` of the linked Site, when one is linked by id or by proximity. */
  originSiteId?: string;
  destSiteId?: string;
  currentSiteId?: string;
  origin: Place;
  destination: Place;
  /** Last reported position; absent when the model has no currentLat/currentLng or they are null. */
  position?: GeoPoint;
  /** 0..1 along the whole journey, server-estimated. */
  progress: number;
  departedAt?: string;
  eta?: string;
  carrier?: string;
  vehicleId?: string;
  quantity?: number;
  weightKg?: number;
  /** origin.country and destination.country are both known and differ. */
  international: boolean;
  updatedAt: string;
  /** The full destination-model record. */
  record: Row;
}

export interface ShipmentEvent {
  id: string;
  at: string;
  stage?: string;
  position?: GeoPoint;
  /** Field-level changes in this write; empty `from` on first insert. */
  changes: Record<string, { from?: unknown; to: unknown }>;
  lineage: Lineage;
}

export interface ShipmentDetail {
  shipment: Shipment;
  /** Oldest first. */
  events: ShipmentEvent[];
  /** Distinct lineages that have written this record (usually one). */
  lineage: Lineage[];
}

export interface Overview {
  connections: number;
  models: number;
  pipelines: number;
  records: number;
  shipments: number;
  inTransit: number;
  delivered: number;
  international: number;
  recentRuns: PipelineRun[];
}

// ───────────────────────────── Server-sent events ─────────────────────────────

/** Streamed from GET /api/events as `data: <json>\n\n`. */
export type ServerEvent =
  | { type: 'hello'; at: string }
  | { type: 'run'; run: PipelineRun }
  | { type: 'records'; modelId: string; keys: string[] }
  | { type: 'shipments'; shipments: Shipment[] }
  | { type: 'alert'; alert: Alert }
  | { type: 'sites'; sites: Site[] }
  | { type: 'domain'; domain: DomainConfig };

// ───────────────────────────── REST surface ─────────────────────────────
/**
 * All routes are JSON under /api. Errors: HTTP 4xx/5xx with body { error: string }.
 *
 * GET    /api/overview                              → Overview
 * GET    /api/connectors                            → ConnectorSpec[]
 * GET    /api/connections                           → Connection[]            (secrets masked)
 * POST   /api/connections        {name,kind,description?,config} → Connection
 * GET    /api/connections/:id                       → Connection
 * PUT    /api/connections/:id    {name,description?,config}      → Connection
 * DELETE /api/connections/:id                       → { ok: true }             (409 if used by a pipeline)
 * POST   /api/connections/test   {kind,config,id?}  → TestResult               (id lets masked secrets resolve)
 * POST   /api/connections/:id/sample {options,limit?} → SampleResult
 *
 * GET    /api/models                                → DataModel[]
 * POST   /api/models             {name,description?,primaryKey,fields} → DataModel
 * GET    /api/models/:id                            → DataModel
 * PUT    /api/models/:id         {name,description?,primaryKey,fields} → DataModel
 * DELETE /api/models/:id                            → { ok: true }             (409 if used by a pipeline)
 * GET    /api/models/:id/records?limit&offset&q     → RecordsPage
 * DELETE /api/models/:id/records                    → { ok: true }
 *
 * GET    /api/pipelines                             → Pipeline[]
 * POST   /api/pipelines          PipelineDraft      → Pipeline
 * GET    /api/pipelines/:id                         → Pipeline
 * PUT    /api/pipelines/:id      PipelineDraft      → Pipeline
 * DELETE /api/pipelines/:id                         → { ok: true }
 * POST   /api/pipelines/validate PipelineDraft      → ValidationIssue[]
 * POST   /api/pipelines/preview  PreviewRequest     → PreviewResult            (never writes, never moves cursors)
 * POST   /api/pipelines/:id/run                     → PipelineRun              (awaits completion)
 * GET    /api/pipelines/:id/runs?limit              → PipelineRun[]            (newest first)
 *
 * GET    /api/tracking/shipments?modelId            → Shipment[]               (all trackable models when omitted)
 * GET    /api/tracking/shipments/:modelId/:recordKey → ShipmentDetail
 *
 * POST   /api/demo/reset                            → { ok: true }             (wipe and re-seed demo content)
 * GET    /api/events                                → text/event-stream of ServerEvent
 */
export const API_BASE = '/api';

// ═════════════════════════ Traceability (open interface) ═════════════════════════
/**
 * Versioned, read-only, documented by an OpenAPI 3.1 document. Mounted at /api/trace/v1.
 * "Integration" is the external name for a pipeline: sources → mechanism (steps) → destination model(s).
 *
 * GET /api/trace/v1/openapi.json                         → OpenAPI 3.1 document describing every route below
 * GET /api/trace/v1/integrations                         → IntegrationTrace[]
 * GET /api/trace/v1/integrations/:id                     → IntegrationTraceDetail
 * GET /api/trace/v1/integrations/:id/runs?limit          → PipelineRun[]
 * GET /api/trace/v1/integrations/:id/openlineage?limit   → OpenLineage RunEvent[] (START/COMPLETE/FAIL per recent run)
 * GET /api/trace/v1/connections/:id                      → ConnectionTrace
 * GET /api/trace/v1/models/:id                           → ModelTrace
 * GET /api/trace/v1/records/:modelId/:recordKey          → RecordTrace
 * When env CONFLUX_TRACE_API_KEY is set, every trace route requires header `Authorization: Bearer <key>` (401 otherwise),
 * except requests coming from the app's own UI origin.
 */
export type HealthStatus = 'healthy' | 'degraded' | 'failing' | 'idle';

export interface TraceSource {
  nodeId: string;
  nodeLabel: string;
  connectionId: string;
  connectionName: string;
  kind: ConnectorKind;
  mode: 'batch' | 'stream';
  /** Human summary of the source options, e.g. "topic orders" / "feed vessel_positions" / "SELECT … FROM po". */
  detail: string;
  rowsLastRun: number;
}

export interface TraceStep {
  nodeId: string;
  label: string;
  kind: NodeKind;
  /** One-line description of what the step does (expression, join keys, group-by…). */
  summary: string;
  rowsIn: number;
  rowsOut: number;
  errors: number;
}

export interface TraceDestination {
  nodeId: string;
  modelId: string;
  modelName: string;
  writeMode: 'upsert' | 'append';
  mappedFields: number;
  rowsLastRun: number;
}

export interface IntegrationTrace {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  schedule: PipelineSchedule;
  health: HealthStatus;
  sources: TraceSource[];
  /** Transform steps only (no sources/destinations), in topological order. */
  steps: TraceStep[];
  destinations: TraceDestination[];
  lastRun?: PipelineRun;
  /** Over the last 24h of stored runs. */
  stats: { runs: number; succeeded: number; failed: number; rowsWritten: number; avgDurationMs: number };
  openAlerts: number;
}

/** Where one destination field comes from. Best effort: derived by following expressions back through the graph. */
export interface FieldLineage {
  modelId: string;
  field: string;
  expression: string;
  /** Source columns this field ultimately depends on. */
  origins: { sourceNodeId: string; connectionName: string; column: string }[];
  /** Step labels that computed or reshaped it on the way, upstream first. */
  via: string[];
}

export interface IntegrationTraceDetail extends IntegrationTrace {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  fieldLineage: FieldLineage[];
  recentRuns: PipelineRun[];
  alerts: Alert[];
}

export interface ConnectionTrace {
  connection: Connection;
  integrations: { id: string; name: string; health: HealthStatus; models: { id: string; name: string }[] }[];
}

export interface ModelTrace {
  model: DataModel;
  integrations: { id: string; name: string; health: HealthStatus; sources: TraceSource[] }[];
  checks: CheckResult[];
}

export interface RecordTrace {
  modelId: string;
  recordKey: string;
  record: Row;
  updatedAt: string;
  lineage: Lineage[];
  /** Oldest first. */
  history: { id: string; at: string; changes: Record<string, { from?: unknown; to: unknown }>; lineage: Lineage }[];
  /** Results of row-level checks for this record. */
  violations: { checkId: string; checkName: string; severity: Severity; message: string }[];
}

// ═════════════════════════ Checks, bounds & alerting ═════════════════════════

export type Severity = 'info' | 'warning' | 'critical';

/**
 * A check states what "right" looks like. When it is violated an alert opens; when it passes again the alert resolves.
 *   row_rule     every record of a model must satisfy `expression` (truthy = right)
 *   bounds       a numeric/datetime model field must stay within [min, max] (either side optional)
 *   required     listed model fields must be non-null and non-empty
 *   freshness    the model must have received a write within maxAgeSec
 *   volume       rows written per run of a pipeline must be within [minRows, maxRows]
 *   run_failure  a pipeline (or any pipeline when pipelineId is absent) must not fail `consecutive` times in a row
 *   error_rate   row errors / rows read in a run must stay under maxErrorPct
 *   connection   a connection (or every connection when absent) must pass its connectivity test, probed every intervalSec
 */
export type CheckSpec =
  | { kind: 'row_rule'; modelId: string; expression: string; /** tolerated share of violating records, 0..100 (default 0) */ tolerancePct?: number }
  | { kind: 'bounds'; modelId: string; field: string; min?: number | string; max?: number | string; tolerancePct?: number }
  | { kind: 'required'; modelId: string; fields: string[]; tolerancePct?: number }
  | { kind: 'freshness'; modelId: string; maxAgeSec: number }
  | { kind: 'volume'; pipelineId: string; minRows?: number; maxRows?: number }
  | { kind: 'run_failure'; pipelineId?: string; consecutive: number }
  | { kind: 'error_rate'; pipelineId?: string; maxErrorPct: number }
  | { kind: 'connection'; connectionId?: string; intervalSec: number };
export type CheckKind = CheckSpec['kind'];

export interface Check {
  id: string;
  name: string;
  description?: string;
  severity: Severity;
  enabled: boolean;
  spec: CheckSpec;
  createdAt: string;
  updatedAt: string;
  /** Server-computed. */
  lastResult?: CheckResult;
}
export type CheckDraft = Pick<Check, 'name' | 'description' | 'severity' | 'enabled' | 'spec'>;

export interface CheckResult {
  checkId: string;
  status: 'pass' | 'fail' | 'error';
  evaluatedAt: string;
  message: string;
  /** Records / runs / connections examined and how many violated. */
  examined: number;
  violations: number;
  /** Up to 20 offending record keys (model checks) for drill-down. */
  sampleKeys?: string[];
  /** Target the result applies to when a check fans out (pipeline or connection id). */
  targetId?: string;
}

export interface Alert {
  id: string;
  checkId: string;
  checkName: string;
  kind: CheckKind;
  severity: Severity;
  status: 'open' | 'acknowledged' | 'resolved';
  message: string;
  /** What it is about — exactly one is set for fanned-out checks; model checks set modelId. */
  target: { modelId?: string; pipelineId?: string; connectionId?: string; name: string };
  openedAt: string;
  lastSeenAt: string;
  acknowledgedAt?: string;
  resolvedAt?: string;
  /** How many evaluations have failed since it opened. */
  occurrences: number;
  violations: number;
  sampleKeys?: string[];
}

/** Where alerts are delivered in addition to the in-app list. */
export interface AlertChannel {
  id: string;
  name: string;
  type: 'webhook';
  /** JSON POST of { event: 'opened' | 'resolved', alert } is sent here. */
  url: string;
  minSeverity: Severity;
  /** Also notify when an alert resolves. */
  notifyResolved: boolean;
  enabled: boolean;
  lastDelivery?: { ok: boolean; at: string; message: string };
}
export type AlertChannelDraft = Pick<AlertChannel, 'name' | 'type' | 'url' | 'minSeverity' | 'notifyResolved' | 'enabled'>;

export interface AlertSummary {
  open: number;
  acknowledged: number;
  bySeverity: Record<Severity, number>;
}

/** Additional server-sent event (GET /api/events): { type: 'alert', alert } whenever an alert opens, changes or resolves. */
export type AlertEvent = { type: 'alert'; alert: Alert };

/**
 * GET    /api/checks                      → Check[]
 * POST   /api/checks        CheckDraft    → Check
 * PUT    /api/checks/:id    CheckDraft    → Check
 * DELETE /api/checks/:id                  → { ok: true }            (resolves its open alerts)
 * POST   /api/checks/evaluate CheckDraft  → CheckResult[]           (dry run: no alert is opened, nothing stored)
 * POST   /api/checks/:id/run              → CheckResult[]           (evaluate now, open/resolve alerts)
 * GET    /api/alerts?status&limit         → Alert[]                 (newest first; status = open|acknowledged|resolved|active, active = open+acknowledged)
 * GET    /api/alerts/summary              → AlertSummary
 * POST   /api/alerts/:id/acknowledge      → Alert
 * POST   /api/alerts/:id/resolve          → Alert                   (manual resolve; reopens if the check still fails later)
 * GET    /api/channels                    → AlertChannel[]
 * POST   /api/channels      AlertChannelDraft → AlertChannel
 * PUT    /api/channels/:id  AlertChannelDraft → AlertChannel
 * DELETE /api/channels/:id                → { ok: true }
 * POST   /api/channels/:id/test           → { ok: boolean; message: string }   (sends a sample payload)
 */

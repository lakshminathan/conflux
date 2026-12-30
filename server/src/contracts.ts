/**
 * Internal server contracts. Three modules meet here and must not import each
 * other's internals:
 *   connectors/  implements Connector + exports `connectors` registry   (connectors/index.ts)
 *   store.ts     implements Store on node:sqlite                        (createStore)
 *   engine/      implements Engine using only Store + ConnectorRegistry (createEngine)
 */
import type {
  Alert,
  AlertChannel,
  Asset,
  AlertChannelDraft,
  Check,
  CheckDraft,
  CheckResult,
  Connection,
  ConnectorKind,
  ConnectorSpec,
  DataModel,
  DomainConfig,
  Lineage,
  Pipeline,
  PipelineDraft,
  PipelineRun,
  PreviewRequest,
  PreviewResult,
  RecordsPage,
  Row,
  ServerEvent,
  ShipmentEvent,
  TestResult,
  ValidationIssue,
} from '@conflux/shared';

// ───────────── connectors ─────────────

export interface SourceReadContext {
  /** Connection config with real (unmasked) secrets. */
  config: Record<string, unknown>;
  /** Source-node options (ConnectorSpec.sourceFields values). */
  options: Record<string, unknown>;
  limit: number;
  /** Opaque position returned by the previous read of this (pipeline, node); undefined on first read. */
  cursor?: unknown;
  /** True for previews/samples: must be side-effect free (no offset commits) and fast. */
  preview: boolean;
}

export interface SourceReadResult {
  rows: Row[];
  /** New cursor to persist (stream connectors). Omit to leave unchanged. */
  cursor?: unknown;
}

export interface Connector {
  spec: ConnectorSpec;
  test(config: Record<string, unknown>): Promise<Omit<TestResult, 'at'>>;
  read(ctx: SourceReadContext): Promise<SourceReadResult>;
}

export type ConnectorRegistry = Record<ConnectorKind, Connector>;

// ───────────── store ─────────────

export interface WriteRecord {
  data: Row;
  lineage: Lineage;
}

export interface WriteSummary {
  inserted: number;
  updated: number;
  unchanged: number;
  /** Primary-key strings of inserted or updated records. */
  changedKeys: string[];
}

export interface StoredRecord {
  key: string;
  data: Row;
  updatedAt: string;
}

export interface Store {
  // connections — `unmasked` returns real secrets (server-internal use only)
  listConnections(): Connection[];
  getConnection(id: string, opts?: { unmasked?: boolean }): Connection | undefined;
  createConnection(input: { name: string; kind: ConnectorKind; description?: string; config: Record<string, unknown> }): Connection;
  /** SECRET_MASK values in config keep the stored secret. */
  updateConnection(id: string, input: { name: string; description?: string; config: Record<string, unknown> }): Connection;
  deleteConnection(id: string): void;
  setConnectionTest(id: string, result: TestResult): void;

  // models
  listModels(): DataModel[];
  getModel(id: string): DataModel | undefined;
  createModel(input: Pick<DataModel, 'name' | 'description' | 'primaryKey' | 'fields'>): DataModel;
  updateModel(id: string, input: Pick<DataModel, 'name' | 'description' | 'primaryKey' | 'fields'>): DataModel;
  deleteModel(id: string): void;

  // records
  /** Upsert by the model's primary key (append mode generates a unique key). Records a ShipmentEvent-style history entry per insert/update. */
  writeRecords(modelId: string, records: WriteRecord[], mode: 'upsert' | 'append'): WriteSummary;
  listRecords(modelId: string, opts?: { limit?: number; offset?: number; q?: string }): RecordsPage;
  allRecords(modelId: string): StoredRecord[];
  getRecord(modelId: string, key: string): StoredRecord | undefined;
  /** History for one record, oldest first. `stage`/`position` are filled by the tracking layer, not the store. */
  recordHistory(modelId: string, key: string): Omit<ShipmentEvent, 'stage' | 'position'>[];
  /**
   * Removes one record and its history. False when there was no such record.
   * A per-place look stored for the record (DomainConfig.placeAppearance) goes with it; so do those of every record
   * of a model when it is cleared or deleted. getDomain() then returns a new object: publish a 'domain' event.
   */
  deleteRecord(modelId: string, key: string): boolean;
  clearRecords(modelId: string): void;
  countRecords(modelId?: string): number;
  /**
   * A counter for caches, not persisted (it starts at 0 with each process). Without an argument: grows whenever
   * any model or record is created, changed or removed. With a model id: the value the counter had when that
   * model's definition or records last changed, 0 when they have not changed since start.
   */
  revision(modelId?: string): number;

  // domain configuration (singleton)
  /** The stored configuration, or DEFAULT_DOMAIN when none was saved. The same object until it changes: do not mutate it. */
  getDomain(): DomainConfig;
  /** Stores a configuration that was validated first (domain.ts) and stamps `updatedAt`. */
  setDomain(config: DomainConfig): DomainConfig;
  /** Back to DEFAULT_DOMAIN. Uploaded assets are kept. */
  resetDomain(): DomainConfig;

  // uploaded 3D models — bytes live on disk next to the database, metadata in the database
  /** Newest first. `usedBy` is not filled in here. */
  listAssets(): Asset[];
  getAsset(id: string): Asset | undefined;
  /** Stores bytes that were validated first (glb.ts) under a generated id. */
  createAsset(input: { name: string; fileName: string; bytes: Buffer }): Asset;
  renameAsset(id: string, name: string): Asset;
  deleteAsset(id: string): void;
  /** The stored bytes; undefined when the asset or its file is gone. */
  readAsset(id: string): Buffer | undefined;

  // pipelines
  listPipelines(): Pipeline[];
  getPipeline(id: string): Pipeline | undefined;
  createPipeline(draft: PipelineDraft): Pipeline;
  updatePipeline(id: string, draft: PipelineDraft): Pipeline;
  deletePipeline(id: string): void;

  // runs & cursors
  saveRun(run: PipelineRun): void;
  listRuns(pipelineId?: string, limit?: number): PipelineRun[];
  getCursor(pipelineId: string, nodeId: string): unknown;
  setCursor(pipelineId: string, nodeId: string, cursor: unknown): void;
  clearCursors(pipelineId: string): void;

  /**
   * When a model last received a delivery of at least one row through writeRecords, whether or not any value
   * changed; undefined when it holds no records and has had none since it was last cleared.
   */
  latestRecordAt(modelId: string): string | undefined;

  // checks — drafts are stored as given: validate them first (quality/validate.ts)
  /** Every check, oldest first, each with `lastResult` (the worst of its latest per-target results). */
  listChecks(): Check[];
  getCheck(id: string): Check | undefined;
  createCheck(draft: CheckDraft): Check;
  updateCheck(id: string, draft: CheckDraft): Check;
  /** Removes the check and its stored results. Its alerts stay as history: resolve them first. */
  deleteCheck(id: string): void;
  /** Keeps the latest result per (check, target). */
  saveCheckResult(result: CheckResult): void;
  listCheckResults(checkId?: string): CheckResult[];
  /** Drops the results of a check — all of them, or only the one for `targetId`. */
  deleteCheckResults(checkId: string, targetId?: string): void;

  // alerts
  /** Insert or replace by id. */
  saveAlert(alert: Alert): void;
  getAlert(id: string): Alert | undefined;
  /** Newest first (by openedAt). `active` = open + acknowledged. */
  listAlerts(opts?: { status?: Alert['status'] | 'active'; checkId?: string; limit?: number }): Alert[];
  /** Deletes all but the `keep` most recently resolved alerts. */
  trimResolvedAlerts(keep: number): void;

  // alert channels
  listChannels(): AlertChannel[];
  getChannel(id: string): AlertChannel | undefined;
  createChannel(draft: AlertChannelDraft): AlertChannel;
  updateChannel(id: string, draft: AlertChannelDraft): AlertChannel;
  deleteChannel(id: string): void;
  setChannelDelivery(id: string, delivery: NonNullable<AlertChannel['lastDelivery']>): void;

  // small key/value flags (e.g. "demo checks were seeded")
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;

  /** Remove everything, the domain configuration and uploaded asset files included (used by demo reset). */
  wipe(): void;
}

export interface EventBus {
  publish(event: ServerEvent): void;
  subscribe(listener: (event: ServerEvent) => void): () => void;
}

// ───────────── engine ─────────────

export interface Engine {
  validate(draft: PipelineDraft): ValidationIssue[];
  /** Never writes records, never persists cursors. Per-node failures are reported in NodePreview.error, not thrown. */
  preview(req: PreviewRequest): Promise<PreviewResult>;
  /** Executes, writes to destination models, persists cursors and the run, publishes 'run' + 'records' events. Never throws for pipeline errors — returns a failed run. */
  run(pipelineId: string, trigger: 'manual' | 'schedule'): Promise<PipelineRun>;
  /** Start/refresh interval timers for enabled pipelines with schedule.mode === 'interval'. Call after any pipeline change. Skips a tick while the previous run of that pipeline is still going. */
  syncSchedules(): void;
  stop(): void;
}

export interface EngineDeps {
  store: Store;
  connectors: ConnectorRegistry;
  bus: EventBus;
  /** The current domain configuration, for preview warnings about stage / mode values. Defaults to the store's. */
  domain?: () => DomainConfig;
}

/** Thrown by route handlers / store for expected failures; mapped to { error } with this status. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type { ConnectorSpec };

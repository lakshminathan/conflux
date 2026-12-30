import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_DOMAIN,
  ITEM_PLACE_LINK_ROLES,
  PLACE_ROLES,
  REQUIRED_PLACE_ROLES,
  REQUIRED_TRACKING_ROLES,
  SECRET_MASK,
  SEMANTIC_ROLES,
  parseDate,
} from '@conflux/shared';
import type {
  Alert,
  AlertChannel,
  AlertChannelDraft,
  Asset,
  Check,
  CheckDraft,
  CheckResult,
  Connection,
  ConnectorKind,
  DataModel,
  DomainConfig,
  FieldType,
  Lineage,
  ModelField,
  Pipeline,
  PipelineDraft,
  PipelineRun,
  Row,
  ShipmentEvent,
  TestResult,
} from '@conflux/shared';
import { HttpError } from './contracts.ts';
import type { Store, StoredRecord, WriteRecord, WriteSummary } from './contracts.ts';

const FIELD_TYPES: FieldType[] = ['string', 'number', 'boolean', 'datetime', 'json'];
const MAX_HISTORY_PER_RECORD = 200;
export const MAX_RUNS_PER_PIPELINE = 100;
/** meta key holding when a model last received a delivery (see writeRecords / latestRecordAt). */
const deliveryKey = (modelId: string) => `delivery:${modelId}`;

type DbRow = Record<string, unknown>;
type ModelInput = Pick<DataModel, 'name' | 'description' | 'primaryKey' | 'fields'>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  description TEXT,
  config TEXT NOT NULL,
  last_test TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  primary_key TEXT NOT NULL,
  fields TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  model_id TEXT NOT NULL,
  key TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (model_id, key)
);
CREATE INDEX IF NOT EXISTS records_by_rev ON records (model_id, rev DESC);
CREATE TABLE IF NOT EXISTS history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  key TEXT NOT NULL,
  at TEXT NOT NULL,
  changes TEXT NOT NULL,
  lineage TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS history_by_record ON history (model_id, key, seq);
CREATE TABLE IF NOT EXISTS pipelines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  nodes TEXT NOT NULL,
  edges TEXT NOT NULL,
  schedule TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  pipeline_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_pipeline ON runs (pipeline_id, started_at DESC, seq DESC);
CREATE TABLE IF NOT EXISTS cursors (
  pipeline_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  cursor TEXT NOT NULL,
  PRIMARY KEY (pipeline_id, node_id)
);
CREATE TABLE IF NOT EXISTS checks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  severity TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  spec TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS check_results (
  check_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  evaluated_at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (check_id, target_id)
);
CREATE TABLE IF NOT EXISTS alerts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  check_id TEXT NOT NULL,
  status TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  resolved_at TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS alerts_by_status ON alerts (status, opened_at DESC, seq DESC);
CREATE INDEX IF NOT EXISTS alerts_by_check ON alerts (check_id, status);
CREATE TABLE IF NOT EXISTS alert_channels (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  last_delivery TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS domain_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_at TEXT NOT NULL
);
`;

const ITEM_ROLES: readonly string[] = [...SEMANTIC_ROLES, ...ITEM_PLACE_LINK_ROLES];
const ALL_ROLES: readonly string[] = [...ITEM_ROLES, ...PLACE_ROLES];

/**
 * Where the uploaded models of a database live: `assets/` next to the default `conflux.db`, and
 * `<name>.assets/` next to any other database file, so two databases in one directory never share files.
 * Undefined for an in-memory database (bytes are then kept in memory).
 */
export function assetsDirFor(dbPath: string): string | undefined {
  if (dbPath === ':memory:' || dbPath === '') return undefined;
  const full = resolve(dbPath);
  const name = basename(full, extname(full));
  return join(dirname(full), name === 'conflux' ? 'assets' : `${name}.assets`);
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string') return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** JSON with object keys sorted, so equal values always serialise identically. */
function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * Same reading as the expression language's toDate(): zone-less strings are UTC wherever the server runs,
 * YYYYMMDD and bare years are calendar dates, other numbers are epoch seconds or milliseconds.
 */
function toIso(value: unknown): string | null {
  if (!(value instanceof Date) && typeof value !== 'number' && typeof value !== 'string') return null;
  const date = parseDate(value);
  return date === null ? null : date.toISOString();
}

export function coerceValue(value: unknown, type: FieldType): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'string':
      if (typeof value === 'string') return value;
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    case 'number': {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      if (typeof value === 'bigint') return Number(value);
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (typeof value === 'string') {
        const s = value.trim();
        if (!s) return null;
        const n = Number(s);
        return Number.isFinite(n) ? n : null;
      }
      return null;
    }
    case 'boolean': {
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return Number.isNaN(value) ? null : value !== 0;
      if (typeof value === 'string') {
        const s = value.trim().toLowerCase();
        if (['true', '1', 'yes', 'y', 't', 'on'].includes(s)) return true;
        if (['false', '0', 'no', 'n', 'f', 'off'].includes(s)) return false;
      }
      return null;
    }
    case 'datetime':
      return toIso(value);
    case 'json': {
      if (typeof value === 'string') {
        const s = value.trim();
        if (s.startsWith('{') || s.startsWith('[')) {
          try {
            return JSON.parse(s);
          } catch {
            return value;
          }
        }
        return value;
      }
      try {
        const text = JSON.stringify(value);
        return text === undefined ? null : JSON.parse(text);
      } catch {
        return null;
      }
    }
  }
}

function keyPart(value: unknown, type: FieldType | undefined): string {
  // JSON-typed keys keep their JSON form, so the string "1" and the number 1 stay different records.
  return type === 'json' || typeof value === 'object' ? stableStringify(value) : String(value);
}

/**
 * Record key for a primary key. A single field keeps its plain text (readable in URLs); in composite
 * keys the separator is escaped inside each part, so ['X|Y', 'Z'] and ['X', 'Y|Z'] cannot collide.
 */
export function recordKey(parts: unknown[], types: (FieldType | undefined)[]): string {
  if (parts.length === 1) return keyPart(parts[0], types[0]);
  return parts.map((p, i) => keyPart(p, types[i]).replace(/[\\|]/g, (c) => `\\${c}`)).join('|');
}

function validateModelInput(input: ModelInput): ModelInput {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Model body must be an object');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new HttpError(400, 'Model name is required');
  if (!Array.isArray(input.fields) || input.fields.length === 0) {
    throw new HttpError(400, 'A model needs at least one field');
  }
  const seenNames = new Set<string>();
  const seenRoles = new Set<string>();
  const fields: ModelField[] = input.fields.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, `Field #${i + 1} must be an object`);
    const fieldName = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!fieldName) throw new HttpError(400, `Field #${i + 1} has no name`);
    if (seenNames.has(fieldName)) throw new HttpError(400, `Duplicate field name "${fieldName}"`);
    seenNames.add(fieldName);
    if (!FIELD_TYPES.includes(raw.type)) {
      throw new HttpError(400, `Field "${fieldName}" has an invalid type "${String(raw.type)}"`);
    }
    const field: ModelField = { name: fieldName, type: raw.type };
    if (raw.required) field.required = true;
    if (raw.role !== undefined && raw.role !== null && (raw.role as string) !== '') {
      if (!ALL_ROLES.includes(raw.role)) {
        throw new HttpError(400, `Field "${fieldName}" has an unknown role "${String(raw.role)}"`);
      }
      if (seenRoles.has(raw.role)) {
        throw new HttpError(400, `Role "${raw.role}" is assigned to more than one field`);
      }
      seenRoles.add(raw.role);
      field.role = raw.role;
    }
    if (typeof raw.description === 'string' && raw.description.trim()) field.description = raw.description.trim();
    return field;
  });
  // An item travels between places; one record cannot be both.
  const itemRoles = fields.filter((f) => f.role && ITEM_ROLES.includes(f.role));
  const placeRoles = fields.filter((f) => f.role && (PLACE_ROLES as readonly string[]).includes(f.role));
  if (itemRoles.length && placeRoles.length) {
    const show = (list: ModelField[]) => list.slice(0, 3).map((f) => `"${f.name}" (${f.role})`).join(', ') + (list.length > 3 ? '…' : '');
    throw new HttpError(
      400,
      `A model describes either tracked items or places, not both: this one has item roles on ${show(itemRoles)} and place roles on ${show(placeRoles)}. ` +
        'Use two models — one for the items and one for the places — and link them with the originPlaceId / destPlaceId / currentPlaceId roles.',
    );
  }
  if (!Array.isArray(input.primaryKey) || input.primaryKey.length === 0) {
    throw new HttpError(400, 'A model needs at least one primary-key field');
  }
  const primaryKey: string[] = [];
  for (const raw of input.primaryKey) {
    const pk = typeof raw === 'string' ? raw.trim() : '';
    if (!seenNames.has(pk)) throw new HttpError(400, `Primary-key field "${String(raw)}" is not a field of the model`);
    if (!primaryKey.includes(pk)) primaryKey.push(pk);
  }
  const description =
    typeof input.description === 'string' && input.description.trim() ? input.description.trim() : undefined;
  return { name, description, primaryKey, fields };
}

function isTrackable(fields: ModelField[]): boolean {
  const roles = new Set(fields.map((f) => f.role));
  return REQUIRED_TRACKING_ROLES.every((r) => roles.has(r));
}

function isPlaceModel(fields: ModelField[]): boolean {
  const roles = new Set(fields.map((f) => f.role));
  return REQUIRED_PLACE_ROLES.every((r) => roles.has(r));
}

const ASSET_ID = /^ast_[a-f0-9]{16}$/;

export function createStore(
  dbPath: string,
  secretKeys: (kind: ConnectorKind) => string[] = () => [],
  options: { assetsDir?: string } = {},
): Store {
  const db = new DatabaseSync(dbPath);
  const assetsDir = options.assetsDir ?? assetsDirFor(dbPath);
  /** Asset bytes of an in-memory database. */
  const memoryAssets = new Map<string, Buffer>();
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);

  let depth = 0;
  function transaction<T>(fn: () => T): T {
    if (depth > 0) return fn();
    db.exec('BEGIN IMMEDIATE');
    depth++;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      depth--;
    }
  }

  const q = {
    connList: db.prepare('SELECT * FROM connections ORDER BY created_at, rowid'),
    connGet: db.prepare('SELECT * FROM connections WHERE id = ?'),
    connInsert: db.prepare(
      'INSERT INTO connections (id, name, kind, description, config, last_test, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
    ),
    connUpdate: db.prepare('UPDATE connections SET name = ?, description = ?, config = ?, updated_at = ? WHERE id = ?'),
    connDelete: db.prepare('DELETE FROM connections WHERE id = ?'),
    connSetTest: db.prepare('UPDATE connections SET last_test = ? WHERE id = ?'),

    modelList: db.prepare('SELECT * FROM models ORDER BY created_at, rowid'),
    modelGet: db.prepare('SELECT * FROM models WHERE id = ?'),
    modelInsert: db.prepare(
      'INSERT INTO models (id, name, description, primary_key, fields, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    modelUpdate: db.prepare(
      'UPDATE models SET name = ?, description = ?, primary_key = ?, fields = ?, updated_at = ? WHERE id = ?',
    ),
    modelDelete: db.prepare('DELETE FROM models WHERE id = ?'),

    recGet: db.prepare('SELECT key, data, updated_at FROM records WHERE model_id = ? AND key = ?'),
    recUpsert: db.prepare(
      `INSERT INTO records (model_id, key, data, updated_at, rev) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (model_id, key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, rev = excluded.rev`,
    ),
    recAll: db.prepare('SELECT key, data, updated_at FROM records WHERE model_id = ? ORDER BY rev DESC'),
    recPage: db.prepare('SELECT data FROM records WHERE model_id = ? ORDER BY rev DESC LIMIT ? OFFSET ?'),
    recPageQ: db.prepare(
      `SELECT data FROM records WHERE model_id = ? AND LOWER(data) LIKE ? ESCAPE '\\' ORDER BY rev DESC LIMIT ? OFFSET ?`,
    ),
    recCountModel: db.prepare('SELECT COUNT(*) AS c FROM records WHERE model_id = ?'),
    recCountModelQ: db.prepare(`SELECT COUNT(*) AS c FROM records WHERE model_id = ? AND LOWER(data) LIKE ? ESCAPE '\\'`),
    recCountAll: db.prepare('SELECT COUNT(*) AS c FROM records'),
    recCounts: db.prepare('SELECT model_id, COUNT(*) AS c FROM records GROUP BY model_id'),
    recClear: db.prepare('DELETE FROM records WHERE model_id = ?'),
    recDelete: db.prepare('DELETE FROM records WHERE model_id = ? AND key = ?'),
    histDeleteRecord: db.prepare('DELETE FROM history WHERE model_id = ? AND key = ?'),

    domainGet: db.prepare('SELECT data, updated_at FROM domain_config WHERE id = 1'),
    domainSet: db.prepare(
      'INSERT INTO domain_config (id, data, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
    ),
    domainClear: db.prepare('DELETE FROM domain_config'),

    assetList: db.prepare('SELECT * FROM assets ORDER BY uploaded_at DESC, rowid DESC'),
    assetGet: db.prepare('SELECT * FROM assets WHERE id = ?'),
    assetInsert: db.prepare('INSERT INTO assets (id, name, file_name, size_bytes, uploaded_at) VALUES (?, ?, ?, ?, ?)'),
    assetRename: db.prepare('UPDATE assets SET name = ? WHERE id = ?'),
    assetDelete: db.prepare('DELETE FROM assets WHERE id = ?'),
    recSetData: db.prepare('UPDATE records SET data = ? WHERE model_id = ? AND key = ?'),
    recMaxRev: db.prepare('SELECT COALESCE(MAX(rev), 0) AS m FROM records'),

    histInsert: db.prepare('INSERT INTO history (id, model_id, key, at, changes, lineage) VALUES (?, ?, ?, ?, ?, ?)'),
    histList: db.prepare('SELECT id, at, changes, lineage FROM history WHERE model_id = ? AND key = ? ORDER BY seq ASC'),
    histTrim: db.prepare(
      `DELETE FROM history WHERE model_id = ? AND key = ? AND seq <= (
         SELECT seq FROM history WHERE model_id = ? AND key = ? ORDER BY seq DESC LIMIT 1 OFFSET ${MAX_HISTORY_PER_RECORD}
       )`,
    ),
    histClear: db.prepare('DELETE FROM history WHERE model_id = ?'),

    pipeList: db.prepare('SELECT * FROM pipelines ORDER BY created_at, rowid'),
    pipeGet: db.prepare('SELECT * FROM pipelines WHERE id = ?'),
    pipeInsert: db.prepare(
      'INSERT INTO pipelines (id, name, description, nodes, edges, schedule, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ),
    pipeUpdate: db.prepare(
      'UPDATE pipelines SET name = ?, description = ?, nodes = ?, edges = ?, schedule = ?, enabled = ?, updated_at = ? WHERE id = ?',
    ),
    pipeDelete: db.prepare('DELETE FROM pipelines WHERE id = ?'),

    runUpsert: db.prepare(
      `INSERT INTO runs (id, pipeline_id, started_at, data) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET pipeline_id = excluded.pipeline_id, started_at = excluded.started_at, data = excluded.data`,
    ),
    runListAll: db.prepare('SELECT data FROM runs ORDER BY started_at DESC, seq DESC LIMIT ?'),
    runListPipe: db.prepare('SELECT data FROM runs WHERE pipeline_id = ? ORDER BY started_at DESC, seq DESC LIMIT ?'),
    runTrim: db.prepare(
      `DELETE FROM runs WHERE pipeline_id = ? AND seq NOT IN (
         SELECT seq FROM runs WHERE pipeline_id = ? ORDER BY started_at DESC, seq DESC LIMIT ${MAX_RUNS_PER_PIPELINE}
       )`,
    ),
    runClear: db.prepare('DELETE FROM runs WHERE pipeline_id = ?'),

    curGet: db.prepare('SELECT cursor FROM cursors WHERE pipeline_id = ? AND node_id = ?'),
    curSet: db.prepare(
      `INSERT INTO cursors (pipeline_id, node_id, cursor) VALUES (?, ?, ?)
       ON CONFLICT (pipeline_id, node_id) DO UPDATE SET cursor = excluded.cursor`,
    ),
    curDelete: db.prepare('DELETE FROM cursors WHERE pipeline_id = ? AND node_id = ?'),
    curClear: db.prepare('DELETE FROM cursors WHERE pipeline_id = ?'),

    recLatest: db.prepare('SELECT MAX(updated_at) AS at FROM records WHERE model_id = ?'),

    checkList: db.prepare('SELECT * FROM checks ORDER BY created_at, rowid'),
    checkGet: db.prepare('SELECT * FROM checks WHERE id = ?'),
    checkInsert: db.prepare(
      'INSERT INTO checks (id, name, description, severity, enabled, spec, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ),
    checkUpdate: db.prepare('UPDATE checks SET name = ?, description = ?, severity = ?, enabled = ?, spec = ?, updated_at = ? WHERE id = ?'),
    checkDelete: db.prepare('DELETE FROM checks WHERE id = ?'),

    resUpsert: db.prepare(
      `INSERT INTO check_results (check_id, target_id, evaluated_at, data) VALUES (?, ?, ?, ?)
       ON CONFLICT (check_id, target_id) DO UPDATE SET evaluated_at = excluded.evaluated_at, data = excluded.data`,
    ),
    resListAll: db.prepare('SELECT data FROM check_results ORDER BY check_id, target_id'),
    resListCheck: db.prepare('SELECT data FROM check_results WHERE check_id = ? ORDER BY target_id'),
    resClearCheck: db.prepare('DELETE FROM check_results WHERE check_id = ?'),
    resClearTarget: db.prepare('DELETE FROM check_results WHERE check_id = ? AND target_id = ?'),

    alertUpsert: db.prepare(
      `INSERT INTO alerts (id, check_id, status, opened_at, resolved_at, data) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET check_id = excluded.check_id, status = excluded.status, opened_at = excluded.opened_at,
         resolved_at = excluded.resolved_at, data = excluded.data`,
    ),
    alertGet: db.prepare('SELECT data FROM alerts WHERE id = ?'),
    alertTrim: db.prepare(
      `DELETE FROM alerts WHERE status = 'resolved' AND seq NOT IN (
         SELECT seq FROM alerts WHERE status = 'resolved' ORDER BY resolved_at DESC, seq DESC LIMIT ?
       )`,
    ),

    chanList: db.prepare('SELECT * FROM alert_channels ORDER BY created_at, rowid'),
    chanGet: db.prepare('SELECT * FROM alert_channels WHERE id = ?'),
    chanInsert: db.prepare('INSERT INTO alert_channels (id, data, last_delivery, created_at) VALUES (?, ?, NULL, ?)'),
    chanUpdate: db.prepare('UPDATE alert_channels SET data = ? WHERE id = ?'),
    chanDelete: db.prepare('DELETE FROM alert_channels WHERE id = ?'),
    chanSetDelivery: db.prepare('UPDATE alert_channels SET last_delivery = ? WHERE id = ?'),

    metaGet: db.prepare('SELECT value FROM meta WHERE key = ?'),
    metaDelete: db.prepare('DELETE FROM meta WHERE key = ?'),
    metaSet: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
  };

  let rev = Number((q.recMaxRev.get() as DbRow).m ?? 0);

  // In-memory change counters (see Store.revision): what the tracking layer keys its caches on.
  let revision = 0;
  const modelRevisions = new Map<string, number>();
  function touch(modelId?: string): void {
    revision++;
    if (modelId !== undefined) modelRevisions.set(modelId, revision);
  }

  // ───────────── connections ─────────────

  function safeSecretKeys(kind: ConnectorKind): string[] {
    try {
      return secretKeys(kind) ?? [];
    } catch {
      return [];
    }
  }

  function maskConfig(kind: ConnectorKind, config: Record<string, unknown>): Record<string, unknown> {
    const out = { ...config };
    for (const key of safeSecretKeys(kind)) {
      if (isSet(out[key])) out[key] = SECRET_MASK;
    }
    return out;
  }

  function toConnection(row: DbRow, unmasked: boolean): Connection {
    const kind = row.kind as ConnectorKind;
    const config = parseJson<Record<string, unknown>>(row.config, {});
    const conn: Connection = {
      id: row.id as string,
      name: row.name as string,
      kind,
      config: unmasked ? config : maskConfig(kind, config),
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
    if (typeof row.description === 'string' && row.description) conn.description = row.description;
    const lastTest = parseJson<TestResult | null>(row.last_test, null);
    if (lastTest) conn.lastTest = lastTest;
    return conn;
  }

  /** Never persist the mask itself: it either resolves to the stored secret or is dropped. */
  function resolveSecrets(
    kind: ConnectorKind,
    incoming: Record<string, unknown>,
    stored: Record<string, unknown>,
  ): Record<string, unknown> {
    const out = { ...(incoming ?? {}) };
    const secrets = new Set(safeSecretKeys(kind));
    for (const key of Object.keys(out)) {
      if (out[key] !== SECRET_MASK) continue;
      if (secrets.has(key) && isSet(stored[key])) out[key] = stored[key];
      else if (secrets.has(key)) delete out[key];
    }
    return out;
  }

  function pipelineUsing(predicate: (node: Pipeline['nodes'][number]) => boolean): Pipeline | undefined {
    return listPipelinesRaw().find((p) => p.nodes.some(predicate));
  }

  // ───────────── models ─────────────

  function toModel(row: DbRow, recordCount: number): DataModel {
    const fields = parseJson<ModelField[]>(row.fields, []);
    const model: DataModel = {
      id: row.id as string,
      name: row.name as string,
      primaryKey: parseJson<string[]>(row.primary_key, []),
      fields,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
      recordCount,
      trackable: isTrackable(fields),
      placeModel: isPlaceModel(fields),
    };
    if (typeof row.description === 'string' && row.description) model.description = row.description;
    return model;
  }

  function getModel(id: string): DataModel | undefined {
    const row = q.modelGet.get(id) as DbRow | undefined;
    if (!row) return undefined;
    return toModel(row, Number((q.recCountModel.get(id) as DbRow).c));
  }

  // ───────────── pipelines ─────────────

  function toPipeline(row: DbRow): Pipeline {
    const pipeline: Pipeline = {
      id: row.id as string,
      name: row.name as string,
      nodes: parseJson<Pipeline['nodes']>(row.nodes, []),
      edges: parseJson<Pipeline['edges']>(row.edges, []),
      schedule: parseJson<Pipeline['schedule']>(row.schedule, { mode: 'manual' }),
      enabled: Number(row.enabled) === 1,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
    if (typeof row.description === 'string' && row.description) pipeline.description = row.description;
    return pipeline;
  }

  function listPipelinesRaw(): Pipeline[] {
    return (q.pipeList.all() as DbRow[]).map(toPipeline);
  }

  function withLastRun(pipeline: Pipeline): Pipeline {
    const last = q.runListPipe.all(pipeline.id, 1) as DbRow[];
    if (last.length) pipeline.lastRun = parseJson<PipelineRun | undefined>(last[0].data, undefined);
    return pipeline;
  }

  function draftColumns(draft: PipelineDraft) {
    const name = typeof draft.name === 'string' ? draft.name.trim() : '';
    if (!name) throw new HttpError(400, 'Pipeline name is required');
    return {
      name,
      description: typeof draft.description === 'string' && draft.description.trim() ? draft.description.trim() : null,
      nodes: JSON.stringify(Array.isArray(draft.nodes) ? draft.nodes : []),
      edges: JSON.stringify(Array.isArray(draft.edges) ? draft.edges : []),
      schedule: JSON.stringify(draft.schedule ?? { mode: 'manual' }),
      enabled: draft.enabled === false ? 0 : 1,
    };
  }

  function likePattern(text: string): string {
    return `%${text.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  }

  function toStored(row: DbRow): StoredRecord {
    return { key: row.key as string, data: parseJson<Row>(row.data, {}), updatedAt: row.updated_at as string };
  }

  // ───────────── checks, alerts, channels ─────────────

  const RESULT_RANK: Record<CheckResult['status'], number> = { pass: 0, error: 1, fail: 2 };

  /** A check that fans out has one result per target; the summary shown on the check is the worst, newest first. */
  function worstResult(results: CheckResult[]): CheckResult | undefined {
    let worst: CheckResult | undefined;
    for (const r of results) {
      if (
        !worst ||
        RESULT_RANK[r.status] > RESULT_RANK[worst.status] ||
        (RESULT_RANK[r.status] === RESULT_RANK[worst.status] && r.evaluatedAt > worst.evaluatedAt)
      ) {
        worst = r;
      }
    }
    return worst;
  }

  function parseResults(rows: DbRow[]): CheckResult[] {
    return rows.map((r) => parseJson<CheckResult | null>(r.data, null)).filter((r): r is CheckResult => r !== null);
  }

  function toCheck(row: DbRow, results: CheckResult[]): Check {
    const check: Check = {
      id: row.id as string,
      name: row.name as string,
      severity: row.severity as Check['severity'],
      enabled: Number(row.enabled) === 1,
      spec: parseJson<Check['spec']>(row.spec, null as unknown as Check['spec']),
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
    if (typeof row.description === 'string' && row.description) check.description = row.description;
    const last = worstResult(results);
    if (last) check.lastResult = last;
    return check;
  }

  function checkColumns(draft: CheckDraft) {
    const name = typeof draft.name === 'string' ? draft.name.trim() : '';
    if (!name) throw new HttpError(400, 'Check name is required');
    return {
      name,
      description: typeof draft.description === 'string' && draft.description.trim() ? draft.description.trim() : null,
      severity: draft.severity,
      enabled: draft.enabled === false ? 0 : 1,
      spec: JSON.stringify(draft.spec),
    };
  }

  function toChannel(row: DbRow): AlertChannel {
    const data = parseJson<AlertChannelDraft>(row.data, null as unknown as AlertChannelDraft);
    const channel: AlertChannel = { id: row.id as string, ...data };
    const delivery = parseJson<AlertChannel['lastDelivery'] | null>(row.last_delivery, null);
    if (delivery) channel.lastDelivery = delivery;
    return channel;
  }

  function channelData(draft: AlertChannelDraft): string {
    const { name, type, url, minSeverity, notifyResolved, enabled } = draft;
    return JSON.stringify({ name, type, url, minSeverity, notifyResolved, enabled });
  }

  // ───────────── domain configuration & assets ─────────────

  let domain: DomainConfig | undefined;

  function defaultDomain(): DomainConfig {
    return { ...structuredClone(DEFAULT_DOMAIN), updatedAt: new Date().toISOString() };
  }

  function loadDomain(): DomainConfig {
    const row = q.domainGet.get() as DbRow | undefined;
    const stored = row ? parseJson<DomainConfig | null>(row.data, null) : null;
    if (!stored || !Array.isArray(stored.stages) || !Array.isArray(stored.modes) || !Array.isArray(stored.placeTypes)) return defaultDomain();
    return { ...stored, placeAppearance: stored.placeAppearance ?? {}, updatedAt: row!.updated_at as string };
  }

  /**
   * Removes the per-place looks whose key matches and stores the result as a new configuration object
   * (so everything cached per configuration notices). False when none matched.
   */
  function dropPlaceLooks(matches: (key: string) => boolean): boolean {
    const current = (domain ??= loadDomain());
    const keys = Object.keys(current.placeAppearance ?? {});
    if (!keys.some(matches)) return false;
    const placeAppearance: DomainConfig['placeAppearance'] = {};
    for (const key of keys) if (!matches(key)) placeAppearance[key] = current.placeAppearance[key];
    const updatedAt = new Date().toISOString();
    const next: DomainConfig = { ...current, placeAppearance, updatedAt };
    q.domainSet.run(JSON.stringify(next), updatedAt);
    domain = next;
    return true;
  }

  function toAsset(row: DbRow): Asset {
    const id = row.id as string;
    return {
      id,
      name: row.name as string,
      fileName: row.file_name as string,
      sizeBytes: Number(row.size_bytes),
      uploadedAt: row.uploaded_at as string,
      url: `/api/assets/${id}/file`,
    };
  }

  /** Only ever built from an id this store generated and found in its own table. */
  function assetFile(id: string): string | undefined {
    return assetsDir && ASSET_ID.test(id) ? join(assetsDir, `${id}.glb`) : undefined;
  }

  function removeAssetFile(id: string): void {
    memoryAssets.delete(id);
    const file = assetFile(id);
    if (!file) return;
    try {
      unlinkSync(file);
    } catch {
      // Already gone: nothing left to remove.
    }
  }

  const store: Store = {
    listConnections() {
      return (q.connList.all() as DbRow[]).map((r) => toConnection(r, false));
    },

    getConnection(id, opts) {
      const row = q.connGet.get(id) as DbRow | undefined;
      return row ? toConnection(row, opts?.unmasked === true) : undefined;
    },

    createConnection(input) {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) throw new HttpError(400, 'Connection name is required');
      const id = newId('conn');
      const now = new Date().toISOString();
      const config = resolveSecrets(input.kind, input.config ?? {}, {});
      q.connInsert.run(id, name, input.kind, input.description?.trim() || null, JSON.stringify(config), now, now);
      return store.getConnection(id)!;
    },

    updateConnection(id, input) {
      const row = q.connGet.get(id) as DbRow | undefined;
      if (!row) throw new HttpError(404, `Connection ${id} not found`);
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) throw new HttpError(400, 'Connection name is required');
      const stored = parseJson<Record<string, unknown>>(row.config, {});
      const config = resolveSecrets(row.kind as ConnectorKind, input.config ?? {}, stored);
      q.connUpdate.run(name, input.description?.trim() || null, JSON.stringify(config), new Date().toISOString(), id);
      return store.getConnection(id)!;
    },

    deleteConnection(id) {
      if (!q.connGet.get(id)) throw new HttpError(404, `Connection ${id} not found`);
      const user = pipelineUsing((n) => n.kind === 'source' && n.config?.connectionId === id);
      if (user) throw new HttpError(409, `Connection is still used by pipeline "${user.name}"`);
      q.connDelete.run(id);
    },

    setConnectionTest(id, result) {
      q.connSetTest.run(JSON.stringify(result), id);
    },

    listModels() {
      const counts = new Map<string, number>();
      for (const r of q.recCounts.all() as DbRow[]) counts.set(r.model_id as string, Number(r.c));
      return (q.modelList.all() as DbRow[]).map((r) => toModel(r, counts.get(r.id as string) ?? 0));
    },

    getModel,

    createModel(input) {
      const m = validateModelInput(input);
      const id = newId('mdl');
      const now = new Date().toISOString();
      q.modelInsert.run(id, m.name, m.description ?? null, JSON.stringify(m.primaryKey), JSON.stringify(m.fields), now, now);
      touch(id);
      return getModel(id)!;
    },

    updateModel(id, input) {
      const before = getModel(id);
      if (!before) throw new HttpError(404, `Model ${id} not found`);
      const recordCount = before.recordCount ?? 0;
      const m = validateModelInput(input);
      const typeOf = (fields: ModelField[], name: string) => fields.find((f) => f.name === name)?.type;
      // Record keys are derived from the primary key at write time. Changing it under existing records
      // would strand them under their old keys and duplicate every record on the next run.
      const keyChanged =
        JSON.stringify(before.primaryKey) !== JSON.stringify(m.primaryKey) ||
        m.primaryKey.some((k) => typeOf(before.fields, k) !== typeOf(m.fields, k));
      if (keyChanged && recordCount > 0) {
        throw new HttpError(
          409,
          `Model "${before.name}" has ${recordCount} record${recordCount === 1 ? '' : 's'} keyed by its current primary key. ` +
            'Clear its records before changing the primary key or the type of a key field.',
        );
      }
      const kept = new Set(m.fields.map((f) => f.name));
      const removed = before.fields.map((f) => f.name).filter((name) => !kept.has(name));
      transaction(() => {
        q.modelUpdate.run(
          m.name,
          m.description ?? null,
          JSON.stringify(m.primaryKey),
          JSON.stringify(m.fields),
          new Date().toISOString(),
          id,
        );
        // Values of removed fields must not linger in stored records (and come back if the name is reused).
        if (removed.length && recordCount > 0) {
          for (const row of q.recAll.all(id) as DbRow[]) {
            const data = parseJson<Row>(row.data, {});
            if (!removed.some((name) => Object.prototype.hasOwnProperty.call(data, name))) continue;
            for (const name of removed) delete data[name];
            q.recSetData.run(JSON.stringify(data), id, row.key as string);
          }
        }
      });
      touch(id);
      return getModel(id)!;
    },

    deleteModel(id) {
      if (!q.modelGet.get(id)) throw new HttpError(404, `Model ${id} not found`);
      const user = pipelineUsing((n) => n.kind === 'destination' && n.config?.modelId === id);
      if (user) throw new HttpError(409, `Model is still used by pipeline "${user.name}"`);
      transaction(() => {
        q.recClear.run(id);
        q.histClear.run(id);
        q.metaDelete.run(deliveryKey(id));
        q.modelDelete.run(id);
        // The places of the model are gone, and so are the looks given to them one by one.
        dropPlaceLooks((key) => key.startsWith(`${id}|`));
      });
      touch(id);
    },

    writeRecords(modelId, records, mode): WriteSummary {
      const model = getModel(modelId);
      if (!model) throw new HttpError(404, `Model ${modelId} not found`);
      const summary: WriteSummary = { inserted: 0, updated: 0, unchanged: 0, changedKeys: [] };
      const changed = new Set<string>();
      const at = new Date().toISOString();
      const keyTypes = model.primaryKey.map((k) => model.fields.find((f) => f.name === k)?.type);

      transaction(() => {
        for (const record of records) {
          const source: Row = record?.data && typeof record.data === 'object' ? record.data : {};
          const incoming: Row = {};
          for (const field of model.fields) {
            if (Object.prototype.hasOwnProperty.call(source, field.name) && source[field.name] !== undefined) {
              incoming[field.name] = coerceValue(source[field.name], field.type);
            }
          }

          let key: string;
          let existing: Row | undefined;
          if (mode === 'append') {
            key = `${Date.now().toString(36)}-${randomUUID()}`;
          } else {
            const parts = model.primaryKey.map((k) => incoming[k]);
            if (parts.length === 0 || parts.some((p) => !isSet(p))) {
              summary.unchanged++;
              continue;
            }
            key = recordKey(parts, keyTypes);
            const row = q.recGet.get(modelId, key) as DbRow | undefined;
            existing = row ? parseJson<Row>(row.data, {}) : undefined;
          }

          const merged: Row = {};
          const changes: Record<string, { from?: unknown; to: unknown }> = {};
          for (const field of model.fields) {
            const has = Object.prototype.hasOwnProperty.call(incoming, field.name);
            const before = existing?.[field.name];
            const after = has ? incoming[field.name] : (before ?? null);
            merged[field.name] = after;
            if (existing === undefined) {
              if (after !== null) changes[field.name] = { to: after };
            } else if (stableStringify(before) !== stableStringify(after)) {
              changes[field.name] = { from: before ?? null, to: after };
            }
          }

          if (existing !== undefined && Object.keys(changes).length === 0) {
            summary.unchanged++;
            continue;
          }

          q.recUpsert.run(modelId, key, JSON.stringify(merged), at, ++rev);
          q.histInsert.run(randomUUID(), modelId, key, at, JSON.stringify(changes), JSON.stringify(record.lineage ?? null));
          q.histTrim.run(modelId, key, modelId, key);
          if (existing === undefined) summary.inserted++;
          else summary.updated++;
          changed.add(key);
        }
        // A delivery of rows that were all already up to date is still a delivery: freshness is about the
        // model being fed, not about its values changing. An empty batch delivers nothing.
        if (records.length > 0) q.metaSet.run(deliveryKey(modelId), at);
      });

      if (changed.size) touch(modelId);
      summary.changedKeys = [...changed];
      return summary;
    },

    listRecords(modelId, opts) {
      const limit = Math.min(Math.max(Math.trunc(Number(opts?.limit ?? 50)) || 50, 1), 1000);
      const offset = Math.max(Math.trunc(Number(opts?.offset ?? 0)) || 0, 0);
      const text = typeof opts?.q === 'string' ? opts.q.trim() : '';
      if (text) {
        const pattern = likePattern(text);
        const rows = q.recPageQ.all(modelId, pattern, limit, offset) as DbRow[];
        const total = Number((q.recCountModelQ.get(modelId, pattern) as DbRow).c);
        return { rows: rows.map((r) => parseJson<Row>(r.data, {})), total };
      }
      const rows = q.recPage.all(modelId, limit, offset) as DbRow[];
      const total = Number((q.recCountModel.get(modelId) as DbRow).c);
      return { rows: rows.map((r) => parseJson<Row>(r.data, {})), total };
    },

    allRecords(modelId) {
      return (q.recAll.all(modelId) as DbRow[]).map(toStored);
    },

    getRecord(modelId, key) {
      const row = q.recGet.get(modelId, key) as DbRow | undefined;
      return row ? toStored(row) : undefined;
    },

    recordHistory(modelId, key) {
      return (q.histList.all(modelId, key) as DbRow[]).map((r) => ({
        id: r.id as string,
        at: r.at as string,
        changes: parseJson<ShipmentEvent['changes']>(r.changes, {}),
        lineage: parseJson<Lineage>(r.lineage, null as unknown as Lineage),
      }));
    },

    deleteRecord(modelId, key) {
      return transaction(() => {
        const removed = Number(q.recDelete.run(modelId, key).changes) > 0;
        if (removed) {
          q.histDeleteRecord.run(modelId, key);
          // A place that no longer exists keeps no look of its own: it would block deleting the uploaded model it
          // uses, and a record created later under the same key would silently inherit it.
          dropPlaceLooks((k) => k === `${modelId}|${key}`);
          touch(modelId);
        }
        return removed;
      });
    },

    revision(modelId) {
      return modelId === undefined ? revision : (modelRevisions.get(modelId) ?? 0);
    },

    getDomain() {
      return (domain ??= loadDomain());
    },

    setDomain(config) {
      const updatedAt = new Date().toISOString();
      const next: DomainConfig = { ...config, updatedAt };
      q.domainSet.run(JSON.stringify(next), updatedAt);
      domain = next;
      return next;
    },

    resetDomain() {
      q.domainClear.run();
      domain = defaultDomain();
      return domain;
    },

    listAssets() {
      return (q.assetList.all() as DbRow[]).map(toAsset);
    },

    getAsset(id) {
      const row = q.assetGet.get(id) as DbRow | undefined;
      return row ? toAsset(row) : undefined;
    },

    createAsset(input) {
      const id = `ast_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const file = assetFile(id);
      if (file) {
        mkdirSync(dirname(file), { recursive: true });
        // Written under a temporary name first, so a crash never leaves a half-written model behind an id.
        const partial = `${file}.${process.pid}.part`;
        writeFileSync(partial, input.bytes, { mode: 0o644 });
        renameSync(partial, file);
      } else {
        memoryAssets.set(id, Buffer.from(input.bytes));
      }
      try {
        q.assetInsert.run(id, input.name, input.fileName, input.bytes.length, new Date().toISOString());
      } catch (err) {
        removeAssetFile(id);
        throw err;
      }
      return store.getAsset(id)!;
    },

    renameAsset(id, name) {
      if (!q.assetGet.get(id)) throw new HttpError(404, `Asset ${id} not found`);
      q.assetRename.run(name, id);
      return store.getAsset(id)!;
    },

    deleteAsset(id) {
      const row = q.assetGet.get(id) as DbRow | undefined;
      if (!row) throw new HttpError(404, `Asset ${id} not found`);
      q.assetDelete.run(id);
      removeAssetFile(row.id as string);
    },

    readAsset(id) {
      const row = q.assetGet.get(id) as DbRow | undefined;
      if (!row) return undefined;
      const known = row.id as string;
      const file = assetFile(known);
      if (!file) return memoryAssets.get(known);
      try {
        return readFileSync(file);
      } catch {
        return undefined;
      }
    },

    clearRecords(modelId) {
      transaction(() => {
        q.recClear.run(modelId);
        q.histClear.run(modelId);
        q.metaDelete.run(deliveryKey(modelId));
        // Incremental and stream sources would otherwise resume after the rows that were just removed,
        // and the model could never be reloaded.
        for (const p of listPipelinesRaw()) {
          if (p.nodes.some((n) => n.kind === 'destination' && n.config?.modelId === modelId)) q.curClear.run(p.id);
        }
        dropPlaceLooks((key) => key.startsWith(`${modelId}|`));
      });
      touch(modelId);
    },

    countRecords(modelId) {
      const row = (modelId ? q.recCountModel.get(modelId) : q.recCountAll.get()) as DbRow;
      return Number(row.c);
    },

    listPipelines() {
      return listPipelinesRaw().map(withLastRun);
    },

    getPipeline(id) {
      const row = q.pipeGet.get(id) as DbRow | undefined;
      return row ? withLastRun(toPipeline(row)) : undefined;
    },

    createPipeline(draft) {
      const c = draftColumns(draft);
      const id = typeof draft.id === 'string' && draft.id.trim() ? draft.id.trim() : newId('pl');
      if (q.pipeGet.get(id)) throw new HttpError(409, `Pipeline ${id} already exists`);
      const now = new Date().toISOString();
      q.pipeInsert.run(id, c.name, c.description, c.nodes, c.edges, c.schedule, c.enabled, now, now);
      return store.getPipeline(id)!;
    },

    updatePipeline(id, draft) {
      if (!q.pipeGet.get(id)) throw new HttpError(404, `Pipeline ${id} not found`);
      const c = draftColumns(draft);
      q.pipeUpdate.run(c.name, c.description, c.nodes, c.edges, c.schedule, c.enabled, new Date().toISOString(), id);
      return store.getPipeline(id)!;
    },

    deletePipeline(id) {
      if (!q.pipeGet.get(id)) throw new HttpError(404, `Pipeline ${id} not found`);
      transaction(() => {
        q.curClear.run(id);
        q.runClear.run(id);
        q.pipeDelete.run(id);
      });
    },

    saveRun(run) {
      transaction(() => {
        q.runUpsert.run(run.id, run.pipelineId, run.startedAt, JSON.stringify(run));
        q.runTrim.run(run.pipelineId, run.pipelineId);
      });
    },

    listRuns(pipelineId, limit = 20) {
      const n = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), MAX_RUNS_PER_PIPELINE * 5);
      const rows = (pipelineId ? q.runListPipe.all(pipelineId, n) : q.runListAll.all(n)) as DbRow[];
      return rows
        .map((r) => parseJson<PipelineRun | null>(r.data, null))
        .filter((r): r is PipelineRun => r !== null);
    },

    getCursor(pipelineId, nodeId) {
      const row = q.curGet.get(pipelineId, nodeId) as DbRow | undefined;
      return row ? parseJson<unknown>(row.cursor, undefined) : undefined;
    },

    setCursor(pipelineId, nodeId, cursor) {
      if (cursor === undefined) q.curDelete.run(pipelineId, nodeId);
      else q.curSet.run(pipelineId, nodeId, JSON.stringify(cursor));
    },

    clearCursors(pipelineId) {
      q.curClear.run(pipelineId);
    },

    latestRecordAt(modelId) {
      // Records written before deliveries were tracked only have their own timestamps; the newer of the two counts.
      const changed = (q.recLatest.get(modelId) as DbRow | undefined)?.at;
      const delivered = (q.metaGet.get(deliveryKey(modelId)) as DbRow | undefined)?.value;
      const times = [changed, delivered].filter((t): t is string => typeof t === 'string' && t !== '');
      return times.length ? times.sort().at(-1) : undefined;
    },

    listChecks() {
      const byCheck = new Map<string, CheckResult[]>();
      for (const r of parseResults(q.resListAll.all() as DbRow[])) {
        const list = byCheck.get(r.checkId);
        if (list) list.push(r);
        else byCheck.set(r.checkId, [r]);
      }
      return (q.checkList.all() as DbRow[]).map((row) => toCheck(row, byCheck.get(row.id as string) ?? []));
    },

    getCheck(id) {
      const row = q.checkGet.get(id) as DbRow | undefined;
      return row ? toCheck(row, parseResults(q.resListCheck.all(id) as DbRow[])) : undefined;
    },

    createCheck(draft) {
      const c = checkColumns(draft);
      const id = newId('chk');
      const now = new Date().toISOString();
      q.checkInsert.run(id, c.name, c.description, c.severity, c.enabled, c.spec, now, now);
      return store.getCheck(id)!;
    },

    updateCheck(id, draft) {
      if (!q.checkGet.get(id)) throw new HttpError(404, `Check ${id} not found`);
      const c = checkColumns(draft);
      q.checkUpdate.run(c.name, c.description, c.severity, c.enabled, c.spec, new Date().toISOString(), id);
      return store.getCheck(id)!;
    },

    deleteCheck(id) {
      if (!q.checkGet.get(id)) throw new HttpError(404, `Check ${id} not found`);
      transaction(() => {
        q.resClearCheck.run(id);
        q.checkDelete.run(id);
      });
    },

    saveCheckResult(result) {
      q.resUpsert.run(result.checkId, result.targetId ?? '', result.evaluatedAt, JSON.stringify(result));
    },

    listCheckResults(checkId) {
      return parseResults((checkId ? q.resListCheck.all(checkId) : q.resListAll.all()) as DbRow[]);
    },

    deleteCheckResults(checkId, targetId) {
      if (targetId === undefined) q.resClearCheck.run(checkId);
      else q.resClearTarget.run(checkId, targetId);
    },

    saveAlert(alert) {
      q.alertUpsert.run(alert.id, alert.checkId, alert.status, alert.openedAt, alert.resolvedAt ?? null, JSON.stringify(alert));
    },

    getAlert(id) {
      const row = q.alertGet.get(id) as DbRow | undefined;
      return row ? (parseJson<Alert | null>(row.data, null) ?? undefined) : undefined;
    },

    listAlerts(opts) {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (opts?.status === 'active') where.push(`status IN ('open', 'acknowledged')`);
      else if (opts?.status) {
        where.push('status = ?');
        args.push(opts.status);
      }
      if (opts?.checkId) {
        where.push('check_id = ?');
        args.push(opts.checkId);
      }
      const limit = Math.min(Math.max(Math.trunc(Number(opts?.limit ?? 200)) || 200, 1), 2000);
      const rows = db
        .prepare(`SELECT data FROM alerts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY opened_at DESC, seq DESC LIMIT ?`)
        .all(...args, limit) as DbRow[];
      return rows.map((r) => parseJson<Alert | null>(r.data, null)).filter((a): a is Alert => a !== null);
    },

    trimResolvedAlerts(keep) {
      q.alertTrim.run(Math.max(0, Math.trunc(keep)));
    },

    listChannels() {
      return (q.chanList.all() as DbRow[]).map(toChannel);
    },

    getChannel(id) {
      const row = q.chanGet.get(id) as DbRow | undefined;
      return row ? toChannel(row) : undefined;
    },

    createChannel(draft) {
      const id = newId('chn');
      q.chanInsert.run(id, channelData(draft), new Date().toISOString());
      return store.getChannel(id)!;
    },

    updateChannel(id, draft) {
      if (!q.chanGet.get(id)) throw new HttpError(404, `Channel ${id} not found`);
      q.chanUpdate.run(channelData(draft), id);
      return store.getChannel(id)!;
    },

    deleteChannel(id) {
      if (!q.chanGet.get(id)) throw new HttpError(404, `Channel ${id} not found`);
      q.chanDelete.run(id);
    },

    setChannelDelivery(id, delivery) {
      q.chanSetDelivery.run(JSON.stringify(delivery), id);
    },

    getMeta(key) {
      const value = (q.metaGet.get(key) as DbRow | undefined)?.value;
      return typeof value === 'string' ? value : undefined;
    },

    setMeta(key, value) {
      q.metaSet.run(key, value);
    },

    wipe() {
      const assetIds = (q.assetList.all() as DbRow[]).map((r) => r.id as string);
      transaction(() => {
        for (const table of [
          'assets',
          'domain_config',
          'meta',
          'alert_channels',
          'alerts',
          'check_results',
          'checks',
          'cursors',
          'runs',
          'history',
          'records',
          'pipelines',
          'models',
          'connections',
        ]) {
          db.exec(`DELETE FROM ${table}`);
        }
      });
      rev = 0;
      domain = undefined;
      modelRevisions.clear();
      touch();
      for (const id of assetIds) removeAssetFile(id);
      memoryAssets.clear();
      if (assetsDir && existsSync(assetsDir)) {
        try {
          rmdirSync(assetsDir);
        } catch {
          // Not empty (files this database does not know about): leave it.
        }
      }
    },
  };

  return store;
}

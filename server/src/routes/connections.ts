import type { FastifyPluginAsync } from 'fastify';
import { SECRET_MASK } from '@conflux/shared';
import type { ColumnInfo, ConnectorKind, FieldType, Row, SampleResult, TestResult } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import type { Connector } from '../contracts.ts';
import { bodyObject, errorMessage, optionalInt, optionalObject, optionalString, requiredString } from './deps.ts';
import type { RouteDeps } from './deps.ts';

const TEST_TIMEOUT_MS = 20_000;
const SAMPLE_TIMEOUT_MS = 30_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function valueType(value: unknown): FieldType | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'bigint') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value instanceof Date) return 'datetime';
  if (typeof value === 'object') return 'json';
  if (typeof value === 'string' && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value))) return 'datetime';
  return 'string';
}

export function inferColumns(rows: Row[]): ColumnInfo[] {
  const types = new Map<string, FieldType | null>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const [name, value] of Object.entries(row)) {
      const seen = types.get(name);
      const type = valueType(value);
      if (!types.has(name)) types.set(name, type);
      else if (seen === null) types.set(name, type);
      else if (type !== null && seen !== type) types.set(name, 'string');
    }
  }
  return [...types.entries()].map(([name, type]) => ({ name, type: type ?? 'string' }));
}

/** Connection settings that decide which server receives the credentials. */
const TARGET_KEYS = new Set(['host', 'port', 'baseUrl', 'brokers', 'projectId', 'basePath', 'ssl']);

function settingText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value).trim();
}

function settingOf(connector: Connector, key: string, config: Record<string, unknown>): string {
  const field = connector.spec.connectionFields.find((f) => f.key === key);
  const text = settingText(config[key]);
  return text === '' && field?.default !== undefined ? settingText(field.default) : text;
}

/** Labels of the target settings (host, port, base URL, brokers…) on which two configs disagree. */
function changedTargets(connector: Connector, a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return connector.spec.connectionFields
    .filter((f) => !f.secret && TARGET_KEYS.has(f.key) && settingOf(connector, f.key, a) !== settingOf(connector, f.key, b))
    .map((f) => f.label);
}

function sameConfig(connector: Connector, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b), ...connector.spec.connectionFields.map((f) => f.key)]);
  return [...keys].every((key) => settingOf(connector, key, a) === settingOf(connector, key, b));
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export const connectionRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store, connectors, quality }) => {
  function connectorFor(kind: unknown): Connector {
    const connector = typeof kind === 'string' ? connectors[kind as ConnectorKind] : undefined;
    if (!connector) {
      throw new HttpError(400, `Unknown connector kind "${String(kind)}". Expected one of: ${Object.keys(connectors).join(', ')}`);
    }
    return connector;
  }

  function requireConnection(id: string, unmasked = false) {
    const connection = store.getConnection(id, { unmasked });
    if (!connection) throw new HttpError(404, `Connection ${id} not found`);
    return connection;
  }

  app.get('/connectors', async () => Object.values(connectors).map((c) => c.spec));

  app.get('/connections', async () => store.listConnections());

  app.post('/connections', async (req) => {
    const body = bodyObject(req.body);
    const name = requiredString(body, 'name');
    const connector = connectorFor(body.kind);
    const config = optionalObject(body, 'config');
    if (!config) throw new HttpError(400, '"config" is required and must be an object');
    return store.createConnection({
      name,
      kind: connector.spec.kind,
      description: optionalString(body, 'description'),
      config,
    });
  });

  app.post('/connections/test', async (req): Promise<TestResult> => {
    const body = bodyObject(req.body);
    const connector = connectorFor(body.kind);
    const config = { ...(optionalObject(body, 'config') ?? {}) };
    const id = optionalString(body, 'id');
    // The outcome is recorded on the stored connection only when the stored connection is what was tested.
    let record = false;
    if (id) {
      const stored = requireConnection(id, true);
      if (stored.kind !== connector.spec.kind) {
        throw new HttpError(400, `Connection ${id} is a "${stored.kind}" connection; it cannot be tested as "${connector.spec.kind}"`);
      }
      const masked = Object.keys(config).filter((key) => config[key] === SECRET_MASK);
      if (masked.length) {
        // A stored secret may only go where the stored connection already sends it.
        const moved = changedTargets(connector, config, stored.config);
        if (moved.length) {
          throw new HttpError(
            400,
            `${moved.join(', ')} differ${moved.length === 1 ? 's' : ''} from the saved connection, so the saved secret cannot be reused. Enter the secret again to test the new target.`,
          );
        }
        const secrets = new Set(connector.spec.connectionFields.filter((f) => f.secret).map((f) => f.key));
        for (const key of masked) {
          if (secrets.has(key) && stored.config[key] !== undefined) config[key] = stored.config[key];
          else delete config[key];
        }
      }
      record = sameConfig(connector, config, stored.config);
    }
    let result: TestResult;
    // Drivers silently fall back to environment defaults (OS user, local socket, ambient cloud credentials)
    // when a required setting is blank, which would "test" something the user never configured.
    const missing = connector.spec.connectionFields.filter((f) => {
      if (!f.required || f.default !== undefined) return false;
      const v = config[f.key];
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    });
    if (missing.length) {
      result = { ok: false, message: `Missing required setting${missing.length > 1 ? 's' : ''}: ${missing.map((f) => f.label).join(', ')}`, at: new Date().toISOString() };
      if (id && record) store.setConnectionTest(id, result);
      return result;
    }
    try {
      const outcome = await withTimeout(connector.test(config), TEST_TIMEOUT_MS, 'Connection test');
      result = { ok: outcome.ok === true, message: outcome.message || (outcome.ok ? 'Connected' : 'Connection failed'), at: new Date().toISOString() };
    } catch (err) {
      result = { ok: false, message: errorMessage(err), at: new Date().toISOString() };
    }
    if (id && record) store.setConnectionTest(id, result);
    return result;
  });

  app.get<{ Params: { id: string } }>('/connections/:id', async (req) => requireConnection(req.params.id));

  app.put<{ Params: { id: string } }>('/connections/:id', async (req) => {
    requireConnection(req.params.id);
    const body = bodyObject(req.body);
    const name = requiredString(body, 'name');
    const config = optionalObject(body, 'config');
    if (!config) throw new HttpError(400, '"config" is required and must be an object');
    return store.updateConnection(req.params.id, { name, description: optionalString(body, 'description'), config });
  });

  app.delete<{ Params: { id: string } }>('/connections/:id', async (req) => {
    requireConnection(req.params.id);
    store.deleteConnection(req.params.id);
    quality.targetDeleted('connection', req.params.id);
    return { ok: true as const };
  });

  app.post<{ Params: { id: string } }>('/connections/:id/sample', async (req): Promise<SampleResult> => {
    const connection = requireConnection(req.params.id, true);
    const body = bodyObject(req.body ?? {});
    const options = optionalObject(body, 'options') ?? {};
    const limit = Math.min(Math.max(optionalInt(body.limit, 'limit') ?? 20, 1), 500);
    const connector = connectors[connection.kind];
    if (!connector) throw new HttpError(400, `No connector is registered for kind "${connection.kind}"`);
    let rows: Row[];
    try {
      const result = await withTimeout(
        connector.read({ config: connection.config, options, limit, preview: true }),
        SAMPLE_TIMEOUT_MS,
        'Sample read',
      );
      rows = Array.isArray(result?.rows) ? result.rows.slice(0, limit) : [];
    } catch (err) {
      throw new HttpError(400, `Could not read a sample from "${connection.name}": ${errorMessage(err)}`);
    }
    return { columns: inferColumns(rows), rows };
  });
};

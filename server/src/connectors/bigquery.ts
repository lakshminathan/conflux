import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { assertSelect, incrementalPage } from './sql.ts';
import { clampLimit, errMsg, jsonObject, plainRow, runTest, str } from './util.ts';

interface BqCursor {
  type: string;
  value: string;
}

const CURSOR_TYPES = ['TIMESTAMP', 'DATETIME', 'DATE', 'TIME', 'INT64', 'FLOAT64', 'NUMERIC', 'BIGNUMERIC', 'STRING'];

async function client(config: Record<string, unknown>) {
  const { BigQuery } = await import('@google-cloud/bigquery');
  const credentials = jsonObject(config.credentials, 'Service-account credentials');
  const hasCredentials = Object.keys(credentials).length > 0;
  const projectId = str(config.projectId) || (typeof credentials.project_id === 'string' ? credentials.project_id : '');
  return new BigQuery({
    projectId: projectId || undefined,
    credentials: hasCredentials ? credentials : undefined,
    location: str(config.location) || undefined,
    maxRetries: 1,
  });
}

/** Classifies a returned value so the next run can compare against it with the right SQL type. */
function cursorOf(value: unknown): BqCursor | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return { type: Number.isInteger(value) ? 'INT64' : 'FLOAT64', value: String(value) };
  if (typeof value === 'bigint') return { type: 'INT64', value: value.toString() };
  if (typeof value === 'string') return { type: 'STRING', value };
  if (typeof value === 'object') {
    const name = value.constructor?.name ?? '';
    const inner = (value as { value?: unknown }).value;
    const text = typeof inner === 'string' ? inner : String(value);
    if (name === 'BigQueryTimestamp') return { type: 'TIMESTAMP', value: text };
    if (name === 'BigQueryDatetime') return { type: 'DATETIME', value: text };
    if (name === 'BigQueryDate') return { type: 'DATE', value: text };
    if (name === 'BigQueryTime') return { type: 'TIME', value: text };
    if (name === 'BigQueryInt') return { type: 'INT64', value: text };
    if (name === 'Big') return { type: 'BIGNUMERIC', value: text };
  }
  return undefined;
}

/** OpenSSL's message for an unreadable private key says nothing useful to a user. */
function explain(e: unknown): string {
  const message = errMsg(e);
  return /DECODER routines|PEM routines|invalid_grant/i.test(message)
    ? `The service-account key was rejected (${message}). Paste the complete, unmodified JSON key file.`
    : message;
}

function savedCursor(cursor: unknown): BqCursor | undefined {
  if (typeof cursor !== 'object' || cursor === null) return undefined;
  const c = cursor as Partial<BqCursor>;
  return typeof c.type === 'string' && typeof c.value === 'string' && CURSOR_TYPES.includes(c.type) ? { type: c.type, value: c.value } : undefined;
}

async function read(ctx: SourceReadContext): Promise<SourceReadResult> {
  const query = assertSelect(ctx.options.query, 'bigquery');
  const limit = clampLimit(ctx.limit);
  const column = str(ctx.options.incrementalColumn);
  if (column && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) throw new Error(`Incremental column "${column}" is not a plain column name`);
  const cursor = ctx.preview ? undefined : savedCursor(ctx.cursor);
  const maxBytes = str(ctx.options.maxBytesBilled);
  if (maxBytes && !/^\d+$/.test(maxBytes)) throw new Error('Maximum bytes billed must be a whole number of bytes');

  let sql: string;
  let params: Record<string, string> | undefined;
  if (column) {
    const col = `_cfx.\`${column}\``;
    let where = '';
    if (cursor) {
      params = { cfx_cursor: cursor.value };
      where = `WHERE ${col} > CAST(@cfx_cursor AS ${cursor.type})`;
    }
    // One row more than asked for shows whether the page ends inside a group of equal cursor values.
    sql = `SELECT * FROM (\n${query}\n) AS _cfx ${where} ORDER BY ${col} ASC LIMIT ${ctx.preview ? limit : limit + 1}`;
  } else {
    sql = `SELECT * FROM (\n${query}\n) AS _cfx LIMIT ${limit}`;
  }

  const bq = await client(ctx.config);
  const job = { query: sql, params, useLegacySql: false, location: str(ctx.config.location) || undefined };
  // BigQuery has no read-only session and runs multi-statement scripts, so the lexical guard cannot be the
  // boundary here. A free dry run makes BigQuery itself classify the text: anything but one SELECT is refused.
  const [plan] = await bq.createQueryJob({ ...job, dryRun: true });
  const statementType = (plan.metadata as { statistics?: { query?: { statementType?: string } } } | undefined)?.statistics?.query?.statementType;
  if (statementType !== 'SELECT') {
    throw new Error(`Only a single read-only SELECT is allowed (BigQuery classified the query as ${statementType ?? 'an unknown statement type'})`);
  }
  const [rows] = await bq.query({ ...job, maximumBytesBilled: maxBytes || undefined, jobTimeoutMs: 120000 });
  const raw = rows as Record<string, unknown>[];
  if (ctx.preview || !column) return { rows: raw.map((r) => plainRow(r)) };
  const keyOf = (r: Record<string, unknown>): string | undefined => {
    const c = cursorOf(r[column]);
    return c ? `${c.type}:${c.value}` : undefined;
  };
  const page = incrementalPage(raw, limit, keyOf, column);
  const next = page.cursorRow ? cursorOf(page.cursorRow[column]) : undefined;
  const out = page.rows.map((r) => plainRow(r));
  return next ? { rows: out, cursor: next } : { rows: out };
}

export const bigquery: Connector = {
  spec: {
    kind: 'bigquery',
    label: 'Google BigQuery',
    description: 'Run a Standard SQL query in BigQuery and read its result.',
    category: 'warehouse',
    mode: 'batch',
    connectionFields: [
      {
        key: 'projectId',
        label: 'Project ID',
        type: 'text',
        placeholder: 'my-gcp-project',
        help: 'The project that runs (and is billed for) queries. Defaults to the project in the credentials.',
      },
      {
        key: 'credentials',
        label: 'Service-account key (JSON)',
        type: 'textarea',
        secret: true,
        placeholder: '{ "type": "service_account", "project_id": "…", "private_key": "…", "client_email": "…" }',
        help: 'Paste the full JSON key file. Leave empty to use Application Default Credentials from the server environment. Needs the BigQuery Job User and Data Viewer roles.',
      },
      { key: 'location', label: 'Location', type: 'text', placeholder: 'EU', help: 'Dataset location such as US, EU or europe-west2. Leave empty to auto-detect.' },
    ],
    sourceFields: [
      {
        key: 'query',
        label: 'SQL query',
        type: 'sql',
        required: true,
        placeholder: 'SELECT order_id, sku, quantity, updated_at\nFROM `my-project.sales.orders`',
        help: 'A single Standard SQL SELECT (or WITH … SELECT). It is run as a subquery with a LIMIT.',
      },
      {
        key: 'incrementalColumn',
        label: 'Incremental column',
        type: 'text',
        placeholder: 'updated_at',
        help: 'Optional. A monotonically increasing column of the query result (timestamp, date or number). When set, each run only fetches rows with a greater value than the last run saw.',
      },
      {
        key: 'maxBytesBilled',
        label: 'Maximum bytes billed',
        type: 'text',
        placeholder: '1000000000',
        help: 'Optional cost guard: the query fails instead of scanning more than this many bytes.',
      },
    ],
  },

  test: (config) =>
    runTest('BigQuery connection', async () => {
      try {
        const bq = await client(config);
        const [job] = await bq.createQueryJob({ query: 'SELECT 1', dryRun: true, useLegacySql: false, location: str(config.location) || undefined });
        const project = job.metadata?.jobReference?.projectId ?? bq.projectId;
        return `Authenticated; dry-run query accepted by project "${project}".`;
      } catch (e) {
        throw new Error(explain(e));
      }
    }),

  async read(ctx) {
    try {
      return await read(ctx);
    } catch (e) {
      throw new Error(`BigQuery: ${explain(e)}`);
    }
  },
};

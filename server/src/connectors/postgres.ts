import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { CURSOR_ALIAS, assertSelect, cursorKey, cursorText, incrementalPage, sqlConnectionFields, sqlSourceFields, stripCursor } from './sql.ts';
import { bool, clampLimit, errMsg, num, plainRow, runTest, str } from './util.ts';

async function connect(config: Record<string, unknown>) {
  const mod = await import('pg');
  // pg is CommonJS: depending on the loader, Client is on the namespace or on its default export.
  const Client = mod.Client ?? mod.default.Client;
  const client = new Client({
    host: str(config.host, 'localhost'),
    port: num(config.port, 5432),
    database: str(config.database) || undefined,
    user: str(config.user) || undefined,
    password: config.password === null || config.password === undefined ? undefined : String(config.password),
    ssl: bool(config.ssl) ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 7000,
    statement_timeout: 60000,
    application_name: 'conflux',
  });
  // Without a listener a dropped socket would surface as an uncaught 'error' event.
  client.on('error', () => {});
  await client.connect();
  return client;
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

async function read(ctx: SourceReadContext): Promise<SourceReadResult> {
  const query = assertSelect(ctx.options.query, 'postgres');
  const limit = clampLimit(ctx.limit);
  const column = str(ctx.options.incrementalColumn);
  const cursor = ctx.preview ? undefined : cursorText(ctx.cursor);

  let sql: string;
  const params: unknown[] = [];
  if (column) {
    const col = `_cfx.${ident(column)}`;
    let where = '';
    if (cursor !== undefined) {
      params.push(cursor);
      where = `WHERE ${col} > $1`;
    }
    // The cursor is carried as text so timestamp precision beyond milliseconds survives the round trip.
    // One row more than asked for shows whether the page ends inside a group of equal cursor values.
    sql = `SELECT _cfx.*, ${col}::text AS "${CURSOR_ALIAS}" FROM (\n${query}\n) AS _cfx ${where} ORDER BY ${col} ASC LIMIT ${ctx.preview ? limit : limit + 1}`;
  } else {
    sql = `SELECT * FROM (\n${query}\n) AS _cfx LIMIT ${limit}`;
  }

  const client = await connect(ctx.config);
  try {
    // The query guard reads string literals the standard way, and the whole session is read-only, not just
    // one transaction. Compatible servers that lack a setting keep their default.
    for (const setting of ['standard_conforming_strings = on', 'default_transaction_read_only = on']) {
      await client.query(`SET ${setting}`).catch(() => {});
    }
    await client.query('BEGIN TRANSACTION READ ONLY');
    // The extended protocol accepts exactly one statement per query. The simple protocol, which pg picks
    // when there are no parameters, would run "…; COMMIT; DROP …" if anything ever got past the guard.
    const request = { text: sql, values: params, queryMode: 'extended' as const };
    const result = await client.query(request);
    await client.query('ROLLBACK');
    const all = result.rows.map((r: Record<string, unknown>) => plainRow(r));
    if (ctx.preview || !column) return { rows: stripCursor(all) };
    const page = incrementalPage(all, limit, cursorKey, column);
    const last = page.cursorRow ? cursorKey(page.cursorRow) : undefined;
    const rows = stripCursor(page.rows);
    return last !== undefined ? { rows, cursor: last } : { rows };
  } finally {
    await client.end().catch(() => {});
  }
}

export const postgres: Connector = {
  spec: {
    kind: 'postgres',
    label: 'PostgreSQL',
    description: 'Read the result of a SELECT from PostgreSQL (or compatible: Aurora, Cloud SQL, Timescale, Redshift…).',
    category: 'database',
    mode: 'batch',
    connectionFields: sqlConnectionFields(5432, 'conflux_reader'),
    sourceFields: sqlSourceFields('PostgreSQL', 'SELECT po_number, sku, qty, updated_at\nFROM erp.purchase_orders'),
  },

  test: (config) =>
    runTest('PostgreSQL connection', async () => {
      const client = await connect(config);
      try {
        const r = await client.query('SELECT current_database() AS db, current_user AS usr, version() AS version');
        const row = r.rows[0] as { db: string; usr: string; version: string };
        return `Connected to database "${row.db}" as ${row.usr} (${row.version.split(' ').slice(0, 2).join(' ')}).`;
      } finally {
        client.end().catch(() => {});
      }
    }),

  async read(ctx) {
    try {
      return await read(ctx);
    } catch (e) {
      throw new Error(`PostgreSQL: ${errMsg(e)}`);
    }
  },
};

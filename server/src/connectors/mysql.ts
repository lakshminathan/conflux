import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { CURSOR_ALIAS, assertSelect, cursorKey, cursorText, incrementalPage, sqlConnectionFields, sqlSourceFields, stripCursor } from './sql.ts';
import { bool, clampLimit, errMsg, num, plainRow, runTest, str } from './util.ts';

async function connect(config: Record<string, unknown>) {
  const mysql = await import('mysql2/promise');
  const connection = await mysql.createConnection({
    host: str(config.host, 'localhost'),
    port: num(config.port, 3306),
    database: str(config.database) || undefined,
    user: str(config.user) || undefined,
    password: config.password === null || config.password === undefined ? undefined : String(config.password),
    ssl: bool(config.ssl) ? { rejectUnauthorized: false } : undefined,
    connectTimeout: 7000,
    supportBigNumbers: true,
    multipleStatements: false,
    timezone: 'Z',
  });
  connection.on('error', () => {});
  return connection;
}

const ident = (name: string): string => `\`${name.replace(/`/g, '``')}\``;

async function read(ctx: SourceReadContext): Promise<SourceReadResult> {
  const query = assertSelect(ctx.options.query, 'mysql');
  const limit = clampLimit(ctx.limit);
  const column = str(ctx.options.incrementalColumn);
  const cursor = ctx.preview ? undefined : cursorText(ctx.cursor);

  let sql: string;
  const params: string[] = [];
  if (column) {
    const col = `_cfx.${ident(column)}`;
    let where = '';
    if (cursor !== undefined) {
      params.push(cursor);
      where = `WHERE ${col} > ?`;
    }
    sql = `SELECT _cfx.*, CAST(${col} AS CHAR) AS \`${CURSOR_ALIAS}\` FROM (\n${query}\n) AS _cfx ${where} ORDER BY ${col} ASC LIMIT ${ctx.preview ? limit : limit + 1}`;
  } else {
    sql = `SELECT * FROM (\n${query}\n) AS _cfx LIMIT ${limit}`;
  }

  const connection = await connect(ctx.config);
  try {
    await connection.query('SET SESSION TRANSACTION READ ONLY');
    await connection.query('START TRANSACTION READ ONLY');
    const [result] = await connection.query({ sql, timeout: 60000 }, params);
    await connection.query('ROLLBACK');
    const list = Array.isArray(result) ? (result as Record<string, unknown>[]) : [];
    const all = list.map((r) => plainRow(r));
    if (ctx.preview || !column) return { rows: stripCursor(all) };
    const page = incrementalPage(all, limit, cursorKey, column);
    const last = page.cursorRow ? cursorKey(page.cursorRow) : undefined;
    const rows = stripCursor(page.rows);
    return last !== undefined ? { rows, cursor: last } : { rows };
  } finally {
    await connection.end().catch(() => connection.destroy());
  }
}

export const mysql: Connector = {
  spec: {
    kind: 'mysql',
    label: 'MySQL',
    description: 'Read the result of a SELECT from MySQL or MariaDB.',
    category: 'database',
    mode: 'batch',
    connectionFields: sqlConnectionFields(3306, 'conflux_reader'),
    sourceFields: sqlSourceFields('MySQL', 'SELECT declaration_id, booking_ref, status, updated_at\nFROM customs.declarations'),
  },

  test: (config) =>
    runTest('MySQL connection', async () => {
      const connection = await connect(config);
      try {
        const [rows] = await connection.query('SELECT DATABASE() AS db, CURRENT_USER() AS usr, VERSION() AS version');
        const row = (rows as { db: string | null; usr: string; version: string }[])[0];
        return `Connected to ${row.db ? `database "${row.db}"` : 'the server'} as ${row.usr} (MySQL ${row.version}).`;
      } finally {
        connection.end().catch(() => connection.destroy());
      }
    }),

  async read(ctx) {
    try {
      return await read(ctx);
    } catch (e) {
      throw new Error(`MySQL: ${errMsg(e)}`);
    }
  },
};

import type { ConfigField, Row } from '@conflux/shared';

export const CURSOR_ALIAS = '__cfx_cursor';

export type SqlDialect = 'postgres' | 'mysql' | 'bigquery';

const IDENT_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
const PG_DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/;

/**
 * Blanks out literals, quoted identifiers and comments so the structure of a query can be inspected.
 * It has to agree with each server about where a literal ends, so the quoting rules are per dialect:
 *   postgres  '' doubling; backslash escapes only in E'…' strings (the connector pins
 *             standard_conforming_strings on); $tag$…$tag$ with digits allowed in the tag; nested block comments.
 *   mysql     '' doubling and backslash escapes; `--` is a comment only before whitespace; the content of
 *             executable comments (slash-star-bang … star-slash) is run by the server and therefore kept.
 *   bigquery  backslash escapes, no '' doubling; triple-quoted strings; # comments.
 */
function skeleton(sql: string, dialect: SqlDialect): string {
  const hashComments = dialect !== 'postgres';
  let out = '';
  let i = 0;
  let executableDepth = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    const dashComment = two === '--' && (dialect !== 'mysql' || i + 2 >= n || /[\s\x00-\x1f]/.test(sql[i + 2]));
    if (dashComment || (hashComments && c === '#')) {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? n : end;
      out += ' ';
    } else if (two === '/*') {
      const executable = dialect === 'mysql' ? /^\/\*M?!\d*/.exec(sql.slice(i, i + 12)) : null;
      if (executable) {
        executableDepth++;
        i += executable[0].length;
        out += ' ';
        continue;
      }
      // PostgreSQL block comments nest; everywhere else the first */ ends the comment.
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else if (dialect === 'postgres' && sql.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else {
          i++;
        }
      }
      out += ' ';
    } else if (two === '*/' && executableDepth > 0) {
      executableDepth--;
      i += 2;
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      let backslash: boolean;
      let doubling: boolean;
      if (dialect === 'bigquery') {
        backslash = true;
        doubling = false;
      } else if (dialect === 'mysql') {
        backslash = c !== '`';
        doubling = true;
      } else {
        // E'…' (also e'…'), but not an identifier that merely ends in "e".
        const prefixed = c === "'" && /[eE]/.test(sql[i - 1] ?? '') && !IDENT_CHAR.test(sql[i - 2] ?? '');
        backslash = prefixed;
        doubling = true;
      }
      const triple = dialect === 'bigquery' && c !== '`' && sql.startsWith(c + c + c, i);
      const close = triple ? c + c + c : c;
      i += close.length;
      while (i < n) {
        if (backslash && sql[i] === '\\') i += 2;
        else if (sql.startsWith(close, i)) {
          if (!doubling || sql[i + 1] !== c) break;
          i += 2;
        } else i++;
      }
      i += close.length;
      out += c === "'" ? "''" : ' x ';
    } else if (c === '$' && dialect === 'postgres' && !IDENT_CHAR.test(sql[i - 1] ?? '')) {
      const tag = PG_DOLLAR_TAG.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        out += "''";
      } else {
        out += c;
        i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Write statements that can hide inside a query that starts with SELECT/WITH: data-modifying CTE or
 * subquery bodies, and SELECT … INTO (a new table, or a file on the MySQL server). Only these positions
 * are checked, so columns or aliases that happen to be called `set`, `lock`, `copy`… are not refused.
 */
const FORBIDDEN: { re: RegExp; what: string }[] = [
  { re: /\(\s*insert\s+into\b/i, what: 'INSERT' },
  { re: /\(\s*delete\s+from\b/i, what: 'DELETE' },
  { re: /\(\s*merge\s+into\b/i, what: 'MERGE' },
  { re: /\(\s*replace\s+into\b/i, what: 'REPLACE INTO' },
  { re: /\(\s*update\s+[^()]*?\bset\b/i, what: 'UPDATE' },
  { re: /\binto\b/i, what: 'INTO' },
];

/**
 * Accepts exactly one read-only SELECT / WITH statement and returns it without a trailing semicolon.
 * This is a guard against mistakes, not the security boundary: the connectors enforce read-only
 * execution on the server side (read-only sessions/transactions and single-statement protocols for
 * PostgreSQL and MySQL, a dry-run statement-type check for BigQuery).
 */
export function assertSelect(sql: unknown, dialect: SqlDialect): string {
  if (typeof sql !== 'string' || sql.trim() === '') throw new Error('The source needs a SQL query');
  const query = sql.trim().replace(/;+\s*$/, '');
  const bare = skeleton(query, dialect);
  if (bare.includes(';')) throw new Error('Only a single SQL statement is allowed (found ";" inside the query)');
  if (!/^\s*\(*\s*(select|with)\b/i.test(bare)) throw new Error('Only SELECT (or WITH … SELECT) queries are allowed');
  const bad = FORBIDDEN.find((f) => f.re.test(bare));
  if (bad) throw new Error(`Only read-only SELECT queries are allowed (found "${bad.what}")`);
  return query;
}

/**
 * Cuts an incremental page so the saved cursor never skips rows.
 *
 * `rows` is the result of `ORDER BY column LIMIT limit + 1`. When the extra row shows that the page ends
 * inside a group of rows sharing one cursor value, the part of that group that was read is dropped again:
 * the next run asks for values greater than the last *complete* one and so reads the whole group.
 * Returns the rows to emit and the row whose value becomes the next cursor (undefined: keep the old cursor).
 */
export function incrementalPage<T>(rows: T[], limit: number, keyOf: (row: T) => string | undefined, column: string): { rows: T[]; cursorRow: T | undefined } {
  let kept = rows;
  if (rows.length > limit) {
    kept = rows.slice(0, limit);
    const boundary = keyOf(kept[limit - 1]);
    if (boundary !== undefined && keyOf(rows[limit]) === boundary) {
      let end = limit;
      while (end > 0 && keyOf(kept[end - 1]) === boundary) end--;
      kept = kept.slice(0, end);
      if (!kept.some((r) => keyOf(r) !== undefined)) {
        throw new Error(
          `More than ${limit} rows share the value "${boundary}" in incremental column "${column}", so they cannot be read in pages without skipping rows. ` +
            'Raise the row limit above the size of that group, or use a column with unique values.',
        );
      }
    }
  }
  let cursorRow: T | undefined;
  for (const row of kept) if (keyOf(row) !== undefined) cursorRow = row;
  return { rows: kept, cursorRow };
}

/** The cursor value a SQL connector selected alongside a row (as text), if any. */
export function cursorKey(row: Row): string | undefined {
  const c = row[CURSOR_ALIAS];
  return c === null || c === undefined ? undefined : String(c);
}

export function stripCursor(rows: Row[]): Row[] {
  for (const row of rows) delete row[CURSOR_ALIAS];
  return rows;
}

export function cursorText(cursor: unknown): string | undefined {
  if (cursor === null || cursor === undefined) return undefined;
  if (typeof cursor === 'string' || typeof cursor === 'number') return String(cursor);
  return undefined;
}

export const sqlSourceFields = (dialect: string, example: string): ConfigField[] => [
  {
    key: 'query',
    label: 'SQL query',
    type: 'sql',
    required: true,
    placeholder: example,
    help: `A single read-only ${dialect} SELECT (or WITH … SELECT). It is run as a subquery with a LIMIT, so do not end it with its own LIMIT unless you mean it.`,
  },
  {
    key: 'incrementalColumn',
    label: 'Incremental column',
    type: 'text',
    placeholder: 'updated_at',
    help: 'Optional. A monotonically increasing column of the query result (timestamp or id). When set, each run only fetches rows with a greater value than the last run saw. Leave empty to re-read the full result every run.',
  },
];

export const sqlConnectionFields = (defaultPort: number, defaultUser: string): ConfigField[] => [
  { key: 'host', label: 'Host', type: 'text', required: true, placeholder: 'db.internal.example.com', default: 'localhost' },
  { key: 'port', label: 'Port', type: 'number', required: true, default: defaultPort },
  { key: 'database', label: 'Database', type: 'text', required: true, placeholder: 'warehouse' },
  { key: 'user', label: 'User', type: 'text', required: true, placeholder: defaultUser, help: 'A read-only account is recommended.' },
  { key: 'password', label: 'Password', type: 'password', secret: true },
  {
    key: 'ssl',
    label: 'Use TLS',
    type: 'boolean',
    default: false,
    help: 'Encrypts the connection. The server certificate is not verified, so self-signed certificates work.',
  },
];

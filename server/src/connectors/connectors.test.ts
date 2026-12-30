import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { downloadText, isInternalAddress } from './download.ts';
import { joinUrl } from './rest.ts';
import { assertSelect, incrementalPage } from './sql.ts';

describe('assertSelect', () => {
  const rejects = (sql: string, dialect: 'postgres' | 'mysql' | 'bigquery') => expect(() => assertSelect(sql, dialect), sql).toThrow();
  const accepts = (sql: string, dialect: 'postgres' | 'mysql' | 'bigquery') => expect(assertSelect(sql, dialect), sql).toBe(sql);

  it('sees through PostgreSQL E-strings, dollar tags with digits and nested comments', () => {
    rejects(`SELECT E'\\'' ) AS _a; COMMIT; DROP TABLE x; SELECT * FROM (SELECT ' '`, 'postgres');
    rejects('SELECT $a1$$ $a1$ ) AS _a; COMMIT; DROP TABLE x; SELECT * FROM (SELECT $a1$ $$ $a1$', 'postgres');
    rejects(`SELECT 1 /* /* */ ' */ ; DROP TABLE x; SELECT '`, 'postgres');
    accepts(`SELECT 'it''s; fine', E'a\\'b;', $q1$ ; $q1$, name$1 FROM t -- ; trailing`, 'postgres');
    accepts(`SELECT 'back\\slash' AS a, 'x;y' AS b FROM t`, 'postgres');
  });

  it('understands BigQuery triple-quoted strings and backslash escapes', () => {
    rejects(`SELECT '''' ''' ) AS a; DROP TABLE ds.t; SELECT * FROM (SELECT "'"`, 'bigquery');
    accepts(`SELECT '''a ; ' b''' AS x, """c ; " d""" AS y, 'it\\'s; ok' AS z FROM \`p.d.t\``, 'bigquery');
  });

  it('inspects MySQL executable comments and only treats "-- " as a comment', () => {
    rejects('SELECT 1 /*!50000 ; DROP TABLE t */', 'mysql');
    rejects('SELECT 1 /*! INTO OUTFILE "/tmp/x" */ FROM t', 'mysql');
    rejects("SELECT 1--; DROP TABLE t", 'mysql');
    accepts('SELECT a /* ; plain comment */ FROM t -- ; trailing', 'mysql');
  });

  it('allows keyword-named columns but still refuses statements that write', () => {
    for (const dialect of ['postgres', 'mysql', 'bigquery'] as const) {
      accepts('SELECT id, set, lock, copy, call, do, create, update, delete FROM t', dialect);
      accepts('WITH recent AS (SELECT * FROM t) SELECT max(updated) FROM recent', dialect);
      rejects('DROP TABLE t', dialect);
      rejects('SELECT 1; SELECT 2', dialect);
      rejects('SELECT * INTO backup FROM t', dialect);
      rejects('WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone', dialect);
      rejects('WITH u AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM u', dialect);
      rejects('WITH i AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM i', dialect);
    }
    rejects("SELECT * FROM t INTO OUTFILE '/tmp/x'", 'mysql');
  });
});

describe('incrementalPage', () => {
  const rows = (...values: (string | null)[]) => values.map((v, id) => ({ id, v }));
  const keyOf = (r: { v: string | null }) => r.v ?? undefined;

  it('returns everything when the result fits the limit', () => {
    const page = incrementalPage(rows('a', 'b', 'b'), 3, keyOf, 'v');
    expect(page.rows).toHaveLength(3);
    expect(page.cursorRow?.v).toBe('b');
  });

  it('drops a cursor-value group that the limit cuts through, so the next page re-reads it whole', () => {
    const page = incrementalPage(rows('a', 'b', 'c', 'c', 'c'), 4, keyOf, 'v');
    expect(page.rows.map((r) => r.v)).toEqual(['a', 'b']);
    expect(page.cursorRow?.v).toBe('b');
  });

  it('keeps a full page that ends exactly on a group boundary', () => {
    const page = incrementalPage(rows('a', 'b', 'c', 'd'), 3, keyOf, 'v');
    expect(page.rows.map((r) => r.v)).toEqual(['a', 'b', 'c']);
    expect(page.cursorRow?.v).toBe('c');
  });

  it('fails loudly when one value fills the whole page', () => {
    expect(() => incrementalPage(rows('x', 'x', 'x', 'x'), 3, keyOf, 'updated_at')).toThrow(/More than 3 rows share the value "x"/);
  });
});

describe('REST joinUrl', () => {
  const base = new URL('https://api.example.com/v2');

  it('joins relative paths and query strings', () => {
    expect(joinUrl(base, '/bookings?status=open').href).toBe('https://api.example.com/v2/bookings?status=open');
    expect(joinUrl(base, 'items:search').href).toBe('https://api.example.com/v2/items:search');
    expect(joinUrl(base, 'https://api.example.com/v2/bookings').pathname).toBe('/v2/bookings');
  });

  it('refuses other hosts and paths outside the base URL', () => {
    expect(() => joinUrl(base, 'https://attacker.example/collect')).toThrow(/leaves the connection's base URL/);
    expect(() => joinUrl(base, 'https://api.example.com/admin')).toThrow(/leaves/);
    expect(() => joinUrl(base, '../../admin')).toThrow(/leaves/);
    expect(() => joinUrl(base, '%2e%2e/admin')).toThrow(/leaves/);
    expect(joinUrl(base, '//attacker.example/x').host).toBe('api.example.com');
  });
});

describe('downloadText', () => {
  const servers: http.Server[] = [];
  afterEach(() => {
    delete process.env.CONFLUX_ALLOW_PRIVATE_URLS;
    for (const s of servers.splice(0)) s.close();
  });
  const serve = async (handler: http.RequestListener): Promise<string> => {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  it('classifies internal addresses', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip']) {
      expect(isInternalAddress(a), a).toBe(true);
    }
    for (const a of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) expect(isInternalAddress(a), a).toBe(false);
  });

  it('refuses loopback and private hosts unless the server opts in', async () => {
    const origin = await serve((_req, res) => res.end('a,b\n1,2\n'));
    await expect(downloadText(new URL(`${origin}/x.csv`), 1024, 5000)).rejects.toThrow(/local or private-network address/);
    await expect(downloadText(new URL(`${origin.replace('127.0.0.1', 'localhost')}/x.csv`), 1024, 5000)).rejects.toThrow(/local or private-network address/);
    process.env.CONFLUX_ALLOW_PRIVATE_URLS = 'true';
    expect(await downloadText(new URL(`${origin}/x.csv`), 1024, 5000)).toBe('a,b\n1,2\n');
  });

  it('stops reading a body without content-length once it passes the cap', async () => {
    process.env.CONFLUX_ALLOW_PRIVATE_URLS = 'true';
    let sent = 0;
    const origin = await serve((_req, res) => {
      const chunk = Buffer.alloc(64 * 1024, 'x');
      const pump = () => {
        while (!res.destroyed && sent < 512 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once('drain', pump);
        }
        res.end();
      };
      res.on('error', () => {});
      pump();
    });
    await expect(downloadText(new URL(`${origin}/big`), 1024 * 1024, 5000)).rejects.toThrow(/larger than 1 MB/);
    expect(sent).toBeLessThan(64 * 1024 * 1024);
  });
});

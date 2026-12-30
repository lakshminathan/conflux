import type { Row } from '@conflux/shared';
import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { TEST_TIMEOUT_MS, clampLimit, errMsg, getPath, jsonObject, jsonValue, num, runTest, str, toRows } from './util.ts';

const REQUEST_TIMEOUT_MS = 15000;

function baseUrlOf(config: Record<string, unknown>): URL {
  const raw = str(config.baseUrl);
  if (!raw) throw new Error('Base URL is required');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Base URL "${raw}" is not a valid URL (include http:// or https://)`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL must start with http:// or https://');
  return url;
}

/**
 * Resolves a source path against the connection's base URL. The connection's credentials travel with every
 * request, so the result must stay on the base URL's origin and under its path: a source node can neither
 * name another host nor climb out with "..".
 */
export function joinUrl(base: URL, path: string): URL {
  if (!path) return new URL(base);
  let url: URL;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try {
      url = new URL(path, base);
    } catch {
      throw new Error(`Path "${path}" is not a valid URL`);
    }
  } else {
    url = new URL(base);
    const [pathname, search = ''] = path.split('?');
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${pathname.replace(/^\/+/, '')}`;
    for (const [k, v] of new URLSearchParams(search)) url.searchParams.append(k, v);
  }
  const root = `${base.pathname.replace(/\/+$/, '')}/`;
  if (url.origin !== base.origin || url.username || url.password || !`${url.pathname}/`.startsWith(root)) {
    throw new Error(`Path "${path}" leaves the connection's base URL (${base.origin}${base.pathname}); only paths below it can be requested`);
  }
  return url;
}

function headersOf(config: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [k, v] of Object.entries(jsonObject(config.defaultHeaders, 'Default headers'))) {
    if (v !== null && v !== undefined) headers[k.toLowerCase()] = String(v);
  }
  const auth = str(config.authType, 'none');
  if (auth === 'bearer') {
    const token = str(config.token);
    if (!token) throw new Error('Bearer authentication needs a token');
    headers.authorization = `Bearer ${token}`;
  } else if (auth === 'basic') {
    const password = config.password === null || config.password === undefined ? '' : String(config.password);
    headers.authorization = `Basic ${Buffer.from(`${str(config.username)}:${password}`).toString('base64')}`;
  } else if (auth === 'apiKeyHeader') {
    const name = str(config.apiKeyHeader, 'X-API-Key');
    const value = str(config.apiKeyValue);
    if (!value) throw new Error('API-key authentication needs a key value');
    headers[name.toLowerCase()] = value;
  } else if (auth !== 'none') {
    throw new Error(`Unsupported authentication type "${auth}"`);
  }
  return headers;
}

const MAX_REDIRECTS = 5;

/**
 * Redirects are followed by hand and only within the origin of the request: fetch() would carry API-key
 * and other custom headers along to whatever host a 3xx names.
 */
async function send(url: URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  const target = `${init.method ?? 'GET'} ${url.origin}${url.pathname}`;
  let current = url;
  let request = init;
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await fetch(current, { ...request, signal, redirect: 'manual' });
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new Error(`${target} timed out after ${timeoutMs / 1000}s`);
      throw new Error(`${target} failed: ${errMsg(e)}`);
    }
    const location = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get('location') : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => {});
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error(`${target} redirected to an invalid address`);
    }
    if (next.origin !== url.origin) {
      throw new Error(`${target} redirects to ${next.origin}; redirects to another host are not followed because the connection's credentials would go with them. Use the final address as the base URL.`);
    }
    if (hop >= MAX_REDIRECTS) throw new Error(`${target} redirected more than ${MAX_REDIRECTS} times`);
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && request.method === 'POST')) {
      request = { ...request, method: 'GET', body: undefined };
    }
    current = next;
  }
}

async function fetchJson(url: URL, init: RequestInit): Promise<unknown> {
  const res = await send(url, init, REQUEST_TIMEOUT_MS);
  const text = await res.text();
  const target = `${init.method ?? 'GET'} ${url.origin}${url.pathname}`;
  if (!res.ok) {
    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`${target} returned HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${snippet ? ` — ${snippet}` : ''}`);
  }
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${target} did not return JSON (content-type: ${res.headers.get('content-type') ?? 'unknown'})`);
  }
}

function setParam(url: URL, key: string, value: unknown): void {
  if (value === null || value === undefined) return;
  url.searchParams.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
}

async function read(ctx: SourceReadContext): Promise<SourceReadResult> {
  const { config, options } = ctx;
  const limit = clampLimit(ctx.limit);
  const method = str(options.method, 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') throw new Error(`Unsupported method "${method}"`);
  const headers = headersOf(config);
  const query = jsonObject(options.query, 'Query parameters');
  const body = method === 'POST' ? jsonValue(options.body, 'Request body') : undefined;
  if (body !== undefined) headers['content-type'] ??= 'application/json';
  const recordsPath = str(options.recordsPath);

  const pagination = str(options.pagination, 'none');
  if (!['none', 'page', 'offset', 'cursor'].includes(pagination)) throw new Error(`Unsupported pagination "${pagination}"`);
  const pageSize = Math.max(1, Math.floor(num(options.pageSize, 100)));
  const pageSizeParam = str(options.pageSizeParam);
  const pageParam = str(options.pageParam, pagination === 'offset' ? 'offset' : pagination === 'cursor' ? 'cursor' : 'page');
  const nextCursorPath = str(options.nextCursorPath);
  if (pagination === 'cursor' && !nextCursorPath) throw new Error('Cursor pagination needs the "Next cursor path" option');
  // Previews stay fast by never following pagination.
  const maxPages = pagination === 'none' || ctx.preview ? 1 : Math.max(1, Math.floor(num(options.maxPages, 10)));

  const rows: Row[] = [];
  let token: unknown;
  for (let page = 0; page < maxPages && rows.length < limit; page++) {
    const url = joinUrl(baseUrlOf(config), str(options.path));
    for (const [k, v] of Object.entries(query)) setParam(url, k, v);
    if (pagination !== 'none' && pageSizeParam) setParam(url, pageSizeParam, pageSize);
    if (pagination === 'page') setParam(url, pageParam, page + 1);
    else if (pagination === 'offset') setParam(url, pageParam, page * pageSize);
    else if (pagination === 'cursor' && token !== undefined) setParam(url, pageParam, token);

    const data = await fetchJson(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const records = getPath(data, recordsPath);
    if (recordsPath && records === undefined && data !== null) {
      const keys = typeof data === 'object' && !Array.isArray(data) ? Object.keys(data as object).slice(0, 12).join(', ') : typeof data;
      throw new Error(`Records path "${recordsPath}" was not found in the response (top level: ${keys || 'empty'})`);
    }
    const batch = toRows(records);
    rows.push(...batch);

    if (pagination === 'cursor') {
      token = getPath(data, nextCursorPath);
      if (token === null || token === undefined || token === '' || token === false) break;
    } else if (batch.length === 0 || (pageSizeParam && batch.length < pageSize)) {
      break;
    }
  }
  return { rows: rows.slice(0, limit) };
}

export const rest: Connector = {
  spec: {
    kind: 'rest',
    label: 'REST API',
    description: 'Call any JSON HTTP API, with bearer, basic or API-key authentication and page, offset or cursor pagination.',
    category: 'api',
    mode: 'batch',
    connectionFields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', required: true, placeholder: 'https://api.carrier.example.com/v2' },
      {
        key: 'authType',
        label: 'Authentication',
        type: 'select',
        default: 'none',
        options: [
          { value: 'none', label: 'None' },
          { value: 'bearer', label: 'Bearer token' },
          { value: 'basic', label: 'Basic (username + password)' },
          { value: 'apiKeyHeader', label: 'API key in a header' },
        ],
      },
      { key: 'token', label: 'Bearer token', type: 'password', secret: true, help: 'Used when authentication is "Bearer token".' },
      { key: 'username', label: 'Username', type: 'text', help: 'Used when authentication is "Basic".' },
      { key: 'password', label: 'Password', type: 'password', secret: true, help: 'Used when authentication is "Basic".' },
      { key: 'apiKeyHeader', label: 'API key header name', type: 'text', placeholder: 'X-API-Key', default: 'X-API-Key' },
      { key: 'apiKeyValue', label: 'API key', type: 'password', secret: true, help: 'Used when authentication is "API key in a header".' },
      {
        key: 'defaultHeaders',
        label: 'Default headers',
        type: 'json',
        placeholder: '{ "Accept-Language": "en" }',
        help: 'Optional JSON object of headers sent with every request.',
      },
    ],
    sourceFields: [
      { key: 'path', label: 'Path', type: 'text', placeholder: '/bookings', help: 'Appended to the base URL.' },
      {
        key: 'method',
        label: 'Method',
        type: 'select',
        default: 'GET',
        options: [
          { value: 'GET', label: 'GET' },
          { value: 'POST', label: 'POST' },
        ],
      },
      { key: 'query', label: 'Query parameters', type: 'json', placeholder: '{ "status": "active" }', help: 'JSON object added to the query string.' },
      { key: 'body', label: 'Request body', type: 'json', placeholder: '{ "filter": { "since": "2025-01-01" } }', help: 'JSON body, sent with POST only.' },
      {
        key: 'recordsPath',
        label: 'Records path',
        type: 'text',
        placeholder: 'data.items',
        help: 'Dot path to the array of records in the response. Leave empty when the response itself is the array (or a single object).',
      },
      {
        key: 'pagination',
        label: 'Pagination',
        type: 'select',
        default: 'none',
        options: [
          { value: 'none', label: 'None (single request)' },
          { value: 'page', label: 'Page number (1, 2, 3…)' },
          { value: 'offset', label: 'Offset (0, size, 2×size…)' },
          { value: 'cursor', label: 'Cursor token from the response' },
        ],
      },
      {
        key: 'pageParam',
        label: 'Page / offset / cursor parameter',
        type: 'text',
        placeholder: 'page',
        help: 'Query parameter that carries the page number, the offset or the cursor token. Defaults to page, offset or cursor.',
      },
      { key: 'pageSizeParam', label: 'Page size parameter', type: 'text', placeholder: 'limit', help: 'Query parameter for the page size. Leave empty to not send one.' },
      { key: 'pageSize', label: 'Page size', type: 'number', default: 100 },
      {
        key: 'nextCursorPath',
        label: 'Next cursor path',
        type: 'text',
        placeholder: 'meta.next_cursor',
        help: 'Cursor pagination only: dot path to the next-page token in the response. Reading stops when it is empty.',
      },
      { key: 'maxPages', label: 'Maximum pages', type: 'number', default: 10, help: 'Safety stop for paginated reads. Previews always fetch one page.' },
    ],
  },

  test: (config) =>
    runTest('REST connection', async () => {
      const url = baseUrlOf(config);
      const res = await send(url, { method: 'GET', headers: headersOf(config) }, TEST_TIMEOUT_MS - 500);
      await res.body?.cancel().catch(() => {});
      const status = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
      if (res.status >= 500) throw new Error(`${url.origin} is reachable but answered ${status}`);
      if (res.status === 401 || res.status === 403) return `Reachable (${status}) — the server rejected the credentials for the base URL; a specific path may still work.`;
      return `Reachable — GET ${url.origin}${url.pathname} answered ${status}.`;
    }),

  async read(ctx) {
    try {
      return await read(ctx);
    } catch (e) {
      throw new Error(`REST: ${errMsg(e)}`);
    }
  },
};

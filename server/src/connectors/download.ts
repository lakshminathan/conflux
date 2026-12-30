import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import zlib from 'node:zlib';
import { errMsg } from './util.ts';

/**
 * Server-side download of a user-supplied URL. Two things a plain fetch() does not give:
 *  - the address actually connected to is checked, on every redirect hop, so a source cannot be pointed at
 *    loopback, link-local (cloud metadata) or private-network services and have their responses returned;
 *  - the body is counted while it streams, so a response without content-length cannot exhaust memory.
 */

const MAX_REDIRECTS = 5;

const internal = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  internal.addSubnet(prefix, bits, 'ipv4');
}
for (const [prefix, bits] of [
  ['::', 127],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  internal.addSubnet(prefix, bits, 'ipv6');
}

/** True for loopback, link-local, private-network, multicast and otherwise non-public addresses. */
export function isInternalAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return true;
  return internal.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/** Deployments that really do keep their files on an internal host can opt in with CONFLUX_ALLOW_PRIVATE_URLS=true. */
function internalAllowed(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.CONFLUX_ALLOW_PRIVATE_URLS ?? '');
}

function refusal(host: string, address: string): Error {
  return new Error(
    `${host} is a local or private-network address (${address}); requests to such addresses are not allowed` +
      ' (set CONFLUX_ALLOW_PRIVATE_URLS=true on the server to permit them)',
  );
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/** Resolves like dns.lookup but refuses internal addresses, so the check applies to the address that is dialled. */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const bad = internalAllowed() ? undefined : addresses.find((a) => isInternalAddress(a.address));
    if (bad) return callback(refusal(hostname, bad.address));
    if (addresses.length === 0) return callback(new Error(`${hostname} did not resolve to an address`));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

interface OpenRequest {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: Buffer;
}

const GET_REQUEST: OpenRequest = { method: 'GET', headers: { accept: '*/*', 'accept-encoding': 'gzip, deflate, br', 'user-agent': 'conflux' } };

function open(url: URL, signal: AbortSignal, request: OpenRequest = GET_REQUEST): Promise<http.IncomingMessage> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Unsupported URL scheme "${url.protocol}"`);
  if (url.username || url.password) throw new Error('URLs with embedded credentials are not supported');
  const literal = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(literal) !== 0 && isInternalAddress(literal) && !internalAllowed()) throw refusal(url.hostname, literal);
  return new Promise((resolve, reject) => {
    const options: https.RequestOptions = {
      method: request.method,
      agent: false,
      signal,
      lookup: guardedLookup as unknown as net.LookupFunction,
      headers: request.headers,
    };
    const req = (url.protocol === 'https:' ? https : http).request(url, options, resolve);
    req.on('error', reject);
    req.end(request.body);
  });
}

function decoded(res: http.IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? zlib.createGunzip()
      : encoding === 'deflate'
        ? zlib.createInflate()
        : encoding === 'br'
          ? zlib.createBrotliDecompress()
          : null;
  // pipeline() forwards a failure of the socket to the decoder, so the reader below always sees it.
  return decoder ? pipeline(res, decoder, () => {}) : res;
}

/** Downloads `url` as UTF-8 text, refusing internal hosts and bodies larger than `maxBytes` (after decompression). */
export async function downloadText(url: URL, maxBytes: number, timeoutMs: number): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs);
  const label = `${url.origin}${url.pathname}`;
  let current = url;
  try {
    for (let hop = 0; ; hop++) {
      const res = await open(current, signal);
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.destroy();
        if (hop >= MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects`);
        current = new URL(res.headers.location, current);
        continue;
      }
      if (status < 200 || status >= 300) {
        res.destroy();
        throw new Error(`HTTP ${status}`);
      }
      const tooLarge = new Error(`File is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
      if (Number(res.headers['content-length'] ?? 0) > maxBytes && !res.headers['content-encoding']) {
        res.destroy();
        throw tooLarge;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of decoded(res) as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          throw tooLarge;
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks).toString('utf8');
    }
  } catch (e) {
    const name = (e as { name?: string }).name;
    const reason = name === 'TimeoutError' || name === 'AbortError' ? `timed out after ${timeoutMs / 1000}s` : errMsg(e);
    throw new Error(`Could not download ${label}: ${reason}`);
  }
}

export interface PostOutcome {
  ok: boolean;
  /** HTTP status of the final response; 0 when no response was received. */
  status: number;
  message: string;
}

const MAX_POST_REDIRECTS = 3;

/**
 * POSTs a JSON document to a user-supplied URL (alert webhooks) under the same rules as downloads: internal
 * addresses are refused on every hop unless CONFLUX_ALLOW_PRIVATE_URLS is set. The payload is only ever re-sent
 * to the origin the user entered: a 307/308 to the same origin is followed, any other redirect is reported as a
 * failure. The response body is discarded. Never throws — the outcome says what happened.
 */
export async function postJson(url: URL, payload: unknown, timeoutMs: number): Promise<PostOutcome> {
  const signal = AbortSignal.timeout(timeoutMs);
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const request: OpenRequest = {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(body.length), accept: '*/*', 'user-agent': 'conflux' },
    body,
  };
  let current = url;
  try {
    for (let hop = 0; ; hop++) {
      const res = await open(current, signal, request);
      const status = res.statusCode ?? 0;
      // Nothing in the response is used; drop it without buffering.
      res.destroy();
      if (status >= 300 && status < 400) {
        const location = res.headers.location;
        const next = location ? new URL(location, current) : null;
        if (!next || (status !== 307 && status !== 308) || next.origin !== current.origin) {
          const where = next ? ` to ${next.origin}${next.pathname}` : '';
          return { ok: false, status, message: `HTTP ${status}: the endpoint redirected${where}; redirects are not followed for webhooks` };
        }
        if (hop >= MAX_POST_REDIRECTS) return { ok: false, status, message: `More than ${MAX_POST_REDIRECTS} redirects` };
        current = next;
        continue;
      }
      const ok = status >= 200 && status < 300;
      return { ok, status, message: ok ? `Delivered (HTTP ${status})` : `HTTP ${status}${res.statusMessage ? ` ${res.statusMessage}` : ''}` };
    }
  } catch (e) {
    const name = (e as { name?: string }).name;
    const reason = name === 'TimeoutError' || name === 'AbortError' ? `timed out after ${timeoutMs / 1000}s` : errMsg(e);
    return { ok: false, status: 0, message: `Could not deliver: ${reason}` };
  }
}

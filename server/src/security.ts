/**
 * The API has no authentication: being reachable only from this machine is its protection.
 * A browser would undo that for any web page the user visits, so requests are accepted only
 * when they are addressed to a local host name and, if they come from a browser page, when
 * that page is the Conflux web app.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

const DEFAULT_ORIGINS = ['localhost', '127.0.0.1', '[::1]'].flatMap((host) => [5173, 4173].map((port) => `http://${host}:${port}`));

function normaliseOrigin(origin: string): string | null {
  try {
    const url = new URL(origin.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** Web origins allowed to call the API: the dev/preview web app, plus CONFLUX_ALLOWED_ORIGINS (comma-separated). */
export function allowedOrigins(env: Record<string, string | undefined> = process.env): Set<string> {
  const extra = (env.CONFLUX_ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  const out = new Set<string>();
  for (const origin of [...DEFAULT_ORIGINS, ...extra]) {
    const normal = normaliseOrigin(origin);
    if (normal) out.add(normal);
  }
  return out;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True when the Host header names this machine (defeats DNS rebinding, where a foreign name resolves to 127.0.0.1). */
export function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.trim().toLowerCase().replace(/:\d+$/, '');
  return LOCAL_HOSTS.has(name) || name.endsWith('.localhost');
}

export interface RequestOriginInfo {
  host?: string;
  origin?: string;
  secFetchSite?: string;
}

/** Returns why a request must be refused, or null when it may proceed. */
export function rejectReason(req: RequestOriginInfo, allowed: Set<string>): string | null {
  if (!isLocalHost(req.host)) return 'This server only answers requests addressed to localhost';
  if (req.origin !== undefined) {
    const origin = normaliseOrigin(req.origin);
    // A page served by the API host itself is same-origin and needs no allow-list entry.
    const sameOrigin = origin !== null && req.host !== undefined && new URL(origin).host === req.host.trim().toLowerCase();
    if (origin === null || (!sameOrigin && !allowed.has(origin))) return `Origin ${req.origin} is not allowed to use this API`;
  } else if (req.secFetchSite === 'cross-site') {
    return 'Cross-site requests are not allowed to use this API';
  }
  return null;
}

// ───────────── traceability API key ─────────────

/** Where the open traceability interface is mounted. */
export const TRACE_PREFIX = '/api/trace/v1';

export function isTracePath(url: string | undefined): boolean {
  if (!url) return false;
  const path = url.split('?')[0];
  return path === TRACE_PREFIX || path.startsWith(`${TRACE_PREFIX}/`);
}

/** The key that protects the trace API, or undefined when it is open (CONFLUX_TRACE_API_KEY unset or blank). */
export function traceApiKey(env: Record<string, string | undefined> = process.env): string | undefined {
  const key = (env.CONFLUX_TRACE_API_KEY ?? '').trim();
  return key === '' ? undefined : key;
}

/** True when the header is `Bearer <key>`. Compared in constant time, on digests so the lengths never differ. */
export function bearerMatches(authorization: string | undefined, key: string | undefined): boolean {
  if (!key || typeof authorization !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return false;
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(match[1].trim()), digest(key));
}

export type TraceAccess = 'open' | 'key' | 'denied';

/**
 * Who may call the trace API:
 *   open    no key is configured — anyone the origin/host guard lets through
 *   key     the request carries the configured key as a bearer token
 *   denied  a key is configured and the request does not carry it
 *
 * Nothing but the key grants access once one is configured. Request headers such as Origin or Sec-Fetch-Site
 * are only unforgeable for a browser page, so they must never stand in for the key: any other client, or a
 * reverse proxy that passes them through, could claim to be the web app. The Conflux web app gets the key from
 * its own server instead (the Vite dev/preview proxy adds it, see web/vite.config.ts).
 */
export function traceAccess(req: { authorization?: string }, key: string | undefined): TraceAccess {
  if (!key) return 'open';
  return bearerMatches(req.authorization, key) ? 'key' : 'denied';
}

/**
 * The origin/host guard for one request, with the single exception the trace API needs: a request to a trace
 * route that presents the configured key is authenticated by that key, so it is not also required to be
 * addressed to localhost — that is what lets a catalogue or monitoring system reach the interface through a
 * reverse proxy. Everything else, and every trace request without a valid key, goes through rejectReason().
 */
export function guardRequest(
  req: RequestOriginInfo & { url?: string; authorization?: string },
  allowed: Set<string>,
  key: string | undefined = traceApiKey(),
): string | null {
  if (key && isTracePath(req.url) && bearerMatches(req.authorization, key)) return null;
  return rejectReason(req, allowed);
}

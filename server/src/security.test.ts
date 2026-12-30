import { describe, expect, it } from 'vitest';
import { allowedOrigins, bearerMatches, guardRequest, isLocalHost, isTracePath, rejectReason, traceAccess, traceApiKey } from './security.ts';

describe('request origin guard', () => {
  const allowed = allowedOrigins({});
  const check = (host: string | undefined, origin?: string, secFetchSite?: string) => rejectReason({ host, origin, secFetchSite }, allowed);

  it('accepts the web app, same-origin pages and non-browser clients', () => {
    expect(check('127.0.0.1:8787')).toBeNull();
    expect(check('127.0.0.1:8787', 'http://127.0.0.1:5173')).toBeNull();
    expect(check('localhost:8787', 'http://localhost:5173')).toBeNull();
    expect(check('127.0.0.1:8787', 'http://127.0.0.1:8787')).toBeNull();
    expect(check('127.0.0.1:8787', undefined, 'same-origin')).toBeNull();
  });

  it('refuses other origins, cross-site requests and foreign host names', () => {
    expect(check('127.0.0.1:8787', 'https://attacker.example')).toMatch(/not allowed/);
    expect(check('127.0.0.1:8787', 'null')).toMatch(/not allowed/);
    expect(check('127.0.0.1:8787', 'http://localhost:9999')).toMatch(/not allowed/);
    expect(check('127.0.0.1:8787', undefined, 'cross-site')).toMatch(/Cross-site/);
    expect(check('rebind.attacker.example:8787')).toMatch(/localhost/);
    expect(check(undefined)).toMatch(/localhost/);
  });

  it('reads extra origins from CONFLUX_ALLOWED_ORIGINS', () => {
    const extra = allowedOrigins({ CONFLUX_ALLOWED_ORIGINS: 'https://conflux.example.com/, not a url' });
    expect(extra.has('https://conflux.example.com')).toBe(true);
    expect(extra.has('http://localhost:5173')).toBe(true);
    expect(isLocalHost('[::1]:8787')).toBe(true);
    expect(isLocalHost('127.0.0.1.attacker.example')).toBe(false);
  });
});

describe('traceability API key', () => {
  const allowed = allowedOrigins({});
  const key = 's3cret-key';

  it('is off unless CONFLUX_TRACE_API_KEY has a value', () => {
    expect(traceApiKey({})).toBeUndefined();
    expect(traceApiKey({ CONFLUX_TRACE_API_KEY: '  ' })).toBeUndefined();
    expect(traceApiKey({ CONFLUX_TRACE_API_KEY: ' abc ' })).toBe('abc');
    expect(traceAccess({}, undefined)).toBe('open');
  });

  it('accepts the bearer key and nothing else', () => {
    expect(bearerMatches(`Bearer ${key}`, key)).toBe(true);
    expect(bearerMatches(`bearer   ${key}`, key)).toBe(true);
    expect(bearerMatches(`Bearer ${key}x`, key)).toBe(false);
    expect(bearerMatches(key, key)).toBe(false);
    expect(bearerMatches(undefined, key)).toBe(false);
    expect(bearerMatches('Bearer ', '')).toBe(false);

    expect(traceAccess({ authorization: `Bearer ${key}` }, key)).toBe('key');
    expect(traceAccess({}, key)).toBe('denied');
    expect(traceAccess({ authorization: 'Bearer wrong' }, key)).toBe('denied');
  });

  it('never takes browser-looking headers in place of the key', () => {
    // Regression: Origin / Sec-Fetch-Site are client-controlled outside a browser, so they must not grant access.
    const spoof = (extra: Record<string, string>) => traceAccess({ host: '127.0.0.1:8787', ...extra } as { authorization?: string }, key);
    expect(spoof({ origin: 'http://localhost:5173' })).toBe('denied');
    expect(spoof({ origin: 'http://127.0.0.1:8787' })).toBe('denied');
    expect(spoof({ secFetchSite: 'same-origin' })).toBe('denied');
    // The host/origin guard still applies to such a request; passing it is not authentication.
    expect(guardRequest({ host: '127.0.0.1:8787', secFetchSite: 'same-origin', url: '/api/trace/v1/integrations' }, allowed, key)).toBeNull();
  });

  it('lets a keyed trace request through the host guard, and nothing else', () => {
    expect(isTracePath('/api/trace/v1/integrations?limit=2')).toBe(true);
    expect(isTracePath('/api/trace/v1')).toBe(true);
    expect(isTracePath('/api/trace/v10/x')).toBe(false);
    expect(isTracePath('/api/pipelines')).toBe(false);

    const remote = { host: 'conflux.example.com', authorization: `Bearer ${key}` };
    expect(guardRequest({ ...remote, url: '/api/trace/v1/integrations' }, allowed, key)).toBeNull();
    expect(guardRequest({ ...remote, url: '/api/pipelines' }, allowed, key)).toMatch(/localhost/);
    expect(guardRequest({ ...remote, url: '/api/trace/v1/integrations' }, allowed, undefined)).toMatch(/localhost/);
    expect(guardRequest({ ...remote, authorization: 'Bearer wrong', url: '/api/trace/v1/integrations' }, allowed, key)).toMatch(/localhost/);
    // Without a key the guard is exactly what it was: curl on localhost passes, other origins do not.
    expect(guardRequest({ host: '127.0.0.1:8787', url: '/api/trace/v1/integrations' }, allowed, undefined)).toBeNull();
    expect(guardRequest({ host: '127.0.0.1:8787', origin: 'https://attacker.example', url: '/api/trace/v1/integrations' }, allowed, undefined)).toMatch(/not allowed/);
  });
});

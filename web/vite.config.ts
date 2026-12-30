import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const TRACE_PREFIX = '/api/trace/v1';
const traceKey = (process.env.CONFLUX_TRACE_API_KEY ?? '').trim();

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * True when a request to this web server was made by a page this web server served: a same-origin fetch or
 * link. The API server never trusts these headers (anything but a browser can set them); they are used here
 * only to decide whether this server lends the page its key, and this server listens on 127.0.0.1 only.
 */
function fromOwnPage(headers: Record<string, string | string[] | undefined>): boolean {
  const origin = first(headers.origin);
  const host = first(headers.host);
  if (origin !== undefined) {
    try {
      return host !== undefined && new URL(origin).host === host.trim().toLowerCase();
    } catch {
      return false;
    }
  }
  return first(headers['sec-fetch-site']) === 'same-origin';
}

export default defineConfig({
  plugins: [react()],
  // Bind IPv4 explicitly: Vite's default "localhost" can resolve to ::1 only, which makes http://127.0.0.1:5173 unreachable.
  // CONFLUX_API_TARGET points the dev proxy at another API instance (e.g. a private one on a spare port).
  // `vite preview` uses the same proxy settings.
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: process.env.CONFLUX_API_TARGET ?? 'http://127.0.0.1:8787',
        changeOrigin: true,
        configure(proxy) {
          // When the trace API is protected by CONFLUX_TRACE_API_KEY, the web app authenticates like any other
          // client: with the key. The page never sees it; this proxy adds it to the page's own trace requests.
          proxy.on('proxyReq', (proxyReq, req) => {
            if (!traceKey || req.headers.authorization) return;
            const path = (req.url ?? '').split('?')[0];
            if (path !== TRACE_PREFIX && !path.startsWith(`${TRACE_PREFIX}/`)) return;
            if (fromOwnPage(req.headers)) proxyReq.setHeader('Authorization', `Bearer ${traceKey}`);
          });
        },
      },
    },
  },
});

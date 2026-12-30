import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { API_BASE } from '@conflux/shared';
import type { ConfigField, ConnectorKind } from '@conflux/shared';
import { createBus } from './bus.ts';
import { connectors } from './connectors/index.ts';
import { HttpError } from './contracts.ts';
import { createEngine } from './engine/index.ts';
import { createLiveUpdates } from './live.ts';
import { connectionRoutes } from './routes/connections.ts';
import { MAX_PARAM_LENGTH } from './routes/deps.ts';
import type { RouteDeps } from './routes/deps.ts';
import { assetRoutes, domainRoutes } from './routes/domain.ts';
import { modelRoutes } from './routes/models.ts';
import { pipelineRoutes } from './routes/pipelines.ts';
import { systemRoutes } from './routes/system.ts';
import { trackingRoutes } from './routes/tracking.ts';
import { createQuality } from './quality/service.ts';
import { alertRoutes, channelRoutes, checkRoutes } from './routes/quality.ts';
import { traceRoutes } from './routes/trace.ts';
import { allowedOrigins, guardRequest } from './security.ts';
import { primeDemoPlaces, seedDemo, seedDemoChecksIfMissing, seedDemoPlacesIfMissing } from './seed.ts';
import { createStore } from './store.ts';

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.CONFLUX_DB ? resolve(process.env.CONFLUX_DB) : resolve(serverRoot, 'data', 'conflux.db');
mkdirSync(dirname(dbPath), { recursive: true });

const store = createStore(dbPath, (kind: ConnectorKind) =>
  (connectors[kind]?.spec.connectionFields ?? []).filter((f: ConfigField) => f.secret).map((f: ConfigField) => f.key),
);
const bus = createBus();
const engine = createEngine({ store, connectors, bus });

if (store.listConnections().length === 0 && store.listPipelines().length === 0) {
  await seedDemo(store);
} else {
  const added = seedDemoChecksIfMissing(store);
  if (added) console.log(`Added ${added} demo checks to the existing demo content`);
  try {
    const places = seedDemoPlacesIfMissing(store);
    if (places) console.log(`Added to the existing demo content: ${places.added.join(', ')}`);
    if (places?.skipped) console.log(places.skipped);
  } catch (err) {
    console.error('Could not add the demo place directory to the existing content:', err);
  }
}
// Places should be on the tracker at once, not after the first schedule tick of their pipeline.
try {
  await primeDemoPlaces(store, engine);
} catch (err) {
  console.error('Could not run the place directory pipeline:', err);
}
const quality = createQuality({ store, connectors, bus });

// Turns record changes on item and place models into live 'shipments' and 'sites' events for the tracker.
const live = createLiveUpdates({ store, bus });
live.start();

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? 'warn' },
  bodyLimit: 20 * 1024 * 1024,
  forceCloseConnections: true,
  routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
});

// Only the Conflux web app may call the API from a browser; see security.ts.
const origins = allowedOrigins();
app.addHook('onRequest', async (req, reply) => {
  const header = (name: string): string | undefined => {
    const value = req.headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const reason = guardRequest(
    { host: header('host'), origin: header('origin'), secFetchSite: header('sec-fetch-site'), url: req.url, authorization: header('authorization') },
    origins,
  );
  if (reason) return reply.status(403).send({ error: reason });
});
await app.register(cors, { origin: [...origins] });

app.setErrorHandler((err: unknown, _req, reply) => {
  if (err instanceof HttpError) {
    reply.status(err.status).send({ error: err.message });
    return;
  }
  const e = err as { statusCode?: number; message?: string; code?: string };
  if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    reply.status(413).send({ error: 'The upload is too large. Uploaded models may be at most 25 MB; other requests 20 MB.' });
    return;
  }
  const status = typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
  if (status === 500) app.log.error(err);
  reply.status(status).send({ error: e.message || 'Internal server error' });
});

app.setNotFoundHandler((req, reply) => {
  reply.status(404).send({ error: `No route for ${req.method} ${req.url}` });
});

const deps: RouteDeps = {
  store,
  engine,
  connectors,
  bus,
  quality,
  seedDemo: async (target) => {
    seedDemo(target);
    await primeDemoPlaces(target, engine);
    live.rebase();
  },
};
await app.register(
  async (api) => {
    await api.register(systemRoutes, deps);
    await api.register(connectionRoutes, deps);
    await api.register(modelRoutes, deps);
    await api.register(pipelineRoutes, deps);
    await api.register(trackingRoutes, deps);
    await api.register(domainRoutes, deps);
    await api.register(assetRoutes, deps);
    await api.register(checkRoutes, deps);
    await api.register(alertRoutes, deps);
    await api.register(channelRoutes, deps);
    await api.register(traceRoutes, { ...deps, prefix: '/trace/v1' });
  },
  { prefix: API_BASE },
);

// Not PORT: dev launchers export PORT for the web server, and the Vite proxy expects the API on 8787.
const port = Number(process.env.CONFLUX_PORT) || 8787;
await app.listen({ host: '127.0.0.1', port });
console.log(`Conflux server listening on http://127.0.0.1:${port} (db: ${dbPath})`);
engine.syncSchedules();
quality.start();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  try {
    engine.stop();
    quality.stop();
    live.stop();
    await app.close();
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
  process.exit();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

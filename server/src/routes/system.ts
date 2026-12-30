import type { ServerResponse } from 'node:http';
import type { FastifyPluginAsync } from 'fastify';
import type { Overview, ServerEvent } from '@conflux/shared';
import { allowedOrigins } from '../security.ts';
import { resolverFor } from '../domain.ts';
import { siteWorld } from '../sites.ts';
import type { RouteDeps } from './deps.ts';

const HEARTBEAT_MS = 15_000;

export const systemRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store, engine, bus, quality, seedDemo }) => {
  const streams = new Set<ServerResponse>();

  // Open event streams would otherwise keep the HTTP server from closing.
  app.addHook('preClose', async () => {
    for (const res of streams) res.end();
  });

  app.get('/overview', async (): Promise<Overview> => {
    const { shipments, domain } = siteWorld(store);
    const stageOf = (id: string) => resolverFor(domain).stageById(id);
    return {
      connections: store.listConnections().length,
      models: store.listModels().length,
      pipelines: store.listPipelines().length,
      records: store.countRecords(),
      shipments: shipments.length,
      // Under way: no longer at the origin, and the journey is not over.
      inTransit: shipments.filter((s) => !stageOf(s.stage)?.terminal && stageOf(s.stage)?.behavior !== 'at_origin').length,
      delivered: shipments.filter((s) => stageOf(s.stage)?.terminal === true).length,
      international: shipments.filter((s) => s.international).length,
      recentRuns: store.listRuns(undefined, 10),
    };
  });

  app.post('/demo/reset', async () => {
    engine.stop();
    // Stopped before the wipe so no evaluation in flight writes a result or an alert into the fresh content.
    quality.stop();
    store.wipe();
    await seedDemo(store);
    engine.syncSchedules();
    quality.start();
    // The wipe also discarded the domain configuration and every uploaded model: open tabs must drop theirs.
    bus.publish({ type: 'domain', domain: store.getDomain() });
    return { ok: true as const };
  });

  app.get('/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };
    // A hijacked reply skips the CORS plugin's hooks, so add its header here, for allowed origins only.
    // (Requests from any other origin were already refused by the onRequest hook in index.ts.)
    if (typeof req.headers.origin === 'string' && allowedOrigins().has(req.headers.origin)) {
      headers['Access-Control-Allow-Origin'] = req.headers.origin;
      headers.Vary = 'Origin';
    }
    res.writeHead(200, headers);
    req.raw.socket.setNoDelay(true);

    const send = (event: ServerEvent) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    res.write('retry: 3000\n\n');
    send({ type: 'hello', at: new Date().toISOString() });

    const unsubscribe = bus.subscribe(send);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    streams.add(res);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(res);
    };
    req.raw.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });
};

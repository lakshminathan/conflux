import type { FastifyPluginAsync } from 'fastify';
import { optionalInt } from './deps.ts';
import type { RouteDeps } from './deps.ts';

type IdParams = { Params: { id: string } };

/** /checks, /alerts and /channels. Validation and behaviour live in quality/. */
export const checkRoutes: FastifyPluginAsync<RouteDeps> = async (app, { quality }) => {
  app.get('/checks', async () => quality.listChecks());
  app.post('/checks', async (req) => quality.createCheck(req.body));
  // Registered before the parametric routes so "evaluate" is never taken for a check id.
  app.post('/checks/evaluate', async (req) => quality.evaluateDraft(req.body));
  app.put<IdParams>('/checks/:id', async (req) => quality.updateCheck(req.params.id, req.body));
  app.delete<IdParams>('/checks/:id', async (req) => {
    quality.deleteCheck(req.params.id);
    return { ok: true as const };
  });
  app.post<IdParams>('/checks/:id/run', async (req) => quality.runCheck(req.params.id));
};

export const alertRoutes: FastifyPluginAsync<RouteDeps> = async (app, { quality }) => {
  app.get<{ Querystring: { status?: string; limit?: string } }>('/alerts', async (req) => {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    return quality.listAlerts(status, optionalInt(req.query.limit, 'limit'));
  });
  app.get('/alerts/summary', async () => quality.alertSummary());
  app.post<IdParams>('/alerts/:id/acknowledge', async (req) => quality.acknowledgeAlert(req.params.id));
  app.post<IdParams>('/alerts/:id/resolve', async (req) => quality.resolveAlert(req.params.id));
};

export const channelRoutes: FastifyPluginAsync<RouteDeps> = async (app, { quality }) => {
  app.get('/channels', async () => quality.listChannels());
  app.post('/channels', async (req) => quality.createChannel(req.body));
  app.put<IdParams>('/channels/:id', async (req) => quality.updateChannel(req.params.id, req.body));
  app.delete<IdParams>('/channels/:id', async (req) => {
    quality.deleteChannel(req.params.id);
    return { ok: true as const };
  });
  app.post<IdParams>('/channels/:id/test', async (req) => quality.testChannel(req.params.id));
};

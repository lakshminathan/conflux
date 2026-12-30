import type { FastifyPluginAsync } from 'fastify';
import { HttpError } from '../contracts.ts';
import { listSites, siteDetail, worldShipments } from '../sites.ts';
import { shipmentDetail } from '../tracking.ts';
import type { RouteDeps } from './deps.ts';

export const trackingRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store }) => {
  app.get<{ Querystring: { modelId?: string } }>('/tracking/shipments', async (req) => {
    const modelId = typeof req.query.modelId === 'string' && req.query.modelId ? req.query.modelId : undefined;
    if (modelId && !store.getModel(modelId)) throw new HttpError(404, `Model ${modelId} not found`);
    return worldShipments(store, modelId);
  });

  app.get<{ Params: { modelId: string; recordKey: string } }>('/tracking/shipments/:modelId/:recordKey', async (req) =>
    shipmentDetail(store, req.params.modelId, req.params.recordKey),
  );

  app.get<{ Querystring: { modelId?: string } }>('/tracking/sites', async (req) => {
    const modelId = typeof req.query.modelId === 'string' && req.query.modelId ? req.query.modelId : undefined;
    if (modelId && !store.getModel(modelId)) throw new HttpError(404, `Model ${modelId} not found`);
    return listSites(store, modelId);
  });

  app.get<{ Params: { modelId: string; recordKey: string } }>('/tracking/sites/:modelId/:recordKey', async (req) =>
    siteDetail(store, req.params.modelId, req.params.recordKey),
  );
};

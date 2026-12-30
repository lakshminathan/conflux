import type { FastifyPluginAsync } from 'fastify';
import type { Asset, DomainConfig } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import { assetUsage, validateDomain } from '../domain.ts';
import { MAX_GLB_BYTES, attachmentHeader, cleanFileName, cleanName, validateGlb } from '../glb.ts';
import { bodyObject } from './deps.ts';
import type { RouteDeps } from './deps.ts';

/** Enough for a generous library, and a bound on what uploads can take from the disk (200 × 25 MB). */
export const MAX_ASSETS = 200;

/** The domain configuration: vocabulary, stages, modes, place types and their looks. */
export const domainRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store, bus }) => {
  app.get('/domain', async (): Promise<DomainConfig> => store.getDomain());

  app.put('/domain', async (req): Promise<DomainConfig> => {
    const valid = validateDomain(req.body, (id) => store.getAsset(id) !== undefined);
    const domain = store.setDomain(valid);
    bus.publish({ type: 'domain', domain });
    return domain;
  });

  app.post('/domain/reset', async (): Promise<DomainConfig> => {
    const domain = store.resetDomain();
    bus.publish({ type: 'domain', domain });
    return domain;
  });
};

/** Uploaded 3D models (.glb). */
export const assetRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store }) => {
  const withUsage = (asset: Asset): Asset => ({ ...asset, usedBy: assetUsage(store.getDomain(), asset.id) });

  function requireAsset(id: string): Asset {
    const asset = store.getAsset(id);
    if (!asset) throw new HttpError(404, `Uploaded model ${id} not found`);
    return asset;
  }

  // Raw bytes are accepted inside this plugin only; every other route keeps taking JSON alone.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_GLB_BYTES }, (_req, body, done) => {
    done(null, body);
  });

  app.get('/assets', async (): Promise<Asset[]> => store.listAssets().map(withUsage));

  app.post<{ Querystring: { name?: string; fileName?: string } }>('/assets', { bodyLimit: MAX_GLB_BYTES }, async (req): Promise<Asset> => {
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/octet-stream' || !Buffer.isBuffer(req.body)) {
      throw new HttpError(415, 'Send the bytes of the .glb file as the request body with Content-Type: application/octet-stream');
    }
    validateGlb(req.body);
    if (store.listAssets().length >= MAX_ASSETS) {
      throw new HttpError(409, `There are already ${MAX_ASSETS} uploaded models. Delete one that is not used before uploading another.`);
    }
    const fileName = cleanFileName(req.query.fileName);
    const name = cleanName(req.query.name, fileName.replace(/\.glb$/i, '') || 'Model');
    return withUsage(store.createAsset({ name, fileName, bytes: req.body }));
  });

  app.get<{ Params: { id: string } }>('/assets/:id/file', async (req, reply) => {
    const asset = requireAsset(req.params.id);
    const bytes = store.readAsset(asset.id);
    if (!bytes) throw new HttpError(404, `The file of uploaded model "${asset.name}" is missing from the data directory`);
    return reply
      .header('Content-Type', 'model/gltf-binary')
      .header('Content-Length', bytes.length)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', attachmentHeader(asset.fileName))
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      // An id never gets different bytes, so the file can be cached for good.
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(bytes);
  });

  app.put<{ Params: { id: string } }>('/assets/:id', async (req): Promise<Asset> => {
    const asset = requireAsset(req.params.id);
    const body = bodyObject(req.body);
    if (typeof body.name !== 'string' || cleanName(body.name, '') === '') throw new HttpError(400, '"name" is required and must be a non-empty text');
    return withUsage(store.renameAsset(asset.id, cleanName(body.name, asset.name)));
  });

  app.delete<{ Params: { id: string } }>('/assets/:id', async (req) => {
    const asset = requireAsset(req.params.id);
    const usedBy = assetUsage(store.getDomain(), asset.id);
    if (usedBy.length) {
      throw new HttpError(409, `"${asset.name}" is still used by ${usedBy.join('; ')}. Choose another look there first.`);
    }
    store.deleteAsset(asset.id);
    return { ok: true as const };
  });
};

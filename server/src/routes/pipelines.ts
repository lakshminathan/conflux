import type { FastifyPluginAsync } from 'fastify';
import type { NodeKind, Pipeline, PipelineDraft, PipelineEdge, PipelineNode, PipelineSchedule, PreviewRequest } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import { bodyObject, isObject, optionalInt, optionalString, requiredString } from './deps.ts';
import type { RouteDeps } from './deps.ts';

const NODE_KINDS: NodeKind[] = ['source', 'filter', 'map', 'join', 'aggregate', 'union', 'dedupe', 'sort', 'destination'];

/** Structural validation of a draft; graph/semantic problems are the engine's validate() job. */
function parseDraft(raw: unknown, what = 'Request body'): PipelineDraft {
  const body = bodyObject(raw, what);
  const name = requiredString(body, 'name', 'name');
  const description = optionalString(body, 'description');

  if (!Array.isArray(body.nodes)) throw new HttpError(400, '"nodes" is required and must be an array');
  const nodeIds = new Set<string>();
  const nodes = body.nodes.map((n, i): PipelineNode => {
    if (!isObject(n)) throw new HttpError(400, `nodes[${i}] must be an object`);
    if (typeof n.id !== 'string' || !n.id) throw new HttpError(400, `nodes[${i}].id must be a non-empty string`);
    if (nodeIds.has(n.id)) throw new HttpError(400, `Duplicate node id "${n.id}"`);
    nodeIds.add(n.id);
    if (!NODE_KINDS.includes(n.kind as NodeKind)) {
      throw new HttpError(400, `nodes[${i}].kind "${String(n.kind)}" is not one of: ${NODE_KINDS.join(', ')}`);
    }
    if (!isObject(n.config)) throw new HttpError(400, `nodes[${i}].config must be an object`);
    const pos = isObject(n.position) ? n.position : {};
    const x = typeof pos.x === 'number' && Number.isFinite(pos.x) ? pos.x : 0;
    const y = typeof pos.y === 'number' && Number.isFinite(pos.y) ? pos.y : 0;
    return {
      id: n.id,
      kind: n.kind,
      label: typeof n.label === 'string' && n.label.trim() ? n.label : String(n.kind),
      position: { x, y },
      config: n.config,
    } as unknown as PipelineNode;
  });

  const rawEdges = body.edges ?? [];
  if (!Array.isArray(rawEdges)) throw new HttpError(400, '"edges" must be an array');
  const edgeIds = new Set<string>();
  const edges = rawEdges.map((e, i): PipelineEdge => {
    if (!isObject(e)) throw new HttpError(400, `edges[${i}] must be an object`);
    if (typeof e.source !== 'string' || typeof e.target !== 'string') {
      throw new HttpError(400, `edges[${i}] needs string "source" and "target" node ids`);
    }
    const id = typeof e.id === 'string' && e.id ? e.id : `e-${e.source}-${e.target}-${i}`;
    if (edgeIds.has(id)) throw new HttpError(400, `Duplicate edge id "${id}"`);
    edgeIds.add(id);
    const edge: PipelineEdge = { id, source: e.source, target: e.target };
    if (typeof e.targetHandle === 'string') edge.targetHandle = e.targetHandle;
    return edge;
  });

  let schedule: PipelineSchedule = { mode: 'manual' };
  if (body.schedule !== undefined && body.schedule !== null) {
    if (!isObject(body.schedule)) throw new HttpError(400, '"schedule" must be an object');
    const mode = body.schedule.mode;
    if (mode !== 'manual' && mode !== 'interval') throw new HttpError(400, 'schedule.mode must be "manual" or "interval"');
    const sec = body.schedule.intervalSec;
    if (mode === 'interval') {
      if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 1) {
        throw new HttpError(400, 'schedule.intervalSec must be a number of at least 1 second for interval schedules');
      }
      schedule = { mode, intervalSec: sec };
    } else {
      schedule = typeof sec === 'number' && Number.isFinite(sec) && sec >= 1 ? { mode, intervalSec: sec } : { mode };
    }
  }

  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new HttpError(400, '"enabled" must be a boolean');
  const draft: PipelineDraft = { name, description, nodes, edges, schedule, enabled: body.enabled !== false };
  if (typeof body.id === 'string' && body.id) draft.id = body.id;
  return draft;
}

/** What a source cursor depends on: everything about the nodes except where they sit and what they are called. */
function logicSignature(nodes: PipelineNode[]): string {
  return JSON.stringify(nodes.map((n) => ({ id: n.id, kind: n.kind, config: n.config })).sort((a, b) => (a.id < b.id ? -1 : 1)));
}

export const pipelineRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store, engine, quality }) => {
  function requirePipeline(id: string): Pipeline {
    const pipeline = store.getPipeline(id);
    if (!pipeline) throw new HttpError(404, `Pipeline ${id} not found`);
    return pipeline;
  }

  app.get('/pipelines', async () => store.listPipelines());

  app.post('/pipelines', async (req) => {
    const draft = parseDraft(req.body);
    // The server assigns ids; a client-sent id is only meaningful on update.
    delete draft.id;
    const pipeline = store.createPipeline(draft);
    engine.syncSchedules();
    return pipeline;
  });

  app.post('/pipelines/validate', async (req) => engine.validate(parseDraft(req.body)));

  app.post('/pipelines/preview', async (req) => {
    const body = bodyObject(req.body);
    const request: PreviewRequest = { pipeline: parseDraft(body.pipeline, '"pipeline"') };
    const nodeId = optionalString(body, 'nodeId');
    if (nodeId) {
      if (!request.pipeline.nodes.some((n) => n.id === nodeId)) throw new HttpError(400, `nodeId "${nodeId}" is not a node of the pipeline`);
      request.nodeId = nodeId;
    }
    const limit = optionalInt(body.limit, 'limit');
    if (limit !== undefined) request.limit = Math.min(Math.max(limit, 1), 1000);
    return engine.preview(request);
  });

  app.get<{ Params: { id: string } }>('/pipelines/:id', async (req) => requirePipeline(req.params.id));

  app.put<{ Params: { id: string } }>('/pipelines/:id', async (req) => {
    const before = requirePipeline(req.params.id);
    const draft = parseDraft(req.body);
    const pipeline = store.updatePipeline(req.params.id, draft);
    if (logicSignature(before.nodes) !== logicSignature(pipeline.nodes)) store.clearCursors(pipeline.id);
    engine.syncSchedules();
    return pipeline;
  });

  app.delete<{ Params: { id: string } }>('/pipelines/:id', async (req) => {
    requirePipeline(req.params.id);
    store.deletePipeline(req.params.id);
    engine.syncSchedules();
    quality.targetDeleted('pipeline', req.params.id);
    return { ok: true as const };
  });

  app.post<{ Params: { id: string } }>('/pipelines/:id/run', async (req) => {
    requirePipeline(req.params.id);
    return engine.run(req.params.id, 'manual');
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/pipelines/:id/runs', async (req) => {
    requirePipeline(req.params.id);
    const limit = Math.min(Math.max(optionalInt(req.query.limit, 'limit') ?? 20, 1), 100);
    return store.listRuns(req.params.id, limit);
  });
};

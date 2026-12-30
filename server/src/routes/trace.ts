import type { FastifyPluginAsync } from 'fastify';
import type { Alert, ConnectionTrace, IntegrationTrace, IntegrationTraceDetail, Lineage, ModelTrace, Pipeline, RecordTrace } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import { rowTest } from '../quality/evaluate.ts';
import { traceAccess, traceApiKey } from '../security.ts';
import { fieldLineage } from '../trace/fieldLineage.ts';
import { integrationTrace, traceSources } from '../trace/integration.ts';
import { traceOpenApi } from '../trace/openapi.ts';
import { openLineageEvents, type OutputModel } from '../trace/openlineage.ts';
import { createSourceColumnSampler } from '../trace/sourceColumns.ts';
import { optionalInt } from './deps.ts';
import type { RouteDeps } from './deps.ts';

function lineageSignature(lineage: Lineage): string {
  const sources = (lineage.sources ?? []).map((s) => `${s.connectionId}:${s.nodeId}`).sort();
  return `${lineage.pipelineId}#${sources.join(',')}`;
}

/** The open traceability interface, mounted at /api/trace/v1. Read-only. */
export const traceRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store, connectors }) => {
  const sampler = createSourceColumnSampler(store, connectors);
  const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

  app.addHook('onRequest', async (req, reply) => {
    const access = traceAccess({ authorization: header(req.headers.authorization) }, traceApiKey());
    if (access === 'denied') {
      return reply
        .status(401)
        .header('WWW-Authenticate', 'Bearer realm="conflux-trace"')
        .send({ error: 'The traceability API requires "Authorization: Bearer <key>" (the server was started with CONFLUX_TRACE_API_KEY)' });
    }
  });

  const activeAlerts = (): Alert[] => store.listAlerts({ status: 'active', limit: 2000 });

  function requirePipeline(id: string): Pipeline {
    const pipeline = store.getPipeline(id);
    if (!pipeline) throw new HttpError(404, `Integration ${id} not found`);
    return pipeline;
  }

  function summary(pipeline: Pipeline, alerts: Alert[]): { trace: IntegrationTrace; related: Alert[] } {
    const { related, ...trace } = integrationTrace(pipeline, { store, connectors, activeAlerts: alerts });
    return { trace, related };
  }

  app.get('/openapi.json', async () => traceOpenApi());

  app.get('/integrations', async (): Promise<IntegrationTrace[]> => {
    const alerts = activeAlerts();
    return store.listPipelines().map((p) => summary(p, alerts).trace);
  });

  app.get<{ Params: { id: string } }>('/integrations/:id', async (req): Promise<IntegrationTraceDetail> => {
    const pipeline = requirePipeline(req.params.id);
    const { trace, related } = summary(pipeline, activeAlerts());
    const sourceColumns = await sampler.forPipeline(pipeline);
    return {
      ...trace,
      nodes: pipeline.nodes,
      edges: pipeline.edges,
      fieldLineage: fieldLineage({
        nodes: pipeline.nodes,
        edges: pipeline.edges,
        connectionName: (id) => store.getConnection(id)?.name,
        sourceColumns,
      }),
      recentRuns: store.listRuns(pipeline.id, 20),
      alerts: related,
    };
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/integrations/:id/runs', async (req) => {
    requirePipeline(req.params.id);
    const limit = Math.min(Math.max(optionalInt(req.query.limit, 'limit') ?? 20, 1), 100);
    return store.listRuns(req.params.id, limit);
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/integrations/:id/openlineage', async (req) => {
    const pipeline = requirePipeline(req.params.id);
    const limit = Math.min(Math.max(optionalInt(req.query.limit, 'limit') ?? 10, 1), 100);
    const outputs: OutputModel[] = [];
    for (const node of pipeline.nodes) {
      const model = node.kind === 'destination' && node.config?.modelId ? store.getModel(node.config.modelId) : undefined;
      if (model) outputs.push({ nodeId: node.id, model });
    }
    return openLineageEvents(pipeline, store.listRuns(pipeline.id, limit), traceSources(pipeline, store, connectors), outputs);
  });

  app.get<{ Params: { id: string } }>('/connections/:id', async (req): Promise<ConnectionTrace> => {
    const connection = store.getConnection(req.params.id);
    if (!connection) throw new HttpError(404, `Connection ${req.params.id} not found`);
    const alerts = activeAlerts();
    const integrations: ConnectionTrace['integrations'] = [];
    for (const pipeline of store.listPipelines()) {
      if (!pipeline.nodes.some((n) => n.kind === 'source' && n.config?.connectionId === connection.id)) continue;
      const { trace } = summary(pipeline, alerts);
      const models = new Map<string, string>();
      for (const d of trace.destinations) if (d.modelId) models.set(d.modelId, d.modelName);
      integrations.push({ id: trace.id, name: trace.name, health: trace.health, models: [...models].map(([id, name]) => ({ id, name })) });
    }
    return { connection, integrations };
  });

  app.get<{ Params: { id: string } }>('/models/:id', async (req): Promise<ModelTrace> => {
    const model = store.getModel(req.params.id);
    if (!model) throw new HttpError(404, `Model ${req.params.id} not found`);
    const alerts = activeAlerts();
    const integrations: ModelTrace['integrations'] = [];
    for (const pipeline of store.listPipelines()) {
      if (!pipeline.nodes.some((n) => n.kind === 'destination' && n.config?.modelId === model.id)) continue;
      const { trace } = summary(pipeline, alerts);
      integrations.push({ id: trace.id, name: trace.name, health: trace.health, sources: trace.sources });
    }
    const onModel = new Set(store.listChecks().filter((c) => 'modelId' in c.spec && c.spec.modelId === model.id).map((c) => c.id));
    return { model, integrations, checks: store.listCheckResults().filter((r) => onModel.has(r.checkId)) };
  });

  app.get<{ Params: { modelId: string; recordKey: string } }>('/records/:modelId/:recordKey', async (req): Promise<RecordTrace> => {
    const model = store.getModel(req.params.modelId);
    if (!model) throw new HttpError(404, `Model ${req.params.modelId} not found`);
    const stored = store.getRecord(model.id, req.params.recordKey);
    if (!stored) throw new HttpError(404, `Record "${req.params.recordKey}" not found in model "${model.name}"`);

    const history = store.recordHistory(model.id, stored.key);
    const lineages = new Map<string, Lineage>();
    for (let i = history.length - 1; i >= 0; i--) {
      const lineage = history[i].lineage;
      if (!lineage) continue;
      const signature = lineageSignature(lineage);
      if (!lineages.has(signature)) lineages.set(signature, lineage);
    }

    const violations: RecordTrace['violations'] = [];
    for (const check of store.listChecks()) {
      if (!check.enabled || !('modelId' in check.spec) || check.spec.modelId !== model.id) continue;
      let message: string | null;
      try {
        const test = rowTest(check.spec, model);
        if (!test) continue;
        message = test(stored.data);
      } catch {
        // A check that no longer fits the model reports that through its own result, not as a fault of this record.
        continue;
      }
      if (message !== null) violations.push({ checkId: check.id, checkName: check.name, severity: check.severity, message });
    }

    return { modelId: model.id, recordKey: stored.key, record: stored.data, updatedAt: stored.updatedAt, lineage: [...lineages.values()], history, violations };
  });
};

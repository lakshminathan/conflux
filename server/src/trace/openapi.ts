import { ITEM_PLACE_LINK_ROLES, PLACE_ROLES, SEMANTIC_ROLES } from '@conflux/shared';

/**
 * The OpenAPI 3.1 description of the traceability interface. Hand-written against the DTOs in
 * shared/src/types.ts ("Traceability" and "Checks, bounds & alerting"); when a type changes there, change it here.
 */

type Schema = Record<string, unknown>;

const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
const int = (description?: string): Schema => ({ type: 'integer', ...(description ? { description } : {}) });
const num = (description?: string): Schema => ({ type: 'number', ...(description ? { description } : {}) });
const bool = (description?: string): Schema => ({ type: 'boolean', ...(description ? { description } : {}) });
const dateTime = (description?: string): Schema => ({ type: 'string', format: 'date-time', ...(description ? { description } : {}) });
const oneOf = (values: readonly string[], description?: string): Schema => ({ type: 'string', enum: [...values], ...(description ? { description } : {}) });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const arr = (items: Schema, description?: string): Schema => ({ type: 'array', items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, Schema>, required: string[], description?: string): Schema => ({
  type: 'object',
  ...(description ? { description } : {}),
  properties,
  required,
});
const freeObject = (description: string): Schema => ({ type: 'object', additionalProperties: true, description });

const CONNECTOR_KINDS = ['kafka', 'postgres', 'mysql', 'rest', 'bigquery', 'file', 'simulator'];
const NODE_KINDS = ['source', 'filter', 'map', 'join', 'aggregate', 'union', 'dedupe', 'sort', 'destination'];
const FIELD_TYPES = ['string', 'number', 'boolean', 'datetime', 'json'];
const CHECK_KINDS = ['row_rule', 'bounds', 'required', 'freshness', 'volume', 'run_failure', 'error_rate', 'connection'];

const changes: Schema = {
  type: 'object',
  description: 'Field-level changes of one write, by field name. `from` is absent on the first insert.',
  additionalProperties: obj({ from: {}, to: {} }, ['to']),
};

const integrationProperties: Record<string, Schema> = {
  id: str(),
  name: str(),
  description: str(),
  enabled: bool(),
  schedule: ref('PipelineSchedule'),
  health: ref('HealthStatus'),
  sources: arr(ref('TraceSource')),
  steps: arr(ref('TraceStep'), 'Transform steps only (no sources or destinations), in topological order.'),
  destinations: arr(ref('TraceDestination')),
  lastRun: ref('PipelineRun'),
  stats: obj(
    { runs: int(), succeeded: int(), failed: int(), rowsWritten: int(), avgDurationMs: int() },
    ['runs', 'succeeded', 'failed', 'rowsWritten', 'avgDurationMs'],
    'Over the stored runs of the last 24 hours. The server keeps a bounded number of runs per integration.',
  ),
  openAlerts: int('Open or acknowledged alerts about the integration, a connection it reads or a model it writes.'),
};
const integrationRequired = ['id', 'name', 'enabled', 'schedule', 'health', 'sources', 'steps', 'destinations', 'stats', 'openAlerts'];

const schemas: Record<string, Schema> = {
  Error: obj({ error: str('What went wrong.') }, ['error']),
  HealthStatus: oneOf(
    ['healthy', 'degraded', 'failing', 'idle'],
    'idle: disabled or never ran. failing: the last run failed, or a critical alert is active about the pipeline or a connection it reads. ' +
      'degraded: the last run had row errors, or another alert (a warning, or any non-info alert about the data of a model it writes) is active. healthy: otherwise.',
  ),
  Severity: oneOf(['info', 'warning', 'critical']),
  ConnectorKind: oneOf(CONNECTOR_KINDS),
  NodeKind: oneOf(NODE_KINDS),
  FieldType: oneOf(FIELD_TYPES),
  PipelineSchedule: obj({ mode: oneOf(['manual', 'interval']), intervalSec: num() }, ['mode']),
  NodeStats: obj(
    { rowsIn: int(), rowsOut: int(), errors: int(), ms: num(), error: str('First error message, when errors > 0 or the node failed.') },
    ['rowsIn', 'rowsOut', 'errors', 'ms'],
  ),
  PipelineRun: obj(
    {
      id: str(),
      pipelineId: str(),
      status: oneOf(['running', 'success', 'failed']),
      trigger: oneOf(['manual', 'schedule']),
      startedAt: dateTime(),
      finishedAt: dateTime(),
      nodeStats: { type: 'object', additionalProperties: ref('NodeStats'), description: 'Per node id.' },
      rowsWritten: int('Records inserted or changed by the run.'),
      error: str(),
    },
    ['id', 'pipelineId', 'status', 'trigger', 'startedAt', 'nodeStats', 'rowsWritten'],
  ),
  PipelineNode: obj(
    {
      id: str(),
      kind: ref('NodeKind'),
      label: str(),
      position: obj({ x: num(), y: num() }, ['x', 'y']),
      config: freeObject('Depends on `kind`: source options, an expression, join keys, field mappings and so on.'),
    },
    ['id', 'kind', 'label', 'position', 'config'],
  ),
  PipelineEdge: obj(
    { id: str(), source: str('Node id.'), target: str('Node id.'), targetHandle: { type: ['string', 'null'], description: 'For join targets: "left" or "right".' } },
    ['id', 'source', 'target'],
  ),
  TraceSource: obj(
    {
      nodeId: str(),
      nodeLabel: str(),
      connectionId: str(),
      connectionName: str(),
      kind: ref('ConnectorKind'),
      mode: oneOf(['batch', 'stream']),
      detail: str('What is read, e.g. "topic orders", "feed vessel_positions" or the SQL query.'),
      rowsLastRun: int(),
    },
    ['nodeId', 'nodeLabel', 'connectionId', 'connectionName', 'kind', 'mode', 'detail', 'rowsLastRun'],
  ),
  TraceStep: obj(
    { nodeId: str(), label: str(), kind: ref('NodeKind'), summary: str('One line describing what the step does.'), rowsIn: int(), rowsOut: int(), errors: int() },
    ['nodeId', 'label', 'kind', 'summary', 'rowsIn', 'rowsOut', 'errors'],
  ),
  TraceDestination: obj(
    { nodeId: str(), modelId: str(), modelName: str(), writeMode: oneOf(['upsert', 'append']), mappedFields: int(), rowsLastRun: int('Rows delivered to the model by the last run, changed or not.') },
    ['nodeId', 'modelId', 'modelName', 'writeMode', 'mappedFields', 'rowsLastRun'],
  ),
  IntegrationTrace: obj(integrationProperties, integrationRequired, 'An integration is a pipeline seen from outside: sources → steps → destination models.'),
  FieldLineage: obj(
    {
      modelId: str(),
      field: str(),
      expression: str(),
      origins: arr(obj({ sourceNodeId: str(), connectionName: str(), column: str() }, ['sourceNodeId', 'connectionName', 'column']), 'Source columns the field ultimately depends on. Empty for constants.'),
      via: arr(str(), 'Labels of the steps that computed or reshaped the value, upstream first.'),
    },
    ['modelId', 'field', 'expression', 'origins', 'via'],
    'Best effort: derived by following expressions back through the graph.',
  ),
  IntegrationTraceDetail: obj(
    {
      ...integrationProperties,
      nodes: arr(ref('PipelineNode')),
      edges: arr(ref('PipelineEdge')),
      fieldLineage: arr(ref('FieldLineage')),
      recentRuns: arr(ref('PipelineRun'), 'Newest first.'),
      alerts: arr(ref('Alert'), 'Open and acknowledged alerts counted by `openAlerts`.'),
    },
    [...integrationRequired, 'nodes', 'edges', 'fieldLineage', 'recentRuns', 'alerts'],
  ),
  Alert: obj(
    {
      id: str(),
      checkId: str(),
      checkName: str(),
      kind: oneOf(CHECK_KINDS),
      severity: ref('Severity'),
      status: oneOf(['open', 'acknowledged', 'resolved']),
      message: str(),
      target: obj({ modelId: str(), pipelineId: str(), connectionId: str(), name: str() }, ['name'], 'What the alert is about; one of the ids is set.'),
      openedAt: dateTime(),
      lastSeenAt: dateTime(),
      acknowledgedAt: dateTime(),
      resolvedAt: dateTime(),
      occurrences: int('Evaluations that failed since the alert opened.'),
      violations: int(),
      sampleKeys: arr(str(), 'Up to 20 offending record keys.'),
    },
    ['id', 'checkId', 'checkName', 'kind', 'severity', 'status', 'message', 'target', 'openedAt', 'lastSeenAt', 'occurrences', 'violations'],
  ),
  CheckResult: obj(
    {
      checkId: str(),
      status: oneOf(['pass', 'fail', 'error'], 'error: the check itself could not be evaluated.'),
      evaluatedAt: dateTime(),
      message: str(),
      examined: int(),
      violations: int(),
      sampleKeys: arr(str()),
      targetId: str('Pipeline or connection id when a check covers several.'),
    },
    ['checkId', 'status', 'evaluatedAt', 'message', 'examined', 'violations'],
  ),
  TestResult: obj({ ok: bool(), message: str(), at: dateTime() }, ['ok', 'message', 'at']),
  Connection: obj(
    {
      id: str(),
      name: str(),
      kind: ref('ConnectorKind'),
      description: str(),
      config: freeObject('Connector settings. Secret values are never returned; they appear as a mask.'),
      lastTest: ref('TestResult'),
      createdAt: dateTime(),
      updatedAt: dateTime(),
    },
    ['id', 'name', 'kind', 'config', 'createdAt', 'updatedAt'],
  ),
  ConnectionTrace: obj(
    {
      connection: ref('Connection'),
      integrations: arr(
        obj({ id: str(), name: str(), health: ref('HealthStatus'), models: arr(obj({ id: str(), name: str() }, ['id', 'name'])) }, ['id', 'name', 'health', 'models']),
        'Integrations that read this connection, with the models they write.',
      ),
    },
    ['connection', 'integrations'],
  ),
  ModelField: obj(
    { name: str(), type: ref('FieldType'), required: bool(), role: oneOf([...SEMANTIC_ROLES, ...ITEM_PLACE_LINK_ROLES, ...PLACE_ROLES], 'What the field means to the tracker: an item role, a link from an item to a place, or a place role.'), description: str() },
    ['name', 'type'],
  ),
  DataModel: obj(
    {
      id: str(),
      name: str(),
      description: str(),
      primaryKey: arr(str(), 'Field names forming the upsert key.'),
      fields: arr(ref('ModelField')),
      createdAt: dateTime(),
      updatedAt: dateTime(),
      recordCount: int(),
      trackable: bool('All roles the tracker needs are mapped.'),
      placeModel: bool('The place roles are mapped: its records are places.'),
    },
    ['id', 'name', 'primaryKey', 'fields', 'createdAt', 'updatedAt'],
  ),
  ModelTrace: obj(
    {
      model: ref('DataModel'),
      integrations: arr(
        obj({ id: str(), name: str(), health: ref('HealthStatus'), sources: arr(ref('TraceSource')) }, ['id', 'name', 'health', 'sources']),
        'Integrations that write this model, with the sources they read.',
      ),
      checks: arr(ref('CheckResult'), 'Latest result of every check defined on this model.'),
    },
    ['model', 'integrations', 'checks'],
  ),
  LineageSource: obj(
    { nodeId: str(), nodeLabel: str(), connectionId: str(), connectionName: str(), kind: ref('ConnectorKind') },
    ['nodeId', 'nodeLabel', 'connectionId', 'connectionName', 'kind'],
  ),
  Lineage: obj(
    {
      pipelineId: str(),
      pipelineName: str(),
      runId: str(),
      sources: arr(ref('LineageSource'), 'Source nodes whose rows contributed to the record.'),
      steps: arr(obj({ nodeId: str(), label: str(), kind: ref('NodeKind') }, ['nodeId', 'label', 'kind']), 'Nodes the record passed through, sources first, destination last.'),
    },
    ['pipelineId', 'pipelineName', 'runId', 'sources', 'steps'],
    'How one stored record was produced.',
  ),
  RecordTrace: obj(
    {
      modelId: str(),
      recordKey: str(),
      record: freeObject('The stored record, by model field name.'),
      updatedAt: dateTime(),
      lineage: arr(ref('Lineage'), 'Distinct lineages that have written the record, latest first.'),
      history: arr(obj({ id: str(), at: dateTime(), changes, lineage: ref('Lineage') }, ['id', 'at', 'changes', 'lineage']), 'Writes to the record, oldest first (bounded).'),
      violations: arr(
        obj({ checkId: str(), checkName: str(), severity: ref('Severity'), message: str() }, ['checkId', 'checkName', 'severity', 'message']),
        'Enabled row-level checks (row_rule, bounds, required) this record currently breaks.',
      ),
    },
    ['modelId', 'recordKey', 'record', 'updatedAt', 'lineage', 'history', 'violations'],
  ),
  OpenLineageFacet: {
    type: 'object',
    properties: { _producer: { type: 'string', format: 'uri' }, _schemaURL: { type: 'string', format: 'uri' } },
    required: ['_producer', '_schemaURL'],
    additionalProperties: true,
  },
  OpenLineageDataset: obj(
    {
      namespace: str('Inputs: "<connector kind>://<connection name>". Outputs: "conflux".'),
      name: str('Inputs: what is read (topic, feed, query…). Outputs: the model name.'),
      facets: { type: 'object', additionalProperties: ref('OpenLineageFacet'), description: 'Outputs carry a `schema` facet with the model fields.' },
      outputFacets: { type: 'object', additionalProperties: ref('OpenLineageFacet'), description: 'On COMPLETE and FAIL: `outputStatistics.rowCount`.' },
    },
    ['namespace', 'name'],
  ),
  OpenLineageRunEvent: obj(
    {
      eventType: oneOf(['START', 'COMPLETE', 'FAIL']),
      eventTime: dateTime(),
      producer: { type: 'string', format: 'uri' },
      schemaURL: { type: 'string', format: 'uri' },
      run: obj(
        {
          runId: { type: 'string', format: 'uuid' },
          facets: { type: 'object', additionalProperties: ref('OpenLineageFacet'), description: 'FAIL events carry an `errorMessage` facet.' },
        },
        ['runId'],
      ),
      job: obj({ namespace: str('Always "conflux".'), name: str('The integration name.'), facets: { type: 'object', additionalProperties: ref('OpenLineageFacet') } }, ['namespace', 'name']),
      inputs: arr(ref('OpenLineageDataset')),
      outputs: arr(ref('OpenLineageDataset')),
    },
    ['eventType', 'eventTime', 'producer', 'schemaURL', 'run', 'job', 'inputs', 'outputs'],
    'An OpenLineage RunEvent (https://openlineage.io/spec/2-0-2/OpenLineage.json).',
  ),
};

const json = (schema: Schema, description: string) => ({ description, content: { 'application/json': { schema } } });
const failure = (description: string) => ({ description, content: { 'application/json': { schema: ref('Error') } } });
const unauthorized = { $ref: '#/components/responses/Unauthorized' };
const pathParam = (name: string, description: string) => ({ name, in: 'path', required: true, description, schema: { type: 'string' } });
const limitParam = (description: string, def: number, max: number) => ({ name: 'limit', in: 'query', required: false, description, schema: { type: 'integer', minimum: 1, maximum: max, default: def } });

const operation = (operationId: string, summary: string, tag: string, ok: unknown, extra: { parameters?: { name: string }[] } = {}, notFound?: string) => ({
  get: {
    operationId,
    summary,
    tags: [tag],
    ...extra,
    responses: {
      '200': ok,
      ...(extra.parameters?.some((p) => p.name === 'limit') ? { '400': failure('`limit` is not a non-negative number.') } : {}),
      '401': unauthorized,
      ...(notFound ? { '404': failure(notFound) } : {}),
    },
  },
});

export function traceOpenApi(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Conflux Traceability API',
      version: '1.0.0',
      summary: 'Read-only view of every integration: its sources, mechanism, destination models, runs, field lineage and record history.',
      description:
        'An integration is a Conflux pipeline seen from outside: sources → steps → destination model(s). Every route is a GET and changes nothing. ' +
        'Errors are returned as `{ "error": string }`.\n\n' +
        'Authentication is optional. When the server is started with `CONFLUX_TRACE_API_KEY`, every route (this document included) requires ' +
        '`Authorization: Bearer <key>`; nothing else grants access (the Conflux web app is given the key by its own web server). Without that variable no credentials are needed.',
    },
    servers: [{ url: '/api/trace/v1' }],
    security: [{}, { bearerAuth: [] }],
    tags: [
      { name: 'Integrations', description: 'Pipelines as integrations: topology, health, runs and lineage.' },
      { name: 'Entities', description: 'Traces seen from a connection, a model or a single record.' },
      { name: 'Meta' },
    ],
    paths: {
      '/openapi.json': operation('getOpenApi', 'This document', 'Meta', json({ type: 'object', additionalProperties: true }, 'The OpenAPI 3.1 document.')),
      '/integrations': operation('listIntegrations', 'All integrations with health and last-run figures', 'Integrations', json(arr(ref('IntegrationTrace')), 'Every integration, in creation order.')),
      '/integrations/{id}': operation(
        'getIntegration',
        'One integration with its graph, field lineage, recent runs and active alerts',
        'Integrations',
        json(ref('IntegrationTraceDetail'), 'The integration.'),
        { parameters: [pathParam('id', 'Integration (pipeline) id.')] },
        'No integration has this id.',
      ),
      '/integrations/{id}/runs': operation(
        'listIntegrationRuns',
        'Recent runs, newest first',
        'Integrations',
        json(arr(ref('PipelineRun')), 'Stored runs, newest first.'),
        { parameters: [pathParam('id', 'Integration (pipeline) id.'), limitParam('Number of runs.', 20, 100)] },
        'No integration has this id.',
      ),
      '/integrations/{id}/openlineage': operation(
        'getIntegrationOpenLineage',
        'Recent runs as OpenLineage RunEvents',
        'Integrations',
        json(arr(ref('OpenLineageRunEvent')), 'A START event per run and, once it finished, a COMPLETE or FAIL event; oldest event first.'),
        { parameters: [pathParam('id', 'Integration (pipeline) id.'), limitParam('Number of runs to describe.', 10, 100)] },
        'No integration has this id.',
      ),
      '/connections/{id}': operation(
        'getConnectionTrace',
        'Where the data of a connection goes',
        'Entities',
        json(ref('ConnectionTrace'), 'The connection and the integrations that read it.'),
        { parameters: [pathParam('id', 'Connection id.')] },
        'No connection has this id.',
      ),
      '/models/{id}': operation(
        'getModelTrace',
        'Where the data of a model comes from, and the state of its checks',
        'Entities',
        json(ref('ModelTrace'), 'The model, the integrations that write it and its latest check results.'),
        { parameters: [pathParam('id', 'Model id.')] },
        'No model has this id.',
      ),
      '/records/{modelId}/{recordKey}': operation(
        'getRecordTrace',
        'One record: current value, lineage, change history and rule violations',
        'Entities',
        json(ref('RecordTrace'), 'The record trace.'),
        { parameters: [pathParam('modelId', 'Model id.'), pathParam('recordKey', 'Primary-key string of the record (URL-encoded).')] },
        'The model or the record does not exist.',
      ),
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'The value of CONFLUX_TRACE_API_KEY. Only enforced when the server has that variable set.' },
      },
      responses: {
        Unauthorized: failure('CONFLUX_TRACE_API_KEY is set on the server and the request carried no valid bearer key.'),
      },
      schemas,
    },
  };
}

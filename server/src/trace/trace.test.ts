import { describe, expect, it } from 'vitest';
import type { Alert, PipelineEdge, PipelineNode, PipelineRun } from '@conflux/shared';
import { connectors } from '../connectors/index.ts';
import { seedDemo, DEMO_LANE_PIPELINE, DEMO_TRACKING_PIPELINE } from '../seed.ts';
import { createStore } from '../store.ts';
import { fieldLineage } from './fieldLineage.ts';
import { healthOf, integrationTrace, sourceDetail, stepSummary } from './integration.ts';
import { traceOpenApi } from './openapi.ts';
import { openLineageEvents, runUuid } from './openlineage.ts';
import { createSourceColumnSampler } from './sourceColumns.ts';

function demo() {
  const store = createStore(':memory:');
  seedDemo(store);
  const pipelines = store.listPipelines();
  const tracking = pipelines.find((p) => p.name === DEMO_TRACKING_PIPELINE)!;
  const lanes = pipelines.find((p) => p.name === DEMO_LANE_PIPELINE)!;
  return { store, tracking, lanes };
}

const node = (id: string, kind: PipelineNode['kind'], config: unknown, label = id): PipelineNode => ({ id, kind, label, position: { x: 0, y: 0 }, config }) as PipelineNode;
const edge = (source: string, target: string, targetHandle?: string): PipelineEdge => ({ id: `${source}-${target}`, source, target, targetHandle });

describe('field lineage', () => {
  it('resolves every Shipment field of the seeded tracking pipeline to plausible source columns', async () => {
    const { store, tracking } = demo();
    const sourceColumns = await createSourceColumnSampler(store, connectors).forPipeline(tracking);
    expect(sourceColumns.size).toBe(5);
    const lineage = fieldLineage({ nodes: tracking.nodes, edges: tracking.edges, connectionName: (id) => store.getConnection(id)?.name, sourceColumns });
    const shipment = store.listModels().find((m) => m.name === 'Shipment')!;
    expect(lineage.map((l) => l.field)).toEqual(shipment.fields.map((f) => f.name));

    const of = (field: string) => lineage.find((l) => l.field === field)!;
    const origins = (field: string) => of(field).origins.map((o) => `${o.sourceNodeId}.${o.column}`).sort();
    for (const l of lineage) {
      expect(l.modelId).toBe(shipment.id);
      expect(l.origins.length, `${l.field} has no origin`).toBeGreaterThan(0);
      expect(l.via, l.field).toContain('Normalise to Shipment');
    }

    // a rename through the map
    expect(origins('tracking_id')).toEqual(['src-bookings.bookingRef']);
    expect(of('tracking_id').origins[0].connectionName).toBe('Carrier bookings API (simulated)');
    expect(origins('weight_kg')).toEqual(['src-orders.gross_weight_kg']);
    // a nested path is followed by its top-level column
    expect(origins('carrier')).toEqual(['src-bookings.carrier']);
    // the right side of the third join, behind a dedupe
    expect(origins('customs_hold_reason')).toEqual(['src-customs.HOLD_REASON']);
    expect(of('customs_hold_reason').via).toEqual(['+ customs status', 'Normalise to Shipment']);
    // an output named like an input: "eta" the model field is the order's requested delivery, "port_eta" the booking's eta
    expect(origins('eta')).toEqual(['src-orders.requested_delivery_at']);
    expect(origins('port_eta')).toEqual(['src-bookings.eta']);
    // fields computed from earlier fields of the same map
    expect(origins('international')).toEqual(['src-orders.delivery_country', 'src-orders.supplier_country']);
    expect(origins('customs_status')).toEqual(['src-customs.STATUS', 'src-orders.delivery_country', 'src-orders.supplier_country']);
    expect(origins('current_lat')).toEqual(
      ['src-bookings.pod', 'src-customs.STATUS', 'src-orders.factory_lat', 'src-positions.lat', 'src-trucks.gps', 'src-trucks.leg'].sort(),
    );
    // "status" the model field is computed from the truck's own "status" column among others
    expect(origins('status')).toContain('src-trucks.status');
    expect(origins('status')).toContain('src-customs.STATUS');
    expect(origins('stage')).toContain('src-positions.nav_status');
  });

  it('follows aggregates, and names the destination when it computes', async () => {
    const { store, lanes } = demo();
    const sourceColumns = await createSourceColumnSampler(store, connectors).forPipeline(lanes);
    const lineage = fieldLineage({ nodes: lanes.nodes, edges: lanes.edges, connectionName: (id) => store.getConnection(id)?.name, sourceColumns });
    const of = (field: string) => lineage.find((l) => l.field === field)!;
    expect(of('origin_country')).toMatchObject({ origins: [{ sourceNodeId: 'src-orders', column: 'supplier_country' }], via: ['Lane facts', 'Group by lane and mode'] });
    expect(of('mode').origins).toMatchObject([{ sourceNodeId: 'src-bookings', column: 'transportMode' }]);
    expect(of('total_weight_kg')).toMatchObject({ origins: [{ sourceNodeId: 'src-orders', column: 'gross_weight_kg' }], via: ['Lane facts', 'Group by lane and mode', 'Lane summary'] });
    // count(*) depends on no column
    expect(of('shipments')).toMatchObject({ origins: [], via: ['Group by lane and mode'] });
    expect(of('lane').origins.map((o) => o.column).sort()).toEqual(['delivery_country', 'supplier_country']);
  });

  it('honours replace, drop, right prefixes, unions and literals; survives cycles and unknown sources', () => {
    const nodes = [
      node('a', 'source', { connectionId: 'ca', options: {} }),
      node('b', 'source', { connectionId: 'cb', options: {} }),
      node('j', 'join', { type: 'left', leftKey: 'id', rightKey: 'id', rightPrefix: 'r_' }, 'Join'),
      node('m', 'map', { mode: 'extend', fields: [{ name: 'total', expression: 'qty * r_price' }, { name: 'kind', expression: "'fixed'" }, { name: 'stamp', expression: 'now()' }], drop: ['secret'] }, 'Extend'),
      node('u', 'union', {}),
      node('f', 'filter', { expression: 'total > 0' }),
      node('d', 'destination', {
        modelId: 'mdl',
        writeMode: 'upsert',
        mappings: [
          { field: 'total', expression: 'total' },
          { field: 'price', expression: 'r_price' },
          { field: 'id', expression: 'id' },
          { field: 'kind', expression: 'kind' },
          { field: 'stamp', expression: 'stamp' },
          { field: 'secret', expression: 'secret' },
          { field: 'constant', expression: "'x'" },
          { field: 'broken', expression: 'qty +' },
        ],
      }),
    ];
    const edges = [edge('a', 'j', 'left'), edge('b', 'j', 'right'), edge('j', 'm'), edge('m', 'u'), edge('a', 'u'), edge('u', 'f'), edge('f', 'd')];
    const names: Record<string, string> = { ca: 'Orders', cb: 'Prices' };
    const lineage = fieldLineage({ nodes, edges, connectionName: (id) => names[id] });
    const of = (field: string) => lineage.find((l) => l.field === field)!;
    const origins = (field: string) => of(field).origins.map((o) => `${o.connectionName}.${o.column}`).sort();

    // total is computed in the map from the left side and a prefixed right column; the union also lets the raw source through.
    // With unknown source columns the left source might itself carry a column called r_price, so it is listed too.
    expect(origins('total')).toEqual(['Orders.qty', 'Orders.r_price', 'Orders.total', 'Prices.price']);
    expect(of('total').via).toEqual(['Join', 'Extend']);
    // a prefixed column comes from the right input with the prefix removed, or from a left column of that very name
    expect(origins('price')).toEqual(['Orders.r_price', 'Prices.price']);
    expect(origins('id')).toEqual(['Orders.id']);
    // literals and now() have no origin
    expect(of('kind')).toMatchObject({ origins: [], via: ['Extend'] });
    expect(of('stamp')).toMatchObject({ origins: [], via: ['Extend'] });
    expect(of('constant')).toMatchObject({ origins: [], via: [] });
    expect(of('broken')).toMatchObject({ origins: [], expression: 'qty +' });
    // dropped in the map: only the union's other branch can supply it
    expect(origins('secret')).toEqual(['Orders.secret']);

    // With known columns the ambiguity disappears.
    const known = fieldLineage({ nodes, edges, connectionName: (id) => names[id], sourceColumns: new Map([['a', new Set(['id', 'qty', 'secret'])], ['b', new Set(['id', 'price'])]]) });
    const k = (field: string) => known.find((l) => l.field === field)!.origins.map((o) => `${o.connectionName}.${o.column}`).sort();
    expect(k('total')).toEqual(['Orders.qty', 'Prices.price']);
    expect(k('price')).toEqual(['Prices.price']);
    expect(k('kind')).toEqual([]);
    expect(k('stamp')).toEqual([]);

    // replace mode hides everything that is not listed
    const replaced = fieldLineage({
      nodes: [node('a', 'source', { connectionId: 'ca', options: {} }), node('m', 'map', { mode: 'replace', fields: [{ name: 'x', expression: 'y' }] }), node('d', 'destination', { modelId: 'mdl', writeMode: 'upsert', mappings: [{ field: 'x', expression: 'x' }, { field: 'y', expression: 'y' }] })],
      edges: [edge('a', 'm'), edge('m', 'd')],
      connectionName: () => 'A',
    });
    expect(replaced.map((l) => l.origins.map((o) => o.column))).toEqual([['y'], []]);

    // a cycle terminates
    const cyclic = fieldLineage({
      nodes: [node('f1', 'filter', { expression: 'true' }), node('f2', 'filter', { expression: 'true' }), node('d', 'destination', { modelId: 'mdl', writeMode: 'upsert', mappings: [{ field: 'x', expression: 'x' }] })],
      edges: [edge('f1', 'f2'), edge('f2', 'f1'), edge('f2', 'd')],
      connectionName: () => undefined,
    });
    expect(cyclic).toMatchObject([{ field: 'x', origins: [] }]);
  });

  it('stays fast when derived fields build on each other (regression: one walk per path was exponential)', () => {
    // f_i = f_(i-1) + g_(i-1), g_i = f_(i-1) - g_(i-1): 2^30 paths from f30 back to the two source columns.
    const fields = [
      { name: 'f0', expression: 'a' },
      { name: 'g0', expression: 'b' },
    ];
    const depth = 30;
    for (let i = 1; i <= depth; i++) {
      fields.push({ name: `f${i}`, expression: `f${i - 1} + g${i - 1}` });
      fields.push({ name: `g${i}`, expression: `f${i - 1} - g${i - 1}` });
    }
    const chain = {
      nodes: [
        node('s', 'source', { connectionId: 'c', options: {} }),
        node('m', 'map', { mode: 'extend', fields }, 'Derive'),
        node('d', 'destination', { modelId: 'mdl', writeMode: 'upsert', mappings: [{ field: 'out', expression: `f${depth}` }] }),
      ],
      edges: [edge('s', 'm'), edge('m', 'd')],
      connectionName: () => 'Src',
    };
    const started = performance.now();
    const [out] = fieldLineage(chain);
    // The lenient retry (sampled columns that miss the field) must be just as quick.
    const [retried] = fieldLineage({ ...chain, sourceColumns: new Map([['s', new Set(['other'])]]) });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(out.origins.map((o) => o.column).sort()).toEqual(['a', 'b']);
    expect(out.via).toEqual(['Derive']);
    expect(retried.origins.map((o) => o.column).sort()).toEqual(['a', 'b']);

    // The same shape across steps: a ladder of unions, each fed twice by the one before.
    const nodes = [node('s', 'source', { connectionId: 'c', options: {} })];
    const edges: PipelineEdge[] = [];
    let previous = 's';
    for (let i = 0; i < 30; i++) {
      const [left, right, join] = [`l${i}`, `r${i}`, `u${i}`];
      nodes.push(node(left, 'filter', { expression: 'true' }), node(right, 'filter', { expression: 'true' }), node(join, 'union', {}));
      edges.push(edge(previous, left), edge(previous, right), edge(left, join), { ...edge(right, join), id: `${right}-${join}` });
      previous = join;
    }
    nodes.push(node('d', 'destination', { modelId: 'mdl', writeMode: 'upsert', mappings: [{ field: 'x', expression: 'x' }] }));
    edges.push(edge(previous, 'd'));
    const t1 = performance.now();
    const ladder = fieldLineage({ nodes, edges, connectionName: () => 'Src' });
    expect(performance.now() - t1).toBeLessThan(1000);
    expect(ladder[0].origins).toEqual([{ sourceNodeId: 's', connectionName: 'Src', column: 'x' }]);
  });

  it('gives the same answer for a column inside a cycle however it is reached', () => {
    // f1 ⇄ f2 is a cycle fed by a source; both destinations must find the source through it.
    const nodes = [
      node('s', 'source', { connectionId: 'c', options: {} }),
      node('f1', 'union', {}),
      node('f2', 'filter', { expression: 'true' }),
      node('d1', 'destination', { modelId: 'mdl', writeMode: 'upsert', mappings: [{ field: 'x', expression: 'x' }] }),
      node('d2', 'destination', { modelId: 'mdl', writeMode: 'upsert', mappings: [{ field: 'x', expression: 'x' }, { field: 'again', expression: 'x' }] }),
    ];
    const edges = [edge('s', 'f1'), edge('f1', 'f2'), edge('f2', 'f1'), edge('f2', 'd1'), edge('f1', 'd2')];
    const out = fieldLineage({ nodes, edges, connectionName: () => 'Src' });
    expect(out.map((l) => l.origins.map((o) => `${o.sourceNodeId}.${o.column}`))).toEqual([['s.x'], ['s.x'], ['s.x']]);
  });
});

describe('integration trace', () => {
  const finished = (status: 'success' | 'failed', stats: PipelineRun['nodeStats'] = {}): PipelineRun => ({
    id: `r-${status}-${Math.random()}`,
    pipelineId: '',
    status,
    trigger: 'schedule',
    startedAt: new Date(Date.now() - 2000).toISOString(),
    finishedAt: new Date(Date.now() - 1000).toISOString(),
    nodeStats: stats,
    rowsWritten: 7,
    ...(status === 'failed' ? { error: 'Node "x" failed: boom' } : {}),
  });
  const alert = (severity: Alert['severity'], target: Alert['target']): Alert => ({
    id: 'a', checkId: 'c', checkName: 'n', kind: 'row_rule', severity, status: 'open', message: '', target, openedAt: '', lastSeenAt: '', occurrences: 1, violations: 1,
  });

  it('describes sources, steps and destinations from the stored graph and last run', () => {
    const { store, tracking } = demo();
    store.saveRun({ ...finished('success', { 'src-orders': { rowsIn: 0, rowsOut: 12, errors: 0, ms: 1 }, 'join-bookings': { rowsIn: 24, rowsOut: 12, errors: 0, ms: 1 }, 'dest-shipment': { rowsIn: 12, rowsOut: 11, errors: 0, ms: 1 } }), pipelineId: tracking.id });
    const { related, ...trace } = integrationTrace(store.getPipeline(tracking.id)!, { store, connectors, activeAlerts: [] });
    expect(related).toEqual([]);
    expect(trace).toMatchObject({ name: DEMO_TRACKING_PIPELINE, health: 'healthy', enabled: true, openAlerts: 0, stats: { runs: 1, succeeded: 1, failed: 0, rowsWritten: 7, avgDurationMs: 1000 } });
    expect(trace.sources.map((s) => [s.nodeId, s.kind, s.mode, s.detail, s.rowsLastRun])).toEqual([
      ['src-orders', 'simulator', 'stream', 'feed purchase_orders', 12],
      ['src-bookings', 'simulator', 'stream', 'feed bookings', 0],
      ['src-positions', 'simulator', 'stream', 'feed vessel_positions', 0],
      ['src-customs', 'simulator', 'stream', 'feed customs_events', 0],
      ['src-trucks', 'simulator', 'stream', 'feed truck_telemetry', 0],
    ]);
    expect(trace.steps.map((s) => s.kind)).not.toContain('source');
    expect(trace.steps.map((s) => s.kind)).not.toContain('destination');
    // topological: every join comes after the dedupe that feeds its right side, and the map is last
    const position = (id: string) => trace.steps.findIndex((s) => s.nodeId === id);
    expect(position('latest-customs')).toBeLessThan(position('join-customs'));
    expect(position('join-bookings')).toBeLessThan(position('join-position'));
    expect(position('normalise')).toBe(trace.steps.length - 1);
    const step = (id: string) => trace.steps.find((s) => s.nodeId === id)!;
    expect(step('join-bookings')).toMatchObject({ summary: 'inner join on po_number = poNumber', rowsIn: 24, rowsOut: 12 });
    expect(step('latest-position').summary).toBe('keeps the last row per booking_ref ordered by ts');
    expect(step('normalise').summary).toMatch(/^outputs 45 fields: tracking_id, po_number, description, sku and 41 more$/);
    expect(trace.destinations).toMatchObject([{ nodeId: 'dest-shipment', modelName: 'Shipment', writeMode: 'upsert', mappedFields: 45, rowsLastRun: 11 }]);
  });

  it('summarises every kind of step and source', () => {
    expect(stepSummary(node('f', 'filter', { expression: "status in ['HELD']" }), 1)).toBe("keeps rows where status in ['HELD']");
    expect(stepSummary(node('a', 'aggregate', { groupBy: ['lane'], aggregations: [{ name: 'n', fn: 'count' }, { name: 'kg', fn: 'sum', expression: 'weight' }] }), 1)).toBe('groups by lane → count(*) as n, sum(weight) as kg');
    expect(stepSummary(node('u', 'union', {}), 3)).toBe('concatenates the rows of 3 inputs');
    expect(stepSummary(node('s', 'sort', { by: [{ expression: 'eta', dir: 'desc' }], limit: 10 }), 1)).toBe('sorts by eta desc, first 10 rows');
    expect(stepSummary(node('m', 'map', { mode: 'extend', fields: [{ name: 'x', expression: '1' }], drop: ['y'] }), 1)).toBe('adds or overwrites 1 field: x; drops y');
    expect(sourceDetail(connectors.kafka.spec.sourceFields, { topic: 'orders', format: 'json' })).toBe('topic orders');
    expect(sourceDetail(connectors.postgres.spec.sourceFields, { query: 'SELECT a,\n  b\nFROM po' })).toBe('SELECT a, b FROM po');
    expect(sourceDetail(connectors.rest.spec.sourceFields, { method: 'GET', path: '/bookings' })).toBe('path /bookings');
    expect(sourceDetail(connectors.file.spec.sourceFields, { format: 'csv', url: 'https://example.com/a.csv' })).toBe('url https://example.com/a.csv');
    expect(sourceDetail(connectors.kafka.spec.sourceFields, {})).toBe('default source options');
  });

  it('derives health from the last run and the alerts that concern the integration', () => {
    const { tracking } = demo();
    const onPipeline = { pipelineId: tracking.id, name: 'p' };
    const onModel = { modelId: 'any', name: 'm' };
    expect(healthOf(tracking, undefined, [])).toBe('idle');
    expect(healthOf({ ...tracking, enabled: false }, finished('failed'), [])).toBe('idle');
    expect(healthOf(tracking, finished('success'), [])).toBe('healthy');
    expect(healthOf(tracking, finished('failed'), [])).toBe('failing');
    expect(healthOf(tracking, finished('success', { n: { rowsIn: 5, rowsOut: 4, errors: 1, ms: 1 } }), [])).toBe('degraded');
    expect(healthOf(tracking, finished('success'), [alert('critical', onPipeline)])).toBe('failing');
    expect(healthOf(tracking, finished('success'), [alert('critical', { connectionId: 'c', name: 'c' })])).toBe('failing');
    expect(healthOf(tracking, finished('success'), [alert('warning', onPipeline)])).toBe('degraded');
    expect(healthOf(tracking, finished('success'), [alert('critical', onModel)])).toBe('degraded');
    expect(healthOf(tracking, finished('success'), [alert('info', onPipeline)])).toBe('healthy');
  });
});

describe('OpenLineage and OpenAPI', () => {
  it('emits START and a terminal event per finished run, with UUID run ids and the required fields', () => {
    const { store, tracking } = demo();
    const shipment = store.listModels().find((m) => m.name === 'Shipment')!;
    const runs: PipelineRun[] = [
      { id: 'not-a-uuid', pipelineId: tracking.id, status: 'running', trigger: 'schedule', startedAt: '2026-01-01T00:00:20.000Z', nodeStats: {}, rowsWritten: 0 },
      { id: 'run-2', pipelineId: tracking.id, status: 'failed', trigger: 'schedule', startedAt: '2026-01-01T00:00:10.000Z', finishedAt: '2026-01-01T00:00:11.000Z', nodeStats: {}, rowsWritten: 0, error: 'boom' },
      { id: '0b0e7c3a-6f3e-4d0e-9d55-0d6a3c0f9a11', pipelineId: tracking.id, status: 'success', trigger: 'manual', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', nodeStats: { 'dest-shipment': { rowsIn: 9, rowsOut: 9, errors: 0, ms: 1 } }, rowsWritten: 9 },
    ];
    const sources = integrationTrace(tracking, { store, connectors, activeAlerts: [] }).sources;
    const events = openLineageEvents(tracking, runs, sources, [{ nodeId: 'dest-shipment', model: shipment }]);
    expect(events.map((e) => e.eventType)).toEqual(['START', 'COMPLETE', 'START', 'FAIL', 'START']);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const e of events) {
      expect(e.run.runId).toMatch(uuid);
      expect(Number.isNaN(Date.parse(e.eventTime))).toBe(false);
      expect(e.producer).toMatch(/^https:\/\//);
      expect(e.schemaURL).toMatch(/^https:\/\/openlineage\.io\/spec\/.*RunEvent$/);
      expect(e.job).toMatchObject({ namespace: 'conflux', name: DEMO_TRACKING_PIPELINE });
      expect(e.inputs).toHaveLength(5);
      expect(e.outputs[0]).toMatchObject({ namespace: 'conflux', name: 'Shipment' });
      expect((e.outputs[0].facets!.schema.fields as unknown[]).length).toBe(shipment.fields.length);
    }
    expect(events[0].run.runId).toBe('0b0e7c3a-6f3e-4d0e-9d55-0d6a3c0f9a11');
    expect(events[0].inputs[0]).toEqual({ namespace: 'simulator://ERP purchase orders (simulated warehouse)', name: 'feed purchase_orders' });
    expect(events[1].outputs[0].outputFacets!.outputStatistics.rowCount).toBe(9);
    expect(events[3].run.facets!.errorMessage).toMatchObject({ message: 'boom', programmingLanguage: 'typescript' });
    expect(events[2].run.runId).toBe(events[3].run.runId);
    expect(runUuid('run-2')).toBe(runUuid('run-2'));
    expect(runUuid('run-2')).not.toBe(runUuid('run-3'));
  });

  it('serves an OpenAPI 3.1 document whose references all resolve', () => {
    const doc = traceOpenApi() as { openapi: string; servers: unknown; paths: Record<string, { get: { operationId: string; responses: Record<string, unknown> } }>; components: { schemas: Record<string, unknown>; securitySchemes: Record<string, unknown>; responses: Record<string, unknown> } };
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers).toEqual([{ url: '/api/trace/v1' }]);
    expect(Object.keys(doc.paths)).toEqual([
      '/openapi.json',
      '/integrations',
      '/integrations/{id}',
      '/integrations/{id}/runs',
      '/integrations/{id}/openlineage',
      '/connections/{id}',
      '/models/{id}',
      '/records/{modelId}/{recordKey}',
    ]);
    expect(doc.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    const ids = Object.values(doc.paths).map((p) => p.get.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/(schemas|responses)\/([^"]+)"/g)];
    expect(refs.length).toBeGreaterThan(30);
    for (const [, section, name] of refs) expect(doc.components[section as 'schemas' | 'responses'][name], `${section}/${name}`).toBeDefined();
    for (const name of ['IntegrationTrace', 'IntegrationTraceDetail', 'PipelineRun', 'ConnectionTrace', 'ModelTrace', 'RecordTrace', 'OpenLineageRunEvent', 'FieldLineage', 'Alert', 'CheckResult', 'Error']) {
      expect(doc.components.schemas[name], name).toBeDefined();
    }
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Connection,
  ConnectorKind,
  DataModel,
  Lineage,
  Pipeline,
  PipelineDraft,
  PipelineEdge,
  PipelineNode,
  PipelineRun,
  Row,
  ServerEvent,
} from '@conflux/shared';
import type { Connector, ConnectorRegistry, EventBus, SourceReadContext, Store, WriteRecord } from '../contracts.ts';
import { createEngine } from './index.ts';
import { coerce } from './destination.ts';
import { buildGraph, upstreamClosure } from './graph.ts';

// ───────────── in-memory fakes ─────────────

const NOW = '2026-01-01T00:00:00.000Z';

function fakeStore() {
  const connections = new Map<string, Connection>();
  const models = new Map<string, DataModel>();
  const pipelines = new Map<string, Pipeline>();
  const records = new Map<string, Map<string, { data: Row; lineage: Lineage }>>();
  const cursors = new Map<string, unknown>();
  const runs: PipelineRun[] = [];
  const writes: { modelId: string; records: WriteRecord[]; mode: string }[] = [];
  let seq = 0;

  const store: Partial<Store> = {
    listConnections: () => [...connections.values()],
    getConnection: (id) => connections.get(id),
    listModels: () => [...models.values()],
    getModel: (id) => models.get(id),
    listPipelines: () => [...pipelines.values()],
    getPipeline: (id) => pipelines.get(id),
    writeRecords(modelId, recs, mode) {
      writes.push({ modelId, records: recs, mode });
      const model = models.get(modelId)!;
      const table = records.get(modelId) ?? new Map();
      records.set(modelId, table);
      const summary = { inserted: 0, updated: 0, unchanged: 0, changedKeys: [] as string[] };
      for (const r of recs) {
        const key = mode === 'append' ? `auto-${++seq}` : model.primaryKey.map((k) => String(r.data[k])).join('|');
        const existing = table.get(key);
        if (!existing) summary.inserted++;
        else if (JSON.stringify(existing.data) === JSON.stringify(r.data)) {
          summary.unchanged++;
          continue;
        } else summary.updated++;
        table.set(key, r);
        summary.changedKeys.push(key);
      }
      return summary;
    },
    saveRun: (run) => void runs.push(structuredClone(run)),
    listRuns: () => runs,
    getCursor: (p, n) => cursors.get(`${p}/${n}`),
    setCursor: (p, n, c) => void cursors.set(`${p}/${n}`, c),
  };
  return { store: store as Store, connections, models, pipelines, records, cursors, runs, writes };
}

function fakeConnector(read: (ctx: SourceReadContext) => Promise<{ rows: Row[]; cursor?: unknown }> | { rows: Row[]; cursor?: unknown }): Connector {
  return {
    spec: {
      kind: 'simulator',
      label: 'Fake',
      description: '',
      category: 'demo',
      mode: 'batch',
      connectionFields: [],
      sourceFields: [{ key: 'table', label: 'Table', type: 'text', required: true }],
    },
    test: async () => ({ ok: true, message: 'ok' }),
    read: async (ctx) => read(ctx),
  };
}

function fakeBus() {
  const events: ServerEvent[] = [];
  const bus: EventBus = { publish: (e) => void events.push(e), subscribe: () => () => {} };
  return { bus, events };
}

const ORDERS: Row[] = [
  { id: 1, sku: 'A', qty: 2, country: 'CN', at: '2026-01-03' },
  { id: 2, sku: 'B', qty: 5, country: 'DE', at: '2026-01-01' },
  { id: 3, sku: 'A', qty: 1, country: 'CN', at: '2026-01-02' },
  { id: 4, sku: 'C', qty: null, country: null, at: null },
];
const PRODUCTS: Row[] = [
  { sku: 'A', name: 'Anchor', price: 10 },
  { sku: 'B', name: 'Bolt', price: 2 },
  { sku: 'Z', name: 'Zip', price: 1 },
  { sku: null, name: 'Ghost', price: 0 },
];

function harness(tables: Record<string, Row[]> = { orders: ORDERS, products: PRODUCTS }) {
  const s = fakeStore();
  const { bus, events } = fakeBus();
  const reads: SourceReadContext[] = [];
  const connector = fakeConnector((ctx) => {
    reads.push(ctx);
    const table = String(ctx.options.table);
    if (table === 'boom') throw new Error('connection refused');
    const start = typeof ctx.cursor === 'number' ? ctx.cursor : 0;
    const rows = (tables[table] ?? []).slice(start, start + ctx.limit);
    return { rows, cursor: start + rows.length };
  });
  const connectors = { simulator: connector, kafka: connector } as unknown as ConnectorRegistry;
  const addConnection = (id: string, kind: ConnectorKind = 'simulator') =>
    s.connections.set(id, { id, name: `${id} conn`, kind, config: { secret: 'real-secret' }, createdAt: NOW, updatedAt: NOW });
  addConnection('c1');
  addConnection('c2', 'kafka');
  s.models.set('m1', {
    id: 'm1',
    name: 'Shipments',
    primaryKey: ['id'],
    fields: [
      { name: 'id', type: 'string', required: true },
      { name: 'label', type: 'string' },
      { name: 'total', type: 'number' },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  });
  const engine = createEngine({ store: s.store, connectors, bus });
  const savePipeline = (draft: PipelineDraft, id = 'p1'): Pipeline => {
    const p: Pipeline = { ...draft, id, createdAt: NOW, updatedAt: NOW };
    s.pipelines.set(id, p);
    return p;
  };
  return { ...s, engine, events, reads, savePipeline };
}

let nextEdge = 0;
const edge = (source: string, target: string, targetHandle?: string): PipelineEdge => ({ id: `e${++nextEdge}`, source, target, targetHandle });
const at = { x: 0, y: 0 };
const src = (id: string, table: string, connectionId = 'c1', limit?: number): PipelineNode => ({
  id,
  kind: 'source',
  label: `Source ${id}`,
  position: at,
  config: { connectionId, options: { table }, limit },
});
function node<K extends PipelineNode['kind']>(id: string, kind: K, config: Extract<PipelineNode, { kind: K }>['config']): PipelineNode {
  return { id, kind, label: `${kind} ${id}`, position: at, config } as PipelineNode;
}
const draft = (nodes: PipelineNode[], edges: PipelineEdge[]): PipelineDraft => ({
  name: 'Test pipeline',
  nodes,
  edges,
  schedule: { mode: 'manual' },
  enabled: true,
});

/** Preview a single transform fed by the orders source and return its rows. */
async function rowsOf(h: ReturnType<typeof harness>, n: PipelineNode, table = 'orders') {
  const res = await h.engine.preview({ pipeline: draft([src('s', table), n], [edge('s', n.id)]), nodeId: n.id });
  return res.nodes[n.id];
}

// ───────────── graph ─────────────

describe('graph', () => {
  it('orders topologically, finds cycles and upstream closures', () => {
    const nodes = [node('c', 'union', {}), src('a', 'orders'), node('b', 'union', {}), node('x', 'union', {}), node('y', 'union', {}), node('z', 'union', {})];
    const g = buildGraph(nodes, [edge('a', 'b'), edge('b', 'c'), edge('x', 'y'), edge('y', 'x'), edge('y', 'z'), edge('a', 'ghost')]);
    expect(g.order).toEqual(['a', 'b', 'c']);
    expect([...g.cyclic].sort()).toEqual(['x', 'y']);
    expect([...g.blocked].sort()).toEqual(['x', 'y', 'z']);
    expect(g.dangling).toHaveLength(1);
    expect([...upstreamClosure(g, 'b')].sort()).toEqual(['a', 'b']);
  });
});

// ───────────── ops ─────────────

describe('operations', () => {
  it('filter keeps truthy rows and drops rows whose expression throws', async () => {
    const h = harness();
    const p = await rowsOf(h, node('f', 'filter', { expression: 'qty > 1 && country == "CN"' }));
    expect(p.rows.map((r) => r.id)).toEqual([1]);
    expect(p.rowCount).toBe(1);
    expect(p.error).toBeUndefined();
  });

  it('map extend lets later fields use earlier ones and honours drop', async () => {
    const h = harness();
    const p = await rowsOf(
      h,
      node('m', 'map', {
        mode: 'extend',
        fields: [
          { name: 'double', expression: 'qty * 2' },
          { name: 'quad', expression: 'double * 2' },
          { name: 'tag', expression: "upper(sku) + '-' + id" },
        ],
        drop: ['at', 'country'],
      }),
    );
    expect(p.rows[0]).toEqual({ id: 1, sku: 'A', qty: 2, double: 4, quad: 8, tag: 'A-1' });
    expect(p.columns.map((c) => c.name)).toEqual(['id', 'sku', 'qty', 'double', 'quad', 'tag']);
  });

  it('map replace outputs only the listed fields', async () => {
    const h = harness();
    const p = await rowsOf(h, node('m', 'map', { mode: 'replace', fields: [{ name: 'k', expression: 'id' }, { name: 'k2', expression: 'k + 1' }] }));
    expect(p.rows).toEqual([{ k: 1, k2: 2 }, { k: 2, k2: 3 }, { k: 3, k2: 4 }, { k: 4, k2: 5 }]);
  });

  const joinDraft = (type: 'inner' | 'left' | 'full', rightPrefix?: string) =>
    draft(
      [src('o', 'orders'), src('p', 'products', 'c2'), node('j', 'join', { type, leftKey: 'sku', rightKey: 'sku', rightPrefix })],
      [edge('p', 'j', 'right'), edge('o', 'j', 'left')],
    );

  it('inner join matches on key, supports one-to-many and prefixes right fields', async () => {
    const h = harness();
    const res = await h.engine.preview({ pipeline: joinDraft('inner', 'p_') });
    const rows = res.nodes.j.rows;
    expect(rows.map((r) => [r.id, r.p_name])).toEqual([
      [1, 'Anchor'],
      [2, 'Bolt'],
      [3, 'Anchor'],
    ]);
    expect(rows[0]).toMatchObject({ sku: 'A', p_sku: 'A', p_price: 10 });
  });

  it('left and full joins keep unmatched rows; null keys never match', async () => {
    const h = harness({ orders: [...ORDERS, { id: 5, sku: null, qty: 1 }], products: PRODUCTS });
    const left = (await h.engine.preview({ pipeline: joinDraft('left') })).nodes.j.rows;
    expect(left.map((r) => [r.id, r.name])).toEqual([
      [1, 'Anchor'],
      [2, 'Bolt'],
      [3, 'Anchor'],
      [4, null],
      [5, null],
    ]);
    const full = (await h.engine.preview({ pipeline: joinDraft('full') })).nodes.j.rows;
    expect(full).toHaveLength(7);
    expect(full.slice(5).map((r) => [r.id, r.name])).toEqual([
      [null, 'Zip'],
      [null, 'Ghost'],
    ]);
  });

  it('join matches keys by their string form', async () => {
    const h = harness({ orders: [{ k: 1 }], products: [{ k: '1', v: 'x' }] });
    const d = draft(
      [src('o', 'orders'), src('p', 'products'), node('j', 'join', { type: 'inner', leftKey: 'k', rightKey: 'k', rightPrefix: 'r_' })],
      [edge('o', 'j', 'left'), edge('p', 'j', 'right')],
    );
    expect((await h.engine.preview({ pipeline: d })).nodes.j.rows).toEqual([{ k: 1, r_k: '1', r_v: 'x' }]);
  });

  it('fails a join that would explode past the row guard', async () => {
    const many = Array.from({ length: 800 }, (_, i) => ({ i, k: 1 }));
    const h = harness({ orders: many, products: many });
    const d = draft(
      [src('o', 'orders'), src('p', 'products'), node('j', 'join', { type: 'inner', leftKey: 'k', rightKey: 'k' })],
      [edge('o', 'j', 'left'), edge('p', 'j', 'right')],
    );
    h.savePipeline(d);
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('failed');
    expect(run.error).toContain('join j');
    expect(run.error).toMatch(/more than 500,000 rows/);
  });

  it('aggregate supports every function, grouped', async () => {
    const h = harness();
    const p = await rowsOf(
      h,
      node('a', 'aggregate', {
        groupBy: ['sku'],
        aggregations: [
          { name: 'n', fn: 'count' },
          { name: 'nQty', fn: 'count', expression: 'qty' },
          { name: 'sum', fn: 'sum', expression: 'qty' },
          { name: 'avg', fn: 'avg', expression: 'qty' },
          { name: 'min', fn: 'min', expression: 'at' },
          { name: 'max', fn: 'max', expression: 'qty' },
          { name: 'first', fn: 'first', expression: 'id' },
          { name: 'last', fn: 'last', expression: 'id' },
          { name: 'ids', fn: 'collect', expression: 'id' },
        ],
      }),
    );
    expect(p.rows).toEqual([
      { sku: 'A', n: 2, nQty: 2, sum: 3, avg: 1.5, min: '2026-01-02', max: 2, first: 1, last: 3, ids: [1, 3] },
      { sku: 'B', n: 1, nQty: 1, sum: 5, avg: 5, min: '2026-01-01', max: 5, first: 2, last: 2, ids: [2] },
      { sku: 'C', n: 1, nQty: 0, sum: 0, avg: null, min: null, max: null, first: 4, last: 4, ids: [4] },
    ]);
  });

  it('aggregate without groupBy yields one global row, even over no rows', async () => {
    const h = harness();
    const agg = node('a', 'aggregate', { groupBy: [], aggregations: [{ name: 'n', fn: 'count' }, { name: 'total', fn: 'sum', expression: 'qty' }] });
    expect((await rowsOf(h, agg)).rows).toEqual([{ n: 4, total: 8 }]);
    expect((await rowsOf(h, agg, 'empty')).rows).toEqual([{ n: 0, total: 0 }]);
  });

  it('union concatenates inputs in edge order', async () => {
    const h = harness();
    const d = draft([src('o', 'orders'), src('p', 'products'), node('u', 'union', {})], [edge('p', 'u'), edge('o', 'u')]);
    const p = (await h.engine.preview({ pipeline: d })).nodes.u;
    expect(p.rowCount).toBe(8);
    expect(p.rows[0].name).toBe('Anchor');
    expect(p.rows[4].id).toBe(1);
    expect(p.columns.map((c) => c.name)).toEqual(['sku', 'name', 'price', 'id', 'qty', 'country', 'at']);
  });

  it('dedupe keeps first/last per key, optionally ordered', async () => {
    const h = harness();
    const ids = async (config: { keys: string[]; keep: 'first' | 'last'; orderBy?: string }) =>
      (await rowsOf(h, node('d', 'dedupe', config))).rows.map((r) => r.id);
    expect(await ids({ keys: ['sku'], keep: 'first' })).toEqual([1, 2, 4]);
    expect(await ids({ keys: ['sku'], keep: 'last' })).toEqual([2, 3, 4]);
    expect(await ids({ keys: ['sku'], keep: 'first', orderBy: 'at' })).toEqual([2, 3, 4]);
    expect(await ids({ keys: ['sku', 'country'], keep: 'last', orderBy: 'qty' })).toEqual([1, 2, 4]);
  });

  it('sort is multi-key, stable, nulls last, with limit', async () => {
    const h = harness();
    const ids = async (config: { by: { expression: string; dir: 'asc' | 'desc' }[]; limit?: number }) =>
      (await rowsOf(h, node('s2', 'sort', config))).rows.map((r) => r.id);
    expect(await ids({ by: [{ expression: 'qty', dir: 'desc' }] })).toEqual([2, 1, 3, 4]);
    expect(await ids({ by: [{ expression: 'qty', dir: 'asc' }] })).toEqual([3, 1, 2, 4]);
    expect(await ids({ by: [{ expression: 'sku', dir: 'asc' }, { expression: 'id', dir: 'desc' }] })).toEqual([3, 1, 2, 4]);
    expect(await ids({ by: [{ expression: 'country', dir: 'asc' }] })).toEqual([1, 3, 2, 4]);
    expect(await ids({ by: [{ expression: 'id', dir: 'desc' }], limit: 2 })).toEqual([4, 3]);
  });

  it('infers column types, treating ISO-looking strings as datetime', async () => {
    const h = harness({ orders: [{ a: null, b: 1 }, { a: 'x', b: 2, c: true, d: '2026-01-02T03:04:05Z', e: { n: 1 } }] });
    const res = await h.engine.preview({ pipeline: draft([src('s', 'orders')], []) });
    expect(res.nodes.s.columns).toEqual([
      { name: 'a', type: 'string' },
      { name: 'b', type: 'number' },
      { name: 'c', type: 'boolean' },
      { name: 'd', type: 'datetime' },
      { name: 'e', type: 'json' },
    ]);
  });
});

// ───────────── destination, lineage, run ─────────────

function joinPipeline() {
  return draft(
    [
      src('o', 'orders'),
      src('p', 'products', 'c2'),
      node('j', 'join', { type: 'left', leftKey: 'sku', rightKey: 'sku', rightPrefix: 'p_' }),
      node('f', 'filter', { expression: 'id != 4' }),
      node('side', 'map', { mode: 'extend', fields: [{ name: 'unused', expression: '1' }] }),
      node('d', 'destination', {
        modelId: 'm1',
        writeMode: 'upsert',
        mappings: [
          { field: 'id', expression: "'ORD-' + id" },
          { field: 'label', expression: 'p_name' },
          { field: 'total', expression: 'qty * p_price' },
        ],
      }),
    ],
    [edge('o', 'j', 'left'), edge('p', 'j', 'right'), edge('j', 'f'), edge('f', 'd'), edge('o', 'side')],
  );
}

describe('run', () => {
  it('writes mapped records with row-level lineage through a join', async () => {
    const h = harness({ orders: [...ORDERS, { id: 9, sku: 'Q', qty: 1 }], products: PRODUCTS });
    h.savePipeline(joinPipeline());
    const run = await h.engine.run('p1', 'manual');

    expect(run.status).toBe('success');
    expect(run.error).toBeUndefined();
    expect(run.rowsWritten).toBe(4);
    expect(run.nodeStats.j).toMatchObject({ rowsIn: 9, rowsOut: 5, errors: 0 });
    expect(run.nodeStats.d).toMatchObject({ rowsIn: 4, rowsOut: 4 });

    const table = h.records.get('m1')!;
    expect(table.get('ORD-1')!.data).toEqual({ id: 'ORD-1', label: 'Anchor', total: 20 });
    expect(Object.keys(table.get('ORD-1')!.data)).toEqual(['id', 'label', 'total']);

    const joined = table.get('ORD-1')!.lineage;
    expect(joined).toMatchObject({ pipelineId: 'p1', pipelineName: 'Test pipeline', runId: run.id });
    expect(joined.sources).toEqual([
      { nodeId: 'o', nodeLabel: 'Source o', connectionId: 'c1', connectionName: 'c1 conn', kind: 'simulator' },
      { nodeId: 'p', nodeLabel: 'Source p', connectionId: 'c2', connectionName: 'c2 conn', kind: 'kafka' },
    ]);
    expect(joined.steps.map((s) => s.nodeId)).toEqual(['o', 'p', 'j', 'f', 'd']);
    expect(joined.steps.at(-1)).toEqual({ nodeId: 'd', label: 'destination d', kind: 'destination' });

    // Order 9 had no matching product: only the orders source contributed.
    const unmatched = table.get('ORD-9')!.lineage;
    expect(unmatched.sources.map((s) => s.nodeId)).toEqual(['o']);
    expect(unmatched.steps.map((s) => s.nodeId)).toEqual(['o', 'j', 'f', 'd']);
    expect(table.get('ORD-9')!.data).toEqual({ id: 'ORD-9', label: null, total: null });

    expect(h.runs).toHaveLength(1);
    expect(h.runs[0].status).toBe('success');
    const runEvents = h.events.filter((e) => e.type === 'run');
    expect(runEvents.map((e) => e.type === 'run' && e.run.status)).toEqual(['running', 'success']);
    const recordEvents = h.events.filter((e) => e.type === 'records');
    expect(recordEvents).toEqual([{ type: 'records', modelId: 'm1', keys: ['ORD-1', 'ORD-2', 'ORD-3', 'ORD-9'] }]);
    expect(h.events.at(-1)!.type).toBe('records');
  });

  it('lineage is not visible on rows and aggregates union their group', async () => {
    const h = harness();
    const d = draft(
      [
        src('o', 'orders'),
        src('p', 'products', 'c2'),
        node('u', 'union', {}),
        node('a', 'aggregate', { groupBy: ['sku'], aggregations: [{ name: 'n', fn: 'count' }] }),
        node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'sku' }, { field: 'total', expression: 'n' }] }),
      ],
      [edge('o', 'u'), edge('p', 'u'), edge('u', 'a'), edge('a', 'd')],
    );
    h.savePipeline(d);
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('success');
    const table = h.records.get('m1')!;
    expect(table.get('A')!.lineage.sources.map((s) => s.nodeId)).toEqual(['o', 'p']);
    expect(table.get('C')!.lineage.sources.map((s) => s.nodeId)).toEqual(['o']);
    expect(table.get('Z')!.lineage.sources.map((s) => s.nodeId)).toEqual(['p']);
    expect(table.get('Z')!.lineage.steps.map((s) => s.nodeId)).toEqual(['p', 'u', 'a', 'd']);
    // The null-sku group cannot be upserted and is counted, not written.
    expect(run.nodeStats.d.errors).toBe(1);
    expect(run.nodeStats.d.error).toMatch(/Primary key "id" is null/);
    const preview = await h.engine.preview({ pipeline: d });
    expect(Object.keys(preview.nodes.u.rows[0])).toEqual(['id', 'sku', 'qty', 'country', 'at']);
    expect(JSON.stringify(preview.nodes.a.rows)).not.toMatch(/lineage|source/i);
  });

  it('passes unmasked config, options, limit and cursor to the connector and persists cursors on success', async () => {
    const h = harness();
    h.savePipeline(
      draft(
        [src('o', 'orders', 'c1', 3), node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'id' }] })],
        [edge('o', 'd')],
      ),
    );
    const first = await h.engine.run('p1', 'manual');
    expect(h.reads[0]).toEqual({ config: { secret: 'real-secret' }, options: { table: 'orders' }, limit: 3, cursor: undefined, preview: false });
    expect(first.rowsWritten).toBe(3);
    expect(h.cursors.get('p1/o')).toBe(3);

    const second = await h.engine.run('p1', 'schedule');
    expect(h.reads[1].cursor).toBe(3);
    expect(second.trigger).toBe('schedule');
    expect(second.rowsWritten).toBe(1);
    expect(h.cursors.get('p1/o')).toBe(4);
    expect([...h.records.get('m1')!.keys()]).toEqual(['1', '2', '3', '4']);
  });

  it('defaults the source limit to 5000', async () => {
    const h = harness();
    h.savePipeline(draft([src('o', 'orders')], []));
    await h.engine.run('p1', 'manual');
    expect(h.reads[0].limit).toBe(5000);
  });

  it('a failing source fails the run, skips downstream, writes nothing and keeps cursors', async () => {
    const h = harness();
    h.cursors.set('p1/o', 1);
    h.savePipeline(
      draft(
        [
          src('o', 'orders'),
          src('bad', 'boom'),
          node('u', 'union', {}),
          node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'id' }] }),
          node('ok', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'id' }] }),
        ],
        [edge('o', 'u'), edge('bad', 'u'), edge('u', 'd'), edge('o', 'ok')],
      ),
    );
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('failed');
    expect(run.error).toBe('Node "Source bad" failed: connection refused');
    expect(run.nodeStats.bad.error).toBe('connection refused');
    expect(run.nodeStats.u.error).toBe('Upstream node "Source bad" failed');
    expect(run.nodeStats.d.error).toBe('Upstream node "Source bad" failed');
    expect(run.nodeStats.ok.rowsOut).toBe(3);
    expect(run.rowsWritten).toBe(0);
    expect(h.writes).toHaveLength(0);
    expect(h.cursors.get('p1/o')).toBe(1);
    expect(h.runs[0].status).toBe('failed');
    expect(h.events.some((e) => e.type === 'records')).toBe(false);
  });

  it('a compile error fails the node; row-level errors do not', async () => {
    const h = harness();
    h.savePipeline(draft([src('o', 'orders'), node('f', 'filter', { expression: 'qty >' })], [edge('o', 'f')]));
    const bad = await h.engine.run('p1', 'manual');
    expect(bad.status).toBe('failed');
    expect(bad.error).toMatch(/^Node "filter f" failed: Filter expression: /);

    h.savePipeline(
      draft(
        [
          src('o', 'orders'),
          node('f', 'filter', { expression: 'dateAdd(now(), 1, sku) || true' }),
          node('m', 'map', { mode: 'extend', fields: [{ name: 'parsed', expression: 'dateAdd(now(), 1, sku)' }, { name: 'fine', expression: 'id + 1' }] }),
          node('d', 'destination', {
            modelId: 'm1',
            writeMode: 'upsert',
            mappings: [{ field: 'id', expression: 'id' }, { field: 'label', expression: 'dateAdd(now(), 1, sku)' }, { field: 'total', expression: 'sku' }],
          }),
        ],
        [edge('o', 'f'), edge('o', 'm'), edge('m', 'd')],
      ),
      'p2',
    );
    const run = await h.engine.run('p2', 'manual');
    expect(run.status).toBe('success');
    expect(run.nodeStats.f).toMatchObject({ rowsIn: 4, rowsOut: 0, errors: 4 });
    expect(run.nodeStats.f.error).toMatch(/^Filter expression: /);
    expect(run.nodeStats.m).toMatchObject({ rowsOut: 4, errors: 4 });
    expect(run.nodeStats.m.error).toMatch(/^Field "parsed": /);
    // 4 failed label expressions + 4 values that cannot become numbers
    expect(run.nodeStats.d.errors).toBe(8);
    // Fields whose mapping failed are left out of the write, so the store keeps whatever they held before.
    expect(h.records.get('m1')!.get('1')!.data).toEqual({ id: '1' });
    expect(run.rowsWritten).toBe(4);
  });

  it('refuses a concurrent run of the same pipeline', async () => {
    const h = harness();
    h.savePipeline(draft([src('o', 'orders')], []));
    const [a, b] = await Promise.all([h.engine.run('p1', 'manual'), h.engine.run('p1', 'manual')]);
    expect(a.status).toBe('success');
    expect(b).toMatchObject({ status: 'failed', error: 'already running' });
    expect(h.reads).toHaveLength(1);
    expect(h.runs).toHaveLength(1);
    expect((await h.engine.run('p1', 'manual')).status).toBe('success');
  });

  it('fails a cyclic pipeline with a clear error', async () => {
    const h = harness();
    h.savePipeline(draft([src('o', 'orders'), node('a', 'union', {}), node('b', 'union', {})], [edge('o', 'a'), edge('a', 'b'), edge('b', 'a')]));
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/cycle/);
  });

  it('append mode writes rows without a primary key', async () => {
    const h = harness();
    h.savePipeline(
      draft([src('o', 'orders'), node('d', 'destination', { modelId: 'm1', writeMode: 'append', mappings: [{ field: 'label', expression: 'sku' }] })], [edge('o', 'd')]),
    );
    const run = await h.engine.run('p1', 'manual');
    expect(run.rowsWritten).toBe(4);
    expect(h.writes[0].mode).toBe('append');
  });
});

// ───────────── preview ─────────────

describe('preview', () => {
  it('never writes, never moves cursors, and reads from the start with a reduced limit', async () => {
    const h = harness({ orders: Array.from({ length: 700 }, (_, i) => ({ id: i })), products: PRODUCTS });
    h.cursors.set('p1/o', 2);
    const d = {
      ...draft(
        [src('o', 'orders'), node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'id' }] })],
        [edge('o', 'd')],
      ),
      id: 'p1',
    };
    const res = await h.engine.preview({ pipeline: d, limit: 10 });
    expect(h.reads[0]).toMatchObject({ preview: true, limit: 500, cursor: undefined });
    expect(res.nodes.o.rowCount).toBe(500);
    expect(res.nodes.o.rows).toHaveLength(10);
    expect(res.nodes.d.rowCount).toBe(500);
    expect(res.nodes.d.columns).toEqual([
      { name: 'id', type: 'string' },
      { name: 'label', type: 'string' },
      { name: 'total', type: 'number' },
    ]);
    expect(res.nodes.d.rows[0]).toEqual({ id: '0', label: null, total: null });
    expect(h.writes).toHaveLength(0);
    expect(h.runs).toHaveLength(0);
    expect(h.events).toHaveLength(0);
    expect(h.cursors.get('p1/o')).toBe(2);
    expect((await h.engine.preview({ pipeline: d })).nodes.o.rows).toHaveLength(50);
  });

  it('executes only the upstream closure of the requested node', async () => {
    const h = harness();
    const res = await h.engine.preview({ pipeline: joinPipeline(), nodeId: 'side' });
    expect(Object.keys(res.nodes).sort()).toEqual(['o', 'side']);
    expect(h.reads).toHaveLength(1);
  });

  it('reports node failures and marks downstream nodes', async () => {
    const h = harness();
    const d = draft(
      [src('bad', 'boom'), node('f', 'filter', { expression: 'true' }), node('s2', 'sort', { by: [] }), src('o', 'orders')],
      [edge('bad', 'f'), edge('f', 's2')],
    );
    const res = await h.engine.preview({ pipeline: d });
    expect(res.nodes.bad.error).toBe('connection refused');
    expect(res.nodes.f.error).toBe('Upstream node "Source bad" failed');
    expect(res.nodes.s2.error).toBe('Upstream node "Source bad" failed');
    expect(res.nodes.o.error).toBeUndefined();
    expect(res.nodes.o.rowCount).toBe(4);
  });

  it('surfaces row-level and model validation warnings', async () => {
    const h = harness();
    const d = draft(
      [
        src('o', 'orders'),
        node('m', 'map', { mode: 'extend', fields: [{ name: 'parsed', expression: 'dateAdd(now(), 1, sku)' }] }),
        node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'country' }, { field: 'total', expression: 'sku' }] }),
      ],
      [edge('o', 'm'), edge('m', 'd')],
    );
    const res = await h.engine.preview({ pipeline: d });
    expect(res.nodes.m.warnings).toHaveLength(4);
    expect(res.nodes.m.warnings![0]).toMatch(/^Row 1: Field "parsed": /);
    expect(res.nodes.m.rows[0].parsed).toBeNull();
    const warnings = res.nodes.d.warnings!;
    expect(warnings).toHaveLength(5);
    expect(warnings[0]).toBe('Row 1: Field "total": cannot convert "A" to number');
    expect((await h.engine.preview({ pipeline: { ...d, nodes: d.nodes.map((n) => (n.id === 'd' ? node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'country' }] }) : n)) } })).nodes.d.warnings).toEqual([
      'Row 4: Primary key "id" is null — row skipped',
    ]);
  });
});

// ───────────── validate ─────────────

describe('validate', () => {
  const messages = (h: ReturnType<typeof harness>, d: PipelineDraft) => h.engine.validate(d).map((i) => `${i.severity}|${i.nodeId ?? '-'}|${i.message}`);

  it('accepts a well-formed pipeline', () => {
    const h = harness();
    expect(h.engine.validate(joinPipeline()).filter((i) => i.nodeId !== 'side')).toEqual([]);
  });

  it('reports structural problems', () => {
    const h = harness();
    const d = draft(
      [
        src('s1', 'orders'),
        node('s2', 'source', { connectionId: '', options: {} }),
        node('s3', 'source', { connectionId: 'nope', options: {} }),
        node('s4', 'source', { connectionId: 'c1', options: {} }),
        node('j', 'join', { type: 'inner', leftKey: 'a', rightKey: 'a' }),
        node('lonely', 'filter', { expression: 'true' }),
        node('x', 'union', {}),
        node('y', 'union', {}),
        node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'id', expression: 'id' }] }),
        node('after', 'union', {}),
      ],
      [edge('s2', 's1'), edge('s1', 'j', 'left'), edge('s3', 'j', 'left'), edge('x', 'y'), edge('y', 'x'), edge('j', 'd'), edge('d', 'after'), edge('s4', 'x')],
    );
    const m = messages(h, d);
    expect(m).toContain('error|s1|Source nodes cannot have inputs');
    expect(m).toContain('error|s2|Choose a connection for this source');
    expect(m).toContain('error|s3|Connection "nope" does not exist');
    expect(m).toContain('error|s4|Table is required');
    expect(m).toContain('error|j|Join needs exactly one left and one right input (has 2 left, 0 right)');
    expect(m).toContain('error|lonely|Node has no input — connect an upstream node');
    expect(m).toContain('error|d|Destination nodes cannot have outputs');
    expect(m.filter((x) => /part of a cycle/.test(x)).map((x) => x.split('|')[1]).sort()).toEqual(['x', 'y']);
  });

  it('warns when there is no destination', () => {
    const h = harness();
    expect(messages(h, draft([src('s', 'orders'), node('f', 'filter', { expression: 'true' })], [edge('s', 'f')]))).toEqual([
      'warning|-|The pipeline has no destination, so running it will not write any records',
    ]);
  });

  it('reports expression and mapping problems', () => {
    const h = harness();
    const d = draft(
      [
        src('s', 'orders'),
        node('f', 'filter', { expression: 'qty >' }),
        node('m', 'map', { mode: 'extend', fields: [{ name: 'a', expression: '1' }, { name: 'a', expression: '(2' }] }),
        node('agg', 'aggregate', { groupBy: [], aggregations: [{ name: 't', fn: 'sum' }] }),
        node('d1', 'destination', { modelId: '', writeMode: 'upsert', mappings: [] }),
        node('d2', 'destination', { modelId: 'gone', writeMode: 'upsert', mappings: [] }),
        node('d3', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings: [{ field: 'nope', expression: '1' }, { field: 'label', expression: 'x +' }] }),
      ],
      [edge('s', 'f'), edge('f', 'm'), edge('m', 'agg'), edge('s', 'd1'), edge('s', 'd2'), edge('s', 'd3')],
    );
    const m = messages(h, d);
    expect(m.find((x) => x.startsWith('error|f|Filter expression: '))).toMatch(/at position \d+/);
    expect(m.some((x) => x.startsWith('error|m|Field "a": '))).toBe(true);
    expect(m).toContain('warning|m|Field "a" is defined more than once; the last definition wins');
    expect(m).toContain('error|agg|Aggregation "t": sum needs an expression');
    expect(m).toContain('error|d1|Choose a destination model');
    expect(m).toContain('error|d2|Destination model "gone" does not exist');
    expect(m).toContain('error|d3|Mapping targets "nope", which is not a field of model "Shipments"');
    expect(m.some((x) => x.startsWith('error|d3|Field "label": '))).toBe(true);
    expect(m).toContain('error|d3|Primary-key field "id" has no mapping');
    expect(m.some((x) => x.includes('"total"'))).toBe(false);
  });
});

// ───────────── schedules ─────────────

describe('schedules', () => {
  afterEach(() => vi.useRealTimers());

  it('runs enabled interval pipelines, clamps the interval, and follows pipeline changes', async () => {
    vi.useFakeTimers();
    const h = harness();
    const base = draft([src('o', 'orders')], []);
    h.savePipeline({ ...base, schedule: { mode: 'interval', intervalSec: 1 } }, 'fast');
    h.savePipeline({ ...base, schedule: { mode: 'interval', intervalSec: 5 }, enabled: false }, 'disabled');
    h.savePipeline(base, 'manual');
    h.engine.syncSchedules();

    await vi.advanceTimersByTimeAsync(1900);
    expect(h.runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.runs.map((r) => [r.pipelineId, r.trigger])).toEqual([['fast', 'schedule']]);

    h.savePipeline({ ...base, schedule: { mode: 'interval', intervalSec: 10 } }, 'fast');
    h.engine.syncSchedules();
    await vi.advanceTimersByTimeAsync(9000);
    expect(h.runs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.runs).toHaveLength(2);

    h.engine.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.runs).toHaveLength(2);
  });
});

// ───────────── regressions ─────────────

describe('regressions', () => {
  afterEach(() => vi.useRealTimers());

  const dest = (mappings: { field: string; expression: string }[]) => node('d', 'destination', { modelId: 'm1', writeMode: 'upsert', mappings });

  it('a destination only writes the fields it maps, and leaves out fields whose mapping failed', async () => {
    const h = harness({ orders: [{ id: 1, sku: 'A', qty: 'many' }] });
    h.savePipeline(draft([src('o', 'orders'), dest([{ field: 'id', expression: 'id' }, { field: 'total', expression: 'qty' }])], [edge('o', 'd')]));
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('success');
    // `label` is not mapped and `total` could not be converted: neither may be sent as null.
    expect(h.writes[0].records.map((r) => r.data)).toEqual([{ id: '1' }]);
    // The preview still shows the full model-shaped row.
    const preview = await h.engine.preview({ pipeline: h.pipelines.get('p1')! });
    expect(preview.nodes.d.rows).toEqual([{ id: '1', label: null, total: null }]);
  });

  it('a mapping that evaluates to null is written as an explicit null', async () => {
    const h = harness({ orders: [{ id: 1, sku: null }] });
    h.savePipeline(draft([src('o', 'orders'), dest([{ field: 'id', expression: 'id' }, { field: 'label', expression: 'sku' }])], [edge('o', 'd')]));
    await h.engine.run('p1', 'manual');
    expect(h.writes[0].records[0].data).toEqual({ id: '1', label: null });
  });

  it('fails the run and keeps the cursor when every row was dropped by row errors', async () => {
    const h = harness();
    h.savePipeline(draft([src('o', 'orders', 'c2'), dest([{ field: 'id', expression: 'idd' }])], [edge('o', 'd')]));
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/^No rows could be written: 4 row errors \(first in "destination d": Primary key "id" is null — row skipped\)/);
    expect(run.rowsWritten).toBe(0);
    expect(h.writes).toHaveLength(0);
    expect(h.cursors.has('p1/o')).toBe(false);
    expect(h.runs[0].status).toBe('failed');
  });

  it('discards a run whose pipeline was edited meanwhile and does not bring cleared cursors back', async () => {
    const tables: Record<string, Row[]> = { products: PRODUCTS };
    let during: () => void = () => {};
    Object.defineProperty(tables, 'orders', { enumerable: true, get: () => (during(), ORDERS) });
    const h = harness(tables);
    const d = draft([src('o', 'orders'), dest([{ field: 'id', expression: 'id' }])], [edge('o', 'd')]);
    h.savePipeline(d);
    h.cursors.set('p1/o', 1);
    // What PUT /pipelines/:id does on a logic change, while the connector is being awaited.
    during = () => {
      h.savePipeline({ ...d, nodes: [src('o', 'orders', 'c1', 2), d.nodes[1]] });
      h.cursors.delete('p1/o');
    };
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/edited while it was running/);
    expect(h.writes).toHaveLength(0);
    expect(h.cursors.has('p1/o')).toBe(false);

    // A cursor reset alone (records cleared) is detected as well.
    h.cursors.set('p1/o', 1);
    during = () => void h.cursors.delete('p1/o');
    const reset = await h.engine.run('p1', 'manual');
    expect(reset.error).toMatch(/source positions .* were reset/);
    expect(h.cursors.has('p1/o')).toBe(false);

    // Renaming or re-scheduling is not a logic change.
    during = () => void h.savePipeline({ ...h.pipelines.get('p1')!, name: 'Renamed', schedule: { mode: 'interval', intervalSec: 60 } });
    const fine = await h.engine.run('p1', 'manual');
    expect(fine.status).toBe('success');
    expect(h.cursors.get('p1/o')).toBe(2);
  });

  it('leaves nothing behind when the pipeline is deleted mid-run', async () => {
    const tables: Record<string, Row[]> = { products: PRODUCTS };
    let during: () => void = () => {};
    Object.defineProperty(tables, 'orders', { enumerable: true, get: () => (during(), ORDERS) });
    const h = harness(tables);
    h.savePipeline(draft([src('o', 'orders'), dest([{ field: 'id', expression: 'id' }])], [edge('o', 'd')]));
    during = () => void h.pipelines.delete('p1');
    const run = await h.engine.run('p1', 'manual');
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/deleted while it was running/);
    expect(h.writes).toHaveLength(0);
    expect(h.runs).toHaveLength(0);
    expect(h.cursors.size).toBe(0);
  });

  it('sort and min/max order numeric strings and timestamps like the expression operators', async () => {
    const amounts = [{ a: '9.50' }, { a: '100.00' }, { a: '25.00' }];
    const h = harness({ orders: amounts });
    const sorted = await rowsOf(h, node('x', 'sort', { by: [{ expression: 'a', dir: 'asc' }] }));
    expect(sorted.rows.map((r) => r.a)).toEqual(['9.50', '25.00', '100.00']);
    const agg = await rowsOf(
      h,
      node('a', 'aggregate', { groupBy: [], aggregations: [{ name: 'lo', fn: 'min', expression: 'a' }, { name: 'hi', fn: 'max', expression: 'a' }] }),
    );
    expect(agg.rows).toEqual([{ lo: '9.50', hi: '100.00' }]);

    const times = harness({ orders: [{ t: '2026-01-02T00:00:00Z' }, { t: '2026-01-01T23:00:00-05:00' }, { t: '2026-01-01 12:00:00' }] });
    const byTime = await rowsOf(times, node('x', 'sort', { by: [{ expression: 't', dir: 'asc' }] }));
    expect(byTime.rows.map((r) => r.t)).toEqual(['2026-01-01 12:00:00', '2026-01-02T00:00:00Z', '2026-01-01T23:00:00-05:00']);

    // Mixed columns still sort deterministically: numbers, then dates, then text.
    const mixed = harness({ orders: [{ v: '9a' }, { v: '10' }, { v: 9 }, { v: '2026-01-01' }, { v: null }] });
    const out = await rowsOf(mixed, node('x', 'sort', { by: [{ expression: 'v', dir: 'asc' }] }));
    expect(out.rows.map((r) => r.v)).toEqual([9, '10', '2026-01-01', '9a', null]);
  });

  it("dedupe keep='last' never prefers a row without an order value", async () => {
    const h = harness({
      orders: [
        { id: 1, ts: null, v: 'undated' },
        { id: 1, ts: '2026-01-05', v: 'newest' },
        { id: 1, ts: '2026-01-01', v: 'oldest' },
        { id: 2, ts: null, v: 'only' },
      ],
    });
    const last = await rowsOf(h, node('x', 'dedupe', { keys: ['id'], orderBy: 'ts', keep: 'last' }));
    expect(last.rows.map((r) => r.v)).toEqual(['newest', 'only']);
    const first = await rowsOf(h, node('x', 'dedupe', { keys: ['id'], orderBy: 'ts', keep: 'first' }));
    expect(first.rows.map((r) => r.v)).toEqual(['oldest', 'only']);
  });

  it('datetime coercion agrees with toDate() and does not depend on the host time zone', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      expect(coerce('2024-01-15 10:00:00', 'datetime')).toEqual({ ok: true, value: '2024-01-15T10:00:00.000Z' });
      expect(coerce('2024-01-15T10:00:00', 'datetime')).toEqual({ ok: true, value: '2024-01-15T10:00:00.000Z' });
      expect(coerce('01/15/2024', 'datetime')).toEqual({ ok: true, value: '2024-01-15T00:00:00.000Z' });
      expect(coerce(1767225600, 'datetime')).toEqual({ ok: true, value: '2026-01-01T00:00:00.000Z' });
      expect(coerce(1767225600000, 'datetime')).toEqual({ ok: true, value: '2026-01-01T00:00:00.000Z' });
      expect(coerce('1767225600', 'datetime')).toEqual({ ok: true, value: '2026-01-01T00:00:00.000Z' });
      expect(coerce('not a date', 'datetime')).toEqual({ ok: false });
      expect(coerce(true, 'datetime')).toEqual({ ok: false });
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('aggregate names a group-by column after the field, without the back-quotes', async () => {
    const h = harness({ orders: [{ 'order id': 'A', qty: 1 }, { 'order id': 'A', qty: 2 }, { 'order id': 'B', qty: 5 }] });
    const pipeline = draft(
      [
        src('s', 'orders'),
        node('a', 'aggregate', { groupBy: ['`order id`', 'upper(`order id`)'], aggregations: [{ name: 'n', fn: 'sum', expression: 'qty' }] }),
        node('m', 'map', { mode: 'replace', fields: [{ name: 'key', expression: '`order id`' }, { name: 'n', expression: 'n' }] }),
      ],
      [edge('s', 'a'), edge('a', 'm')],
    );
    const res = await h.engine.preview({ pipeline });
    expect(Object.keys(res.nodes.a.rows[0])).toEqual(['order id', 'upper(`order id`)', 'n']);
    expect(res.nodes.m.rows).toEqual([{ key: 'A', n: 3 }, { key: 'B', n: 5 }]);
  });

  it('schedules intervals longer than a timer can hold without firing early', async () => {
    vi.useFakeTimers();
    const h = harness();
    const days = 30;
    h.savePipeline({ ...draft([src('o', 'orders')], []), schedule: { mode: 'interval', intervalSec: days * 86_400 } }, 'monthly');
    h.engine.syncSchedules();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync((days - 1) * 86_400_000);
    expect(h.runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(h.runs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(days * 86_400_000);
    expect(h.runs).toHaveLength(2);
    h.engine.stop();
  });

  it('validate reports wrongly-shaped config lists instead of throwing', () => {
    const h = harness();
    const bad = (kind: PipelineNode['kind'], config: unknown) =>
      h.engine
        .validate(draft([src('s', 'orders'), { id: 'n', kind, label: 'n', position: at, config } as unknown as PipelineNode], [edge('s', 'n')]))
        .filter((i) => i.nodeId === 'n' && i.severity === 'error')
        .map((i) => i.message);
    expect(bad('map', { mode: 'extend', fields: {} })).toContain('Map fields must be a list');
    expect(bad('map', { mode: 'extend', fields: [null] })).toContain('Map fields contains a malformed entry');
    expect(bad('map', { mode: 'extend', fields: [], drop: 'x' })).toContain('Dropped columns must be a list');
    expect(bad('aggregate', { groupBy: [7], aggregations: [null] })).toEqual(
      expect.arrayContaining(['Group-by expressions contains an entry that is not text', 'Aggregations contains a malformed entry']),
    );
    expect(bad('dedupe', { keys: 'id', keep: 'first' })).toContain('Dedupe keys must be a list');
    expect(bad('sort', { by: [null] })).toContain('Sort keys contains a malformed entry');
    expect(bad('destination', { modelId: 'm1', writeMode: 'upsert', mappings: {} })).toContain('Mappings must be a list');
  });

  it('a source limit must be a whole number, and a fractional one never reads zero rows', async () => {
    const h = harness();
    const messages = h.engine.validate(draft([src('o', 'orders', 'c1', 0.5), node('u', 'union', {})], [edge('o', 'u')])).map((i) => i.message);
    expect(messages).toContain('Row limit must be a whole number of at least 1');
    h.savePipeline(draft([src('o', 'orders', 'c1', 0.5)], []));
    const run = await h.engine.run('p1', 'manual');
    expect(h.reads[0].limit).toBe(1);
    expect(run.nodeStats.o.rowsOut).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import type { Alert, CheckDraft, CheckSpec, DataModel, Lineage, Pipeline, PipelineDraft, PipelineRun, ServerEvent } from '@conflux/shared';
import { createBus } from '../bus.ts';
import { connectors } from '../connectors/index.ts';
import { HttpError } from '../contracts.ts';
import type { ConnectorRegistry, StoredRecord } from '../contracts.ts';
import { createStore } from '../store.ts';
import { evalBounds, evalErrorRate, evalFreshness, evalRequired, evalRowRule, evalRunFailure, evalVolume, evaluateCheck, rowTest } from './evaluate.ts';
import { createQuality } from './service.ts';
import { parseChannelDraft, parseCheckDraft } from './validate.ts';

const lineage = null as unknown as Lineage;

const model: DataModel = {
  id: 'm',
  name: 'Parcel',
  primaryKey: ['id'],
  fields: [
    { name: 'id', type: 'string' },
    { name: 'weight', type: 'number' },
    { name: 'status', type: 'string' },
    { name: 'eta', type: 'datetime' },
  ],
  createdAt: '',
  updatedAt: '',
};

const records = (rows: Record<string, unknown>[]): StoredRecord[] => rows.map((data, i) => ({ key: String(data.id ?? i), data, updatedAt: '2026-01-01T00:00:00.000Z' }));

const pipeline = {
  id: 'p',
  name: 'Feed',
  nodes: [
    { id: 's', kind: 'source', label: 'Source', position: { x: 0, y: 0 }, config: { connectionId: 'c', options: {} } },
    { id: 'f', kind: 'filter', label: 'Filter', position: { x: 0, y: 0 }, config: { expression: 'true' } },
    { id: 'd', kind: 'destination', label: 'Dest', position: { x: 0, y: 0 }, config: { modelId: 'm', writeMode: 'upsert', mappings: [] } },
  ],
  edges: [],
  schedule: { mode: 'manual' },
  enabled: true,
  createdAt: '',
  updatedAt: '',
} as Pipeline;

let runSeq = 0;
function run(status: PipelineRun['status'], over: Partial<PipelineRun> = {}): PipelineRun {
  const n = ++runSeq;
  return {
    id: `run-${n}`,
    pipelineId: 'p',
    status,
    trigger: 'schedule',
    startedAt: new Date(1_800_000_000_000 + n * 1000).toISOString(),
    finishedAt: new Date(1_800_000_000_500 + n * 1000).toISOString(),
    nodeStats: { s: { rowsIn: 0, rowsOut: 100, errors: 0, ms: 1 }, f: { rowsIn: 100, rowsOut: 100, errors: 0, ms: 1 }, d: { rowsIn: 100, rowsOut: 100, errors: 0, ms: 1 } },
    rowsWritten: 3,
    ...(status === 'failed' ? { error: 'boom' } : {}),
    ...over,
  };
}

describe('row-level evaluators', () => {
  it('row_rule counts falsy and throwing records, samples keys and honours the tolerance', () => {
    const data = records([
      { id: 'a', status: 'OK', weight: 1 },
      { id: 'b', status: 'HELD', weight: 2 },
      { id: 'c', status: 'OK', weight: 3 },
      { id: 'd', status: null, weight: 4 },
    ]);
    const strict = evalRowRule({ kind: 'row_rule', modelId: 'm', expression: "status == 'OK'" }, model, data);
    expect(strict).toMatchObject({ status: 'fail', examined: 4, violations: 2, sampleKeys: ['b', 'd'] });
    expect(strict.message).toMatch(/^2 of 4 records violate status == 'OK'; e\.g\. b, d$/);

    const tolerant = evalRowRule({ kind: 'row_rule', modelId: 'm', expression: "status == 'OK'", tolerancePct: 50 }, model, data);
    expect(tolerant).toMatchObject({ status: 'pass', violations: 2 });
    expect(tolerant.message).toMatch(/within the 50% tolerance/);
    expect(evalRowRule({ kind: 'row_rule', modelId: 'm', expression: "status == 'OK'", tolerancePct: 49 }, model, data).status).toBe('fail');

    expect(evalRowRule({ kind: 'row_rule', modelId: 'm', expression: 'weight > 0' }, model, []).status).toBe('pass');
  });

  it('a rule that throws on a record is a violation of that record, not an evaluator failure', () => {
    const exploding = { get weight(): number { throw new Error('nope'); } };
    const out = evalRowRule({ kind: 'row_rule', modelId: 'm', expression: 'weight > 0' }, model, [
      { key: 'ok', data: { weight: 1 }, updatedAt: '' },
      { key: 'bad', data: exploding, updatedAt: '' },
    ]);
    expect(out).toMatchObject({ status: 'fail', examined: 2, violations: 1, sampleKeys: ['bad'] });

    const test = rowTest({ kind: 'row_rule', modelId: 'm', expression: 'weight > 0' }, model)!;
    expect(test({ weight: 2 })).toBeNull();
    expect(test({ weight: 0 })).toMatch(/is not true/);
    expect(test(exploding)).toMatch(/could not be evaluated: nope/);
  });

  it('bounds compares numbers numerically, ignores nulls and names the worst record', () => {
    const data = records([
      { id: 'a', weight: 10 },
      { id: 'b', weight: 9 },
      { id: 'c', weight: 100 },
      { id: 'd', weight: 40000 },
      { id: 'e', weight: null },
      { id: 'f', weight: -5 },
    ]);
    const out = evalBounds({ kind: 'bounds', modelId: 'm', field: 'weight', min: 0, max: 30000 }, model, data);
    expect(out).toMatchObject({ status: 'fail', examined: 6, violations: 2, sampleKeys: ['d', 'f'] });
    expect(out.message).toBe('2 of 6 records violate weight between 0 and 30000; worst: d = 40000');
    // 9 < 10 < 100 numerically; a text comparison would put "100" before "9".
    expect(evalBounds({ kind: 'bounds', modelId: 'm', field: 'weight', min: 9, max: 100 }, model, records([{ id: 'a', weight: 10 }, { id: 'c', weight: 100 }])).status).toBe('pass');
    expect(evalBounds({ kind: 'bounds', modelId: 'm', field: 'weight', min: 0 }, model, records([{ id: 'e', weight: null }]))).toMatchObject({ status: 'pass', violations: 0 });
    expect(evalBounds({ kind: 'bounds', modelId: 'm', field: 'weight', max: 30000, tolerancePct: 40 }, model, data).status).toBe('pass');
  });

  it('bounds compares datetimes by instant, whatever their notation', () => {
    const data = records([
      { id: 'a', eta: '2026-03-01T00:00:00.000Z' },
      { id: 'b', eta: '2026-03-01T01:30:00+02:00' },
      { id: 'c', eta: '2027-01-01T00:00:00.000Z' },
      { id: 'd', eta: null },
    ]);
    const out = evalBounds({ kind: 'bounds', modelId: 'm', field: 'eta', min: '2026-03-01', max: '2026-12-31T23:59:59Z' }, model, data);
    // b is 2026-02-28T23:30Z: before the minimum although its text sorts after it.
    expect(out).toMatchObject({ status: 'fail', violations: 2, sampleKeys: ['b', 'c'] });
  });

  it('required treats null, missing and blank text as absent', () => {
    const data = records([
      { id: 'a', status: 'OK', weight: 0 },
      { id: 'b', status: '  ', weight: 1 },
      { id: 'c', status: null, weight: null },
      { id: 'd', weight: 1 },
    ]);
    const out = evalRequired({ kind: 'required', modelId: 'm', fields: ['status', 'weight'] }, model, data);
    expect(out).toMatchObject({ status: 'fail', examined: 4, violations: 3, sampleKeys: ['b', 'c', 'd'] });
    expect(out.message).toContain('status (3), weight (1)');
    expect(evalRequired({ kind: 'required', modelId: 'm', fields: ['status'], tolerancePct: 75 }, model, data).status).toBe('pass');
    expect(() => evalRequired({ kind: 'required', modelId: 'm', fields: ['gone'] }, model, data)).toThrow(/no longer part of model/);
  });

  it('freshness looks at the newest write', () => {
    const now = Date.parse('2026-01-01T00:10:00Z');
    const spec = { kind: 'freshness', modelId: 'm', maxAgeSec: 60 } as const;
    expect(evalFreshness(spec, model, '2026-01-01T00:09:30Z', now)).toMatchObject({ status: 'pass', violations: 0 });
    const stale = evalFreshness(spec, model, '2026-01-01T00:05:00Z', now);
    expect(stale).toMatchObject({ status: 'fail', violations: 1 });
    expect(stale.message).toMatch(/5 min ago .* the limit is 60s/);
    // An empty model is as old as its definition: not stale when new, stale once the limit has passed.
    expect(evalFreshness(spec, { ...model, createdAt: '2026-01-01T00:09:50Z', updatedAt: '2026-01-01T00:09:50Z' }, undefined, now).status).toBe('pass');
    const empty = evalFreshness(spec, { ...model, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }, undefined, now);
    expect(empty).toMatchObject({ status: 'fail', violations: 1 });
    expect(empty.message).toBe('Parcel holds no records and has not received a write in 10 min; the limit is 60s');
    expect(evalFreshness(spec, model, undefined, now).status).toBe('fail');
  });
});

describe('pipeline evaluators', () => {
  it('volume measures rows delivered by the last successful run', () => {
    const runs = [run('failed'), run('success', { nodeStats: { d: { rowsIn: 4, rowsOut: 4, errors: 0, ms: 1 } }, rowsWritten: 0 })];
    expect(evalVolume({ kind: 'volume', pipelineId: 'p', minRows: 1 }, pipeline, runs)).toMatchObject({ status: 'pass', examined: 1 });
    const low = evalVolume({ kind: 'volume', pipelineId: 'p', minRows: 5, maxRows: 10 }, pipeline, runs);
    expect(low).toMatchObject({ status: 'fail', violations: 1 });
    expect(low.message).toMatch(/delivered 4 rows .* expected between 5 and 10/);
    expect(evalVolume({ kind: 'volume', pipelineId: 'p', maxRows: 3 }, pipeline, runs).status).toBe('fail');
    expect(evalVolume({ kind: 'volume', pipelineId: 'p', minRows: 1 }, pipeline, [run('failed')])).toMatchObject({ status: 'pass', examined: 0 });
  });

  it('run_failure needs that many failures in a row, newest first', () => {
    const spec = { kind: 'run_failure', consecutive: 2 } as const;
    expect(evalRunFailure(spec, pipeline, [])).toMatchObject({ status: 'pass', examined: 0 });
    expect(evalRunFailure(spec, pipeline, [run('failed'), run('success'), run('failed')])).toMatchObject({ status: 'pass', violations: 1 });
    const failing = evalRunFailure(spec, pipeline, [run('running'), run('failed'), run('failed'), run('success')]);
    expect(failing).toMatchObject({ status: 'fail', violations: 2 });
    expect(failing.message).toMatch(/failed 2 times in a row \(limit 2\)\. Last error: boom/);
    expect(evalRunFailure(spec, pipeline, [run('success'), run('failed'), run('failed')]).status).toBe('pass');
  });

  it('run_failure sees a streak longer than 50 runs (regression: only 50 runs were examined)', async () => {
    const { store, feed } = world();
    const long = { id: 'c', spec: { kind: 'run_failure', pipelineId: feed.id, consecutive: 60 } as const };
    expect(parseCheckDraft(check(long.spec), store).spec).toEqual(long.spec);
    for (let i = 0; i < 59; i++) store.saveRun({ ...run('failed'), pipelineId: feed.id });
    expect(await evaluateCheck(long, { store, connectors })).toMatchObject([{ status: 'pass', violations: 59 }]);
    store.saveRun({ ...run('failed'), pipelineId: feed.id });
    store.saveRun({ ...run('running'), pipelineId: feed.id });
    expect(await evaluateCheck(long, { store, connectors })).toMatchObject([{ status: 'fail', violations: 60 }]);
    // A check stored before the limit existed reports that it cannot work instead of passing forever.
    const stored = await evaluateCheck({ id: 'c', spec: { kind: 'run_failure', pipelineId: feed.id, consecutive: 500 } }, { store, connectors });
    expect(stored).toMatchObject([{ status: 'error' }]);
    expect(stored[0].message).toMatch(/at most 90 failures in a row/);
  });

  it('error_rate divides row errors by rows read from the sources', () => {
    const withErrors = run('success', {
      nodeStats: { s: { rowsIn: 0, rowsOut: 200, errors: 0, ms: 1 }, f: { rowsIn: 200, rowsOut: 190, errors: 10, ms: 1, error: 'bad row' }, d: { rowsIn: 190, rowsOut: 190, errors: 0, ms: 1 } },
    });
    expect(evalErrorRate({ kind: 'error_rate', maxErrorPct: 5 }, pipeline, [withErrors])).toMatchObject({ status: 'pass', examined: 200, violations: 10 });
    const over = evalErrorRate({ kind: 'error_rate', maxErrorPct: 4 }, pipeline, [withErrors]);
    expect(over.status).toBe('fail');
    expect(over.message).toMatch(/10 row errors for 200 rows read \(5%\); the limit is 4%\. First error — Filter: bad row/);
    expect(evalErrorRate({ kind: 'error_rate', maxErrorPct: 0 }, pipeline, [run('success')]).status).toBe('pass');
  });
});

// ───────────── store-backed: validation, dispatch, lifecycle ─────────────

function world(registry: ConnectorRegistry = connectors) {
  const store = createStore(':memory:');
  const bus = createBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const posts: { url: string; payload: { event: string; alert: Alert; source: string; test?: boolean } }[] = [];
  const quality = createQuality({
    store,
    connectors: registry,
    bus,
    debounceMs: 5,
    bootDelayMs: 60_000,
    post: async (url, payload) => {
      posts.push({ url: url.toString(), payload: payload as (typeof posts)[number]['payload'] });
      return { ok: true, status: 200, message: 'Delivered (HTTP 200)' };
    },
  });
  const parcel = store.createModel({ name: 'Parcel', primaryKey: ['id'], fields: model.fields });
  const connection = store.createConnection({ name: 'Sim', kind: 'simulator', config: { seed: 1 } });
  const draft: PipelineDraft = {
    name: 'Feed',
    nodes: [
      { id: 's', kind: 'source', label: 'Source', position: { x: 0, y: 0 }, config: { connectionId: connection.id, options: { feed: 'bookings' } } },
      { id: 'd', kind: 'destination', label: 'Dest', position: { x: 0, y: 0 }, config: { modelId: parcel.id, writeMode: 'upsert', mappings: [] } },
    ],
    edges: [{ id: 'e', source: 's', target: 'd' }],
    schedule: { mode: 'manual' },
    enabled: true,
  };
  const feed = store.createPipeline(draft);
  const write = (rows: Record<string, unknown>[]) => store.writeRecords(parcel.id, rows.map((data) => ({ data, lineage })), 'upsert');
  const alertEvents = () => events.filter((e): e is Extract<ServerEvent, { type: 'alert' }> => e.type === 'alert').map((e) => e.alert);
  return { store, bus, quality, parcel, connection, feed, write, posts, alertEvents };
}

const check = (spec: CheckSpec, over: Partial<CheckDraft> = {}): CheckDraft => ({ name: 'Check', severity: 'warning', enabled: true, spec, ...over });

describe('check validation', () => {
  const { store, parcel, feed, connection } = world();
  const rejects = (draft: unknown, pattern: RegExp) => {
    let error: unknown;
    try {
      parseCheckDraft(draft, store);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(400);
    expect((error as HttpError).message).toMatch(pattern);
  };

  it('names what is wrong', () => {
    rejects(check({ kind: 'row_rule', modelId: 'nope', expression: 'true' }), /Unknown model "nope"/);
    rejects(check({ kind: 'volume', pipelineId: 'nope', minRows: 1 }), /Unknown pipeline "nope"/);
    rejects(check({ kind: 'connection', connectionId: 'nope', intervalSec: 60 }), /Unknown connection "nope"/);
    rejects(check({ kind: 'bounds', modelId: parcel.id, field: 'height', min: 0 }), /Field "height" is not a field of model "Parcel"/);
    rejects(check({ kind: 'required', modelId: parcel.id, fields: ['id', 'height'] }), /Field "height" is not a field/);
    rejects(check({ kind: 'row_rule', modelId: parcel.id, expression: 'weight >' }), /does not compile: .*position \d+/);
    rejects(check({ kind: 'bounds', modelId: parcel.id, field: 'weight', min: 10, max: 1 }), /min \(10\) is greater than max \(1\)/);
    rejects(check({ kind: 'bounds', modelId: parcel.id, field: 'eta', min: '2027-01-01', max: '2026-01-01' }), /greater than max/);
    rejects(check({ kind: 'bounds', modelId: parcel.id, field: 'status', min: 0 }), /"status" is a string field/);
    rejects(check({ kind: 'bounds', modelId: parcel.id, field: 'weight' }), /need a min, a max or both/);
    rejects(check({ kind: 'bounds', modelId: parcel.id, field: 'eta', min: 'soon' }), /"soon" is not a date\/time/);
    rejects(check({ kind: 'row_rule', modelId: parcel.id, expression: 'true', tolerancePct: 101 }), /tolerancePct must be between 0 and 100/);
    rejects(check({ kind: 'required', modelId: parcel.id, fields: ['id'], tolerancePct: -1 }), /tolerancePct must be between 0 and 100/);
    rejects(check({ kind: 'freshness', modelId: parcel.id, maxAgeSec: 0 }), /maxAgeSec must be greater than 0/);
    rejects(check({ kind: 'run_failure', consecutive: 0 }), /consecutive must be a whole number of at least 1/);
    // Regression: more failures in a row than the kept run history can show would never fire.
    rejects(check({ kind: 'run_failure', consecutive: 91 }), /consecutive cannot be more than 90/);
    rejects(check({ kind: 'error_rate', maxErrorPct: 120 }), /maxErrorPct must be between 0 and 100/);
    rejects(check({ kind: 'connection', intervalSec: -5 }), /intervalSec must be greater than 0/);
    rejects(check({ kind: 'volume', pipelineId: feed.id, minRows: 9, maxRows: 2 }), /minRows \(9\) is greater than maxRows \(2\)/);
    rejects({ ...check({ kind: 'run_failure', consecutive: 1 }), severity: 'fatal' }, /"severity" must be one of/);
    rejects({ ...check({ kind: 'run_failure', consecutive: 1 }), name: ' ' }, /"name" is required/);
    rejects(check({ kind: 'teapot' } as unknown as CheckSpec), /spec\.kind "teapot" is not one of/);
  });

  it('normalises what is right', () => {
    expect(parseCheckDraft(check({ kind: 'connection', connectionId: connection.id, intervalSec: 3 }), store).spec).toEqual({ kind: 'connection', connectionId: connection.id, intervalSec: 15 });
    expect(parseCheckDraft(check({ kind: 'bounds', modelId: parcel.id, field: 'weight', min: '0', max: 5 } as CheckSpec), store).spec).toEqual({
      kind: 'bounds',
      modelId: parcel.id,
      field: 'weight',
      min: 0,
      max: 5,
    });
    expect(parseCheckDraft(check({ kind: 'run_failure', pipelineId: '', consecutive: 2 }), store).spec).toEqual({ kind: 'run_failure', consecutive: 2 });
  });

  it('validates channels', () => {
    expect(parseChannelDraft({ name: 'Ops', url: 'https://hooks.example.com/x' })).toEqual({
      name: 'Ops',
      type: 'webhook',
      url: 'https://hooks.example.com/x',
      minSeverity: 'info',
      notifyResolved: false,
      enabled: true,
    });
    expect(() => parseChannelDraft({ name: 'Ops', url: 'ftp://example.com' })).toThrow(/http:\/\/ or https:\/\//);
    expect(() => parseChannelDraft({ name: 'Ops', url: 'https://user:pw@example.com' })).toThrow(/embedded credentials/);
    expect(() => parseChannelDraft({ name: 'Ops', url: 'not a url' })).toThrow(/not a valid URL/);
    expect(() => parseChannelDraft({ name: 'Ops', url: 'https://example.com', minSeverity: 'loud' })).toThrow(/minSeverity/);
  });
});

describe('evaluateCheck', () => {
  it('fans pipeline and connection checks out per target and never throws', async () => {
    const failing: ConnectorRegistry = {
      ...connectors,
      simulator: { ...connectors.simulator, test: async (config) => (config.seed === 2 ? { ok: false, message: 'refused' } : { ok: true, message: 'fine' }) },
    };
    const { store, feed, connection } = world(failing);
    const second = store.createConnection({ name: 'Down', kind: 'simulator', config: { seed: 2 } });
    const third = store.createConnection({ name: 'Throws', kind: 'kafka', config: {} });
    failing.kafka = { ...connectors.kafka, test: async () => Promise.reject(new Error('no brokers')) };

    const probes = await evaluateCheck({ id: 'c1', spec: { kind: 'connection', intervalSec: 60 } }, { store, connectors: failing });
    expect(probes.map((r) => [r.targetId, r.status])).toEqual([
      [connection.id, 'pass'],
      [second.id, 'fail'],
      [third.id, 'fail'],
    ]);
    expect(probes[1].message).toBe('"Down" failed its connectivity test: refused');
    expect(probes[2].message).toMatch(/no brokers/);
    // A dry run stores nothing.
    expect(store.getConnection(second.id)?.lastTest).toBeUndefined();

    const other = store.createPipeline({ name: 'Other', nodes: [], edges: [], schedule: { mode: 'manual' }, enabled: true });
    store.saveRun({ ...run('failed'), pipelineId: other.id });
    const fanned = await evaluateCheck({ id: 'c2', spec: { kind: 'run_failure', consecutive: 1 } }, { store, connectors });
    expect(fanned.map((r) => [r.targetId, r.status])).toEqual([
      [feed.id, 'pass'],
      [other.id, 'fail'],
    ]);
    expect(await evaluateCheck({ id: 'c2', spec: { kind: 'run_failure', consecutive: 1 } }, { store, connectors }, { targetId: other.id })).toHaveLength(1);

    const gone = await evaluateCheck({ id: 'c3', spec: { kind: 'row_rule', modelId: 'missing', expression: 'true' } }, { store, connectors });
    expect(gone).toMatchObject([{ status: 'error', examined: 0 }]);
    expect(gone[0].message).toMatch(/could not be evaluated: Model missing no longer exists/);
  });
});

describe('alert lifecycle', () => {
  it('open → bump → acknowledge → resolve → reopen, with events and webhook deliveries', async () => {
    const { store, quality, parcel, write, posts, alertEvents } = world();
    const channel = quality.createChannel({ name: 'Ops', url: 'https://hooks.example.com/alerts', minSeverity: 'warning', notifyResolved: true });
    quality.createChannel({ name: 'Pager', url: 'https://pager.example.com/', minSeverity: 'critical', notifyResolved: true });
    quality.createChannel({ name: 'Opens only', url: 'https://opens.example.com/', minSeverity: 'info', notifyResolved: false });
    quality.createChannel({ name: 'Off', url: 'https://off.example.com/', minSeverity: 'info', enabled: false });
    const created = quality.createCheck(check({ kind: 'row_rule', modelId: parcel.id, expression: "status != 'HELD'" }, { name: 'No holds' }));

    write([{ id: 'a', status: 'OK' }, { id: 'b', status: 'HELD' }]);
    let results = await quality.runCheck(created.id);
    expect(results).toMatchObject([{ status: 'fail', violations: 1, sampleKeys: ['b'] }]);
    let active = quality.listAlerts('active', undefined);
    expect(active).toHaveLength(1);
    const first = active[0];
    expect(first).toMatchObject({ status: 'open', occurrences: 1, checkName: 'No holds', kind: 'row_rule', severity: 'warning', violations: 1, sampleKeys: ['b'], target: { modelId: parcel.id, name: 'Parcel' } });
    expect(store.getCheck(created.id)?.lastResult).toMatchObject({ status: 'fail' });

    // bump: same alert, more occurrences, fresh facts
    write([{ id: 'c', status: 'HELD' }]);
    await quality.runCheck(created.id);
    active = quality.listAlerts('active', undefined);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ id: first.id, status: 'open', occurrences: 2, violations: 2 });

    // acknowledged stays acknowledged while it keeps failing
    expect(quality.acknowledgeAlert(first.id)).toMatchObject({ status: 'acknowledged' });
    await quality.runCheck(created.id);
    expect(quality.listAlerts('acknowledged', undefined)).toMatchObject([{ id: first.id, occurrences: 3 }]);
    expect(quality.alertSummary()).toEqual({ open: 0, acknowledged: 1, bySeverity: { info: 0, warning: 1, critical: 0 } });

    // pass → resolved
    write([{ id: 'b', status: 'OK' }, { id: 'c', status: 'OK' }]);
    await quality.runCheck(created.id);
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);
    const resolved = quality.listAlerts('resolved', undefined);
    expect(resolved).toMatchObject([{ id: first.id, status: 'resolved' }]);
    expect(resolved[0].resolvedAt).toBeTruthy();
    expect(() => quality.acknowledgeAlert(first.id)).toThrow(/already resolved/);

    // reopen: a new alert, not the old one
    write([{ id: 'a', status: 'HELD' }]);
    await quality.runCheck(created.id);
    const reopened = quality.listAlerts('active', undefined);
    expect(reopened).toHaveLength(1);
    expect(reopened[0].id).not.toBe(first.id);
    expect(reopened[0]).toMatchObject({ status: 'open', occurrences: 1 });

    // manual resolve, then the next failing evaluation opens another one
    expect(quality.resolveAlert(reopened[0].id)).toMatchObject({ status: 'resolved' });
    await quality.runCheck(created.id);
    expect(quality.listAlerts('active', undefined)).toHaveLength(1);
    expect(quality.listAlerts(undefined, undefined)).toHaveLength(3);

    await quality.idle();
    expect(alertEvents().map((a) => a.status)).toEqual(['open', 'open', 'acknowledged', 'acknowledged', 'resolved', 'open', 'resolved', 'open']);
    const delivered = (host: string) => posts.filter((p) => p.url.includes(host)).map((p) => p.payload.event);
    expect(delivered('hooks.example.com')).toEqual(['opened', 'resolved', 'opened', 'resolved', 'opened']);
    expect(delivered('opens.example.com')).toEqual(['opened', 'opened', 'opened']);
    expect(delivered('pager.example.com')).toEqual([]);
    expect(delivered('off.example.com')).toEqual([]);
    expect(posts[0].payload).toMatchObject({ source: 'conflux', alert: { id: first.id } });
    expect(store.getChannel(channel.id)?.lastDelivery).toMatchObject({ ok: true, message: 'Delivered (HTTP 200)' });

    expect(await quality.testChannel(channel.id)).toEqual({ ok: true, message: 'Delivered (HTTP 200)' });
    expect(posts.at(-1)?.payload).toMatchObject({ event: 'test', test: true });
    expect(() => quality.listAlerts('bogus', undefined)).toThrow(/"status" must be one of/);
  });

  it('an evaluator error opens nothing, and closes an alert that can no longer be verified', async () => {
    const { store, quality, parcel, write, alertEvents } = world();
    const created = quality.createCheck(check({ kind: 'required', modelId: parcel.id, fields: ['status'] }));
    const other = quality.createCheck(check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 10 }));
    write([{ id: 'a', weight: 1 }]);
    await quality.runCheck(created.id);
    await quality.runCheck(other.id);
    expect(quality.listAlerts('active', undefined)).toMatchObject([{ checkId: created.id }]);

    store.updateModel(parcel.id, { name: 'Parcel', primaryKey: ['id'], fields: [{ name: 'id', type: 'string' }] });
    const results = await quality.runCheck(created.id);
    expect(results).toMatchObject([{ status: 'error' }]);
    expect(store.getCheck(created.id)?.lastResult).toMatchObject({ status: 'error' });
    // Regression: the alert used to stay open for good with its old message.
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);
    const [closed] = quality.listAlerts('resolved', undefined);
    expect(closed).toMatchObject({ checkId: created.id, status: 'resolved' });
    expect(closed.message).toMatch(/can no longer be evaluated.*"status"/);
    expect(alertEvents().at(-1)).toMatchObject({ id: closed.id, status: 'resolved' });

    // A check that errors with no alert active opens none.
    expect(await quality.runCheck(other.id)).toMatchObject([{ status: 'error' }]);
    expect(quality.listAlerts(undefined, undefined)).toHaveLength(1);
  });

  it('re-evaluates a model\'s checks as soon as the model is edited', async () => {
    const { store, quality, parcel, write } = world();
    const bounds = quality.createCheck(check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 10 }, { severity: 'critical' }));
    const rule = quality.createCheck(check({ kind: 'row_rule', modelId: parcel.id, expression: "status != 'HELD'" }));
    write([{ id: 'a', weight: 50, status: 'HELD' }]);
    quality.start();
    try {
      await quality.idle();
      await quality.runCheck(bounds.id);
      await quality.runCheck(rule.id);
      expect(quality.listAlerts('active', undefined)).toHaveLength(2);

      // Removing "weight" breaks the bounds check; the row rule still applies to the rewritten records.
      store.updateModel(parcel.id, { name: 'Parcel', primaryKey: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'status', type: 'string' }] });
      quality.modelChanged(parcel.id);
      await quality.idle();
      expect(store.getCheck(bounds.id)?.lastResult).toMatchObject({ status: 'error' });
      expect(quality.listAlerts('active', undefined)).toMatchObject([{ checkId: rule.id, occurrences: 2 }]);
    } finally {
      quality.stop();
    }
  });

  it('drops the result of a probe whose connection was deleted while it ran', async () => {
    let release: (() => void) | undefined;
    const hanging: ConnectorRegistry = {
      ...connectors,
      kafka: {
        ...connectors.kafka,
        test: () => new Promise((resolve) => (release = () => resolve({ ok: false, message: 'no brokers' }))),
      },
    };
    const { store, quality, connection } = world(hanging);
    const broken = store.createConnection({ name: 'Broken', kind: 'kafka', config: {} });
    const reachable = quality.createCheck(check({ kind: 'connection', intervalSec: 60 }));

    const pending = quality.runCheck(reachable.id);
    await new Promise((r) => setTimeout(r, 10));
    expect(release).toBeDefined();
    // The user gives up on the hanging connection while its probe is still in flight.
    store.deleteConnection(broken.id);
    quality.targetDeleted('connection', broken.id);
    release!();
    const results = await pending;

    expect(results.map((r) => [r.targetId, r.status])).toEqual([[connection.id, 'pass']]);
    expect(quality.listAlerts(undefined, undefined)).toHaveLength(0);
    expect(store.listCheckResults().map((r) => r.targetId)).toEqual([connection.id]);
  });

  it('disabling, redefining or deleting a check resolves its alerts; deleting its target removes it', async () => {
    const { store, quality, parcel, feed, write } = world();
    write([{ id: 'a', weight: 50 }]);
    const bounds = quality.createCheck(check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 10 }));
    await quality.runCheck(bounds.id);
    expect(quality.listAlerts('active', undefined)).toHaveLength(1);

    quality.updateCheck(bounds.id, check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 10 }, { enabled: false }));
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);
    // A disabled check can still be tried, as a dry run.
    expect(await quality.runCheck(bounds.id)).toMatchObject([{ status: 'fail' }]);
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);

    quality.updateCheck(bounds.id, check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 10 }, { severity: 'critical', name: 'Too heavy' }));
    await quality.runCheck(bounds.id);
    expect(quality.listAlerts('active', undefined)).toMatchObject([{ severity: 'critical', checkName: 'Too heavy' }]);
    quality.updateCheck(bounds.id, check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 100 }));
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);
    expect(store.getCheck(bounds.id)?.lastResult).toBeUndefined();

    quality.updateCheck(bounds.id, check({ kind: 'bounds', modelId: parcel.id, field: 'weight', max: 10 }));
    await quality.runCheck(bounds.id);
    expect(quality.listAlerts('active', undefined)).toHaveLength(1);
    quality.deleteCheck(bounds.id);
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);
    expect(store.listCheckResults()).toHaveLength(0);

    // Fan-out check: deleting one pipeline drops that target only; deleting a specific target deletes the check.
    const everyPipeline = quality.createCheck(check({ kind: 'run_failure', consecutive: 1 }));
    const onlyFeed = quality.createCheck(check({ kind: 'volume', pipelineId: feed.id, minRows: 1 }));
    const onModel = quality.createCheck(check({ kind: 'freshness', modelId: parcel.id, maxAgeSec: 60 }));
    store.saveRun({ ...run('failed'), pipelineId: feed.id });
    await quality.runCheck(everyPipeline.id);
    expect(quality.listAlerts('active', undefined)).toMatchObject([{ target: { pipelineId: feed.id, name: 'Feed' } }]);
    store.deletePipeline(feed.id);
    quality.targetDeleted('pipeline', feed.id);
    expect(quality.listAlerts('active', undefined)).toHaveLength(0);
    expect(store.getCheck(everyPipeline.id)).toBeDefined();
    expect(store.getCheck(onlyFeed.id)).toBeUndefined();
    store.deleteModel(parcel.id);
    quality.targetDeleted('model', parcel.id);
    expect(store.getCheck(onModel.id)).toBeUndefined();
  });

  it('keeps a bounded history of resolved alerts and wipes cleanly', async () => {
    const { store } = world();
    const base: Alert = {
      id: '',
      checkId: 'c',
      checkName: 'n',
      kind: 'row_rule',
      severity: 'info',
      status: 'resolved',
      message: 'm',
      target: { modelId: 'm', name: 'M' },
      openedAt: '',
      lastSeenAt: '',
      occurrences: 1,
      violations: 1,
    };
    for (let i = 0; i < 12; i++) {
      const at = new Date(1_800_000_000_000 + i * 1000).toISOString();
      store.saveAlert({ ...base, id: `r${i}`, openedAt: at, lastSeenAt: at, resolvedAt: at });
    }
    store.saveAlert({ ...base, id: 'open', status: 'open', openedAt: '2020-01-01T00:00:00.000Z' });
    store.trimResolvedAlerts(5);
    expect(store.listAlerts({ status: 'resolved' }).map((a) => a.id)).toEqual(['r11', 'r10', 'r9', 'r8', 'r7']);
    expect(store.listAlerts({ status: 'active' })).toHaveLength(1);
    store.setMeta('k', 'v');
    store.wipe();
    expect([store.listAlerts().length, store.listChecks().length, store.listChannels().length, store.getMeta('k')]).toEqual([0, 0, 0, undefined]);
  });

  it('re-evaluates model checks after a records event (debounced) and pipeline checks after a finished run', async () => {
    const { store, bus, quality, parcel, feed, write } = world();
    const rule = quality.createCheck(check({ kind: 'row_rule', modelId: parcel.id, expression: 'weight < 10' }));
    const failures = quality.createCheck(check({ kind: 'run_failure', consecutive: 1 }));
    quality.start();
    try {
      await quality.idle();
      write([{ id: 'a', weight: 99 }]);
      for (let i = 0; i < 5; i++) bus.publish({ type: 'records', modelId: parcel.id, keys: ['a'] });
      expect(quality.listAlerts('active', undefined)).toHaveLength(0);
      await new Promise((r) => setTimeout(r, 40));
      await quality.idle();
      expect(quality.listAlerts('active', undefined)).toMatchObject([{ checkId: rule.id, occurrences: 1 }]);

      const failed = { ...run('failed'), pipelineId: feed.id };
      store.saveRun(failed);
      bus.publish({ type: 'run', run: failed });
      await quality.idle();
      expect(quality.listAlerts('active', undefined).map((a) => a.checkId).sort()).toEqual([rule.id, failures.id].sort());
    } finally {
      quality.stop();
    }
    // After stop() nothing reacts any more.
    write([{ id: 'a', weight: 1 }]);
    bus.publish({ type: 'records', modelId: parcel.id, keys: ['a'] });
    await new Promise((r) => setTimeout(r, 30));
    expect(quality.listAlerts('active', undefined)).toHaveLength(2);
  });
});

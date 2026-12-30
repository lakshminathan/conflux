import { describe, expect, it } from 'vitest';
import type { Lineage, PipelineDraft } from '@conflux/shared';
import { HttpError } from './contracts.ts';
import { coerceValue, createStore, recordKey } from './store.ts';

const lineage = null as unknown as Lineage;
const write = (data: Record<string, unknown>) => ({ data, lineage });

function seeded() {
  const store = createStore(':memory:');
  const model = store.createModel({
    name: 'Legs',
    primaryKey: ['a', 'b'],
    fields: [
      { name: 'a', type: 'string' },
      { name: 'b', type: 'string' },
      { name: 'status', type: 'string' },
      { name: 'eta', type: 'datetime' },
    ],
  });
  return { store, model };
}

const pipelineInto = (modelId: string): PipelineDraft => ({
  name: 'Feed',
  nodes: [
    { id: 's', kind: 'source', label: 's', position: { x: 0, y: 0 }, config: { connectionId: 'c', options: {} } },
    { id: 'd', kind: 'destination', label: 'd', position: { x: 0, y: 0 }, config: { modelId, writeMode: 'upsert', mappings: [] } },
  ],
  edges: [{ id: 'e', source: 's', target: 'd' }],
  schedule: { mode: 'manual' },
  enabled: true,
});

describe('store', () => {
  it('latestRecordAt is the last delivery, not the last change (regression: unchanged rows looked stale)', async () => {
    const { store, model } = seeded();
    expect(store.latestRecordAt(model.id)).toBeUndefined();
    store.writeRecords(model.id, [write({ a: '1', b: '1', status: 'one' })], 'upsert');
    const first = store.latestRecordAt(model.id)!;
    expect(first).toBe(store.getRecord(model.id, store.allRecords(model.id)[0].key)!.updatedAt);

    await new Promise((r) => setTimeout(r, 15));
    // The same row again changes nothing, but the model was fed.
    const again = store.writeRecords(model.id, [write({ a: '1', b: '1', status: 'one' })], 'upsert');
    expect(again).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 });
    const second = store.latestRecordAt(model.id)!;
    expect(Date.parse(second)).toBeGreaterThan(Date.parse(first));
    expect(store.allRecords(model.id)[0].updatedAt).toBe(first);

    await new Promise((r) => setTimeout(r, 15));
    // An empty batch delivers nothing.
    store.writeRecords(model.id, [], 'upsert');
    expect(store.latestRecordAt(model.id)).toBe(second);

    store.clearRecords(model.id);
    expect(store.latestRecordAt(model.id)).toBeUndefined();
    store.writeRecords(model.id, [write({ a: '1', b: '1' })], 'upsert');
    store.deleteModel(model.id);
    expect(store.latestRecordAt(model.id)).toBeUndefined();
  });

  it('composite keys with the separator inside a part do not collide', () => {
    const { store, model } = seeded();
    const summary = store.writeRecords(model.id, [write({ a: 'X|Y', b: 'Z', status: 'one' }), write({ a: 'X', b: 'Y|Z', status: 'two' })], 'upsert');
    expect(summary.inserted).toBe(2);
    expect(store.countRecords(model.id)).toBe(2);
    expect(recordKey(['X|Y', 'Z'], ['string', 'string'])).not.toBe(recordKey(['X', 'Y|Z'], ['string', 'string']));
    // Ordinary keys keep their readable form.
    expect(recordKey(['CN', 'DE', 'sea'], [])).toBe('CN|DE|sea');
    expect(recordKey(['S1'], ['string'])).toBe('S1');
    expect(recordKey(['1'], ['json'])).not.toBe(recordKey([1], ['json']));
  });

  it('fields a write does not carry keep their stored value', () => {
    const { store, model } = seeded();
    store.writeRecords(model.id, [write({ a: 'X', b: '1', status: 'at_sea' })], 'upsert');
    store.writeRecords(model.id, [write({ a: 'X', b: '1', eta: '2026-03-01' })], 'upsert');
    expect(store.allRecords(model.id)[0].data).toEqual({ a: 'X', b: '1', status: 'at_sea', eta: '2026-03-01T00:00:00.000Z' });
  });

  it('refuses a primary-key change while records exist, and drops values of removed fields', () => {
    const { store, model } = seeded();
    store.writeRecords(model.id, [write({ a: 'X', b: '1', status: 'at_sea' })], 'upsert');
    const fields = model.fields;
    const attempt = (input: Parameters<typeof store.updateModel>[1]) => {
      try {
        store.updateModel(model.id, input);
        return 200;
      } catch (e) {
        return e instanceof HttpError ? e.status : 500;
      }
    };
    expect(attempt({ name: 'Legs', primaryKey: ['a'], fields })).toBe(409);
    expect(attempt({ name: 'Legs', primaryKey: ['a', 'b'], fields: fields.map((f) => (f.name === 'b' ? { ...f, type: 'number' as const } : f)) })).toBe(409);
    // Other edits are fine; a removed field's values go with it.
    expect(attempt({ name: 'Legs 2', primaryKey: ['a', 'b'], fields: fields.filter((f) => f.name !== 'status') })).toBe(200);
    expect(store.allRecords(model.id)[0].data).toEqual({ a: 'X', b: '1', eta: null });
    store.updateModel(model.id, { name: 'Legs 2', primaryKey: ['a', 'b'], fields });
    expect(store.allRecords(model.id)[0].data.status ?? null).toBe(null);
    // Once the records are gone the key may change.
    store.clearRecords(model.id);
    expect(attempt({ name: 'Legs', primaryKey: ['a'], fields })).toBe(200);
  });

  it('clearing a model resets the cursors of the pipelines that feed it', () => {
    const { store, model } = seeded();
    const other = store.createModel({ name: 'Other', primaryKey: ['id'], fields: [{ name: 'id', type: 'string' }] });
    const feeding = store.createPipeline(pipelineInto(model.id));
    const unrelated = store.createPipeline(pipelineInto(other.id));
    store.setCursor(feeding.id, 's', { offset: 42 });
    store.setCursor(unrelated.id, 's', { offset: 7 });
    store.clearRecords(model.id);
    expect(store.getCursor(feeding.id, 's')).toBeUndefined();
    expect(store.getCursor(unrelated.id, 's')).toEqual({ offset: 7 });
  });

  it('datetime coercion reads compact dates and zone-less times correctly', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      expect(coerceValue('20240115', 'datetime')).toBe('2024-01-15T00:00:00.000Z');
      expect(coerceValue(20240115, 'datetime')).toBe('2024-01-15T00:00:00.000Z');
      expect(coerceValue('2024', 'datetime')).toBe('2024-01-01T00:00:00.000Z');
      expect(coerceValue('2024-06-01 10:00:00', 'datetime')).toBe('2024-06-01T10:00:00.000Z');
      expect(coerceValue('2024-06-01', 'datetime')).toBe('2024-06-01T00:00:00.000Z');
      expect(coerceValue(1767225600, 'datetime')).toBe('2026-01-01T00:00:00.000Z');
      expect(coerceValue('nonsense', 'datetime')).toBe(null);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

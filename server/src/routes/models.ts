import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { DataModel, DomainConfig, Lineage, ModelField, Row } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import { coerce } from '../engine/destination.ts';
import { num } from '../fields.ts';
import { recordKey } from '../store.ts';
import { bodyObject, isObject, optionalInt, optionalString, requiredString } from './deps.ts';
import type { RouteDeps } from './deps.ts';

type ModelInput = Pick<DataModel, 'name' | 'description' | 'primaryKey' | 'fields'>;

/** Shape check only; semantic rules (uniqueness, key ⊆ fields, roles) are enforced by the store. */
function parseModelInput(raw: unknown): ModelInput {
  const body = bodyObject(raw);
  const name = requiredString(body, 'name');
  const description = optionalString(body, 'description');
  if (!Array.isArray(body.fields)) throw new HttpError(400, '"fields" is required and must be an array');
  body.fields.forEach((f, i) => {
    if (!isObject(f)) throw new HttpError(400, `fields[${i}] must be an object`);
    if (typeof f.name !== 'string') throw new HttpError(400, `fields[${i}].name must be a string`);
    if (typeof f.type !== 'string') throw new HttpError(400, `fields[${i}].type must be a string`);
  });
  if (!Array.isArray(body.primaryKey) || body.primaryKey.some((k) => typeof k !== 'string')) {
    throw new HttpError(400, '"primaryKey" is required and must be an array of field names');
  }
  return { name, description, primaryKey: body.primaryKey as string[], fields: body.fields as ModelField[] };
}

export const MANUAL_PIPELINE_ID = 'manual';
export const MANUAL_PIPELINE_NAME = 'Manual entry';

/** Lineage of a record typed in by hand: no pipeline, no sources, no steps. */
export function manualLineage(): Lineage {
  return { pipelineId: MANUAL_PIPELINE_ID, pipelineName: MANUAL_PIPELINE_NAME, runId: `manual-${randomUUID()}`, sources: [], steps: [] };
}

const blank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

function showValue(value: unknown): string {
  const s = typeof value === 'string' ? JSON.stringify(value) : (JSON.stringify(value) ?? String(value));
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

const LATITUDE_ROLES = new Set<string>(['placeLat', 'originLat', 'destLat', 'currentLat']);
const LONGITUDE_ROLES = new Set<string>(['placeLng', 'originLng', 'destLng', 'currentLng']);
const ID_ROLES = new Set<string>(['placeId', 'trackingId', 'originPlaceId', 'destPlaceId', 'currentPlaceId']);

/** Longest key a record entered by hand may get: it has to fit a URL path segment, percent-encoded (MAX_PARAM_LENGTH). */
export const MAX_MANUAL_KEY_LENGTH = 400;

/**
 * What the tracker would otherwise do silently, said at entry: a coordinate outside the globe makes the record
 * no place or item at all, and spaces around an id make its key differ from the id other records refer to.
 */
function checkManualValue(field: ModelField, value: unknown, isKey: boolean): unknown {
  if (value === null || value === undefined) return value;
  const role = field.role as string | undefined;
  if (typeof value === 'string' && (isKey || (role !== undefined && ID_ROLES.has(role)))) return value.trim();
  if (role !== undefined && (LATITUDE_ROLES.has(role) || LONGITUDE_ROLES.has(role)) && !(typeof value === 'string' && value.trim() === '')) {
    const latitude = LATITUDE_ROLES.has(role);
    const limit = latitude ? 90 : 180;
    const n = num(value);
    if (n === undefined || Math.abs(n) > limit) {
      throw new HttpError(400, `Field "${field.name}": a ${latitude ? 'latitude' : 'longitude'} must be a number between -${limit} and ${limit} (got ${showValue(value)})`);
    }
  }
  return value;
}

/**
 * Checks a hand-entered record against the model and converts its values the way a pipeline write would.
 * Only the fields present in `data` are returned: an upsert leaves the others as they are.
 */
export function prepareManualRecord(model: DataModel, raw: unknown, exists: (key: string) => boolean = () => false): { data: Row; key: string } {
  if (!isObject(raw)) throw new HttpError(400, '"data" is required and must be an object of field values');
  const fields = new Map(model.fields.map((f) => [f.name, f]));
  const data: Row = {};
  /** Key values exactly as sent, where tidying changed them. */
  const asSent: Row = {};
  for (const [name, value] of Object.entries(raw)) {
    const field = fields.get(name);
    if (!field) throw new HttpError(400, `"${name}" is not a field of model "${model.name}"`);
    if (value === undefined) continue;
    const converted = coerce(value, field.type);
    if (!converted.ok) throw new HttpError(400, `Field "${name}": cannot convert ${showValue(value)} to ${field.type}`);
    const isKey = model.primaryKey.includes(name);
    data[name] = checkManualValue(field, converted.value, isKey);
    if (isKey && data[name] !== converted.value) asSent[name] = converted.value;
  }
  const missingKey = model.primaryKey.find((k) => blank(data[k]));
  if (missingKey !== undefined) throw new HttpError(400, `Primary-key field "${missingKey}" is required`);
  const keyOf = (row: Row): string =>
    recordKey(
      model.primaryKey.map((k) => row[k]),
      model.primaryKey.map((k) => fields.get(k)?.type),
    );
  // A record that a pipeline wrote with spaces around its key is still edited in place, not duplicated under a tidied key.
  if (Object.keys(asSent).length) {
    const sent = { ...data, ...asSent };
    if (exists(keyOf(sent))) return { data: sent, key: keyOf(sent) };
  }
  return { data, key: keyOf(data) };
}

export function requireComplete(model: DataModel, data: Row, existing: Row | undefined): void {
  for (const field of model.fields) {
    if (!field.required) continue;
    const value = Object.prototype.hasOwnProperty.call(data, field.name) ? data[field.name] : existing?.[field.name];
    if (blank(value)) throw new HttpError(400, `Required field "${field.name}" is empty`);
  }
}

export const modelRoutes: FastifyPluginAsync<RouteDeps> = async (app, { store, bus, quality }) => {
  function requireModel(id: string): DataModel {
    const model = store.getModel(id);
    if (!model) throw new HttpError(404, `Model ${id} not found`);
    return model;
  }

  /** Deleting places drops the looks given to them one by one (see Store.deleteRecord): tell open Configure pages and trackers. */
  function announceDomainIfChanged(before: DomainConfig): void {
    const domain = store.getDomain();
    if (domain !== before) bus.publish({ type: 'domain', domain });
  }

  app.get('/models', async () => store.listModels());

  app.post('/models', async (req) => store.createModel(parseModelInput(req.body)));

  app.get<{ Params: { id: string } }>('/models/:id', async (req) => requireModel(req.params.id));

  app.put<{ Params: { id: string } }>('/models/:id', async (req) => {
    requireModel(req.params.id);
    const model = store.updateModel(req.params.id, parseModelInput(req.body));
    // Removed fields are stripped from the stored records, and checks may refer to fields that changed:
    // tell the UI the records moved, and have the model's checks evaluated against the new definition now.
    bus.publish({ type: 'records', modelId: model.id, keys: [] });
    quality.modelChanged(model.id);
    return model;
  });

  app.delete<{ Params: { id: string } }>('/models/:id', async (req) => {
    requireModel(req.params.id);
    const domain = store.getDomain();
    store.deleteModel(req.params.id);
    // Checks defined on the model go with it; their alerts resolve.
    quality.targetDeleted('model', req.params.id);
    announceDomainIfChanged(domain);
    return { ok: true as const };
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string; offset?: string; q?: string } }>(
    '/models/:id/records',
    async (req) => {
      requireModel(req.params.id);
      return store.listRecords(req.params.id, {
        limit: optionalInt(req.query.limit, 'limit'),
        offset: optionalInt(req.query.offset, 'offset'),
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
      });
    },
  );

  // Manual entry: upsert one record by the model's primary key. Fields left out keep their stored value.
  app.post<{ Params: { id: string } }>('/models/:id/records', async (req) => {
    const model = requireModel(req.params.id);
    const body = bodyObject(req.body);
    const { data, key } = prepareManualRecord(model, body.data, (k) => store.getRecord(model.id, k) !== undefined);
    const existing = store.getRecord(model.id, key);
    if (!existing && key.length > MAX_MANUAL_KEY_LENGTH) {
      throw new HttpError(400, `The record's key (its primary-key value${model.primaryKey.length > 1 ? 's joined' : ''}) is ${key.length} characters long; a record entered by hand may have a key of at most ${MAX_MANUAL_KEY_LENGTH}`);
    }
    requireComplete(model, data, existing?.data);
    const summary = store.writeRecords(model.id, [{ data, lineage: manualLineage() }], 'upsert');
    if (summary.changedKeys.length) bus.publish({ type: 'records', modelId: model.id, keys: summary.changedKeys });
    return { key };
  });

  app.delete<{ Params: { id: string; recordKey: string } }>('/models/:id/records/:recordKey', async (req) => {
    const model = requireModel(req.params.id);
    const domain = store.getDomain();
    if (!store.deleteRecord(model.id, req.params.recordKey)) {
      throw new HttpError(404, `Record "${req.params.recordKey}" not found in model "${model.name}"`);
    }
    // No keys: a key in a 'records' event means "this record was written", and nothing else in the stream would
    // tell an open tracker that an item or a place is gone. Without keys every client reloads the model's records.
    bus.publish({ type: 'records', modelId: model.id, keys: [] });
    announceDomainIfChanged(domain);
    return { ok: true as const };
  });

  app.delete<{ Params: { id: string } }>('/models/:id/records', async (req) => {
    requireModel(req.params.id);
    const domain = store.getDomain();
    store.clearRecords(req.params.id);
    bus.publish({ type: 'records', modelId: req.params.id, keys: [] });
    announceDomainIfChanged(domain);
    return { ok: true as const };
  });
};

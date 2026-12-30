import { REQUIRED_TRACKING_ROLES } from '@conflux/shared';
import type { DataModel, GeoPoint, Lineage, Place, Shipment, ShipmentDetail, ShipmentEvent, StageDef } from '@conflux/shared';
import { HttpError } from './contracts.ts';
import type { Store, StoredRecord } from './contracts.ts';
import { resolverFor } from './domain.ts';
import type { DomainResolver } from './domain.ts';
import { distanceKm, num, point, roleFields, text } from './fields.ts';
import type { Role } from './fields.ts';
import { placeLayer } from './siteIndex.ts';
import type { SiteLinker } from './siteIndex.ts';

/** What turning records into shipments depends on besides the records: the domain configuration and the known places. */
export interface TrackingContext {
  domain: DomainResolver;
  /** Absent when shipments need not be linked to places. */
  linker?: SiteLinker;
}

/** The configuration and the index of every place, shared until either changes (see placeLayer). */
export function trackingContext(store: Store): TrackingContext {
  const layer = placeLayer(store);
  return { domain: resolverFor(layer.domain), linker: layer.linker };
}

/**
 * Progress along the journey, 0..1, from the configured stages:
 *   a terminal stage is 1; an "at origin" stage is its own nominal progress; any other stage is the share of the
 *   great-circle distance already covered when a position is known, kept within [the stage's progress, the next
 *   stage's progress], and the stage's nominal progress when it is not.
 */
export function estimateProgress(domain: DomainResolver, stage: StageDef, origin: GeoPoint, destination: GeoPoint, position?: GeoPoint): number {
  if (stage.terminal) return 1;
  if (stage.behavior === 'at_origin' || !position) return stage.progress;
  const covered = distanceKm(origin, position);
  const remaining = distanceKm(position, destination);
  const total = covered + remaining;
  if (!(total > 0)) return stage.progress;
  const [min, max] = domain.band(stage);
  return Math.min(max, Math.max(min, covered / total));
}

export function isTrackableModel(model: DataModel): boolean {
  const roles = roleFields(model);
  return REQUIRED_TRACKING_ROLES.every((r) => roles[r] !== undefined);
}

export function toShipment(model: DataModel, stored: StoredRecord, ctx: TrackingContext): Shipment | null {
  const roles = roleFields(model);
  const data = stored.data ?? {};
  const value = (role: Role): unknown => {
    const field = roles[role];
    return field === undefined ? undefined : data[field];
  };

  const id = text(value('trackingId'));
  const originPoint = point(value('originLat'), value('originLng'));
  const destPoint = point(value('destLat'), value('destLng'));
  if (!id || !originPoint || !destPoint) return null;

  const origin: Place = { ...originPoint };
  const destination: Place = { ...destPoint };
  const originName = text(value('originName'));
  const originCountry = text(value('originCountry'))?.toUpperCase();
  const destName = text(value('destName'));
  const destCountry = text(value('destCountry'))?.toUpperCase();
  if (originName) origin.name = originName;
  if (originCountry) origin.country = originCountry;
  if (destName) destination.name = destName;
  if (destCountry) destination.country = destCountry;

  const stage = ctx.domain.stage(value('stage'));
  const mode = ctx.domain.mode(value('mode'));
  const position = point(value('currentLat'), value('currentLng'));

  const shipment: Shipment = {
    id,
    modelId: model.id,
    recordKey: stored.key,
    stage: stage.id,
    mode: mode.id,
    origin,
    destination,
    progress: estimateProgress(ctx.domain, stage, originPoint, destPoint, position),
    international: Boolean(originCountry && destCountry && originCountry !== destCountry),
    updatedAt: stored.updatedAt,
    record: data,
  };
  if (position) shipment.position = position;

  const description = text(value('description'));
  const status = text(value('status'));
  const departedAt = text(value('departedAt'));
  const eta = text(value('eta'));
  const carrier = text(value('carrier'));
  const vehicleId = text(value('vehicleId'));
  const quantity = num(value('quantity'));
  const weightKg = num(value('weightKg'));
  if (description) shipment.description = description;
  if (status) shipment.status = status;
  if (departedAt) shipment.departedAt = departedAt;
  if (eta) shipment.eta = eta;
  if (carrier) shipment.carrier = carrier;
  if (vehicleId) shipment.vehicleId = vehicleId;
  if (quantity !== undefined) shipment.quantity = quantity;
  if (weightKg !== undefined) shipment.weightKg = weightKg;
  ctx.linker?.link(shipment, model);
  return shipment;
}

/** Shipments of one model, or of every trackable model when modelId is omitted. Newest update first. */
export function listShipments(store: Store, modelId?: string, ctx: TrackingContext = trackingContext(store)): Shipment[] {
  let models: DataModel[];
  if (modelId) {
    const model = store.getModel(modelId);
    models = model ? [model] : [];
  } else {
    models = store.listModels();
  }
  const shipments: Shipment[] = [];
  for (const model of models) {
    if (!isTrackableModel(model)) continue;
    for (const stored of store.allRecords(model.id)) {
      const shipment = toShipment(model, stored, ctx);
      if (shipment) shipments.push(shipment);
    }
  }
  return shipments.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

export function lineageSignature(lineage: Lineage): string {
  const sources = (lineage.sources ?? []).map((s) => `${s.connectionId}:${s.nodeId}`).sort();
  return `${lineage.pipelineId}#${sources.join(',')}`;
}

export function shipmentDetail(store: Store, modelId: string, key: string): ShipmentDetail {
  const model = store.getModel(modelId);
  if (!model) throw new HttpError(404, `Model ${modelId} not found`);
  const stored = store.getRecord(modelId, key);
  if (!stored) throw new HttpError(404, `Record "${key}" not found in model "${model.name}"`);
  const ctx = trackingContext(store);
  const shipment = toShipment(model, stored, ctx);
  if (!shipment) {
    throw new HttpError(404, `Record "${key}" is not trackable: tracking id, origin and destination coordinates are required`);
  }

  const roles = roleFields(model);
  const stageField = roles.stage;
  const latField = roles.currentLat;
  const lngField = roles.currentLng;

  const history = store.recordHistory(modelId, key);
  const events: ShipmentEvent[] = new Array(history.length);
  const lineages = new Map<string, Lineage>();

  // History is capped, so the oldest surviving entry may not mention stage/position at all.
  // Walking backwards from the current record and undoing each change gives the exact
  // last-known values after every event, whatever was trimmed.
  let stageValue: unknown = stageField ? stored.data[stageField] : undefined;
  let lat: unknown = latField ? stored.data[latField] : undefined;
  let lng: unknown = lngField ? stored.data[lngField] : undefined;

  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    const changes = entry.changes ?? {};
    const event: ShipmentEvent = { id: entry.id, at: entry.at, changes, lineage: entry.lineage };
    const stage = ctx.domain.matchStage(stageValue);
    if (stage) event.stage = stage.id;
    const position = point(lat, lng);
    if (position) event.position = position;
    events[i] = event;

    if (stageField && changes[stageField]) stageValue = changes[stageField].from;
    if (latField && changes[latField]) lat = changes[latField].from;
    if (lngField && changes[lngField]) lng = changes[lngField].from;

    if (entry.lineage) {
      // Newest entries are visited first, so first-seen order is already latest-first.
      const signature = lineageSignature(entry.lineage);
      if (!lineages.has(signature)) lineages.set(signature, entry.lineage);
    }
  }

  return { shipment, events, lineage: [...lineages.values()] };
}

/**
 * Places as tracked entities: every record of a place model is a site, and every tracked item relates to the
 * sites it starts at, is at, and is heading for.
 */
import type { DomainConfig, Lineage, Shipment, Site, SiteDetail } from '@conflux/shared';
import { HttpError } from './contracts.ts';
import type { Store } from './contracts.ts';
import { resolverFor } from './domain.ts';
import type { DomainResolver } from './domain.ts';
import { isPlaceModel, placeLayer, siteKey, toSite } from './siteIndex.ts';
import { lineageSignature, listShipments } from './tracking.ts';

export { isPlaceModel, siteKey, toSite };

const MAX_COMPLETED = 50;

type Bucket = keyof Site['counts'];

/**
 * How one item relates to sites. The buckets do not overlap for a site:
 *   completed  the item's stage is terminal and this is its destination site
 *   present    the item is here (Shipment.currentSiteId) and its journey is not over
 *   inbound    this is its destination site, it is not here yet, and its journey is not over
 *   outbound   this is its origin site, it is no longer here, and its journey is not over
 */
export function siteRelations(shipment: Shipment, domain: DomainResolver): { bucket: Bucket; site: string }[] {
  const out: { bucket: Bucket; site: string }[] = [];
  const stage = domain.stageById(shipment.stage);
  if (stage?.terminal) {
    if (shipment.destSiteId) out.push({ bucket: 'completed', site: shipment.destSiteId });
    return out;
  }
  const here = shipment.currentSiteId;
  if (here) out.push({ bucket: 'present', site: here });
  if (shipment.destSiteId && shipment.destSiteId !== here) out.push({ bucket: 'inbound', site: shipment.destSiteId });
  if (shipment.originSiteId && shipment.originSiteId !== here) out.push({ bucket: 'outbound', site: shipment.originSiteId });
  return out;
}

export interface SiteWorld {
  domain: DomainConfig;
  /** Every site of every place model, counts filled in. */
  sites: Site[];
  byKey: Map<string, Site>;
  /** Every tracked item, linked to its sites, newest update first. */
  shipments: Shipment[];
}

const worlds = new WeakMap<Store, { revision: number; world: SiteWorld }>();

/**
 * All places and all tracked items, related. Built once per state of the records, the models and the domain
 * configuration and shared by the live updates and every request until one of them changes: treat it as read-only.
 */
export function siteWorld(store: Store): SiteWorld {
  const layer = placeLayer(store);
  const revision = store.revision();
  const cached = worlds.get(store);
  if (cached && cached.revision === revision && cached.world.domain === layer.domain) return cached.world;

  const domain = layer.domain;
  const resolver = resolverFor(domain);
  // The layer's sites are shared between worlds: each world counts into its own copies.
  const sites = layer.sites.map((site) => ({ ...site, counts: { inbound: 0, outbound: 0, present: 0, completed: 0 } }));
  const byKey = new Map<string, Site>();
  for (const site of sites) byKey.set(siteKey(site.modelId, site.recordKey), site);
  const shipments = listShipments(store, undefined, { domain: resolver, linker: layer.linker });
  for (const shipment of shipments) {
    for (const { bucket, site } of siteRelations(shipment, resolver)) {
      const target = byKey.get(site);
      if (target) target.counts[bucket]++;
    }
  }
  const world: SiteWorld = { domain, sites, byKey, shipments };
  worlds.set(store, { revision, world });
  return world;
}

/** Tracked items of one model, or of every trackable model, linked to their places. Newest update first. */
export function worldShipments(store: Store, modelId?: string): Shipment[] {
  const { shipments } = siteWorld(store);
  return modelId ? shipments.filter((s) => s.modelId === modelId) : shipments;
}

const byName = (a: Site, b: Site): number => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Sites of one place model, or of every place model when modelId is omitted, with live counts. Ordered by name. */
export function listSites(store: Store, modelId?: string, world: SiteWorld = siteWorld(store)): Site[] {
  return (modelId ? world.sites.filter((s) => s.modelId === modelId) : [...world.sites]).sort(byName);
}

export function siteDetail(store: Store, modelId: string, key: string): SiteDetail {
  const model = store.getModel(modelId);
  if (!model) throw new HttpError(404, `Model ${modelId} not found`);
  if (!isPlaceModel(model)) throw new HttpError(404, `Model "${model.name}" is not a place model: map the placeId, placeLat and placeLng roles first`);
  const stored = store.getRecord(modelId, key);
  if (!stored) throw new HttpError(404, `Record "${key}" not found in model "${model.name}"`);

  const world = siteWorld(store);
  const id = siteKey(modelId, stored.key);
  const site = world.byKey.get(id);
  if (!site) throw new HttpError(404, `Record "${key}" is not a usable place: it needs an id and valid coordinates`);

  const resolver = resolverFor(world.domain);
  const detail: SiteDetail = { site, inbound: [], outbound: [], present: [], completed: [], lineage: [], history: [] };
  for (const shipment of world.shipments) {
    for (const relation of siteRelations(shipment, resolver)) {
      if (relation.site !== id) continue;
      if (relation.bucket !== 'completed' || detail.completed.length < MAX_COMPLETED) detail[relation.bucket].push(shipment);
    }
  }

  detail.history = store.recordHistory(modelId, stored.key);
  const lineages = new Map<string, Lineage>();
  for (let i = detail.history.length - 1; i >= 0; i--) {
    const lineage = detail.history[i].lineage;
    if (!lineage) continue;
    const signature = lineageSignature(lineage);
    if (!lineages.has(signature)) lineages.set(signature, lineage);
  }
  detail.lineage = [...lineages.values()];
  return detail;
}

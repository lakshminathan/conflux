/**
 * Places ("sites") read from place models, and the index that links tracked items to them — by id when the
 * item model provides one, otherwise by proximity. Read and indexed once per state of the place models and the
 * domain configuration (see placeLayer); lookups do not scan the sites.
 */
import { REQUIRED_PLACE_ROLES } from '@conflux/shared';
import type { DataModel, DomainConfig, GeoPoint, PlaceTypeDef, Shipment, Site } from '@conflux/shared';
import type { Store, StoredRecord } from './contracts.ts';
import { resolverFor } from './domain.ts';
import { distanceKm, num, point, roleFields, text } from './fields.ts';

export const siteKey = (modelId: string, recordKey: string): string => `${modelId}|${recordKey}`;

export function isPlaceModel(model: DataModel): boolean {
  const roles = roleFields(model);
  return REQUIRED_PLACE_ROLES.every((r) => roles[r] !== undefined);
}

/** The place a record of a place model describes; null when it has no id or no usable coordinates. Counts start at zero. */
export function toSite(model: DataModel, stored: StoredRecord, domain: DomainConfig): Site | null {
  const roles = roleFields(model);
  const data = stored.data ?? {};
  const value = (role: keyof typeof roles): unknown => {
    const field = roles[role];
    return field === undefined ? undefined : data[field];
  };
  const id = text(value('placeId'));
  const position = point(value('placeLat'), value('placeLng'));
  if (!id || !position) return null;

  const type = resolverFor(domain).placeType(value('placeType'));
  const site: Site = {
    id,
    modelId: model.id,
    recordKey: stored.key,
    name: text(value('placeName')) ?? id,
    typeId: type.id,
    lat: position.lat,
    lng: position.lng,
    appearance: domain.placeAppearance[siteKey(model.id, stored.key)] ?? type.appearance,
    counts: { inbound: 0, outbound: 0, present: 0, completed: 0 },
    updatedAt: stored.updatedAt,
    record: data,
  };
  const country = text(value('placeCountry'))?.toUpperCase();
  const address = text(value('placeAddress'));
  const status = text(value('placeStatus'));
  const capacity = num(value('placeCapacity'));
  if (country) site.country = country;
  if (address) site.address = address;
  if (status) site.status = status;
  if (capacity !== undefined) site.capacity = capacity;
  return site;
}

const EARTH_RADIUS_KM = 6371;

type Want = 'origin' | 'destination' | 'any';

/**
 * Nearest-site lookup: a static k-d tree over the sites as points on the unit sphere. Straight-line (chord)
 * distance orders points exactly as great-circle distance does, so there is no special case at the poles or the
 * date line, and a lookup visits a handful of nodes however large the radius is and however the sites cluster.
 */
class SiteTree {
  private readonly coords: [Float64Array, Float64Array, Float64Array];
  /** Site indices laid out as an implicit balanced tree: the middle of each range is its node. */
  private readonly order: Int32Array;
  private readonly q = [0, 0, 0];
  private best = -1;
  private bestD2 = Infinity;

  constructor(private readonly sites: Site[]) {
    const n = sites.length;
    this.coords = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    sites.forEach((site, i) => {
      const [x, y, z] = unit(site);
      this.coords[0][i] = x;
      this.coords[1][i] = y;
      this.coords[2][i] = z;
    });
    this.order = new Int32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    this.build(0, n, 0);
  }

  private build(lo: number, hi: number, axis: number): void {
    if (hi - lo <= 1) return;
    const c = this.coords[axis];
    this.order.subarray(lo, hi).sort((a, b) => c[a] - c[b] || a - b);
    const mid = (lo + hi) >> 1;
    const next = (axis + 1) % 3;
    this.build(lo, mid, next);
    this.build(mid + 1, hi, next);
  }

  private search(lo: number, hi: number, axis: number): void {
    if (lo >= hi) return;
    const mid = (lo + hi) >> 1;
    const node = this.order[mid];
    const dx = this.q[0] - this.coords[0][node];
    const dy = this.q[1] - this.coords[1][node];
    const dz = this.q[2] - this.coords[2][node];
    const d2 = dx * dx + dy * dy + dz * dz;
    // Equally near sites: the one that comes first in the list, so the answer does not depend on the tree's shape.
    if (d2 < this.bestD2 || (d2 === this.bestD2 && node < this.best)) {
      this.bestD2 = d2;
      this.best = node;
    }
    const delta = this.q[axis] - this.coords[axis][node];
    const next = (axis + 1) % 3;
    if (delta < 0) {
      this.search(lo, mid, next);
      if (delta * delta <= this.bestD2) this.search(mid + 1, hi, next);
    } else {
      this.search(mid + 1, hi, next);
      if (delta * delta <= this.bestD2) this.search(lo, mid, next);
    }
  }

  /** The nearest site at most `radiusKm` away. */
  nearest(p: GeoPoint, radiusKm: number): Site | undefined {
    if (this.sites.length === 0) return undefined;
    const [x, y, z] = unit(p);
    this.q[0] = x;
    this.q[1] = y;
    this.q[2] = z;
    const chord = 2 * Math.sin(Math.min(Math.PI / 2, Math.max(0, radiusKm) / (2 * EARTH_RADIUS_KM)));
    // A little slack for rounding; the exact distance decides below.
    const limit = chord * chord * (1 + 1e-9) + 1e-18;
    this.best = -1;
    this.bestD2 = limit;
    this.search(0, this.order.length, 0);
    if (this.best < 0) return undefined;
    const site = this.sites[this.best];
    return distanceKm(p, site) <= radiusKm ? site : undefined;
  }
}

function unit(p: GeoPoint): [number, number, number] {
  const lat = (p.lat * Math.PI) / 180;
  const lng = (p.lng * Math.PI) / 180;
  const c = Math.cos(lat);
  return [c * Math.cos(lng), c * Math.sin(lng), Math.sin(lat)];
}

export interface SiteLinker {
  /** Sets originSiteId / destSiteId / currentSiteId on the shipment (leaving unset what links to nothing). */
  link(shipment: Shipment, model: DataModel): void;
}

/**
 * Links items to sites.
 *   origin / destination: the value of the item's originPlaceId / destPlaceId field matched against Site.id; when the
 *     model maps no such field, or the record leaves it empty, the nearest site within `linkRadiusKm` of the
 *     origin / destination coordinates (a source-capable type preferred for origins, a destination-capable one for
 *     destinations). A non-empty id that matches no site links to nothing: guessing would hide a broken reference.
 *   current: the currentPlaceId value likewise; otherwise the origin site while the stage is "at origin", the
 *     destination site while it is "at destination", else the nearest site of any type to the last position.
 */
export function createSiteLinker(sites: Site[], domain: DomainConfig): SiteLinker {
  const resolver = resolverFor(domain);
  const types = new Map<string, PlaceTypeDef>(domain.placeTypes.map((t) => [t.id, t]));
  const fits = (site: Site, want: Want): boolean => {
    if (want === 'any') return true;
    const role = types.get(site.typeId)?.role;
    return role === 'both' || role === (want === 'origin' ? 'source' : 'destination');
  };
  const byId = new Map<string, Site>();
  const byLowerId = new Map<string, Site>();
  for (const site of sites) {
    if (!byId.has(site.id)) byId.set(site.id, site);
    const lower = site.id.toLowerCase();
    if (!byLowerId.has(lower)) byLowerId.set(lower, site);
  }
  // One index of every site and one per wanted role, so that "the nearest fitting site, else the nearest of any
  // type" is two short lookups instead of a scan of everything within the radius.
  const all = new SiteTree(sites);
  const fitting = { origin: new SiteTree(sites.filter((s) => fits(s, 'origin'))), destination: new SiteTree(sites.filter((s) => fits(s, 'destination'))) };
  const radiusKm = domain.linkRadiusKm;
  const nearest = (p: GeoPoint, want: Want): Site | undefined => (want === 'any' ? undefined : fitting[want].nearest(p, radiusKm)) ?? all.nearest(p, radiusKm);
  const keyOf = (site: Site | undefined): string | undefined => (site ? siteKey(site.modelId, site.recordKey) : undefined);
  const find = (id: string): Site | undefined => byId.get(id) ?? byLowerId.get(id.toLowerCase());

  return {
    link(shipment, model) {
      delete shipment.originSiteId;
      delete shipment.destSiteId;
      delete shipment.currentSiteId;
      if (sites.length === 0) return;
      const roles = roleFields(model);
      const idOf = (role: 'originPlaceId' | 'destPlaceId' | 'currentPlaceId'): string | undefined => {
        const field = roles[role];
        return field === undefined ? undefined : text(shipment.record[field]);
      };

      const originId = idOf('originPlaceId');
      const origin = keyOf(originId ? find(originId) : nearest(shipment.origin, 'origin'));
      const destId = idOf('destPlaceId');
      const dest = keyOf(destId ? find(destId) : nearest(shipment.destination, 'destination'));

      let current: string | undefined;
      const currentId = idOf('currentPlaceId');
      if (currentId) current = keyOf(find(currentId));
      else {
        const behavior = resolver.stageById(shipment.stage)?.behavior;
        if (behavior === 'at_origin' && origin) current = origin;
        else if (behavior === 'at_destination' && dest) current = dest;
        else if (shipment.position) current = keyOf(nearest(shipment.position, 'any'));
      }

      if (origin) shipment.originSiteId = origin;
      if (dest) shipment.destSiteId = dest;
      if (current) shipment.currentSiteId = current;
    },
  };
}

/** Every place and the linker built over them, as of one state of the place models and one domain configuration. */
export interface PlaceLayer {
  domain: DomainConfig;
  /** Counts are zero here and must stay so: this list is shared. Copy a site before counting into it. */
  sites: Site[];
  linker: SiteLinker;
}

const layers = new WeakMap<Store, { stamp: string; layer: PlaceLayer }>();

/**
 * The places and their linker, kept until a place model, its records or the domain configuration change. Item
 * records come and go far more often than places do, so turning a changed item into a Shipment reads no place.
 */
export function placeLayer(store: Store): PlaceLayer {
  const domain = store.getDomain();
  const models = store.listModels().filter(isPlaceModel);
  const stamp = models.map((m) => `${m.id}:${store.revision(m.id)}`).join(',');
  const cached = layers.get(store);
  if (cached && cached.layer.domain === domain && cached.stamp === stamp) return cached.layer;
  const sites: Site[] = [];
  for (const model of models) {
    for (const stored of store.allRecords(model.id)) {
      const site = toSite(model, stored, domain);
      if (site) sites.push(site);
    }
  }
  const layer: PlaceLayer = { domain, sites, linker: createSiteLinker(sites, domain) };
  layers.set(store, { stamp, layer });
  return layer;
}

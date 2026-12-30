/**
 * Domain configuration — everything that makes the tracker generic.
 *
 * Nothing about "shipments", "ports", "lorries" or the seven journey stages is hard-coded any more:
 * the nouns, the stages an item moves through, the ways it travels, the kinds of place it starts,
 * stops and ends at, and what each of those looks like in 3D are all data, edited in the UI.
 * The built-in logistics set-up is just DEFAULT_DOMAIN.
 */
import type { Lineage, Row, Shipment } from './types.ts';

// ───────────── 3D appearance & uploaded assets ─────────────

/** Procedural low-poly shapes that ship with the app (no upload needed). */
export const BUILTIN_SHAPES = [
  'ship',
  'plane',
  'lorry',
  'train',
  'van',
  'factory',
  'port',
  'warehouse',
  'store',
  'office',
  'customs',
  'depot',
  'pin',
  'box',
] as const;
export type BuiltinShape = (typeof BUILTIN_SHAPES)[number];

/** An uploaded binary glTF (.glb) file. */
export interface Asset {
  id: string;
  name: string;
  /** Original file name. */
  fileName: string;
  sizeBytes: number;
  uploadedAt: string;
  /** Relative URL that serves the file: /api/assets/:id/file */
  url: string;
  /** Server-computed: where the asset is referenced (labels such as "Place type: Store"). */
  usedBy?: string[];
}

/** How something is drawn. An uploaded asset wins over the built-in shape when both are set and the asset exists. */
export interface Appearance {
  shape: BuiltinShape;
  assetId?: string;
  /** Multiplier on the normalised size (uploaded models are auto-fitted to a unit box first). Default 1. */
  scale?: number;
  /** Extra rotation around the vertical axis in degrees, for models that face the wrong way. Default 0. */
  rotationYDeg?: number;
  /** Vertical offset in normalised units, for models whose origin is not at their base. Default 0. */
  yOffset?: number;
}

// ───────────── Vocabulary ─────────────

export interface Terms {
  /** What is being traced: "Shipment", "Parcel", "Sample", "Vehicle", "Batch"… */
  item: string;
  items: string;
  /** What items move between: "Place", "Site", "Facility", "Node"… */
  place: string;
  places: string;
}

// ───────────── Stages ─────────────

/** Built-in animated scenes for the "Live scene" panel. 'auto' picks from the stage's behaviour; 'asset' shows the relevant uploaded model on a turntable. */
export const SCENE_KINDS = ['auto', 'loading', 'quayside', 'travel', 'inspection', 'delivery', 'arrived', 'asset'] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];

export interface StageDef {
  /** Stable id; this is the value pipelines write into the field with role `stage`. */
  id: string;
  label: string;
  /** Other raw values that should be read as this stage (case-insensitive), so source statuses need not be renamed in a pipeline. */
  aliases?: string[];
  color: string;
  /** Nominal progress along the journey when the item enters this stage, 0..1. Stages are ordered by this. */
  progress: number;
  /**
   * moving     the item is travelling: drawn as its transport mode's vehicle, positioned along the route
   * at_origin  the item is at its origin place        at_destination  at its destination place
   * at_place   stopped at an intermediate place (its last reported position / current place)
   */
  behavior: 'moving' | 'at_origin' | 'at_destination' | 'at_place';
  /** Overrides the transport mode's vehicle while in this stage (e.g. last mile is always a lorry). */
  appearance?: Appearance;
  scene: SceneKind;
  /** The journey is over; counted as completed. */
  terminal?: boolean;
  /** Counts as a problem state (shown in red, e.g. "Held", "Lost", "Returned"). */
  exception?: boolean;
}

// ───────────── Transport modes ─────────────

export interface ModeDef {
  /** Value pipelines write into the field with role `mode`. */
  id: string;
  label: string;
  aliases?: string[];
  color: string;
  /** How the route is drawn on the globe: hugging the surface or as a raised arc. */
  path: 'surface' | 'arc';
  appearance: Appearance;
}

// ───────────── Place types ─────────────

export const PLACE_ICONS = [
  'factory',
  'anchor',
  'warehouse',
  'store',
  'building',
  'shield-check',
  'truck',
  'plane',
  'train-front',
  'package',
  'map-pin',
  'home',
  'hospital',
  'flask-conical',
  'tractor',
  'fuel',
] as const;
export type PlaceIcon = (typeof PLACE_ICONS)[number];

export interface PlaceTypeDef {
  /** Value pipelines write into the field with role `placeType`. */
  id: string;
  label: string;
  plural: string;
  aliases?: string[];
  color: string;
  icon: PlaceIcon;
  /** What this kind of place can be for an item. */
  role: 'source' | 'destination' | 'both' | 'waypoint';
  appearance: Appearance;
}

// ───────────── The whole configuration ─────────────

export interface DomainConfig {
  terms: Terms;
  stages: StageDef[];
  modes: ModeDef[];
  placeTypes: PlaceTypeDef[];
  /** Stage / mode / place type used when a record's value is missing or matches nothing. */
  defaults: { stageId: string; modeId: string; placeTypeId: string };
  /** Items are linked to a place by id when the model provides one, otherwise to the nearest place within this distance. */
  linkRadiusKm: number;
  /** Per-place look overrides, keyed `${modelId}|${recordKey}` — e.g. one flagship store with its own model. */
  placeAppearance: Record<string, Appearance>;
  updatedAt: string;
}

export const DEFAULT_DOMAIN: DomainConfig = {
  terms: { item: 'Shipment', items: 'Shipments', place: 'Place', places: 'Places' },
  stages: [
    { id: 'origin', label: 'At origin', color: '#64748b', progress: 0, behavior: 'at_origin', scene: 'loading' },
    { id: 'origin_port', label: 'Origin port', color: '#2563eb', progress: 0.08, behavior: 'at_place', scene: 'quayside' },
    { id: 'in_transit', label: 'In transit', color: '#d97706', progress: 0.15, behavior: 'moving', scene: 'travel' },
    { id: 'dest_port', label: 'Destination port', color: '#2563eb', progress: 0.85, behavior: 'at_place', scene: 'quayside' },
    { id: 'customs', label: 'Customs', color: '#7c3aed', progress: 0.9, behavior: 'at_place', scene: 'inspection' },
    {
      id: 'last_mile',
      label: 'Last mile',
      color: '#d97706',
      progress: 0.94,
      behavior: 'moving',
      scene: 'delivery',
      appearance: { shape: 'lorry' },
    },
    { id: 'delivered', label: 'Delivered', color: '#059669', progress: 1, behavior: 'at_destination', scene: 'arrived', terminal: true },
  ],
  modes: [
    { id: 'sea', label: 'Sea', color: '#2563eb', path: 'surface', appearance: { shape: 'ship' } },
    { id: 'air', label: 'Air', color: '#7c3aed', path: 'arc', appearance: { shape: 'plane' } },
    { id: 'road', label: 'Road', color: '#d97706', path: 'surface', appearance: { shape: 'lorry' } },
    { id: 'rail', label: 'Rail', color: '#059669', path: 'surface', appearance: { shape: 'train' } },
  ],
  placeTypes: [
    { id: 'factory', label: 'Factory', plural: 'Factories', color: '#b45309', icon: 'factory', role: 'source', appearance: { shape: 'factory' } },
    { id: 'port', label: 'Port', plural: 'Ports', aliases: ['seaport', 'airport', 'terminal'], color: '#2563eb', icon: 'anchor', role: 'waypoint', appearance: { shape: 'port' } },
    { id: 'warehouse', label: 'Warehouse', plural: 'Warehouses', aliases: ['dc', 'distribution centre', 'distribution center'], color: '#0f766e', icon: 'warehouse', role: 'both', appearance: { shape: 'warehouse' } },
    { id: 'store', label: 'Store', plural: 'Stores', aliases: ['shop', 'retail'], color: '#be185d', icon: 'store', role: 'destination', appearance: { shape: 'store' } },
  ],
  defaults: { stageId: 'in_transit', modeId: 'sea', placeTypeId: 'warehouse' },
  linkRadiusKm: 30,
  placeAppearance: {},
  updatedAt: '1970-01-01T00:00:00.000Z',
};

// ───────────── Places as tracked entities ─────────────

/**
 * A model is a PLACE model when its fields carry these roles (ModelField.role accepts them alongside the item roles).
 * Required: placeId, placeLat, placeLng. Such a model is filled like any other — by pipelines, or by hand.
 */
export const PLACE_ROLES = ['placeId', 'placeName', 'placeType', 'placeLat', 'placeLng', 'placeCountry', 'placeAddress', 'placeCapacity', 'placeStatus'] as const;
export type PlaceRole = (typeof PLACE_ROLES)[number];
export const REQUIRED_PLACE_ROLES: PlaceRole[] = ['placeId', 'placeLat', 'placeLng'];

/** Extra item roles that link an item to places by id (optional — nearest-place matching is the fallback). */
export const ITEM_PLACE_LINK_ROLES = ['originPlaceId', 'destPlaceId', 'currentPlaceId'] as const;
export type ItemPlaceLinkRole = (typeof ITEM_PLACE_LINK_ROLES)[number];

export interface Site {
  /** Value of the placeId role. */
  id: string;
  modelId: string;
  recordKey: string;
  name: string;
  /** Resolved PlaceTypeDef id. */
  typeId: string;
  lat: number;
  lng: number;
  country?: string;
  address?: string;
  status?: string;
  capacity?: number;
  /** Resolved look: per-place override → place type appearance. */
  appearance: Appearance;
  /** Live counts of items by their relation to this place. */
  counts: { inbound: number; outbound: number; present: number; completed: number };
  updatedAt: string;
  record: Row;
}

export interface SiteDetail {
  site: Site;
  /** Items heading here (it is their destination and they have not arrived). */
  inbound: Shipment[];
  /** Items that started here and are still travelling. */
  outbound: Shipment[];
  /** Items currently at this place. */
  present: Shipment[];
  /** Items whose journey ended here (most recent first, capped). */
  completed: Shipment[];
  /** How this place record was produced. */
  lineage: Lineage[];
  history: { id: string; at: string; changes: Record<string, { from?: unknown; to: unknown }>; lineage: Lineage }[];
}

/**
 * REST (all under /api):
 * GET    /api/domain                         → DomainConfig
 * PUT    /api/domain          DomainConfig   → DomainConfig     (validated: unique ids, defaults exist, colours are #rrggbb, progress 0..1, at least one stage/mode/place type, referenced assets exist)
 * POST   /api/domain/reset                   → DomainConfig     (back to DEFAULT_DOMAIN; assets are kept)
 *
 * GET    /api/assets                         → Asset[]
 * POST   /api/assets?name=<display name>&fileName=<original>    body: raw bytes, Content-Type application/octet-stream → Asset
 *                                              (only binary glTF 2.0 .glb, max 25 MB, self-contained: no external URIs)
 * GET    /api/assets/:id/file                → the file, Content-Type model/gltf-binary
 * PUT    /api/assets/:id      { name }       → Asset
 * DELETE /api/assets/:id                     → { ok: true }     (409 listing where it is used)
 *
 * GET    /api/tracking/sites?modelId         → Site[]           (every place model when omitted)
 * GET    /api/tracking/sites/:modelId/:recordKey → SiteDetail
 *
 * POST   /api/models/:id/records  { data: Row }   → { key: string }   (manual upsert by the model's primary key; lineage is recorded as "Manual entry")
 * DELETE /api/models/:id/records/:recordKey       → { ok: true }
 *
 * Server-sent events gain: { type: 'sites'; sites: Site[] } (changed places) and { type: 'domain'; domain: DomainConfig }.
 * Shipment gains: originSiteId?, destSiteId?, currentSiteId? (each `${modelId}|${recordKey}` of a Site) and `stage` / `mode`
 * become the resolved StageDef.id / ModeDef.id (plain strings) instead of the fixed unions.
 */
export type DomainEvent = { type: 'sites'; sites: Site[] } | { type: 'domain'; domain: DomainConfig };

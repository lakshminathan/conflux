import type { CheckDraft, Connection, DataModel, ModelField, Pipeline, PipelineEdge, PipelineNode } from '@conflux/shared';
import type { Engine, Store } from './contracts.ts';

const SIM_CONFIG = { seed: 42, generations: 2 };
const SIM_NOTE = 'Simulated stand-in generated inside Conflux — no external system is contacted. Swap it for a real connection of the matching kind when you have one.';

const X = 280;
const Y = 130;
const at = (col: number, row: number) => ({ x: col * X, y: row * Y });

function edge(source: string, target: string, targetHandle?: 'left' | 'right'): PipelineEdge {
  return { id: `e-${source}-${target}${targetHandle ? `-${targetHandle}` : ''}`, source, target, targetHandle: targetHandle ?? null };
}

/** A destination mapping that passes a same-named upstream column straight through. */
const passthrough = (fields: ModelField[]) => fields.map((f) => ({ field: f.name, expression: f.name }));

const SHIPMENT_FIELDS: ModelField[] = [
  { name: 'tracking_id', type: 'string', required: true, role: 'trackingId', description: 'Carrier booking reference' },
  { name: 'po_number', type: 'string', description: 'Purchase order from the ERP' },
  { name: 'description', type: 'string', role: 'description' },
  { name: 'sku', type: 'string' },
  { name: 'supplier', type: 'string' },
  { name: 'consignee', type: 'string' },
  { name: 'incoterm', type: 'string' },
  { name: 'quantity', type: 'number', role: 'quantity' },
  { name: 'weight_kg', type: 'number', role: 'weightKg' },
  { name: 'mode', type: 'string', role: 'mode', description: 'sea, air, road or rail' },
  { name: 'carrier', type: 'string', role: 'carrier' },
  { name: 'vehicle_id', type: 'string', role: 'vehicleId', description: 'Vessel, flight, train or lorry currently carrying the goods' },
  { name: 'container_no', type: 'string' },
  { name: 'origin_name', type: 'string', role: 'originName' },
  { name: 'origin_country', type: 'string', role: 'originCountry' },
  { name: 'origin_lat', type: 'number', required: true, role: 'originLat' },
  { name: 'origin_lng', type: 'number', required: true, role: 'originLng' },
  { name: 'origin_place_id', type: 'string', role: 'originPlaceId', description: 'Site code of the factory in the place directory' },
  { name: 'origin_port', type: 'string', description: 'UN/LOCODE of the port of loading' },
  { name: 'origin_port_name', type: 'string' },
  { name: 'origin_port_lat', type: 'number' },
  { name: 'origin_port_lng', type: 'number' },
  { name: 'dest_name', type: 'string', role: 'destName' },
  { name: 'dest_country', type: 'string', role: 'destCountry' },
  { name: 'dest_lat', type: 'number', required: true, role: 'destLat' },
  { name: 'dest_lng', type: 'number', required: true, role: 'destLng' },
  { name: 'dest_place_id', type: 'string', role: 'destPlaceId', description: 'Site code of the delivery site in the place directory' },
  { name: 'dest_port', type: 'string', description: 'UN/LOCODE of the port of discharge' },
  { name: 'dest_port_name', type: 'string' },
  { name: 'dest_port_lat', type: 'number' },
  { name: 'dest_port_lng', type: 'number' },
  { name: 'international', type: 'boolean', description: 'Origin and destination countries differ' },
  { name: 'stage', type: 'string', role: 'stage' },
  { name: 'status', type: 'string', role: 'status' },
  { name: 'current_lat', type: 'number', role: 'currentLat' },
  { name: 'current_lng', type: 'number', role: 'currentLng' },
  { name: 'current_place_id', type: 'string', role: 'currentPlaceId', description: 'Site code of the port the goods are at, while they are at one' },
  { name: 'speed_kph', type: 'number', description: 'Speed of the vehicle currently carrying the goods' },
  { name: 'customs_status', type: 'string' },
  { name: 'customs_hold_reason', type: 'string' },
  { name: 'duty_amount', type: 'number' },
  { name: 'duty_currency', type: 'string' },
  { name: 'departed_at', type: 'datetime', role: 'departedAt' },
  { name: 'port_eta', type: 'datetime', description: 'Carrier ETA at the port of discharge' },
  { name: 'eta', type: 'datetime', role: 'eta', description: 'Requested delivery time at the consignee' },
];

const LANE_FIELDS: ModelField[] = [
  { name: 'origin_country', type: 'string', required: true },
  { name: 'dest_country', type: 'string', required: true },
  { name: 'mode', type: 'string', required: true },
  { name: 'lane', type: 'string', description: 'Readable lane name' },
  { name: 'shipments', type: 'number' },
  { name: 'total_weight_kg', type: 'number' },
  { name: 'avg_transit_days', type: 'number' },
];

/** The three fields that link a shipment to the place directory by id, and what fills them. */
const PLACE_LINK_FIELDS: { field: ModelField; expression: string }[] = [
  { field: SHIPMENT_FIELDS.find((f) => f.name === 'origin_place_id')!, expression: 'factory_site_code' },
  { field: SHIPMENT_FIELDS.find((f) => f.name === 'dest_place_id')!, expression: 'delivery_site_code' },
  // Needs `stage`, so it has to come after it in the map.
  { field: SHIPMENT_FIELDS.find((f) => f.name === 'current_place_id')!, expression: "if(stage == 'origin_port', pol, if(stage in ['dest_port', 'customs'], pod, null))" },
];
const linkExpression = (name: string) => PLACE_LINK_FIELDS.find((l) => l.field.name === name)!.expression;

const PLACE_FIELDS: ModelField[] = [
  { name: 'place_id', type: 'string', required: true, role: 'placeId', description: 'Site code; ports use their UN/LOCODE' },
  { name: 'name', type: 'string', role: 'placeName' },
  { name: 'type', type: 'string', role: 'placeType', description: 'factory, port, warehouse or store — the place types of the domain configuration' },
  { name: 'lat', type: 'number', required: true, role: 'placeLat' },
  { name: 'lng', type: 'number', required: true, role: 'placeLng' },
  { name: 'country', type: 'string', role: 'placeCountry' },
  { name: 'address', type: 'string', role: 'placeAddress' },
  { name: 'capacity', type: 'number', role: 'placeCapacity', description: 'TEU for sea ports, pallet positions elsewhere' },
  { name: 'status', type: 'string', role: 'placeStatus' },
];

/** The directory's own codes for a kind of site, normalised to the place-type ids of the default domain. */
const PLACE_TYPE_EXPR = "switch(site_kind, 'FCTY', 'factory', 'SEAPORT', 'port', 'AIRPORT', 'port', 'DC', 'warehouse', 'RETAIL', 'store', 'warehouse')";

const MODE_EXPR = "switch(transportMode, 'OCEAN', 'sea', 'AIR', 'air', 'TRUCK', 'road', 'RAIL', 'rail', 'sea')";

/**
 * Journey stage from the joined facts, most advanced evidence first: a delivery lorry outranks a customs
 * record, which outranks a position report from the main-leg vehicle, which outranks the pickup lorry.
 */
const STAGE_EXPR =
  "if(leg == 'DELIVERY', if(status == 'UNLOADED', 'delivered', 'last_mile'), " +
  "if(!isNull(STATUS), if(STATUS == 'LODGED', 'dest_port', 'customs'), " +
  "if(!isNull(nav_status), if(nav_status in ['MOORED', 'LANDED', 'STOPPED'], 'dest_port', 'in_transit'), " +
  "if(leg == 'PICKUP' && status == 'ARRIVED', 'origin_port', 'origin'))))";

/** Last known position with fallbacks, so an upsert never replaces a position with null. */
const currentCoord = (truck: string, vehicle: string, destPort: string, factory: string) =>
  `if(leg == 'DELIVERY', ${truck}, coalesce(${vehicle}, if(isNull(STATUS), null, ${destPort}), ${truck}, ${factory}))`;

const STATUS_EXPR =
  "switch(stage, " +
  "'origin', if(leg == 'PICKUP', 'Collected — on the road to ' + origin_port_name, 'Booked — awaiting collection'), " +
  "'origin_port', 'At ' + origin_port_name + ' — awaiting departure', " +
  "'in_transit', 'In transit to ' + dest_port_name, " +
  "'dest_port', 'Arrived at ' + dest_port_name, " +
  "'customs', switch(STATUS, 'HELD', 'Held by customs', 'INSPECTION', 'Customs inspection', 'Cleared — awaiting collection'), " +
  "'last_mile', 'Out for delivery to ' + delivery_city, " +
  "'Delivered')";

export const DEMO_TRACKING_PIPELINE = 'Global shipment tracking';
export const DEMO_LANE_PIPELINE = 'Lane summary';
export const DEMO_PLACE_PIPELINE = 'Place directory';
export const DEMO_PLACE_MODEL = 'Place';
export const DEMO_SITES_CONNECTION = 'Site directory (simulated master data)';
const DEMO_CHECKS_FLAG = 'demo_checks_seeded';
const DEMO_PLACES_FLAG = 'demo_places_seeded';

/**
 * The place half of the demo: a simulated site directory, the Place model whose records are the places on the
 * tracker, and the pipeline that fills it. `simConfig` has to be the one the shipment feeds use, so that the
 * site codes on orders and bookings exist in the directory.
 */
function createPlaceDirectory(store: Store, simConfig: Record<string, unknown>): { connection: Connection; model: DataModel; pipeline: Pipeline } {
  const connection = store.createConnection({
    name: DEMO_SITES_CONNECTION,
    kind: 'simulator',
    description: `Factories, ports, air hubs, warehouses and stores with their site codes, as a master-data system would list them. ${SIM_NOTE}`,
    config: { ...simConfig },
  });
  const model = store.createModel({
    name: DEMO_PLACE_MODEL,
    description:
      'Every place shipments start at, pass through and end at. Its fields carry the place roles, so each record appears on the tracker and shipments link to it by site code.',
    primaryKey: ['place_id'],
    fields: PLACE_FIELDS,
  });
  const nodes: PipelineNode[] = [
    { id: 'src-sites', kind: 'source', label: 'Site directory (master data)', position: at(0, 0), config: { connectionId: connection.id, options: { feed: 'sites' } } },
    {
      id: 'normalise-place',
      kind: 'map',
      label: 'Normalise to Place',
      position: at(1, 0),
      config: {
        mode: 'replace',
        fields: [
          { name: 'place_id', expression: 'site_code' },
          { name: 'name', expression: 'site_name' },
          { name: 'type', expression: PLACE_TYPE_EXPR },
          { name: 'lat', expression: 'geo.lat' },
          { name: 'lng', expression: 'geo.lon' },
          { name: 'country', expression: 'upper(iso_country)' },
          { name: 'address', expression: 'street_address' },
          { name: 'capacity', expression: 'coalesce(capacity_teu, capacity_pallets)' },
          { name: 'status', expression: 'lower(operating_status)' },
        ],
      },
    },
    { id: 'dest-place', kind: 'destination', label: 'Place', position: at(2, 0), config: { modelId: model.id, writeMode: 'upsert', mappings: passthrough(PLACE_FIELDS) } },
  ];
  const pipeline = store.createPipeline({
    name: DEMO_PLACE_PIPELINE,
    description: 'Reads the site directory, turns its site kinds into the configured place types and keeps the Place model up to date.',
    nodes,
    edges: [edge('src-sites', 'normalise-place'), edge('normalise-place', 'dest-place')],
    schedule: { mode: 'interval', intervalSec: 60 },
    enabled: true,
  });
  return { connection, model, pipeline };
}

/**
 * Adds the three place-link fields to the seeded Shipment model and their mappings to the seeded tracking pipeline.
 * Returns why nothing was changed when the pipeline is no longer recognisably the seeded one.
 */
function addPlaceLinks(store: Store, tracking: Pipeline): string | undefined {
  const node = (id: string) => tracking.nodes.find((n) => n.id === id);
  const feedOf = (id: string): unknown => {
    const n = node(id);
    if (n?.kind !== 'source') return undefined;
    return store.getConnection(n.config?.connectionId)?.kind === 'simulator' ? n.config.options?.feed : undefined;
  };
  if (feedOf('src-orders') !== 'purchase_orders' || feedOf('src-bookings') !== 'bookings') {
    return 'its order and booking sources no longer read the simulated feeds';
  }
  const map = node('normalise');
  const dest = node('dest-shipment');
  if (map?.kind !== 'map' || map.config?.mode !== 'replace' || !Array.isArray(map.config.fields)) return 'its "normalise" step was changed or removed';
  if (dest?.kind !== 'destination' || !Array.isArray(dest.config?.mappings)) return 'its Shipment destination was changed or removed';
  if (!tracking.edges.some((e) => e.source === 'normalise' && e.target === 'dest-shipment')) return 'its "normalise" step no longer feeds the destination';
  const stageAt = map.config.fields.findIndex((f) => f.name === 'stage');
  if (stageAt < 0) return 'its "normalise" step no longer computes a stage';
  const model = store.getModel(dest.config.modelId);
  if (!model) return 'its destination model is gone';
  if (!model.fields.some((f) => f.role === 'trackingId')) return 'its destination model is no longer trackable';

  const names = new Set(PLACE_LINK_FIELDS.map((l) => l.field.name));
  const roles = new Set(PLACE_LINK_FIELDS.map((l) => l.field.role));
  const taken =
    model.fields.some((f) => names.has(f.name) || (f.role !== undefined && roles.has(f.role))) ||
    map.config.fields.some((f) => names.has(f.name)) ||
    dest.config.mappings.some((m) => names.has(m.field));
  if (taken) return 'the model or the pipeline already has place-link fields';

  store.updateModel(model.id, {
    name: model.name,
    description: model.description,
    primaryKey: model.primaryKey,
    fields: [...model.fields, ...PLACE_LINK_FIELDS.map((l) => ({ ...l.field }))],
  });
  const mapFields = [...map.config.fields];
  const [origin, destination, current] = PLACE_LINK_FIELDS.map((l) => ({ name: l.field.name, expression: l.expression }));
  mapFields.splice(stageAt + 1, 0, current);
  mapFields.push(origin, destination);
  const nodes = tracking.nodes.map((n): PipelineNode => {
    if (n.id === 'normalise' && n.kind === 'map') return { ...n, config: { ...n.config, fields: mapFields } };
    if (n.id === 'dest-shipment' && n.kind === 'destination') {
      return { ...n, config: { ...n.config, mappings: [...n.config.mappings, ...PLACE_LINK_FIELDS.map((l) => ({ field: l.field.name, expression: l.field.name }))] } };
    }
    return n;
  });
  store.updatePipeline(tracking.id, {
    name: tracking.name,
    description: tracking.description,
    nodes,
    edges: tracking.edges,
    schedule: tracking.schedule,
    enabled: tracking.enabled,
  });
  return undefined;
}

/**
 * For databases created before places existed: when the seeded tracking pipeline is there and nothing place-like
 * is, add the site directory connection, the Place model and its pipeline, and link the seeded Shipment model to
 * it. Runs at most once per database (a meta flag records it) and never touches anything else.
 * Returns what it did, or null when there was nothing to do.
 */
export function seedDemoPlacesIfMissing(store: Store): { added: string[]; skipped?: string } | null {
  if (store.getMeta(DEMO_PLACES_FLAG) !== undefined) return null;
  const tracking = store.listPipelines().find((p) => p.name === DEMO_TRACKING_PIPELINE);
  if (!tracking) return null;
  const done = () => store.setMeta(DEMO_PLACES_FLAG, new Date().toISOString());
  const exists =
    store.listModels().some((m) => m.placeModel || m.name === DEMO_PLACE_MODEL) ||
    store.listPipelines().some((p) => p.name === DEMO_PLACE_PIPELINE) ||
    store.listConnections().some((c) => c.name === DEMO_SITES_CONNECTION);
  if (exists) {
    done();
    return null;
  }

  // The directory has to describe the same simulated world as the feeds the shipments come from.
  const orders = tracking.nodes.find((n) => n.id === 'src-orders');
  const feedConnection = orders?.kind === 'source' ? store.getConnection(orders.config?.connectionId, { unmasked: true }) : undefined;
  const simConfig = feedConnection?.kind === 'simulator' ? feedConnection.config : SIM_CONFIG;

  createPlaceDirectory(store, simConfig);
  const added = [`connection "${DEMO_SITES_CONNECTION}"`, `model "${DEMO_PLACE_MODEL}"`, `pipeline "${DEMO_PLACE_PIPELINE}"`];
  let skipped: string | undefined;
  try {
    skipped = addPlaceLinks(store, tracking);
  } catch (err) {
    skipped = err instanceof Error ? err.message : String(err);
  }
  if (!skipped) added.push('place-link fields on the Shipment model and their mappings in the tracking pipeline');
  done();
  return skipped ? { added, skipped: `The pipeline "${DEMO_TRACKING_PIPELINE}" was left as it is: ${skipped}. Shipments are linked to places by proximity instead.` } : { added };
}

/** Runs the place directory pipeline once if it has never run, so places exist before the first schedule tick. */
export async function primeDemoPlaces(store: Store, engine: Pick<Engine, 'run'>): Promise<void> {
  const pipeline = store.listPipelines().find((p) => p.name === DEMO_PLACE_PIPELINE);
  if (!pipeline || !pipeline.enabled || pipeline.lastRun) return;
  await engine.run(pipeline.id, 'schedule');
}

/**
 * Checks for the demo content, so alerting is alive out of the box. Looked up by the seeded names, because a
 * database created before checks existed has the demo pipelines but none of these. Returns how many were added.
 */
export function seedDemoChecks(store: Store): number {
  const tracking = store.listPipelines().find((p) => p.name === DEMO_TRACKING_PIPELINE);
  if (!tracking) return 0;
  const shipmentNode = tracking.nodes.find((n) => n.kind === 'destination');
  const shipment = shipmentNode?.kind === 'destination' ? store.getModel(shipmentNode.config.modelId) : undefined;
  const lanePipeline = store.listPipelines().find((p) => p.name === DEMO_LANE_PIPELINE);
  const has = (name: string) => shipment?.fields.some((f) => f.name === name) === true;

  const checks: CheckDraft[] = [
    {
      name: 'Shipment tracking pipeline is failing',
      description: 'Opens when the pipeline that feeds the tracker fails twice in a row.',
      severity: 'critical',
      enabled: true,
      spec: { kind: 'run_failure', pipelineId: tracking.id, consecutive: 2 },
    },
  ];
  if (shipment) {
    checks.push({
      name: 'Shipments are stale',
      description: 'The Shipment model is refreshed every few seconds; a minute without a write means the feed has stopped.',
      severity: 'warning',
      enabled: true,
      spec: { kind: 'freshness', modelId: shipment.id, maxAgeSec: 60 },
    });
    if (has('weight_kg')) {
      checks.push({
        name: 'Weight within plausible bounds',
        description: 'Gross weight of a shipment cannot be negative, and anything above 100 tonnes is almost certainly a unit or data-entry error.',
        severity: 'warning',
        enabled: true,
        spec: { kind: 'bounds', modelId: shipment.id, field: 'weight_kg', min: 0, max: 100000 },
      });
    }
    if (has('customs_status')) {
      checks.push({
        name: 'Customs holds',
        description: 'A shipment held by customs needs someone to act. The simulated customs feed holds some shipments, so this alert opens and resolves by itself in the demo.',
        severity: 'critical',
        enabled: true,
        spec: { kind: 'row_rule', modelId: shipment.id, expression: "customs_status != 'HELD'" },
      });
    }
    const essentials = ['tracking_id', 'current_lat', 'current_lng'].filter(has);
    if (essentials.length) {
      checks.push({
        name: 'Tracking essentials present',
        description: 'Every shipment needs its tracking id and a current position to appear on the globe.',
        severity: 'warning',
        enabled: true,
        spec: { kind: 'required', modelId: shipment.id, fields: essentials },
      });
    }
  }
  if (lanePipeline) {
    checks.push({
      name: 'Lane summary volume',
      description: 'Each run of the lane summary should deliver at least one lane.',
      severity: 'info',
      enabled: true,
      spec: { kind: 'volume', pipelineId: lanePipeline.id, minRows: 1 },
    });
  }
  checks.push({
    name: 'Sources reachable',
    description: 'Runs the connectivity test of every connection once a minute.',
    severity: 'warning',
    enabled: true,
    spec: { kind: 'connection', intervalSec: 60 },
  });

  for (const check of checks) store.createCheck(check);
  store.setMeta(DEMO_CHECKS_FLAG, new Date().toISOString());
  return checks.length;
}

/** For databases created before checks existed: add the demo checks once, if the demo content is still there. */
export function seedDemoChecksIfMissing(store: Store): number {
  if (store.getMeta(DEMO_CHECKS_FLAG) !== undefined || store.listChecks().length > 0) return 0;
  return seedDemoChecks(store);
}

export function seedDemo(store: Store): void {
  const sim = (name: string, description: string) => store.createConnection({ name, kind: 'simulator', description, config: { ...SIM_CONFIG } });

  const erp = sim('ERP purchase orders (simulated warehouse)', `Purchase-order table as an ERP or data warehouse would expose it. ${SIM_NOTE}`);
  const carrier = sim('Carrier bookings API (simulated)', `Transport bookings in the nested camelCase shape of a carrier REST API. ${SIM_NOTE}`);
  const ais = sim('Vessel AIS stream (simulated Kafka)', `Position reports for vessels, flights and linehaul vehicles, shaped like an AIS topic on Kafka. ${SIM_NOTE}`);
  const customs = sim('Customs declarations (simulated DB)', `Declaration status history in the UPPER_SNAKE style of a government database. ${SIM_NOTE}`);
  const fleet = sim('Fleet GPS (simulated stream)', `Lorry telemetry for pickup and delivery legs, shaped like a fleet-tracking stream. ${SIM_NOTE}`);

  const shipment = store.createModel({
    name: 'Shipment',
    description: 'One row per booked shipment, normalised from orders, carrier bookings, position streams, customs and fleet GPS. Drives the live tracker.',
    primaryKey: ['tracking_id'],
    fields: SHIPMENT_FIELDS,
  });

  const lane = store.createModel({
    name: 'Lane summary',
    description: 'Shipment count, weight and scheduled transit time per origin country, destination country and transport mode.',
    primaryKey: ['origin_country', 'dest_country', 'mode'],
    fields: LANE_FIELDS,
  });

  const trackingNodes: PipelineNode[] = [
    { id: 'src-orders', kind: 'source', label: 'Purchase orders (ERP)', position: at(0, 0), config: { connectionId: erp.id, options: { feed: 'purchase_orders' } } },
    { id: 'src-bookings', kind: 'source', label: 'Carrier bookings (API)', position: at(0, 1), config: { connectionId: carrier.id, options: { feed: 'bookings' } } },
    { id: 'src-positions', kind: 'source', label: 'Vessel positions (AIS stream)', position: at(0, 2), config: { connectionId: ais.id, options: { feed: 'vessel_positions' } } },
    { id: 'src-customs', kind: 'source', label: 'Customs events (DB)', position: at(0, 3), config: { connectionId: customs.id, options: { feed: 'customs_events' } } },
    { id: 'src-trucks', kind: 'source', label: 'Truck telemetry (fleet GPS)', position: at(0, 4), config: { connectionId: fleet.id, options: { feed: 'truck_telemetry' } } },

    { id: 'latest-position', kind: 'dedupe', label: 'Latest position per booking', position: at(1, 2), config: { keys: ['booking_ref'], keep: 'last', orderBy: 'ts' } },
    { id: 'latest-customs', kind: 'dedupe', label: 'Latest customs status', position: at(1, 3), config: { keys: ['BOOKING_REF'], keep: 'last', orderBy: 'EVENT_SEQ' } },
    { id: 'latest-truck', kind: 'dedupe', label: 'Latest truck report per job', position: at(1, 4), config: { keys: ['jobRef'], keep: 'last', orderBy: 'seq' } },

    { id: 'join-bookings', kind: 'join', label: 'Orders ⋈ bookings', position: at(1, 0.5), config: { type: 'inner', leftKey: 'po_number', rightKey: 'poNumber' } },
    { id: 'join-position', kind: 'join', label: '+ latest position', position: at(2, 1.25), config: { type: 'left', leftKey: 'bookingRef', rightKey: 'booking_ref' } },
    { id: 'join-customs', kind: 'join', label: '+ customs status', position: at(3, 2), config: { type: 'left', leftKey: 'bookingRef', rightKey: 'BOOKING_REF' } },
    { id: 'join-truck', kind: 'join', label: '+ truck telemetry', position: at(4, 2.75), config: { type: 'left', leftKey: 'bookingRef', rightKey: 'jobRef' } },

    {
      id: 'normalise',
      kind: 'map',
      label: 'Normalise to Shipment',
      position: at(5, 2.75),
      config: {
        mode: 'replace',
        // Order matters: later fields can see earlier ones, and the outputs named like inputs
        // (carrier, status, eta) are written after the last expression that needs the input.
        fields: [
          { name: 'tracking_id', expression: 'bookingRef' },
          { name: 'po_number', expression: 'po_number' },
          { name: 'description', expression: "toString(qty) + ' × ' + product_name" },
          { name: 'sku', expression: 'sku' },
          { name: 'supplier', expression: 'supplier_name' },
          { name: 'consignee', expression: 'consignee_name' },
          { name: 'incoterm', expression: 'incoterm' },
          { name: 'quantity', expression: 'qty' },
          { name: 'weight_kg', expression: 'gross_weight_kg' },
          { name: 'mode', expression: MODE_EXPR },
          { name: 'carrier', expression: 'carrier.name' },
          { name: 'container_no', expression: 'containerNo' },
          { name: 'origin_name', expression: 'factory_city' },
          { name: 'origin_country', expression: 'upper(supplier_country)' },
          { name: 'origin_lat', expression: 'factory_lat' },
          { name: 'origin_lng', expression: 'factory_lon' },
          { name: 'origin_place_id', expression: linkExpression('origin_place_id') },
          { name: 'origin_port', expression: 'pol' },
          { name: 'origin_port_name', expression: 'coalesce(portName(pol), pol)' },
          { name: 'origin_port_lat', expression: 'portLat(pol)' },
          { name: 'origin_port_lng', expression: 'portLng(pol)' },
          { name: 'dest_name', expression: 'delivery_city' },
          { name: 'dest_country', expression: 'upper(delivery_country)' },
          { name: 'dest_lat', expression: 'delivery_lat' },
          { name: 'dest_lng', expression: 'delivery_lon' },
          { name: 'dest_place_id', expression: linkExpression('dest_place_id') },
          { name: 'dest_port', expression: 'pod' },
          { name: 'dest_port_name', expression: 'coalesce(portName(pod), pod)' },
          { name: 'dest_port_lat', expression: 'portLat(pod)' },
          { name: 'dest_port_lng', expression: 'portLng(pod)' },
          { name: 'international', expression: 'origin_country != dest_country' },
          { name: 'stage', expression: STAGE_EXPR },
          { name: 'current_place_id', expression: linkExpression('current_place_id') },
          { name: 'current_lat', expression: currentCoord('gps.lat', 'lat', 'dest_port_lat', 'factory_lat') },
          { name: 'current_lng', expression: currentCoord('gps.lng', 'lon', 'dest_port_lng', 'factory_lon') },
          { name: 'vehicle_id', expression: "if(leg == 'DELIVERY', plate, coalesce(vessel.name, flightNo, serviceNo, plate))" },
          { name: 'speed_kph', expression: "round(if(leg == 'DELIVERY' || isNull(sog_knots), coalesce(speedKph, 0), sog_knots * 1.852), 1)" },
          { name: 'customs_status', expression: "coalesce(STATUS, if(international, 'PENDING', 'NOT_REQUIRED'))" },
          { name: 'customs_hold_reason', expression: 'HOLD_REASON' },
          { name: 'duty_amount', expression: 'DUTY_AMOUNT' },
          { name: 'duty_currency', expression: 'CURRENCY' },
          { name: 'departed_at', expression: "if(stage in ['origin', 'origin_port'], null, etd)" },
          { name: 'port_eta', expression: 'eta' },
          { name: 'eta', expression: 'requested_delivery_at' },
          { name: 'status', expression: STATUS_EXPR },
        ],
      },
    },
    {
      id: 'dest-shipment',
      kind: 'destination',
      label: 'Shipment',
      position: at(6, 2.75),
      config: { modelId: shipment.id, writeMode: 'upsert', mappings: passthrough(SHIPMENT_FIELDS) },
    },
  ];

  store.createPipeline({
    name: DEMO_TRACKING_PIPELINE,
    description:
      'Joins ERP purchase orders with carrier bookings, the latest vehicle position, the latest customs status and the latest lorry telemetry, then normalises everything into the Shipment model that powers the tracker.',
    nodes: trackingNodes,
    edges: [
      edge('src-orders', 'join-bookings', 'left'),
      edge('src-bookings', 'join-bookings', 'right'),
      edge('src-positions', 'latest-position'),
      edge('src-customs', 'latest-customs'),
      edge('src-trucks', 'latest-truck'),
      edge('join-bookings', 'join-position', 'left'),
      edge('latest-position', 'join-position', 'right'),
      edge('join-position', 'join-customs', 'left'),
      edge('latest-customs', 'join-customs', 'right'),
      edge('join-customs', 'join-truck', 'left'),
      edge('latest-truck', 'join-truck', 'right'),
      edge('join-truck', 'normalise'),
      edge('normalise', 'dest-shipment'),
    ],
    schedule: { mode: 'interval', intervalSec: 5 },
    enabled: true,
  });

  const laneNodes: PipelineNode[] = [
    { id: 'src-orders', kind: 'source', label: 'Purchase orders (ERP)', position: at(0, 0), config: { connectionId: erp.id, options: { feed: 'purchase_orders' } } },
    { id: 'src-bookings', kind: 'source', label: 'Carrier bookings (API)', position: at(0, 1), config: { connectionId: carrier.id, options: { feed: 'bookings' } } },
    { id: 'join-bookings', kind: 'join', label: 'Orders ⋈ bookings', position: at(1, 0.5), config: { type: 'inner', leftKey: 'po_number', rightKey: 'poNumber' } },
    {
      id: 'lane-facts',
      kind: 'map',
      label: 'Lane facts',
      position: at(2, 0.5),
      config: {
        mode: 'replace',
        fields: [
          { name: 'origin_country', expression: 'upper(supplier_country)' },
          { name: 'dest_country', expression: 'upper(delivery_country)' },
          { name: 'mode', expression: MODE_EXPR },
          { name: 'weight_kg', expression: 'toNumber(gross_weight_kg)' },
          { name: 'transit_days', expression: 'toNumber(transitDays)' },
        ],
      },
    },
    {
      id: 'by-lane',
      kind: 'aggregate',
      label: 'Group by lane and mode',
      position: at(3, 0.5),
      config: {
        groupBy: ['origin_country', 'dest_country', 'mode'],
        aggregations: [
          { name: 'shipments', fn: 'count' },
          { name: 'total_weight_kg', fn: 'sum', expression: 'weight_kg' },
          { name: 'avg_transit_days', fn: 'avg', expression: 'transit_days' },
        ],
      },
    },
    {
      id: 'dest-lane',
      kind: 'destination',
      label: 'Lane summary',
      position: at(4, 0.5),
      config: {
        modelId: lane.id,
        writeMode: 'upsert',
        mappings: [
          { field: 'origin_country', expression: 'origin_country' },
          { field: 'dest_country', expression: 'dest_country' },
          { field: 'mode', expression: 'mode' },
          { field: 'lane', expression: "coalesce(countryName(origin_country), origin_country) + ' → ' + coalesce(countryName(dest_country), dest_country)" },
          { field: 'shipments', expression: 'shipments' },
          { field: 'total_weight_kg', expression: 'round(total_weight_kg, 1)' },
          { field: 'avg_transit_days', expression: 'round(avg_transit_days, 1)' },
        ],
      },
    },
  ];

  store.createPipeline({
    name: DEMO_LANE_PIPELINE,
    description: 'Aggregates booked shipments per trade lane and transport mode — the same sources feeding a second, non-tracking model.',
    nodes: laneNodes,
    edges: [
      edge('src-orders', 'join-bookings', 'left'),
      edge('src-bookings', 'join-bookings', 'right'),
      edge('join-bookings', 'lane-facts'),
      edge('lane-facts', 'by-lane'),
      edge('by-lane', 'dest-lane'),
    ],
    schedule: { mode: 'interval', intervalSec: 30 },
    enabled: true,
  });

  createPlaceDirectory(store, SIM_CONFIG);
  store.setMeta(DEMO_PLACES_FLAG, new Date().toISOString());

  seedDemoChecks(store);
}

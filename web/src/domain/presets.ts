/**
 * Quick-start configurations for different worlds. Each one is a complete DomainConfig built only from what
 * ships with the app (built-in shapes, the icon set), so applying one never depends on an uploaded file.
 */
import { DEFAULT_DOMAIN, type DomainConfig, type PlaceIcon } from '@conflux/shared';

export interface Preset {
  id: string;
  name: string;
  /** One line: who this is for. */
  blurb: string;
  icon: PlaceIcon;
  config: DomainConfig;
}

const EPOCH = '1970-01-01T00:00:00.000Z';

const parcel: DomainConfig = {
  terms: { item: 'Parcel', items: 'Parcels', place: 'Site', places: 'Sites' },
  stages: [
    { id: 'registered', label: 'Registered', aliases: ['label created', 'manifested'], color: '#475569', progress: 0, behavior: 'at_origin', scene: 'loading' },
    { id: 'at_hub', label: 'Sorting at hub', aliases: ['sorting', 'hub scan'], color: '#1d4ed8', progress: 0.15, behavior: 'at_place', scene: 'inspection' },
    { id: 'linehaul', label: 'Line haul', aliases: ['in transit', 'departed hub'], color: '#b45309', progress: 0.25, behavior: 'moving', scene: 'travel' },
    { id: 'at_depot', label: 'At local depot', aliases: ['arrived depot'], color: '#1d4ed8', progress: 0.75, behavior: 'at_place', scene: 'loading' },
    { id: 'out_for_delivery', label: 'Out for delivery', aliases: ['on vehicle', 'ofd'], color: '#b45309', progress: 0.85, behavior: 'moving', scene: 'delivery', appearance: { shape: 'van' } },
    { id: 'delivered', label: 'Delivered', aliases: ['pod', 'collected'], color: '#047857', progress: 1, behavior: 'at_destination', scene: 'arrived', terminal: true },
    { id: 'failed_attempt', label: 'Delivery failed', aliases: ['not home', 'refused'], color: '#b91c1c', progress: 0.9, behavior: 'at_place', scene: 'auto', exception: true },
    { id: 'returned', label: 'Returned to sender', aliases: ['rts'], color: '#b91c1c', progress: 1, behavior: 'at_origin', scene: 'auto', terminal: true, exception: true },
  ],
  modes: [
    { id: 'van', label: 'Van', aliases: ['courier', 'car'], color: '#b45309', path: 'surface', appearance: { shape: 'van' } },
    { id: 'bike', label: 'Cargo bike', aliases: ['bicycle', 'e-bike', 'foot'], color: '#047857', path: 'surface', appearance: { shape: 'box', scale: 0.6 } },
    { id: 'lorry', label: 'Line-haul lorry', aliases: ['truck', 'trailer'], color: '#1d4ed8', path: 'surface', appearance: { shape: 'lorry' } },
    { id: 'air', label: 'Air freight', aliases: ['flight'], color: '#7c3aed', path: 'arc', appearance: { shape: 'plane' } },
  ],
  placeTypes: [
    { id: 'hub', label: 'Hub', plural: 'Hubs', aliases: ['sort centre', 'sort center', 'sortation'], color: '#1d4ed8', icon: 'warehouse', role: 'both', appearance: { shape: 'warehouse' } },
    { id: 'depot', label: 'Depot', plural: 'Depots', aliases: ['delivery station', 'branch'], color: '#0f766e', icon: 'truck', role: 'waypoint', appearance: { shape: 'depot' } },
    { id: 'locker', label: 'Locker', plural: 'Lockers', aliases: ['parcel locker', 'pickup point', 'pudo'], color: '#a21caf', icon: 'package', role: 'destination', appearance: { shape: 'box' } },
    { id: 'address', label: 'Address', plural: 'Addresses', aliases: ['home', 'recipient', 'door'], color: '#be185d', icon: 'home', role: 'destination', appearance: { shape: 'pin' } },
  ],
  defaults: { stageId: 'linehaul', modeId: 'van', placeTypeId: 'address' },
  linkRadiusKm: 2,
  placeAppearance: {},
  updatedAt: EPOCH,
};

const lab: DomainConfig = {
  terms: { item: 'Sample', items: 'Samples', place: 'Site', places: 'Sites' },
  stages: [
    { id: 'collected', label: 'Collected', aliases: ['drawn', 'taken', 'registered'], color: '#475569', progress: 0, behavior: 'at_origin', scene: 'loading' },
    { id: 'in_transit', label: 'In transit', aliases: ['picked up', 'with courier', 'shipped'], color: '#b45309', progress: 0.15, behavior: 'moving', scene: 'travel' },
    { id: 'received', label: 'Received', aliases: ['accessioned', 'arrived', 'checked in'], color: '#1d4ed8', progress: 0.7, behavior: 'at_destination', scene: 'inspection' },
    { id: 'analysed', label: 'Analysed', aliases: ['analyzed', 'tested', 'resulted'], color: '#7c3aed', progress: 0.85, behavior: 'at_destination', scene: 'inspection' },
    { id: 'reported', label: 'Reported', aliases: ['released', 'signed off', 'final'], color: '#047857', progress: 1, behavior: 'at_destination', scene: 'arrived', terminal: true },
    { id: 'rejected', label: 'Rejected', aliases: ['haemolysed', 'hemolyzed', 'insufficient', 'leaked', 'lost'], color: '#b91c1c', progress: 1, behavior: 'at_place', scene: 'auto', terminal: true, exception: true },
  ],
  modes: [
    { id: 'courier', label: 'Courier', aliases: ['van', 'car', 'driver'], color: '#b45309', path: 'surface', appearance: { shape: 'van' } },
    { id: 'cold_chain', label: 'Cold-chain lorry', aliases: ['refrigerated', 'reefer', 'frozen'], color: '#0369a1', path: 'surface', appearance: { shape: 'lorry' } },
    { id: 'air', label: 'Air', aliases: ['flight', 'drone'], color: '#7c3aed', path: 'arc', appearance: { shape: 'plane' } },
  ],
  placeTypes: [
    { id: 'clinic', label: 'Clinic', plural: 'Clinics', aliases: ['practice', 'hospital', 'ward', 'collection point'], color: '#be185d', icon: 'hospital', role: 'source', appearance: { shape: 'office' } },
    { id: 'courier', label: 'Courier point', plural: 'Courier points', aliases: ['drop box', 'pickup point', 'transfer'], color: '#b45309', icon: 'truck', role: 'waypoint', appearance: { shape: 'depot' } },
    { id: 'lab', label: 'Laboratory', plural: 'Laboratories', aliases: ['lab', 'reference lab', 'pathology'], color: '#7c3aed', icon: 'flask-conical', role: 'destination', appearance: { shape: 'factory' } },
  ],
  defaults: { stageId: 'in_transit', modeId: 'courier', placeTypeId: 'clinic' },
  linkRadiusKm: 5,
  placeAppearance: {},
  updatedAt: EPOCH,
};

const food: DomainConfig = {
  terms: { item: 'Batch', items: 'Batches', place: 'Facility', places: 'Facilities' },
  stages: [
    { id: 'harvested', label: 'Harvested', aliases: ['picked', 'caught', 'collected', 'at farm'], color: '#4d7c0f', progress: 0, behavior: 'at_origin', scene: 'loading' },
    { id: 'processing', label: 'Processing', aliases: ['at processor', 'packing', 'packed'], color: '#7c3aed', progress: 0.25, behavior: 'at_place', scene: 'inspection' },
    { id: 'cold_storage', label: 'In cold storage', aliases: ['stored', 'chilled', 'frozen'], color: '#0369a1', progress: 0.45, behavior: 'at_place', scene: 'loading' },
    { id: 'distribution', label: 'In distribution', aliases: ['in transit', 'dispatched', 'shipped'], color: '#b45309', progress: 0.55, behavior: 'moving', scene: 'travel' },
    { id: 'on_shelf', label: 'At retailer', aliases: ['received', 'delivered', 'on shelf'], color: '#047857', progress: 1, behavior: 'at_destination', scene: 'arrived', terminal: true },
    { id: 'recalled', label: 'Recalled', aliases: ['recall', 'withdrawn', 'quarantined'], color: '#b91c1c', progress: 1, behavior: 'at_place', scene: 'inspection', terminal: true, exception: true },
  ],
  modes: [
    { id: 'reefer', label: 'Refrigerated lorry', aliases: ['reefer', 'chilled', 'road'], color: '#0369a1', path: 'surface', appearance: { shape: 'lorry' } },
    { id: 'van', label: 'Van', aliases: ['local'], color: '#b45309', path: 'surface', appearance: { shape: 'van' } },
    { id: 'sea', label: 'Sea container', aliases: ['vessel', 'ocean'], color: '#1d4ed8', path: 'surface', appearance: { shape: 'ship' } },
    { id: 'rail', label: 'Rail', aliases: ['train'], color: '#047857', path: 'surface', appearance: { shape: 'train' } },
  ],
  placeTypes: [
    { id: 'farm', label: 'Farm', plural: 'Farms', aliases: ['grower', 'orchard', 'fishery', 'producer'], color: '#4d7c0f', icon: 'tractor', role: 'source', appearance: { shape: 'depot' } },
    { id: 'processor', label: 'Processor', plural: 'Processors', aliases: ['packhouse', 'plant', 'abattoir', 'mill'], color: '#7c3aed', icon: 'factory', role: 'waypoint', appearance: { shape: 'factory' } },
    { id: 'cold_store', label: 'Cold store', plural: 'Cold stores', aliases: ['cold storage', 'dc', 'distribution centre', 'distribution center'], color: '#0369a1', icon: 'warehouse', role: 'both', appearance: { shape: 'warehouse' } },
    { id: 'retailer', label: 'Retailer', plural: 'Retailers', aliases: ['store', 'shop', 'supermarket', 'restaurant'], color: '#be185d', icon: 'store', role: 'destination', appearance: { shape: 'store' } },
  ],
  defaults: { stageId: 'distribution', modeId: 'reefer', placeTypeId: 'cold_store' },
  linkRadiusKm: 15,
  placeAppearance: {},
  updatedAt: EPOCH,
};

const fleet: DomainConfig = {
  terms: { item: 'Vehicle', items: 'Vehicles', place: 'Site', places: 'Sites' },
  stages: [
    { id: 'at_depot', label: 'At depot', aliases: ['parked', 'idle', 'available'], color: '#475569', progress: 0, behavior: 'at_origin', scene: 'loading' },
    { id: 'en_route', label: 'En route', aliases: ['dispatched', 'driving', 'on the way'], color: '#b45309', progress: 0.1, behavior: 'moving', scene: 'travel' },
    { id: 'on_site', label: 'On site', aliases: ['arrived', 'working', 'on job'], color: '#1d4ed8', progress: 0.9, behavior: 'at_destination', scene: 'delivery' },
    { id: 'job_done', label: 'Job done', aliases: ['completed', 'closed', 'finished'], color: '#047857', progress: 1, behavior: 'at_destination', scene: 'arrived', terminal: true },
    { id: 'in_workshop', label: 'In workshop', aliases: ['maintenance', 'service', 'repair'], color: '#7c3aed', progress: 0.5, behavior: 'at_place', scene: 'inspection', exception: true },
    { id: 'breakdown', label: 'Breakdown', aliases: ['fault', 'stranded', 'accident'], color: '#b91c1c', progress: 0.5, behavior: 'at_place', scene: 'auto', exception: true },
  ],
  modes: [
    { id: 'van', label: 'Service van', aliases: ['car', 'light'], color: '#b45309', path: 'surface', appearance: { shape: 'van' } },
    { id: 'lorry', label: 'Lorry', aliases: ['truck', 'hgv', 'heavy'], color: '#1d4ed8', path: 'surface', appearance: { shape: 'lorry' } },
    { id: 'rail', label: 'Rail vehicle', aliases: ['train', 'tram'], color: '#047857', path: 'surface', appearance: { shape: 'train' } },
  ],
  placeTypes: [
    { id: 'depot', label: 'Depot', plural: 'Depots', aliases: ['yard', 'garage', 'base'], color: '#0f766e', icon: 'truck', role: 'source', appearance: { shape: 'depot' } },
    { id: 'customer_site', label: 'Customer site', plural: 'Customer sites', aliases: ['customer', 'job site', 'client'], color: '#be185d', icon: 'building', role: 'destination', appearance: { shape: 'office' } },
    { id: 'workshop', label: 'Workshop', plural: 'Workshops', aliases: ['service centre', 'service center', 'repair shop'], color: '#7c3aed', icon: 'fuel', role: 'waypoint', appearance: { shape: 'factory' } },
  ],
  defaults: { stageId: 'en_route', modeId: 'van', placeTypeId: 'customer_site' },
  linkRadiusKm: 1,
  placeAppearance: {},
  updatedAt: EPOCH,
};

export const PRESETS: Preset[] = [
  { id: 'logistics', name: 'Logistics', blurb: 'Shipments from factories through ports and warehouses to stores. The built-in set-up.', icon: 'anchor', config: DEFAULT_DOMAIN },
  { id: 'parcel', name: 'Parcel delivery', blurb: 'Parcels through hubs and depots to lockers and addresses, by van, bike or line haul.', icon: 'package', config: parcel },
  { id: 'lab', name: 'Lab samples', blurb: 'Samples from clinics via couriers to laboratories: collected, received, analysed, reported.', icon: 'flask-conical', config: lab },
  { id: 'food', name: 'Food supply chain', blurb: 'Batches from farm to processor, cold store and retailer, with a "Recalled" exception.', icon: 'tractor', config: food },
  { id: 'fleet', name: 'Fleet / vehicles', blurb: 'Vehicles moving between depots, customer sites and workshops.', icon: 'truck', config: fleet },
];

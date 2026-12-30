/**
 * Deterministic global-trade simulation. Every value is a pure function of
 * (seed, wall-clock time), so the feeds agree with each other and nothing
 * is lost when the server restarts.
 */
import { PORTS, bearingDeg, greatCircle, haversineKm, normalizeLng } from '@conflux/shared';
import type { GeoPoint, Row } from '@conflux/shared';
import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { clampLimit, num, runTest, str } from './util.ts';

export const FEEDS = ['purchase_orders', 'bookings', 'vessel_positions', 'customs_events', 'truck_telemetry', 'sites'] as const;
export type Feed = (typeof FEEDS)[number];

export const TICK_MS = 2000;
/** A stream read replays at most this many ticks; older ones are skipped. */
const MAX_REPLAY_TICKS = 8;
const FIRST_READ_TICKS = 3;

// Journey phases as fractions of one cycle.
const BOOKED = 0.03;
const PICKUP_START = 0.06;
const PICKUP_ARRIVE = 0.16;
const DEPART = 0.2;
const ARRIVE = 0.68;
const DELIVER_ARRIVE = 0.92;
const UNLOAD = 0.94;
/**
 * Hand-overs between vehicles overlap slightly: the outgoing vehicle keeps reporting for a moment after the
 * next one has started, so a consumer reading the feeds a few milliseconds apart never sees a shipment with no
 * reporting vehicle at all.
 */
const OVERLAP = 0.012;

type Mode = 'OCEAN' | 'AIR' | 'TRUCK' | 'RAIL';

interface Site {
  country: string;
  city: string;
  lat: number;
  lng: number;
  port: string;
  airport?: string;
  suppliers: string[];
  goods: [sku: string, name: string, unitKg: number][];
}

interface Dest {
  country: string;
  city: string;
  lat: number;
  lng: number;
  port: string;
  airport?: string;
  consignee: string;
  currency: string;
}

const SITES: Site[] = [
  { country: 'CN', city: 'Suzhou', lat: 31.3, lng: 120.58, port: 'CNSHA', suppliers: ['Suzhou Hengtai Electronics Co.', 'Jiangsu Brightway Appliances'], goods: [['EL-4410', 'Wireless earbuds', 0.12], ['EL-2207', 'Air fryer 5L', 5.4]] },
  { country: 'VN', city: 'Thu Dau Mot', lat: 10.98, lng: 106.65, port: 'VNSGN', suppliers: ['Binh Duong Footwear JSC'], goods: [['FW-1180', 'Running shoes', 0.9], ['FW-1302', 'Leather boots', 1.6]] },
  { country: 'IN', city: 'Pune', lat: 18.52, lng: 73.86, port: 'INNSA', suppliers: ['Deccan Auto Components Pvt Ltd'], goods: [['AP-7731', 'Brake disc set', 14.5], ['AP-7012', 'Alternator', 6.2]] },
  { country: 'BD', city: 'Gazipur', lat: 24.0, lng: 90.42, port: 'BDCGP', suppliers: ['Meghna Knit Composite Ltd'], goods: [['AP-0931', 'Cotton T-shirts (carton of 48)', 9.5], ['AP-0944', 'Denim jeans (carton of 24)', 16.0]] },
  { country: 'DE', city: 'Stuttgart', lat: 48.78, lng: 9.18, port: 'DEHAM', airport: 'DEFRA', suppliers: ['Neckar Präzisionstechnik GmbH'], goods: [['MC-5520', 'CNC spindle unit', 86.0], ['MC-5108', 'Hydraulic valve block', 22.0]] },
  { country: 'IT', city: 'Bologna', lat: 44.49, lng: 11.34, port: 'ITGOA', suppliers: ['Emilia Packaging Machinery S.p.A.'], goods: [['FD-3310', 'Espresso machine', 11.0], ['FD-3525', 'Ceramic tiles (pallet)', 780.0]] },
  { country: 'TR', city: 'Bursa', lat: 40.19, lng: 29.06, port: 'TRIST', suppliers: ['Uludağ Tekstil A.Ş.'], goods: [['TX-2040', 'Cotton towels (bale)', 32.0], ['TX-2217', 'Upholstery fabric roll', 41.0]] },
  { country: 'BR', city: 'Campinas', lat: -22.91, lng: -47.06, port: 'BRSSZ', suppliers: ['Paulista Café Exportadora Ltda'], goods: [['CF-0110', 'Green coffee (60 kg bag)', 60.5], ['CF-0420', 'Orange juice concentrate (drum)', 265.0]] },
  { country: 'MX', city: 'Puebla', lat: 19.04, lng: -98.2, port: 'MXVER', suppliers: ['Industrias Automotrices de Puebla S.A.'], goods: [['AP-8805', 'Wiring harness', 3.8], ['AP-8850', 'Seat frame assembly', 18.0]] },
  { country: 'JP', city: 'Nagoya', lat: 35.18, lng: 136.91, port: 'JPNGO', suppliers: ['Chubu Seimitsu K.K.'], goods: [['RB-6001', 'Industrial robot arm', 240.0], ['RB-6120', 'Servo motor', 7.5]] },
  { country: 'KR', city: 'Ulsan', lat: 35.54, lng: 129.31, port: 'KRPUS', airport: 'KRICN', suppliers: ['Hanbit Display Co., Ltd.'], goods: [['EL-9015', 'OLED panel 55"', 13.0], ['EL-9200', 'Lithium battery module', 28.0]] },
  { country: 'ID', city: 'Bandung', lat: -6.92, lng: 107.61, port: 'IDJKT', suppliers: ['PT Priangan Garmindo'], goods: [['FN-4401', 'Rattan chair', 6.5], ['AP-1150', 'Outdoor jackets (carton of 20)', 14.0]] },
  { country: 'TH', city: 'Rayong', lat: 12.68, lng: 101.28, port: 'THLCH', suppliers: ['Siam Eastern Polymers Co., Ltd.'], goods: [['PL-3300', 'Polypropylene resin (25 kg bag)', 25.2], ['AP-7400', 'Pickup tailgate assembly', 31.0]] },
  { country: 'ZA', city: 'Pietermaritzburg', lat: -29.6, lng: 30.38, port: 'ZADUR', suppliers: ['Midlands Citrus Growers (Pty) Ltd'], goods: [['FR-0210', 'Oranges (15 kg carton)', 15.6], ['FR-0355', 'Macadamia nuts (carton)', 11.3]] },
  { country: 'CN', city: 'Dongguan', lat: 23.02, lng: 113.75, port: 'CNSZX', suppliers: ['Dongguan Lianfa Toys Ltd', 'Pearl River Smart Devices'], goods: [['TY-5501', 'Building blocks set', 1.1], ['EL-4720', 'Smart speaker', 0.95]] },
  { country: 'CN', city: 'Ningbo', lat: 29.87, lng: 121.54, port: 'CNNGB', suppliers: ['Ningbo Yongjia Hardware Co.'], goods: [['HW-2090', 'Cordless drill kit', 3.4], ['HW-2311', 'Garden hose reel', 5.9]] },
  { country: 'VN', city: 'Hai Duong', lat: 20.94, lng: 106.33, port: 'VNHPH', suppliers: ['Red River Electronics Assembly Co.'], goods: [['EL-3008', 'Laser printer', 9.8], ['EL-3150', 'Wi-Fi router', 0.6]] },
  { country: 'IN', city: 'Chennai', lat: 13.08, lng: 80.27, port: 'INMAA', suppliers: ['Coromandel Leather Exports'], goods: [['LT-6600', 'Leather handbags (carton of 12)', 10.5], ['PH-1020', 'Generic tablets (case)', 8.0]] },
  { country: 'MX', city: 'Guadalajara', lat: 20.67, lng: -103.35, port: 'MXZLO', suppliers: ['Electrónica Jalisco S. de R.L.'], goods: [['EL-7701', 'Flat-screen TV 50"', 12.5], ['FD-2200', 'Tequila (case of 12)', 16.5]] },
  { country: 'JP', city: 'Yokohama', lat: 35.44, lng: 139.64, port: 'JPYOK', suppliers: ['Kanagawa Optical Works'], goods: [['OP-1400', 'Camera lens 24-70mm', 0.9], ['OP-1555', 'Microscope objective set', 2.3]] },
];

const DESTS: Dest[] = [
  { country: 'GB', city: 'Birmingham', lat: 52.48, lng: -1.9, port: 'GBFXT', airport: 'GBLHR', consignee: 'Albion Home Retail Ltd', currency: 'GBP' },
  { country: 'US', city: 'Phoenix', lat: 33.45, lng: -112.07, port: 'USLAX', airport: 'USCHI', consignee: 'Sonoran Outfitters Inc.', currency: 'USD' },
  { country: 'NL', city: 'Utrecht', lat: 52.09, lng: 5.12, port: 'NLRTM', airport: 'NLAMS', consignee: 'Lage Landen Distributie B.V.', currency: 'EUR' },
  { country: 'AE', city: 'Dubai', lat: 25.2, lng: 55.27, port: 'AEJEA', airport: 'AEDXB', consignee: 'Gulf Horizon Trading LLC', currency: 'AED' },
  { country: 'AU', city: 'Canberra', lat: -35.28, lng: 149.13, port: 'AUSYD', consignee: 'Southern Cross Wholesale Pty Ltd', currency: 'AUD' },
  { country: 'GB', city: 'London', lat: 51.51, lng: -0.13, port: 'GBLGP', airport: 'GBLHR', consignee: 'Thames & Co. Department Stores', currency: 'GBP' },
  { country: 'US', city: 'Philadelphia', lat: 39.95, lng: -75.17, port: 'USNYC', airport: 'USCHI', consignee: 'Keystone Supply Group', currency: 'USD' },
  { country: 'NL', city: 'Eindhoven', lat: 51.44, lng: 5.48, port: 'NLRTM', airport: 'NLAMS', consignee: 'Brabant Tech Parts B.V.', currency: 'EUR' },
  { country: 'AE', city: 'Abu Dhabi', lat: 24.45, lng: 54.38, port: 'AEJEA', airport: 'AEDXB', consignee: 'Al Noor General Stores', currency: 'AED' },
  { country: 'AU', city: 'Ballarat', lat: -37.56, lng: 143.85, port: 'AUMEL', consignee: 'Goldfields Hardware Co-op', currency: 'AUD' },
  { country: 'GB', city: 'Bristol', lat: 51.45, lng: -2.59, port: 'GBSOU', airport: 'GBLHR', consignee: 'Severn Valley Imports Ltd', currency: 'GBP' },
  { country: 'US', city: 'Atlanta', lat: 33.75, lng: -84.39, port: 'USSAV', airport: 'USMEM', consignee: 'Peachtree Home & Garden', currency: 'USD' },
  { country: 'US', city: 'Dallas', lat: 32.78, lng: -96.8, port: 'USHOU', airport: 'USMEM', consignee: 'Lone Star Distribution Co.', currency: 'USD' },
  { country: 'AU', city: 'Toowoomba', lat: -27.56, lng: 151.95, port: 'AUBNE', consignee: 'Darling Downs Traders', currency: 'AUD' },
];

/** Road shipments that never leave the country: [origin site, destination]. */
const DOMESTIC: [Site, Dest][] = [
  [
    { country: 'GB', city: 'Norwich', lat: 52.63, lng: 1.3, port: 'GBFXT', suppliers: ['East Anglia Foods Ltd'], goods: [['FD-9001', 'Crisps (carton of 48)', 2.4]] },
    { country: 'GB', city: 'Bournemouth', lat: 50.72, lng: -1.88, port: 'GBSOU', consignee: 'South Coast Grocers Ltd', currency: 'GBP' },
  ],
  [
    { country: 'US', city: 'Riverside', lat: 33.95, lng: -117.4, port: 'USLAX', suppliers: ['Inland Empire Furniture Mfg.'], goods: [['FN-7010', 'Office chair', 14.0]] },
    { country: 'US', city: 'Newark', lat: 40.74, lng: -74.17, port: 'USNYC', consignee: 'Hudson Workspace Supply', currency: 'USD' },
  ],
  [
    { country: 'US', city: 'Austin', lat: 30.27, lng: -97.74, port: 'USHOU', suppliers: ['Hill Country Solar Inc.'], goods: [['EN-4400', 'Solar panel 400W', 21.5]] },
    { country: 'US', city: 'Jacksonville', lat: 30.33, lng: -81.66, port: 'USSAV', consignee: 'First Coast Energy Installers', currency: 'USD' },
  ],
  [
    { country: 'NL', city: 'Groningen', lat: 53.22, lng: 6.57, port: 'NLAMS', suppliers: ['Noorderzuivel Coöperatie'], goods: [['FD-5100', 'Gouda cheese wheel', 12.0]] },
    { country: 'NL', city: 'Breda', lat: 51.59, lng: 4.78, port: 'NLRTM', consignee: 'Zuid Versmarkt B.V.', currency: 'EUR' },
  ],
  [
    { country: 'AU', city: 'Geelong', lat: -38.15, lng: 144.36, port: 'AUMEL', suppliers: ['Barwon Wool Mills Pty Ltd'], goods: [['TX-8800', 'Merino wool bale', 178.0]] },
    { country: 'AU', city: 'Wollongong', lat: -34.42, lng: 150.89, port: 'AUSYD', consignee: 'Illawarra Textiles Pty Ltd', currency: 'AUD' },
  ],
  [
    { country: 'DE', city: 'Munich', lat: 48.14, lng: 11.58, port: 'DEFRA', suppliers: ['Isar Brauereibedarf GmbH'], goods: [['FD-6600', 'Brewing kettle 500L', 310.0]] },
    { country: 'DE', city: 'Lübeck', lat: 53.87, lng: 10.69, port: 'DEHAM', consignee: 'Hanse Getränke Logistik GmbH', currency: 'EUR' },
  ],
];

const OCEAN_CARRIERS = [
  { scac: 'NSLU', name: 'Northstar Line' },
  { scac: 'PCFC', name: 'Pacifica Container Lines' },
  { scac: 'MRDN', name: 'Meridian Ocean Carriers' },
  { scac: 'BLHZ', name: 'Blue Horizon Shipping' },
  { scac: 'ATLX', name: 'Atlas Maritime Express' },
  { scac: 'ORNT', name: 'Orient Bridge Lines' },
];
const AIR_CARRIERS = [
  { scac: 'SKF', name: 'Skyfreight Cargo' },
  { scac: 'PLR', name: 'Polar Arc Air Cargo' },
  { scac: 'ZNT', name: 'Zenith Air Logistics' },
];
const ROAD_CARRIERS = [
  { scac: 'RDLK', name: 'Roadlink Haulage' },
  { scac: 'CTLH', name: 'Continental Linehaul' },
  { scac: 'TRXP', name: 'TransAxis Express' },
];
const RAIL_CARRIER = { scac: 'ERSL', name: 'Eurasia Rail Link' };
const VESSEL_NAMES = [
  'Northern Lark', 'Coral Meridian', 'Amber Strait', 'Pacific Heron', 'Atlas Venture', 'Silver Monsoon', 'Blue Kestrel', 'Jade Horizon',
  'Orion Trader', 'Baltic Ember', 'Southern Wren', 'Ivory Tide', 'Crimson Gull', 'Polar Finch', 'Golden Isthmus', 'Emerald Sound',
  'Cobalt Pioneer', 'Harbour Swift', 'Saffron Bay', 'Iron Albatross', 'Lunar Passage', 'Opal Current', 'Teal Navigator', 'Granite Cape',
  'Scarlet Petrel', 'Azure Gannet', 'Copper Reef', 'Willow Sound', 'Onyx Mariner', 'Solstice Arrow', 'Pearl Estuary', 'Cedar Voyager',
  'Violet Shoal', 'Garnet Wave', 'Juniper Crest', 'Marble Fjord', 'Quartz Runner', 'Topaz Delta', 'Russet Sky', 'Indigo Channel',
];
const DRIVERS = [
  'A. Okafor', 'M. Kowalski', 'S. Patel', 'J. Hernández', 'L. Nguyen', 'D. Murphy', 'R. Yamamoto', 'T. van Dijk', 'K. Mensah', 'P. Rossi',
  'H. Schmidt', 'C. Silva', 'N. Rahman', 'E. Johansson', 'B. Thompson', 'G. Demir', 'W. Chen', 'F. Al-Sayed', 'I. Petrov', 'O. Williams',
];
const INCOTERMS = ['FOB', 'CIF', 'DAP', 'EXW', 'FCA', 'DDP'];
const HOLD_REASONS = ['Document discrepancy', 'Random X-ray selection', 'Tariff classification query', 'Missing certificate of origin', 'Valuation check'];

/** Stable code of a location in the site directory, e.g. FCTY-CN-SUZHOU, DC-GB-BIRMINGHAM, RTL-US-PHOENIX. */
function siteCode(prefix: string, country: string, city: string): string {
  const slug = city
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');
  return `${prefix}-${country}-${slug}`;
}

const ALL_DESTS: Dest[] = [...DESTS, ...DOMESTIC.map(([, dest]) => dest)];

/** Roughly every third delivery destination is a shop; the others are distribution centres. */
function isRetail(dest: Dest): boolean {
  return ALL_DESTS.indexOf(dest) % 3 === 1;
}

export const factorySiteCode = (site: Site): string => siteCode('FCTY', site.country, site.city);
export const deliverySiteCode = (dest: Dest): string => siteCode(isRetail(dest) ? 'RTL' : 'DC', dest.country, dest.city);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h ^= p >>> 0;
    h = Math.imul(h, 0x01000193);
    h ^= h >>> 13;
  }
  return h >>> 0;
}

const pick = <T>(list: T[], r: number): T => list[Math.min(list.length - 1, Math.floor(r * list.length))];
const round = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;
const iso = (ms: number): string => new Date(ms).toISOString();

function portPoint(code: string): GeoPoint {
  const p = PORTS[code];
  if (!p) throw new Error(`Simulator: unknown port code ${code}`);
  return { lat: p.lat, lng: p.lng };
}

interface Slot {
  n: number;
  origin: Site;
  dest: Dest;
  mode: Mode;
  international: boolean;
  pol: string;
  pod: string;
  carrier: { scac: string; name: string };
  vesselName: string | null;
  imo: string | null;
  vehicleId: string;
  flightNo: string | null;
  serviceNo: string | null;
  containerNo: string | null;
  sku: string;
  product: string;
  unitKg: number;
  supplier: string;
  incoterm: string;
  transitDays: number;
  cruiseKnots: number;
  cycleMs: number;
  offsetMs: number;
  pickupRoute: GeoPoint[];
  mainRoute: GeoPoint[];
  deliveryRoute: GeoPoint[];
}

function buildSlot(n: number, origin: Site, dest: Dest, mode: Mode, rng: () => number): Slot {
  const pol = mode === 'AIR' ? (origin.airport ?? origin.port) : origin.port;
  const pod = mode === 'AIR' ? (dest.airport ?? dest.port) : dest.port;
  const a = portPoint(pol);
  const b = portPoint(pod);
  const km = haversineKm(a, b);
  const goods = pick(origin.goods, rng());
  let carrier: Slot['carrier'];
  let cruiseKnots: number;
  let transitDays: number;
  let cycleSec: number;
  if (mode === 'OCEAN') {
    carrier = pick(OCEAN_CARRIERS, rng());
    cruiseKnots = 15 + rng() * 6;
    // Sea lanes are longer than the great circle; 1.25 is a typical routing factor.
    transitDays = Math.max(2, Math.round((km * 1.25) / (cruiseKnots * 1.852 * 24)) + 2);
    cycleSec = 450 + rng() * 150;
  } else if (mode === 'AIR') {
    carrier = pick(AIR_CARRIERS, rng());
    cruiseKnots = 455 + rng() * 40;
    transitDays = km > 6000 ? 2 : 1;
    cycleSec = 360 + rng() * 60;
  } else if (mode === 'RAIL') {
    carrier = RAIL_CARRIER;
    cruiseKnots = 38 + rng() * 6;
    transitDays = Math.max(2, Math.round((km * 1.3) / 700));
    cycleSec = 480 + rng() * 60;
  } else {
    carrier = pick(ROAD_CARRIERS, rng());
    cruiseKnots = 40 + rng() * 6;
    transitDays = Math.max(1, Math.round((km * 1.3) / 650));
    cycleSec = 360 + rng() * 90;
  }
  const serial = 1000 + n * 37 + Math.floor(rng() * 30);
  const imo = mode === 'OCEAN' ? `IMO9${String(300000 + n * 1237 + Math.floor(rng() * 1000)).padStart(6, '0')}` : null;
  const flightNo = mode === 'AIR' ? `${carrier.scac}${serial}` : null;
  const serviceNo = mode === 'RAIL' ? `${carrier.scac}-R${serial}` : mode === 'TRUCK' ? `${carrier.scac}-L${serial}` : null;
  const cycleMs = Math.round(cycleSec * 1000);
  return {
    n,
    origin,
    dest,
    mode,
    international: origin.country !== dest.country,
    pol,
    pod,
    carrier,
    vesselName: mode === 'OCEAN' ? `MV ${VESSEL_NAMES[(n - 1) % VESSEL_NAMES.length]}` : null,
    imo,
    vehicleId: imo ?? flightNo ?? serviceNo ?? `VEH-${serial}`,
    flightNo,
    serviceNo,
    containerNo: mode === 'AIR' ? null : `${carrier.scac.slice(0, 3)}U${String(1000000 + n * 104729 + Math.floor(rng() * 9000)).slice(0, 7)}`,
    sku: goods[0],
    product: goods[1],
    unitKg: goods[2],
    supplier: pick(origin.suppliers, rng()),
    incoterm: pick(INCOTERMS, rng()),
    transitDays,
    cruiseKnots,
    cycleMs,
    offsetMs: Math.floor(rng() * cycleMs),
    pickupRoute: greatCircle({ lat: origin.lat, lng: origin.lng }, a, 24),
    mainRoute: greatCircle(a, b, 256),
    deliveryRoute: greatCircle(b, { lat: dest.lat, lng: dest.lng }, 24),
  };
}

const rosters = new Map<number, Slot[]>();

/** The fixed cast of shipments for a seed: 44 international (35 sea, 7 air, 1 rail, 1 road) + 6 domestic road. */
export function roster(seed: number): Slot[] {
  const cached = rosters.get(seed);
  if (cached) return cached;
  const rng = mulberry32(mix(seed, 0xc0ffee));
  const slots: Slot[] = [];
  const international = 44;
  for (let i = 0; i < international; i++) {
    let origin = SITES[i % SITES.length];
    let dest = DESTS[(i * 3 + Math.floor(rng() * DESTS.length)) % DESTS.length];
    let mode: Mode = i % 6 === 4 ? 'AIR' : 'OCEAN';
    if (i === international - 3) {
      origin = SITES[0];
      dest = DESTS[7];
      mode = 'RAIL';
    } else if (i === international - 2) {
      origin = SITES[6];
      dest = DESTS[2];
      mode = 'TRUCK';
    }
    slots.push(buildSlot(slots.length + 1, origin, dest, mode, rng));
  }
  for (const [origin, dest] of DOMESTIC) slots.push(buildSlot(slots.length + 1, origin, dest, 'TRUCK', rng));
  rosters.set(seed, slots);
  return slots;
}

interface CustomsStep {
  at: number;
  status: 'LODGED' | 'HELD' | 'INSPECTION' | 'CLEARED';
}

interface Journey {
  slot: Slot;
  gen: number;
  /** 0..1 position within the cycle. */
  u: number;
  t0: number;
  poNumber: string;
  bookingRef: string;
  qty: number;
  customs: CustomsStep[];
  holdReason: string | null;
  dutyAmount: number;
  /** Fraction at which the delivery truck leaves the destination port. */
  release: number;
  pickupTruck: Truck;
  deliveryTruck: Truck;
}

interface Truck {
  truckId: string;
  plate: string;
  driver: string;
}

function truckFor(seed: number, slot: Slot, gen: number, leg: number): Truck {
  const r = mulberry32(mix(seed, slot.n, gen, 0x7 + leg));
  const id = 100 + Math.floor(r() * 900);
  const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const L = () => letters[Math.floor(r() * letters.length)];
  const country = leg === 0 ? slot.origin.country : slot.dest.country;
  return {
    truckId: `TRK-${country}-${id}`,
    plate: `${L()}${L()}${String(10 + Math.floor(r() * 90))} ${L()}${L()}${L()}`,
    driver: pick(DRIVERS, r()),
  };
}

function journeyAt(seed: number, generations: number, slot: Slot, tMs: number): Journey {
  const shifted = tMs + slot.offsetMs;
  const gen = Math.floor(shifted / slot.cycleMs);
  const u = (shifted - gen * slot.cycleMs) / slot.cycleMs;
  const t0 = gen * slot.cycleMs - slot.offsetMs;
  // With a bounded number of generations identifiers are reused, which keeps an upserted destination from growing forever.
  const label = generations > 0 ? String((gen % generations) + 1) : gen.toString(36).toUpperCase();
  const r = mulberry32(mix(seed, slot.n, gen));
  const qty = slot.unitKg > 100 ? 2 + Math.floor(r() * 18) : 40 + Math.floor(r() * 46) * 20;
  const roll = r();
  let customs: CustomsStep[] = [];
  let release = ARRIVE + 0.03;
  let holdReason: string | null = null;
  if (slot.international) {
    if (roll < 0.17) {
      customs = [
        { at: ARRIVE, status: 'LODGED' },
        { at: 0.705, status: 'HELD' },
        { at: 0.8, status: 'INSPECTION' },
        { at: 0.85, status: 'CLEARED' },
      ];
      release = 0.86;
      holdReason = pick(HOLD_REASONS, r());
    } else if (roll < 0.4) {
      customs = [
        { at: ARRIVE, status: 'LODGED' },
        { at: 0.71, status: 'INSPECTION' },
        { at: 0.755, status: 'CLEARED' },
      ];
      release = 0.765;
    } else {
      customs = [
        { at: ARRIVE, status: 'LODGED' },
        { at: 0.73, status: 'CLEARED' },
      ];
      release = 0.74;
    }
  }
  const value = qty * slot.unitKg * (6 + r() * 30);
  return {
    slot,
    gen,
    u,
    t0,
    poNumber: `PO-${46000 + slot.n}-${label}`,
    bookingRef: `${slot.carrier.scac}-${String(slot.n).padStart(3, '0')}-${label}`,
    qty,
    customs,
    holdReason,
    dutyAmount: round(value * (0.02 + r() * 0.1), 2),
    release,
    pickupTruck: truckFor(seed, slot, gen, 0),
    deliveryTruck: truckFor(seed, slot, gen, 1),
  };
}

const at = (j: Journey, frac: number): number => Math.round(j.t0 + frac * j.slot.cycleMs);

function along(route: GeoPoint[], f: number): GeoPoint {
  const x = Math.min(1, Math.max(0, f)) * (route.length - 1);
  const i = Math.min(route.length - 2, Math.floor(x));
  const k = x - i;
  const a = route[i];
  const b = route[i + 1];
  return { lat: round(a.lat + (b.lat - a.lat) * k, 5), lng: round(normalizeLng(a.lng + (b.lng - a.lng) * k), 5) };
}

function heading(route: GeoPoint[], f: number): number {
  const a = along(route, Math.min(f, 0.995));
  const b = along(route, Math.min(f, 0.995) + 0.005);
  return Math.round(bearingDeg(a, b)) % 360;
}

/** Small deterministic wobble in [-1, 1] so speeds are not perfectly flat. */
function wobble(slot: Slot, tick: number): number {
  return mulberry32(mix(slot.n, tick))() * 2 - 1;
}

const MOVING: Record<Mode, string> = { OCEAN: 'UNDER_WAY', AIR: 'AIRBORNE', TRUCK: 'MOVING', RAIL: 'MOVING' };
const STOPPED: Record<Mode, string> = { OCEAN: 'MOORED', AIR: 'LANDED', TRUCK: 'STOPPED', RAIL: 'STOPPED' };

function orderRow(j: Journey): Row {
  const { slot } = j;
  return {
    po_number: j.poNumber,
    sku: slot.sku,
    product_name: slot.product,
    qty: j.qty,
    gross_weight_kg: round(j.qty * slot.unitKg * 1.06, 1),
    supplier_name: slot.supplier,
    supplier_country: slot.origin.country,
    factory_city: slot.origin.city,
    factory_lat: slot.origin.lat,
    factory_lon: slot.origin.lng,
    consignee_name: slot.dest.consignee,
    delivery_city: slot.dest.city,
    delivery_country: slot.dest.country,
    delivery_lat: slot.dest.lat,
    delivery_lon: slot.dest.lng,
    incoterm: slot.incoterm,
    factory_site_code: factorySiteCode(slot.origin),
    delivery_site_code: deliverySiteCode(slot.dest),
    created_at: iso(at(j, 0)),
    requested_delivery_at: iso(at(j, DELIVER_ARRIVE)),
  };
}

function bookingRow(j: Journey): Row | null {
  if (j.u < BOOKED) return null;
  const { slot } = j;
  return {
    bookingRef: j.bookingRef,
    poNumber: j.poNumber,
    carrier: { scac: slot.carrier.scac, name: slot.carrier.name },
    transportMode: slot.mode,
    vessel: slot.mode === 'OCEAN' ? { name: slot.vesselName, imo: slot.imo } : null,
    flightNo: slot.flightNo,
    serviceNo: slot.serviceNo,
    pol: slot.pol,
    pod: slot.pod,
    etd: iso(at(j, DEPART)),
    eta: iso(at(j, ARRIVE)),
    transitDays: slot.transitDays,
    containerNo: slot.containerNo,
    originSiteCode: factorySiteCode(slot.origin),
    deliverySiteCode: deliverySiteCode(slot.dest),
    bookedAt: iso(at(j, BOOKED)),
  };
}

function vesselRow(j: Journey, tickMs: number): Row | null {
  if (j.u < DEPART || j.u >= j.release + OVERLAP) return null;
  const { slot } = j;
  const tick = Math.floor(tickMs / TICK_MS);
  const moving = j.u < ARRIVE;
  const f = moving ? (j.u - DEPART) / (ARRIVE - DEPART) : 1;
  const pos = along(slot.mainRoute, f);
  return {
    msg_id: `${slot.vehicleId}-${tick}`,
    ts: tickMs,
    imo: slot.imo,
    vehicle_id: slot.vehicleId,
    vehicle_type: slot.mode === 'OCEAN' ? 'VESSEL' : slot.mode === 'AIR' ? 'AIRCRAFT' : slot.mode === 'RAIL' ? 'TRAIN' : 'TRUCK',
    booking_ref: j.bookingRef,
    lat: pos.lat,
    lon: pos.lng,
    sog_knots: moving ? round(slot.cruiseKnots * (1 + 0.04 * wobble(slot, tick)), 1) : 0,
    heading: heading(slot.mainRoute, f),
    nav_status: moving ? MOVING[slot.mode] : STOPPED[slot.mode],
  };
}

function truckRows(j: Journey, tickMs: number): Row[] {
  const { slot, u } = j;
  const tick = Math.floor(tickMs / TICK_MS);
  const rows: Row[] = [];
  const make = (truck: Truck, leg: 'PICKUP' | 'DELIVERY', pos: GeoPoint, status: string): Row => ({
    truckId: truck.truckId,
    plate: truck.plate,
    driver: truck.driver,
    jobRef: j.bookingRef,
    leg,
    gps: { lat: pos.lat, lng: pos.lng },
    speedKph: status === 'EN_ROUTE' ? round(64 + 9 * wobble(slot, tick + 7), 1) : 0,
    status,
    seq: tick,
    recordedAt: iso(tickMs),
  });
  if (u >= PICKUP_START && u < DEPART + OVERLAP) {
    const moving = u < PICKUP_ARRIVE;
    const f = moving ? (u - PICKUP_START) / (PICKUP_ARRIVE - PICKUP_START) : 1;
    rows.push(make(j.pickupTruck, 'PICKUP', along(slot.pickupRoute, f), moving ? 'EN_ROUTE' : 'ARRIVED'));
  }
  if (u >= j.release) {
    const moving = u < DELIVER_ARRIVE;
    const f = moving ? (u - j.release) / (DELIVER_ARRIVE - j.release) : 1;
    rows.push(make(j.deliveryTruck, 'DELIVERY', along(slot.deliveryRoute, f), moving ? 'EN_ROUTE' : u < UNLOAD ? 'ARRIVED' : 'UNLOADED'));
  }
  return rows;
}

function customsRows(j: Journey): Row[] {
  const { slot } = j;
  const rows: Row[] = [];
  j.customs.forEach((step, i) => {
    if (j.u < step.at) return;
    rows.push({
      DECLARATION_ID: `${slot.dest.country}${new Date(at(j, ARRIVE)).getUTCFullYear()}-${String(700000 + slot.n * 911 + (j.gen % 89)).padStart(7, '0')}`,
      EVENT_SEQ: i + 1,
      BOOKING_REF: j.bookingRef,
      STATUS: step.status,
      PORT_CODE: slot.pod,
      DUTY_AMOUNT: j.dutyAmount,
      CURRENCY: slot.dest.currency,
      HOLD_REASON: step.status === 'HELD' || (step.status === 'INSPECTION' && j.holdReason) ? j.holdReason : null,
      UPDATED_AT: iso(at(j, step.at)),
    });
  });
  return rows;
}

const STREET_NAMES = ['Industrial Road', 'Harbour Way', 'Logistics Avenue', 'Commerce Street', 'Station Road', 'Canal Street', 'Market Lane', 'Enterprise Drive'];
const SITE_STATUSES = ['OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'LIMITED', 'OPEN', 'CONGESTED'];

/**
 * The site directory as a master-data system would hold it: every factory, every sea port and air hub the
 * simulated shipments pass through, and every delivery site. It does not change with time.
 */
function siteRows(seed: number): Row[] {
  const slots = roster(seed);
  const rows = new Map<string, Row>();
  const add = (code: string, row: Row) => {
    if (rows.has(code)) return;
    const r = mulberry32(mix(seed, 0x51e5, ...[...code].map((c) => c.charCodeAt(0))));
    rows.set(code, {
      site_code: code,
      ...row,
      street_address: row.street_address ?? `${1 + Math.floor(r() * 240)} ${pick(STREET_NAMES, r())}, ${String(row.site_city)}`,
      capacity_teu: row.site_kind === 'SEAPORT' ? 200000 + Math.floor(r() * 180) * 50000 : null,
      capacity_pallets:
        row.site_kind === 'SEAPORT' ? null : row.site_kind === 'RETAIL' ? 40 + Math.floor(r() * 30) * 10 : row.site_kind === 'AIRPORT' ? 2000 + Math.floor(r() * 60) * 100 : 1500 + Math.floor(r() * 90) * 250,
      operating_status: pick(SITE_STATUSES, r()),
    });
  };
  for (const slot of slots) {
    const { origin, dest } = slot;
    add(factorySiteCode(origin), {
      site_name: `${origin.suppliers[0]} — ${origin.city} plant`,
      site_kind: 'FCTY',
      site_city: origin.city,
      iso_country: origin.country,
      geo: { lat: origin.lat, lon: origin.lng },
    });
    for (const code of [slot.pol, slot.pod]) {
      const port = PORTS[code];
      if (!port) continue;
      add(code, {
        site_name: port.kind === 'air' ? `${port.name} air cargo hub` : `Port of ${port.name}`,
        site_kind: port.kind === 'air' ? 'AIRPORT' : 'SEAPORT',
        site_city: port.name,
        iso_country: port.country,
        geo: { lat: port.lat, lon: port.lng },
        street_address: port.kind === 'air' ? `Cargo terminal, ${port.name}` : `Container terminal, ${port.name}`,
      });
    }
    const retail = isRetail(dest);
    add(deliverySiteCode(dest), {
      site_name: retail ? `${dest.consignee} — ${dest.city} store` : `${dest.consignee} — ${dest.city} distribution centre`,
      site_kind: retail ? 'RETAIL' : 'DC',
      site_city: dest.city,
      iso_country: dest.country,
      geo: { lat: dest.lat, lon: dest.lng },
    });
  }
  return [...rows.values()];
}

interface SimConfig {
  seed: number;
  generations: number;
}

function simConfig(config: Record<string, unknown>): SimConfig {
  return {
    seed: Math.floor(num(config.seed, 42)),
    generations: Math.max(0, Math.min(50, Math.floor(num(config.generations, 2)))),
  };
}

/** Full current state of a batch-style feed at one instant. */
export function snapshot(config: Record<string, unknown>, feed: Feed, nowMs: number): Row[] {
  const { seed, generations } = simConfig(config);
  // Batch feeds are evaluated on the same tick grid as the streams so one pipeline run sees one consistent world.
  const t = Math.floor(nowMs / TICK_MS) * TICK_MS;
  if (feed === 'sites') return siteRows(seed);
  const rows: Row[] = [];
  for (const slot of roster(seed)) {
    const j = journeyAt(seed, generations, slot, t);
    if (feed === 'purchase_orders') rows.push(orderRow(j));
    else if (feed === 'bookings') {
      const b = bookingRow(j);
      if (b) rows.push(b);
    } else if (feed === 'customs_events') rows.push(...customsRows(j));
    else if (feed === 'vessel_positions') {
      const v = vesselRow(j, t);
      if (v) rows.push(v);
    } else rows.push(...truckRows(j, t));
  }
  return rows;
}

/**
 * Stream read: every tick after the cursor, oldest first. The newest tick is always included, even when the
 * cursor is already there, so each read carries the latest event of every active vehicle.
 */
function readStream(config: Record<string, unknown>, feed: 'vessel_positions' | 'truck_telemetry', ctx: SourceReadContext, nowMs: number): SourceReadResult {
  const { seed, generations } = simConfig(config);
  const slots = roster(seed);
  const nowTick = Math.floor(nowMs / TICK_MS);
  const cursorMs = typeof ctx.cursor === 'string' ? Date.parse(ctx.cursor) : typeof ctx.cursor === 'number' ? ctx.cursor : NaN;
  const cursorTick = Number.isFinite(cursorMs) ? Math.floor(cursorMs / TICK_MS) : undefined;
  let from = cursorTick === undefined ? nowTick - FIRST_READ_TICKS + 1 : Math.max(cursorTick + 1, nowTick - MAX_REPLAY_TICKS + 1);
  if (from > nowTick) from = nowTick;

  const limit = clampLimit(ctx.limit);
  const perTick: Row[][] = [];
  for (let tick = nowTick; tick >= from; tick--) {
    const t = tick * TICK_MS;
    const rows: Row[] = [];
    for (const slot of slots) {
      const j = journeyAt(seed, generations, slot, t);
      if (feed === 'vessel_positions') {
        const v = vesselRow(j, t);
        if (v) rows.push(v);
      } else rows.push(...truckRows(j, t));
    }
    // When the limit is tight the newest ticks win; the latest one is never dropped.
    if (perTick.length > 0 && perTick.reduce((n, r) => n + r.length, 0) + rows.length > limit) break;
    perTick.push(rows);
  }
  const rows = perTick.reverse().flat();
  return ctx.preview ? { rows } : { rows, cursor: iso(nowTick * TICK_MS) };
}

const FEED_OPTIONS: { value: Feed; label: string }[] = [
  { value: 'purchase_orders', label: 'purchase_orders — ERP table (snake_case)' },
  { value: 'bookings', label: 'bookings — carrier API (camelCase, nested)' },
  { value: 'vessel_positions', label: 'vessel_positions — AIS-style position stream' },
  { value: 'customs_events', label: 'customs_events — customs database (UPPER_SNAKE)' },
  { value: 'truck_telemetry', label: 'truck_telemetry — fleet GPS stream' },
  { value: 'sites', label: 'sites — site directory / master data (factories, ports, warehouses, stores)' },
];

export const simulator: Connector = {
  spec: {
    kind: 'simulator',
    label: 'Trade simulator (demo data)',
    description:
      'A built-in, deterministic simulation of global shipments exposed as six feeds that imitate an ERP table, a carrier API, an AIS position stream, a customs database, a fleet GPS stream and a site directory. No external system is contacted.',
    category: 'demo',
    mode: 'stream',
    connectionFields: [
      {
        key: 'seed',
        label: 'Seed',
        type: 'number',
        default: 42,
        help: 'Connections with the same seed describe the same simulated world, so their feeds join up. Change it to get a different cast of shipments.',
      },
      {
        key: 'generations',
        label: 'Identifier generations',
        type: 'number',
        default: 2,
        help: 'Each simulated shipment restarts with a new PO and booking number after delivery. Identifiers repeat after this many journeys, which keeps an upserted destination at a steady size. 0 = never reuse (records accumulate forever).',
      },
    ],
    sourceFields: [
      {
        key: 'feed',
        label: 'Feed',
        type: 'select',
        required: true,
        default: 'purchase_orders',
        options: FEED_OPTIONS,
        help:
          'purchase_orders, bookings, customs_events and sites return their full current state on every read (customs_events holds one row per status change; ' +
          'sites lists every factory, port, air hub, warehouse and store the shipments touch, with the site codes the orders and bookings refer to). ' +
          'vessel_positions and truck_telemetry are streams: a read returns the position reports since the previous read (at most the last 16 seconds) and always includes the newest report of every active vehicle, so a pipeline that keeps only the latest report per shipment gets a complete picture on every run.',
      },
    ],
  },

  test: (config) =>
    runTest('Simulator', async () => {
      const { seed } = simConfig(config);
      const slots = roster(seed);
      const countries = new Set(slots.map((s) => s.origin.country));
      const moving = snapshot(config, 'vessel_positions', Date.now()).length;
      return `Simulation running (seed ${seed}): ${slots.length} shipments from ${countries.size} countries, ${moving} vehicles reporting positions right now. No external system is contacted.`;
    }),

  async read(ctx) {
    const feed = str(ctx.options.feed, 'purchase_orders') as Feed;
    if (!FEEDS.includes(feed)) throw new Error(`Simulator: unknown feed "${feed}" (expected one of ${FEEDS.join(', ')})`);
    const now = Date.now();
    if (feed === 'vessel_positions' || feed === 'truck_telemetry') return readStream(ctx.config, feed, ctx, now);
    return { rows: snapshot(ctx.config, feed, now).slice(0, clampLimit(ctx.limit)) };
  },
};

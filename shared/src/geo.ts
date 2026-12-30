import type { GeoPoint } from './types.ts';

export interface CountryInfo {
  name: string;
  lat: number;
  lng: number;
}

export interface PortInfo {
  name: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  lat: number;
  lng: number;
  kind: 'sea' | 'air';
}

const c = (name: string, lat: number, lng: number): CountryInfo => ({ name, lat, lng });

/** Country centroids keyed by ISO 3166-1 alpha-2. */
export const COUNTRIES: Record<string, CountryInfo> = {
  // North & Central America, Caribbean
  US: c('United States', 39.8, -98.6),
  CA: c('Canada', 56.1, -106.3),
  MX: c('Mexico', 23.6, -102.5),
  GT: c('Guatemala', 15.8, -90.2),
  BZ: c('Belize', 17.2, -88.5),
  HN: c('Honduras', 15.2, -86.2),
  SV: c('El Salvador', 13.8, -88.9),
  NI: c('Nicaragua', 12.9, -85.2),
  CR: c('Costa Rica', 9.7, -83.8),
  PA: c('Panama', 8.5, -80.8),
  CU: c('Cuba', 21.5, -77.8),
  DO: c('Dominican Republic', 18.7, -70.2),
  HT: c('Haiti', 19.0, -72.3),
  JM: c('Jamaica', 18.1, -77.3),
  TT: c('Trinidad and Tobago', 10.7, -61.2),
  BS: c('Bahamas', 25.0, -77.4),
  PR: c('Puerto Rico', 18.2, -66.5),
  // South America
  CO: c('Colombia', 4.6, -74.3),
  VE: c('Venezuela', 6.4, -66.6),
  EC: c('Ecuador', -1.8, -78.2),
  PE: c('Peru', -9.2, -75.0),
  BR: c('Brazil', -14.2, -51.9),
  BO: c('Bolivia', -16.3, -63.6),
  PY: c('Paraguay', -23.4, -58.4),
  UY: c('Uruguay', -32.5, -55.8),
  AR: c('Argentina', -38.4, -63.6),
  CL: c('Chile', -35.7, -71.5),
  GY: c('Guyana', 4.9, -58.9),
  SR: c('Suriname', 3.9, -56.0),
  // Europe
  GB: c('United Kingdom', 54.0, -2.0),
  IE: c('Ireland', 53.4, -8.2),
  FR: c('France', 46.2, 2.2),
  ES: c('Spain', 40.5, -3.7),
  PT: c('Portugal', 39.4, -8.2),
  DE: c('Germany', 51.2, 10.5),
  NL: c('Netherlands', 52.1, 5.3),
  BE: c('Belgium', 50.5, 4.5),
  LU: c('Luxembourg', 49.8, 6.1),
  CH: c('Switzerland', 46.8, 8.2),
  AT: c('Austria', 47.5, 14.6),
  IT: c('Italy', 41.9, 12.6),
  MT: c('Malta', 35.9, 14.4),
  GR: c('Greece', 39.1, 21.8),
  CY: c('Cyprus', 35.1, 33.4),
  DK: c('Denmark', 56.3, 9.5),
  NO: c('Norway', 60.5, 8.5),
  SE: c('Sweden', 60.1, 18.6),
  FI: c('Finland', 61.9, 25.7),
  IS: c('Iceland', 65.0, -19.0),
  EE: c('Estonia', 58.6, 25.0),
  LV: c('Latvia', 56.9, 24.6),
  LT: c('Lithuania', 55.2, 23.9),
  PL: c('Poland', 51.9, 19.1),
  CZ: c('Czechia', 49.8, 15.5),
  SK: c('Slovakia', 48.7, 19.7),
  HU: c('Hungary', 47.2, 19.5),
  SI: c('Slovenia', 46.2, 15.0),
  HR: c('Croatia', 45.1, 15.2),
  BA: c('Bosnia and Herzegovina', 43.9, 17.7),
  RS: c('Serbia', 44.0, 21.0),
  ME: c('Montenegro', 42.7, 19.4),
  MK: c('North Macedonia', 41.6, 21.7),
  AL: c('Albania', 41.2, 20.2),
  BG: c('Bulgaria', 42.7, 25.5),
  RO: c('Romania', 45.9, 25.0),
  MD: c('Moldova', 47.4, 28.4),
  UA: c('Ukraine', 48.4, 31.2),
  BY: c('Belarus', 53.7, 27.95),
  RU: c('Russia', 61.5, 105.3),
  TR: c('Turkey', 39.0, 35.2),
  GE: c('Georgia', 42.3, 43.4),
  AM: c('Armenia', 40.1, 45.0),
  AZ: c('Azerbaijan', 40.1, 47.6),
  // Central & South Asia
  KZ: c('Kazakhstan', 48.0, 66.9),
  UZ: c('Uzbekistan', 41.4, 64.6),
  TM: c('Turkmenistan', 39.0, 59.6),
  KG: c('Kyrgyzstan', 41.2, 74.8),
  TJ: c('Tajikistan', 38.9, 71.3),
  AF: c('Afghanistan', 33.9, 67.7),
  PK: c('Pakistan', 30.4, 69.3),
  IN: c('India', 20.6, 79.0),
  BD: c('Bangladesh', 23.7, 90.4),
  LK: c('Sri Lanka', 7.9, 80.8),
  NP: c('Nepal', 28.4, 84.1),
  BT: c('Bhutan', 27.5, 90.4),
  MV: c('Maldives', 3.2, 73.2),
  // East & South-East Asia
  MM: c('Myanmar', 21.9, 96.0),
  TH: c('Thailand', 15.9, 101.0),
  LA: c('Laos', 19.9, 102.5),
  KH: c('Cambodia', 12.6, 105.0),
  VN: c('Vietnam', 14.1, 108.3),
  MY: c('Malaysia', 4.2, 102.0),
  SG: c('Singapore', 1.35, 103.8),
  ID: c('Indonesia', -0.8, 113.9),
  BN: c('Brunei', 4.5, 114.7),
  PH: c('Philippines', 12.9, 121.8),
  TL: c('Timor-Leste', -8.9, 125.7),
  CN: c('China', 35.9, 104.2),
  HK: c('Hong Kong', 22.3, 114.2),
  MO: c('Macao', 22.2, 113.5),
  TW: c('Taiwan', 23.7, 121.0),
  MN: c('Mongolia', 46.9, 103.8),
  KR: c('South Korea', 35.9, 127.8),
  KP: c('North Korea', 40.3, 127.5),
  JP: c('Japan', 36.2, 138.3),
  // Middle East
  AE: c('United Arab Emirates', 23.4, 53.8),
  SA: c('Saudi Arabia', 23.9, 45.1),
  QA: c('Qatar', 25.4, 51.2),
  BH: c('Bahrain', 26.0, 50.55),
  KW: c('Kuwait', 29.3, 47.5),
  OM: c('Oman', 21.5, 55.9),
  YE: c('Yemen', 15.6, 48.5),
  IQ: c('Iraq', 33.2, 43.7),
  IR: c('Iran', 32.4, 53.7),
  SY: c('Syria', 34.8, 39.0),
  JO: c('Jordan', 30.6, 36.2),
  LB: c('Lebanon', 33.9, 35.9),
  IL: c('Israel', 31.0, 34.9),
  PS: c('Palestine', 31.9, 35.2),
  // Africa
  EG: c('Egypt', 26.8, 30.8),
  LY: c('Libya', 26.3, 17.2),
  TN: c('Tunisia', 33.9, 9.5),
  DZ: c('Algeria', 28.0, 1.7),
  MA: c('Morocco', 31.8, -7.1),
  MR: c('Mauritania', 21.0, -10.9),
  SN: c('Senegal', 14.5, -14.5),
  GM: c('Gambia', 13.4, -15.3),
  GN: c('Guinea', 9.9, -9.7),
  SL: c('Sierra Leone', 8.5, -11.8),
  LR: c('Liberia', 6.4, -9.4),
  CI: c("Côte d'Ivoire", 7.5, -5.5),
  GH: c('Ghana', 7.9, -1.0),
  TG: c('Togo', 8.6, 0.8),
  BJ: c('Benin', 9.3, 2.3),
  NG: c('Nigeria', 9.1, 8.7),
  NE: c('Niger', 17.6, 8.1),
  ML: c('Mali', 17.6, -4.0),
  BF: c('Burkina Faso', 12.2, -1.6),
  TD: c('Chad', 15.5, 18.7),
  CM: c('Cameroon', 7.4, 12.4),
  GA: c('Gabon', -0.8, 11.6),
  CG: c('Congo', -0.2, 15.8),
  CD: c('DR Congo', -4.0, 21.8),
  AO: c('Angola', -11.2, 17.9),
  SD: c('Sudan', 12.9, 30.2),
  SS: c('South Sudan', 6.9, 31.3),
  ET: c('Ethiopia', 9.1, 40.5),
  ER: c('Eritrea', 15.2, 39.8),
  DJ: c('Djibouti', 11.8, 42.6),
  SO: c('Somalia', 5.2, 46.2),
  KE: c('Kenya', 0.0, 37.9),
  UG: c('Uganda', 1.4, 32.3),
  RW: c('Rwanda', -1.9, 29.9),
  BI: c('Burundi', -3.4, 29.9),
  TZ: c('Tanzania', -6.4, 34.9),
  MZ: c('Mozambique', -18.7, 35.5),
  MW: c('Malawi', -13.3, 34.3),
  ZM: c('Zambia', -13.1, 27.8),
  ZW: c('Zimbabwe', -19.0, 29.2),
  BW: c('Botswana', -22.3, 24.7),
  NA: c('Namibia', -23.0, 18.5),
  ZA: c('South Africa', -30.6, 22.9),
  LS: c('Lesotho', -29.6, 28.2),
  SZ: c('Eswatini', -26.5, 31.5),
  MG: c('Madagascar', -18.8, 46.9),
  MU: c('Mauritius', -20.3, 57.6),
  SC: c('Seychelles', -4.7, 55.5),
  // Oceania
  AU: c('Australia', -25.3, 133.8),
  NZ: c('New Zealand', -40.9, 174.9),
  PG: c('Papua New Guinea', -6.3, 144.0),
  FJ: c('Fiji', -17.7, 178.1),
  NC: c('New Caledonia', -20.9, 165.6),
};

const sea = (name: string, country: string, lat: number, lng: number): PortInfo => ({ name, country, lat, lng, kind: 'sea' });
const air = (name: string, country: string, lat: number, lng: number): PortInfo => ({ name, country, lat, lng, kind: 'air' });

/** Major container ports and air-cargo hubs keyed by UN/LOCODE. */
export const PORTS: Record<string, PortInfo> = {
  // China, Hong Kong, Taiwan
  CNSHA: sea('Shanghai', 'CN', 31.23, 121.49),
  CNNGB: sea('Ningbo-Zhoushan', 'CN', 29.87, 121.55),
  CNSZX: sea('Shenzhen', 'CN', 22.5, 113.88),
  CNYTN: sea('Yantian', 'CN', 22.57, 114.27),
  CNCAN: sea('Guangzhou', 'CN', 22.75, 113.6),
  CNTAO: sea('Qingdao', 'CN', 36.07, 120.32),
  CNTXG: sea('Tianjin', 'CN', 38.98, 117.74),
  CNXMN: sea('Xiamen', 'CN', 24.48, 118.08),
  CNDLC: sea('Dalian', 'CN', 38.92, 121.65),
  HKHKG: sea('Hong Kong', 'HK', 22.34, 114.12),
  TWKHH: sea('Kaohsiung', 'TW', 22.61, 120.28),
  // Japan, Korea
  KRPUS: sea('Busan', 'KR', 35.1, 129.04),
  JPTYO: sea('Tokyo', 'JP', 35.62, 139.78),
  JPYOK: sea('Yokohama', 'JP', 35.45, 139.65),
  JPUKB: sea('Kobe', 'JP', 34.68, 135.2),
  JPNGO: sea('Nagoya', 'JP', 35.05, 136.85),
  // South-East Asia
  SGSIN: sea('Singapore', 'SG', 1.264, 103.84),
  MYPKG: sea('Port Klang', 'MY', 3.0, 101.39),
  MYTPP: sea('Tanjung Pelepas', 'MY', 1.36, 103.55),
  VNSGN: sea('Ho Chi Minh City', 'VN', 10.77, 106.71),
  VNHPH: sea('Haiphong', 'VN', 20.86, 106.68),
  THLCH: sea('Laem Chabang', 'TH', 13.08, 100.89),
  IDJKT: sea('Jakarta (Tanjung Priok)', 'ID', -6.1, 106.88),
  IDSUB: sea('Surabaya', 'ID', -7.2, 112.73),
  PHMNL: sea('Manila', 'PH', 14.6, 120.96),
  // South Asia
  LKCMB: sea('Colombo', 'LK', 6.95, 79.85),
  INNSA: sea('Nhava Sheva (Mumbai)', 'IN', 18.95, 72.95),
  INMAA: sea('Chennai', 'IN', 13.1, 80.3),
  INMUN: sea('Mundra', 'IN', 22.74, 69.7),
  PKKHI: sea('Karachi', 'PK', 24.84, 66.98),
  BDCGP: sea('Chittagong', 'BD', 22.31, 91.8),
  // Middle East
  AEJEA: sea('Jebel Ali', 'AE', 25.01, 55.06),
  SAJED: sea('Jeddah', 'SA', 21.48, 39.17),
  OMSLL: sea('Salalah', 'OM', 16.95, 54.0),
  ILHFA: sea('Haifa', 'IL', 32.82, 35.0),
  TRIST: sea('Istanbul (Ambarli)', 'TR', 40.97, 28.69),
  TRMER: sea('Mersin', 'TR', 36.8, 34.64),
  // Europe
  NLRTM: sea('Rotterdam', 'NL', 51.95, 4.14),
  BEANR: sea('Antwerp', 'BE', 51.26, 4.4),
  DEHAM: sea('Hamburg', 'DE', 53.54, 9.97),
  DEBRV: sea('Bremerhaven', 'DE', 53.55, 8.58),
  GBFXT: sea('Felixstowe', 'GB', 51.95, 1.31),
  GBSOU: sea('Southampton', 'GB', 50.9, -1.43),
  GBLGP: sea('London Gateway', 'GB', 51.5, 0.49),
  IEDUB: sea('Dublin', 'IE', 53.35, -6.2),
  FRLEH: sea('Le Havre', 'FR', 49.48, 0.11),
  FRMRS: sea('Marseille', 'FR', 43.33, 5.34),
  ESVLC: sea('Valencia', 'ES', 39.44, -0.32),
  ESALG: sea('Algeciras', 'ES', 36.13, -5.44),
  ESBCN: sea('Barcelona', 'ES', 41.35, 2.16),
  PTSIE: sea('Sines', 'PT', 37.95, -8.87),
  ITGOA: sea('Genoa', 'IT', 44.4, 8.92),
  ITGIT: sea('Gioia Tauro', 'IT', 38.45, 15.9),
  MTMAR: sea('Marsaxlokk', 'MT', 35.82, 14.54),
  GRPIR: sea('Piraeus', 'GR', 37.94, 23.63),
  PLGDN: sea('Gdansk', 'PL', 54.4, 18.67),
  SEGOT: sea('Gothenburg', 'SE', 57.69, 11.9),
  DKAAR: sea('Aarhus', 'DK', 56.15, 10.23),
  RULED: sea('St Petersburg', 'RU', 59.88, 30.2),
  RUVVO: sea('Vladivostok', 'RU', 43.1, 131.88),
  // Africa
  MAPTM: sea('Tanger Med', 'MA', 35.89, -5.5),
  EGPSD: sea('Port Said', 'EG', 31.26, 32.3),
  EGALY: sea('Alexandria', 'EG', 31.19, 29.87),
  ZADUR: sea('Durban', 'ZA', -29.87, 31.03),
  ZACPT: sea('Cape Town', 'ZA', -33.91, 18.43),
  KEMBA: sea('Mombasa', 'KE', -4.06, 39.66),
  TZDAR: sea('Dar es Salaam', 'TZ', -6.83, 39.29),
  NGLOS: sea('Lagos', 'NG', 6.44, 3.39),
  DJJIB: sea('Djibouti', 'DJ', 11.6, 43.14),
  // North America
  USLAX: sea('Los Angeles', 'US', 33.74, -118.26),
  USLGB: sea('Long Beach', 'US', 33.75, -118.21),
  USOAK: sea('Oakland', 'US', 37.8, -122.3),
  USSEA: sea('Seattle', 'US', 47.58, -122.35),
  USNYC: sea('New York / Newark', 'US', 40.68, -74.1),
  USSAV: sea('Savannah', 'US', 32.08, -81.09),
  USCHS: sea('Charleston', 'US', 32.78, -79.92),
  USORF: sea('Norfolk', 'US', 36.85, -76.3),
  USHOU: sea('Houston', 'US', 29.73, -95.27),
  USMIA: sea('Miami', 'US', 25.77, -80.17),
  CAVAN: sea('Vancouver', 'CA', 49.29, -123.11),
  CAMTR: sea('Montreal', 'CA', 45.55, -73.52),
  MXZLO: sea('Manzanillo', 'MX', 19.06, -104.3),
  MXVER: sea('Veracruz', 'MX', 19.2, -96.13),
  // Latin America
  PABLB: sea('Balboa', 'PA', 8.95, -79.57),
  PAONX: sea('Colón', 'PA', 9.36, -79.9),
  COCTG: sea('Cartagena', 'CO', 10.4, -75.53),
  BRSSZ: sea('Santos', 'BR', -23.96, -46.3),
  ARBUE: sea('Buenos Aires', 'AR', -34.6, -58.37),
  PECLL: sea('Callao', 'PE', -12.05, -77.15),
  CLSAI: sea('San Antonio', 'CL', -33.59, -71.62),
  // Oceania
  AUSYD: sea('Sydney (Port Botany)', 'AU', -33.97, 151.21),
  AUMEL: sea('Melbourne', 'AU', -37.83, 144.92),
  AUBNE: sea('Brisbane', 'AU', -27.38, 153.17),
  NZAKL: sea('Auckland', 'NZ', -36.84, 174.77),
  // Air-cargo hubs
  DEFRA: air('Frankfurt Airport', 'DE', 50.03, 8.57),
  DELEJ: air('Leipzig/Halle Airport', 'DE', 51.42, 12.24),
  BELGG: air('Liège Airport', 'BE', 50.64, 5.44),
  NLAMS: air('Amsterdam Schiphol', 'NL', 52.31, 4.76),
  FRCDG: air('Paris Charles de Gaulle', 'FR', 49.01, 2.55),
  GBLHR: air('London Heathrow', 'GB', 51.47, -0.45),
  AEDXB: air('Dubai International', 'AE', 25.25, 55.36),
  QADOH: air('Doha Hamad International', 'QA', 25.27, 51.61),
  KRICN: air('Seoul Incheon', 'KR', 37.46, 126.44),
  USMEM: air('Memphis International', 'US', 35.04, -89.98),
  USSDF: air('Louisville International', 'US', 38.17, -85.74),
  USANC: air('Anchorage International', 'US', 61.17, -149.99),
  USCHI: air("Chicago O'Hare", 'US', 41.98, -87.9),
};

const EARTH_RADIUS_KM = 6371.0088;
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Wraps a longitude into [-180, 180). */
export function normalizeLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from a to b, degrees clockwise from north in [0, 360). */
export function bearingDeg(a: GeoPoint, b: GeoPoint): number {
  const p1 = a.lat * RAD;
  const p2 = b.lat * RAD;
  const dl = (b.lng - a.lng) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  if (Math.abs(x) < 1e-15 && Math.abs(y) < 1e-15) return 0;
  return (Math.atan2(y, x) * DEG + 360) % 360;
}

/** Point at fraction t (0..1) along the great circle from a to b. Longitude is in [-180, 180). */
export function intermediatePoint(a: GeoPoint, b: GeoPoint, t: number): GeoPoint {
  const p1 = a.lat * RAD;
  const l1 = a.lng * RAD;
  const p2 = b.lat * RAD;
  const l2 = b.lng * RAD;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2;
  const d = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  const sinD = Math.sin(d);
  // Coincident or antipodal points have no unique great circle; fall back to linear interpolation.
  if (sinD < 1e-9) {
    return { lat: a.lat + (b.lat - a.lat) * t, lng: normalizeLng(a.lng + (b.lng - a.lng) * t) };
  }
  const A = Math.sin((1 - t) * d) / sinD;
  const B = Math.sin(t * d) / sinD;
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  return { lat: Math.atan2(z, Math.sqrt(x * x + y * y)) * DEG, lng: Math.atan2(y, x) * DEG };
}

/**
 * Great-circle path from a to b as `steps + 1` points (both endpoints included).
 * Longitudes are unwrapped so consecutive points never jump by more than 180°: a path
 * crossing the antimeridian continues past ±180 instead of snapping to the other side.
 */
export function greatCircle(a: GeoPoint, b: GeoPoint, steps: number): GeoPoint[] {
  const n = Math.max(1, Math.floor(Number.isFinite(steps) ? steps : 1));
  const out: GeoPoint[] = [];
  let prevLng = a.lng;
  for (let i = 0; i <= n; i++) {
    const p = i === 0 ? { lat: a.lat, lng: a.lng } : intermediatePoint(a, b, i / n);
    let lng = p.lng;
    while (lng - prevLng > 180) lng -= 360;
    while (lng - prevLng < -180) lng += 360;
    prevLng = lng;
    out.push({ lat: p.lat, lng });
  }
  return out;
}

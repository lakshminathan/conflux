import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import worldData from 'world-atlas/countries-110m.json';
import { COUNTRIES } from '@conflux/shared';
import type { Place } from '@conflux/shared';
import { ISO2_TO_NUMERIC } from './iso.ts';

type Ring = number[][];

interface CountryShape {
  id: string | undefined;
  name: string;
  /** polygons → rings → [lng, lat], longitudes unwrapped so no edge jumps across the antimeridian. */
  polys: Ring[][];
}

interface Earth {
  countries: CountryShape[];
  borders: Ring[];
  coast: Ring[];
  byId: Map<string, number>;
  byName: Map<string, number>;
}

export type Tint = 'origin' | 'dest' | 'both';

let earth: Earth | null = null;

function unwrap(ring: Ring): Ring {
  if (ring.length === 0) return [];
  const out: Ring = [[ring[0][0], ring[0][1]]];
  let prev = ring[0][0];
  let latSum = ring[0][1];
  for (let i = 1; i < ring.length; i++) {
    let lng = ring[i][0];
    while (lng - prev > 180) lng -= 360;
    while (lng - prev < -180) lng += 360;
    out.push([lng, ring[i][1]]);
    prev = lng;
    latSum += ring[i][1];
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (Math.abs(last[0] - first[0]) > 180) {
    // The ring circles a pole (Antarctica): close it along that pole instead of straight across the map.
    const pole = latSum / ring.length < 0 ? -90 : 90;
    out.push([last[0], pole], [first[0], pole]);
  }
  return out;
}

function getEarth(): Earth {
  if (earth) return earth;
  const topo = worldData as unknown as Topology;
  const obj = topo.objects.countries as GeometryCollection<{ name?: string }>;
  const fc = feature(topo, obj);
  const countries: CountryShape[] = [];
  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const f of fc.features) {
    const g = f.geometry;
    let raw: number[][][][];
    if (g.type === 'Polygon') raw = [g.coordinates];
    else if (g.type === 'MultiPolygon') raw = g.coordinates;
    else continue;
    const id = f.id == null ? undefined : String(f.id).padStart(3, '0');
    const name = f.properties?.name ?? '';
    const index = countries.length;
    countries.push({ id, name, polys: raw.map((poly) => poly.map(unwrap)) });
    if (id) byId.set(id, index);
    if (name) byName.set(name.toLowerCase(), index);
  }
  const lines = (interior: boolean): Ring[] => mesh(topo, obj, (a, b) => (a !== b) === interior).coordinates;
  earth = { countries, borders: lines(true), coast: lines(false), byId, byName };
  return earth;
}

function ringPath(ctx: CanvasRenderingContext2D, ring: Ring, w: number, h: number): void {
  let min = Infinity;
  let max = -Infinity;
  for (const p of ring) {
    if (p[0] < min) min = p[0];
    if (p[0] > max) max = p[0];
  }
  for (const off of [-360, 0, 360]) {
    if (max + off < -180 || min + off > 180) continue;
    for (let i = 0; i < ring.length; i++) {
      const x = ((ring[i][0] + off + 180) / 360) * w;
      const y = ((90 - ring[i][1]) / 180) * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

function fillCountry(ctx: CanvasRenderingContext2D, c: CountryShape, w: number, h: number): void {
  for (const poly of c.polys) {
    ctx.beginPath();
    for (const ring of poly) ringPath(ctx, ring, w, h);
    ctx.fill('evenodd');
  }
}

function strokeLines(ctx: CanvasRenderingContext2D, lines: Ring[], w: number, h: number): void {
  ctx.beginPath();
  for (const line of lines) {
    let pen = false;
    for (let i = 0; i < line.length; i++) {
      const [lng, lat] = line[i];
      const prev = i > 0 ? line[i - 1] : null;
      // Skip the artificial cut along the antimeridian and the pole edge of Antarctica.
      const seam =
        prev !== null &&
        ((Math.abs(lng) > 179.9 && Math.abs(prev[0]) > 179.9) || Math.abs(lng - prev[0]) > 180 || (lat < -89.5 && prev[1] < -89.5));
      const x = ((lng + 180) / 360) * w;
      const y = ((90 - lat) / 180) * h;
      if (!pen || seam) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      pen = true;
    }
  }
  ctx.stroke();
}

// Light-theme palette: pale blue-grey sea, warm paper land, crisp darker borders and coast.
const OCEAN = '#d3e2f0';
const OCEAN_POLE = '#e2ecf6';
const LAND = '#f3efe6';
const TINTS: Record<Tint, string> = { origin: '#f4d38d', dest: '#9adbcf', both: '#d3df9f' };

export function drawEarth(canvas: HTMLCanvasElement, tints: Map<number, Tint>): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { countries, borders, coast } = getEarth();
  const w = canvas.width;
  const h = canvas.height;
  const ocean = ctx.createLinearGradient(0, 0, 0, h);
  ocean.addColorStop(0, OCEAN_POLE);
  ocean.addColorStop(0.5, OCEAN);
  ocean.addColorStop(1, OCEAN_POLE);
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = LAND;
  countries.forEach((c, i) => {
    if (!tints.has(i)) fillCountry(ctx, c, w, h);
  });
  tints.forEach((tint, i) => {
    const c = countries[i];
    if (!c) return;
    ctx.fillStyle = TINTS[tint];
    fillCountry(ctx, c, w, h);
  });

  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1, w / 2048);
  ctx.strokeStyle = 'rgba(112, 102, 86, 0.55)';
  strokeLines(ctx, borders, w, h);
  ctx.lineWidth = Math.max(1, w / 1600);
  ctx.strokeStyle = 'rgba(70, 92, 120, 0.85)';
  strokeLines(ctx, coast, w, h);
}

function inRing(ring: Ring, lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function contains(c: CountryShape, lng: number, lat: number): boolean {
  for (const poly of c.polys) {
    for (const off of [0, 360, -360]) {
      let inside = false;
      for (const ring of poly) if (inRing(ring, lng + off, lat)) inside = !inside;
      if (inside) return true;
    }
  }
  return false;
}

const resolved = new Map<string, number>();

/** Index of the map country a place belongs to, or -1 (tiny states are absent at this resolution). */
export function countryIndexFor(place: Place): number {
  const code = place.country?.toUpperCase() ?? '';
  const hasPoint = Number.isFinite(place.lat) && Number.isFinite(place.lng);
  const key = `${code}|${hasPoint ? `${place.lat.toFixed(1)},${place.lng.toFixed(1)}` : ''}`;
  const cached = resolved.get(key);
  if (cached !== undefined) return cached;
  const e = getEarth();
  let index = -1;
  const numeric = code ? ISO2_TO_NUMERIC[code] : undefined;
  if (numeric !== undefined) index = e.byId.get(numeric) ?? -1;
  if (index < 0 && code) {
    const name = (COUNTRIES as Record<string, { name: string } | undefined>)[code]?.name;
    if (name) index = e.byName.get(name.toLowerCase()) ?? -1;
  }
  // Locate by coordinates only when the code is unrecognised: a known country missing from the
  // map (Singapore, Hong Kong) must not light up whichever neighbour its point falls in.
  if (index < 0 && numeric === undefined && hasPoint) index = e.countries.findIndex((c) => contains(c, place.lng, place.lat));
  resolved.set(key, index);
  return index;
}

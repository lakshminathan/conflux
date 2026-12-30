/** Reading role-tagged values out of stored records: shared by the item tracker and the place directory. */
import type { DataModel, GeoPoint, ModelField } from '@conflux/shared';

export type Role = NonNullable<ModelField['role']>;
export type RoleFields = Partial<Record<Role, string>>;

const roleCache = new WeakMap<DataModel, RoleFields>();

/** Field name per role; the first field wins should a role ever appear twice. */
export function roleFields(model: DataModel): RoleFields {
  const cached = roleCache.get(model);
  if (cached) return cached;
  const map: RoleFields = {};
  for (const field of model.fields) {
    if (field.role && map[field.role] === undefined) map[field.role] = field.name;
  }
  roleCache.set(model, map);
  return map;
}

export function num(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function text(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = typeof value === 'string' ? value.trim() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return s === '' ? undefined : s;
}

export function point(lat: unknown, lng: unknown): GeoPoint | undefined {
  const la = num(lat);
  const ln = num(lng);
  if (la === undefined || ln === undefined) return undefined;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return undefined;
  return { lat: la, lng: ln };
}

export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

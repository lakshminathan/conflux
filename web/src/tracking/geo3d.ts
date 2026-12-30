import * as THREE from 'three';
import type { GeoPoint, Shipment, StageDef } from '@conflux/shared';

const DEG = Math.PI / 180;

/** Matches THREE.SphereGeometry's UV layout for an equirectangular map with lng -180 at u = 0. */
export function latLngToVec3(lat: number, lng: number, radius = 1, out = new THREE.Vector3()): THREE.Vector3 {
  const la = lat * DEG;
  const lo = lng * DEG;
  const c = Math.cos(la);
  return out.set(c * Math.cos(lo) * radius, Math.sin(la) * radius, -c * Math.sin(lo) * radius);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Spherical interpolation between unit vectors; `out` may alias `a` or `b`. */
export function slerpUnit(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const ang = Math.acos(clamp(a.dot(b), -1, 1));
  if (ang < 1e-5) return out.copy(t < 0.5 ? a : b);
  const s = Math.sin(ang);
  if (s < 1e-4) {
    // Antipodal: any great circle works, pick a stable one through a perpendicular axis.
    const w = Math.abs(a.y) < 0.9 ? _axis.set(0, 1, 0) : _axis.set(1, 0, 0);
    _perp.crossVectors(a, w).normalize();
    const c = Math.cos(t * ang);
    const sn = Math.sin(t * ang);
    return out.set(a.x * c + _perp.x * sn, a.y * c + _perp.y * sn, a.z * c + _perp.z * sn).normalize();
  }
  const w1 = Math.sin((1 - t) * ang) / s;
  const w2 = Math.sin(t * ang) / s;
  return out.set(a.x * w1 + b.x * w2, a.y * w1 + b.y * w2, a.z * w1 + b.z * w2).normalize();
}
const _axis = new THREE.Vector3();
const _perp = new THREE.Vector3();

/** Height above the unit sphere for anything riding on the surface (avoids z-fighting with the globe). */
export const SURFACE_LIFT = 0.006;

export interface Route {
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** Central angle in radians. */
  angle: number;
  /** Raised arc (true) or hugging the surface. */
  arc: boolean;
  lift(t: number): number;
  dirAt(t: number, out: THREE.Vector3): THREE.Vector3;
  pointAt(t: number, out: THREE.Vector3): THREE.Vector3;
  tangentAt(t: number, out: THREE.Vector3): THREE.Vector3;
  /** Parameter of the route point closest to a unit direction. */
  nearestT(dir: THREE.Vector3): number;
}

export function buildRoute(origin: GeoPoint, destination: GeoPoint, arc: boolean): Route {
  const a = latLngToVec3(origin.lat, origin.lng);
  const b = latLngToVec3(destination.lat, destination.lng);
  const angle = Math.acos(clamp(a.dot(b), -1, 1));
  const peak = arc ? clamp(0.03 + angle * 0.07, 0.04, 0.22) : 0;
  const e2 = b.clone().addScaledVector(a, -a.dot(b));
  const hasPlane = e2.lengthSq() > 1e-10;
  if (hasPlane) e2.normalize();
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const pm = new THREE.Vector3();

  const route: Route = {
    a,
    b,
    angle,
    arc,
    lift: (t) => SURFACE_LIFT + peak * Math.sin(Math.PI * clamp(t, 0, 1)),
    dirAt: (t, out) => slerpUnit(a, b, clamp(t, 0, 1), out),
    pointAt: (t, out) => route.dirAt(t, out).multiplyScalar(1 + route.lift(t)),
    tangentAt: (t, out) => {
      const e = 0.004;
      const t0 = clamp(t - e, 0, 1 - 2 * e);
      route.pointAt(t0, p0);
      route.pointAt(t0 + 2 * e, p1);
      out.subVectors(p1, p0);
      route.dirAt(t0 + e, pm);
      const radial = out.dot(pm);
      if (out.lengthSq() - radial * radial < 1e-12) {
        // No horizontal travel (origin and destination coincide): the difference is at most the
        // arc's change in altitude, which is not a heading. Any tangent of the sphere here will do.
        out.set(0, 1, 0).cross(pm);
        if (out.lengthSq() < 1e-8) out.set(1, 0, 0).cross(pm);
      }
      return out.normalize();
    },
    nearestT: (dir) => {
      if (!hasPlane || angle < 1e-5) return 0;
      const ang = Math.atan2(dir.dot(e2), dir.dot(a));
      return clamp(ang / angle, 0, 1);
    },
  };
  return route;
}

type Behavior = StageDef['behavior'];

function hasPosition(s: Shipment): s is Shipment & { position: GeoPoint } {
  return !!s.position && Number.isFinite(s.position.lat) && Number.isFinite(s.position.lng);
}

/**
 * Where along its route an item should be drawn, from its stage's behaviour:
 * at the origin, at the destination, or — moving or stopped on the way — at its last reported
 * position (falling back to the place it is linked to, then to the server's progress estimate).
 */
export function shipmentT(s: Shipment, route: Route, behavior: Behavior, currentPlace?: GeoPoint): number {
  if (behavior === 'at_origin') return 0;
  if (behavior === 'at_destination') return 1;
  if (hasPosition(s)) return route.nearestT(latLngToVec3(s.position.lat, s.position.lng, 1, _tmp));
  if (behavior === 'at_place' && validPlace(currentPlace)) return route.nearestT(latLngToVec3(currentPlace.lat, currentPlace.lng, 1, _tmp));
  return clamp(Number.isFinite(s.progress) ? s.progress : 0, 0, 1);
}

/** Unit direction of the item's displayed position. */
export function shipmentDir(s: Shipment, route: Route, behavior: Behavior, currentPlace?: GeoPoint, out = new THREE.Vector3()): THREE.Vector3 {
  if (behavior === 'at_origin') return out.copy(route.a);
  if (behavior === 'at_destination') return out.copy(route.b);
  if (hasPosition(s)) return latLngToVec3(s.position.lat, s.position.lng, 1, out);
  if (behavior === 'at_place' && validPlace(currentPlace)) return latLngToVec3(currentPlace.lat, currentPlace.lng, 1, out);
  return route.dirAt(shipmentT(s, route, behavior, currentPlace), out);
}
const _tmp = new THREE.Vector3();

export function validPlace(p: GeoPoint | undefined): p is GeoPoint {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
}

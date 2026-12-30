import * as THREE from 'three';

/**
 * Shared geometry/material cache for every canvas in the app. Meshes that use these must set
 * dispose={null} so r3f does not dispose them when a single mesh unmounts; disposeKit() releases
 * everything (a page calls it when it goes away — anything still mounted simply re-uploads).
 */
const geometries = new Map<string, THREE.BufferGeometry>();
const materials = new Map<string, THREE.Material>();
const disposers = new Set<() => void>();

export function cachedGeometry<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geometries.get(key);
  if (!g) {
    g = make();
    geometries.set(key, g);
  }
  return g as T;
}

export function cachedMaterial<T extends THREE.Material>(key: string, make: () => T): T {
  let m = materials.get(key);
  if (!m) {
    m = make();
    materials.set(key, m);
  }
  return m as T;
}

/** Other caches of this library (shape registry) register here so one call releases them all. */
export function onDisposeKit(fn: () => void): void {
  disposers.add(fn);
}

export function disposeKit(): void {
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
  geometries.clear();
  materials.clear();
  disposers.forEach((fn) => fn());
}

export const HALF_PI = Math.PI / 2;
export const noRaycast = (): void => {};

export function unitBox(): THREE.BoxGeometry {
  return cachedGeometry('unitBox', () => new THREE.BoxGeometry(1, 1, 1));
}
export function unitCylinder(segments = 12): THREE.CylinderGeometry {
  return cachedGeometry(`unitCyl:${segments}`, () => new THREE.CylinderGeometry(1, 1, 1, segments));
}
export function unitCone(segments = 6): THREE.ConeGeometry {
  return cachedGeometry(`unitCone:${segments}`, () => new THREE.ConeGeometry(1, 1, segments));
}
export function unitBlob(): THREE.IcosahedronGeometry {
  return cachedGeometry('unitBlob', () => new THREE.IcosahedronGeometry(1, 0));
}
export function hitSphere(): THREE.SphereGeometry {
  return cachedGeometry('hitSphere', () => new THREE.SphereGeometry(0.62, 8, 6));
}
/** Flat ring in the XZ plane (normal +Y). */
export function ringGeometry(inner: number, outer: number): THREE.RingGeometry {
  return cachedGeometry(`ring:${inner}:${outer}`, () => {
    const g = new THREE.RingGeometry(inner, outer, 32);
    g.rotateX(-HALF_PI);
    return g;
  });
}
/** Flat disc in the XZ plane (normal +Y), radius 1. */
export function discGeometry(segments = 20): THREE.CircleGeometry {
  return cachedGeometry(`disc:${segments}`, () => {
    const g = new THREE.CircleGeometry(1, segments);
    g.rotateX(-HALF_PI);
    return g;
  });
}
/** Low puck standing on y = 0 (radius 1, height 1): the far-away marker of a place. */
export function puckGeometry(): THREE.CylinderGeometry {
  return cachedGeometry('puck', () => {
    const g = new THREE.CylinderGeometry(0.82, 1, 1, 12);
    g.translate(0, 0.5, 0);
    return g;
  });
}

/** Flat-shaded lit material for scene props. */
export function flatMaterial(color: string, emissive?: string): THREE.MeshStandardMaterial {
  return cachedMaterial(`flat:${color}:${emissive ?? ''}`, () =>
    new THREE.MeshStandardMaterial({
      color,
      flatShading: true,
      roughness: 0.85,
      metalness: 0,
      emissive: emissive ?? '#000000',
      emissiveIntensity: emissive ? 1.6 : 0,
    }),
  );
}

/** Unlit translucent material for markers on the globe. */
export function glowMaterial(color: string, opacity: number): THREE.MeshBasicMaterial {
  return cachedMaterial(`glow:${color}:${opacity}`, () =>
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
}

/** Raycastable but never drawn. */
export function hitMaterial(): THREE.MeshBasicMaterial {
  return cachedMaterial('hit', () => {
    const m = new THREE.MeshBasicMaterial();
    m.visible = false;
    return m;
  });
}

/** One per colour; every pulsing ring of that colour animates in step, so sharing is safe. */
export function pulseMaterial(color: string): THREE.MeshBasicMaterial {
  return cachedMaterial(`pulse:${color}`, () =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }),
  );
}

/** Vertex-coloured, flat-shaded: the body of every built-in shape. */
export function shapeBodyMaterial(dim = false): THREE.MeshStandardMaterial {
  return cachedMaterial(`shape:${dim ? 'dim' : 'full'}`, () =>
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.72,
      metalness: 0.04,
      transparent: dim,
      opacity: dim ? 0.22 : 1,
      depthWrite: !dim,
    }),
  );
}

// ───────────── accent materials: one per colour, reference counted ─────────────

interface AccentEntry {
  material: THREE.MeshStandardMaterial;
  count: number;
  timer: number | undefined;
}
const accents = new Map<string, AccentEntry>();
const accentKey = (color: string, dim: boolean): string => `${color.toLowerCase()}|${dim ? 1 : 0}`;

/** Looks the material up (creating it unreferenced); pair with retainAccent/releaseAccent from an effect. */
export function accentMaterial(color: string, dim = false): THREE.MeshStandardMaterial {
  const key = accentKey(color, dim);
  let entry = accents.get(key);
  if (!entry) {
    const material = new THREE.MeshStandardMaterial({
      flatShading: true,
      roughness: 0.72,
      metalness: 0.04,
      transparent: dim,
      opacity: dim ? 0.22 : 1,
      depthWrite: !dim,
    });
    // An unparseable colour (a half-typed hex in a form) leaves the previous value instead of throwing.
    material.color.set('#8794b0');
    material.color.setStyle(color);
    entry = { material, count: 0, timer: undefined };
    accents.set(key, entry);
  }
  return entry.material;
}

export function retainAccent(color: string, dim = false): void {
  accentMaterial(color, dim);
  const entry = accents.get(accentKey(color, dim))!;
  entry.count++;
  if (entry.timer !== undefined) {
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
  }
}

/** Dropping the last user disposes the material shortly after, so dragging a colour picker does not pile materials up. */
export function releaseAccent(color: string, dim = false): void {
  const key = accentKey(color, dim);
  const entry = accents.get(key);
  if (!entry) return;
  entry.count = Math.max(0, entry.count - 1);
  if (entry.count > 0 || entry.timer !== undefined) return;
  entry.timer = window.setTimeout(() => {
    entry.timer = undefined;
    if (entry.count > 0) return;
    entry.material.dispose();
    if (accents.get(key) === entry) accents.delete(key);
  }, 4000);
}

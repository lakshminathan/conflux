import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

/** Where an uploaded asset's file is served. */
export function assetUrl(assetId: string): string {
  return `/api/assets/${encodeURIComponent(assetId)}/file`;
}

interface Fit {
  scale: number;
  offset: THREE.Vector3;
  skinned: boolean;
}
/** Computed once per loaded file, shared by all of its instances. */
const fits = new WeakMap<THREE.Object3D, Fit>();

/**
 * A glTF may carry lights (KHR_lights_punctual) and cameras, which the loader turns into real objects. Drawn as
 * they are, every instance would add its lights to the scene it is placed in: the globe's and the dioramas' own
 * lighting would change, and three recompiles every lit material whenever the number of lights does. Each is
 * replaced, once, on the loaded scene, by an empty group with the same transform and children, so nothing that
 * hangs below it moves.
 */
function stripLightsAndCameras(scene: THREE.Object3D): void {
  const found: THREE.Object3D[] = [];
  scene.traverse((o) => {
    if (o !== scene && ((o as THREE.Light).isLight || (o as THREE.Camera).isCamera)) found.push(o);
  });
  for (const object of found) {
    const parent = object.parent;
    if (!parent) continue;
    const stand = new THREE.Group();
    stand.name = object.name;
    stand.position.copy(object.position);
    stand.quaternion.copy(object.quaternion);
    stand.scale.copy(object.scale);
    stand.visible = object.visible;
    for (const child of [...object.children]) stand.add(child);
    const at = parent.children.indexOf(object);
    parent.remove(object);
    parent.add(stand);
    // Keep the sibling order: a skinned clone pairs source and copy by position in the tree.
    parent.children.splice(parent.children.indexOf(stand), 1);
    parent.children.splice(at, 0, stand);
    (object as THREE.Light).dispose?.();
  }
}

function fitOf(scene: THREE.Object3D): Fit {
  let fit = fits.get(scene);
  if (!fit) {
    stripLightsAndCameras(scene);
    scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(scene);
    const size = bounds.getSize(new THREE.Vector3());
    const largest = Math.max(size.x, size.y, size.z);
    if (bounds.isEmpty() || !Number.isFinite(largest) || largest <= 0) throw new Error('The model contains no geometry');
    const centre = bounds.getCenter(new THREE.Vector3());
    const scale = 1 / largest;
    let skinned = false;
    scene.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = true;
    });
    fit = { scale, offset: new THREE.Vector3(-centre.x * scale, -bounds.min.y * scale, -centre.z * scale), skinned };
    fits.set(scene, fit);
  }
  return fit;
}

/**
 * One drawable instance of a loaded glTF scene, normalised to the unit box (largest side 1, base on
 * y = 0, centred on x/z). Geometry, materials and textures stay shared with the source scene, so a
 * hundred instances of one asset cost one copy on the GPU. Shadows follow the host canvas: meshes
 * cast and receive only where the renderer already has shadow maps on. The model's own lights and
 * cameras are not part of it (see stripLightsAndCameras).
 */
export function instantiate(scene: THREE.Object3D, shadows: boolean): THREE.Group {
  const fit = fitOf(scene);
  const copy = fit.skinned ? cloneSkinned(scene) : scene.clone(true);
  copy.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
  });
  const holder = new THREE.Group();
  holder.scale.setScalar(fit.scale);
  holder.position.copy(fit.offset);
  holder.add(copy);
  const root = new THREE.Group();
  root.add(holder);
  return root;
}

/**
 * Per-instance resources only (a skinned clone owns its skeleton's bone texture, which three simply
 * rebuilds if the instance is drawn again — as happens when React re-runs effects in StrictMode).
 */
export function disposeInstance(root: THREE.Object3D): void {
  root.traverse((o) => {
    const skinned = o as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh) skinned.skeleton?.dispose();
  });
}

function disposeScene(scene: THREE.Object3D): void {
  const seen = new Set<THREE.Material>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    (mesh as unknown as THREE.SkinnedMesh).skeleton?.dispose?.();
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of list) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      for (const value of Object.values(m)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      m.dispose();
    }
  });
}

// ───────────── lifetime: reference counted per file ─────────────

interface Live {
  count: number;
  scene: THREE.Object3D;
  timer: number | undefined;
}
const live = new Map<string, Live>();
/** Long enough to survive a remount (a tab switch, StrictMode's double effect), short enough not to hoard. */
const GRACE_MS = 8000;

export function retainAsset(url: string, scene: THREE.Object3D): void {
  let entry = live.get(url);
  if (!entry || entry.scene !== scene) {
    if (entry?.timer !== undefined) window.clearTimeout(entry.timer);
    entry = { count: 0, scene, timer: undefined };
    live.set(url, entry);
  }
  entry.count++;
  if (entry.timer !== undefined) {
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
  }
}

/** When the last instance of a file goes away, its GPU resources and its loader cache entry are released. */
export function releaseAsset(url: string, scene: THREE.Object3D, forget: (url: string) => void): void {
  const entry = live.get(url);
  if (!entry || entry.scene !== scene) return;
  entry.count = Math.max(0, entry.count - 1);
  if (entry.count > 0 || entry.timer !== undefined) return;
  entry.timer = window.setTimeout(() => {
    entry.timer = undefined;
    if (entry.count > 0 || live.get(url) !== entry) return;
    live.delete(url);
    forget(url);
    disposeScene(entry.scene);
  }, GRACE_MS);
}

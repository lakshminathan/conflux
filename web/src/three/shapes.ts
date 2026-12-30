import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUILTIN_SHAPES } from '@conflux/shared';
import type { BuiltinShape } from '@conflux/shared';
import { HALF_PI, onDisposeKit } from './kit.ts';

/**
 * The built-in look library: one procedural low-poly model per BuiltinShape.
 *
 * Contract (the same one uploaded GLB files are normalised to): the model fits a 1×1×1 box, stands
 * on y = 0 and is centred on x/z. Vehicles face +Z. Each model is two merged geometries: a
 * vertex-coloured body, and the "accent" parts (roof, awning, cargo…) that take the colour of
 * whatever the model stands for — a place type's colour, say — without rebuilding any geometry.
 */
export interface ShapeGeometry {
  body: THREE.BufferGeometry;
  accent: THREE.BufferGeometry | null;
  /** Colour of the accent parts when the caller gives none. */
  defaultAccent: string;
}

type V3 = [number, number, number];
/** Sentinel colour: the part belongs to the accent geometry. */
const ACCENT = 'accent';
export const CONTAINER_COLORS = ['#e8930c', '#0f9a8a', '#dc3f52', '#2f6fe0', '#22a355', '#7c4ddb'];

interface Part {
  g: THREE.BufferGeometry;
  accent: boolean;
}

function paint(g: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function part(g: THREE.BufferGeometry, pos: V3, color: string, rot?: V3): Part {
  if (rot) {
    if (rot[0]) g.rotateX(rot[0]);
    if (rot[1]) g.rotateY(rot[1]);
    if (rot[2]) g.rotateZ(rot[2]);
  }
  g.translate(pos[0], pos[1], pos[2]);
  const accent = color === ACCENT;
  return { g: accent ? g : paint(g, color), accent };
}

const box = (size: V3, pos: V3, color: string, rot?: V3): Part => part(new THREE.BoxGeometry(size[0], size[1], size[2]), pos, color, rot);
const cyl = (rTop: number, rBottom: number, h: number, seg: number, pos: V3, color: string, rot?: V3): Part =>
  part(new THREE.CylinderGeometry(rTop, rBottom, h, seg), pos, color, rot);
const blob = (r: number, pos: V3, color: string): Part => part(new THREE.IcosahedronGeometry(r, 0), pos, color);

function fuse(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;
  // Polyhedra are non-indexed while boxes and cylinders are indexed; merging needs them uniform.
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const merged = mergeGeometries(flat, false);
  parts.forEach((p) => p.dispose());
  flat.forEach((p) => p.dispose());
  return merged;
}

/** Building blocks, in each shape's own convenient units; normalise() brings them to the unit box. */
function build(shape: BuiltinShape): { parts: Part[]; accent: string } {
  const p: Part[] = [];
  switch (shape) {
    case 'ship': {
      p.push(box([0.2, 0.035, 0.78], [0, 0.0175, 0], '#c0463f'));
      p.push(box([0.22, 0.065, 0.8], [0, 0.0675, 0], '#2f4370'));
      p.push(box([0.1556, 0.1, 0.1556], [0, 0.05, 0.4], '#2f4370', [0, Math.PI / 4, 0]));
      let n = 0;
      for (const z of [-0.05, 0.13, 0.31]) {
        for (const x of [-0.05, 0.05]) {
          for (let layer = 0; layer < 2; layer++) {
            if (layer === 1 && n % 5 === 4) {
              n++;
              continue;
            }
            p.push(box([0.082, 0.054, 0.148], [x, 0.13 + layer * 0.06, z], CONTAINER_COLORS[n++ % CONTAINER_COLORS.length]!));
          }
        }
      }
      p.push(box([0.2, 0.17, 0.1], [0, 0.185, -0.29], '#f6f8fc'));
      p.push(box([0.21, 0.03, 0.105], [0, 0.225, -0.29], '#1b2740'));
      p.push(box([0.06, 0.09, 0.06], [0, 0.315, -0.31], ACCENT));
      p.push(cyl(0.006, 0.006, 0.12, 5, [0, 0.33, -0.25], '#eef2fb'));
      return { parts: p, accent: '#e8930c' };
    }
    case 'plane': {
      p.push(cyl(0.06, 0.06, 0.74, 10, [0, 0.12, 0], '#34518a', [HALF_PI, 0, 0]));
      p.push(cyl(0.008, 0.06, 0.15, 10, [0, 0.12, 0.445], '#34518a', [HALF_PI, 0, 0]));
      p.push(cyl(0.06, 0.025, 0.16, 10, [0, 0.13, -0.45], '#34518a', [HALF_PI, 0, 0]));
      p.push(box([0.11, 0.03, 0.05], [0, 0.145, 0.36], '#0f1b2d'));
      p.push(box([0.46, 0.014, 0.15], [0.26, 0.1, 0.0], '#27406f', [0, 0.32, 0]));
      p.push(box([0.46, 0.014, 0.15], [-0.26, 0.1, 0.0], '#27406f', [0, -0.32, 0]));
      p.push(box([0.18, 0.012, 0.08], [0.1, 0.14, -0.43], '#27406f', [0, 0.3, 0]));
      p.push(box([0.18, 0.012, 0.08], [-0.1, 0.14, -0.43], '#27406f', [0, -0.3, 0]));
      p.push(box([0.014, 0.17, 0.12], [0, 0.24, -0.44], ACCENT, [-0.35, 0, 0]));
      p.push(cyl(0.03, 0.026, 0.13, 8, [0.2, 0.065, 0.06], '#8a97b3', [HALF_PI, 0, 0]));
      p.push(cyl(0.03, 0.026, 0.13, 8, [-0.2, 0.065, 0.06], '#8a97b3', [HALF_PI, 0, 0]));
      return { parts: p, accent: '#7c4ddb' };
    }
    case 'lorry': {
      p.push(box([0.15, 0.03, 0.94], [0, 0.07, 0], '#273349'));
      p.push(box([0.2, 0.2, 0.17], [0, 0.185, 0.385], '#ea6a1f'));
      p.push(box([0.2, 0.05, 0.05], [0, 0.11, 0.455], '#c2500f'));
      p.push(box([0.17, 0.08, 0.012], [0, 0.225, 0.472], '#14233d'));
      p.push(box([0.204, 0.07, 0.07], [0, 0.225, 0.41], '#14233d'));
      p.push(box([0.2, 0.21, 0.66], [0, 0.19, -0.08], ACCENT));
      for (const z of [-0.3, -0.08, 0.14]) p.push(box([0.206, 0.19, 0.012], [0, 0.19, z], '#e7ecf4'));
      for (const z of [0.37, -0.22, -0.34]) {
        for (const x of [-0.095, 0.095]) p.push(cyl(0.048, 0.048, 0.04, 10, [x, 0.048, z], '#10151f', [0, 0, HALF_PI]));
      }
      return { parts: p, accent: '#0f9a8a' };
    }
    case 'van': {
      p.push(box([0.3, 0.05, 0.78], [0, 0.085, 0], '#273349'));
      p.push(box([0.32, 0.3, 0.52], [0, 0.26, -0.12], ACCENT));
      p.push(box([0.32, 0.2, 0.22], [0, 0.21, 0.25], ACCENT));
      p.push(box([0.3, 0.12, 0.14], [0, 0.34, 0.2], '#14233d', [0.5, 0, 0]));
      p.push(box([0.325, 0.09, 0.12], [0, 0.31, 0.2], '#14233d'));
      p.push(box([0.3, 0.05, 0.03], [0, 0.13, 0.375], '#e7ecf4'));
      p.push(box([0.326, 0.03, 0.5], [0, 0.2, -0.12], '#e7ecf4'));
      for (const z of [0.24, -0.24]) {
        for (const x of [-0.15, 0.15]) p.push(cyl(0.07, 0.07, 0.05, 10, [x, 0.07, z], '#10151f', [0, 0, HALF_PI]));
      }
      return { parts: p, accent: '#2f6fe0' };
    }
    case 'train': {
      p.push(box([0.15, 0.03, 0.3], [0, 0.055, 0.34], '#273349'));
      p.push(box([0.16, 0.15, 0.3], [0, 0.145, 0.34], ACCENT));
      p.push(box([0.16, 0.06, 0.12], [0, 0.25, 0.27], '#167a3d'));
      p.push(box([0.14, 0.05, 0.012], [0, 0.25, 0.332], '#14233d'));
      p.push(box([0.14, 0.07, 0.012], [0, 0.17, 0.492], '#14233d'));
      p.push(box([0.165, 0.025, 0.3], [0, 0.1, 0.34], '#eef2fb'));
      const wagons: [number, string][] = [
        [0.02, '#2f6fe0'],
        [-0.3, '#e8930c'],
      ];
      for (const [z, c] of wagons) {
        p.push(box([0.15, 0.03, 0.29], [0, 0.055, z], '#273349'));
        p.push(box([0.15, 0.14, 0.27], [0, 0.14, z], c));
        p.push(box([0.02, 0.015, 0.04], [0, 0.06, z + 0.16], '#10151f'));
      }
      for (const z of [0.44, 0.24, 0.1, -0.06, -0.22, -0.38]) {
        for (const x of [-0.07, 0.07]) p.push(cyl(0.035, 0.035, 0.03, 8, [x, 0.035, z], '#10151f', [0, 0, HALF_PI]));
      }
      return { parts: p, accent: '#1f9d50' };
    }
    case 'factory': {
      p.push(box([3.6, 0.06, 3.0], [0, 0.03, 0], '#aab4c3'));
      p.push(box([3.4, 2, 2.6], [0, 1.06, -0.1], '#eef1f6'));
      for (let i = 0; i < 3; i++) p.push(box([1.22, 0.5, 2.6], [-1.1 + i * 1.13, 2.2, -0.1], ACCENT, [0, 0, 0.42]));
      p.push(cyl(0.2, 0.22, 1.9, 8, [-1.2, 2.95, -0.9], '#c0463f'));
      p.push(cyl(0.24, 0.24, 0.12, 8, [-1.2, 3.9, -0.9], '#eef2fb'));
      for (const x of [-1.1, -0.1, 0.9]) p.push(box([0.5, 0.4, 0.04], [x, 1.35, 1.21], '#8ec1ee'));
      p.push(box([0.9, 0.95, 0.04], [1.1, 0.54, 1.21], '#273349'));
      p.push(box([0.5, 0.42, 0.5], [1.45, 0.27, 1.25], '#d9a45b'));
      return { parts: p, accent: '#6f86b3' };
    }
    case 'port': {
      // Quay slab with a yellow edge, a gantry crane straddling it and a few stacked containers.
      p.push(box([3.8, 0.3, 2.6], [0, 0.15, 0], '#a3aebf'));
      p.push(box([3.8, 0.06, 0.12], [0, 0.3, -1.24], '#ffb547'));
      for (const x of [-0.75, 0.75]) for (const z of [0.7, -0.75]) p.push(box([0.13, 2.7, 0.13], [x, 1.65, z], ACCENT));
      for (const z of [0.7, -0.75]) p.push(box([1.63, 0.14, 0.14], [0, 3.0, z], ACCENT));
      p.push(box([0.24, 0.16, 3.7], [0, 3.14, -0.45], ACCENT));
      p.push(box([0.1, 0.7, 0.1], [0, 3.5, 0.5], ACCENT));
      p.push(box([0.05, 0.05, 2.5], [0, 3.52, -0.7], '#5b6b88', [0.27, 0, 0]));
      p.push(box([0.36, 0.32, 0.42], [0.4, 2.8, 0.95], '#eef2fb'));
      p.push(box([0.3, 0.16, 0.03], [0.4, 2.82, 0.73], '#8ec1ee'));
      p.push(box([0.44, 0.1, 0.44], [0, 3.02, -0.2], '#273349'));
      p.push(box([0.03, 1.2, 0.03], [0, 2.4, -0.2], '#10151f'));
      p.push(box([0.84, 0.07, 0.46], [0, 1.78, -0.2], '#f2b01e'));
      p.push(box([0.8, 0.3, 0.42], [0, 1.6, -0.2], CONTAINER_COLORS[2]!));
      const stack: [number, number, number, number][] = [
        [-1.35, 0.45, 0.55, 3],
        [-1.35, 0.75, 0.55, 1],
        [-1.3, 0.45, 1.02, 4],
        [1.35, 0.45, 0.6, 5],
        [1.3, 0.75, 0.6, 0],
        [1.35, 0.45, -0.3, 1],
      ];
      for (const [x, y, z, c] of stack) p.push(box([0.8, 0.3, 0.42], [x, y, z], CONTAINER_COLORS[c]!));
      for (const x of [-1.6, 1.6]) p.push(cyl(0.07, 0.07, 0.2, 8, [x, 0.4, -1.1], '#10151f'));
      return { parts: p, accent: '#ff8a4c' };
    }
    case 'warehouse': {
      p.push(box([5.2, 0.06, 3.6], [0, 0.03, 0.2], '#aab4c3'));
      p.push(box([5, 2.1, 2.6], [0, 1.11, -0.2], '#eef1f6'));
      p.push(box([5.2, 0.16, 2.8], [0, 2.24, -0.2], ACCENT));
      p.push(box([5.0, 0.2, 0.04], [0, 1.8, 1.11], ACCENT));
      for (const x of [-1.6, 0, 1.6]) {
        p.push(box([1.1, 1.3, 0.05], [x, 0.72, 1.11], x === 0 ? '#1b2740' : '#5b6b88'));
        p.push(box([1.3, 0.22, 0.2], [x, 0.17, 1.2], '#7d8798'));
      }
      p.push(box([0.7, 0.36, 0.5], [2.0, 0.24, 1.7], '#d9a45b', [0, 0.3, 0]));
      p.push(box([0.6, 0.3, 0.45], [2.05, 0.57, 1.68], '#c98f45', [0, 0.1, 0]));
      return { parts: p, accent: '#0f766e' };
    }
    case 'store': {
      // Shopfront: display window and door under a striped awning, sign board on the parapet.
      p.push(box([2.9, 0.06, 2.5], [0, 0.03, 0.15], '#c9d1dc'));
      p.push(box([2.6, 1.7, 1.8], [0, 0.91, -0.15], '#f6f1ea'));
      p.push(box([2.7, 0.14, 1.9], [0, 1.83, -0.15], '#d8cfc2'));
      p.push(box([1.5, 0.36, 0.08], [0, 2.02, 0.7], ACCENT));
      p.push(box([1.2, 0.8, 0.04], [-0.5, 0.75, 0.76], '#8ec1ee'));
      p.push(box([1.26, 0.06, 0.07], [-0.5, 0.33, 0.77], '#5a3d2b'));
      p.push(box([0.6, 1.1, 0.04], [0.8, 0.61, 0.76], '#5a3d2b'));
      p.push(box([0.44, 0.5, 0.05], [0.8, 0.8, 0.77], '#8ec1ee'));
      // awning: alternating accent / white strips sloping away from the wall
      for (let i = 0; i < 8; i++) {
        p.push(box([0.325, 0.05, 0.75], [-1.1375 + i * 0.325, 1.32, 1.05], i % 2 ? '#ffffff' : ACCENT, [0.36, 0, 0]));
      }
      p.push(box([0.26, 0.26, 0.26], [1.2, 0.19, 1.15], '#d9a45b'));
      p.push(cyl(0.11, 0.09, 0.26, 8, [-1.25, 0.19, 1.15], '#8a6a4c'));
      p.push(blob(0.2, [-1.25, 0.46, 1.15], '#2f9c6a'));
      return { parts: p, accent: '#be185d' };
    }
    case 'office': {
      p.push(box([2.4, 0.06, 2.4], [0, 0.03, 0], '#c9d1dc'));
      p.push(box([1.8, 3.4, 1.8], [0, 1.76, 0], '#dfe6f0'));
      for (let i = 0; i < 5; i++) {
        p.push(box([1.84, 0.3, 1.5], [0, 0.85 + i * 0.6, 0], '#8ec1ee'));
        p.push(box([1.5, 0.3, 1.84], [0, 0.85 + i * 0.6, 0], '#8ec1ee'));
      }
      p.push(box([1.95, 0.14, 1.95], [0, 3.53, 0], ACCENT));
      p.push(box([0.6, 0.3, 0.6], [0.3, 3.75, -0.3], '#8794b0'));
      p.push(box([0.7, 0.5, 0.1], [0, 0.31, 0.92], '#273349'));
      p.push(box([1.0, 0.08, 0.4], [0, 0.62, 1.05], ACCENT));
      return { parts: p, accent: '#40557f' };
    }
    case 'customs': {
      // Gate: a canopy across the lane, an officer's booth, and a lowered barrier with its signal.
      p.push(box([3.4, 0.05, 2.8], [0, 0.025, 0], '#aab4c3'));
      p.push(box([3.4, 0.02, 1.5], [0, 0.06, 0.2], '#566176'));
      for (const z of [-0.75, 1.15]) p.push(box([0.16, 2.3, 0.16], [0.2, 1.2, z], '#8794b0'));
      p.push(box([1.5, 0.2, 2.5], [0.2, 2.4, 0.2], ACCENT));
      p.push(box([0.04, 0.2, 2.5], [-0.56, 2.4, 0.2], '#ffb547'));
      p.push(box([0.9, 1.3, 0.8], [0.9, 0.7, -0.95], '#eef1f6'));
      p.push(box([1.0, 0.1, 0.9], [0.9, 1.4, -0.95], '#40557f'));
      p.push(box([0.5, 0.4, 0.04], [0.9, 0.9, -0.54], '#8ec1ee'));
      p.push(box([0.14, 0.8, 0.14], [-0.5, 0.45, -0.6], '#eef2fb'));
      for (let i = 0; i < 4; i++) p.push(box([0.07, 0.09, 0.42], [-0.5, 0.8, -0.39 + i * 0.42], i % 2 ? '#eef2fb' : '#ff6b7a'));
      p.push(box([0.2, 0.5, 0.2], [-0.5, 1.2, -0.6], '#10151f'));
      p.push(box([0.24, 0.16, 0.24], [-0.5, 1.32, -0.6], '#ff6b7a'));
      p.push(box([0.24, 0.16, 0.24], [-0.5, 1.09, -0.6], '#1f3d2b'));
      p.push(cyl(0.0, 0.1, 0.28, 8, [-1.2, 0.19, 1.1], '#ff8a4c'));
      return { parts: p, accent: '#2c3d5e' };
    }
    case 'depot': {
      // Vehicle depot: a low shed with two roller doors, a fuel tank and a parked trailer.
      p.push(box([4.2, 0.06, 3.2], [0, 0.03, 0.2], '#aab4c3'));
      p.push(box([3.0, 1.4, 2.0], [-0.5, 0.76, -0.3], '#e3e8ef'));
      p.push(cyl(1.0, 1.0, 3.04, 12, [-0.5, 1.46, -0.3], ACCENT, [0, 0, HALF_PI]));
      for (const x of [-1.2, 0.2]) p.push(box([1.1, 1.05, 0.05], [x, 0.58, 0.71], '#5b6b88'));
      for (const x of [-1.2, 0.2]) for (let i = 0; i < 3; i++) p.push(box([1.1, 0.03, 0.06], [x, 0.35 + i * 0.3, 0.72], '#7d8798'));
      p.push(cyl(0.32, 0.32, 1.1, 10, [1.6, 0.66, -0.6], '#eef2fb'));
      p.push(cyl(0.34, 0.34, 0.08, 10, [1.6, 1.0, -0.6], ACCENT));
      p.push(box([0.5, 0.1, 0.5], [1.6, 0.1, -0.6], '#7d8798'));
      p.push(box([0.6, 0.5, 1.3], [1.55, 0.47, 0.95], CONTAINER_COLORS[3]!));
      p.push(box([0.5, 0.06, 1.4], [1.55, 0.19, 0.95], '#273349'));
      for (const z of [0.5, 1.4]) for (const x of [1.3, 1.8]) p.push(cyl(0.1, 0.1, 0.07, 8, [x, 0.13, z], '#10151f', [0, 0, HALF_PI]));
      return { parts: p, accent: '#b45309' };
    }
    case 'pin': {
      p.push(cyl(0.13, 0.0, 0.3, 6, [0, 0.15, 0], ACCENT));
      p.push(blob(0.15, [0, 0.38, 0], ACCENT));
      p.push(cyl(0.2, 0.2, 0.012, 16, [0, 0.006, 0], '#3d4a61'));
      return { parts: p, accent: '#16a34a' };
    }
    case 'box':
    default: {
      // A taped parcel on a pallet.
      for (const z of [-0.38, 0, 0.38]) p.push(box([1.0, 0.05, 0.16], [0, 0.025, z], '#8a6a4c'));
      for (const x of [-0.42, 0, 0.42]) p.push(box([0.14, 0.07, 0.92], [x, 0.085, 0], '#a17c56'));
      p.push(box([0.84, 0.66, 0.78], [0, 0.45, 0], '#d9a45b'));
      p.push(box([0.2, 0.664, 0.784], [0, 0.45, 0], ACCENT));
      p.push(box([0.28, 0.16, 0.01], [-0.22, 0.52, 0.392], '#fdf6e8'));
      return { parts: p, accent: '#c98f45' };
    }
  }
}

/** Fits body + accent to the unit box together: base on y = 0, centred on x/z, largest side 1. */
function normalise(body: THREE.BufferGeometry, accent: THREE.BufferGeometry | null): void {
  body.computeBoundingBox();
  const bounds = body.boundingBox!.clone();
  if (accent) {
    accent.computeBoundingBox();
    bounds.union(accent.boundingBox!);
  }
  const size = bounds.getSize(new THREE.Vector3());
  const centre = bounds.getCenter(new THREE.Vector3());
  const k = 1 / Math.max(size.x, size.y, size.z, 1e-6);
  for (const g of [body, accent]) {
    if (!g) continue;
    g.translate(-centre.x, -bounds.min.y, -centre.z);
    g.scale(k, k, k);
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
}

const cache = new Map<BuiltinShape, ShapeGeometry>();
onDisposeKit(() => {
  cache.forEach((s) => {
    s.body.dispose();
    s.accent?.dispose();
  });
  cache.clear();
});

export function isBuiltinShape(v: unknown): v is BuiltinShape {
  return typeof v === 'string' && (BUILTIN_SHAPES as readonly string[]).includes(v);
}

/** Shared by every instance of the shape; meshes using it must set dispose={null}. */
export function shapeGeometry(shape: BuiltinShape): ShapeGeometry {
  const key = isBuiltinShape(shape) ? shape : 'box';
  let hit = cache.get(key);
  if (!hit) {
    const { parts, accent: defaultAccent } = build(key);
    const body = fuse(parts.filter((x) => !x.accent).map((x) => x.g))!;
    const accent = fuse(parts.filter((x) => x.accent).map((x) => x.g));
    // The accent material is not vertex-coloured: drop nothing, it simply has no colour attribute.
    normalise(body, accent);
    hit = { body, accent, defaultAccent };
    cache.set(key, hit);
  }
  return hit;
}

/** What a moving thing of this shape travels on, for the live scene. */
export type Medium = 'water' | 'sky' | 'track' | 'road';
export function mediumOf(shape: BuiltinShape): Medium {
  return shape === 'ship' ? 'water' : shape === 'plane' ? 'sky' : shape === 'train' ? 'track' : 'road';
}

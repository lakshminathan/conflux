import { useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame } from '@react-three/fiber';
import type { Appearance, DomainConfig, PlaceTypeDef, Shipment, Site, StageDef } from '@conflux/shared';
import { modeOf, placeTypeOf, stageOf } from '../domain/useDomain.ts';
import { AppearanceObject } from '../three/AppearanceModel.tsx';
import { HALF_PI, discGeometry, flatMaterial, unitBlob, unitBox, unitCone, unitCylinder } from '../three/kit.ts';
import { CONTAINER_COLORS, mediumOf } from '../three/shapes.ts';
import type { Medium } from '../three/shapes.ts';
import { endName, endsOf, lower, safeColor } from './format.ts';
import { clamp } from './geo3d.ts';

type V3 = [number, number, number];
/** The instant shown when motion is reduced: far enough into every loop to look mid-action. */
const FROZEN_T = 2.2;

const seg = (u: number, a: number, b: number): number => clamp((u - a) / (b - a), 0, 1);
const ease = (x: number): number => x * x * (3 - 2 * x);
const easeIn = (x: number): number => x * x;
const easeOut = (x: number): number => 1 - (1 - x) * (1 - x);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const wrap = (v: number, half: number): number => ((((v + half) % (2 * half)) + 2 * half) % (2 * half)) - half;

function useAnim(reduced: boolean, fn: (t: number) => void): void {
  useFrame((state) => fn(reduced ? FROZEN_T : state.clock.elapsedTime));
}

// ───────────────────────────── primitives ─────────────────────────────

function B({ p, s, c, r, e }: { p: V3; s: V3; c: string; r?: V3; e?: string }) {
  return (
    <mesh dispose={null} geometry={unitBox()} material={flatMaterial(c, e)} position={p} scale={s} rotation={r} castShadow receiveShadow />
  );
}

function Cyl({ p, rad, h, c, r, seg: segments = 12 }: { p: V3; rad: number; h: number; c: string; r?: V3; seg?: number }) {
  return (
    <mesh
      dispose={null}
      geometry={unitCylinder(segments)}
      material={flatMaterial(c)}
      position={p}
      scale={[rad, h, rad]}
      rotation={r}
      castShadow
      receiveShadow
    />
  );
}

function Cone({ p, rad, h, c, seg: segments = 6, r }: { p: V3; rad: number; h: number; c: string; seg?: number; r?: V3 }) {
  return (
    <mesh dispose={null} geometry={unitCone(segments)} material={flatMaterial(c)} position={p} scale={[rad, h, rad]} rotation={r} castShadow />
  );
}

function Blob({ p, s, c }: { p: V3; s: number | V3; c: string }) {
  return <mesh dispose={null} geometry={unitBlob()} material={flatMaterial(c)} position={p} scale={s} castShadow />;
}

/** How something in a scene is drawn: a configured appearance and, for built-in shapes, its accent colour. */
interface Look {
  appearance: Appearance;
  color?: string;
}

/**
 * A building or vehicle of the scene. Always an AppearanceModel, so an uploaded GLB for a store,
 * a warehouse or a lorry shows up here exactly as it does on the globe. `size` is the length of
 * the longest side in scene units; `heading` turns it about the vertical (vehicles face +Z at 0).
 */
function Model({ look, p, size, heading = 0 }: { look: Look; p?: V3; size: number; heading?: number }) {
  return (
    <group position={p} rotation-y={heading} scale={size}>
      <AppearanceObject appearance={look.appearance} color={look.color} />
    </group>
  );
}

/** Scene size of a vehicle, by the built-in shape it is (or stands in for). */
function vehicleSize(look: Look): number {
  switch (look.appearance.shape) {
    case 'ship':
      return 4.6;
    case 'plane':
      return 3.8;
    case 'train':
      return 5;
    case 'lorry':
      return 2.6;
    case 'van':
      return 2;
    case 'box':
    case 'pin':
      return 1.1;
    default:
      return 2.2;
  }
}

function Tree({ p, h = 1 }: { p: V3; h?: number }) {
  return (
    <group position={p} scale={h}>
      <Cyl p={[0, 0.2, 0]} rad={0.06} h={0.4} c="#6b4a34" seg={6} />
      <Cone p={[0, 0.7, 0]} rad={0.36} h={0.8} c="#2f9c6a" />
      <Cone p={[0, 1.1, 0]} rad={0.26} h={0.6} c="#3bb87e" />
    </group>
  );
}

function House({ p, c = '#d8c3a5', roof = '#c0463f' }: { p: V3; c?: string; roof?: string }) {
  return (
    <group position={p}>
      <B p={[0, 0.4, 0]} s={[0.95, 0.8, 0.85]} c={c} />
      <Cone p={[0, 1.05, 0]} rad={0.8} h={0.5} c={roof} seg={4} r={[0, Math.PI / 4, 0]} />
      <B p={[0.18, 0.42, 0.43]} s={[0.24, 0.24, 0.03]} c="#8ec1ee" />
      <B p={[-0.2, 0.25, 0.43]} s={[0.2, 0.5, 0.03]} c="#5a3d2b" />
    </group>
  );
}

function Cloud({ s = 1 }: { s?: number }) {
  return (
    <group scale={s}>
      <Blob p={[0, 0, 0]} s={[0.7, 0.42, 0.5]} c="#ffffff" />
      <Blob p={[0.55, -0.05, 0.1]} s={[0.5, 0.32, 0.4]} c="#eef4fc" />
      <Blob p={[-0.5, -0.08, -0.05]} s={[0.45, 0.28, 0.36]} c="#f8fbff" />
    </group>
  );
}

function Ground({ c, y = 0 }: { c: string; y?: number }) {
  return (
    <mesh dispose={null} geometry={unitBox()} material={flatMaterial(c)} position={[0, y - 0.1, 0]} scale={[40, 0.2, 30]} receiveShadow />
  );
}

function Waves({ reduced, size, p, c, amp }: { reduced: boolean; size: [number, number]; p: V3; c: string; amp: number }) {
  const [w, d] = size;
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(w, d, Math.round(w * 1.6), Math.round(d * 1.6));
    g.rotateX(-HALF_PI);
    return g;
  }, [w, d]);
  const base = useMemo(() => Float32Array.from(geometry.attributes.position.array), [geometry]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useAnim(reduced, (t) => {
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = base[i * 3];
      const z = base[i * 3 + 2];
      pos.setY(i, Math.sin(x * 1.3 + t * 1.4) * amp + Math.sin(z * 1.7 + x * 0.45 + t * 1.05) * amp * 0.7);
    }
    pos.needsUpdate = true;
  });
  return <mesh dispose={null} geometry={geometry} material={flatMaterial(c)} position={p} receiveShadow />;
}

interface SceneProps {
  reduced: boolean;
}

interface TravelProps extends SceneProps {
  vehicle: Look;
}

// ───────────────────────────── in transit ─────────────────────────────

function SeaScene({ reduced, vehicle }: TravelProps) {
  const ship = useRef<THREE.Group>(null);
  const drift = useRef<(THREE.Group | null)[]>([]);
  const foam = useRef<(THREE.Mesh | null)[]>([]);
  const clouds = useRef<(THREE.Group | null)[]>([]);
  useAnim(reduced, (t) => {
    if (ship.current) {
      ship.current.position.y = 0.03 + Math.sin(t * 1.1 + 0.6) * 0.07;
      ship.current.rotation.z = Math.sin(t * 1.1) * 0.055;
      ship.current.rotation.x = Math.sin(t * 0.8 + 1) * 0.04;
    }
    drift.current.forEach((g, i) => {
      if (!g) return;
      g.position.x = wrap(i * 6.3 + 2 - t * 1.1, 10);
      g.position.y = Math.sin(t * 1.6 + i * 2) * 0.05;
      g.rotation.z = Math.sin(t * 1.3 + i) * 0.12;
    });
    foam.current.forEach((m, i) => {
      if (!m) return;
      const u = (t * 0.5 + i / 6) % 1;
      m.position.set(-2.2 - u * 3.6, 0.07 + Math.sin(t * 1.4 + i) * 0.03, (i % 2 ? 0.28 : -0.28) * (1 + u * 2.2));
      m.scale.setScalar(Math.max(0.001, 0.2 * (1 - u)));
    });
    clouds.current.forEach((g, i) => {
      if (g) g.position.x = wrap(i * 7 - 3 - t * 0.25, 12);
    });
  });
  return (
    <>
      <Waves reduced={reduced} size={[30, 20]} p={[0, 0, -3]} c="#3f8fd6" amp={0.1} />
      <group ref={ship}>
        <Model look={vehicle} size={vehicleSize(vehicle)} heading={HALF_PI} />
      </group>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <mesh
          key={i}
          ref={(m) => {
            foam.current[i] = m;
          }}
          dispose={null}
          geometry={unitBox()}
          material={flatMaterial('#f4f9ff')}
        />
      ))}
      {[0, 1, 2].map((i) => (
        <group
          key={i}
          ref={(g) => {
            drift.current[i] = g;
          }}
          position={[0, 0, i === 1 ? 2.3 : -2.6 - i]}
        >
          {i === 1 ? (
            <>
              <Cyl p={[0, 0.16, 0]} rad={0.16} h={0.3} c="#ff6b7a" seg={8} />
              <Cone p={[0, 0.5, 0]} rad={0.1} h={0.4} c="#eef2fb" />
            </>
          ) : (
            <>
              <Blob p={[0, 0.05, 0]} s={[1.1, 0.35, 0.8]} c="#3b6b5c" />
              <Cone p={[0.2, 0.7, 0]} rad={0.22} h={0.8} c="#2f9c6a" />
            </>
          )}
        </group>
      ))}
      {[0, 1, 2].map((i) => (
        <group
          key={i}
          ref={(g) => {
            clouds.current[i] = g;
          }}
          position={[0, 3.6 + i * 0.5, -5 - i * 1.5]}
        >
          <Cloud s={1.2 + i * 0.3} />
        </group>
      ))}
    </>
  );
}

function AirScene({ reduced, vehicle }: TravelProps) {
  const plane = useRef<THREE.Group>(null);
  const clouds = useRef<(THREE.Group | null)[]>([]);
  const layout = useMemo(
    () =>
      [
        [0, 0.4, -3, 1.6, 1.4],
        [5, 1.1, -5, 2.0, 1.0],
        [-6, 2.9, -6, 1.5, 0.8],
        [9, 3.3, -4, 1.1, 1.1],
        [-3, 0.1, 2.6, 1.0, 2.1],
        [7, 0.5, 2.0, 0.8, 2.4],
        [-9, 1.6, -2, 1.3, 1.5],
      ] as [number, number, number, number, number][],
    [],
  );
  useAnim(reduced, (t) => {
    if (plane.current) {
      plane.current.position.y = 1.9 + Math.sin(t * 0.9) * 0.12;
      plane.current.rotation.x = Math.sin(t * 0.6) * 0.09;
      plane.current.rotation.z = 0.03 + Math.sin(t * 0.9 + 1.2) * 0.025;
    }
    clouds.current.forEach((g, i) => {
      if (g) g.position.x = wrap(layout[i][0] - t * layout[i][4], 12);
    });
  });
  return (
    <>
      <mesh dispose={null} geometry={unitBox()} material={flatMaterial('#2f7cc4')} position={[0, -2.2, 0]} scale={[60, 0.2, 50]} />
      <group ref={plane} position={[0, 1.9, 0]}>
        <Model look={vehicle} p={[0, -0.4, 0]} size={vehicleSize(vehicle)} heading={HALF_PI} />
      </group>
      {layout.map(([, y, z, s], i) => (
        <group
          key={i}
          ref={(g) => {
            clouds.current[i] = g;
          }}
          position={[0, y, z]}
        >
          <Cloud s={s} />
        </group>
      ))}
    </>
  );
}

function RailScene({ reduced, vehicle }: TravelProps) {
  const train = useRef<THREE.Group>(null);
  const sleepers = useRef<(THREE.Mesh | null)[]>([]);
  const scenery = useRef<(THREE.Group | null)[]>([]);
  const speed = 3.2;
  useAnim(reduced, (t) => {
    if (train.current) {
      train.current.position.y = 0.09 + Math.abs(Math.sin(t * 9)) * 0.008;
      train.current.rotation.x = Math.sin(t * 4.5) * 0.006;
    }
    sleepers.current.forEach((m, i) => {
      if (m) m.position.x = wrap(i * 0.8 - t * speed, 9.6);
    });
    scenery.current.forEach((g, i) => {
      if (g) g.position.x = wrap(i * 2.9 - t * speed, 10.15);
    });
  });
  return (
    <>
      <Ground c="#8fc487" />
      <B p={[0, 0.02, 0]} s={[40, 0.04, 1.3]} c="#7d8798" />
      {Array.from({ length: 24 }, (_, i) => (
        <mesh
          key={i}
          ref={(m) => {
            sleepers.current[i] = m;
          }}
          dispose={null}
          geometry={unitBox()}
          material={flatMaterial('#6b4a34')}
          position={[0, 0.05, 0]}
          scale={[0.16, 0.04, 1]}
          receiveShadow
        />
      ))}
      {[-0.34, 0.34].map((z) => (
        <B key={z} p={[0, 0.085, z]} s={[40, 0.035, 0.05]} c="#e3e8f0" />
      ))}
      <group ref={train}>
        <Model look={vehicle} size={vehicleSize(vehicle)} heading={HALF_PI} />
      </group>
      {Array.from({ length: 7 }, (_, i) => (
        <group
          key={i}
          ref={(g) => {
            scenery.current[i] = g;
          }}
        >
          {i % 3 === 0 ? (
            <>
              <B p={[0, 0.9, -1.2]} s={[0.07, 1.8, 0.07]} c="#6b4a34" />
              <B p={[0, 1.65, -1.2]} s={[0.07, 0.07, 0.7]} c="#6b4a34" />
            </>
          ) : (
            <Tree p={[0, 0, -2 - (i % 2) * 0.9]} h={1 + (i % 3) * 0.25} />
          )}
          {i % 2 === 0 && <Blob p={[0.8, 0.1, 1.9]} s={[0.4, 0.25, 0.35]} c="#2f9c6a" />}
        </group>
      ))}
      <Blob p={[-5, -0.4, -7]} s={[5, 1.8, 3]} c="#74b380" />
      <Blob p={[4, -0.5, -8]} s={[6, 2.2, 3]} c="#67a673" />
    </>
  );
}

function RoadScene({ reduced, urban, vehicle }: TravelProps & { urban: boolean }) {
  const lorry = useRef<THREE.Group>(null);
  const dashes = useRef<(THREE.Mesh | null)[]>([]);
  const scenery = useRef<(THREE.Group | null)[]>([]);
  const speed = 2.8;
  useAnim(reduced, (t) => {
    if (lorry.current) {
      lorry.current.position.y = Math.abs(Math.sin(t * 7)) * 0.012;
      lorry.current.rotation.x = Math.sin(t * 3.5) * 0.008;
    }
    dashes.current.forEach((m, i) => {
      if (m) m.position.x = wrap(i * 1.6 - t * speed, 9.6);
    });
    scenery.current.forEach((g, i) => {
      if (g) g.position.x = wrap(i * 2.55 - t * speed, 10.2);
    });
  });
  const houseColors = ['#d8c3a5', '#c9d3e6', '#e5b9a0', '#b8d1c0'];
  return (
    <>
      <Ground c={urban ? '#b4bfcd' : '#8fc487'} />
      <B p={[0, 0.01, 0.1]} s={[40, 0.02, 2]} c="#566176" />
      {[-0.86, 1.06].map((z) => (
        <B key={z} p={[0, 0.022, z]} s={[40, 0.01, 0.05]} c="#f1f4f8" />
      ))}
      {Array.from({ length: 12 }, (_, i) => (
        <mesh
          key={i}
          ref={(m) => {
            dashes.current[i] = m;
          }}
          dispose={null}
          geometry={unitBox()}
          material={flatMaterial('#eef2fb')}
          position={[0, 0.024, 0.1]}
          scale={[0.7, 0.01, 0.06]}
        />
      ))}
      <group ref={lorry}>
        <Model look={vehicle} p={[0, 0, 0.55]} size={vehicleSize(vehicle)} heading={HALF_PI} />
      </group>
      {Array.from({ length: 8 }, (_, i) => (
        <group
          key={i}
          ref={(g) => {
            scenery.current[i] = g;
          }}
        >
          {(urban ? i % 3 !== 2 : i % 4 === 0) ? (
            <House p={[0, 0, -2.1 - (i % 2) * 0.5]} c={houseColors[i % 4]} roof={i % 2 ? '#c0463f' : '#40557f'} />
          ) : (
            <Tree p={[0, 0, -1.9 - (i % 2) * 0.8]} h={0.95 + (i % 3) * 0.2} />
          )}
          {urban && i % 2 === 0 && (
            <>
              <B p={[1.2, 0.7, -1.05]} s={[0.05, 1.4, 0.05]} c="#8794b0" />
              <B p={[1.2, 1.4, -0.9]} s={[0.1, 0.05, 0.3]} c="#ffd27a" e="#ffd27a" />
            </>
          )}
          {i % 2 === 1 && <Blob p={[0.6, 0.08, 2.1]} s={[0.36, 0.22, 0.3]} c="#2f9c6a" />}
        </group>
      ))}
      <Blob p={[-4, -0.5, -8]} s={[6, 2, 3]} c={urban ? '#a9b8cd' : '#74b380'} />
      <Blob p={[5, -0.5, -9]} s={[7, 2.4, 3]} c={urban ? '#9aabc3' : '#67a673'} />
    </>
  );
}

// ───────────────────────────── inspection ─────────────────────────────

/**
 * A checkpoint: the subject drives up to a barrier, waits for the signal and is let through.
 * When it is held (the stage is configured as an exception) it stays put under a flashing red light.
 */
function InspectionScene({ reduced, held, subject, post }: SceneProps & { held: boolean; subject: Look; post: Look }) {
  const lorry = useRef<THREE.Group>(null);
  const arm = useRef<THREE.Group>(null);
  const red = useRef<THREE.Mesh>(null);
  const green = useRef<THREE.Mesh>(null);
  const stopX = -1.8;
  useAnim(reduced, (t) => {
    let x = stopX;
    let raise = 0;
    let go = false;
    let redOn = true;
    if (held) {
      redOn = reduced || Math.sin(t * 5) > -0.2;
    } else {
      const u = (t / 10) % 1;
      if (u < 0.3) x = lerp(-10, stopX, easeOut(seg(u, 0, 0.3)));
      else if (u >= 0.6 && u < 0.92) x = lerp(stopX, 10, easeIn(seg(u, 0.6, 0.92)));
      else if (u >= 0.92) x = 10;
      raise = u < 0.5 ? 0 : u < 0.6 ? ease(seg(u, 0.5, 0.6)) : u < 0.9 ? 1 : 1 - ease(seg(u, 0.9, 1));
      go = u >= 0.5 && u < 0.9;
      redOn = !go;
    }
    if (lorry.current) {
      lorry.current.position.x = x;
      lorry.current.visible = x < 9.9;
      lorry.current.position.y = Math.sin(t * 15) * 0.004;
    }
    if (arm.current) arm.current.rotation.x = -raise * 1.35;
    if (red.current) red.current.material = redOn ? flatMaterial('#ff6b7a', '#ff3b4f') : flatMaterial('#4a2a30');
    if (green.current) green.current.material = go ? flatMaterial('#5fe08a', '#2fd16a') : flatMaterial('#1f3d2b');
  });
  return (
    <>
      <Ground c="#b4bfcd" />
      <B p={[0, 0.01, 0]} s={[40, 0.02, 2]} c="#566176" />
      <B p={[0.25, 0.024, 0]} s={[0.12, 0.01, 2]} c="#eef2fb" />
      {/* Signal on a mast beside the barrier; the lamps wrap the housing so they read from any side. */}
      <B p={[0.25, 1.25, -1.1]} s={[0.07, 0.8, 0.07]} c="#8794b0" />
      <B p={[0.25, 1.9, -1.1]} s={[0.2, 0.56, 0.2]} c="#10151f" />
      <mesh ref={red} dispose={null} geometry={unitBox()} material={flatMaterial('#ff6b7a', '#ff3b4f')} position={[0.25, 2.03, -1.1]} scale={[0.25, 0.17, 0.25]} />
      <mesh ref={green} dispose={null} geometry={unitBox()} material={flatMaterial('#1f3d2b')} position={[0.25, 1.78, -1.1]} scale={[0.25, 0.17, 0.25]} />
      {/* The post itself: the place this is happening at (its own model when it has one). */}
      <Model look={post} p={[2.6, 0, -3.1]} size={3.4} />
      <B p={[0.25, 0.45, -1.1]} s={[0.14, 0.9, 0.14]} c="#eef2fb" />
      <group ref={arm} position={[0.25, 0.85, -1.1]}>
        {[0, 1, 2, 3, 4].map((i) => (
          <B key={i} p={[0, 0, 0.22 + i * 0.44]} s={[0.07, 0.09, 0.44]} c={i % 2 ? '#eef2fb' : '#ff6b7a'} />
        ))}
      </group>
      {[-0.5, 1.6].map((x) => (
        <Cone key={x} p={[x, 0.14, 1.25]} rad={0.1} h={0.28} c="#ff8a4c" seg={8} />
      ))}
      <group ref={lorry} position={[stopX, 0, 0]}>
        <Model look={subject} size={vehicleSize(subject)} heading={HALF_PI} />
      </group>
      {held && (
        <>
          <B p={[-1.9, 0.2, 1.5]} s={[0.4, 0.4, 0.4]} c="#d9a45b" />
          <B p={[-2.4, 0.2, 1.65]} s={[0.4, 0.4, 0.4]} c="#c98f45" r={[0, 0.4, 0]} />
        </>
      )}
      <Tree p={[4.2, 0, -2.6]} h={1.2} />
      <Tree p={[-4.6, 0, -2.2]} />
    </>
  );
}

// ───────────────────────────── at a place ─────────────────────────────

/** Flashing red lamp on a mast: the treatment every exception stage gets, whatever the scene. */
function Beacon({ reduced, p }: SceneProps & { p: V3 }) {
  const lamp = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  useAnim(reduced, (t) => {
    const on = reduced || Math.sin(t * 5) > -0.2;
    if (lamp.current) lamp.current.material = on ? flatMaterial('#ff6b7a', '#ff3b4f') : flatMaterial('#4a2a30');
    if (ring.current) ring.current.visible = on;
  });
  return (
    <group position={p}>
      <B p={[0, 0.06, 0]} s={[0.36, 0.12, 0.36]} c="#566176" />
      <B p={[0, 0.85, 0]} s={[0.08, 1.5, 0.08]} c="#8794b0" />
      <B p={[0, 1.62, 0]} s={[0.24, 0.1, 0.24]} c="#10151f" />
      <mesh ref={lamp} dispose={null} geometry={unitBox()} material={flatMaterial('#ff6b7a', '#ff3b4f')} position={[0, 1.8, 0]} scale={[0.26, 0.26, 0.26]} />
      <mesh ref={ring} dispose={null} geometry={discGeometry()} material={flatMaterial('#f6a5b0')} position={[0, 0.02, 0]} scale={1.1} receiveShadow />
    </group>
  );
}

type Activity = 'load' | 'unload' | 'idle' | 'done';

/**
 * Something happening at a place: the place's own model, optionally a vehicle beside it (moored on
 * water when it is a ship, on rails when it is a train), and goods moving between the two.
 */
function PlaceScene({
  reduced,
  place,
  vehicle,
  activity,
  exception,
}: SceneProps & { place: Look; vehicle: Look | undefined; activity: Activity; exception: boolean }) {
  const medium: Medium | undefined = vehicle ? mediumOf(vehicle.appearance.shape) : undefined;
  const water = medium === 'water';
  const groundY = water ? 0.4 : 0;
  const size = vehicle ? vehicleSize(vehicle) : 0;

  // Where the vehicle stands, and the two ends of the path goods travel.
  const vehiclePos: V3 = water ? [1.2, 0, -3.1] : medium === 'sky' ? [2.9, 0, 0.3] : medium === 'track' ? [1.9, 0.06, 1.5] : [2.5, 0, 1.3];
  const door: V3 = [-0.7, groundY + 0.35, 0.9];
  const cargo: V3 = vehicle ? [vehiclePos[0] - (water ? 0.6 : size * 0.18), vehiclePos[1] + size * (water ? 0.24 : 0.3), vehiclePos[2]] : [2.1, groundY + 0.55, 1.2];
  const from = activity === 'unload' ? cargo : door;
  const to = activity === 'unload' ? door : cargo;
  const moving = !exception && (activity === 'load' || activity === 'unload');

  const crates = useRef<(THREE.Mesh | null)[]>([]);
  const body = useRef<THREE.Group>(null);
  const badge = useRef<THREE.Group>(null);
  useAnim(reduced, (t) => {
    if (moving) {
      crates.current.forEach((m, i) => {
        if (!m) return;
        const u = (t * 0.16 + i / 4) % 1;
        const k = ease(u);
        m.position.set(lerp(from[0], to[0], k), lerp(from[1], to[1], k) + Math.sin(Math.PI * u) * 1.5, lerp(from[2], to[2], k));
        m.scale.setScalar(Math.max(0.001, 0.3 * ease(seg(u, 0, 0.08)) * (1 - ease(seg(u, 0.9, 0.98)))));
        m.rotation.y = u * 2.4;
      });
    }
    if (body.current) {
      if (water) {
        body.current.position.y = Math.sin(t * 0.9) * 0.03;
        body.current.rotation.z = Math.sin(t * 0.7) * 0.012;
      } else if (moving) {
        // The vehicle settles a little each time something lands on it.
        const land = ((t * 0.16 + 0.05) * 4) % 1;
        body.current.position.y = -Math.exp(-land * 7) * 0.02;
      }
    }
    if (badge.current) {
      badge.current.position.y = groundY + 2.5 + Math.sin(t * 1.4) * 0.1;
      badge.current.rotation.y = Math.sin(t * 0.7) * 0.5;
    }
  });

  return (
    <>
      {water ? (
        <>
          <B p={[0, groundY / 2, 2.2]} s={[40, groundY, 7.2]} c="#a3aebf" />
          <B p={[0, groundY - 0.03, -1.36]} s={[40, 0.1, 0.16]} c="#ffb547" />
          <Waves reduced={reduced} size={[26, 12]} p={[0, 0.14, -7.4]} c="#3f8fd6" amp={0.05} />
          {[-3.2, 3.6].map((x) => (
            <Cyl key={x} p={[x, groundY + 0.12, -1.2]} rad={0.09} h={0.24} c="#10151f" seg={8} />
          ))}
        </>
      ) : (
        <>
          <Ground c="#b4bfcd" />
          <B p={[0.6, 0.005, 1.1]} s={[9.5, 0.02, 3.8]} c="#98a4b6" />
        </>
      )}
      {medium === 'track' && (
        <>
          <B p={[0, 0.02, 1.5]} s={[40, 0.04, 1.2]} c="#7d8798" />
          {[-0.34, 0.34].map((dz) => (
            <B key={dz} p={[0, 0.06, 1.5 + dz]} s={[40, 0.035, 0.05]} c="#e3e8f0" />
          ))}
        </>
      )}

      <Model look={place} p={[-2.5, groundY, -0.9]} size={4.2} />

      {vehicle ? (
        <group ref={body}>
          <Model look={vehicle} p={vehiclePos} size={size} heading={medium === 'sky' ? HALF_PI - 0.5 : HALF_PI} />
        </group>
      ) : (
        <>
          {/* No vehicle in this stage: goods gather on (or leave from) a pallet stack. */}
          <B p={[2.1, groundY + 0.05, 1.2]} s={[1.5, 0.1, 1.1]} c="#8a6a4c" />
          <B p={[1.8, groundY + 0.3, 1.1]} s={[0.4, 0.4, 0.4]} c="#d9a45b" />
          <B p={[2.35, groundY + 0.3, 1.3]} s={[0.4, 0.4, 0.4]} c="#c98f45" r={[0, 0.3, 0]} />
          <B p={[2.1, groundY + 0.3, 0.85]} s={[0.4, 0.4, 0.4]} c="#d9a45b" r={[0, 0.15, 0]} />
        </>
      )}

      {moving &&
        [0, 1, 2, 3].map((i) => (
          <mesh
            key={i}
            ref={(m) => {
              crates.current[i] = m;
            }}
            dispose={null}
            geometry={unitBox()}
            material={flatMaterial(CONTAINER_COLORS[i % CONTAINER_COLORS.length]!)}
            castShadow
          />
        ))}

      {activity === 'done' && !exception && (
        <group ref={badge} position={[2.1, groundY + 2.5, 1.2]}>
          <Cyl p={[0, 0, 0]} rad={0.56} h={0.1} c="#1f6f45" r={[HALF_PI, 0, 0]} seg={20} />
          <B p={[-0.17, -0.1, 0.07]} s={[0.3, 0.11, 0.06]} c="#7df0a3" e="#2fd16a" r={[0, 0, -0.8]} />
          <B p={[0.1, 0.03, 0.07]} s={[0.56, 0.11, 0.06]} c="#7df0a3" e="#2fd16a" r={[0, 0, 0.95]} />
        </group>
      )}
      {exception && <Beacon reduced={reduced} p={[0.5, groundY, 2.3]} />}

      <Tree p={[5.2, groundY, 0.2]} h={1.2} />
      <Tree p={[-5.4, groundY, 1.6]} h={1.05} />
      {!water && <Tree p={[4.6, 0, -2.6]} h={1.35} />}
    </>
  );
}

/** The 'asset' scene: just the relevant model, on a turntable. */
function TurntableScene({ reduced, subject, size, exception }: SceneProps & { subject: Look; size: number; exception: boolean }) {
  const spin = useRef<THREE.Group>(null);
  useAnim(reduced, (t) => {
    if (spin.current) spin.current.rotation.y = t * 0.35;
  });
  return (
    <>
      <Ground c="#c3ccd9" />
      <mesh dispose={null} geometry={unitCylinder(40)} material={flatMaterial('#eef1f6')} position={[0, 0.06, 0]} scale={[3.1, 0.12, 3.1]} receiveShadow castShadow />
      <group ref={spin} position={[0, 0.12, 0]}>
        <Model look={subject} size={size} />
      </group>
      {exception && <Beacon reduced={reduced} p={[3.4, 0, 1.6]} />}
    </>
  );
}

// ───────────────────────────── choosing the scene ─────────────────────────────

type View = 'place' | 'quay' | 'water' | 'sky' | 'track' | 'road' | 'inspection' | 'asset';

interface Plan {
  view: View;
  stage: StageDef;
  vehicle: Look;
  /** The place the scene is set at (origin, destination or current, by the stage's behaviour). */
  place: Look;
  placeName: string;
  showVehicle: boolean;
  activity: Activity;
  exception: boolean;
  urban: boolean;
  caption: string;
}

function typeLook(type: PlaceTypeDef): Look {
  return { appearance: type.appearance, color: safeColor(type.color) };
}

/** When an item is not linked to a place, the scene borrows the look of a place type that plays that part. */
function standIn(domain: DomainConfig, part: 'source' | 'destination' | 'waypoint'): Look {
  const type =
    domain.placeTypes.find((t) => t.role === part) ?? domain.placeTypes.find((t) => t.role === 'both') ?? placeTypeOf(domain, undefined);
  return typeLook(type);
}

function siteLook(domain: DomainConfig, site: Site): Look {
  return { appearance: site.appearance, color: safeColor(placeTypeOf(domain, site.typeId).color) };
}

/**
 * Everything the live scene shows follows from configuration: the stage's scene (or, for 'auto',
 * its behaviour), the vehicle of the stage or transport mode, and the places the item is linked to.
 */
export function planScene(s: Shipment, domain: DomainConfig, sites: ReadonlyMap<string, Site>): Plan {
  const stage = stageOf(domain, s.stage);
  const mode = modeOf(domain, s.mode);
  const ends = endsOf(s, sites);
  const vehicle: Look = { appearance: stage.appearance ?? mode.appearance };
  const medium = mediumOf(vehicle.appearance.shape);
  const from = endName(s.origin, ends.originSite);
  const to = endName(s.destination, ends.destSite);

  const here =
    stage.behavior === 'at_origin'
      ? { look: ends.originSite ? siteLook(domain, ends.originSite) : standIn(domain, 'source'), name: from }
      : stage.behavior === 'at_destination'
        ? { look: ends.destSite ? siteLook(domain, ends.destSite) : standIn(domain, 'destination'), name: to }
        : {
            look: ends.currentSite ? siteLook(domain, ends.currentSite) : standIn(domain, 'waypoint'),
            name: ends.currentSite?.name ?? '',
          };

  // A problem state is whatever the configuration flags as one; a status text is free wording and decides nothing.
  const exception = !!stage.exception;
  const travel: View = medium === 'water' ? 'water' : medium === 'sky' ? 'sky' : medium === 'track' ? 'track' : 'road';
  const auto: View = stage.behavior === 'moving' ? travel : 'place';
  const scene = stage.scene === 'auto' ? undefined : stage.scene;
  const at = here.name ? ` at ${here.name}` : '';

  let view: View = auto;
  let activity: Activity = 'idle';
  let showVehicle = stage.behavior === 'at_place' || !!stage.appearance;
  let caption = `${stage.label}${at}`;
  let urban = false;

  const travelCaption = `${stage.label}: travelling by ${lower(mode.label)} to ${to}`;
  if (scene === undefined) {
    if (stage.behavior === 'moving') caption = travelCaption;
    else if (stage.behavior === 'at_origin') activity = 'load';
    else if (stage.behavior === 'at_destination') activity = 'done';
  } else if (scene === 'travel') {
    view = travel;
    caption = travelCaption;
  } else if (scene === 'delivery') {
    view = 'road';
    urban = true;
    caption = `${stage.label}: on the way to ${to}`;
  } else if (scene === 'loading') {
    activity = 'load';
  } else if (scene === 'arrived') {
    activity = 'done';
  } else if (scene === 'quayside') {
    view = 'quay';
    showVehicle = true;
    // Goods move towards the vehicle in the first half of the journey and off it in the second.
    activity = stage.progress < 0.5 ? 'load' : 'unload';
  } else if (scene === 'inspection') {
    view = 'inspection';
  } else if (scene === 'asset') {
    view = 'asset';
    if (stage.behavior === 'moving') caption = travelCaption;
  }
  if (exception) caption = `Needs attention — ${caption}`;

  return { view, stage, vehicle, place: here.look, placeName: here.name, showVehicle, activity, exception, urban, caption };
}

export function sceneCaption(s: Shipment, domain: DomainConfig, sites: ReadonlyMap<string, Site>): string {
  return planScene(s, domain, sites).caption;
}

const BOX_LOOK: Look = { appearance: { shape: 'box' } };

const _look = new THREE.Vector3();
const VIEW_DIR = new THREE.Vector3(6.6, 4.6, 8.6).normalize();

/** Camera distance and look-at point that frame each scene. */
const FRAMING: Record<View, { dist: number; target: V3 }> = {
  place: { dist: 13, target: [0, 1.5, 0] },
  quay: { dist: 14.5, target: [0, 1.5, -0.5] },
  water: { dist: 11.5, target: [0, 0.9, 0] },
  sky: { dist: 11, target: [0, 1.7, 0] },
  track: { dist: 10.5, target: [0, 0.8, 0] },
  road: { dist: 10.5, target: [0, 0.8, 0] },
  inspection: { dist: 12, target: [0.4, 1.2, -0.4] },
  asset: { dist: 9.5, target: [0, 1.25, 0] },
};

function CameraDrift({ reduced, view }: { reduced: boolean; view: View }) {
  useFrame((state) => {
    const t = reduced ? 0 : state.clock.elapsedTime;
    const { dist, target } = FRAMING[view];
    state.camera.position
      .copy(VIEW_DIR)
      .multiplyScalar(dist)
      .add(_look.set(target[0] + Math.sin(t * 0.21) * 0.9, target[1] + Math.sin(t * 0.16) * 0.3, target[2] + Math.cos(t * 0.21) * 0.5));
    state.camera.lookAt(_look.set(target[0], target[1], target[2]));
  });
  return null;
}

export function Diorama({
  shipment,
  domain,
  sites,
  reduced,
}: {
  shipment: Shipment;
  domain: DomainConfig;
  sites: ReadonlyMap<string, Site>;
  reduced: boolean;
}) {
  const plan = planScene(shipment, domain, sites);
  const { view, vehicle, place, exception } = plan;
  const sky = view === 'sky' ? '#bcdcf8' : view === 'water' || view === 'quay' ? '#cfe6f8' : '#dbe7f3';
  let scene: ReactNode;
  switch (view) {
    case 'water':
      scene = <SeaScene reduced={reduced} vehicle={vehicle} />;
      break;
    case 'sky':
      scene = <AirScene reduced={reduced} vehicle={vehicle} />;
      break;
    case 'track':
      scene = <RailScene reduced={reduced} vehicle={vehicle} />;
      break;
    case 'road':
      scene = <RoadScene reduced={reduced} urban={plan.urban} vehicle={vehicle} />;
      break;
    case 'inspection':
      scene = (
        <InspectionScene
          reduced={reduced}
          held={exception}
          // Only something that drives can pull up to a barrier; otherwise it is the goods themselves that are checked.
          subject={mediumOf(vehicle.appearance.shape) === 'road' ? vehicle : BOX_LOOK}
          post={place}
        />
      );
      break;
    case 'asset': {
      const moving = plan.stage.behavior === 'moving';
      scene = <TurntableScene reduced={reduced} subject={moving ? vehicle : place} size={moving ? 4.2 : 4.6} exception={exception} />;
      break;
    }
    default:
      scene = (
        <PlaceScene
          reduced={reduced}
          place={place}
          vehicle={plan.showVehicle ? vehicle : undefined}
          activity={plan.activity}
          exception={exception}
        />
      );
  }
  // Travel scenes mark an exception too: the same red lamp, by the side of the way.
  const travelBeacon = exception && (view === 'water' || view === 'sky' || view === 'track' || view === 'road');
  const look = (l: Look): string => `${l.appearance.shape}:${l.appearance.assetId ?? ''}`;
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      frameloop={reduced ? 'demand' : 'always'}
      camera={{ position: [6.6, 4.6, 8.6], fov: 27, near: 0.1, far: 90 }}
      gl={{ antialias: true }}
    >
      <color attach="background" args={[sky]} />
      <fog attach="fog" args={[sky, 17, 38]} />
      <ambientLight intensity={0.75} />
      <hemisphereLight args={['#ffffff', '#b9c5d6', 1.3]} />
      <directionalLight
        castShadow
        position={[5, 9, 6]}
        color="#fff3dd"
        intensity={2.3}
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-9}
        shadow-camera-right={9}
        shadow-camera-top={9}
        shadow-camera-bottom={-9}
        shadow-camera-near={1}
        shadow-camera-far={30}
        shadow-bias={-0.0005}
      />
      <CameraDrift reduced={reduced} view={view} />
      <group key={`${view}:${plan.activity}:${plan.showVehicle}:${exception}:${look(vehicle)}:${look(place)}`}>
        {scene}
        {travelBeacon && <Beacon reduced={reduced} p={view === 'sky' ? [2.6, -0.4, 2.2] : [2.4, 0, 2.4]} />}
      </group>
    </Canvas>
  );
}

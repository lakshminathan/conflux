import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef, RefObject } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { Appearance, DomainConfig, ModeDef, Shipment, Site, StageDef } from '@conflux/shared';
import { modeOf, placeTypeOf, stageOf } from '../domain/useDomain.ts';
import { AppearanceObject } from '../three/AppearanceModel.tsx';
import {
  cachedMaterial,
  discGeometry,
  glowMaterial,
  hitMaterial,
  hitSphere,
  noRaycast,
  puckGeometry,
  pulseMaterial,
  ringGeometry,
} from '../three/kit.ts';
import { countryIndexFor, drawEarth } from './earthTexture.ts';
import type { Tint } from './earthTexture.ts';
import { endName, endsOf, safeColor, shipmentKey, siteKey } from './format.ts';
import { SURFACE_LIFT, buildRoute, clamp, latLngToVec3, shipmentDir, shipmentT, slerpUnit, validPlace } from './geo3d.ts';
import type { Route } from './geo3d.ts';

export interface GlobeProps {
  /** Items to draw (already filtered). */
  shipments: Shipment[];
  /** Places to draw (already filtered). */
  sites: Site[];
  /** Every known place, for resolving the places an item is linked to. */
  allSites: ReadonlyMap<string, Site>;
  domain: DomainConfig;
  selectedKey: string | null;
  hoveredKey: string | null;
  selectedSiteKey: string | null;
  hoveredSiteKey: string | null;
  onSelect: (s: Shipment) => void;
  onHover: (key: string | null) => void;
  onSelectSite: (s: Site) => void;
  onHoverSite: (key: string | null) => void;
  reduced: boolean;
  onContextLost: (lost: boolean) => void;
}

// Marker colours tuned for a pale globe: saturated enough to read on the light land and sea.
const AMBER = '#d97706';
const TEAL = '#0b8477';
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const RED = '#c4203b';

type LabelPart = 'origin' | 'dest' | 'main' | 'site';
type LabelEls = Map<string, HTMLDivElement>;
type AnchorMap = Map<string, THREE.Vector3>;
const labelId = (key: string, part: LabelPart): string => `${key}\u0001${part}`;

/**
 * Labels are plain DOM nodes over the canvas, positioned every frame from inside the scene
 * (see LabelDriver). drei's <Html> was avoided on purpose: it synchronously unmounts a React
 * root whenever a label disappears, which React reports as an error on every hover-out.
 */
export function GlobeCanvas(props: GlobeProps) {
  const { onContextLost, shipments, sites, allSites, domain, selectedKey, hoveredKey, selectedSiteKey, hoveredSiteKey } = props;
  const labelEls = useRef<LabelEls>(new Map());
  const anchors = useRef<AnchorMap>(new Map());
  const labelled = useMemo(
    () =>
      shipments.filter((s) => {
        const key = shipmentKey(s);
        return key === selectedKey || key === hoveredKey;
      }),
    [shipments, selectedKey, hoveredKey],
  );
  const labelledSites = useMemo(
    () =>
      sites.filter((s) => {
        const key = siteKey(s);
        return key === selectedSiteKey || key === hoveredSiteKey;
      }),
    [sites, selectedSiteKey, hoveredSiteKey],
  );
  const bind = (id: string) => (el: HTMLDivElement | null) => {
    if (el) labelEls.current.set(id, el);
    else labelEls.current.delete(id);
  };
  return (
    <div className="trk-canvas-wrap">
      <Canvas
        flat
        dpr={[1, 2]}
        camera={{ position: [1.75, 1.5, -3.0], fov: 38, near: 0.05, far: 200 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          const el = gl.domElement;
          el.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            onContextLost(true);
          });
          el.addEventListener('webglcontextrestored', () => onContextLost(false));
        }}
      >
        <Scene {...props} anchors={anchors} />
        <LabelDriver labelled={labelled} labelledSites={labelledSites} allSites={allSites} labelEls={labelEls} anchors={anchors} />
      </Canvas>
      <div className="trk-labels" aria-hidden="true">
        {labelled.map((s) => {
          const key = shipmentKey(s);
          const ends = endsOf(s, allSites);
          const stage = stageOf(domain, s.stage);
          return (
            <div key={key}>
              <div ref={bind(labelId(key, 'origin'))} className="trk-label trk-label-origin">
                {endName(s.origin, ends.originSite)}
              </div>
              <div ref={bind(labelId(key, 'dest'))} className="trk-label trk-label-dest">
                {endName(s.destination, ends.destSite)}
              </div>
              <div
                ref={bind(labelId(key, 'main'))}
                className="trk-label trk-label-main"
                style={{ borderColor: stage.exception ? RED : safeColor(modeOf(domain, s.mode).color) }}
              >
                <strong>{s.id}</strong>
                <span>{stage.label}</span>
              </div>
            </div>
          );
        })}
        {labelledSites.map((site) => {
          const key = siteKey(site);
          const type = placeTypeOf(domain, site.typeId);
          return (
            <div key={key} ref={bind(labelId(key, 'site'))} className="trk-label trk-label-main" style={{ borderColor: safeColor(type.color) }}>
              <strong className="trk-label-name">{site.name}</strong>
              <span>{type.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const _anchor = new THREE.Vector3();
const _ndc = new THREE.Vector3();

function LabelDriver({
  labelled,
  labelledSites,
  allSites,
  labelEls,
  anchors,
}: {
  labelled: Shipment[];
  labelledSites: Site[];
  allSites: ReadonlyMap<string, Site>;
  labelEls: RefObject<LabelEls>;
  anchors: RefObject<AnchorMap>;
}) {
  // Route ends are resolved when the labelled set changes, not per frame.
  const ends = useMemo(() => labelled.map((s) => ({ key: shipmentKey(s), ...endsOf(s, allSites) })), [labelled, allSites]);
  const siteKeys = useMemo(() => labelledSites.map((s) => ({ key: siteKey(s), anchorKey: siteAnchorKey(siteKey(s)), site: s })), [labelledSites]);
  useFrame((state) => {
    const { camera, size } = state;
    const put = (id: string, world: THREE.Vector3 | undefined): void => {
      const el = labelEls.current.get(id);
      if (!el) return;
      // On the far side once the point drops below the camera's horizon on the unit sphere.
      if (!world || world.dot(camera.position) / world.length() < 1) {
        el.style.opacity = '0';
        return;
      }
      _ndc.copy(world).project(camera);
      const x = (_ndc.x * 0.5 + 0.5) * size.width;
      const y = (-_ndc.y * 0.5 + 0.5) * size.height;
      el.style.opacity = '1';
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
    };
    for (const e of ends) {
      put(labelId(e.key, 'origin'), latLngToVec3(e.origin.lat, e.origin.lng, 1 + SURFACE_LIFT, _anchor));
      put(labelId(e.key, 'dest'), latLngToVec3(e.destination.lat, e.destination.lng, 1 + SURFACE_LIFT, _anchor));
      put(labelId(e.key, 'main'), anchors.current.get(e.key));
    }
    for (const e of siteKeys) {
      put(labelId(e.key, 'site'), anchors.current.get(e.anchorKey) ?? latLngToVec3(e.site.lat, e.site.lng, 1.03, _anchor));
    }
  });
  return null;
}

const siteAnchorKey = (key: string): string => `site\u0002${key}`;

const NO_POINT = Number.NaN;

function Scene({
  shipments,
  sites,
  allSites,
  domain,
  selectedKey,
  hoveredKey,
  selectedSiteKey,
  hoveredSiteKey,
  onSelect,
  onHover,
  onSelectSite,
  onHoverSite,
  reduced,
  anchors,
}: GlobeProps & { anchors: RefObject<AnchorMap> }) {
  const globeRef = useRef<THREE.Mesh>(null);

  const tints = useMemo(() => {
    const m = new Map<number, Tint>();
    for (const s of shipments) {
      const o = countryIndexFor(s.origin);
      const d = countryIndexFor(s.destination);
      if (o >= 0) m.set(o, m.get(o) === 'dest' || m.get(o) === 'both' ? 'both' : 'origin');
      if (d >= 0) m.set(d, m.get(d) === 'origin' || m.get(d) === 'both' ? 'both' : 'dest');
    }
    return m;
  }, [shipments]);

  const selected = selectedKey ? shipments.find((s) => shipmentKey(s) === selectedKey) : undefined;
  const selectedSite = selectedSiteKey ? (sites.find((s) => siteKey(s) === selectedSiteKey) ?? allSites.get(selectedSiteKey)) : undefined;
  const focusKey = selectedSite ? `site:${selectedSiteKey}` : selected ? selectedKey : null;
  // Fly only when the selection changes, not on every position update of what is selected.
  const focus = useMemo(() => {
    if (selectedSite) return latLngToVec3(selectedSite.lat, selectedSite.lng);
    if (!selected) return null;
    const ends = endsOf(selected, allSites);
    const stage = stageOf(domain, selected.stage);
    const route = buildRoute(ends.origin, ends.destination, modeOf(domain, selected.mode).path === 'arc');
    return shipmentDir(selected, route, stage.behavior, ends.currentSite);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  // Places that always get their full model: the selection, what the pointer is on, and the selected item's own places.
  const pinned = useMemo(() => {
    const keys = new Set<string>();
    if (selectedSiteKey) keys.add(selectedSiteKey);
    if (hoveredSiteKey) keys.add(hoveredSiteKey);
    if (selected) for (const id of [selected.originSiteId, selected.destSiteId, selected.currentSiteId]) if (id) keys.add(id);
    return keys;
  }, [selectedSiteKey, hoveredSiteKey, selected]);

  useEffect(
    () => () => {
      document.body.style.cursor = '';
    },
    [],
  );

  const hasSelection = !!selectedKey || !!selectedSiteKey;
  return (
    <>
      {/* No scene background: the canvas is transparent over the pale gradient of .trk-root. */}
      <ambientLight intensity={1.9} />
      <CameraRig focus={focus} focusKey={focusKey} hasSelection={hasSelection} reduced={reduced} />
      <ViewOffset drawerOpen={hasSelection} reduced={reduced} />
      <Earth meshRef={globeRef} tints={tints} />
      <Atmosphere />
      <Graticule />
      <SitesLayer
        sites={sites}
        domain={domain}
        selectedSiteKey={selectedSiteKey}
        hoveredSiteKey={hoveredSiteKey}
        pinned={pinned}
        onSelectSite={onSelectSite}
        onHoverSite={onHoverSite}
        anchors={anchors}
      />
      {shipments.map((s) => {
        const key = shipmentKey(s);
        const related =
          selectedSiteKey !== null && (s.originSiteId === selectedSiteKey || s.destSiteId === selectedSiteKey || s.currentSiteId === selectedSiteKey);
        const state: EntityState =
          key === selectedKey ? 'selected' : key === hoveredKey ? 'hovered' : selectedKey || (selectedSiteKey && !related) ? 'dimmed' : 'normal';
        const ends = endsOf(s, allSites);
        return (
          <ShipmentEntity
            key={key}
            shipment={s}
            stage={stageOf(domain, s.stage)}
            mode={modeOf(domain, s.mode)}
            oLat={ends.origin.lat}
            oLng={ends.origin.lng}
            dLat={ends.destination.lat}
            dLng={ends.destination.lng}
            cLat={ends.currentSite?.lat ?? NO_POINT}
            cLng={ends.currentSite?.lng ?? NO_POINT}
            state={state}
            onSelect={onSelect}
            onHover={onHover}
            anchors={anchors}
            reduced={reduced}
          />
        );
      })}
    </>
  );
}

// ───────────────────────────── camera ─────────────────────────────

const _dir = new THREE.Vector3();
const _offset = new THREE.Vector3();

function CameraRig({
  focus,
  focusKey,
  hasSelection,
  reduced,
}: {
  focus: THREE.Vector3 | null;
  focusKey: string | null;
  hasSelection: boolean;
  reduced: boolean;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const light = useRef<THREE.DirectionalLight>(null);
  const fly = useRef<THREE.Vector3 | null>(null);
  const flyDist = useRef(2.4);
  const busy = useRef(false);
  const idleSince = useRef(-Infinity);
  const camera = useThree((s) => s.camera);

  useEffect(() => {
    if (!focus) return;
    fly.current = focus.clone();
    flyDist.current = clamp(camera.position.length(), 1.9, 2.7);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  useFrame((state, dt) => {
    const cam = state.camera;
    const c = controls.current;
    if (c) c.autoRotate = !reduced && !hasSelection && !busy.current && performance.now() - idleSince.current > 3000;
    const target = fly.current;
    if (target) {
      const dist = cam.position.length();
      _dir.copy(cam.position).divideScalar(dist);
      const k = reduced ? 1 : 1 - Math.exp(-Math.min(dt, 0.1) * 3.2);
      slerpUnit(_dir, target, k, _dir);
      const next = dist + (flyDist.current - dist) * k;
      cam.position.copy(_dir).multiplyScalar(next);
      cam.lookAt(0, 0, 0);
      if (_dir.dot(target) > 0.999995 && Math.abs(next - flyDist.current) < 0.004) fly.current = null;
    }
    if (light.current) {
      _offset.set(-0.9, 1.1, 0.2).applyQuaternion(cam.quaternion).multiplyScalar(cam.position.length() * 0.6);
      light.current.position.copy(cam.position).add(_offset);
    }
  });

  return (
    <>
      <directionalLight ref={light} intensity={1.9} />
      <OrbitControls
        ref={controls}
        enablePan={false}
        enableDamping
        dampingFactor={0.08}
        rotateSpeed={0.45}
        zoomSpeed={0.6}
        minDistance={1.35}
        maxDistance={5.2}
        autoRotateSpeed={0.3}
        onStart={() => {
          busy.current = true;
          fly.current = null;
        }}
        onEnd={() => {
          busy.current = false;
          idleSince.current = performance.now();
        }}
      />
    </>
  );
}

/**
 * Shifts the projection so the globe sits in the middle of the space the overlay panels
 * leave free. Widths mirror tracking.css (.trk-left 340px, .trk-right 420px, 16px gutters) and so
 * do the breakpoints, which are measured on the tracker itself (the canvas fills .trk-root), not on
 * the viewport: the app's nav column sits beside it.
 */
const TRK_COMPACT_W = 760;
const TRK_NARROW_W = 1100;
function ViewOffset({ drawerOpen, reduced }: { drawerOpen: boolean; reduced: boolean }) {
  const shift = useRef<number | null>(null);
  useFrame((state, dt) => {
    const cam = state.camera;
    if (!(cam instanceof THREE.PerspectiveCamera)) return;
    const { width, height } = state.size;
    const left = width > TRK_COMPACT_W && !(drawerOpen && width <= TRK_NARROW_W) ? 356 : 0;
    const right = drawerOpen && width > TRK_COMPACT_W ? 436 : 0;
    const want = width - left - right > 240 ? (left - right) / 2 : 0;
    const cur = shift.current;
    if (cur !== null && Math.abs(cur - want) < 0.5 && cam.view?.fullWidth === width && cam.view?.fullHeight === height) return;
    const next = cur === null || reduced ? want : cur + (want - cur) * Math.min(1, dt * 5);
    shift.current = Math.abs(next - want) < 0.5 ? want : next;
    cam.setViewOffset(width, height, -shift.current, 0, width, height);
  });
  return null;
}

// ───────────────────────────── globe ─────────────────────────────

const EARTH_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const EARTH_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uRim;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec3 base = texture2D(uMap, vUv).rgb;
    float ndv = clamp(dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
    float fres = pow(1.0 - ndv, 3.0);
    // Pale globe: gentle limb shading, then a cool rim tint so the silhouette stays defined on a light page.
    vec3 col = mix(base * (0.9 + 0.1 * ndv), uRim, fres * 0.42);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

const ATMO_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    // Back faces only: 0 at the outer silhouette, rising toward the globe's limb.
    float d = clamp(-dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
    float glow = smoothstep(0.0, 0.52, d);
    gl_FragColor = vec4(uColor, glow * glow * 0.34);
    #include <colorspace_fragment>
  }
`;

function Earth({ meshRef, tints }: { meshRef: RefObject<THREE.Mesh | null>; tints: Map<number, Tint> }) {
  const gl = useThree((s) => s.gl);
  const { canvas, texture, material, geometry } = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4096;
    canvas.height = 2048;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
    const material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: texture }, uRim: { value: new THREE.Color('#7e9cc4') } },
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
    });
    const geometry = new THREE.SphereGeometry(1, 96, 64);
    return { canvas, texture, material, geometry };
  }, [gl]);

  useEffect(
    () => () => {
      texture.dispose();
      material.dispose();
      geometry.dispose();
    },
    [texture, material, geometry],
  );

  const signature = useMemo(
    () =>
      [...tints]
        .sort((a, b) => a[0] - b[0])
        .map(([i, t]) => `${i}${t[0]}`)
        .join(','),
    [tints],
  );
  useEffect(() => {
    drawEarth(canvas, tints);
    texture.needsUpdate = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, canvas, texture]);

  const stop = (e: ThreeEvent<MouseEvent>): void => e.stopPropagation();
  return (
    <mesh
      ref={meshRef}
      geometry={geometry}
      material={material}
      dispose={null}
      onPointerOver={stop}
      onPointerMove={stop}
      onClick={stop}
    />
  );
}

function Atmosphere() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color('#8fb4e6') } },
        vertexShader: EARTH_VERT,
        fragmentShader: ATMO_FRAG,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
      }),
    [],
  );
  const geometry = useMemo(() => new THREE.SphereGeometry(1.16, 64, 48), []);
  useEffect(
    () => () => {
      material.dispose();
      geometry.dispose();
    },
    [material, geometry],
  );
  return <mesh geometry={geometry} material={material} dispose={null} raycast={noRaycast} />;
}

function Graticule() {
  const { geometry, material } = useMemo(() => {
    const pts: number[] = [];
    const v = new THREE.Vector3();
    const w = new THREE.Vector3();
    const r = 1.0015;
    const seg = (lat1: number, lng1: number, lat2: number, lng2: number): void => {
      latLngToVec3(lat1, lng1, r, v);
      latLngToVec3(lat2, lng2, r, w);
      pts.push(v.x, v.y, v.z, w.x, w.y, w.z);
    };
    for (let lng = -180; lng < 180; lng += 15) for (let lat = -80; lat < 80; lat += 4) seg(lat, lng, lat + 4, lng);
    for (let lat = -75; lat <= 75; lat += 15) for (let lng = -180; lng < 180; lng += 4) seg(lat, lng, lat, lng + 4);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const material = new THREE.LineBasicMaterial({ color: '#5d7896', transparent: true, opacity: 0.16, depthWrite: false });
    return { geometry, material };
  }, []);
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  return <lineSegments geometry={geometry} material={material} dispose={null} raycast={noRaycast} />;
}

// ───────────────────────────── shipments ─────────────────────────────

const ROUTE_VERT = /* glsl */ `
  uniform float uWidth;
  varying float vT;
  void main() {
    vT = uv.x;
    // The tube is built hair-thin; its radial normals inflate it to a zoom-dependent width.
    vec3 p = position + normal * uWidth;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const ROUTE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uProgress;
  uniform float uOpacity;
  uniform float uDashes;
  varying float vT;
  void main() {
    float travelled = 1.0 - step(uProgress, vT);
    float dash = step(0.45, fract(vT * uDashes));
    float head = exp(-pow((uProgress - vT) * 28.0, 2.0)) * travelled;
    float alpha = mix(0.62 * dash, 1.0, travelled) * uOpacity;
    if (alpha < 0.01) discard;
    // Travelled: full-strength mode colour, deepening at the head. Remaining: the same hue, lighter.
    vec3 col = mix(mix(uColor, vec3(1.0), 0.28), uColor, travelled) * (1.0 - head * 0.35);
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
  }
`;

function buildTube(route: Route): THREE.TubeGeometry | null {
  if (route.angle < 1e-4) return null;
  const n = 72;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) pts.push(route.pointAt(i / n, new THREE.Vector3()));
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n, 0.0003, 5, false);
}

type EntityState = 'normal' | 'hovered' | 'selected' | 'dimmed';

const PIN: Appearance = { shape: 'pin' };
const BOX: Appearance = { shape: 'box' };

/**
 * What an item looks like on the globe. Travelling (or stopped on the way) it is its vehicle: the
 * stage's own look when it has one, otherwise the transport mode's. Waiting at the origin it is a
 * parcel, and at the destination a pin — unless the stage says otherwise.
 */
function itemAppearance(stage: StageDef, mode: ModeDef): Appearance {
  if (stage.appearance) return stage.appearance;
  if (stage.behavior === 'at_destination') return PIN;
  if (stage.behavior === 'at_origin') return BOX;
  return mode.appearance;
}

interface EntityProps {
  shipment: Shipment;
  stage: StageDef;
  mode: ModeDef;
  /** Route ends (the linked places' coordinates when the item has them) and the current place, NaN when none. */
  oLat: number;
  oLng: number;
  dLat: number;
  dLng: number;
  cLat: number;
  cLng: number;
  state: EntityState;
  onSelect: (s: Shipment) => void;
  onHover: (key: string | null) => void;
  /** Where each label should sit; written every frame, read by LabelDriver. */
  anchors: RefObject<AnchorMap>;
  reduced: boolean;
}

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _basis = new THREE.Matrix4();

const ROUTE_OPACITY: Record<EntityState, number> = { normal: 0.85, hovered: 1, selected: 1, dimmed: 0.14 };
const VEHICLE_SCALE: Record<EntityState, number> = { normal: 1, hovered: 1.3, selected: 1.5, dimmed: 0.85 };

const ShipmentEntity = memo(function ShipmentEntity({
  shipment: s,
  stage,
  mode,
  oLat,
  oLng,
  dLat,
  dLng,
  cLat,
  cLng,
  state,
  onSelect,
  onHover,
  anchors,
  reduced,
}: EntityProps) {
  const arc = mode.path === 'arc';
  const route = useMemo(() => buildRoute({ lat: oLat, lng: oLng }, { lat: dLat, lng: dLng }, arc), [oLat, oLng, dLat, dLng, arc]);
  const color = safeColor(mode.color);
  const behavior = stage.behavior;

  const tube = useMemo(() => buildTube(route), [route]);
  useEffect(() => () => tube?.dispose(), [tube]);

  const routeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(color) },
          uProgress: { value: 0 },
          uOpacity: { value: 0 },
          uWidth: { value: 0.003 },
          uDashes: { value: Math.max(6, Math.round(route.angle * 38)) },
        },
        vertexShader: ROUTE_VERT,
        fragmentShader: ROUTE_FRAG,
        transparent: true,
        depthWrite: false,
      }),
    [color, route],
  );
  useEffect(() => () => routeMat.dispose(), [routeMat]);

  const target = useMemo(() => {
    const current = Number.isFinite(cLat) && Number.isFinite(cLng) ? { lat: cLat, lng: cLng } : undefined;
    return { t: shipmentT(s, route, behavior, current), dir: shipmentDir(s, route, behavior, current) };
  }, [s, route, behavior, cLat, cLng]);

  const ends = useMemo(() => {
    const lift = 1 + SURFACE_LIFT * 0.5;
    return {
      originPos: route.a.clone().multiplyScalar(lift),
      destPos: route.b.clone().multiplyScalar(lift),
      originQuat: new THREE.Quaternion().setFromUnitVectors(Y_AXIS, route.a),
      destQuat: new THREE.Quaternion().setFromUnitVectors(Y_AXIS, route.b),
    };
  }, [route]);

  const current = useRef<{ t: number; dir: THREE.Vector3 } | null>(null);
  const vehicleRef = useRef<THREE.Group>(null);
  const originRef = useRef<THREE.Mesh>(null);
  const destRef = useRef<THREE.Group>(null);
  const pulseRef = useRef<THREE.Mesh>(null);

  const look = itemAppearance(stage, mode);
  // A parcel or pin has no colour of its own: it takes the stage's. Vehicles keep their livery.
  const lookColor = look === PIN || look === BOX ? safeColor(stage.color) : undefined;
  // A parcel or pin is a compact block where a vehicle is long and thin: drawn smaller to weigh the same on screen.
  const lookSize = look === PIN || look === BOX ? 0.55 : look.shape === 'van' || look.shape === 'box' || look.shape === 'pin' ? 0.7 : 1;
  const moving = behavior === 'moving';
  const stopped = behavior === 'at_place';
  const exception = !!stage.exception;
  const dim = state === 'dimmed';
  const labelled = state === 'selected' || state === 'hovered';
  const pulseMat = pulseMaterial(exception ? RED : color);
  const key = shipmentKey(s);
  useEffect(() => {
    const map = anchors.current;
    return () => {
      map.delete(key);
    };
  }, [anchors, key]);

  useFrame((frame, dt) => {
    const cur = current.current ?? (current.current = { t: target.t, dir: target.dir.clone() });
    const k = reduced ? 1 : 1 - Math.exp(-Math.min(dt, 0.1) * 2.2);
    cur.t += (target.t - cur.t) * k;
    slerpUnit(cur.dir, target.dir, k, cur.dir);

    const dist = frame.camera.position.length();
    const g = vehicleRef.current;
    if (g) {
      g.position.copy(cur.dir).multiplyScalar(1 + route.lift(cur.t));
      route.tangentAt(cur.t, _fwd);
      _right.crossVectors(cur.dir, _fwd);
      if (_right.lengthSq() < 1e-8) _right.set(0, 1, 0).cross(cur.dir);
      _right.normalize();
      if (arc && moving) {
        // Anything travelling a raised arc pitches with its climb and descent. Everything else —
        // surface traffic, and whatever is stopped at a place — stands on the surface instead.
        _up.crossVectors(_fwd, _right).normalize();
      } else {
        _up.copy(cur.dir);
        _fwd.crossVectors(_right, _up).normalize();
      }
      _basis.makeBasis(_right, _up, _fwd);
      g.quaternion.setFromRotationMatrix(_basis);
      const scale = clamp(dist * 0.036, 0.04, 0.14) * VEHICLE_SCALE[state] * lookSize;
      g.scale.setScalar(scale);
      let anchor = anchors.current.get(key);
      if (!anchor) anchors.current.set(key, (anchor = new THREE.Vector3()));
      anchor.copy(g.position).addScaledVector(cur.dir, scale * 0.95);
    }

    const markerScale = clamp(dist * 0.0085, 0.008, 0.034) * (labelled ? 1.5 : 1);
    originRef.current?.scale.setScalar(markerScale);
    destRef.current?.scale.setScalar(markerScale);

    const pulse = pulseRef.current;
    if (pulse) {
      const phase = reduced ? 0.35 : (frame.clock.elapsedTime * 0.7) % 1;
      pulse.scale.setScalar(0.5 + phase * 0.6);
      pulseMat.opacity = (1 - phase) * 0.75;
    }

    const u = routeMat.uniforms;
    u.uProgress.value = cur.t;
    u.uOpacity.value += (ROUTE_OPACITY[state] - u.uOpacity.value) * (reduced ? 1 : Math.min(1, dt * 6));
    u.uWidth.value = clamp(dist, 1.3, 5.2) * 0.0011 * (state === 'selected' ? 1.9 : state === 'hovered' ? 1.5 : 1);
  });


  return (
    <group>
      {tube && (
        <mesh geometry={tube} material={routeMat} dispose={null} raycast={noRaycast} frustumCulled={false} renderOrder={2} />
      )}

      <mesh
        ref={originRef}
        geometry={ringGeometry(0.55, 1)}
        material={glowMaterial(AMBER, dim ? 0.14 : 0.9)}
        dispose={null}
        position={ends.originPos}
        quaternion={ends.originQuat}
        raycast={noRaycast}
        renderOrder={3}
      />
      <group ref={destRef} position={ends.destPos} quaternion={ends.destQuat}>
        <mesh
          geometry={ringGeometry(0.7, 1)}
          material={glowMaterial(TEAL, dim ? 0.14 : 0.9)}
          dispose={null}
          raycast={noRaycast}
          renderOrder={3}
        />
        <mesh
          geometry={discGeometry()}
          material={glowMaterial(TEAL, dim ? 0.14 : 0.9)}
          dispose={null}
          scale={0.36}
          raycast={noRaycast}
          renderOrder={3}
        />
      </group>

      <group ref={vehicleRef}>
        <AppearanceObject appearance={look} color={lookColor} dim={dim} />
        <mesh
          geometry={hitSphere()}
          material={hitMaterial()}
          dispose={null}
          position={[0, 0.18, 0]}
          onPointerOver={(e) => {
            e.stopPropagation();
            document.body.style.cursor = 'pointer';
            onHover(key);
          }}
          onPointerOut={() => {
            document.body.style.cursor = '';
            onHover(null);
          }}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(s);
          }}
        />
        {(stopped || exception || state === 'selected') && !dim && (
          <mesh
            ref={pulseRef}
            geometry={ringGeometry(0.82, 1)}
            material={pulseMat}
            dispose={null}
            position={[0, 0.012, 0]}
            raycast={noRaycast}
            renderOrder={3}
          />
        )}
      </group>

    </group>
  );
});

// ───────────────────────────── places ─────────────────────────────

/** Closer than this the places near the centre of the view are drawn as their full models. */
const NEAR_DIST = 2.9;
const MAX_FULL = 28;
const MARKER_LIFT = SURFACE_LIFT * 0.4;
const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scl = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _col = new THREE.Color();
const EVERYWHERE = new THREE.Sphere(new THREE.Vector3(), 1.5);

/** Radius of a place's puck: grows with distance so it keeps its size on screen, a little smaller when the globe is crowded. */
function markerRadius(dist: number, count: number): number {
  return clamp(dist * 0.0052, 0.0045, 0.022) * (count > 120 ? 0.8 : 1);
}

/** Size of a place's full model: about the same on screen at any zoom, within limits. */
function modelScale(dist: number): number {
  return clamp(dist * 0.016, 0.014, 0.05);
}

function markerMaterial(): THREE.MeshBasicMaterial {
  // White: each instance's colour (its place type) multiplies in.
  return cachedMaterial('siteMarker', () => new THREE.MeshBasicMaterial({ color: '#ffffff' }));
}
function haloMaterial(): THREE.MeshBasicMaterial {
  return cachedMaterial('siteHalo', () => new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.92, depthWrite: false }));
}

interface SitesLayerProps {
  sites: Site[];
  domain: DomainConfig;
  selectedSiteKey: string | null;
  hoveredSiteKey: string | null;
  pinned: ReadonlySet<string>;
  onSelectSite: (s: Site) => void;
  onHoverSite: (key: string | null) => void;
  anchors: RefObject<AnchorMap>;
}

/**
 * Every place is one instance of two instanced meshes (a coloured puck on a white halo): two draw
 * calls however many places there are. Only the few that matter right now — selected, hovered,
 * linked to the selected item, or near the centre of a zoomed-in view — also mount their full model.
 */
function SitesLayer({ sites, domain, selectedSiteKey, hoveredSiteKey, pinned, onSelectSite, onHoverSite, anchors }: SitesLayerProps) {
  const count = sites.length;
  // Instanced meshes have a fixed capacity: grow in powers of two and remount only when it is exceeded.
  const capacity = Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(1, count))));
  const pucks = useRef<THREE.InstancedMesh>(null);
  const halos = useRef<THREE.InstancedMesh>(null);
  const dirty = useRef(true);
  const lastDist = useRef(0);
  const [near, setNear] = useState<readonly string[]>([]);
  const nearSig = useRef('');
  const sinceScan = useRef(1);

  const layout = useMemo(() => {
    const dirs = new Float32Array(count * 3);
    const quats = new Float32Array(count * 4);
    const keys: string[] = [];
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    sites.forEach((site, i) => {
      latLngToVec3(site.lat, site.lng, 1, v);
      q.setFromUnitVectors(Y_AXIS, v);
      v.toArray(dirs, i * 3);
      q.toArray(quats, i * 4);
      keys.push(siteKey(site));
    });
    return { dirs, quats, keys, dots: new Float32Array(count), picks: [] as number[] };
  }, [sites, count]);

  const typeColors = useMemo(() => sites.map((site) => safeColor(placeTypeOf(domain, site.typeId).color)), [sites, domain]);

  useLayoutEffect(() => {
    for (const mesh of [pucks.current, halos.current]) {
      if (!mesh) continue;
      mesh.count = count;
      mesh.boundingSphere = EVERYWHERE;
    }
    const mesh = pucks.current;
    if (mesh && count > 0) {
      for (let i = 0; i < count; i++) mesh.setColorAt(i, _col.set(typeColors[i]!));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    dirty.current = true;
  }, [count, capacity, typeColors, layout]);

  const selectedIndex = selectedSiteKey ? layout.keys.indexOf(selectedSiteKey) : -1;
  const hoveredIndex = hoveredSiteKey ? layout.keys.indexOf(hoveredSiteKey) : -1;
  useEffect(() => {
    dirty.current = true;
  }, [selectedIndex, hoveredIndex]);

  useFrame((state, dt) => {
    const dist = state.camera.position.length();

    // Instance matrices depend only on the zoom level: recompute when it moves, not every frame.
    if (dirty.current || Math.abs(dist - lastDist.current) > lastDist.current * 0.004) {
      dirty.current = false;
      lastDist.current = dist;
      const puck = pucks.current;
      const halo = halos.current;
      if (puck && halo) {
        const r = markerRadius(dist, count);
        const { dirs, quats } = layout;
        for (let i = 0; i < count; i++) {
          const k = i === selectedIndex ? 1.7 : i === hoveredIndex ? 1.4 : 1;
          _quat.fromArray(quats, i * 4);
          _pos.fromArray(dirs, i * 3).multiplyScalar(1 + MARKER_LIFT);
          _m4.compose(_pos, _quat, _scl.set(r * k, r * k * 0.45, r * k));
          puck.setMatrixAt(i, _m4);
          _pos.fromArray(dirs, i * 3).multiplyScalar(1 + MARKER_LIFT * 0.5);
          _m4.compose(_pos, _quat, _scl.set(r * k * 1.45, 1, r * k * 1.45));
          halo.setMatrixAt(i, _m4);
        }
        puck.instanceMatrix.needsUpdate = true;
        halo.instanceMatrix.needsUpdate = true;
      }
    }

    // A few times a second, decide which places are close enough to deserve their full model.
    sinceScan.current += dt;
    if (sinceScan.current < 0.3) return;
    sinceScan.current = 0;
    const { dirs, dots, picks, keys } = layout;
    picks.length = 0;
    if (dist < NEAR_DIST && count > 0) {
      _cam.copy(state.camera.position).divideScalar(dist);
      // The closer the camera, the narrower the cap of the globe that counts as "near".
      const minDot = Math.cos(clamp((dist - 1) * 0.42, 0.1, 0.62));
      for (let i = 0; i < count; i++) {
        const d = dirs[i * 3]! * _cam.x + dirs[i * 3 + 1]! * _cam.y + dirs[i * 3 + 2]! * _cam.z;
        dots[i] = d;
        if (d > minDot) picks.push(i);
      }
      // Nearest the centre first; a place whose model would sit on top of one already chosen keeps its
      // puck instead, so a dense cluster reads as a few buildings among markers rather than a pile.
      picks.sort((a, b) => dots[b]! - dots[a]!);
      const apart = Math.cos(modelScale(dist) * 1.15);
      let kept = 0;
      for (let n = 0; n < picks.length && kept < MAX_FULL; n++) {
        const i = picks[n]!;
        let clear = true;
        for (let m = 0; m < kept; m++) {
          const j = picks[m]!;
          if (dirs[i * 3]! * dirs[j * 3]! + dirs[i * 3 + 1]! * dirs[j * 3 + 1]! + dirs[i * 3 + 2]! * dirs[j * 3 + 2]! > apart) {
            clear = false;
            break;
          }
        }
        if (clear) picks[kept++] = i;
      }
      picks.length = kept;
      picks.sort((a, b) => a - b);
    }
    const sig = picks.join(',');
    if (sig !== nearSig.current) {
      nearSig.current = sig;
      setNear(picks.map((i) => keys[i]!));
    }
  });
  // A new list of places invalidates the remembered indices.
  useEffect(() => {
    nearSig.current = '\u0000';
    sinceScan.current = 1;
  }, [layout]);

  const full = useMemo(() => {
    const want = new Set<string>(near);
    pinned.forEach((k) => want.add(k));
    const out: { site: Site; key: string; color: string }[] = [];
    sites.forEach((site, i) => {
      const key = layout.keys[i]!;
      if (want.has(key)) out.push({ site, key, color: typeColors[i]! });
    });
    return out;
  }, [near, pinned, sites, layout, typeColors]);

  const over = (e: ThreeEvent<PointerEvent>): void => {
    e.stopPropagation();
    const key = e.instanceId === undefined ? undefined : layout.keys[e.instanceId];
    if (!key) return;
    document.body.style.cursor = 'pointer';
    onHoverSite(key);
  };
  const out = (): void => {
    document.body.style.cursor = '';
    onHoverSite(null);
  };
  const click = (e: ThreeEvent<MouseEvent>): void => {
    e.stopPropagation();
    const site = e.instanceId === undefined ? undefined : sites[e.instanceId];
    if (site) onSelectSite(site);
  };

  return (
    <group>
      <instancedMesh
        key={`halo:${capacity}`}
        ref={halos}
        args={[discGeometry(), haloMaterial(), capacity]}
        dispose={null}
        frustumCulled={false}
        raycast={noRaycast}
        renderOrder={1}
      />
      <instancedMesh
        key={`puck:${capacity}`}
        ref={pucks}
        args={[puckGeometry(), markerMaterial(), capacity]}
        dispose={null}
        frustumCulled={false}
        onPointerOver={over}
        onPointerOut={out}
        onClick={click}
      />
      {full.map(({ site, key, color }) => (
        <SiteModel
          key={key}
          site={site}
          siteKey={key}
          color={color}
          count={count}
          emphasis={key === selectedSiteKey ? 2 : key === hoveredSiteKey ? 1 : 0}
          onSelectSite={onSelectSite}
          onHoverSite={onHoverSite}
          anchors={anchors}
        />
      ))}
    </group>
  );
}

interface SiteModelProps {
  site: Site;
  siteKey: string;
  color: string;
  count: number;
  emphasis: 0 | 1 | 2;
  onSelectSite: (s: Site) => void;
  onHoverSite: (key: string | null) => void;
  anchors: RefObject<AnchorMap>;
}

const MODEL_EMPHASIS = [1, 1.35, 1.8] as const;

/** A place's own model (its personalised GLB when it has one), standing on its puck. */
const SiteModel = memo(function SiteModel({ site, siteKey: key, color, count, emphasis, onSelectSite, onHoverSite, anchors }: SiteModelProps) {
  const ref = useRef<THREE.Group>(null);
  const pose = useMemo(() => {
    const dir = latLngToVec3(site.lat, site.lng);
    return { dir, quat: new THREE.Quaternion().setFromUnitVectors(Y_AXIS, dir) };
  }, [site.lat, site.lng]);
  const anchorKey = siteAnchorKey(key);
  useEffect(() => {
    const map = anchors.current;
    return () => {
      map.delete(anchorKey);
    };
  }, [anchors, anchorKey]);

  useFrame((state) => {
    const g = ref.current;
    if (!g) return;
    const dist = state.camera.position.length();
    const k = emphasis === 2 ? 1.7 : emphasis === 1 ? 1.4 : 1;
    const base = 1 + MARKER_LIFT + markerRadius(dist, count) * k * 0.45;
    const scale = modelScale(dist) * MODEL_EMPHASIS[emphasis];
    g.position.copy(pose.dir).multiplyScalar(base);
    g.scale.setScalar(scale);
    let anchor = anchors.current.get(anchorKey);
    if (!anchor) anchors.current.set(anchorKey, (anchor = new THREE.Vector3()));
    anchor.copy(pose.dir).multiplyScalar(base + scale * 1.05);
  });

  return (
    <group ref={ref} quaternion={pose.quat} scale={0.0001}>
      <AppearanceObject appearance={site.appearance} color={color} />
      <mesh
        geometry={hitSphere()}
        material={hitMaterial()}
        dispose={null}
        position={[0, 0.4, 0]}
        onPointerOver={(e) => {
          e.stopPropagation();
          document.body.style.cursor = 'pointer';
          onHoverSite(key);
        }}
        onPointerOut={() => {
          document.body.style.cursor = '';
          onHoverSite(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelectSite(site);
        }}
      />
    </group>
  );
});

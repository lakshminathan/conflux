import { Component, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import type { Appearance, BuiltinShape } from '@conflux/shared';
import { assetUrl, disposeInstance, instantiate, releaseAsset, retainAsset } from './glb.ts';
import { accentMaterial, discGeometry, flatMaterial, releaseAccent, retainAccent, shapeBodyMaterial } from './kit.ts';
import { shapeGeometry } from './shapes.ts';

const DEG = Math.PI / 180;
const finite = (v: number | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export interface AppearanceModelProps {
  appearance: Appearance;
  /** Colour of the built-in shape's accent parts (a place type's colour, for instance). Uploaded models keep their own materials. */
  color?: string;
  /** Built-in shapes only: draw faded, for things that are out of focus. */
  dim?: boolean;
  /** Called with the asset id when its uploaded model could not be loaded or drawn and the built-in shape took over. */
  onAssetError?: (assetId: string) => void;
}

/**
 * An r3f object for use inside a <Canvas>: the built-in shape, or the uploaded GLB when the
 * appearance names one. Either way it fits a 1×1×1 box with its base on y = 0, centred on x/z,
 * and then scale / rotationYDeg / yOffset apply. It suspends while a GLB loads (wrap it in
 * <Suspense>, or use <AppearanceObject>) and falls back to the built-in shape if the file cannot be loaded.
 */
export function AppearanceModel({ appearance, color, dim = false, onAssetError }: AppearanceModelProps) {
  const scale = Math.max(0.01, finite(appearance.scale, 1));
  const shape = <ShapeModel shape={appearance.shape} color={color} dim={dim} />;
  return (
    <group scale={scale} rotation-y={finite(appearance.rotationYDeg, 0) * DEG} position-y={finite(appearance.yOffset, 0)}>
      {appearance.assetId ? (
        <GlbBoundary key={appearance.assetId} url={assetUrl(appearance.assetId)} fallback={shape} onError={onAssetError && (() => onAssetError(appearance.assetId!))}>
          <GlbModel url={assetUrl(appearance.assetId)} />
        </GlbBoundary>
      ) : (
        shape
      )}
    </group>
  );
}

/** AppearanceModel that never suspends its surroundings: the built-in shape stands in while a GLB loads. */
export function AppearanceObject(props: AppearanceModelProps) {
  if (!props.appearance.assetId) return <AppearanceModel {...props} />;
  const { assetId: _unused, ...builtin } = props.appearance;
  return (
    <Suspense fallback={<AppearanceModel {...props} appearance={builtin} />}>
      <AppearanceModel {...props} />
    </Suspense>
  );
}

function ShapeModel({ shape, color, dim }: { shape: BuiltinShape; color: string | undefined; dim: boolean }) {
  const g = shapeGeometry(shape);
  const shadows = useThree((s) => s.gl.shadowMap.enabled);
  const accentColor = color ?? g.defaultAccent;
  const accent = accentMaterial(accentColor, dim);
  useEffect(() => {
    retainAccent(accentColor, dim);
    return () => releaseAccent(accentColor, dim);
  }, [accentColor, dim]);
  return (
    <>
      <mesh geometry={g.body} material={shapeBodyMaterial(dim)} dispose={null} castShadow={shadows} receiveShadow={shadows} />
      {g.accent && <mesh geometry={g.accent} material={accent} dispose={null} castShadow={shadows} receiveShadow={shadows} />}
    </>
  );
}

const forget = (url: string): void => useGLTF.clear(url);

function GlbModel({ url }: { url: string }) {
  // No Draco decoder is bundled (drei would fetch one from a CDN); meshopt is built in.
  const gltf = useGLTF(url, false, true);
  const shadows = useThree((s) => s.gl.shadowMap.enabled);
  const object = useMemo(() => instantiate(gltf.scene, shadows), [gltf.scene, shadows]);
  useEffect(() => {
    retainAsset(url, gltf.scene);
    return () => releaseAsset(url, gltf.scene, forget);
  }, [url, gltf.scene]);
  useEffect(() => () => disposeInstance(object), [object]);
  return <primitive object={object} dispose={null} />;
}

/** A file that is missing, not a GLB, or empty must not take the canvas down: draw the built-in shape instead. */
class GlbBoundary extends Component<{ url: string; fallback: ReactNode; onError?: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: unknown): void {
    console.warn(`3D model ${this.props.url} could not be shown; using the built-in shape instead.`, error);
    // Forget the failed load so the asset is tried again the next time something mounts it.
    useGLTF.clear(this.props.url);
    this.props.onError?.();
  }
  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// ───────────────────────────── preview ─────────────────────────────

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = (): void => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}
let webglOk: boolean | undefined;

function Turntable({ spin, children }: { spin: boolean; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (spin && ref.current) ref.current.rotation.y += Math.min(dt, 0.1) * 0.45;
  });
  return (
    <group ref={ref} rotation-y={-0.6}>
      {children}
    </group>
  );
}

/** A WebGL failure in a small preview must not take a form or a drawer down with it. */
class PreviewBoundary extends Component<{ children: ReactNode; height: number }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): ReactNode {
    return this.state.failed ? <PreviewUnavailable height={this.props.height} /> : this.props.children;
  }
}

function PreviewUnavailable({ height }: { height: number }) {
  return (
    <div style={{ height, display: 'grid', placeItems: 'center', fontSize: 12, color: 'var(--text-faint)' }}>3D preview unavailable</div>
  );
}

export interface AppearancePreviewProps {
  appearance: Appearance;
  color?: string;
  height?: number;
  autoRotate?: boolean;
}

/**
 * A self-contained, light-themed turntable for forms, cards and drawers. The canvas is created only
 * while the preview is on screen, so a long list of cards does not exhaust the browser's WebGL contexts.
 */
export function AppearancePreview({ appearance, color, height = 180, autoRotate = true }: AppearancePreviewProps) {
  const reduced = useReducedMotion();
  const spin = autoRotate && !reduced;
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  // The uploaded model that could not be drawn, so the stand-in shape is not mistaken for it.
  const [failedAsset, setFailedAsset] = useState<string | null>(null);
  const failed = !!appearance.assetId && failedAsset === appearance.assetId;
  if (webglOk === undefined) webglOk = webglAvailable();

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)), { rootMargin: '120px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={host}
      role="img"
      aria-label={`3D preview: ${failed ? `the uploaded model could not be displayed; showing the built-in ${appearance.shape} shape` : appearance.assetId ? 'uploaded model' : appearance.shape}`}
      style={{
        position: 'relative',
        height,
        borderRadius: 'var(--radius)',
        overflow: 'hidden',
        border: '1px solid var(--border)',
        background: 'radial-gradient(120% 100% at 50% 30%, #ffffff 0%, #eef3f9 60%, #dfe7f1 100%)',
      }}
    >
      {!webglOk ? (
        <PreviewUnavailable height={height} />
      ) : visible ? (
        <PreviewBoundary height={height}>
          <Canvas
            dpr={[1, 2]}
            frameloop={spin ? 'always' : 'demand'}
            camera={{ position: [1.75, 1.2, 2.3], fov: 30, near: 0.05, far: 40 }}
            gl={{ antialias: true, alpha: true }}
            onCreated={({ camera }) => camera.lookAt(0, 0.42, 0)}
            style={{ display: 'block' }}
          >
            <ambientLight intensity={0.55} />
            <hemisphereLight args={['#ffffff', '#b9c5d6', 0.9]} />
            <directionalLight position={[3, 5, 4]} intensity={1.7} color="#fff6e6" />
            <directionalLight position={[-4, 2, -3]} intensity={0.35} color="#dfe9ff" />
            <mesh geometry={discGeometry(48)} material={flatMaterial('#d5dee9')} dispose={null} scale={0.82} position-y={-0.004} />
            <Turntable spin={spin}>
              <AppearanceObject appearance={appearance} color={color} onAssetError={setFailedAsset} />
            </Turntable>
          </Canvas>
        </PreviewBoundary>
      ) : null}
      {failed && (
        <div
          role="status"
          style={{
            position: 'absolute',
            left: 6,
            right: 6,
            bottom: 6,
            padding: '4px 8px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--amber-soft)',
            border: '1px solid #edcf94',
            color: 'var(--amber-ink)',
            fontSize: 11.5,
            lineHeight: 1.35,
          }}
        >
          This model could not be displayed. The built-in shape is shown instead.
        </div>
      )}
    </div>
  );
}

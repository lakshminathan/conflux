import { useEffect, useId, useRef, useState } from 'react';
import { Box, RotateCcw, TriangleAlert, Upload } from 'lucide-react';
import { BUILTIN_SHAPES, type Appearance, type BuiltinShape } from '@conflux/shared';
import { errorMessage } from '../components/useAsync.ts';
import { useAssetLibrary } from './assetsContext.ts';
import { Preview } from './controls.tsx';
import { assetById, formatBytes } from './draft.ts';

export const SHAPE_LABELS: Record<BuiltinShape, string> = {
  ship: 'Ship',
  plane: 'Plane',
  lorry: 'Lorry',
  train: 'Train',
  van: 'Van',
  factory: 'Factory',
  port: 'Port',
  warehouse: 'Warehouse',
  store: 'Store',
  office: 'Office',
  customs: 'Customs',
  depot: 'Depot',
  pin: 'Pin',
  box: 'Box',
};

function Slider(props: { label: string; value: number; min: number; max: number; step: number; unit: string; digits: number; onChange: (v: number) => void }) {
  const id = useId();
  const shown = String(Number(props.value.toFixed(props.digits)));
  // The exact-value box holds what is being typed ("0", "-", "0.") and is read only when the typing is done,
  // so a value is not pushed into range, or thrown away, half-way through.
  const [text, setText] = useState(shown);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(shown);
  }, [shown]);
  const commit = (): void => {
    const v = Number(text);
    if (text.trim() === '' || !Number.isFinite(v)) {
      setText(shown);
      return;
    }
    const next = Number(Math.min(props.max, Math.max(props.min, v)).toFixed(props.digits));
    setText(String(next));
    if (next !== props.value) props.onChange(next);
  };
  return (
    <div className="dm-slider">
      <label htmlFor={id}>{props.label}</label>
      <input id={id} type="range" min={props.min} max={props.max} step={props.step} value={props.value} onChange={(e) => props.onChange(Number(e.target.value))} />
      <span className="dm-slider-num">
        <input
          type="number"
          className="input"
          aria-label={`${props.label}, exact value`}
          min={props.min}
          max={props.max}
          step={props.step}
          value={text}
          onFocus={() => {
            focused.current = true;
          }}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            focused.current = false;
            commit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            else if (e.key === 'Escape') setText(shown);
          }}
        />
        <span className="faint">{props.unit}</span>
      </span>
    </div>
  );
}

export interface AppearanceEditorProps {
  value: Appearance;
  onChange: (next: Appearance) => void;
  /** Tint of the built-in shape (the entry's colour). */
  color?: string;
  /** What is being styled, for labels: "Store", "Air", … */
  subject: string;
}

/** Picks how something is drawn: a built-in shape or an uploaded .glb, tuned with a live preview. */
export function AppearanceEditor({ value, onChange, color, subject }: AppearanceEditorProps) {
  const lib = useAssetLibrary();
  const name = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<'shape' | 'asset'>(value.assetId ? 'asset' : 'shape');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string>();
  // What is being edited now, for work that finishes later (an upload) and must not bring back an older copy.
  const valueRef = useRef(value);
  valueRef.current = value;
  const asset = assetById(lib.assets, value.assetId);
  const missing = value.assetId !== undefined && !asset && !lib.loading && !lib.error;
  const scale = value.scale ?? 1;
  const rotation = value.rotationYDeg ?? 0;
  const yOffset = value.yOffset ?? 0;
  const tuned = scale !== 1 || rotation !== 0 || yOffset !== 0;

  function chooseSource(next: 'shape' | 'asset') {
    setSource(next);
    setUploadError(undefined);
    if (next === 'shape' && value.assetId) {
      const { assetId: _dropped, ...rest } = value;
      onChange(rest);
    }
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    setUploadError(undefined);
    setUploading(true);
    try {
      const created = await lib.upload(file);
      onChange({ ...valueRef.current, assetId: created.id });
    } catch (e) {
      setUploadError(errorMessage(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <div className="dm-appearance">
      <div className="dm-appearance-stage">
        <Preview appearance={value} color={color} height={228} label={`3D preview of ${subject}`} />
        <div className="dm-appearance-caption">
          {asset ? (
            <>
              <strong>{asset.name}</strong> <span className="faint">uploaded model</span>
            </>
          ) : (
            <>
              <strong>{SHAPE_LABELS[value.shape]}</strong> <span className="faint">built-in shape</span>
            </>
          )}
        </div>
      </div>

      <div className="dm-appearance-form">
        <div className="dm-segment" role="radiogroup" aria-label={`How ${subject} is drawn`}>
          <label className={source === 'shape' ? 'on' : undefined}>
            <input type="radio" name={name} checked={source === 'shape'} onChange={() => chooseSource('shape')} /> Built-in shape
          </label>
          <label className={source === 'asset' ? 'on' : undefined}>
            <input type="radio" name={name} checked={source === 'asset'} onChange={() => chooseSource('asset')} /> Uploaded model
          </label>
        </div>

        {source === 'shape' ? (
          <div className="dm-shapes" role="radiogroup" aria-label="Built-in shape">
            {BUILTIN_SHAPES.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={value.shape === s} className={value.shape === s ? 'dm-shape on' : 'dm-shape'} onClick={() => onChange({ ...value, shape: s })}>
                {SHAPE_LABELS[s]}
              </button>
            ))}
          </div>
        ) : (
          <div className="dm-asset-pick">
            {lib.error && <div className="banner error">The model library could not be loaded: {lib.error}</div>}
            {missing && (
              <div className="banner warn dm-inline-banner">
                <TriangleAlert size={14} /> The model chosen here is no longer in the library, so the built-in shape is drawn. Pick another one.
              </div>
            )}
            {lib.assets.length === 0 && !lib.error ? (
              <p className="muted dm-small">{lib.loading ? 'Loading the library…' : 'No models uploaded yet. Upload a .glb file to use your own model here.'}</p>
            ) : (
              <div className="dm-asset-options" role="radiogroup" aria-label="Uploaded model">
                {lib.assets.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={value.assetId === a.id}
                    className={value.assetId === a.id ? 'dm-asset-option on' : 'dm-asset-option'}
                    onClick={() => onChange({ ...value, assetId: a.id })}
                  >
                    <Box size={14} aria-hidden="true" />
                    <span className="dm-asset-option-name">{a.name}</span>
                    <span className="faint">{formatBytes(a.sizeBytes)}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="row">
              <input ref={fileRef} type="file" accept=".glb,model/gltf-binary" className="dm-file" tabIndex={-1} aria-hidden="true" onChange={(e) => void upload(e.target.files?.[0])} />
              <button type="button" className="btn sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
                <Upload size={14} /> {uploading ? 'Uploading…' : 'Upload a .glb…'}
              </button>
              <span className="faint dm-small">Until one is chosen, the {SHAPE_LABELS[value.shape].toLowerCase()} shape is drawn.</span>
            </div>
            {uploadError && (
              <div className="banner error" role="alert">
                {uploadError}
              </div>
            )}
          </div>
        )}

        <div className="dm-tuning">
          <Slider label="Size" value={scale} min={0.2} max={4} step={0.05} unit="×" digits={2} onChange={(v) => onChange({ ...value, scale: v })} />
          <Slider label="Rotation" value={rotation} min={-180} max={180} step={5} unit="°" digits={0} onChange={(v) => onChange({ ...value, rotationYDeg: v })} />
          <Slider label="Vertical offset" value={yOffset} min={-1} max={1} step={0.02} unit="" digits={2} onChange={(v) => onChange({ ...value, yOffset: v })} />
          <div className="row">
            <button
              type="button"
              className="btn sm"
              disabled={!tuned}
              onClick={() => {
                const { scale: _s, rotationYDeg: _r, yOffset: _y, ...rest } = value;
                onChange(rest);
              }}
            >
              <RotateCcw size={13} /> Reset size, rotation and offset
            </button>
            <span className="faint dm-small">Uploaded models are fitted to the same size as the built-in shapes first.</span>
          </div>
        </div>
      </div>
    </div>
  );
}

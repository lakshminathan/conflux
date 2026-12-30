import { useId, useRef, useState, type DragEvent } from 'react';
import { Box, Check, CircleAlert, Pencil, Trash2, Upload, X } from 'lucide-react';
import type { Asset } from '@conflux/shared';
import { api } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { errorMessage } from '../components/useAsync.ts';
import { useAssetLibrary } from './assetsContext.ts';
import { Preview } from './controls.tsx';
import { assetUsage, formatBytes, stripAsset, type Draft } from './draft.ts';

interface UploadRow {
  id: number;
  fileName: string;
  state: 'working' | 'done' | 'failed';
  message?: string;
}

function AssetCard({ asset, usedBy, usageNote, onDeleted }: { asset: Asset; usedBy: string[]; usageNote?: string; onDeleted: (id: string) => void }) {
  const lib = useAssetLibrary();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(asset.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancelled = useRef(false);

  async function rename() {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const next = name.trim();
    if (!next || next === asset.name) {
      setName(asset.name);
      setEditing(false);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api.renameAsset(asset.id, next);
      await lib.reload();
      setEditing(false);
    } catch (e) {
      setError(`Could not rename: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setError(undefined);
    await api.deleteAsset(asset.id);
    onDeleted(asset.id);
    await lib.reload();
  }

  return (
    <li className="card dm-asset">
      <Preview appearance={{ shape: 'box', assetId: asset.id }} height={170} label={`3D preview of ${asset.name}`} />
      <div className="dm-asset-body">
        {editing ? (
          <div className="row dm-asset-rename">
            <input
              className="input"
              value={name}
              autoFocus
              disabled={busy}
              maxLength={80}
              aria-label={`New name for ${asset.name}`}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => void rename()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                else if (e.key === 'Escape') {
                  cancelled.current = true;
                  setName(asset.name);
                  setEditing(false);
                }
              }}
            />
          </div>
        ) : (
          <div className="row dm-asset-name">
            <strong title={asset.name}>{asset.name}</strong>
            <button
              type="button"
              className="btn ghost icon sm"
              aria-label={`Rename ${asset.name}`}
              title="Rename"
              onClick={() => {
                // An earlier Escape may have left this set: not every browser fires blur for a field that is removed.
                cancelled.current = false;
                setName(asset.name);
                setEditing(true);
              }}
            >
              <Pencil size={13} />
            </button>
          </div>
        )}
        <dl className="dm-asset-facts">
          <dt>File</dt>
          <dd className="mono" title={asset.fileName}>{asset.fileName}</dd>
          <dt>Size</dt>
          <dd>{formatBytes(asset.sizeBytes)}</dd>
          <dt>Uploaded</dt>
          <dd title={new Date(asset.uploadedAt).toLocaleString()}>{new Date(asset.uploadedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</dd>
          <dt id={`${id}-used`}>Used by</dt>
          <dd aria-labelledby={`${id}-used`}>
            {usedBy.length === 0 ? (
              <span className="faint">Nothing yet</span>
            ) : (
              <ul className="dm-used">
                {usedBy.map((u) => (
                  <li key={u}>{u}</li>
                ))}
                {usageNote && <li className="faint">({usageNote})</li>}
              </ul>
            )}
          </dd>
        </dl>
        {error && (
          <div className="banner error dm-asset-error" role="alert">
            {error}
          </div>
        )}
        <div className="row dm-asset-foot">
          <ConfirmButton className="btn sm danger" onConfirm={remove} onError={setError} confirmLabel="Delete" prompt="Delete this file?">
            <Trash2 size={13} /> Delete
          </ConfirmButton>
        </div>
      </div>
    </li>
  );
}

export function AssetsTab({ draft, update, siteName, dirty }: { draft: Draft; update: (fn: (d: Draft) => Draft) => void; siteName: (key: string) => string; dirty: boolean }) {
  const lib = useAssetLibrary();
  const fileRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const seq = useRef(0);
  const depth = useRef(0);

  async function uploadAll(files: File[]) {
    for (const file of files) {
      const id = ++seq.current;
      setRows((r) => [{ id, fileName: file.name, state: 'working' as const }, ...r].slice(0, 8));
      try {
        const a = await lib.upload(file);
        setRows((r) => r.map((x) => (x.id === id ? { ...x, state: 'done', message: `Added as “${a.name}”.` } : x)));
      } catch (e) {
        setRows((r) => r.map((x) => (x.id === id ? { ...x, state: 'failed', message: errorMessage(e) } : x)));
      }
    }
  }
  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) void uploadAll(files);
  }

  /** While there are unsaved edits, usage follows the working copy; otherwise it is what the server reports for the saved one. */
  const usedBy = (a: Asset): string[] => (dirty || a.usedBy === undefined ? assetUsage(draft, a.id, siteName) : a.usedBy);

  return (
    <div className="dm-tab">
      <p className="dm-lead">
        Your own 3D models. Upload a building, a vehicle or a product once, then choose it wherever a look is picked: for a place type, a transport mode, a stage, or one particular {draft.terms.place.trim().toLowerCase() || 'place'}.
      </p>

      <div
        className={over ? 'dm-drop over' : 'dm-drop'}
        onDragEnter={(e) => {
          e.preventDefault();
          depth.current++;
          setOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={() => {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setOver(false);
        }}
        onDrop={onDrop}
      >
        <Upload size={22} aria-hidden="true" />
        <div>
          <strong>Drop .glb files here</strong>
          <span className="muted"> or </span>
          <input
            ref={fileRef}
            type="file"
            accept=".glb,model/gltf-binary"
            multiple
            className="dm-file"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) void uploadAll(files);
            }}
          />
          <button type="button" className="btn sm primary" onClick={() => fileRef.current?.click()}>
            Choose files…
          </button>
        </div>
        <ul className="dm-rules">
          <li>Binary glTF 2.0 (<code>.glb</code>), up to 25 MB.</li>
          <li>Self-contained: textures and buffers inside the file, no links to other files.</li>
          <li>Fitted automatically to the size of the built-in shapes, standing on its base. Fine-tune size, rotation and height where the model is used.</li>
          <li>Uploading and deleting take effect at once; they are not part of Save or Discard.</li>
        </ul>
      </div>

      {rows.length > 0 && (
        <ul className="dm-uploads" aria-live="polite">
          {rows.map((r) => (
            <li key={r.id} className={`dm-upload ${r.state}`} role={r.state === 'failed' ? 'alert' : undefined}>
              {r.state === 'working' ? <span className="cx-spinner" aria-hidden="true" /> : r.state === 'done' ? <Check size={15} /> : <CircleAlert size={15} />}
              <span className="mono">{r.fileName}</span>
              <span className="dm-upload-msg">{r.state === 'working' ? 'Uploading…' : r.message}</span>
              {r.state !== 'working' && (
                <button type="button" className="btn ghost icon sm" aria-label={`Dismiss the message about ${r.fileName}`} onClick={() => setRows((all) => all.filter((x) => x.id !== r.id))}>
                  <X size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {lib.error && <ErrorBanner message={`The model library could not be loaded: ${lib.error}`} onRetry={() => void lib.reload()} />}
      {lib.loading && lib.assets.length === 0 && !lib.error && <Loading label="Loading the model library…" />}
      {!lib.loading && !lib.error && lib.assets.length === 0 && (
        <div className="empty">
          <Box size={22} aria-hidden="true" />
          <h3>No models uploaded yet</h3>
          <p>Everything is drawn with the built-in shapes until you add your own.</p>
        </div>
      )}
      {lib.assets.length > 0 && (
        <ul className="dm-assets">
          {lib.assets.map((a) => (
            <AssetCard key={a.id} asset={a} usedBy={usedBy(a)} usageNote={dirty ? 'in your unsaved changes' : undefined} onDeleted={(id) => update((d) => stripAsset(d, id))} />
          ))}
        </ul>
      )}
    </div>
  );
}

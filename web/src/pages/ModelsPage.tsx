import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Boxes, ChevronLeft, ChevronRight, CircleAlert, KeyRound, MapPin, MapPinned, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import {
  ITEM_PLACE_LINK_ROLES,
  PLACE_ROLES,
  REQUIRED_PLACE_ROLES,
  REQUIRED_TRACKING_ROLES,
  SEMANTIC_ROLES,
  type DataModel,
  type DomainConfig,
  type FieldType,
  type ModelField,
  type Row,
  type Terms,
} from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { renderCell } from '../components/DataTable.tsx';
import { EmptyState, ErrorBanner, Loading } from '../components/Feedback.tsx';
import { formatNumber } from '../components/format.ts';
import { Modal } from '../components/Modal.tsx';
import { errorMessage, useAsync, useDebouncedCallback, useDebouncedValue } from '../components/useAsync.ts';
import { useDomain } from '../domain/useDomain.ts';
import './ModelsPage.css';

const FIELD_TYPES: FieldType[] = ['string', 'number', 'boolean', 'datetime', 'json'];
const PAGE_SIZE = 25;

type Role = NonNullable<ModelField['role']>;
const ITEM_ROLES: readonly Role[] = [...SEMANTIC_ROLES, ...ITEM_PLACE_LINK_ROLES];
const PLACE_ROLE_SET = new Set<string>(PLACE_ROLES);
const isPlaceRole = (r: Role): boolean => PLACE_ROLE_SET.has(r);

/** A model whose fields carry every required place role: its records are places. */
function isPlaceModel(m: DataModel): boolean {
  return m.placeModel ?? REQUIRED_PLACE_ROLES.every((r) => m.fields.some((f) => f.role === r));
}

const low = (s: string, fallback: string): string => s.trim().toLowerCase() || fallback;

/** What each role tells the tracker, in the user's own vocabulary. */
function roleHelp(terms: Terms): Record<Role, string> {
  const item = low(terms.item, 'item');
  const place = low(terms.place, 'place');
  return {
    trackingId: `Unique reference of the ${item}. Required.`,
    description: `What the ${item} is or contains.`,
    status: 'Free-text status from the source system, shown as it is.',
    stage: `Where the ${item} is in its journey: the id or an alias of one of your stages.`,
    mode: `How it travels: the id or an alias of one of your transport modes.`,
    originName: 'Name of where it starts.',
    originCountry: 'Country it starts in (ISO-2 code).',
    originLat: 'Latitude of where it starts. Required.',
    originLng: 'Longitude of where it starts. Required.',
    destName: 'Name of where it is going.',
    destCountry: 'Country it is going to (ISO-2 code).',
    destLat: 'Latitude of where it is going. Required.',
    destLng: 'Longitude of where it is going. Required.',
    currentLat: 'Latitude of the last reported position.',
    currentLng: 'Longitude of the last reported position.',
    departedAt: 'When it set off.',
    eta: 'When it is expected to arrive.',
    carrier: 'Who is moving it.',
    vehicleId: 'The vehicle, vessel or flight carrying it.',
    quantity: 'Number of units.',
    weightKg: 'Weight in kilograms.',
    originPlaceId: `Id of the ${place} it starts at (matches a ${place} model's placeId). Optional: without it the nearest ${place} is used.`,
    destPlaceId: `Id of the ${place} it is going to. Optional: without it the nearest ${place} is used.`,
    currentPlaceId: `Id of the ${place} it is at right now. Optional.`,
    placeId: `Unique id of the ${place}. Required.`,
    placeName: `Name shown for the ${place}.`,
    placeType: `What kind of ${place} it is: the id or an alias of one of your place types.`,
    placeLat: 'Latitude. Required.',
    placeLng: 'Longitude. Required.',
    placeCountry: 'Country (ISO-2 code).',
    placeAddress: 'Street address or free-text location.',
    placeCapacity: 'How much it can hold, as a number.',
    placeStatus: 'Free-text status, such as open or closed.',
  };
}

interface FieldRow {
  uid: number;
  name: string;
  type: FieldType;
  required: boolean;
  pk: boolean;
  role: Role | '';
  description: string;
}

type TemplateField = Omit<FieldRow, 'uid'> & { role: Role };
const t = (name: string, type: FieldType, role: Role, description: string, flags: { required?: boolean; pk?: boolean } = {}): TemplateField => ({
  name,
  type,
  role,
  description,
  required: flags.required ?? false,
  pk: flags.pk ?? false,
});

const snake = (s: string, fallback: string): string =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;

/** A trackable field set, described with the stages and modes that are configured right now. */
function itemTemplate(domain: DomainConfig): TemplateField[] {
  const help = roleHelp(domain.terms);
  const stages = domain.stages.map((s) => s.id).join(', ');
  const modes = domain.modes.map((m) => m.id).join(', ');
  return [
    t(`${snake(domain.terms.item, 'item')}_id`, 'string', 'trackingId', 'Unique tracking reference', { required: true, pk: true }),
    t('description', 'string', 'description', help.description),
    t('status', 'string', 'status', 'Free-text status from the source system'),
    t('stage', 'string', 'stage', `Journey stage: ${stages}`),
    t('mode', 'string', 'mode', `Transport mode: ${modes}`),
    t('origin_name', 'string', 'originName', 'Name of the origin'),
    t('origin_country', 'string', 'originCountry', 'Origin country, ISO-2'),
    t('origin_lat', 'number', 'originLat', 'Origin latitude', { required: true }),
    t('origin_lng', 'number', 'originLng', 'Origin longitude', { required: true }),
    t('dest_name', 'string', 'destName', 'Name of the destination'),
    t('dest_country', 'string', 'destCountry', 'Destination country, ISO-2'),
    t('dest_lat', 'number', 'destLat', 'Destination latitude', { required: true }),
    t('dest_lng', 'number', 'destLng', 'Destination longitude', { required: true }),
    t('current_lat', 'number', 'currentLat', 'Last reported latitude'),
    t('current_lng', 'number', 'currentLng', 'Last reported longitude'),
    t('departed_at', 'datetime', 'departedAt', 'Departure time'),
    t('eta', 'datetime', 'eta', 'Estimated arrival'),
    t('carrier', 'string', 'carrier', 'Who is moving it'),
    t('vehicle_id', 'string', 'vehicleId', 'Vehicle, vessel or flight identifier'),
    t('quantity', 'number', 'quantity', 'Number of units'),
    t('weight_kg', 'number', 'weightKg', 'Gross weight in kilograms'),
  ];
}

function placeTemplate(domain: DomainConfig): TemplateField[] {
  const types = domain.placeTypes.map((p) => p.id).join(', ');
  return [
    t(`${snake(domain.terms.place, 'place')}_id`, 'string', 'placeId', 'Unique id', { required: true, pk: true }),
    t('name', 'string', 'placeName', 'Display name'),
    t('type', 'string', 'placeType', `Place type: ${types}`),
    t('lat', 'number', 'placeLat', 'Latitude', { required: true }),
    t('lng', 'number', 'placeLng', 'Longitude', { required: true }),
    t('country', 'string', 'placeCountry', 'Country, ISO-2'),
    t('address', 'string', 'placeAddress', 'Street address'),
    t('capacity', 'number', 'placeCapacity', 'How much it can hold'),
    t('status', 'string', 'placeStatus', 'Free-text status, such as open or closed'),
  ];
}

function toRows(model: DataModel | undefined, nextUid: () => number): FieldRow[] {
  if (!model) return [{ uid: nextUid(), name: '', type: 'string', required: false, pk: false, role: '', description: '' }];
  return model.fields.map((f) => ({
    uid: nextUid(),
    name: f.name,
    type: f.type,
    required: f.required ?? false,
    pk: model.primaryKey.includes(f.name),
    role: f.role ?? '',
    description: f.description ?? '',
  }));
}

function ModelEditor({ model, onClose, onSaved }: { model: DataModel | undefined; onClose: () => void; onSaved: (m: DataModel) => void }) {
  const uidRef = useRef(0);
  const nextUid = () => ++uidRef.current;
  const { domain } = useDomain();
  const terms = domain.terms;
  const item = low(terms.item, 'item');
  const items = low(terms.items, 'items');
  const place = low(terms.place, 'place');
  const places = low(terms.places, 'places');
  const help = useMemo(() => roleHelp(terms), [terms]);
  const [name, setName] = useState(model?.name ?? '');
  const [description, setDescription] = useState(model?.description ?? '');
  const [rows, setRows] = useState<FieldRow[]>(() => toRows(model, nextUid));
  // What the editor opened with: anything different is unsaved input worth a "Discard?" before closing.
  const snapshot = (n: string, d: string, rs: FieldRow[]) => JSON.stringify([n, d, rs.map(({ uid: _uid, ...rest }) => rest)]);
  const [initialSnapshot] = useState(() => snapshot(name, description, rows));
  const dirty = snapshot(name, description, rows) !== initialSnapshot;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [showProblems, setShowProblems] = useState(false);
  const focusUid = useRef<number | undefined>(undefined);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusUid.current === undefined) return;
    gridRef.current?.querySelector<HTMLInputElement>(`[data-name-uid="${focusUid.current}"]`)?.focus();
    focusUid.current = undefined;
  }, [rows]);

  const patch = (uid: number, p: Partial<FieldRow>) => setRows((rs) => rs.map((r) => (r.uid === uid ? { ...r, ...p } : r)));
  const move = (i: number, d: -1 | 1) =>
    setRows((rs) => {
      const j = i + d;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  function addRow() {
    const uid = nextUid();
    focusUid.current = uid;
    setRows((rs) => [...rs, { uid, name: '', type: 'string', required: false, pk: false, role: '', description: '' }]);
  }
  /** Non-destructive: keeps what is there and adds template fields whose name and role are both still free. */
  function applyTemplate(kind: 'item' | 'place') {
    const template = kind === 'item' ? itemTemplate(domain) : placeTemplate(domain);
    setRows((rs) => {
      const kept = rs.filter((r) => r.name.trim() !== '');
      const names = new Set(kept.map((r) => r.name.trim()));
      const roles = new Set<string>(kept.map((r) => r.role).filter(Boolean));
      const hasPk = kept.some((r) => r.pk);
      const added = template
        .filter((f) => !names.has(f.name) && !roles.has(f.role))
        .map((f) => ({
          ...f,
          pk: f.pk && !hasPk,
          uid: nextUid(),
        }));
      return [...kept, ...added];
    });
  }

  const analysis = useMemo(() => {
    const trimmed = rows.map((r) => r.name.trim());
    const dupNames = new Set(trimmed.filter((n, i) => n !== '' && trimmed.indexOf(n) !== i));
    const roleList = rows.map((r) => r.role).filter((r): r is Role => r !== '');
    const dupRoles = new Set(roleList.filter((r, i) => roleList.indexOf(r) !== i));
    const mapped = new Set(roleList);
    const itemRoles = roleList.filter((r) => !isPlaceRole(r));
    const placeRoles = roleList.filter(isPlaceRole);
    const mixed = itemRoles.length > 0 && placeRoles.length > 0;
    const missingRoles = REQUIRED_TRACKING_ROLES.filter((r) => !mapped.has(r));
    const missingPlaceRoles = REQUIRED_PLACE_ROLES.filter((r) => !mapped.has(r));
    const problems: string[] = [];
    if (!name.trim()) problems.push('Give the model a name.');
    if (rows.length === 0) problems.push('Add at least one field.');
    if (trimmed.some((n) => n === '')) problems.push('Every field needs a name.');
    if (dupNames.size) problems.push(`Duplicate field names: ${[...dupNames].join(', ')}.`);
    if (dupRoles.size) problems.push(`Each role can be mapped once: ${[...dupRoles].join(', ')}.`);
    if (mixed) problems.push(`A model holds either ${items} or ${places}, not both: remove the item roles or the place roles.`);
    if (rows.length > 0 && !rows.some((r) => r.pk)) problems.push('Mark at least one field as the primary key so records can be upserted.');
    return { dupNames, dupRoles, missingRoles, missingPlaceRoles, itemRoles, placeRoles, mixed, problems };
  }, [rows, name, items, places]);

  async function save() {
    if (analysis.problems.length) {
      setShowProblems(true);
      return;
    }
    setBusy(true);
    setError(undefined);
    const fields: ModelField[] = rows.map((r) => ({
      name: r.name.trim(),
      type: r.type,
      required: r.required,
      ...(r.role ? { role: r.role } : {}),
      ...(r.description.trim() ? { description: r.description.trim() } : {}),
    }));
    const body = {
      name: name.trim(),
      description: description.trim() || undefined,
      primaryKey: rows.filter((r) => r.pk).map((r) => r.name.trim()),
      fields,
    };
    try {
      onSaved(model ? await api.updateModel(model.id, body) : await api.createModel(body));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Modal
      wide
      icon={<span className="md-tile" aria-hidden="true"><Boxes size={16} /></span>}
      title={model ? `Edit ${model.name}` : 'New model'}
      subtitle={`A destination model is the shape pipelines write into. Tag fields with roles to make it a model of ${items} or of ${places}.`}
      onClose={onClose}
      dirty={dirty && !busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : model ? 'Save changes' : 'Create model'}
          </button>
        </>
      }
    >
      {error && <ErrorBanner message={error} />}
      <div className="md-meta">
        <div className="field">
          <label htmlFor="md-name">
            Name<span className="cx-req" aria-hidden="true">*</span>
          </label>
          <input
            id="md-name"
            className={showProblems && !name.trim() ? 'input invalid' : 'input'}
            value={name}
            required
            data-autofocus
            placeholder={`e.g. ${terms.items.trim() || 'Items'}`}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="md-desc">Description</label>
          <input id="md-desc" className="input" value={description} placeholder="What a record in this model represents" onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>

      <div className="row md-fields-head">
        <h3>Fields</h3>
        <span className="faint">{rows.length}</span>
        <span className="spacer" />
        <button type="button" className="btn sm" onClick={() => applyTemplate('item')} title={`Adds the fields of a trackable ${item}; existing fields are kept`}>
          <Sparkles size={14} /> Start from {item} template
        </button>
        <button type="button" className="btn sm" onClick={() => applyTemplate('place')} title={`Adds the fields of a ${place} (id, name, type, position…); existing fields are kept`}>
          <MapPin size={14} /> Start from {place} template
        </button>
        <button type="button" className="btn sm" onClick={addRow}>
          <Plus size={14} /> Add field
        </button>
      </div>

      {rows.length === 0 ? (
        <div className="empty md-fields-empty">
          No fields yet. Add one, or start from the {item} template (things that move) or the {place} template (where they move between).
        </div>
      ) : (
        <div className="md-grid" role="table" aria-label="Model fields" ref={gridRef}>
          <div className="md-grid-row md-grid-head" role="row">
            <span role="columnheader">Name</span>
            <span role="columnheader">Type</span>
            <span role="columnheader" title="Records missing this field are rejected">Req.</span>
            <span role="columnheader" title="Part of the upsert key">Key</span>
            <span role="columnheader" title="What the field means to the tracker">Role</span>
            <span role="columnheader">Description</span>
            <span role="columnheader" className="md-sr">Actions</span>
          </div>
          {rows.map((r, i) => {
            const label = r.name.trim() || `field ${i + 1}`;
            const badName = analysis.dupNames.has(r.name.trim()) || (showProblems && r.name.trim() === '');
            return (
              <div className="md-grid-row" role="row" key={r.uid}>
                <span role="cell">
                  <input
                    className={badName ? 'input mono invalid' : 'input mono'}
                    value={r.name}
                    data-name-uid={r.uid}
                    aria-label={`Name of ${label}`}
                    placeholder="field_name"
                    spellCheck={false}
                    onChange={(e) => patch(r.uid, { name: e.target.value })}
                  />
                </span>
                <span role="cell">
                  <select className="select" value={r.type} aria-label={`Type of ${label}`} onChange={(e) => patch(r.uid, { type: e.target.value as FieldType })}>
                    {FIELD_TYPES.map((ft) => (
                      <option key={ft} value={ft}>
                        {ft}
                      </option>
                    ))}
                  </select>
                </span>
                <span role="cell" className="md-center">
                  <input type="checkbox" className="checkbox" checked={r.required} aria-label={`${label} is required`} onChange={(e) => patch(r.uid, { required: e.target.checked })} />
                </span>
                <span role="cell" className="md-center">
                  <input type="checkbox" className="checkbox" checked={r.pk} aria-label={`${label} is part of the primary key`} onChange={(e) => patch(r.uid, { pk: e.target.checked })} />
                </span>
                <span role="cell">
                  <select
                    className={r.role && (analysis.dupRoles.has(r.role) || (analysis.mixed && (isPlaceRole(r.role) ? analysis.placeRoles.length <= analysis.itemRoles.length : analysis.itemRoles.length < analysis.placeRoles.length))) ? 'select md-invalid' : 'select'}
                    value={r.role}
                    aria-label={`Role of ${label}`}
                    title={r.role ? help[r.role] : 'No role: an ordinary field'}
                    onChange={(e) => patch(r.uid, { role: e.target.value as Role | '' })}
                  >
                    <option value="">none</option>
                    <optgroup label={`Item roles — one ${item}`}>
                      {ITEM_ROLES.map((role) => (
                        <option key={role} value={role} title={help[role]}>
                          {role}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={`Place roles — one ${place}`}>
                      {PLACE_ROLES.map((role) => (
                        <option key={role} value={role} title={help[role]}>
                          {role}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </span>
                <span role="cell">
                  <input className="input" value={r.description} aria-label={`Description of ${label}`} placeholder="Optional" onChange={(e) => patch(r.uid, { description: e.target.value })} />
                </span>
                <span role="cell" className="md-actions">
                  <button type="button" className="btn ghost icon sm" disabled={i === 0} aria-label={`Move ${label} up`} onClick={() => move(i, -1)}>
                    <ArrowUp size={14} />
                  </button>
                  <button type="button" className="btn ghost icon sm" disabled={i === rows.length - 1} aria-label={`Move ${label} down`} onClick={() => move(i, 1)}>
                    <ArrowDown size={14} />
                  </button>
                  <button type="button" className="btn ghost icon sm" aria-label={`Remove ${label}`} onClick={() => setRows((rs) => rs.filter((x) => x.uid !== r.uid))}>
                    <X size={14} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      {analysis.mixed && (
        <div className="banner error md-ready" role="alert">
          <CircleAlert size={16} />
          <div>
            <strong>Item roles and place roles are mixed</strong>
            <div>
              A model holds either {items} or {places}, not both. This one maps item roles (
              {analysis.itemRoles.map((r) => (
                <code key={r} className="md-role-chip">{r}</code>
              ))}
              ) and place roles (
              {analysis.placeRoles.map((r) => (
                <code key={r} className="md-role-chip">{r}</code>
              ))}
              ). Keep one group here and put the other in a model of its own; each {item} then points at a {place} with <code>originPlaceId</code>, <code>destPlaceId</code> or <code>currentPlaceId</code>.
            </div>
          </div>
        </div>
      )}

      <div className="md-ready-pair">
        {(!analysis.mixed || analysis.itemRoles.length > 0) && (analysis.placeRoles.length === 0 || analysis.mixed) && (
          <div className={analysis.missingRoles.length === 0 ? 'banner ok md-ready' : analysis.itemRoles.length > 0 ? 'banner warn md-ready' : 'md-ready md-ready-idle'} role="status">
            <MapPinned size={16} />
            <div>
              <strong>Tracking readiness — a model of {items}</strong>
              {analysis.missingRoles.length === 0 ? (
                <div>All required item roles are mapped. Every record will appear on the tracker as one {item}.</div>
              ) : (
                <div>
                  {analysis.itemRoles.length > 0 ? 'Still unmapped: ' : `To show records on the tracker as ${items}, map: `}
                  {analysis.missingRoles.map((role) => (
                    <code key={role} className="md-role-chip" title={help[role]}>
                      {role}
                    </code>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
        {(!analysis.mixed || analysis.placeRoles.length > 0) && (analysis.itemRoles.length === 0 || analysis.mixed) && (
          <div className={analysis.missingPlaceRoles.length === 0 ? 'banner ok md-ready' : analysis.placeRoles.length > 0 ? 'banner warn md-ready' : 'md-ready md-ready-idle'} role="status">
            <MapPin size={16} />
            <div>
              <strong>Place readiness — a model of {places}</strong>
              {analysis.missingPlaceRoles.length === 0 ? (
                <div>
                  All required place roles are mapped. Every record will appear on the tracker as one {place}, and {items} are linked to it automatically.
                </div>
              ) : (
                <div>
                  {analysis.placeRoles.length > 0 ? 'Still unmapped: ' : `To make records ${places} (sources, destinations, stops), map: `}
                  {analysis.missingPlaceRoles.map((role) => (
                    <code key={role} className="md-role-chip" title={help[role]}>
                      {role}
                    </code>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <details className="md-roles-help">
        <summary>What do the roles mean?</summary>
        <div className="md-roles-cols">
          <div>
            <h4>Item roles</h4>
            <p className="muted">For a model whose records are {items}: the things that move.</p>
            <dl>
              {ITEM_ROLES.map((r) => (
                <div key={r}>
                  <dt><code>{r}</code></dt>
                  <dd>{help[r]}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div>
            <h4>Place roles</h4>
            <p className="muted">For a model whose records are {places}: where {items} start, stop and end.</p>
            <dl>
              {PLACE_ROLES.map((r) => (
                <div key={r}>
                  <dt><code>{r}</code></dt>
                  <dd>{help[r]}</dd>
                </div>
              ))}
            </dl>
            <p className="muted">
              Place types, stages and transport modes are defined on the Configure page.
            </p>
          </div>
        </div>
      </details>

      {showProblems && analysis.problems.length > 0 && (
        <div className="banner error" role="alert">
          <ul className="md-problems">
            {analysis.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

// ───────────── manual entry ─────────────

/** Mirrors the server's record key: a single key field keeps its text; composite keys join the escaped parts with "|". */
function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}
function recordKeyOf(model: DataModel, row: Row): string | undefined {
  const parts = model.primaryKey.map((k) => row[k]);
  if (parts.length === 0 || parts.some((p) => p === undefined || p === null || p === '')) return undefined;
  const part = (v: unknown, i: number): string => {
    const type = model.fields.find((f) => f.name === model.primaryKey[i])?.type;
    return type === 'json' || typeof v === 'object' ? stableStringify(v) : String(v);
  };
  if (parts.length === 1) return part(parts[0], 0);
  return parts.map((v, i) => part(v, i).replace(/[\\|]/g, (c) => `\\${c}`)).join('|');
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** ISO timestamp → the local wall-clock text a datetime-local input wants. */
function isoToLocalInput(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return '';
  const d = new Date(value as string | number);
  if (Number.isNaN(d.getTime())) return undefined;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** What the form holds per field: always text, converted to the field's type on save. */
function toFormText(field: ModelField, value: unknown): string {
  if (value === null || value === undefined) return '';
  switch (field.type) {
    case 'boolean':
      return value === true ? 'true' : value === false ? 'false' : '';
    case 'datetime':
      return isoToLocalInput(value) ?? String(value);
    case 'json':
      return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    default:
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

type Parsed = { ok: true; value: unknown } | { ok: false; error: string };
function parseFormText(field: ModelField, text: string): Parsed {
  const raw = field.type === 'string' ? text : text.trim();
  if (raw === '') return { ok: true, value: null };
  switch (field.type) {
    case 'number': {
      const n = Number(raw);
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: 'Enter a number.' };
    }
    case 'boolean':
      return { ok: true, value: raw === 'true' };
    case 'datetime': {
      const d = new Date(raw);
      return Number.isNaN(d.getTime()) ? { ok: false, error: 'Enter a date and time.' } : { ok: true, value: d.toISOString() };
    }
    case 'json':
      try {
        return { ok: true, value: JSON.parse(raw) as unknown };
      } catch (e) {
        return { ok: false, error: `Not valid JSON: ${e instanceof Error ? e.message : 'check brackets and quotes'}` };
      }
    default:
      return { ok: true, value: raw };
  }
}

/** For fields whose role is a configured vocabulary: the values a pipeline would write. */
function roleOptions(field: ModelField, domain: DomainConfig): { value: string; label: string }[] | undefined {
  if (field.type !== 'string') return undefined;
  if (field.role === 'stage') return domain.stages.map((s) => ({ value: s.id, label: s.label }));
  if (field.role === 'mode') return domain.modes.map((m) => ({ value: m.id, label: m.label }));
  if (field.role === 'placeType') return domain.placeTypes.map((p) => ({ value: p.id, label: p.label }));
  return undefined;
}

function RecordForm({ model, row, noun, onClose, onSaved }: { model: DataModel; row: Row | undefined; noun: string; onClose: () => void; onSaved: () => void }) {
  const { domain } = useDomain();
  const editing = row !== undefined;
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(model.fields.map((f) => [f.name, toFormText(f, row?.[f.name])])));
  const [initial] = useState(values);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const help = useMemo(() => roleHelp(domain.terms), [domain.terms]);

  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    for (const f of model.fields) {
      const parsed = parseFormText(f, values[f.name] ?? '');
      const isKey = model.primaryKey.includes(f.name);
      if (!parsed.ok) out[f.name] = parsed.error;
      else if ((parsed.value === null || parsed.value === '') && (isKey || f.required)) out[f.name] = isKey ? 'Part of the key: a value is needed.' : 'Required.';
    }
    return out;
  }, [values, model]);
  const problemCount = Object.keys(problems).length;

  async function save() {
    setTouched(true);
    if (problemCount > 0) return;
    const data: Row = {};
    for (const f of model.fields) {
      const parsed = parseFormText(f, values[f.name] ?? '');
      if (!parsed.ok) return;
      // a new record leaves untouched fields out; an edit sends null so that a value can be cleared
      if (parsed.value === null && !editing) continue;
      const untouched = editing && (values[f.name] ?? '') === (initial[f.name] ?? '');
      if (untouched && !model.primaryKey.includes(f.name)) continue;
      // The key identifies the record being edited, so it goes back exactly as stored: the form shows a datetime
      // to the second and numbers as text, and a key rebuilt from that text could name a different record.
      data[f.name] = untouched ? row[f.name] : parsed.value;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api.upsertRecord(model.id, data);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const set = (name: string, v: string) => setValues((all) => ({ ...all, [name]: v }));

  return (
    <Modal
      title={editing ? `Edit ${noun}` : `Add ${noun}`}
      subtitle={
        editing
          ? `In ${model.name}. The change is recorded with the lineage “Manual entry”.`
          : `Into ${model.name}. A record with the same key is updated instead of duplicated; the lineage is recorded as “Manual entry”.`
      }
      onClose={onClose}
      dirty={dirty && !busy}
      footer={
        <>
          {touched && problemCount > 0 && (
            <span className="md-form-count" role="alert">
              {problemCount} {problemCount === 1 ? 'field needs' : 'fields need'} attention
            </span>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy || (editing && !dirty)} onClick={() => void save()}>
            {busy ? 'Saving…' : editing ? 'Save changes' : `Add ${noun}`}
          </button>
        </>
      }
    >
      {error && <ErrorBanner message={error} />}
      <form
        className="md-record-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {model.fields.map((f, i) => {
          const id = `md-rec-${i}`;
          const isKey = model.primaryKey.includes(f.name);
          const locked = editing && isKey;
          const value = values[f.name] ?? '';
          const problem = touched || value !== (initial[f.name] ?? '') ? problems[f.name] : undefined;
          const options = roleOptions(f, domain);
          const invalid = problem ? ' invalid' : '';
          const describedBy = `${id}-help`;
          const common = { id, 'aria-describedby': describedBy, 'aria-invalid': problem ? true : undefined, 'aria-required': isKey || f.required ? true : undefined } as const;
          const wide = f.type === 'json';
          return (
            <div className={wide ? 'field md-rec-wide' : 'field'} key={f.name}>
              <label htmlFor={id}>
                <span className="mono">{f.name}</span>
                {(isKey || f.required) && <span className="cx-req" aria-hidden="true">*</span>}
                {isKey && (
                  <span className="badge amber md-rec-badge">
                    <KeyRound size={10} /> Key
                  </span>
                )}
                {!isKey && f.required && <span className="badge md-rec-badge">Required</span>}
                <span className="faint md-rec-type">{f.type}</span>
              </label>
              {f.type === 'boolean' ? (
                <select {...common} className={`select${invalid}`} value={value} disabled={locked} onChange={(e) => set(f.name, e.target.value)}>
                  <option value="">Not set</option>
                  <option value="true">Yes (true)</option>
                  <option value="false">No (false)</option>
                </select>
              ) : f.type === 'number' ? (
                <input {...common} type="number" step="any" inputMode="decimal" className={`input${invalid}`} value={value} readOnly={locked} onChange={(e) => set(f.name, e.target.value)} />
              ) : f.type === 'datetime' ? (
                // a stored value that is not a date stays editable as text rather than being silently dropped
                /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) || value === '' ? (
                  <input {...common} type="datetime-local" step={1} className={`input${invalid}`} value={value} readOnly={locked} onChange={(e) => set(f.name, e.target.value)} />
                ) : (
                  <input {...common} className={`input${invalid}`} value={value} readOnly={locked} onChange={(e) => set(f.name, e.target.value)} />
                )
              ) : f.type === 'json' ? (
                <textarea {...common} className={`textarea mono${invalid}`} value={value} readOnly={locked} spellCheck={false} placeholder={'{ "any": "JSON value" }'} onChange={(e) => set(f.name, e.target.value)} />
              ) : options && !locked ? (
                <select {...common} className={`select${invalid}`} value={value} onChange={(e) => set(f.name, e.target.value)}>
                  <option value="">Not set</option>
                  {value !== '' && !options.some((o) => o.value === value) && <option value={value}>{value} (as stored)</option>}
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label} — {o.value}
                    </option>
                  ))}
                </select>
              ) : (
                <input {...common} className={`input${invalid}`} value={value} readOnly={locked} data-autofocus={i === 0 && !locked ? true : undefined} onChange={(e) => set(f.name, e.target.value)} />
              )}
              {problem && <span className="error">{problem}</span>}
              <span id={describedBy} className="help">
                {locked
                  ? 'The key identifies the record and cannot be changed here.'
                  : f.type === 'datetime'
                    ? `${f.description ? `${f.description}. ` : ''}In your local time; stored as an ISO timestamp.`
                    : f.description || (f.role ? help[f.role] : '')}
              </span>
            </div>
          );
        })}
        <button type="submit" className="md-sr" tabIndex={-1} aria-hidden="true">
          Save
        </button>
      </form>
    </Modal>
  );
}

function RecordsBrowser({ model, onCountChanged }: { model: DataModel; onCountChanged: () => void }) {
  const { domain } = useDomain();
  const noun = isPlaceModel(model) ? low(domain.terms.place, 'place') : model.trackable ? low(domain.terms.item, 'item') : 'record';
  const nouns = isPlaceModel(model) ? low(domain.terms.places, 'places') : model.trackable ? low(domain.terms.items, 'items') : 'records';
  const [q, setQ] = useState('');
  const query = useDebouncedValue(q.trim(), 300);
  const [offset, setOffset] = useState(0);
  const [actionError, setActionError] = useState<string>();
  const [form, setForm] = useState<{ row: Row | undefined }>();
  const page = useAsync(() => api.records(model.id, { limit: PAGE_SIZE, offset, q: query || undefined }), [model.id, query, offset]);

  const refresh = useDebouncedCallback(() => {
    void page.reload();
    onCountChanged();
  }, 400);
  useServerEvents((e) => {
    if (e.type === 'records' && e.modelId === model.id) refresh();
  });

  const total = page.data?.total ?? 0;
  const rows = page.data?.rows ?? [];
  // A clear or a shrinking result set can leave us past the end.
  useEffect(() => {
    if (page.data && offset > 0 && offset >= page.data.total) setOffset(Math.max(0, Math.floor((page.data.total - 1) / PAGE_SIZE) * PAGE_SIZE));
  }, [page.data, offset]);

  const columns = useMemo(() => model.fields.map((f) => f.name), [model.fields]);
  const numeric = useMemo(() => new Set(model.fields.filter((f) => f.type === 'number').map((f) => f.name)), [model.fields]);
  const canWrite = model.primaryKey.length > 0;

  async function clear() {
    setActionError(undefined);
    await api.clearRecords(model.id);
    setOffset(0);
    await page.reload();
    onCountChanged();
  }
  async function removeRow(key: string) {
    setActionError(undefined);
    await api.deleteRecord(model.id, key);
    await page.reload();
    onCountChanged();
  }

  return (
    <div className="col md-records">
      <div className="row md-records-bar">
        <div className="md-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            className="input"
            value={q}
            aria-label={`Search ${nouns}`}
            placeholder={`Search ${nouns}…`}
            onChange={(e) => {
              setQ(e.target.value);
              setOffset(0);
            }}
          />
        </div>
        <span className="spacer" />
        {page.loading && <span className="faint">Refreshing…</span>}
        <button type="button" className="btn primary sm" disabled={!canWrite} title={canWrite ? undefined : 'The model needs a primary key before records can be added'} onClick={() => setForm({ row: undefined })}>
          <Plus size={14} /> Add {noun}
        </button>
        <ConfirmButton
          className="btn danger sm"
          onConfirm={clear}
          onError={(m) => setActionError(`Could not clear: ${m}`)}
          confirmLabel="Clear"
          prompt={`Delete every ${noun} in this model?`}
          disabled={!page.data || (total === 0 && !query)}
        >
          <Trash2 size={14} /> Clear all
        </ConfirmButton>
      </div>
      {actionError && <ErrorBanner message={actionError} />}
      {page.error && <ErrorBanner message={page.error} onRetry={() => void page.reload()} />}
      {!page.data && page.loading && <Loading label={`Loading ${nouns}…`} />}
      {page.data &&
        (total === 0 ? (
          <EmptyState
            title={query ? `No matching ${nouns}` : `No ${nouns} yet`}
            action={
              !query && canWrite ? (
                <button type="button" className="btn primary" onClick={() => setForm({ row: undefined })}>
                  <Plus size={16} /> Add the first {noun}
                </button>
              ) : undefined
            }
          >
            {query ? `Nothing matches "${query}".` : `Run a pipeline with a destination node pointing at this model to fill it, or add ${nouns} by hand.`}
          </EmptyState>
        ) : (
          <>
            <div className="table-wrap" style={{ maxHeight: '46vh' }} tabIndex={0} role="region" aria-label={`${model.name} records`}>
              <table className="table md-rec-table">
                <thead>
                  <tr>
                    <th scope="col" className="md-rec-actions-h">
                      <span className="md-sr">Actions</span>
                    </th>
                    {columns.map((c) => (
                      <th key={c} scope="col" className={numeric.has(c) ? 'cx-th-num' : undefined}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const key = recordKeyOf(model, r);
                    const name = key ?? `row ${offset + i + 1}`;
                    return (
                      <tr key={key ?? i}>
                        <td className="md-rec-actions">
                          <button type="button" className="btn ghost icon sm" aria-label={`Edit ${name}`} title="Edit" disabled={!key} onClick={() => setForm({ row: r })}>
                            <Pencil size={13} />
                          </button>
                          <ConfirmButton
                            className="btn ghost icon sm md-rec-del"
                            onConfirm={() => removeRow(key!)}
                            onError={(m) => setActionError(`Could not delete ${name}: ${m}`)}
                            confirmLabel="Delete"
                            prompt={`Delete ${name}?`}
                            disabled={!key}
                            title="Delete"
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            <span className="md-sr">Delete {name}</span>
                          </ConfirmButton>
                        </td>
                        {columns.map((c) => {
                          const cell = renderCell(r[c]);
                          return (
                            <td key={c} className={cell.className} title={cell.title}>
                              {cell.node}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="row md-pager">
              <span className="muted">
                {formatNumber(offset + 1)}–{formatNumber(Math.min(offset + rows.length, total))} of {formatNumber(total)}
              </span>
              <span className="spacer" />
              <button type="button" className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                <ChevronLeft size={14} /> Previous
              </button>
              <button type="button" className="btn sm" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                Next <ChevronRight size={14} />
              </button>
            </div>
          </>
        ))}
      {form && (
        <RecordForm
          key={form.row ? (recordKeyOf(model, form.row) ?? 'edit') : 'new'}
          model={model}
          row={form.row}
          noun={noun}
          onClose={() => setForm(undefined)}
          onSaved={() => {
            setForm(undefined);
            void page.reload();
            onCountChanged();
          }}
        />
      )}
    </div>
  );
}

function SchemaView({ model }: { model: DataModel }) {
  const { domain } = useDomain();
  const help = roleHelp(domain.terms);
  const roles = model.fields.map((f) => f.role).filter((r): r is Role => r !== undefined);
  const anyPlace = roles.some(isPlaceRole);
  const anyItem = roles.some((r) => !isPlaceRole(r));
  const missing = REQUIRED_TRACKING_ROLES.filter((r) => !roles.includes(r));
  const missingPlace = REQUIRED_PLACE_ROLES.filter((r) => !roles.includes(r));
  const items = low(domain.terms.items, 'items');
  const places = low(domain.terms.places, 'places');
  return (
    <div className="col">
      {anyItem && anyPlace && (
        <div className="banner error" role="alert">
          This model mixes item roles and place roles. A model holds either {items} or {places}; edit it and keep one group.
        </div>
      )}
      {!anyPlace && missing.length > 0 && (
        <div className="banner warn">
          {anyItem ? `Not trackable yet. Unmapped item roles: ` : `An ordinary model: its records are not on the tracker. To track them as ${items}, map: `}
          {missing.map((r) => (
            <code key={r} className="md-role-chip" title={help[r]}>
              {r}
            </code>
          ))}
          {!anyItem && (
            <>
              {' '}
              To make them {places}, map:{' '}
              {missingPlace.map((r) => (
                <code key={r} className="md-role-chip" title={help[r]}>
                  {r}
                </code>
              ))}
            </>
          )}
        </div>
      )}
      {anyPlace && !anyItem && missingPlace.length > 0 && (
        <div className="banner warn">
          Not a {low(domain.terms.place, 'place')} model yet. Unmapped place roles:{' '}
          {missingPlace.map((r) => (
            <code key={r} className="md-role-chip" title={help[r]}>
              {r}
            </code>
          ))}
        </div>
      )}
      <div className="table-wrap" style={{ maxHeight: '52vh' }}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">Type</th>
              <th scope="col">Constraints</th>
              <th scope="col">Role</th>
              <th scope="col">Description</th>
            </tr>
          </thead>
          <tbody>
            {model.fields.map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td className="muted">{f.type}</td>
                <td>
                  <span className="row md-constraints">
                    {model.primaryKey.includes(f.name) && (
                      <span className="badge amber">
                        <KeyRound size={11} /> Key
                      </span>
                    )}
                    {f.required && <span className="badge">Required</span>}
                    {!f.required && !model.primaryKey.includes(f.name) && <span className="cx-null">—</span>}
                  </span>
                </td>
                <td>{f.role ? <span className={isPlaceRole(f.role) ? 'badge violet' : 'badge accent'} title={help[f.role]}>{f.role}</span> : <span className="cx-null">—</span>}</td>
                <td className="muted" title={f.description}>
                  {f.description || <span className="cx-null">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ModelDetail({ model, onClose, onEdit, onChanged }: { model: DataModel; onClose: () => void; onEdit: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<'records' | 'schema'>('records');
  const [error, setError] = useState<string>();
  const { domain } = useDomain();
  const placeModel = isPlaceModel(model);

  async function remove() {
    setError(undefined);
    await api.deleteModel(model.id);
    onChanged();
    onClose();
  }

  return (
    <Modal
      wide
      icon={<span className="md-tile" aria-hidden="true"><Boxes size={16} /></span>}
      title={
        <span className="row">
          {model.name}
          <ModelBadges model={model} />
        </span>
      }
      subtitle={model.description || `${model.fields.length} fields · ${formatNumber(model.recordCount)} records`}
      onClose={onClose}
      footer={
        <>
          <ConfirmButton onConfirm={remove} onError={setError} confirmLabel="Delete" prompt="Delete this model and its records?">
            <Trash2 size={16} /> Delete model
          </ConfirmButton>
          <span className="spacer" />
          {(model.trackable || placeModel) && (
            <Link to="/tracking" className="btn" title={placeModel ? `See these ${low(domain.terms.places, 'places')} on the globe` : `See these ${low(domain.terms.items, 'items')} on the globe`}>
              <MapPinned size={16} /> Open tracker
            </Link>
          )}
          <button type="button" className="btn" onClick={onEdit}>
            <Pencil size={16} /> Edit model
          </button>
        </>
      }
    >
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'records'} className={tab === 'records' ? 'tab active' : 'tab'} onClick={() => setTab('records')}>
          {placeModel ? domain.terms.places : model.trackable ? domain.terms.items : 'Records'}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'schema'} className={tab === 'schema' ? 'tab active' : 'tab'} onClick={() => setTab('schema')}>
          Schema
        </button>
      </div>
      {error && <ErrorBanner message={error} />}
      {tab === 'records' ? <RecordsBrowser key={model.id} model={model} onCountChanged={onChanged} /> : <SchemaView model={model} />}
    </Modal>
  );
}

function ModelBadges({ model }: { model: DataModel }) {
  const { domain } = useDomain();
  return (
    <>
      {model.trackable && (
        <span className="badge accent" title={`Its records are ${low(domain.terms.items, 'items')} on the tracker`}>
          Trackable
        </span>
      )}
      {isPlaceModel(model) && (
        <span className="badge violet" title={`Its records are ${low(domain.terms.places, 'places')}: sources, destinations and stops`}>
          <MapPin size={11} /> Place model
        </span>
      )}
    </>
  );
}

export default function ModelsPage() {
  const { domain } = useDomain();
  const item = low(domain.terms.item, 'item');
  const items = low(domain.terms.items, 'items');
  const places = low(domain.terms.places, 'places');
  const models = useAsync(() => api.models(), []);
  // /models?model=<id> opens that model's records straight away (the tracker's "records" links use it).
  const [params, setParams] = useSearchParams();
  const detailId = params.get('model') ?? undefined;
  const setDetailId = (id: string | undefined): void => {
    const next = new URLSearchParams(params);
    if (id) next.set('model', id);
    else next.delete('model');
    setParams(next, { replace: true });
  };
  const [editor, setEditor] = useState<{ model: DataModel | undefined }>();
  const list = models.data ?? [];
  const detail = detailId ? list.find((m) => m.id === detailId) : undefined;

  const refresh = useDebouncedCallback(() => void models.reload(), 600);
  useServerEvents((e) => {
    if (e.type === 'records') refresh();
  });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Models</h1>
          <p>
            Destination models that pipelines write into. Tag fields with item roles to track records as {items}, or with place roles to make them {places}; any model can also be filled by hand.
          </p>
        </div>
        <button type="button" className="btn primary" onClick={() => setEditor({ model: undefined })}>
          <Plus size={16} /> New model
        </button>
      </div>

      {models.error && <ErrorBanner message={models.error} onRetry={() => void models.reload()} />}
      {!models.data && models.loading && <Loading label="Loading models…" />}

      {models.data && list.length === 0 && (
        <EmptyState
          title="No models yet"
          action={
            <button type="button" className="btn primary" onClick={() => setEditor({ model: undefined })}>
              <Plus size={16} /> New model
            </button>
          }
        >
          Define the shape of your destination data. Start from the {item} template to get a trackable model in one click, or from the place template for the {places} they move between.
        </EmptyState>
      )}

      {list.length > 0 && (
        <div className="md-list">
          {list.map((m) => (
            <div key={m.id} className="card md-card">
              <button type="button" className="md-card-main" onClick={() => setDetailId(m.id)} aria-label={`Open ${m.name}`}>
                <span className="md-tile" aria-hidden="true"><Boxes size={16} /></span>
                <span className="md-card-text">
                  <span className="md-card-name">
                    {m.name}
                    <ModelBadges model={m} />
                  </span>
                  <span className="muted md-card-desc">{m.description || 'No description'}</span>
                </span>
                <span className="md-card-stats">
                  <span>
                    <strong>{m.fields.length}</strong> <span className="faint">fields</span>
                  </span>
                  <span>
                    <strong>{formatNumber(m.recordCount)}</strong> <span className="faint">{isPlaceModel(m) ? places : m.trackable ? items : 'records'}</span>
                  </span>
                </span>
              </button>
              <button type="button" className="btn ghost icon" aria-label={`Edit ${m.name}`} onClick={() => setEditor({ model: m })}>
                <Pencil size={16} />
              </button>
            </div>
          ))}
        </div>
      )}

      {detail && !editor && (
        <ModelDetail
          key={detail.id}
          model={detail}
          onClose={() => setDetailId(undefined)}
          onEdit={() => setEditor({ model: detail })}
          onChanged={() => void models.reload()}
        />
      )}
      {editor && (
        <ModelEditor
          key={editor.model?.id ?? 'new'}
          model={editor.model}
          onClose={() => setEditor(undefined)}
          onSaved={() => {
            setEditor(undefined);
            void models.reload();
          }}
        />
      )}
    </div>
  );
}

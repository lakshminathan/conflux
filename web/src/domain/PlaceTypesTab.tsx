import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Boxes, ChevronDown, ChevronUp, Lightbulb, MapPinned, Pencil, Plus, Search, Star, Trash2, Workflow, X } from 'lucide-react';
import { PLACE_ICONS, type Appearance, type PlaceIcon, type PlaceTypeDef, type Site } from '@conflux/shared';
import { formatNumber } from '../components/format.ts';
import type { AsyncState } from '../components/useAsync.ts';
import { AppearanceEditor } from './AppearanceEditor.tsx';
import { ChipInput, ChoiceCards, ColorField, IdField, IssueList, Preview, type Choice } from './controls.tsx';
import { fieldError, issuesFor, newEntry, patchEntry, reId, relabel, type Draft, type Keyed } from './draft.ts';
import { MasterList } from './MasterList.tsx';
import type { TabProps } from './StagesTab.tsx';
import { PlaceTypeIcon } from './useDomain.ts';

const ICON_LABELS: Record<PlaceIcon, string> = {
  factory: 'Factory',
  anchor: 'Anchor',
  warehouse: 'Warehouse',
  store: 'Store',
  building: 'Building',
  'shield-check': 'Shield',
  truck: 'Truck',
  plane: 'Plane',
  'train-front': 'Train',
  package: 'Package',
  'map-pin': 'Pin',
  home: 'Home',
  hospital: 'Hospital',
  'flask-conical': 'Flask',
  tractor: 'Tractor',
  fuel: 'Fuel',
};

export const siteKey = (s: Pick<Site, 'modelId' | 'recordKey'>): string => `${s.modelId}|${s.recordKey}`;
const placeLink = (s: Pick<Site, 'modelId' | 'recordKey'>): string => `/tracking/place/${encodeURIComponent(s.modelId)}/${encodeURIComponent(s.recordKey)}`;

/** The entry a saved place's typeId resolves to in the working copy (ids may have been edited since the last save). */
function typeEntryOf(draft: Draft, typeId: string): Keyed<PlaceTypeDef> | undefined {
  return draft.placeTypes.find((p) => (p.savedId ?? p.value.id) === typeId) ?? draft.placeTypes.find((p) => p.key === draft.defaults.placeTypeKey) ?? draft.placeTypes[0];
}

function PersonalisedPlaces({ draft, update, sites }: { draft: Draft; update: TabProps['update']; sites: AsyncState<Site[]> }) {
  const uid = useId();
  const [openKey, setOpenKey] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (adding) searchRef.current?.focus();
  }, [adding]);

  const byKey = useMemo(() => new Map((sites.data ?? []).map((s) => [siteKey(s), s])), [sites.data]);
  const overrides = Object.entries(draft.placeAppearance);
  const place = draft.terms.place.trim().toLowerCase() || 'place';
  const places = draft.terms.places.trim().toLowerCase() || 'places';

  const setOverride = (key: string, a: Appearance | undefined) =>
    update((d) => {
      const next = { ...d.placeAppearance };
      if (a) next[key] = a;
      else delete next[key];
      return { ...d, placeAppearance: next };
    });

  const candidates = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (sites.data ?? [])
      .filter((s) => !(siteKey(s) in draft.placeAppearance))
      .filter((s) => !needle || `${s.name} ${s.id} ${s.country ?? ''} ${s.address ?? ''} ${s.typeId}`.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 8);
  }, [sites.data, q, draft.placeAppearance]);

  function pick(s: Site) {
    const key = siteKey(s);
    const type = typeEntryOf(draft, s.typeId);
    setOverride(key, { ...(type?.value.appearance ?? s.appearance) });
    setAdding(false);
    setQ('');
    setOpenKey(key);
  }

  return (
    <section className="card dm-section" aria-labelledby={`${uid}-h`}>
      <div className="row">
        <div>
          <h3 id={`${uid}-h`}>Personalised {places}</h3>
          <p className="muted dm-small">Give one particular {place} its own look — a flagship with its real building — while the others keep the look of their type.</p>
        </div>
        <span className="spacer" />
        {!adding && (
          <button type="button" className="btn sm" onClick={() => setAdding(true)} disabled={!sites.data || sites.data.length === 0} title={sites.data && sites.data.length === 0 ? `There are no ${places} yet` : undefined}>
            <Plus size={14} /> Personalise a {place}
          </button>
        )}
      </div>

      {sites.error && (
        <div className="banner error cx-banner" role="alert">
          <span>The list of {places} could not be loaded: {sites.error}</span>
          <button type="button" className="btn sm" onClick={() => void sites.reload()}>
            Retry
          </button>
        </div>
      )}

      {adding && (
        <div className="dm-picker">
          <div className="row">
            <div className="dm-search">
              <Search size={15} aria-hidden="true" />
              <input ref={searchRef} type="search" className="input" value={q} aria-label={`Search ${places}`} placeholder={`Search ${places} by name, id or country…`} onChange={(e) => setQ(e.target.value)} />
            </div>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setAdding(false);
                setQ('');
              }}
            >
              <X size={14} /> Cancel
            </button>
          </div>
          {candidates.length === 0 ? (
            <p className="muted dm-small">{q.trim() ? `No ${place} matches “${q.trim()}”.` : `Every ${place} already has its own look.`}</p>
          ) : (
            <ul className="dm-pick-list">
              {candidates.map((s) => {
                const type = typeEntryOf(draft, s.typeId);
                return (
                  <li key={siteKey(s)}>
                    <button type="button" onClick={() => pick(s)}>
                      <span className="dm-item-icon" style={{ color: type?.value.color }}>
                        <PlaceTypeIcon icon={type?.value.icon ?? 'map-pin'} size={15} />
                      </span>
                      <strong>{s.name}</strong>
                      <span className="faint">
                        {type?.value.label ?? s.typeId}
                        {s.country ? ` · ${s.country}` : ''}
                      </span>
                      <span className="mono faint">{s.id}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {overrides.length === 0 && !adding ? (
        <p className="dm-none">
          No {place} has its own look yet.{' '}
          {sites.data && sites.data.length === 0 ? `Once a ${place} model has records, pick one here.` : sites.data ? `Pick one of the ${formatNumber(sites.data.length)} ${places} to give it a model of its own.` : ''}
        </p>
      ) : (
        <ul className="dm-overrides">
          {overrides.map(([key, appearance]) => {
            const site = byKey.get(key);
            const type = site ? typeEntryOf(draft, site.typeId) : undefined;
            const name = site?.name ?? key.split('|').slice(1).join('|');
            const open = openKey === key;
            return (
              <li key={key} className={open ? 'dm-override open' : 'dm-override'}>
                <div className="dm-override-row">
                  <div className="dm-override-thumb">
                    <Preview appearance={appearance} color={type?.value.color} height={72} label={`3D preview of ${name}`} />
                  </div>
                  <div className="dm-override-text">
                    <strong>{name}</strong>
                    <span className="muted dm-small">
                      {site ? (
                        <>
                          {type?.value.label ?? site.typeId}
                          {site.country ? ` · ${site.country}` : ''} · <span className="mono">{site.id}</span>
                        </>
                      ) : sites.data ? (
                        <>This {place} no longer exists (record <span className="mono">{key}</span>). The override does nothing until it comes back.</>
                      ) : (
                        <span className="mono">{key}</span>
                      )}
                    </span>
                  </div>
                  {site && (
                    <Link to={placeLink(site)} className="btn sm ghost" title="Open on the tracker">
                      <MapPinned size={14} /> View
                    </Link>
                  )}
                  <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpenKey(open ? undefined : key)}>
                    {open ? <ChevronUp size={14} /> : <Pencil size={13} />} {open ? 'Done' : 'Edit'}
                  </button>
                  <button
                    type="button"
                    className="btn sm danger"
                    aria-label={`Remove the personal look of ${name}`}
                    title={`Back to the look of its type`}
                    onClick={() => {
                      setOverride(key, undefined);
                      if (open) setOpenKey(undefined);
                    }}
                  >
                    <Trash2 size={13} /> Remove
                  </button>
                </div>
                {open && <AppearanceEditor value={appearance} color={type?.value.color} subject={name} onChange={(a) => setOverride(key, a)} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function PlaceTypesTab({ draft, update, issues, sites }: TabProps & { sites: AsyncState<Site[]> }) {
  const uid = useId();
  const types = draft.placeTypes;
  const [selKey, setSelKey] = useState<string | undefined>(types[0]?.key);
  const selected = types.find((p) => p.key === selKey) ?? types[0];
  const [showHow, setShowHow] = useState(true);
  const focusLabel = useRef(false);
  const labelRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusLabel.current) {
      focusLabel.current = false;
      labelRef.current?.focus();
      labelRef.current?.select();
    }
  }, [selKey]);

  const setTypes = (fn: (list: Keyed<PlaceTypeDef>[]) => Keyed<PlaceTypeDef>[]) => update((d) => ({ ...d, placeTypes: fn(d.placeTypes) }));
  const patch = (key: string, p: Partial<PlaceTypeDef>) => setTypes((list) => patchEntry(list, key, p));
  const t = draft.terms;
  const item = t.item.trim().toLowerCase() || 'item';
  const items = t.items.trim().toLowerCase() || 'items';
  const place = t.place.trim().toLowerCase() || 'place';
  const places = t.places.trim().toLowerCase() || 'places';

  /** Existing places per entry, counted by the id the server knows the type by. */
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sites.data ?? []) m.set(s.typeId, (m.get(s.typeId) ?? 0) + 1);
    return m;
  }, [sites.data]);
  const countOf = (p: Keyed<PlaceTypeDef>): number | undefined => (sites.data ? (p.savedId !== undefined ? (counts.get(p.savedId) ?? 0) : 0) : undefined);

  function add() {
    const entry = newEntry<PlaceTypeDef>(types, { id: '', label: 'New place type', plural: 'New place types', color: '#475569', icon: 'map-pin', role: 'both', appearance: { shape: 'pin' } });
    setTypes((list) => [...list, entry]);
    focusLabel.current = true;
    setSelKey(entry.key);
  }
  function remove(key: string) {
    const index = types.findIndex((p) => p.key === key);
    const rest = types.filter((p) => p.key !== key);
    update((d) => ({ ...d, placeTypes: d.placeTypes.filter((p) => p.key !== key), defaults: d.defaults.placeTypeKey === key ? { ...d.defaults, placeTypeKey: rest[0]?.key ?? '' } : d.defaults }));
    setSelKey(rest[Math.min(index, rest.length - 1)]?.key);
  }
  /** While the plural was never typed, it follows the label. */
  function setLabel(entry: Keyed<PlaceTypeDef>, label: string) {
    const guess = (l: string): string => (l.trim() === '' ? '' : /(s|x|ch|sh)$/i.test(l) ? `${l}es` : /[^aeiou]y$/i.test(l) ? `${l.slice(0, -1)}ies` : `${l}s`);
    const follows = entry.value.plural === '' || entry.value.plural === guess(entry.value.label);
    setTypes((list) => patchEntry(relabel(list, entry.key, label), entry.key, follows ? { plural: guess(label) } : {}));
  }

  const roles: Choice<PlaceTypeDef['role']>[] = [
    { value: 'source', title: 'Source', text: `Can be where ${items} start.` },
    { value: 'destination', title: 'Destination', text: `Can be where ${items} end.` },
    { value: 'both', title: 'Both', text: `Can be a start for some ${items} and an end for others.` },
    { value: 'waypoint', title: 'Pass-through', text: `${t.items.trim() || 'Items'} only pass through: neither a start nor an end.` },
  ];
  const selectedCount = selected ? countOf(selected) : undefined;
  /** The tracker opens its places view when a place is addressed, so "show them" leads to the first of the type. */
  const firstOfSelected = selected?.savedId !== undefined ? (sites.data ?? []).filter((s) => s.typeId === selected.savedId).sort((a, b) => a.name.localeCompare(b.name))[0] : undefined;

  return (
    <div className="dm-tab">
      <p className="dm-lead">
        The kinds of {place} that {items} start at, pass through and end at. A {place} gets its type from the field tagged <code>placeType</code>; the type decides its colour, icon, 3D look and whether it counts as a source, a destination or a stop in between.
      </p>
      <IssueList issues={issues.filter((i) => !i.key)} />

      <aside className="dm-callout" aria-labelledby={`${uid}-how`}>
        <Lightbulb size={18} aria-hidden="true" />
        <div className="dm-callout-body">
          <button type="button" className="dm-callout-toggle" aria-expanded={showHow} onClick={() => setShowHow((v) => !v)}>
            <h3 id={`${uid}-how`}>Where do {places} come from?</h3>
            {showHow ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          {showHow && (
            <>
              <ol>
                <li>
                  <strong>Create a model</strong> for them — “Stores”, “Clinics”, “Depots”, whatever you have.
                </li>
                <li>
                  <strong>Tag its fields with place roles</strong>: <code>placeId</code>, <code>placeLat</code> and <code>placeLng</code> are required; <code>placeName</code>, <code>placeType</code>, <code>placeCountry</code> and the others are optional.
                </li>
                <li>
                  <strong>Fill it</strong> from any pipeline (a database table, an API, a file, a stream), or add records by hand on the Models page.
                </li>
              </ol>
              <p>
                Every record of such a model becomes a {place} on the tracker automatically, drawn with the look of its type, and each {item} is linked to the {places} it starts at, stops at and ends at.
              </p>
              <div className="row">
                <Link to="/models" className="btn sm">
                  <Boxes size={14} /> Open models
                </Link>
                <Link to="/pipelines" className="btn sm">
                  <Workflow size={14} /> Open pipelines
                </Link>
              </div>
            </>
          )}
        </div>
      </aside>

      <div className="dm-split">
        <MasterList
          title="Place types"
          items={types.map((p, i) => {
            const n = countOf(p);
            return {
              key: p.key,
              name: p.value.label || p.value.id || `Place type ${i + 1}`,
              id: p.value.id,
              color: p.value.color,
              icon: <PlaceTypeIcon icon={p.value.icon} size={16} />,
              bad: issuesFor(issues, p.key).some((x) => x.level === 'error'),
              badges: draft.defaults.placeTypeKey === p.key ? <span className="badge accent">Default</span> : undefined,
              trailing: n === undefined ? undefined : formatNumber(n),
            };
          })}
          selectedKey={selected?.key}
          onSelect={setSelKey}
          onAdd={add}
          addLabel="Add place type"
          emptyText="No place types. Add the first one."
        />
        {selected ? (
          <section className="card dm-detail" aria-label={`Place type ${selected.value.label || selected.value.id}`} key={selected.key}>
            <div className="row dm-detail-head">
              <span className="dm-item-icon lg" style={{ color: selected.value.color }}>
                <PlaceTypeIcon icon={selected.value.icon} size={18} />
              </span>
              <h3>{selected.value.label || 'Untitled place type'}</h3>
              <span className="spacer" />
              {draft.defaults.placeTypeKey === selected.key ? (
                <span className="badge accent" title="Used when a place's type is missing or matches nothing">
                  <Star size={11} /> Default type
                </span>
              ) : (
                <button type="button" className="btn sm" title="Use this type when a place's type is missing or matches nothing" onClick={() => update((d) => ({ ...d, defaults: { ...d.defaults, placeTypeKey: selected.key } }))}>
                  <Star size={13} /> Make default
                </button>
              )}
              <button type="button" className="btn sm danger" disabled={types.length <= 1} title={types.length <= 1 ? 'At least one place type is needed' : undefined} onClick={() => remove(selected.key)}>
                <Trash2 size={13} /> Remove
              </button>
            </div>

            <div className="dm-count">
              {sites.error ? (
                <span className="muted">Existing {places} could not be counted.</span>
              ) : selectedCount === undefined ? (
                <span className="muted">Counting existing {places}…</span>
              ) : selected.savedId === undefined ? (
                <span className="muted">New type — save, then let a pipeline write “{selected.value.id || 'its id'}” into a field tagged <code>placeType</code>.</span>
              ) : (
                <>
                  <span>
                    <strong>{formatNumber(selectedCount)}</strong> existing {selectedCount === 1 ? (selected.value.label || place).toLowerCase() : (selected.value.plural || places).toLowerCase()}
                  </span>
                  {firstOfSelected && (
                    <Link to={`${placeLink(firstOfSelected)}?placeType=${encodeURIComponent(selected.savedId)}`} className="btn sm" title={`Opens the tracker's ${places} view at ${firstOfSelected.name}`}>
                      <MapPinned size={14} /> Show on the tracker
                    </Link>
                  )}
                </>
              )}
            </div>
            <IssueList issues={issuesFor(issues, selected.key)} />

            <div className="dm-form-3">
              <div className="field">
                <label htmlFor={`${uid}-label`}>Label</label>
                <input id={`${uid}-label`} ref={labelRef} maxLength={60} className={fieldError(issues, selected.key, 'label') ? 'input invalid' : 'input'} value={selected.value.label} onChange={(e) => setLabel(selected, e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor={`${uid}-plural`}>Plural</label>
                <input id={`${uid}-plural`} className={fieldError(issues, selected.key, 'plural') ? 'input invalid' : 'input'} value={selected.value.plural} onChange={(e) => patch(selected.key, { plural: e.target.value })} />
              </div>
              <IdField value={selected.value.id} savedId={selected.savedId} noun="place type" invalid={!!fieldError(issues, selected.key, 'id')} onChange={(id) => setTypes((list) => reId(list, selected.key, id))} />
            </div>

            <div className="field">
              <label htmlFor={`${uid}-aliases`}>Also read as this type</label>
              <ChipInput
                id={`${uid}-aliases`}
                label="Source values read as this place type"
                values={selected.value.aliases ?? []}
                invalid={!!fieldError(issues, selected.key, 'aliases')}
                placeholder="e.g. DC, distribution centre — press Enter after each"
                onChange={(aliases) => patch(selected.key, { aliases })}
              />
              <span className="help">Raw values from your sources that mean this type. Upper and lower case are treated alike.</span>
            </div>

            <div className="dm-form-2">
              <div className="field">
                <span className="label">Colour</span>
                <ColorField label="Place type colour" value={selected.value.color} invalid={!!fieldError(issues, selected.key, 'color')} onChange={(color) => patch(selected.key, { color })} />
              </div>
              <div className="field">
                <span className="label">Icon</span>
                <div className="dm-icons" role="radiogroup" aria-label="Icon">
                  {PLACE_ICONS.map((ic) => (
                    <button
                      key={ic}
                      type="button"
                      role="radio"
                      aria-checked={selected.value.icon === ic}
                      aria-label={ICON_LABELS[ic]}
                      title={ICON_LABELS[ic]}
                      className={selected.value.icon === ic ? 'dm-icon on' : 'dm-icon'}
                      style={selected.value.icon === ic ? { color: selected.value.color, borderColor: selected.value.color } : undefined}
                      onClick={() => patch(selected.key, { icon: ic })}
                    >
                      <PlaceTypeIcon icon={ic} size={17} />
                    </button>
                  ))}
                </div>
                <span className="help">Used in lists, filters and labels on the map.</span>
              </div>
            </div>

            <div className="field">
              <span className="label">Role — what this kind of {place} can be for one {item}</span>
              <ChoiceCards name={`${uid}-role`} label="Role" value={selected.value.role} choices={roles} onChange={(role) => patch(selected.key, { role })} />
            </div>

            <div className="field">
              <span className="label">3D look — how every {(selected.value.label || place).toLowerCase()} is drawn</span>
              <AppearanceEditor value={selected.value.appearance} color={selected.value.color} subject={selected.value.label || 'this place type'} onChange={(appearance) => patch(selected.key, { appearance })} />
            </div>
          </section>
        ) : (
          <div className="empty">Add a place type to say what kinds of {place} exist.</div>
        )}
      </div>

      <section className="card dm-section" aria-labelledby={`${uid}-link`}>
        <h3 id={`${uid}-link`}>How {items} are linked to {places}</h3>
        <div className="dm-link">
          <ol className="dm-link-steps">
            <li>
              <strong>By id, when the model says so.</strong> If the {item} model has fields tagged <code>originPlaceId</code>, <code>destPlaceId</code> or <code>currentPlaceId</code>, the {item} is linked to the {place} whose <code>placeId</code> has that value.
            </li>
            <li>
              <strong>Otherwise, by distance.</strong> The {item}’s origin, destination and current position are each matched to the nearest {place}, provided it lies within the radius below. Farther than that, no link is made.
            </li>
          </ol>
          <div className="field dm-radius">
            <label htmlFor={`${uid}-radius`}>Link radius</label>
            <div className="row">
              <input
                id={`${uid}-radius`}
                type="number"
                className={Number.isFinite(draft.linkRadiusKm) && draft.linkRadiusKm >= 0 ? 'input' : 'input invalid'}
                min={0}
                step={1}
                value={Number.isFinite(draft.linkRadiusKm) ? draft.linkRadiusKm : ''}
                onChange={(e) => update((d) => ({ ...d, linkRadiusKm: e.target.value === '' ? Number.NaN : Number(e.target.value) }))}
              />
              <span className="muted">km</span>
            </div>
            <span className="help">Small for dense networks (lockers a street apart), larger when coordinates are approximate (a port and its anchorage).</span>
          </div>
        </div>
      </section>

      <PersonalisedPlaces draft={draft} update={update} sites={sites} />
    </div>
  );
}

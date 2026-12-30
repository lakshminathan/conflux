import { useId, useState } from 'react';
import { Check, Wand2 } from 'lucide-react';
import type { DomainConfig, Terms } from '@conflux/shared';
import { formatNumber } from '../components/format.ts';
import { IssueList } from './controls.tsx';
import { PRESETS, type Preset } from './presets.ts';
import type { TabProps } from './StagesTab.tsx';
import { PlaceTypeIcon } from './useDomain.ts';

/** A preset "is" the working copy when everything it defines matches (the link radius and per-place looks are yours). */
function sameWorld(a: DomainConfig, b: DomainConfig): boolean {
  const core = (c: DomainConfig) =>
    JSON.stringify([
      c.terms,
      c.stages.map((s) => [s.id, s.label, s.color, s.progress, s.behavior, s.scene, !!s.terminal, !!s.exception]),
      c.modes.map((m) => [m.id, m.label, m.color, m.path, m.appearance.shape]),
      c.placeTypes.map((p) => [p.id, p.label, p.plural, p.color, p.icon, p.role, p.appearance.shape]),
      c.defaults,
    ]);
  return core(a) === core(b);
}

const FIELDS: { key: keyof Terms; label: string; help: string; placeholder: string }[] = [
  { key: 'item', label: 'One thing being traced', help: 'Singular: Shipment, Parcel, Sample, Batch, Vehicle…', placeholder: 'Shipment' },
  { key: 'items', label: 'Several of them', help: 'Plural, as used in headings and counts.', placeholder: 'Shipments' },
  { key: 'place', label: 'One location they move between', help: 'Singular: Place, Site, Facility, Node…', placeholder: 'Place' },
  { key: 'places', label: 'Several locations', help: 'Plural.', placeholder: 'Places' },
];

export function VocabularyTab(props: TabProps & { current: DomainConfig; dirty: boolean; onApplyPreset: (p: Preset) => void; counts: { items?: number; places?: number } }) {
  const { draft, update, issues, current, dirty, onApplyPreset, counts } = props;
  const uid = useId();
  const [pending, setPending] = useState<string>();
  const [applied, setApplied] = useState<string>();
  const t = draft.terms;
  const w = (v: string, fallback: string): string => v.trim() || fallback;
  const item = w(t.item, 'item');
  const items = w(t.items, 'items');
  const place = w(t.place, 'place');
  const places = w(t.places, 'places');
  const real = (counts.items ?? 0) > 0 || (counts.places ?? 0) > 0;
  const nItems = real ? (counts.items ?? 0) : 128;
  const nPlaces = real ? (counts.places ?? 0) : 14;
  const firstStage = draft.stages.find((s) => s.value.behavior === 'moving') ?? draft.stages[0];

  function apply(p: Preset) {
    onApplyPreset(p);
    setPending(undefined);
    setApplied(p.id);
  }

  return (
    <div className="dm-tab">
      <p className="dm-lead">What you call the things you trace and the locations they move between. These four words are used across the whole app: navigation, headings, counts, empty states and the tracker.</p>
      <IssueList issues={issues} />

      <div className="dm-vocab">
        <section className="card dm-section" aria-labelledby={`${uid}-words`}>
          <h3 id={`${uid}-words`}>Your words</h3>
          <div className="dm-form-2">
            {FIELDS.map((f) => (
              <div className="field" key={f.key}>
                <label htmlFor={`${uid}-${f.key}`}>{f.label}</label>
                <input
                  id={`${uid}-${f.key}`}
                  className={t[f.key].trim() ? 'input' : 'input invalid'}
                  value={t[f.key]}
                  placeholder={f.placeholder}
                  maxLength={40}
                  onChange={(e) => update((d) => ({ ...d, terms: { ...d.terms, [f.key]: e.target.value } }))}
                />
                <span className="help">{f.help}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card dm-section dm-sentences" aria-labelledby={`${uid}-prev`} aria-live="polite">
          <div className="row">
            <h3 id={`${uid}-prev`}>How it will read</h3>
            <span className="faint dm-small">{real ? 'with your current numbers' : 'with example numbers'}</span>
          </div>
          <p className="dm-sentence big">
            Tracking <strong>{formatNumber(nItems)} {(nItems === 1 ? item : items).toLowerCase()}</strong> across <strong>{formatNumber(nPlaces)} {(nPlaces === 1 ? place : places).toLowerCase()}</strong>
          </p>
          <ul className="dm-sentence-list">
            <li>
              <span className="eyebrow">Heading</span> {items} {firstStage ? firstStage.value.label.toLowerCase() : 'under way'}
            </li>
            <li>
              <span className="eyebrow">Search box</span> Search {items.toLowerCase()} and {places.toLowerCase()}…
            </li>
            <li>
              <span className="eyebrow">Empty state</span> No {place.toLowerCase()} is linked to this {item.toLowerCase()} yet.
            </li>
            <li>
              <span className="eyebrow">Button</span> Personalise a {place.toLowerCase()}
            </li>
          </ul>
        </section>
      </div>

      <section className="dm-presets-section" aria-labelledby={`${uid}-presets`}>
        <div className="row">
          <Wand2 size={16} aria-hidden="true" />
          <h3 id={`${uid}-presets`}>Quick start for a different world</h3>
        </div>
        <p className="muted dm-small">
          Each one fills in everything on this page — words, stages, transport modes and place types — so you can see the whole tool change and adapt from there. Nothing is stored until you save, uploaded 3D models are never removed, and personalised places stay as they are. Records keep their values; a value that matches no
          stage, mode or type afterwards falls back to the default.
        </p>
        <ul className="dm-presets">
          {PRESETS.map((p) => {
            const isCurrent = sameWorld(p.config, current);
            const c = p.config;
            return (
              <li key={p.id} className={isCurrent ? 'card dm-preset on' : 'card dm-preset'}>
                <div className="row">
                  <span className="dm-preset-icon">
                    <PlaceTypeIcon icon={p.icon} size={17} />
                  </span>
                  <h4>{p.name}</h4>
                  <span className="spacer" />
                  {isCurrent && (
                    <span className="badge accent">
                      <Check size={11} /> In use
                    </span>
                  )}
                </div>
                <p className="muted dm-small">{p.blurb}</p>
                <dl className="dm-preset-facts">
                  <dt>Traces</dt>
                  <dd>
                    {c.terms.items} between {c.terms.places.toLowerCase()}
                  </dd>
                  <dt>Stages</dt>
                  <dd>{c.stages.filter((s) => !s.exception).map((s) => s.label).join(' → ')}</dd>
                  {c.stages.some((s) => s.exception) && (
                    <>
                      <dt>Problems</dt>
                      <dd>{c.stages.filter((s) => s.exception).map((s) => s.label).join(', ')}</dd>
                    </>
                  )}
                  <dt>Modes</dt>
                  <dd>{c.modes.map((m) => m.label).join(', ')}</dd>
                  <dt>Places</dt>
                  <dd className="dm-preset-types">
                    {c.placeTypes.map((pt) => (
                      <span key={pt.id} style={{ color: pt.color }}>
                        <PlaceTypeIcon icon={pt.icon} size={13} /> {pt.label}
                      </span>
                    ))}
                  </dd>
                </dl>
                <div className="dm-preset-foot">
                  {pending === p.id ? (
                    <span className="cx-confirm" role="alertdialog" aria-label="Replace unsaved changes?">
                      <span className="cx-confirm-prompt">Replace your unsaved changes?</span>
                      <button type="button" className="btn sm" autoFocus onClick={() => setPending(undefined)}>
                        Cancel
                      </button>
                      <button type="button" className="btn sm danger cx-confirm-yes" onClick={() => apply(p)}>
                        Replace
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="btn sm" disabled={isCurrent} onClick={() => (dirty ? setPending(p.id) : apply(p))}>
                      {isCurrent ? 'Already in use' : `Use ${p.name}`}
                    </button>
                  )}
                  {applied === p.id && isCurrent && dirty && <span className="dm-small dm-applied">Filled in. Look through the tabs, then save.</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

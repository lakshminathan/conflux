import { useEffect, useId, useRef, useState } from 'react';
import { Star, Trash2 } from 'lucide-react';
import type { ModeDef } from '@conflux/shared';
import { AppearanceEditor } from './AppearanceEditor.tsx';
import { ChipInput, ChoiceCards, ColorField, IdField, IssueList, type Choice } from './controls.tsx';
import { fieldError, issuesFor, newEntry, patchEntry, reId, relabel, type Keyed } from './draft.ts';
import { MasterList } from './MasterList.tsx';
import type { TabProps } from './StagesTab.tsx';

/** A slice of the globe with the route drawn on it, either hugging the surface or lifted off it. */
function PathSketch({ kind, color }: { kind: ModeDef['path']; color: string }) {
  return (
    <svg width="92" height="46" viewBox="0 0 92 46">
      <path d="M2 46 Q46 14 90 46 Z" fill="var(--surface-3)" />
      <path d="M2 46 Q46 14 90 46" fill="none" stroke="var(--border-strong)" strokeWidth="1.2" />
      {kind === 'surface' ? (
        <path d="M14 38.5 Q46 19 78 38.5" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" />
      ) : (
        <path d="M14 38.5 Q46 -12 78 38.5" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeDasharray="1 5" />
      )}
      <circle cx="14" cy="38.5" r="3" fill={color} />
      <circle cx="78" cy="38.5" r="3" fill={color} />
    </svg>
  );
}

export function ModesTab({ draft, update, issues }: TabProps) {
  const uid = useId();
  const modes = draft.modes;
  const [selKey, setSelKey] = useState<string | undefined>(modes[0]?.key);
  const selected = modes.find((m) => m.key === selKey) ?? modes[0];
  const focusLabel = useRef(false);
  const labelRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusLabel.current) {
      focusLabel.current = false;
      labelRef.current?.focus();
      labelRef.current?.select();
    }
  }, [selKey]);

  const setModes = (fn: (list: Keyed<ModeDef>[]) => Keyed<ModeDef>[]) => update((d) => ({ ...d, modes: fn(d.modes) }));
  const patch = (key: string, p: Partial<ModeDef>) => setModes((list) => patchEntry(list, key, p));
  const item = draft.terms.item.trim().toLowerCase() || 'item';
  const items = draft.terms.items.trim().toLowerCase() || 'items';

  function add() {
    const entry = newEntry<ModeDef>(modes, { id: '', label: 'New mode', color: '#475569', path: 'surface', appearance: { shape: 'van' } });
    setModes((list) => [...list, entry]);
    focusLabel.current = true;
    setSelKey(entry.key);
  }
  function remove(key: string) {
    const index = modes.findIndex((m) => m.key === key);
    const rest = modes.filter((m) => m.key !== key);
    update((d) => ({ ...d, modes: d.modes.filter((m) => m.key !== key), defaults: d.defaults.modeKey === key ? { ...d.defaults, modeKey: rest[0]?.key ?? '' } : d.defaults }));
    setSelKey(rest[Math.min(index, rest.length - 1)]?.key);
  }

  const paths: Choice<ModeDef['path']>[] = selected
    ? [
        { value: 'surface', title: 'Along the surface', text: 'The route hugs the globe, as for anything that travels over land or water.', visual: <PathSketch kind="surface" color={selected.value.color} /> },
        { value: 'arc', title: 'Raised arc', text: 'The route lifts off the globe in a curve, as for anything that flies.', visual: <PathSketch kind="arc" color={selected.value.color} /> },
      ]
    : [];

  return (
    <div className="dm-tab">
      <p className="dm-lead">
        The ways {items} travel. A pipeline writes a mode id (or an alias) into the field tagged <code>mode</code>; the mode decides the vehicle that is drawn while the {item} is moving and how its route is drawn on the globe.
      </p>
      <IssueList issues={issues.filter((i) => !i.key)} />
      <div className="dm-split">
        <MasterList
          title="Transport modes"
          items={modes.map((m, i) => ({
            key: m.key,
            name: m.value.label || m.value.id || `Mode ${i + 1}`,
            id: m.value.id,
            color: m.value.color,
            bad: issuesFor(issues, m.key).some((x) => x.level === 'error'),
            badges: draft.defaults.modeKey === m.key ? <span className="badge accent">Default</span> : undefined,
            trailing: m.value.path === 'arc' ? 'Arc' : 'Surface',
          }))}
          selectedKey={selected?.key}
          onSelect={setSelKey}
          onAdd={add}
          addLabel="Add transport mode"
          emptyText="No transport modes. Add the first one."
        />
        {selected ? (
          <section className="card dm-detail" aria-label={`Transport mode ${selected.value.label || selected.value.id}`} key={selected.key}>
            <div className="row dm-detail-head">
              <span className="dm-dot lg" style={{ background: selected.value.color }} />
              <h3>{selected.value.label || 'Untitled mode'}</h3>
              <span className="spacer" />
              {draft.defaults.modeKey === selected.key ? (
                <span className="badge accent" title="Used when a record's mode is missing or matches nothing">
                  <Star size={11} /> Default mode
                </span>
              ) : (
                <button type="button" className="btn sm" title="Use this mode when a record's mode is missing or matches nothing" onClick={() => update((d) => ({ ...d, defaults: { ...d.defaults, modeKey: selected.key } }))}>
                  <Star size={13} /> Make default
                </button>
              )}
              <button type="button" className="btn sm danger" disabled={modes.length <= 1} title={modes.length <= 1 ? 'At least one transport mode is needed' : undefined} onClick={() => remove(selected.key)}>
                <Trash2 size={13} /> Remove
              </button>
            </div>
            <IssueList issues={issuesFor(issues, selected.key)} />
            <div className="dm-form-2">
              <div className="field">
                <label htmlFor={`${uid}-label`}>Label</label>
                <input id={`${uid}-label`} ref={labelRef} maxLength={60} className={fieldError(issues, selected.key, 'label') ? 'input invalid' : 'input'} value={selected.value.label} onChange={(e) => setModes((list) => relabel(list, selected.key, e.target.value))} />
              </div>
              <IdField value={selected.value.id} savedId={selected.savedId} noun="mode" invalid={!!fieldError(issues, selected.key, 'id')} onChange={(id) => setModes((list) => reId(list, selected.key, id))} />
            </div>
            <div className="field">
              <label htmlFor={`${uid}-aliases`}>Also read as this mode</label>
              <ChipInput
                id={`${uid}-aliases`}
                label="Source values read as this mode"
                values={selected.value.aliases ?? []}
                invalid={!!fieldError(issues, selected.key, 'aliases')}
                placeholder="e.g. OCEAN, vessel, FCL — press Enter after each"
                onChange={(aliases) => patch(selected.key, { aliases })}
              />
              <span className="help">Raw values from your sources that mean this mode. Upper and lower case are treated alike.</span>
            </div>
            <div className="field">
              <span className="label">Colour</span>
              <ColorField label="Mode colour" value={selected.value.color} invalid={!!fieldError(issues, selected.key, 'color')} onChange={(color) => patch(selected.key, { color })} />
            </div>
            <div className="field">
              <span className="label">Route on the globe</span>
              <ChoiceCards name={`${uid}-path`} label="Route on the globe" value={selected.value.path} choices={paths} onChange={(path) => patch(selected.key, { path })} />
            </div>
            <div className="field">
              <span className="label">Vehicle — what is drawn while the {item} is travelling</span>
              <AppearanceEditor value={selected.value.appearance} color={selected.value.color} subject={selected.value.label || 'this mode'} onChange={(appearance) => patch(selected.key, { appearance })} />
            </div>
          </section>
        ) : (
          <div className="empty">Add a transport mode to say how things travel.</div>
        )}
      </div>
    </div>
  );
}

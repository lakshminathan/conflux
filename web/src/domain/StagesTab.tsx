import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, GripVertical, Plus, Rows3, Star, Trash2, TriangleAlert } from 'lucide-react';
import { SCENE_KINDS, type SceneKind, type StageDef } from '@conflux/shared';
import { AppearanceEditor } from './AppearanceEditor.tsx';
import { ChipInput, ChoiceCards, ColorField, IdField, IssueList, type Choice } from './controls.tsx';
import { fieldError, issuesFor, newEntry, patchEntry, reId, relabel, type Draft, type Issue, type Keyed } from './draft.ts';

export interface TabProps {
  draft: Draft;
  update: (fn: (d: Draft) => Draft) => void;
  issues: Issue[];
}

const SCENE_LABELS: Record<SceneKind, string> = {
  auto: 'Automatic — chosen from the behaviour',
  loading: 'Loading bay — being prepared or loaded',
  quayside: 'Quayside — waiting at a terminal',
  travel: 'Travelling — the vehicle under way',
  inspection: 'Inspection — being checked or processed',
  delivery: 'Handover — the final leg',
  arrived: 'Arrived — set down at the end',
  asset: 'Your 3D model on a turntable',
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Progress for the entry now sitting at `index`: halfway between its neighbours, 0 at the front, 100 % at the back. */
function progressAt(list: Keyed<StageDef>[], index: number): number {
  const before = list[index - 1]?.value.progress;
  const after = list[index + 1]?.value.progress;
  if (before === undefined && after === undefined) return 0;
  if (before === undefined) return 0;
  if (after === undefined) return 1;
  return round2((before + after) / 2);
}

function moveStage(list: Keyed<StageDef>[], from: number, to: number): Keyed<StageDef>[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  next[to] = { ...moved!, value: { ...moved!.value, progress: progressAt(next, to) } };
  return next;
}

const sortByProgress = (list: Keyed<StageDef>[]): Keyed<StageDef>[] => [...list].sort((a, b) => a.value.progress - b.value.progress);

/** The journey stepper as the tracker draws it: the regular stages in order, problem states branching off below. */
export function JourneyStepper({ stages, currentKey, onPick }: { stages: Keyed<StageDef>[]; currentKey: string | undefined; onPick?: (key: string) => void }) {
  const main = stages.filter((s) => !s.value.exception);
  const exceptions = stages.filter((s) => s.value.exception);
  const current = stages.find((s) => s.key === currentKey);
  // An item in a problem state has still passed every regular stage up to its progress.
  const reached = current ? (current.value.exception ? main.filter((s) => s.value.progress <= current.value.progress).length - 1 : main.findIndex((s) => s.key === current.key)) : -1;
  return (
    <div className="dm-journey">
      {main.length === 0 ? (
        <p className="muted dm-small">Every stage is marked as a problem state, so there is no regular journey to draw.</p>
      ) : (
        <ol className="dm-stepper" style={{ gridTemplateColumns: `repeat(${main.length}, minmax(0, 1fr))` }} aria-label="Journey stages in order">
          {main.map((s, i) => {
            const isCurrent = current?.key === s.key;
            const done = i < reached || (i === reached && !isCurrent);
            return (
              <li key={s.key} className={isCurrent ? 'current' : done ? 'done' : undefined} style={{ ['--stage' as string]: s.value.color }}>
                <button type="button" onClick={() => onPick?.(s.key)} aria-current={isCurrent ? 'step' : undefined} title={`${s.value.label || s.value.id} — ${Math.round(s.value.progress * 100)} %`}>
                  <span className="dm-step-dot">{done || (isCurrent && s.value.terminal) ? <Check size={11} strokeWidth={3} /> : null}</span>
                  <span className="dm-step-label">{s.value.label || s.value.id || '—'}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {exceptions.length > 0 && (
        <div className="dm-exceptions">
          <span className="faint dm-small">Problem states:</span>
          {exceptions.map((s) => (
            <button key={s.key} type="button" className={current?.key === s.key ? 'dm-exception on' : 'dm-exception'} style={{ ['--stage' as string]: s.value.color }} onClick={() => onPick?.(s.key)}>
              <TriangleAlert size={12} /> {s.value.label || s.value.id}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function StagesTab({ draft, update, issues }: TabProps) {
  const uid = useId();
  const stages = draft.stages;
  const [selKey, setSelKey] = useState<string | undefined>(stages[0]?.key);
  const selected = stages.find((s) => s.key === selKey) ?? stages[0];
  const [dragKey, setDragKey] = useState<string>();
  const [overKey, setOverKey] = useState<string>();
  const focusLabel = useRef(false);
  const labelRef = useRef<HTMLInputElement>(null);
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    if (focusLabel.current) {
      focusLabel.current = false;
      labelRef.current?.focus();
      labelRef.current?.select();
    }
  }, [selKey]);

  const setStages = (fn: (list: Keyed<StageDef>[]) => Keyed<StageDef>[]) => update((d) => ({ ...d, stages: fn(d.stages) }));
  const patch = (key: string, p: Partial<StageDef>) => setStages((list) => patchEntry(list, key, p));

  function move(key: string, toIndex: number) {
    const from = stages.findIndex((s) => s.key === key);
    if (from < 0 || toIndex < 0 || toIndex >= stages.length || from === toIndex) return;
    setStages((list) => moveStage(list, from, toIndex));
    const s = stages[from]!;
    setAnnounce(`${s.value.label || s.value.id} moved to position ${toIndex + 1} of ${stages.length}.`);
  }

  function add() {
    const firstTerminal = stages.findIndex((s) => s.value.terminal);
    const at = firstTerminal >= 0 ? firstTerminal : stages.length;
    const entry = newEntry<StageDef>(stages, { id: '', label: 'New stage', color: '#475569', progress: 0, behavior: 'at_place', scene: 'auto' });
    setStages((list) => {
      const next = [...list];
      next.splice(at, 0, entry);
      next[at] = { ...entry, value: { ...entry.value, progress: list.length === 0 ? 0 : progressAt(next, at) } };
      return next;
    });
    focusLabel.current = true;
    setSelKey(entry.key);
  }

  function remove(key: string) {
    const index = stages.findIndex((s) => s.key === key);
    const rest = stages.filter((s) => s.key !== key);
    update((d) => ({
      ...d,
      stages: d.stages.filter((s) => s.key !== key),
      defaults: d.defaults.stageKey === key ? { ...d.defaults, stageKey: rest[0]?.key ?? '' } : d.defaults,
    }));
    setSelKey(rest[Math.min(index, rest.length - 1)]?.key);
  }

  function spaceEvenly() {
    setStages((list) => list.map((s, i) => ({ ...s, value: { ...s.value, progress: list.length === 1 ? 0 : round2(i / (list.length - 1)) } })));
  }

  const general = issues.filter((i) => !i.key);
  const terms = draft.terms;
  const item = terms.item.trim().toLowerCase() || 'item';
  const place = terms.place.trim().toLowerCase() || 'place';
  const behaviours: Choice<StageDef['behavior']>[] = [
    { value: 'at_origin', title: 'Waiting at the start', text: `The ${item} has not left yet. It is drawn at the ${place} it starts from.` },
    { value: 'moving', title: 'Travelling', text: `The ${item} is on its way. It is drawn as its vehicle, at the right point along the route.` },
    { value: 'at_place', title: 'Stopped on the way', text: `The ${item} is held somewhere in between: at its current ${place}, or its last reported position.` },
    { value: 'at_destination', title: 'At the end', text: `The ${item} has arrived. It is drawn at the ${place} it is going to.` },
  ];
  const defaultMode = draft.modes.find((m) => m.key === draft.defaults.modeKey) ?? draft.modes[0];

  return (
    <div className="dm-tab">
      <p className="dm-lead">
        The steps every {item} goes through, in order. A pipeline writes a stage id (or one of its aliases) into the field tagged <code>stage</code>; the tracker uses the stage to decide where the {item} is drawn, how far along it is, and whether it is finished or in trouble.
      </p>
      <IssueList issues={general} />

      <section className="card dm-journey-card" aria-labelledby={`${uid}-jh`}>
        <div className="row">
          <h3 id={`${uid}-jh`}>Journey preview</h3>
          <span className="faint dm-small">How the stepper looks for {selected ? `one ${item} in “${selected.value.label || selected.value.id}”` : `one ${item}`}. Click a step to edit it.</span>
        </div>
        <JourneyStepper stages={stages} currentKey={selected?.key} onPick={setSelKey} />
      </section>

      <div className="dm-split">
        <section className="dm-master" aria-label="Stages">
          <div className="row dm-master-head">
            <h3>Stages</h3>
            <span className="faint">{stages.length}</span>
            <span className="spacer" />
            <button type="button" className="btn sm" onClick={spaceEvenly} disabled={stages.length < 2} title="Spread progress evenly from 0 to 100 % in the current order">
              <Rows3 size={13} /> Space evenly
            </button>
          </div>
          {stages.length === 0 ? (
            <div className="empty dm-master-empty">No stages. Add the first one.</div>
          ) : (
            <ol className="dm-list">
              {stages.map((s, i) => {
                const name = s.value.label || s.value.id || `Stage ${i + 1}`;
                const bad = issuesFor(issues, s.key).some((x) => x.level === 'error');
                return (
                  <li
                    key={s.key}
                    className={`dm-item${selected?.key === s.key ? ' on' : ''}${overKey === s.key && dragKey && dragKey !== s.key ? ' over' : ''}${dragKey === s.key ? ' dragging' : ''}`}
                    onDragOver={(e) => {
                      if (!dragKey) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (overKey !== s.key) setOverKey(s.key);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragKey) move(dragKey, i);
                      setDragKey(undefined);
                      setOverKey(undefined);
                    }}
                  >
                    <span
                      className="dm-grip"
                      draggable
                      title="Drag to re-order"
                      aria-hidden="true"
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', s.key);
                        setDragKey(s.key);
                      }}
                      onDragEnd={() => {
                        setDragKey(undefined);
                        setOverKey(undefined);
                      }}
                    >
                      <GripVertical size={14} />
                    </span>
                    <button type="button" className="dm-item-main" aria-current={selected?.key === s.key ? 'true' : undefined} onClick={() => setSelKey(s.key)}>
                      <span className="dm-dot" style={{ background: s.value.color }} />
                      <span className="dm-item-text">
                        <span className="dm-item-name">
                          {name}
                          {bad && <TriangleAlert size={13} className="dm-item-bad" aria-label="Has problems" />}
                        </span>
                        <span className="dm-item-sub">
                          <span className="mono">{s.value.id || '—'}</span>
                          {draft.defaults.stageKey === s.key && <span className="badge accent">Default</span>}
                          {s.value.terminal && <span className="badge green">Ends journey</span>}
                          {s.value.exception && <span className="badge red">Problem</span>}
                        </span>
                      </span>
                      <span className="dm-item-num">{Math.round(s.value.progress * 100)} %</span>
                    </button>
                    <span className="dm-item-moves">
                      <button type="button" className="btn ghost icon sm" disabled={i === 0} aria-label={`Move ${name} earlier`} onClick={() => move(s.key, i - 1)}>
                        <ArrowUp size={14} />
                      </button>
                      <button type="button" className="btn ghost icon sm" disabled={i === stages.length - 1} aria-label={`Move ${name} later`} onClick={() => move(s.key, i + 1)}>
                        <ArrowDown size={14} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          <button type="button" className="btn dm-add" onClick={add}>
            <Plus size={15} /> Add stage
          </button>
          <span className="dm-sr" role="status" aria-live="polite">
            {announce}
          </span>
        </section>

        {selected ? (
          <section className="card dm-detail" aria-label={`Stage ${selected.value.label || selected.value.id}`} key={selected.key}>
            <div className="row dm-detail-head">
              <span className="dm-dot lg" style={{ background: selected.value.color }} />
              <h3>{selected.value.label || 'Untitled stage'}</h3>
              <span className="spacer" />
              {draft.defaults.stageKey === selected.key ? (
                <span className="badge accent" title="Used when a record's stage is missing or matches nothing">
                  <Star size={11} /> Default stage
                </span>
              ) : (
                <button type="button" className="btn sm" title="Use this stage when a record's stage is missing or matches nothing" onClick={() => update((d) => ({ ...d, defaults: { ...d.defaults, stageKey: selected.key } }))}>
                  <Star size={13} /> Make default
                </button>
              )}
              <button type="button" className="btn sm danger" disabled={stages.length <= 1} title={stages.length <= 1 ? 'At least one stage is needed' : undefined} onClick={() => remove(selected.key)}>
                <Trash2 size={13} /> Remove
              </button>
            </div>
            <IssueList issues={issuesFor(issues, selected.key)} />

            <div className="dm-form-2">
              <div className="field">
                <label htmlFor={`${uid}-label`}>Label</label>
                <input
                  id={`${uid}-label`}
                  ref={labelRef}
                  maxLength={60} className={fieldError(issues, selected.key, 'label') ? 'input invalid' : 'input'}
                  value={selected.value.label}
                  onChange={(e) => setStages((list) => relabel(list, selected.key, e.target.value))}
                />
                <span className="help">Shown on the stepper, in filters and on every {item}.</span>
              </div>
              <IdField
                value={selected.value.id}
                savedId={selected.savedId}
                noun="stage"
                invalid={!!fieldError(issues, selected.key, 'id')}
                onChange={(id) => setStages((list) => reId(list, selected.key, id))}
              />
            </div>

            <div className="field">
              <label htmlFor={`${uid}-aliases`}>Also read as this stage</label>
              <ChipInput
                id={`${uid}-aliases`}
                label="Source values read as this stage"
                values={selected.value.aliases ?? []}
                invalid={!!fieldError(issues, selected.key, 'aliases')}
                placeholder="e.g. DEPARTED, on vessel — press Enter after each"
                onChange={(aliases) => patch(selected.key, { aliases })}
              />
              <span className="help">Raw status values from your sources that mean this stage. Upper and lower case are treated alike, so a pipeline need not rename them.</span>
            </div>

            <div className="dm-form-2">
              <div className="field">
                <span className="label">Colour</span>
                <ColorField label="Stage colour" value={selected.value.color} invalid={!!fieldError(issues, selected.key, 'color')} onChange={(color) => patch(selected.key, { color })} />
              </div>
              <div className="field">
                <label htmlFor={`${uid}-progress`}>Progress when the {item} enters this stage</label>
                <div className="dm-progress">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    aria-label="Progress, slider"
                    value={Math.round(selected.value.progress * 100)}
                    onChange={(e) => patch(selected.key, { progress: Number(e.target.value) / 100 })}
                    onPointerUp={() => setStages(sortByProgress)}
                    onKeyUp={() => setStages(sortByProgress)}
                  />
                  <input
                    id={`${uid}-progress`}
                    type="number"
                    className={fieldError(issues, selected.key, 'progress') ? 'input invalid' : 'input'}
                    min={0}
                    max={100}
                    step={1}
                    value={Number.isFinite(selected.value.progress) ? Math.round(selected.value.progress * 100) : ''}
                    onChange={(e) => patch(selected.key, { progress: e.target.value === '' ? Number.NaN : Number(e.target.value) / 100 })}
                    onBlur={() => setStages(sortByProgress)}
                  />
                  <span className="faint">%</span>
                </div>
                <span className="help">Stages are ordered by this number. Moving a stage in the list sets it halfway between its new neighbours.</span>
              </div>
            </div>

            <div className="field">
              <span className="label">Behaviour — where the {item} is while in this stage</span>
              <ChoiceCards name={`${uid}-behaviour`} label="Behaviour" value={selected.value.behavior} choices={behaviours} onChange={(behavior) => patch(selected.key, { behavior })} />
            </div>

            <div className="dm-form-2">
              <div className="field">
                <label htmlFor={`${uid}-scene`}>Live scene</label>
                <select id={`${uid}-scene`} className="select" value={selected.value.scene} onChange={(e) => patch(selected.key, { scene: e.target.value as SceneKind })}>
                  {SCENE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {SCENE_LABELS[k]}
                    </option>
                  ))}
                </select>
                <span className="help">The small animated scene shown while one {item} in this stage is open.</span>
              </div>
              <div className="field">
                <span className="label">What this stage means</span>
                <label className="dm-toggle">
                  <input type="checkbox" className="checkbox" checked={selected.value.terminal ?? false} onChange={(e) => patch(selected.key, { terminal: e.target.checked })} />
                  <span>
                    <strong>Ends the journey</strong> — counted as completed, no longer under way.
                  </span>
                </label>
                <label className="dm-toggle">
                  <input type="checkbox" className="checkbox" checked={selected.value.exception ?? false} onChange={(e) => patch(selected.key, { exception: e.target.checked })} />
                  <span>
                    <strong>Problem state</strong> — shown in red and off the regular path, such as “Held”, “Lost” or “Returned”.
                  </span>
                </label>
              </div>
            </div>

            <div className="field">
              <label className="dm-toggle">
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={selected.value.appearance !== undefined}
                  onChange={(e) => patch(selected.key, { appearance: e.target.checked ? { ...(defaultMode?.value.appearance ?? { shape: 'box' }) } : undefined })}
                />
                <span>
                  <strong>Always draw a specific vehicle in this stage</strong> — instead of the transport mode’s own (a last mile that is always a van, whatever brought the {item} there).
                </span>
              </label>
              {selected.value.appearance && (
                <AppearanceEditor value={selected.value.appearance} color={selected.value.color} subject={`${selected.value.label || 'this stage'}`} onChange={(appearance) => patch(selected.key, { appearance })} />
              )}
            </div>
          </section>
        ) : (
          <div className="empty">Add a stage to describe the first step of a journey.</div>
        )}
      </div>
    </div>
  );
}

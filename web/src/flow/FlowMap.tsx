import { useMemo, useState, type FocusEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Boxes, ChevronDown, ChevronRight, GitBranch, MapPin, Plus, Route, Workflow } from 'lucide-react';
import type { IntegrationTrace, IntegrationTraceDetail } from '@conflux/shared';
import { ConnectorBadge, ConnectorIcon } from '../components/ConnectorIcon.tsx';
import { ErrorBanner } from '../components/Feedback.tsx';
import { formatDuration, formatNumber, relativeTime } from '../components/format.ts';
import { TestBadge } from './ConnectionEditor.tsx';
import { LinkLayer, type FlowLink, type LinkTone } from './LinkLayer.tsx';
import { MechanismGraph, STEP_ICON, StepChain } from './MechanismGraph.tsx';
import {
  HEALTH_BADGE,
  HEALTH_LABEL,
  condensedSteps,
  lineageKey,
  linkWidth,
  mechanismText,
  plural,
  resolveLineage,
  runDurationMs,
  scheduleText,
  type FlowView,
  type ModelView,
  type ResolvedLineage,
  type SystemView,
} from './model.ts';

type Hover = { t: 'field'; modelId: string; field: string } | { t: 'system'; id: string } | undefined;

interface Lit {
  systems: Set<string>;
  integrations: Set<string>;
  models: Set<string>;
  fields: Set<string>;
  nodes: Set<string>;
}

export interface FlowMapProps {
  view: FlowView;
  focusId: string | undefined;
  onFocus: (id: string) => void;
  /** Detail of the focused integration; undefined while loading or when it failed. */
  detail: IntegrationTraceDetail | undefined;
  detailError: string | undefined;
  onRetryDetail: () => void;
  /** The integrations list itself could not be loaded: the middle column says so instead of inviting a first pipeline. */
  traceUnavailable: boolean;
  onOpenConnection: (s: SystemView) => void;
  now: number;
}

function toneOf(i: IntegrationTrace, side: 'source' | 'dest'): LinkTone {
  if (i.health === 'failing') return 'failing';
  if (i.health === 'degraded') return 'degraded';
  if (!i.enabled) return 'idle';
  return side;
}

function downstream(detail: IntegrationTraceDetail, start: string[]): Set<string> {
  const seen = new Set(start);
  const queue = [...start];
  for (let i = 0; i < queue.length; i++) {
    for (const e of detail.edges ?? []) {
      if (e.source === queue[i] && !seen.has(e.target)) {
        seen.add(e.target);
        queue.push(e.target);
      }
    }
  }
  return seen;
}

export function FlowMap({ view, focusId, onFocus, detail, detailError, onRetryDetail, traceUnavailable, onOpenConnection, now }: FlowMapProps) {
  const [hover, setHover] = useState<Hover>();
  const focused = view.integrations.find((i) => i.id === focusId);
  const lineage = useMemo(() => (detail ? resolveLineage(detail) : new Map<string, ResolvedLineage>()), [detail]);

  const lit = useMemo<Lit | undefined>(() => {
    if (!hover) return undefined;
    if (hover.t === 'field') {
      const r = lineage.get(lineageKey(hover.modelId, hover.field));
      if (!r || !focusId) return undefined;
      return {
        systems: r.connectionIds,
        integrations: new Set([focusId]),
        models: new Set([hover.modelId]),
        fields: new Set([lineageKey(hover.modelId, hover.field)]),
        nodes: r.nodeIds,
      };
    }
    const sys = view.systems.find((s) => s.connection.id === hover.id);
    if (!sys) return undefined;
    const integrations = new Set(sys.usedBy.map((u) => u.integration.id));
    const models = new Set(sys.usedBy.flatMap((u) => u.integration.destinations.map((d) => d.modelId)));
    const fields = new Set<string>();
    for (const [key, r] of lineage) if (r.connectionIds.has(hover.id)) fields.add(key);
    const nodes = detail ? downstream(detail, detail.sources.filter((s) => s.connectionId === hover.id).map((s) => s.nodeId)) : new Set<string>();
    return { systems: new Set([hover.id]), integrations, models, fields, nodes };
  }, [hover, lineage, focusId, view.systems, detail]);

  const links = useMemo<FlowLink[]>(() => {
    const out: FlowLink[] = [];
    for (const s of view.systems) {
      for (const u of s.usedBy) {
        const i = u.integration;
        const isLit = lit ? lit.systems.has(s.connection.id) && lit.integrations.has(i.id) : false;
        out.push({
          id: `s:${s.connection.id}:${i.id}`,
          from: `sys:${s.connection.id}`,
          to: `int:${i.id}`,
          width: linkWidth(u.rows, view.maxRows),
          tone: toneOf(i, 'source'),
          animated: i.enabled,
          quiet: i.id !== focusId,
          lit: isLit,
          dim: lit ? !isLit : false,
        });
      }
    }
    for (const m of view.models) {
      for (const u of m.builtBy) {
        const i = u.integration;
        const isLit = lit ? lit.models.has(m.model.id) && lit.integrations.has(i.id) : false;
        out.push({
          id: `m:${i.id}:${m.model.id}`,
          from: `int:${i.id}`,
          to: `model:${m.model.id}`,
          width: linkWidth(u.rows, view.maxRows),
          tone: toneOf(i, 'dest'),
          animated: i.enabled,
          quiet: i.id !== focusId,
          lit: isLit,
          dim: lit ? !isLit : false,
        });
      }
    }
    return out;
  }, [view, focusId, lit]);

  const hoverSystem = (id: string) => ({
    onMouseEnter: () => setHover({ t: 'system', id }),
    onMouseLeave: () => setHover(undefined),
    // Highlight for keyboard navigation only. Closing the connection dialog hands focus back to this card's
    // button from script: that is not the user arriving here (the focus comes from nowhere, or is not a
    // keyboard focus), and with the pointer elsewhere no mouseleave would ever clear the highlight again.
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.relatedTarget !== null && e.target.matches(':focus-visible')) setHover({ t: 'system', id });
    },
    onBlur: () => setHover(undefined),
  });

  return (
    <div className={lit ? 'fl-map has-hl' : 'fl-map'}>
      <div className="fl-heads" aria-hidden="true">
        <div className="fl-head tone-source">
          <span className="fl-head-title">Systems</span>
          <span className="fl-head-sub">where the data comes from</span>
        </div>
        <div className="fl-head tone-step">
          <span className="fl-head-title">Mechanism</span>
          <span className="fl-head-sub">how each integration reshapes it</span>
        </div>
        <div className="fl-head tone-dest">
          <span className="fl-head-title">Global model</span>
          <span className="fl-head-sub">what is being assembled, field by field</span>
        </div>
      </div>

      <div className="fl-body">
        <LinkLayer attr="data-flow-anchor" links={links} cap={300} layoutKey={`${focusId ?? ''}:${detail?.id ?? ''}:${detailError ?? ''}`} />

        <section className="fl-col" aria-label="Systems">
          <h2 className="fl-col-title">Systems</h2>
          <ul className="fl-list">
            {view.systems.map((s) => {
              const id = s.connection.id;
              const cls = ['fl-sys', lit?.systems.has(id) && 'is-lit', s.usedBy.length === 0 && !traceUnavailable && 'is-unused'].filter(Boolean).join(' ');
              return (
                <li key={id} className={cls} data-flow-anchor={`sys:${id}`} {...hoverSystem(id)}>
                  <button type="button" className="fl-sys-main" onClick={() => onOpenConnection(s)} title="Open connection settings">
                    <span className="fl-sys-head">
                      <ConnectorBadge kind={s.connection.kind} />
                      <span className="fl-sys-title">
                        <span className="fl-sys-name">{s.connection.name}</span>
                        <span className="fl-sys-kind">{s.spec?.label ?? s.connection.kind}</span>
                      </span>
                    </span>
                    <span className="fl-sys-mech">{mechanismText(s.connection.kind, s.mode)}</span>
                    <span className="fl-sys-foot">
                      <TestBadge test={s.connection.lastTest} now={now} />
                      {s.usedBy.length > 0 && (
                        <span className="fl-sys-rows">
                          {formatNumber(s.rowsLastRun)} {s.rowsLastRun === 1 ? 'row' : 'rows'} last run
                        </span>
                      )}
                    </span>
                  </button>
                  {s.usedBy.length > 0 ? (
                    <div className="fl-rel">
                      <span className="fl-rel-label">Feeds</span>
                      <MoreList
                        limit={3}
                        noun="integration"
                        items={s.usedBy.map((u) => (
                          <li key={u.integration.id}>
                            <button type="button" className="fl-textbtn" onClick={() => onFocus(u.integration.id)}>
                              {u.integration.name}
                            </button>
                            <span className="faint"> → {u.integration.destinations.map((d) => d.modelName).join(', ') || 'no model yet'}</span>
                          </li>
                        ))}
                      />
                    </div>
                  ) : traceUnavailable ? (
                    <div className="fl-rel">Which integrations read from this system is unknown right now.</div>
                  ) : (
                    <div className="fl-rel fl-unused">
                      <span>Not feeding any integration yet</span>
                      <Link to="/pipelines" className="btn sm">
                        <Workflow size={14} /> Build a pipeline
                      </Link>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <section className="fl-col" aria-label="Mechanism: integrations and their steps">
          <h2 className="fl-col-title">Mechanism</h2>
          {view.integrations.length === 0 ? (
            traceUnavailable ? (
              <div className="fl-invite">
                <h3>Flow data is unavailable</h3>
                <p>The integrations could not be loaded, so the steps between these systems and the models cannot be drawn. Use Retry above.</p>
              </div>
            ) : (
              <div className="fl-invite">
                <span className="fl-invite-icon" aria-hidden="true">
                  <Workflow size={20} />
                </span>
                <h3>No integrations yet</h3>
                <p>
                  A pipeline reads from the systems on the left, joins and reshapes their rows, and writes the result into a model. Build one and its
                  steps appear here.
                </p>
                <Link to="/pipelines" className="btn primary">
                  <Plus size={16} /> Build a pipeline
                </Link>
              </div>
            )
          ) : (
            <ul className="fl-list">
              {view.integrations.map((i) => (
                <Lane
                  key={i.id}
                  integration={i}
                  focused={i.id === focusId}
                  lit={lit?.integrations.has(i.id) ?? false}
                  litNodes={i.id === focusId ? lit?.nodes : undefined}
                  detail={i.id === focusId && detail?.id === i.id ? detail : undefined}
                  detailError={i.id === focusId ? detailError : undefined}
                  onRetryDetail={onRetryDetail}
                  onFocus={() => onFocus(i.id)}
                  now={now}
                />
              ))}
            </ul>
          )}
        </section>

        <section className="fl-col" aria-label="Global model">
          <h2 className="fl-col-title">Global model</h2>
          {view.models.length === 0 ? (
            <div className="fl-invite">
              <span className="fl-invite-icon tone-dest" aria-hidden="true">
                <Boxes size={20} />
              </span>
              <h3>No models yet</h3>
              <p>A model is the shape every source is converted into. Define its fields first, then map sources onto it.</p>
              <Link to="/models" className="btn">
                Define a model
              </Link>
            </div>
          ) : (
            <ul className="fl-list">
              {view.models.map((m) => (
                <ModelCard
                  key={m.model.id}
                  view={m}
                  focused={focused}
                  focusedWrites={focused ? m.builtBy.some((u) => u.integration.id === focused.id) : false}
                  lineage={lineage}
                  lineageReady={detail !== undefined && detail.id === focusId}
                  lit={lit}
                  usageKnown={!traceUnavailable}
                  onHover={setHover}
                  onFocusIntegration={onFocus}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

// ───────────── mechanism lane ─────────────

interface LaneProps {
  integration: IntegrationTrace;
  focused: boolean;
  lit: boolean;
  litNodes: Set<string> | undefined;
  detail: IntegrationTraceDetail | undefined;
  detailError: string | undefined;
  onRetryDetail: () => void;
  onFocus: () => void;
  now: number;
}

function Lane({ integration: i, focused, lit, litNodes, detail, detailError, onRetryDetail, onFocus, now }: LaneProps) {
  const run = i.lastRun;
  const duration = runDurationMs(run);
  const condensed = condensedSteps(i.steps);
  const errors = i.steps.reduce((n, s) => n + (s.errors || 0), 0);
  const sourceKinds = [...new Map(i.sources.map((s) => [s.connectionId, s])).values()];
  const cls = ['fl-lane', `health-${i.health}`, focused && 'is-focused', lit && 'is-lit', !i.enabled && 'is-paused'].filter(Boolean).join(' ');

  return (
    <li
      className={cls}
      data-flow-anchor={`int:${i.id}`}
      onClick={(e) => {
        // a click anywhere on a collapsed lane focuses it; links and buttons inside keep their own behaviour
        if (!focused && !(e.target as HTMLElement).closest('a,button')) onFocus();
      }}
    >
      <div className="fl-lane-head">
        <button type="button" className="fl-lane-title" aria-expanded={focused} onClick={onFocus} title={focused ? undefined : 'Show how this integration builds the model'}>
          {focused ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
          <span className="fl-clip">{i.name}</span>
        </button>
        <span className={HEALTH_BADGE[i.health]} title={`Health: ${HEALTH_LABEL[i.health]}`}>
          <span className={i.enabled && i.health !== 'idle' ? 'dot live' : 'dot'} /> {HEALTH_LABEL[i.health]}
        </span>
        {i.openAlerts > 0 && (
          <Link to="/alerts" className="badge red fl-alerts" title="Open the alerts for this integration">
            <AlertTriangle size={12} aria-hidden="true" /> {plural(i.openAlerts, 'open alert')}
          </Link>
        )}
      </div>

      <p className="fl-lane-meta">
        <span>{scheduleText(i.schedule, i.enabled)}</span>
        {run ? (
          <>
            <span className={run.status === 'failed' ? 'fl-bad' : undefined}>
              last run {run.status === 'success' ? 'succeeded' : run.status}
              {duration !== undefined && ` in ${formatDuration(duration)}`}
            </span>
            <span>{relativeTime(run.finishedAt ?? run.startedAt, now)}</span>
            <span>{formatNumber(run.rowsWritten)} rows written</span>
          </>
        ) : (
          <span>never run</span>
        )}
        {errors > 0 && <span className="fl-bad">{plural(errors, 'row error')}</span>}
      </p>
      {run?.status === 'failed' && run.error && <p className="fl-lane-error">{run.error}</p>}

      <div className="fl-chain" aria-label="Summary of the mechanism">
        <span className="fl-chip tone-source" title={i.sources.map((s) => `${s.connectionName}: ${s.detail}`).join('\n')}>
          <span className="fl-chip-icons" aria-hidden="true">
            {sourceKinds.slice(0, 4).map((s) => (
              <ConnectorIcon key={s.connectionId} kind={s.kind} size={13} />
            ))}
          </span>
          {plural(i.sources.length, 'source')}
        </span>
        <ArrowRight size={14} className="fl-chain-arrow" aria-hidden="true" />
        {condensed.length === 0 ? (
          <span className="fl-chip tone-step">written as is</span>
        ) : (
          condensed.map((c) => {
            const Icon = STEP_ICON[c.kind];
            return (
              <span key={c.kind} className="fl-chip tone-step">
                <Icon size={13} aria-hidden="true" /> {c.text}
              </span>
            );
          })
        )}
        <ArrowRight size={14} className="fl-chain-arrow" aria-hidden="true" />
        {i.destinations.length === 0 ? (
          <span className="fl-chip">no destination</span>
        ) : (
          i.destinations.map((d) => (
            <span key={d.nodeId} className="fl-chip tone-dest" title={`${d.writeMode} · ${plural(d.mappedFields, 'field')} mapped`}>
              <Boxes size={13} aria-hidden="true" /> {d.modelName}
            </span>
          ))
        )}
      </div>

      {focused && (
        <div className="fl-lane-body">
          {detail ? (
            <MechanismGraph detail={detail} litNodes={litNodes} />
          ) : (
            <>
              {detailError ? (
                <ErrorBanner message={`The step graph could not be loaded (${detailError}). Showing the steps in order instead.`} onRetry={onRetryDetail} />
              ) : (
                <p className="faint fl-graph-loading" role="status">
                  Loading the step graph…
                </p>
              )}
              <StepChain integration={i} />
            </>
          )}
        </div>
      )}

      <div className="fl-lane-actions">
        <Link to={`/pipelines/${i.id}`} className="btn sm" aria-label={`Open pipeline ${i.name}`}>
          <GitBranch size={14} /> Open pipeline
        </Link>
        <Link to={`/traceability/${i.id}`} className="btn sm" aria-label={`Trace ${i.name}`}>
          <Route size={14} /> Trace
        </Link>
      </div>
    </li>
  );
}

// ───────────── global model card ─────────────

interface ModelCardProps {
  view: ModelView;
  focused: IntegrationTrace | undefined;
  focusedWrites: boolean;
  lineage: Map<string, ResolvedLineage>;
  lineageReady: boolean;
  lit: Lit | undefined;
  usageKnown: boolean;
  onHover: (h: Hover) => void;
  onFocusIntegration: (id: string) => void;
}

const COLLAPSED_FIELDS = 10;

function ModelCard({ view, focused, focusedWrites, lineage, lineageReady, lit, usageKnown, onHover, onFocusIntegration }: ModelCardProps) {
  const { model, builtBy } = view;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const cls = ['fl-model', focusedWrites && 'is-focused', lit?.models.has(model.id) && 'is-lit', builtBy.length === 0 && usageKnown && 'is-unused'].filter(Boolean).join(' ');
  const mapped = focusedWrites ? model.fields.filter((f) => lineage.has(lineageKey(model.id, f.name))).length : 0;

  return (
    <li className={cls} data-flow-anchor={`model:${model.id}`}>
      <div className="fl-model-head">
        <span className="fl-model-tile" aria-hidden="true">
          <Boxes size={16} />
        </span>
        <span className="fl-model-title">
          <Link to="/models" className="fl-model-name" title="Open models">
            {model.name}
          </Link>
          <span className="fl-model-count">
            {formatNumber(model.recordCount)} {model.recordCount === 1 ? 'record' : 'records'} · {plural(model.fields.length, 'field')}
          </span>
        </span>
        {model.trackable && (
          <span className="badge accent" title="All tracking roles are mapped: its records appear on the tracking globe">
            <MapPin size={12} aria-hidden="true" /> Trackable
          </span>
        )}
      </div>

      <div className="fl-rel">
        {builtBy.length === 0 ? (
          <span>{usageKnown ? 'No integration writes to this model yet' : 'Which integrations write to this model is unknown right now.'}</span>
        ) : (
          <>
            <span className="fl-rel-label">Built by</span>
            <MoreList
              limit={3}
              noun="integration"
              items={builtBy.map((u) => {
                const names = [...new Set(u.integration.sources.map((s) => s.connectionName))];
                return (
                  <li key={u.integration.id}>
                    <button type="button" className="fl-textbtn" onClick={() => onFocusIntegration(u.integration.id)}>
                      {u.integration.name}
                    </button>
                    <span className="faint" title={names.join(', ')}>
                      {' '}
                      from {names.length === 0 ? 'no sources' : names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`}
                    </span>
                  </li>
                );
              })}
            />
          </>
        )}
      </div>

      {focusedWrites && focused ? (
        <>
          <p className="fl-model-note">
            {lineageReady
              ? `${mapped} of ${model.fields.length} fields are written by ${focused.name}. Hover a field to see what it depends on.`
              : `Working out where each field comes from…`}
          </p>
          <ul className="fl-fields">
            {model.fields.map((f) => {
              const key = lineageKey(model.id, f.name);
              const r = lineage.get(key);
              const isOpen = open.has(f.name);
              const hoverProps = r
                ? {
                    onMouseEnter: () => onHover({ t: 'field', modelId: model.id, field: f.name }),
                    onMouseLeave: () => onHover(undefined),
                    onFocus: () => onHover({ t: 'field', modelId: model.id, field: f.name }),
                    onBlur: () => onHover(undefined),
                  }
                : {};
              const fieldCls = ['fl-field', lit?.fields.has(key) && 'is-lit', !r && 'is-unmapped', isOpen && 'is-open'].filter(Boolean).join(' ');
              return (
                <li key={f.name} className={fieldCls} {...hoverProps}>
                  <button
                    type="button"
                    className="fl-field-btn"
                    aria-expanded={r ? isOpen : undefined}
                    disabled={!r}
                    title={r ? `${f.name} ← ${r.lineage.expression}` : undefined}
                    onClick={() =>
                      setOpen((prev) => {
                        const next = new Set(prev);
                        if (!next.delete(f.name)) next.add(f.name);
                        return next;
                      })
                    }
                  >
                    <span className="fl-field-line">
                      <span className="fl-field-name mono">{f.name}</span>
                      {model.primaryKey.includes(f.name) && <span className="fl-field-key">key</span>}
                      {r ? (
                        <span className="fl-field-expr mono">
                          <span aria-hidden="true">← </span>
                          <span className="fl-sr">computed as </span>
                          {r.lineage.expression}
                        </span>
                      ) : (
                        <span className="fl-field-none">{lineageReady ? 'not written by this integration' : ''}</span>
                      )}
                      <span className="fl-field-type">{f.type}</span>
                    </span>
                    {r && (
                      <span className="fl-field-origins">
                        <span className="fl-field-from">from</span>
                        {r.systems.length > 0 ? (
                          <>
                            {r.systems.slice(0, 2).map((s) => (
                              <span key={s.connectionId ?? s.connectionName} className="fl-origin">
                                {s.kind && <ConnectorIcon kind={s.kind} size={11} />}
                                <span className="fl-clip">{s.connectionName}</span>
                              </span>
                            ))}
                            {r.systems.length > 2 && (
                              <span className="fl-origin is-more" title={r.systems.slice(2).map((s) => s.connectionName).join(', ')}>
                                +{r.systems.length - 2}
                                <span className="fl-sr"> more: {r.systems.slice(2).map((s) => s.connectionName).join(', ')}</span>
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="fl-origin is-const">no source column (constant or row count)</span>
                        )}
                      </span>
                    )}
                  </button>
                  {r && isOpen && (
                    <div className="fl-field-detail">
                      <code className="fl-field-full">
                        {f.name} ← {r.lineage.expression}
                      </code>
                      {r.systems.length > 0 ? (
                        <p>
                          <span className="fl-rel-label">From</span>{' '}
                          {r.systems.map((s, n) => (
                            <span key={s.connectionId ?? s.connectionName}>
                              {n > 0 && ' · '}
                              {s.connectionName}
                              {s.columns.length > 0 && <span className="mono faint"> ({s.columns.join(', ')})</span>}
                            </span>
                          ))}
                        </p>
                      ) : (
                        <p className="faint">Does not read any source column.</p>
                      )}
                      {(r.lineage.via?.length ?? 0) > 0 && (
                        <p>
                          <span className="fl-rel-label">Via</span> {r.lineage.via.join(' → ')}
                        </p>
                      )}
                      {f.role && (
                        <p>
                          <span className="fl-rel-label">Role</span> <span className="mono">{f.role}</span>
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <>
          <ul className="fl-fieldchips" aria-label={`Fields of ${model.name}`}>
            {(showAll ? model.fields : model.fields.slice(0, COLLAPSED_FIELDS)).map((f) => (
              <li key={f.name} className="mono" title={`${f.name}: ${f.type}${f.role ? ` · role ${f.role}` : ''}`}>
                {f.name}
              </li>
            ))}
          </ul>
          {model.fields.length > COLLAPSED_FIELDS && (
            <button type="button" className="fl-textbtn fl-more" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer fields' : `Show all ${model.fields.length} fields`}
            </button>
          )}
          {model.fields.length === 0 && <p className="faint">This model has no fields yet.</p>}
        </>
      )}
    </li>
  );
}

/** A list that shows its first few entries and reveals the rest on request, so busy systems and models stay compact. */
function MoreList({ items, limit, noun }: { items: ReactNode[]; limit: number; noun: string }) {
  const [all, setAll] = useState(false);
  const hidden = items.length - limit;
  return (
    <>
      <ul>{all || hidden <= 0 ? items : items.slice(0, limit)}</ul>
      {hidden > 0 && (
        <button type="button" className="fl-textbtn fl-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `and ${plural(hidden, `more ${noun}`)}`}
        </button>
      )}
    </>
  );
}

/** Placeholder with the same three-column shape while the first load is in flight. */
export function FlowSkeleton() {
  return (
    <div className="fl-map" role="status" aria-label="Loading the data-flow map">
      <div className="fl-body fl-skeleton" aria-hidden="true">
        <div className="fl-col">
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="fl-skel" style={{ height: 112 }} />
          ))}
        </div>
        <div className="fl-col">
          <div className="fl-skel" style={{ height: 260 }} />
          <div className="fl-skel" style={{ height: 120 }} />
        </div>
        <div className="fl-col">
          <div className="fl-skel" style={{ height: 320 }} />
        </div>
      </div>
    </div>
  );
}

import { Component, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, Boxes, Check, Database, ExternalLink, PencilLine, Workflow, X } from 'lucide-react';
import type { DataModel, DomainConfig, Lineage, Shipment, ShipmentEvent, Site, StageDef } from '@conflux/shared';
import { modeOf, placeTypeOf, stageOf } from '../domain/useDomain.ts';
import { Diorama, sceneCaption } from './Diorama.tsx';
import {
  endName,
  endsOf,
  fmtAgo,
  fmtDate,
  fmtDateTime,
  fmtEta,
  fmtNumber,
  fmtValue,
  isManualLineage,
  lower,
  orderedStages,
  placePath,
  safeColor,
  stageBadge,
  stageLabel,
} from './format.ts';
import { ModeIcon } from './ModeIcon.tsx';
import type { DetailState } from './useTracking.ts';

interface DrawerProps {
  shipment: Shipment | undefined;
  detail: DetailState;
  models: DataModel[];
  domain: DomainConfig;
  sites: ReadonlyMap<string, Site>;
  reduced: boolean;
  webgl: boolean;
  onClose: () => void;
}

export function DetailDrawer({ shipment, detail, models, domain, sites, reduced, webgl, onClose }: DrawerProps) {
  const item = domain.terms.item;
  if (!shipment) {
    return (
      <aside className="trk-right trk-glass">
        <div className="trk-drawer-head">
          <h2>{item}</h2>
          <span className="spacer" />
          <button className="btn ghost icon sm" onClick={onClose} aria-label="Close details">
            <X size={15} />
          </button>
        </div>
        <div className="trk-section">
          {detail.loading ? (
            <p className="muted">Loading {lower(item)}…</p>
          ) : (
            <div className="banner warn">
              {detail.notFound ? `This ${lower(item)} no longer exists in its destination model.` : (detail.error ?? `${item} not found.`)}
            </div>
          )}
        </div>
      </aside>
    );
  }

  const s = shipment;
  const stage = stageOf(domain, s.stage);
  const mode = modeOf(domain, s.mode);
  const color = safeColor(mode.color);
  const model = models.find((m) => m.id === s.modelId);
  const ends = endsOf(s, sites);
  // Red only when the configuration flags the stage as a problem state: status texts are free wording
  // ("Pending analysis", "Under review") and say nothing about that.
  const held = !!stage.exception;
  const badge = stageBadge(stage);

  return (
    <aside className="trk-right trk-glass" aria-label={`${item} ${s.id}`}>
      <div className="trk-drawer-head">
        <span className="trk-mode-dot" style={{ background: color }}>
          <ModeIcon mode={mode} size={15} />
        </span>
        <div className="trk-drawer-title">
          <h2 className="mono">{s.id}</h2>
          {s.description && <p className="muted">{s.description}</p>}
        </div>
        <button className="btn ghost icon sm" onClick={onClose} aria-label="Close details">
          <X size={15} />
        </button>
      </div>

      <section className="trk-section">
        <div className="trk-route-line">
          <div>
            <span className="eyebrow">From</span>
            <PlaceName name={endName(s.origin, ends.originSite)} site={ends.originSite} domain={domain} />
          </div>
          <ArrowRight size={16} className="faint" />
          <div>
            <span className="eyebrow">To</span>
            <PlaceName name={endName(s.destination, ends.destSite)} site={ends.destSite} domain={domain} />
          </div>
        </div>
        {ends.currentSite && (
          <div className="trk-now-at">
            <span className="eyebrow">Now at</span>
            <PlaceName name={ends.currentSite.name} site={ends.currentSite} domain={domain} />
          </div>
        )}
        <Stepper domain={domain} stage={stage} held={held} />
        <div className="trk-progress" title={`${Math.round(s.progress * 100)}% of the journey`}>
          <span style={{ width: `${Math.round(Math.min(1, Math.max(0, s.progress)) * 100)}%`, background: color }} />
        </div>
        <dl className="trk-facts">
          <Fact label="Carrier" value={s.carrier} />
          <Fact label="Vehicle" value={s.vehicleId} />
          <Fact label="Quantity" value={s.quantity == null ? undefined : fmtNumber(s.quantity)} />
          <Fact label="Weight" value={s.weightKg == null ? undefined : fmtNumber(s.weightKg, ' kg')} />
          <Fact label="Departed" value={s.departedAt ? fmtDate(s.departedAt) : undefined} />
          <Fact label="ETA" value={s.eta ? `${fmtDate(s.eta)} · ${fmtEta(s, stage)}` : undefined} />
          <Fact label="Status" value={s.status} tone={held ? 'red' : undefined} />
          <Fact label="Last update" value={fmtAgo(s.updatedAt)} title={fmtDateTime(s.updatedAt)} />
          <Fact label="Mode" value={mode.label} />
          {/* Only where the record says which countries it moves between: without them "Domestic" would be a guess. */}
          {s.origin.country && s.destination.country && <Fact label="Scope" value={s.international ? 'International' : 'Domestic'} />}
        </dl>
      </section>

      <section className="trk-section">
        <div className="trk-section-head">
          <span className="eyebrow">Live scene</span>
          <span className={badge.className} style={badge.style}>
            {stage.label}
          </span>
        </div>
        {webgl ? (
          <div className="trk-diorama">
            <SceneBoundary>
              <Diorama shipment={s} domain={domain} sites={sites} reduced={reduced} />
            </SceneBoundary>
          </div>
        ) : null}
        <p className="trk-caption">{sceneCaption(s, domain, sites)}</p>
      </section>

      <section className="trk-section">
        <div className="trk-section-head">
          <span className="eyebrow">From source to destination</span>
        </div>
        {detail.error && !detail.detail && <div className="banner error">{detail.error}</div>}
        {!detail.detail && detail.loading && <p className="muted">Loading lineage…</p>}
        {detail.detail && detail.detail.lineage.length === 0 && (
          <p className="muted">No lineage has been recorded for this record yet.</p>
        )}
        {detail.detail?.lineage.map((l) => (
          <LineageDiagram key={`${l.pipelineId}:${l.runId}`} lineage={l} modelName={model?.name} />
        ))}
      </section>

      <section className="trk-section">
        <div className="trk-section-head">
          <span className="eyebrow">Event timeline</span>
          {detail.detail && <span className="faint">{detail.detail.events.length} events</span>}
        </div>
        {detail.detail ? <Timeline events={detail.detail.events} domain={domain} /> : detail.loading ? <p className="muted">Loading events…</p> : null}
      </section>
    </aside>
  );
}

function Fact({ label, value, tone, title }: { label: string; value: string | undefined; tone?: 'red'; title?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd title={title ?? value} style={tone ? { color: 'var(--red)' } : undefined}>
        {value === undefined || value === '' ? '—' : value}
      </dd>
    </div>
  );
}

/** A place name; a link that selects the place when the item is linked to one. */
function PlaceName({ name, site, domain }: { name: string; site: Site | undefined; domain: DomainConfig }) {
  if (!site) return <strong title={name}>{name}</strong>;
  const type = placeTypeOf(domain, site.typeId);
  return (
    <Link className="trk-place-link" to={placePath(site)} title={`${name} · ${type.label} — open this ${lower(domain.terms.place)}`}>
      <i style={{ background: safeColor(type.color) }} />
      <strong>{name}</strong>
    </Link>
  );
}

/**
 * The journey as the configured stages in order of progress. Exception stages are side tracks, not
 * steps everyone passes, so they appear only while the item is in one — in red, at their place in the order.
 */
function Stepper({ domain, stage, held }: { domain: DomainConfig; stage: StageDef; held: boolean }) {
  const steps = orderedStages(domain).filter((st) => !st.exception || st.id === stage.id);
  const index = steps.findIndex((st) => st.id === stage.id);
  const finished = !!stage.terminal && !stage.exception;
  return (
    <ol className="trk-stepper" aria-label="Journey stages" style={{ gridTemplateColumns: `repeat(${Math.max(1, steps.length)}, minmax(44px, 1fr))` }}>
      {steps.map((st, i) => {
        const done = i < index || finished;
        const current = i === index && !finished;
        return (
          <li
            key={st.id}
            className={`${done ? 'done' : current ? 'current' : 'upcoming'}${current && held ? ' held' : ''}`}
            title={st.label}
            aria-current={i === index ? 'step' : undefined}
          >
            <span className="trk-step-dot">{done ? <Check size={11} strokeWidth={3} /> : null}</span>
            <span className="trk-step-label">{st.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

const KIND_LABEL: Record<string, string> = {
  filter: 'Filter',
  map: 'Map',
  join: 'Join',
  aggregate: 'Aggregate',
  union: 'Union',
  dedupe: 'Dedupe',
  sort: 'Sort',
};

export function LineageDiagram({ lineage, modelName }: { lineage: Lineage; modelName: string | undefined }) {
  if (isManualLineage(lineage)) {
    return (
      <div className="trk-lineage">
        <div className="trk-lin-flow manual">
          <div className="trk-chip blue">
            <PencilLine size={13} />
            <div>
              <strong>Manual entry</strong>
              <span>typed in by hand, no pipeline</span>
            </div>
          </div>
          <ArrowRight size={15} className="faint" />
          <div className="trk-chip teal">
            <Boxes size={13} />
            <div>
              <strong>{modelName ?? 'Destination model'}</strong>
              <span>model</span>
            </div>
          </div>
        </div>
      </div>
    );
  }
  const transforms = lineage.steps.filter((st) => st.kind !== 'source' && st.kind !== 'destination');
  const destination = lineage.steps.find((st) => st.kind === 'destination');
  return (
    <div className="trk-lineage">
      <div className="trk-lin-flow">
        <div className="trk-lin-col">
          <span className="trk-lin-title">Sources</span>
          {lineage.sources.length === 0 && <span className="faint">Unknown source</span>}
          {lineage.sources.map((src) => (
            <div key={src.nodeId} className="trk-chip blue" title={`${src.nodeLabel} · ${src.connectionName}`}>
              <Database size={13} />
              <div>
                <strong>{src.connectionName}</strong>
                <span>
                  {src.kind} · {src.nodeLabel}
                </span>
              </div>
            </div>
          ))}
        </div>
        <ArrowRight size={15} className="trk-lin-arrow" />
        <div className="trk-lin-col">
          <span className="trk-lin-title">Logic</span>
          {transforms.length === 0 && (
            <div className="trk-chip violet">
              <Workflow size={13} />
              <div>
                <strong>Direct mapping</strong>
                <span>no transform steps</span>
              </div>
            </div>
          )}
          {transforms.map((st, i) => (
            <div key={st.nodeId} className="trk-lin-step">
              {i > 0 && <ArrowDown size={11} className="faint" />}
              <div className="trk-chip violet" title={st.label}>
                <Workflow size={13} />
                <div>
                  <strong>{st.label}</strong>
                  <span>{KIND_LABEL[st.kind] ?? st.kind}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
        <ArrowRight size={15} className="trk-lin-arrow" />
        <div className="trk-lin-col">
          <span className="trk-lin-title">Destination</span>
          <div className="trk-chip teal" title={destination?.label}>
            <Boxes size={13} />
            <div>
              <strong>{modelName ?? destination?.label ?? 'Destination model'}</strong>
              <span>{modelName && destination ? destination.label : 'model'}</span>
            </div>
          </div>
        </div>
      </div>
      <div className="trk-lin-foot">
        <span className="muted" title={`Run ${lineage.runId}`}>
          {lineage.pipelineName}
        </span>
        <span className="spacer" />
        <Link className="btn sm" to={`/pipelines/${encodeURIComponent(lineage.pipelineId)}`}>
          Open pipeline <ExternalLink size={12} />
        </Link>
      </div>
    </div>
  );
}

const COLLAPSED_EVENTS = 5;
const COLLAPSED_CHANGES = 3;
/** Mirrors the server's per-record history limit (MAX_HISTORY_PER_RECORD). */
const HISTORY_CAP = 200;

export function Timeline({ events, domain }: { events: ShipmentEvent[]; domain: DomainConfig }) {
  const [all, setAll] = useState(false);
  if (events.length === 0) return <p className="muted">No events recorded yet.</p>;
  // events arrive oldest first; keep each one's predecessor so stage changes can be described.
  const items = events.map((e, i) => ({ e, prev: i > 0 ? events[i - 1] : undefined })).reverse();
  const shown = all ? items : items.slice(0, COLLAPSED_EVENTS);
  // The server keeps a bounded history, so the oldest surviving event is not necessarily the insert.
  const trimmed = events.length >= HISTORY_CAP && !isCreate(events[0]!);
  return (
    <div className="trk-timeline">
      {shown.map(({ e, prev }) => (
        <TimelineItem key={e.id} event={e} prevStage={prev?.stage} oldest={!prev} domain={domain} />
      ))}
      {trimmed && shown.length === items.length && <p className="faint trk-trimmed">Earlier history is no longer kept.</p>}
      {items.length > COLLAPSED_EVENTS && (
        <button className="btn ghost sm" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${items.length} events`}
        </button>
      )}
    </div>
  );
}

/** An insert is recognised from its data alone: every changed field has no previous value. */
function isCreate(event: ShipmentEvent): boolean {
  const changes = Object.values(event.changes ?? {});
  return changes.length > 0 && changes.every((c) => c.from === undefined);
}

function TimelineItem({
  event,
  prevStage,
  oldest,
  domain,
}: {
  event: ShipmentEvent;
  prevStage: string | undefined;
  oldest: boolean;
  domain: DomainConfig;
}) {
  const label = (id: string): string => stageLabel(domain, id);
  const [open, setOpen] = useState(false);
  const changes = Object.entries(event.changes ?? {});
  const created = isCreate(event);
  // For the oldest surviving event of a trimmed history the previous stage is unknown, so no transition is claimed.
  const stageChanged = event.stage !== undefined && (oldest ? created : event.stage !== prevStage);
  const shown = open ? changes : changes.slice(0, created ? 0 : COLLAPSED_CHANGES);
  const hidden = changes.length - shown.length;
  return (
    <div className={`trk-event${stageChanged ? ' stage' : ''}`}>
      <span className="trk-event-dot" />
      <div className="trk-event-body">
        <div className="trk-event-head">
          <strong>
            {created
              ? `Record created${event.stage ? ` · ${label(event.stage)}` : ''}`
              : stageChanged && event.stage
                ? `${prevStage ? `${label(prevStage)} → ` : ''}${label(event.stage)}`
                : changes.length > 0
                  ? 'Record updated'
                  : 'Re-written, no changes'}
          </strong>
          <time dateTime={event.at} title={event.at}>
            {fmtDateTime(event.at)}
          </time>
        </div>
        {shown.length > 0 && (
          <ul className="trk-changes">
            {shown.map(([field, c]) => (
              <li key={field}>
                <code>{field}</code>
                {c.from !== undefined && (
                  <>
                    <span className="from">{fmtValue(c.from)}</span>
                    <ArrowRight size={10} />
                  </>
                )}
                <span className="to">{fmtValue(c.to)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="trk-event-foot">
          <span className="faint">via {event.lineage && isManualLineage(event.lineage) ? 'manual entry' : (event.lineage?.pipelineName ?? 'pipeline')}</span>
          {(hidden > 0 || open) && changes.length > 0 && (
            <button className="trk-link" onClick={() => setOpen((v) => !v)}>
              {open ? 'Hide fields' : created ? `Show ${hidden} fields` : `+${hidden} more`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Keeps a WebGL failure in the small scene from taking the whole drawer down. */
export class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): ReactNode {
    return this.state.failed ? <div className="trk-diorama-fallback">3D scene unavailable on this device</div> : this.props.children;
  }
}

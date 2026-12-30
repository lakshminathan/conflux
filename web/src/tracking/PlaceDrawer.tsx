import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Palette, Table2, X } from 'lucide-react';
import type { DataModel, DomainConfig, Shipment, Site } from '@conflux/shared';
import { PlaceTypeIcon, modeOf, placeTypeOf, stageOf } from '../domain/useDomain.ts';
import { AppearancePreview } from '../three/AppearanceModel.tsx';
import { LineageDiagram, Timeline } from './DetailDrawer.tsx';
import { countryLabel, fmtAgo, fmtDateTime, fmtEta, fmtNumber, lower, placeCountry, safeColor, shipmentKey, stageBadge, trackingPath } from './format.ts';
import { ModeIcon } from './ModeIcon.tsx';
import type { SiteDetailState } from './useTracking.ts';

interface PlaceDrawerProps {
  site: Site | undefined;
  detail: SiteDetailState;
  models: DataModel[];
  domain: DomainConfig;
  onClose: () => void;
}

type Bucket = 'inbound' | 'present' | 'outbound' | 'completed';
const BUCKETS: { id: Bucket; label: string; hint: string }[] = [
  { id: 'inbound', label: 'Inbound', hint: 'heading here' },
  { id: 'present', label: 'Here now', hint: 'currently at this place' },
  { id: 'outbound', label: 'Outbound', hint: 'started here, still travelling' },
  { id: 'completed', label: 'Completed', hint: 'journey ended here' },
];

const ROLE_LABEL: Record<string, string> = {
  source: 'Source',
  destination: 'Destination',
  both: 'Source and destination',
  waypoint: 'Waypoint',
};

export function PlaceDrawer({ site: listed, detail, models, domain, onClose }: PlaceDrawerProps) {
  const { terms } = domain;
  const [bucket, setBucket] = useState<Bucket | null>(null);
  // The list keeps the live copy (counts, look); a deep link to a place the list has not delivered yet uses the detail's.
  const site = listed ?? detail.detail?.site;

  if (!site) {
    return (
      <aside className="trk-right trk-glass">
        <div className="trk-drawer-head">
          <h2>{terms.place}</h2>
          <span className="spacer" />
          <button className="btn ghost icon sm" onClick={onClose} aria-label="Close details">
            <X size={15} />
          </button>
        </div>
        <div className="trk-section">
          {detail.loading ? (
            <p className="muted">Loading {lower(terms.place)}…</p>
          ) : (
            <div className="banner warn">
              {detail.notFound ? `This ${lower(terms.place)} no longer exists in its model.` : (detail.error ?? `${terms.place} not found.`)}
            </div>
          )}
        </div>
      </aside>
    );
  }

  const type = placeTypeOf(domain, site.typeId);
  const color = safeColor(type.color);
  const model = models.find((m) => m.id === site.modelId);
  const d = detail.detail;
  const lists: Record<Bucket, Shipment[] | undefined> = { inbound: d?.inbound, present: d?.present, outbound: d?.outbound, completed: d?.completed };
  // Open on the first list that has something in it, until the user picks one.
  const active = bucket ?? BUCKETS.find((b) => site.counts[b.id] > 0)?.id ?? 'inbound';
  const items = lists[active];
  // Whose look this is: this one place's own (a per-place override) or the look every place of its type shares.
  const own = Object.hasOwn(domain.placeAppearance, `${site.modelId}|${site.recordKey}`);
  const lookText = site.appearance.assetId ? 'uploaded 3D model' : `built-in “${site.appearance.shape}” model`;
  const where = [site.address, countryLabel(site.country)].filter(Boolean).join(' · ');

  return (
    <aside className="trk-right trk-glass" aria-label={`${terms.place} ${site.name}`}>
      <div className="trk-drawer-head">
        <span className="trk-mode-dot" style={{ background: color }}>
          <PlaceTypeIcon icon={type.icon} size={16} color="#ffffff" />
        </span>
        <div className="trk-drawer-title">
          <h2 title={site.name}>{site.name}</h2>
          <p className="muted">
            {type.label}
            {where ? ` · ${where}` : ''}
          </p>
        </div>
        <button className="btn ghost icon sm" onClick={onClose} aria-label="Close details">
          <X size={15} />
        </button>
      </div>

      <section className="trk-section">
        <AppearancePreview appearance={site.appearance} color={color} height={210} />
        <p className="trk-caption">
          {own ? `Shown with its own look: ${site.appearance.assetId ? 'an' : 'the'} ${lookText}.` : `Shown with the ${lookText} of its type.`}
        </p>
        <dl className="trk-facts">
          <Fact label="Type" value={type.label} />
          <Fact label="Role" value={ROLE_LABEL[type.role] ?? type.role} />
          <Fact label="Status" value={site.status} />
          <Fact label="Capacity" value={site.capacity == null ? undefined : fmtNumber(site.capacity)} />
          <Fact label="Country" value={countryLabel(site.country)} />
          <Fact label="Coordinates" value={`${site.lat.toFixed(3)}, ${site.lng.toFixed(3)}`} />
          <Fact label={`${terms.place} id`} value={site.id} />
          <Fact label="Last update" value={fmtAgo(site.updatedAt)} title={fmtDateTime(site.updatedAt)} />
        </dl>
        <div className="row trk-place-actions">
          <Link className="btn sm" to="/configure?tab=places">
            <Palette size={13} /> Edit its look
          </Link>
          <Link className="btn sm" to={`/models?model=${encodeURIComponent(site.modelId)}`}>
            <Table2 size={13} /> {model ? `${model.name} records` : 'Model records'}
          </Link>
        </div>
      </section>

      <section className="trk-section">
        <div className="trk-section-head">
          <span className="eyebrow">{terms.items} at this {lower(terms.place)}</span>
        </div>
        <div className="trk-tiles" role="tablist" aria-label={`${terms.items} by relation to this ${lower(terms.place)}`}>
          {BUCKETS.map((b) => (
            <button
              key={b.id}
              role="tab"
              aria-selected={active === b.id}
              className={`trk-tile${active === b.id ? ' on' : ''}`}
              title={`${terms.items} ${b.hint}`}
              onClick={() => setBucket(b.id)}
            >
              <strong>{site.counts[b.id]}</strong>
              <span>{b.label}</span>
            </button>
          ))}
        </div>
        {detail.error && !d && <div className="banner error">{detail.error}</div>}
        {!d && detail.loading && <p className="muted">Loading {lower(terms.items)}…</p>}
        {items && items.length === 0 && (
          <p className="muted">
            No {lower(terms.items)} {BUCKETS.find((b) => b.id === active)?.hint}.
          </p>
        )}
        {items && items.length > 0 && (
          <div className="trk-place-items">
            {items.map((s) => (
              <ItemRow key={shipmentKey(s)} shipment={s} domain={domain} />
            ))}
            {items.length < site.counts[active] && (
              <p className="faint trk-trimmed">
                Showing the latest {items.length} of {site.counts[active]}.
              </p>
            )}
          </div>
        )}
      </section>

      <section className="trk-section">
        <div className="trk-section-head">
          <span className="eyebrow">Where this record comes from</span>
        </div>
        {!d && detail.loading && <p className="muted">Loading lineage…</p>}
        {d && d.lineage.length === 0 && <p className="muted">No lineage has been recorded for this record yet.</p>}
        {d?.lineage.map((l, i) => (
          <LineageDiagram key={`${l.pipelineId}:${l.runId}:${i}`} lineage={l} modelName={model?.name} />
        ))}
      </section>

      <section className="trk-section">
        <div className="trk-section-head">
          <span className="eyebrow">Change history</span>
          {d && <span className="faint">{d.history.length} changes</span>}
        </div>
        {d ? <Timeline events={d.history} domain={domain} /> : detail.loading ? <p className="muted">Loading history…</p> : null}
      </section>
    </aside>
  );
}

function Fact({ label, value, title }: { label: string; value: string | undefined; title?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd title={title ?? value}>{value === undefined || value === '' ? '—' : value}</dd>
    </div>
  );
}

/** One item in a place's list: a link, so selecting it is ordinary navigation (and the globe flies to it). */
function ItemRow({ shipment: s, domain }: { shipment: Shipment; domain: DomainConfig }) {
  const stage = stageOf(domain, s.stage);
  const mode = modeOf(domain, s.mode);
  const badge = stageBadge(stage);
  return (
    <Link className="trk-item-link" to={trackingPath(s)}>
      <span className="trk-row-mode" style={{ color: safeColor(mode.color) }} title={mode.label}>
        <ModeIcon mode={mode} size={14} />
      </span>
      <span className="trk-item-main">
        <span className="trk-row-id mono">{s.id}</span>
        <span className="trk-row-route">
          <span>{placeCountry(s.origin)}</span>
          <ArrowRight size={11} />
          <span>{placeCountry(s.destination)}</span>
        </span>
      </span>
      <span className="trk-item-side">
        <span className={badge.className} style={badge.style}>
          {stage.label}
        </span>
        <span className="faint">{fmtEta(s, stage)}</span>
      </span>
    </Link>
  );
}

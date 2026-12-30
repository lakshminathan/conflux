import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Globe2, Search } from 'lucide-react';
import type { DataModel, DomainConfig, PlaceTypeDef, Shipment, Site } from '@conflux/shared';
import './tracking.css';
import { PlaceTypeIcon, modeOf, placeTypeOf, stageOf, useDomain } from '../domain/useDomain.ts';
import { disposeKit } from '../three/kit.ts';
import { DetailDrawer } from './DetailDrawer.tsx';
import { GlobeCanvas } from './GlobeScene.tsx';
import {
  endName,
  endsOf,
  fmtAgo,
  fmtEta,
  lower,
  orderedStages,
  placeCountry,
  placeFull,
  placePath,
  safeColor,
  shipmentKey,
  siteCountry,
  siteKey,
  stageBadge,
  trackingPath,
} from './format.ts';
import { validPlace } from './geo3d.ts';
import { ModeIcon } from './ModeIcon.tsx';
import { PlaceDrawer } from './PlaceDrawer.tsx';
import { useShipmentDetail, useSiteDetail, useTracking } from './useTracking.ts';

function detectWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = (): void => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

function toggle<T>(set: ReadonlySet<T>, v: T): Set<T> {
  const next = new Set(set);
  if (next.has(v)) next.delete(v);
  else next.add(v);
  return next;
}

type Tab = 'items' | 'places';
type RoleFilter = '' | 'source' | 'destination' | 'waypoint';

/** "Can act as a source" includes place types that are both; likewise for destinations. */
function roleMatches(type: PlaceTypeDef, filter: RoleFilter): boolean {
  if (filter === '') return true;
  if (filter === 'waypoint') return type.role === 'waypoint';
  return type.role === filter || type.role === 'both';
}

export default function TrackingPage() {
  const params = useParams();
  const navigate = useNavigate();
  const { domain } = useDomain();
  const { terms } = domain;
  const { shipments, sites, models, loading, error, streaming, lastUpdate } = useTracking();
  const reduced = usePrefersReducedMotion();
  const [webglOk, setWebglOk] = useState(detectWebGL);
  const [contextLost, setContextLost] = useState(false);

  const selectedSiteKey = params.siteModelId && params.siteKey ? siteKey({ modelId: params.siteModelId, recordKey: params.siteKey }) : null;
  const [tab, setTab] = useState<Tab>(selectedSiteKey ? 'places' : 'items');
  // The list follows what was just selected, wherever the selection came from (a link in a drawer, the globe,
  // Back/Forward). Only a change of selection moves it, so the other tab can still be opened by hand.
  const selectionKind: Tab | null = selectedSiteKey ? 'places' : params.modelId && params.recordKey ? 'items' : null;
  const selectionId = selectedSiteKey ?? (selectionKind === 'items' ? `${params.modelId}|${params.recordKey}` : null);
  useEffect(() => {
    if (selectionKind) setTab(selectionKind);
  }, [selectionKind, selectionId]);

  const [query, setQuery] = useState('');
  const [stages, setStages] = useState<ReadonlySet<string>>(() => new Set());
  const [modes, setModes] = useState<ReadonlySet<string>>(() => new Set());
  // Off by default: where every item stays in one country, or the item model names no countries, it would hide them all.
  const [internationalOnlyWanted, setInternationalOnly] = useState(false);
  const [modelFilter, setModelFilter] = useState('');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const [placeQuery, setPlaceQuery] = useState('');
  const [placeTypes, setPlaceTypes] = useState<ReadonlySet<string>>(() => new Set());
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('');
  const [hoveredSiteKey, setHoveredSiteKey] = useState<string | null>(null);

  useEffect(() => () => disposeKit(), []);

  const stageList = useMemo(() => orderedStages(domain), [domain]);
  // A filter on a stage, mode or place type that the configuration no longer has must not hide everything.
  useEffect(() => {
    const keep = (prev: ReadonlySet<string>, ids: string[]): ReadonlySet<string> => {
      const next = new Set([...prev].filter((id) => ids.includes(id)));
      return next.size === prev.size ? prev : next;
    };
    setStages((prev) => keep(prev, domain.stages.map((x) => x.id)));
    setModes((prev) => keep(prev, domain.modes.map((x) => x.id)));
    setPlaceTypes((prev) => keep(prev, domain.placeTypes.map((x) => x.id)));
  }, [domain]);

  const selectedKey = params.modelId && params.recordKey ? shipmentKey({ modelId: params.modelId, recordKey: params.recordKey }) : null;
  const listed = selectedKey ? shipments.get(selectedKey) : undefined;
  const detail = useShipmentDetail(params.modelId, params.recordKey, listed?.updatedAt);
  const selected = listed ?? (selectedKey ? (detail.detail?.shipment ?? undefined) : undefined);

  const listedSite = selectedSiteKey ? sites.get(selectedSiteKey) : undefined;
  const siteVersion = listedSite
    ? `${listedSite.updatedAt}|${listedSite.counts.inbound}|${listedSite.counts.present}|${listedSite.counts.outbound}|${listedSite.counts.completed}`
    : undefined;
  const siteDetail = useSiteDetail(params.siteModelId, params.siteKey, siteVersion);
  const selectedSite = listedSite ?? (selectedSiteKey ? siteDetail.detail?.site : undefined);

  const trackableModels = useMemo(() => models.filter((m) => m.trackable), [models]);
  const all = useMemo(() => [...shipments.values()], [shipments]);
  const allSites = useMemo(() => [...sites.values()], [sites]);

  // The filter is offered, and applies, only where there is something international to narrow down to.
  const anyInternational = useMemo(() => all.some((s) => s.international === true), [all]);
  const internationalOnly = internationalOnlyWanted && anyInternational;

  // Everything except the stage filter, so the header counters show what each stage chip would reveal.
  const scoped = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((s) => {
      if (modelFilter && s.modelId !== modelFilter) return false;
      if (internationalOnly && !s.international) return false;
      if (modes.size > 0 && !modes.has(modeOf(domain, s.mode).id)) return false;
      if (!q) return true;
      const ends = endsOf(s, sites);
      return [s.id, s.description, s.carrier, s.vehicleId, s.status, placeFull(s.origin), placeFull(s.destination), ends.originSite?.name, ends.destSite?.name]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [all, query, modelFilter, internationalOnly, modes, domain, sites]);

  const stageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of scoped) {
      const id = stageOf(domain, s.stage).id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [scoped, domain]);
  const completed = useMemo(() => stageList.reduce((n, st) => n + (st.terminal ? (stageCounts.get(st.id) ?? 0) : 0), 0), [stageList, stageCounts]);

  const filtered = useMemo(
    () =>
      scoped
        .filter((s) => stages.size === 0 || stages.has(stageOf(domain, s.stage).id))
        .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })),
    [scoped, stages, domain],
  );

  // Places: the search and role narrow the type chips' counts; the chips narrow the list.
  const scopedSites = useMemo(() => {
    const q = placeQuery.trim().toLowerCase();
    return allSites.filter((site) => {
      const type = placeTypeOf(domain, site.typeId);
      if (!roleMatches(type, roleFilter)) return false;
      if (!q) return true;
      return [site.name, site.id, site.address, site.status, site.country, siteCountry(site), type.label]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [allSites, placeQuery, roleFilter, domain]);
  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const site of scopedSites) {
      const id = placeTypeOf(domain, site.typeId).id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [scopedSites, domain]);
  const filteredSites = useMemo(
    () =>
      scopedSites
        .filter((site) => placeTypes.size === 0 || placeTypes.has(placeTypeOf(domain, site.typeId).id))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [scopedSites, placeTypes, domain],
  );

  const onGlobe = useMemo(() => {
    const ok = (s: Shipment): boolean => {
      const ends = endsOf(s, sites);
      return validPlace(ends.origin) && validPlace(ends.destination);
    };
    const list = filtered.filter(ok);
    if (selected && ok(selected) && !list.some((s) => shipmentKey(s) === selectedKey)) list.push(selected);
    return list;
  }, [filtered, selected, selectedKey, sites]);

  const sitesOnGlobe = useMemo(() => {
    const list = filteredSites.filter((site) => validPlace(site));
    // What is selected stays visible whatever the filters say — and so do the places the selected item is linked to.
    const keep = new Set<string>();
    if (selectedSiteKey) keep.add(selectedSiteKey);
    if (selected) for (const id of [selected.originSiteId, selected.destSiteId, selected.currentSiteId]) if (id) keep.add(id);
    for (const key of keep) {
      const site = key === selectedSiteKey ? selectedSite : sites.get(key);
      if (site && validPlace(site) && !list.some((x) => siteKey(x) === key)) list.push(site);
    }
    return list;
  }, [filteredSites, selectedSiteKey, selectedSite, selected, sites]);

  const select = useCallback((s: Shipment) => navigate(trackingPath(s)), [navigate]);
  const selectSite = useCallback((site: Site) => navigate(placePath(site)), [navigate]);
  const close = useCallback(() => navigate('/tracking'), [navigate]);

  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  // Also re-runs when the selected row first appears (deep link before the list loads, filter cleared).
  const selectedRowListed =
    (tab === 'items' && selectedKey !== null && filtered.some((s) => shipmentKey(s) === selectedKey)) ||
    (tab === 'places' && selectedSiteKey !== null && filteredSites.some((s) => siteKey(s) === selectedSiteKey));
  const rowKey = tab === 'items' ? selectedKey : selectedSiteKey;
  useEffect(() => {
    if (rowKey && selectedRowListed) rowRefs.current.get(rowKey)?.scrollIntoView({ block: 'nearest' });
  }, [rowKey, selectedRowListed]);

  const filtersActive = query !== '' || stages.size > 0 || modes.size > 0 || internationalOnly || modelFilter !== '';
  const clearFilters = (): void => {
    setQuery('');
    setStages(new Set());
    setModes(new Set());
    setInternationalOnly(false);
    setModelFilter('');
  };
  const placeFiltersActive = placeQuery !== '' || placeTypes.size > 0 || roleFilter !== '';
  const clearPlaceFilters = (): void => {
    setPlaceQuery('');
    setPlaceTypes(new Set());
    setRoleFilter('');
  };

  const liveState = error ? 'offline' : streaming ? 'live' : 'polling';
  const showGlobe = webglOk;
  const empty = !loading && !error && all.length === 0 && allSites.length === 0;
  const hasDrawer = !!selectedKey || !!selectedSiteKey;
  const items = lower(terms.items);
  const places = lower(terms.places);
  const bindRow = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) rowRefs.current.set(key, el);
    else rowRefs.current.delete(key);
  };

  return (
    <div className={`trk-root${hasDrawer ? ' has-drawer' : ''}`}>
      {showGlobe ? (
        <div className="trk-canvas">
          <CanvasBoundary onFail={() => setWebglOk(false)}>
            <GlobeCanvas
              shipments={onGlobe}
              sites={sitesOnGlobe}
              allSites={sites}
              domain={domain}
              selectedKey={selectedKey}
              hoveredKey={hoveredKey}
              selectedSiteKey={selectedSiteKey}
              hoveredSiteKey={hoveredSiteKey}
              onSelect={select}
              onHover={setHoveredKey}
              onSelectSite={selectSite}
              onHoverSite={setHoveredSiteKey}
              reduced={reduced}
              onContextLost={setContextLost}
            />
          </CanvasBoundary>
        </div>
      ) : (
        <FallbackTable
          shipments={filtered}
          sites={filteredSites}
          allSites={sites}
          domain={domain}
          selectedKey={selectedKey}
          selectedSiteKey={selectedSiteKey}
          onSelect={select}
          onSelectSite={selectSite}
        />
      )}

      <div className="trk-left">
        <header className="trk-glass trk-header">
          <div className="row">
            <Globe2 size={18} style={{ color: 'var(--accent)' }} />
            <h1>Live tracking</h1>
            <span className="spacer" />
            <span className={`badge ${liveState === 'live' ? 'accent' : liveState === 'polling' ? 'amber' : 'red'}`} title={error ?? undefined}>
              <span className={`dot${liveState === 'live' ? ' live' : ''}`} />
              {liveState === 'live' ? 'Live' : liveState === 'polling' ? 'Polling' : 'Offline'}
            </span>
          </div>
          <p className="muted trk-sub">
            {filtered.length} of {all.length} {items} · {completed} completed · {allSites.length} {places}
            {lastUpdate ? ` · updated ${fmtAgo(new Date(lastUpdate).toISOString())}` : ''}
          </p>
          <div className="trk-counters">
            {stageList.map((st) => {
              const n = stageCounts.get(st.id) ?? 0;
              return (
                <div key={st.id} className={`${n > 0 ? 'on' : ''}${st.exception ? ' exception' : ''}`} title={`${st.label}${st.terminal ? ' (completed)' : ''}`}>
                  <strong>{n}</strong>
                  <span>{st.label}</span>
                </div>
              );
            })}
          </div>
        </header>

        <section className="trk-glass trk-list-panel">
          <div className="tabs trk-tabs" role="tablist" aria-label="What to list">
            <button role="tab" id="trk-tab-items" aria-selected={tab === 'items'} aria-controls="trk-panel" className={`tab${tab === 'items' ? ' active' : ''}`} onClick={() => setTab('items')}>
              {terms.items} <span className="trk-tab-count">{all.length}</span>
            </button>
            <button role="tab" id="trk-tab-places" aria-selected={tab === 'places'} aria-controls="trk-panel" className={`tab${tab === 'places' ? ' active' : ''}`} onClick={() => setTab('places')}>
              {terms.places} <span className="trk-tab-count">{allSites.length}</span>
            </button>
          </div>

          {tab === 'items' ? (
            <div id="trk-panel" role="tabpanel" aria-labelledby="trk-tab-items" className="trk-tabpanel">
              <div className="trk-filters">
                <div className="trk-search">
                  <Search size={14} />
                  <input
                    className="input"
                    type="search"
                    placeholder={`Search id, ${lower(terms.place)}, status…`}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label={`Search ${items}`}
                  />
                </div>
                <div className="trk-chips" role="group" aria-label="Filter by stage">
                  {stageList.map((st) => (
                    <button
                      key={st.id}
                      className={`trk-chip-btn${stages.has(st.id) ? ' on' : ''}${st.exception ? ' exception' : ''}`}
                      aria-pressed={stages.has(st.id)}
                      onClick={() => setStages((prev) => toggle(prev, st.id))}
                    >
                      <i className="trk-swatch" style={{ background: st.exception ? 'var(--red)' : safeColor(st.color) }} />
                      {st.label}
                    </button>
                  ))}
                </div>
                <div className="trk-chips" role="group" aria-label="Filter by mode">
                  {domain.modes.map((m) => (
                    <button
                      key={m.id}
                      className={`trk-chip-btn${modes.has(m.id) ? ' on' : ''}`}
                      aria-pressed={modes.has(m.id)}
                      style={modes.has(m.id) ? { borderColor: safeColor(m.color), color: `color-mix(in srgb, ${safeColor(m.color)} 78%, #101a2b)` } : undefined}
                      onClick={() => setModes((prev) => toggle(prev, m.id))}
                    >
                      <ModeIcon mode={m} size={12} />
                      {m.label}
                    </button>
                  ))}
                </div>
                {anyInternational && (
                  <label className="trk-toggle">
                    <input type="checkbox" className="checkbox" checked={internationalOnly} onChange={(e) => setInternationalOnly(e.target.checked)} />
                    International only
                  </label>
                )}
                {trackableModels.length > 1 && (
                  <select className="select" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)} aria-label="Destination model">
                    <option value="">All trackable models</option>
                    {trackableModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {error && <div className="banner error trk-banner">Cannot reach the server: {error}</div>}

              <div className="trk-list">
                {loading && all.length === 0 && <p className="muted trk-pad">Loading {items}…</p>}
                {!loading && !error && all.length === 0 && <p className="muted trk-pad">No {items} yet.</p>}
                {!loading && filtered.length === 0 && all.length > 0 && (
                  <div className="trk-pad">
                    <p className="muted">
                      No {items} match these filters
                      {internationalOnly && all.some((s) => !s.international) ? ` — domestic ${items} are hidden by “International only”.` : '.'}
                    </p>
                    {filtersActive && (
                      <button className="btn sm" style={{ marginTop: 10 }} onClick={clearFilters}>
                        Clear filters
                      </button>
                    )}
                  </div>
                )}
                {filtered.map((s) => {
                  const key = shipmentKey(s);
                  const stage = stageOf(domain, s.stage);
                  const mode = modeOf(domain, s.mode);
                  const color = safeColor(mode.color);
                  const badge = stageBadge(stage);
                  const ends = endsOf(s, sites);
                  return (
                    <button
                      key={key}
                      ref={bindRow(key)}
                      className={`trk-row${key === selectedKey ? ' selected' : ''}${key === hoveredKey ? ' hovered' : ''}`}
                      aria-current={key === selectedKey ? 'true' : undefined}
                      onClick={() => select(s)}
                      onMouseEnter={() => setHoveredKey(key)}
                      onMouseLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                      onFocus={() => setHoveredKey(key)}
                      onBlur={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                    >
                      <div className="trk-row-top">
                        <span className="trk-row-mode" style={{ color }} title={mode.label}>
                          <ModeIcon mode={mode} size={14} />
                        </span>
                        <span className="trk-row-id mono">{s.id}</span>
                        <span className="spacer" />
                        <span className={badge.className} style={badge.style}>
                          {stage.label}
                        </span>
                      </div>
                      {s.description && <div className="trk-row-desc">{s.description}</div>}
                      <div className="trk-row-route">
                        <span title={endName(s.origin, ends.originSite)}>{ends.originSite?.name ?? placeCountry(s.origin)}</span>
                        <ArrowRight size={12} />
                        <span title={endName(s.destination, ends.destSite)}>{ends.destSite?.name ?? placeCountry(s.destination)}</span>
                      </div>
                      <div className="trk-progress">
                        <span style={{ width: `${Math.round(Math.min(1, Math.max(0, s.progress)) * 100)}%`, background: stage.exception ? 'var(--red)' : color }} />
                      </div>
                      <div className="trk-row-foot">
                        <span>{s.carrier ?? mode.label}</span>
                        <span>{fmtEta(s, stage)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div id="trk-panel" role="tabpanel" aria-labelledby="trk-tab-places" className="trk-tabpanel">
              <div className="trk-filters">
                <div className="trk-search">
                  <Search size={14} />
                  <input
                    className="input"
                    type="search"
                    placeholder="Search name, country, type…"
                    value={placeQuery}
                    onChange={(e) => setPlaceQuery(e.target.value)}
                    aria-label={`Search ${places}`}
                  />
                </div>
                <div className="trk-chips" role="group" aria-label={`Filter by type of ${lower(terms.place)}`}>
                  {domain.placeTypes.map((t) => (
                    <button
                      key={t.id}
                      className={`trk-chip-btn${placeTypes.has(t.id) ? ' on' : ''}`}
                      aria-pressed={placeTypes.has(t.id)}
                      style={placeTypes.has(t.id) ? { borderColor: safeColor(t.color), color: `color-mix(in srgb, ${safeColor(t.color)} 78%, #101a2b)` } : undefined}
                      onClick={() => setPlaceTypes((prev) => toggle(prev, t.id))}
                    >
                      <PlaceTypeIcon icon={t.icon} size={12} color={safeColor(t.color)} />
                      {t.plural}
                      <span className="trk-chip-count">{typeCounts.get(t.id) ?? 0}</span>
                    </button>
                  ))}
                </div>
                <select className="select" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as RoleFilter)} aria-label="Filter by role">
                  <option value="">Any role</option>
                  <option value="source">Can be a source</option>
                  <option value="destination">Can be a destination</option>
                  <option value="waypoint">Waypoints</option>
                </select>
              </div>

              {error && <div className="banner error trk-banner">Cannot reach the server: {error}</div>}

              <div className="trk-list">
                {loading && allSites.length === 0 && <p className="muted trk-pad">Loading {places}…</p>}
                {!loading && allSites.length === 0 && (
                  <div className="trk-pad">
                    <p className="muted">
                      No {places} yet. Any destination model becomes a source of {places} once its fields are tagged with the place roles (an
                      id, latitude and longitude at least) — fill it from a pipeline or by hand.
                    </p>
                    <div className="row" style={{ marginTop: 10 }}>
                      <Link className="btn sm" to="/models">
                        Destination models
                      </Link>
                      <Link className="btn sm" to="/configure?tab=places">
                        Configure {places}
                      </Link>
                    </div>
                  </div>
                )}
                {filteredSites.length === 0 && allSites.length > 0 && (
                  <div className="trk-pad">
                    <p className="muted">No {places} match these filters.</p>
                    {placeFiltersActive && (
                      <button className="btn sm" style={{ marginTop: 10 }} onClick={clearPlaceFilters}>
                        Clear filters
                      </button>
                    )}
                  </div>
                )}
                {filteredSites.map((site) => {
                  const key = siteKey(site);
                  const type = placeTypeOf(domain, site.typeId);
                  const color = safeColor(type.color);
                  return (
                    <button
                      key={key}
                      ref={bindRow(key)}
                      className={`trk-row trk-place-row${key === selectedSiteKey ? ' selected' : ''}${key === hoveredSiteKey ? ' hovered' : ''}`}
                      aria-current={key === selectedSiteKey ? 'true' : undefined}
                      onClick={() => selectSite(site)}
                      onMouseEnter={() => setHoveredSiteKey(key)}
                      onMouseLeave={() => setHoveredSiteKey((cur) => (cur === key ? null : cur))}
                      onFocus={() => setHoveredSiteKey(key)}
                      onBlur={() => setHoveredSiteKey((cur) => (cur === key ? null : cur))}
                    >
                      <span className="trk-place-icon" style={{ background: color }} title={type.label}>
                        <PlaceTypeIcon icon={type.icon} size={14} color="#ffffff" />
                      </span>
                      <span className="trk-place-main">
                        <span className="trk-place-name">{site.name}</span>
                        <span className="trk-place-sub">
                          {type.label} · {siteCountry(site)}
                        </span>
                      </span>
                      <span className="trk-place-counts" aria-label={`${site.counts.inbound} inbound, ${site.counts.present} here, ${site.counts.outbound} outbound`}>
                        <span title="Inbound">
                          <b>{site.counts.inbound}</b> in
                        </span>
                        <span title="Here now">
                          <b>{site.counts.present}</b> here
                        </span>
                        <span title="Outbound">
                          <b>{site.counts.outbound}</b> out
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>

      {showGlobe && !empty && <Legend domain={domain} hasPlaces={allSites.length > 0} />}

      {contextLost && showGlobe && (
        <div className="trk-center">
          <div className="banner warn">The 3D view lost its graphics context — it will resume when the browser restores it.</div>
        </div>
      )}

      {empty && <EmptyState models={models} trackable={trackableModels} domain={domain} />}

      {selectedKey && (
        <DetailDrawer shipment={selected} detail={detail} models={models} domain={domain} sites={sites} reduced={reduced} webgl={webglOk} onClose={close} />
      )}
      {!selectedKey && selectedSiteKey && (
        <PlaceDrawer key={selectedSiteKey} site={selectedSite} detail={siteDetail} models={models} domain={domain} onClose={close} />
      )}
    </div>
  );
}

/** Generated from the configuration: how each transport mode's route is drawn, and the colour of each kind of place. */
function Legend({ domain, hasPlaces }: { domain: DomainConfig; hasPlaces: boolean }) {
  return (
    <div className="trk-legend trk-glass" aria-hidden="true">
      {domain.modes.map((m) => (
        <span key={m.id} title={m.path === 'arc' ? 'Drawn as a raised arc' : 'Drawn along the surface'}>
          <i className={m.path === 'arc' ? 'arc' : ''} style={{ background: safeColor(m.color), color: safeColor(m.color) }} />
          {m.label}
        </span>
      ))}
      {hasPlaces &&
        domain.placeTypes.map((t) => (
          <span key={t.id}>
            <i className="pt" style={{ background: safeColor(t.color) }} />
            {t.label}
          </span>
        ))}
      <span>
        <i className="sq" style={{ background: '#f4d38d' }} />
        Origin country
      </span>
      <span>
        <i className="sq" style={{ background: '#9adbcf' }} />
        Destination country
      </span>
    </div>
  );
}

function EmptyState({ models, trackable, domain }: { models: DataModel[]; trackable: DataModel[]; domain: DomainConfig }) {
  const items = lower(domain.terms.items);
  return (
    <div className="trk-center">
      <div className="trk-glass trk-empty">
        <Globe2 size={30} style={{ color: 'var(--accent)' }} />
        <h2>{trackable.length === 0 ? 'Nothing to track yet' : `No ${items} yet`}</h2>
        {trackable.length === 0 ? (
          <p className="muted">
            A destination model becomes trackable once its fields are tagged with tracking roles — at least a tracking id and
            the origin and destination latitude/longitude. {models.length === 0 ? 'Create a model' : 'Open a model'} and assign
            those roles, then run a pipeline that writes into it. Models tagged with place roles put {lower(domain.terms.places)} on the globe the same way.
          </p>
        ) : (
          <p className="muted">
            {trackable.map((m) => m.name).join(', ')} {trackable.length === 1 ? 'is' : 'are'} ready for tracking but{' '}
            {trackable.length === 1 ? 'holds' : 'hold'} no records. Run a pipeline that writes into{' '}
            {trackable.length === 1 ? 'it' : 'them'} and {items} will appear here live.
          </p>
        )}
        <div className="row" style={{ justifyContent: 'center', marginTop: 6 }}>
          <Link className="btn primary" to="/models">
            Destination models
          </Link>
          <Link className="btn" to="/pipelines">
            Pipelines
          </Link>
          <Link className="btn" to="/configure">
            Configure
          </Link>
        </div>
      </div>
    </div>
  );
}

/** Without WebGL the globe is replaced by plain tables of the same items and places; rows open the same drawers. */
function FallbackTable({
  shipments,
  sites,
  allSites,
  domain,
  selectedKey,
  selectedSiteKey,
  onSelect,
  onSelectSite,
}: {
  shipments: Shipment[];
  sites: Site[];
  allSites: ReadonlyMap<string, Site>;
  domain: DomainConfig;
  selectedKey: string | null;
  selectedSiteKey: string | null;
  onSelect: (s: Shipment) => void;
  onSelectSite: (s: Site) => void;
}) {
  const { terms } = domain;
  return (
    <div className="trk-fallback">
      <div className="banner warn">
        This browser could not start WebGL, so the 3D globe is unavailable. Every {lower(terms.item)} and {lower(terms.place)} is still listed below.
      </div>
      <div className="table-wrap">
        <table className="table">
          <caption className="trk-table-caption">{terms.items}</caption>
          <thead>
            <tr>
              <th>{terms.item}</th>
              <th>Origin</th>
              <th>Destination</th>
              <th>Mode</th>
              <th>Stage</th>
              <th>Progress</th>
              <th>ETA</th>
            </tr>
          </thead>
          <tbody>
            {shipments.map((s) => {
              const key = shipmentKey(s);
              const stage = stageOf(domain, s.stage);
              const badge = stageBadge(stage);
              const ends = endsOf(s, allSites);
              return (
                <tr key={key} className={key === selectedKey ? 'selected' : ''}>
                  <td className="mono">
                    <button className="trk-link" onClick={() => onSelect(s)}>
                      {s.id}
                    </button>
                  </td>
                  <td>{endName(s.origin, ends.originSite)}</td>
                  <td>{endName(s.destination, ends.destSite)}</td>
                  <td>{modeOf(domain, s.mode).label}</td>
                  <td>
                    <span className={badge.className} style={badge.style}>
                      {stage.label}
                    </span>
                  </td>
                  <td className="num">{Math.round(s.progress * 100)}%</td>
                  <td>{fmtEta(s, stage)}</td>
                </tr>
              );
            })}
            {shipments.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  No {lower(terms.items)} to show.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="table-wrap">
        <table className="table">
          <caption className="trk-table-caption">{terms.places}</caption>
          <thead>
            <tr>
              <th>{terms.place}</th>
              <th>Type</th>
              <th>Country</th>
              <th>Inbound</th>
              <th>Here now</th>
              <th>Outbound</th>
              <th>Completed</th>
            </tr>
          </thead>
          <tbody>
            {sites.map((site) => {
              const key = siteKey(site);
              return (
                <tr key={key} className={key === selectedSiteKey ? 'selected' : ''}>
                  <td>
                    <button className="trk-link" onClick={() => onSelectSite(site)}>
                      {site.name}
                    </button>
                  </td>
                  <td>{placeTypeOf(domain, site.typeId).label}</td>
                  <td>{siteCountry(site)}</td>
                  <td className="num">{site.counts.inbound}</td>
                  <td className="num">{site.counts.present}</td>
                  <td className="num">{site.counts.outbound}</td>
                  <td className="num">{site.counts.completed}</td>
                </tr>
              );
            })}
            {sites.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  No {lower(terms.places)} to show.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

class CanvasBoundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(): void {
    this.props.onFail();
  }
  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

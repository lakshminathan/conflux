import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowRight, BellRing, Braces, ChevronDown, ChevronRight, ExternalLink, Search } from 'lucide-react';
import type { DataModel, FieldLineage, IntegrationTrace, IntegrationTraceDetail, PipelineRun, PipelineSchedule } from '@conflux/shared';
import { ApiError, api, useServerEvents } from '../api.ts';
import { ConnectorIcon } from '../components/ConnectorIcon.tsx';
import { EmptyState, ErrorBanner, Loading } from '../components/Feedback.tsx';
import { formatDuration, formatNumber, relativeTime, useNow } from '../components/format.ts';
import { errorMessage, useAsync, useDebouncedCallback } from '../components/useAsync.ts';
import { HealthPill, SeverityBadge } from '../quality/meta.tsx';
import { OpenInterface, type TryContext } from './OpenInterface.tsx';
import { RecordTracePanel } from './RecordTracePanel.tsx';
import './trace.css';

function scheduleText(s: PipelineSchedule, enabled: boolean): string {
  if (!enabled) return 'Disabled';
  if (s.mode === 'interval' && s.intervalSec) return `Every ${s.intervalSec >= 60 && s.intervalSec % 60 === 0 ? `${s.intervalSec / 60} min` : `${s.intervalSec} s`}`;
  return 'Manual runs';
}

function successRate(stats: IntegrationTrace['stats']): string {
  const done = stats.succeeded + stats.failed;
  if (done === 0) return '—';
  return `${Math.round((stats.succeeded / done) * 100)}%`;
}

function runDuration(run: PipelineRun): string {
  if (!run.finishedAt) return run.status === 'running' ? 'running' : '';
  return formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt));
}

function RunStatus({ status }: { status: PipelineRun['status'] }) {
  const cls = status === 'success' ? 'green' : status === 'failed' ? 'red' : 'amber';
  return (
    <span className={`badge ${cls}`}>
      <span className={status === 'running' ? 'dot live' : 'dot'} aria-hidden="true" /> {status}
    </span>
  );
}

function IntegrationList({ items, selectedId, search, now }: { items: IntegrationTrace[]; selectedId?: string; search: string; now: number }) {
  return (
    <ul className="tr-list">
      {items.map((it) => {
        const models = [...new Set(it.destinations.map((d) => d.modelName))];
        const sources = [...new Set(it.sources.map((s) => s.connectionName))];
        return (
          <li key={it.id}>
            <NavLink
              to={{ pathname: `/traceability/${encodeURIComponent(it.id)}`, search }}
              className={it.id === selectedId ? 'tr-list-item active' : 'tr-list-item'}
              aria-current={it.id === selectedId ? 'page' : undefined}
            >
              <span className="tr-list-top">
                <span className="tr-list-name">{it.name}</span>
                <HealthPill health={it.health} />
              </span>
              <span className="tr-list-flow">
                <span className="tr-list-src">{sources.length > 0 ? sources.join(', ') : 'no sources'}</span>
                <ArrowRight size={12} aria-label="flows into" />
                <span className="tr-list-dst">{models.length > 0 ? models.join(', ') : 'no model'}</span>
              </span>
              <span className="tr-list-meta">
                <span title={it.lastRun?.startedAt}>{it.lastRun ? `ran ${relativeTime(it.lastRun.startedAt, now)}` : 'never ran'}</span>
                <span title="Successful runs in the last 24 hours">{successRate(it.stats)} ok · 24h</span>
                {it.openAlerts > 0 && (
                  <span className="badge red">
                    <BellRing size={11} aria-hidden="true" /> {it.openAlerts}
                    <span className="tr-sr"> open alerts</span>
                  </span>
                )}
              </span>
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

function PathView({ detail }: { detail: IntegrationTraceDetail }) {
  return (
    <div className="tr-path" role="group" aria-label="End-to-end path from sources through steps to destination models">
      <div className="tr-path-col">
        <span className="eyebrow">Sources</span>
        {detail.sources.length === 0 && <p className="faint">No source step.</p>}
        {detail.sources.map((s) => (
          <div key={s.nodeId} className="tr-node blue">
            <div className="tr-node-head">
              <ConnectorIcon kind={s.kind} size={14} />
              <Link to={`/connections`} className="tr-node-title" title={`Connection "${s.connectionName}"`}>
                {s.connectionName}
              </Link>
            </div>
            <div className="tr-node-kind">
              {s.kind} · {s.mode}
            </div>
            <div className="tr-node-sum" title={`Source step "${s.nodeLabel}"`}>
              {s.detail || s.nodeLabel}
            </div>
            <div className="tr-node-stats">
              <span>
                <strong>{formatNumber(s.rowsLastRun)}</strong> rows read
              </span>
            </div>
          </div>
        ))}
      </div>
      <ArrowRight className="tr-path-arrow" size={20} aria-hidden="true" />
      <div className="tr-path-col tr-path-steps">
        <span className="eyebrow">Mechanism · {detail.steps.length} {detail.steps.length === 1 ? 'step' : 'steps'}</span>
        {detail.steps.length === 0 && <p className="faint">Rows go straight from the sources to the model.</p>}
        <ol className="tr-steps">
          {detail.steps.map((s, i) => (
            <li key={s.nodeId} className="tr-node violet">
              <div className="tr-node-head">
                <span className="tr-step-n" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="tr-node-title">{s.label}</span>
                <span className="tr-node-kind">{s.kind}</span>
              </div>
              <div className="tr-node-sum mono" title={s.summary}>
                {s.summary}
              </div>
              <div className="tr-node-stats">
                <span>
                  <strong>{formatNumber(s.rowsIn)}</strong> in
                </span>
                <span>
                  <strong>{formatNumber(s.rowsOut)}</strong> out
                </span>
                <span className={s.errors > 0 ? 'tr-err' : undefined}>
                  <strong>{formatNumber(s.errors)}</strong> {s.errors === 1 ? 'error' : 'errors'}
                </span>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <ArrowRight className="tr-path-arrow" size={20} aria-hidden="true" />
      <div className="tr-path-col">
        <span className="eyebrow">Destination models</span>
        {detail.destinations.length === 0 && <p className="faint">No destination step.</p>}
        {detail.destinations.map((d) => (
          <div key={d.nodeId} className="tr-node teal">
            <div className="tr-node-head">
              <Link to="/models" className="tr-node-title">
                {d.modelName}
              </Link>
              <span className="tr-node-kind">{d.writeMode}</span>
            </div>
            <div className="tr-node-sum">
              {d.mappedFields} {d.mappedFields === 1 ? 'field' : 'fields'} mapped
            </div>
            <div className="tr-node-stats">
              <span>
                <strong>{formatNumber(d.rowsLastRun)}</strong> rows written
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function FieldLineageTable({ lineage, modelNames }: { lineage: FieldLineage[]; modelNames: Map<string, string> }) {
  const [q, setQ] = useState('');
  const multi = new Set(lineage.map((l) => l.modelId)).size > 1;
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return lineage;
    return lineage.filter(
      (l) =>
        l.field.toLowerCase().includes(needle) ||
        l.expression.toLowerCase().includes(needle) ||
        l.via.some((v) => v.toLowerCase().includes(needle)) ||
        l.origins.some((o) => o.connectionName.toLowerCase().includes(needle) || o.column.toLowerCase().includes(needle)),
    );
  }, [lineage, q]);

  if (lineage.length === 0) return <p className="faint">No destination field is mapped yet, so there is no lineage to show.</p>;
  return (
    <>
      <div className="tr-filter">
        <Search size={14} aria-hidden="true" />
        <input
          className="input"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter by field, source or column"
          aria-label="Filter field lineage by field, source or column"
        />
        <span className="faint" aria-live="polite">
          {rows.length} of {lineage.length}
        </span>
      </div>
      <div className="table-wrap tr-lineage-wrap">
        <table className="table tr-lineage">
          <thead>
            <tr>
              <th scope="col">Destination field</th>
              <th scope="col">Expression</th>
              <th scope="col">Origin columns</th>
              <th scope="col">Via steps</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="faint">
                  Nothing matches “{q}”.
                </td>
              </tr>
            )}
            {rows.map((l) => (
              <tr key={`${l.modelId}:${l.field}`}>
                <th scope="row" className="tr-lin-field">
                  <span className="mono">{l.field}</span>
                  {multi && <span className="faint"> · {modelNames.get(l.modelId) ?? l.modelId}</span>}
                </th>
                <td className="tr-lin-expr">
                  <code>{l.expression}</code>
                </td>
                <td className="tr-lin-wrap">
                  {l.origins.length === 0 ? (
                    <span className="faint" title="The expression reads no source column, for example a constant or now()">
                      no source column
                    </span>
                  ) : (
                    <span className="tr-chips">
                      {l.origins.map((o) => (
                        <span key={`${o.sourceNodeId}:${o.column}`} className="tr-chip blue wrap">
                          {o.connectionName} · <span className="mono">{o.column}</span>
                        </span>
                      ))}
                    </span>
                  )}
                </td>
                <td className="tr-lin-wrap">
                  {l.via.length === 0 ? (
                    <span className="faint">direct</span>
                  ) : (
                    <span className="tr-chips">
                      {l.via.map((v, i) => (
                        <span key={`${v}:${i}`} className="tr-chip violet">
                          {v}
                        </span>
                      ))}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function RunsTable({ detail, now }: { detail: IntegrationTraceDetail; now: number }) {
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const labels = useMemo(() => new Map(detail.nodes.map((n) => [n.id, n.label])), [detail.nodes]);
  const order = useMemo(() => new Map(detail.nodes.map((n, i) => [n.id, i])), [detail.nodes]);
  if (detail.recentRuns.length === 0) return <p className="faint">This integration has not run yet.</p>;
  return (
    <div className="table-wrap">
      <table className="table tr-runs">
        <thead>
          <tr>
            <th scope="col">
              <span className="tr-sr">Details</span>
            </th>
            <th scope="col">Status</th>
            <th scope="col">Started</th>
            <th scope="col">Trigger</th>
            <th scope="col" className="tr-num">
              Rows written
            </th>
            <th scope="col" className="tr-num">
              Duration
            </th>
            <th scope="col">Error</th>
          </tr>
        </thead>
        <tbody>
          {detail.recentRuns.map((run) => {
            const open = openId === run.id;
            const stats = Object.entries(run.nodeStats).sort((a, b) => (order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999));
            return (
              <Fragment key={run.id}>
                <tr>
                  <td>
                    <button
                      type="button"
                      className="btn ghost icon sm"
                      aria-expanded={open}
                      aria-label={`${open ? 'Hide' : 'Show'} per-step statistics of the run started ${new Date(run.startedAt).toLocaleString()}`}
                      onClick={() => setOpenId(open ? undefined : run.id)}
                    >
                      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                  </td>
                  <td>
                    <RunStatus status={run.status} />
                  </td>
                  <td title={new Date(run.startedAt).toLocaleString()}>{relativeTime(run.startedAt, now)}</td>
                  <td>{run.trigger}</td>
                  <td className="num">{formatNumber(run.rowsWritten)}</td>
                  <td className="num">{runDuration(run)}</td>
                  <td className="tr-run-err" title={run.error}>
                    {run.error ?? <span className="faint">—</span>}
                  </td>
                </tr>
                {open && (
                  <tr className="tr-run-detail">
                    <td />
                    <td colSpan={6}>
                      {stats.length === 0 ? (
                        <span className="faint">No per-step statistics were recorded for this run.</span>
                      ) : (
                        <table className="table tr-run-nodes">
                          <thead>
                            <tr>
                              <th scope="col">Step</th>
                              <th scope="col" className="tr-num">
                                Rows in
                              </th>
                              <th scope="col" className="tr-num">
                                Rows out
                              </th>
                              <th scope="col" className="tr-num">
                                Errors
                              </th>
                              <th scope="col" className="tr-num">
                                Time
                              </th>
                              <th scope="col">First error</th>
                            </tr>
                          </thead>
                          <tbody>
                            {stats.map(([nodeId, s]) => (
                              <tr key={nodeId}>
                                <td>{labels.get(nodeId) ?? <span className="mono faint">{nodeId}</span>}</td>
                                <td className="num">{formatNumber(s.rowsIn)}</td>
                                <td className="num">{formatNumber(s.rowsOut)}</td>
                                <td className={s.errors > 0 ? 'num tr-err' : 'num'}>{formatNumber(s.errors)}</td>
                                <td className="num">{formatDuration(s.ms)}</td>
                                <td className="tr-run-err" title={s.error}>
                                  {s.error ?? <span className="faint">—</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="tr-stat" title={hint}>
      <span className="tr-stat-value">{value}</span>
      <span className="tr-stat-label">{label}</span>
    </div>
  );
}

export default function TraceabilityPage() {
  const { integrationId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const now = useNow();
  const view = params.get('view') === 'api' ? 'api' : 'trace';
  const qModel = params.get('model') ?? '';
  const qKey = params.get('key') ?? '';
  const [version, setVersion] = useState(0);

  const list = useAsync(() => api.traceIntegrations(), []);
  const models = useAsync(() => api.models(), []);
  const [detail, setDetail] = useState<{ loading: boolean; data?: IntegrationTraceDetail; error?: string; notFound?: boolean }>({ loading: false });

  /**
   * One counter for every detail request, whichever effect started it: only the answer to the latest request is
   * used. With a flag per effect, a background refresh of the previous integration could land after the newly
   * selected one had loaded and blank the panel.
   */
  const detailSeq = useRef(0);
  function loadDetail(id: string | undefined, quiet: boolean) {
    const request = ++detailSeq.current;
    if (!id) {
      setDetail({ loading: false });
      return;
    }
    const latest = () => detailSeq.current === request;
    // A quiet refresh keeps what is on screen (the trace, or why there is none) until the new answer is in.
    setDetail((d) => (quiet ? { ...d, loading: true } : { loading: true }));
    api
      .traceIntegration(id)
      .then((data) => latest() && setDetail({ loading: false, data }))
      .catch((e) => {
        if (!latest()) return;
        if (e instanceof ApiError && e.status === 404) setDetail({ loading: false, notFound: true });
        else setDetail((d) => ({ loading: false, data: d.data?.id === id ? d.data : undefined, error: errorMessage(e) }));
      });
  }
  useEffect(() => loadDetail(integrationId, false), [integrationId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => (version > 0 ? loadDetail(integrationId, true) : undefined), [version]);
  useEffect(
    () => () => {
      detailSeq.current++;
    },
    [],
  );

  const refresh = useDebouncedCallback(() => {
    void list.reload();
    setVersion((v) => v + 1);
  }, 600);
  useServerEvents((e) => {
    if (e.type === 'run' || e.type === 'alert') refresh();
  });

  // No integration in the URL: open the one that writes the requested model, else the first.
  useEffect(() => {
    if (integrationId || !list.data || list.data.length === 0) return;
    const match = qModel ? list.data.find((i) => i.destinations.some((d) => d.modelId === qModel)) : undefined;
    const target = match ?? list.data[0];
    navigate({ pathname: `/traceability/${encodeURIComponent(target.id)}`, search: params.toString() ? `?${params}` : '' }, { replace: true });
  }, [integrationId, list.data, qModel, navigate, params]);

  const data = detail.data && detail.data.id === integrationId ? detail.data : undefined;

  const modelOptions = useMemo<DataModel[]>(() => {
    const all = models.data ?? [];
    const ids = new Set(data?.destinations.map((d) => d.modelId) ?? []);
    if (qModel) ids.add(qModel);
    const picked = all.filter((m) => ids.has(m.id));
    if (picked.length > 0 || all.length > 0) return picked;
    // model list unavailable: still let the lookup work with what the trace itself names
    return (data?.destinations ?? []).map((d) => ({ id: d.modelId, name: d.modelName, primaryKey: [], fields: [], createdAt: '', updatedAt: '' }));
  }, [models.data, data, qModel]);
  const modelNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of models.data ?? []) m.set(x.id, x.name);
    for (const d of data?.destinations ?? []) m.set(d.modelId, d.modelName);
    return m;
  }, [models.data, data]);

  const recModel = qModel && modelOptions.some((m) => m.id === qModel) ? qModel : (modelOptions[0]?.id ?? '');
  const recKey = qModel === recModel ? qKey : '';

  function setQuery(next: Record<string, string | undefined>, replace = false) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace });
  }

  // Arriving with ?model=&key= (from an alert): bring the record trace into view once it is rendered.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (scrolled || !qKey || !data || view !== 'trace') return;
    document.getElementById('tr-record')?.scrollIntoView({ block: 'start' });
    setScrolled(true);
  }, [scrolled, qKey, data, view]);

  const ctx = useMemo<TryContext>(
    () => ({
      integrationId: data?.id,
      integrationName: data?.name,
      connectionId: data?.sources[0]?.connectionId,
      modelId: recModel || data?.destinations[0]?.modelId,
      recordKey: recKey || undefined,
    }),
    [data, recModel, recKey],
  );
  const search = params.get('view') === 'api' ? '?view=api' : '';

  return (
    <div className="page tr-page">
      <header className="page-head">
        <div>
          <h1>Traceability</h1>
          <p>Follow data from each source, through every step, into the global model, and expose the same trace to other systems.</p>
        </div>
        <button type="button" className={view === 'api' ? 'btn' : 'btn primary'} onClick={() => setQuery({ view: view === 'api' ? undefined : 'api' })}>
          <Braces size={15} aria-hidden="true" /> {view === 'api' ? 'Back to trace' : 'Open interface (API)'}
        </button>
      </header>

      <div className="tr-layout">
        <aside className="tr-side" aria-label="Integrations">
          <h2 className="eyebrow">Integrations</h2>
          {list.loading && !list.data && <Loading />}
          {list.error && <ErrorBanner message={list.error} onRetry={() => void list.reload()} />}
          {list.data && list.data.length === 0 && (
            <EmptyState
              title="No integrations yet"
              action={
                <Link to="/pipelines" className="btn primary">
                  Create a pipeline
                </Link>
              }
            >
              An integration is a pipeline: sources, steps and a destination model.
            </EmptyState>
          )}
          {list.data && list.data.length > 0 && <IntegrationList items={list.data} selectedId={integrationId} search={search} now={now} />}
        </aside>

        <div className="tr-main">
          <div className="tabs" role="tablist" aria-label="Traceability views">
            <button type="button" role="tab" id="tr-tab-trace" aria-selected={view === 'trace'} aria-controls="tr-panel" className={view === 'trace' ? 'tab active' : 'tab'} onClick={() => setQuery({ view: undefined })}>
              Integration trace
            </button>
            <button type="button" role="tab" id="tr-tab-api" aria-selected={view === 'api'} aria-controls="tr-panel" className={view === 'api' ? 'tab active' : 'tab'} onClick={() => setQuery({ view: 'api' })}>
              Open interface
            </button>
          </div>

          <div id="tr-panel" role="tabpanel" aria-labelledby={view === 'api' ? 'tr-tab-api' : 'tr-tab-trace'} className="tr-panel">
            {view === 'api' ? (
              <OpenInterface ctx={ctx} />
            ) : (
              <>
                {detail.error && <ErrorBanner message={detail.error} onRetry={() => setVersion((v) => v + 1)} />}
                {detail.notFound && (
                  <EmptyState title="Integration not found">It may have been deleted. Pick another one from the list.</EmptyState>
                )}
                {!data && detail.loading && !detail.notFound && !detail.error && <Loading label="Loading trace…" />}
                {!integrationId && list.data && list.data.length === 0 && (
                  <EmptyState title="Nothing to trace yet">Once a pipeline exists, its end-to-end path, field lineage and runs appear here.</EmptyState>
                )}
                {data && (
                  <>
                    <section className="card tr-head" aria-labelledby="tr-name">
                      <div className="tr-head-top">
                        <div className="tr-head-title">
                          <h2 id="tr-name">{data.name}</h2>
                          <HealthPill health={data.health} />
                          <span className="badge">{scheduleText(data.schedule, data.enabled)}</span>
                        </div>
                        <Link to={`/pipelines/${encodeURIComponent(data.id)}`} className="btn sm">
                          <ExternalLink size={13} aria-hidden="true" /> Open in builder
                        </Link>
                      </div>
                      {data.description && <p className="muted">{data.description}</p>}
                      <div className="tr-stats" role="group" aria-label="Last 24 hours">
                        <Stat label="Runs · 24h" value={formatNumber(data.stats.runs)} hint={`${data.stats.succeeded} succeeded, ${data.stats.failed} failed`} />
                        <Stat label="Success rate · 24h" value={successRate(data.stats)} hint={`${data.stats.succeeded} succeeded, ${data.stats.failed} failed`} />
                        <Stat label="Rows written · 24h" value={formatNumber(data.stats.rowsWritten)} />
                        <Stat label="Avg duration · 24h" value={data.stats.runs > 0 ? formatDuration(data.stats.avgDurationMs) : '—'} />
                        <Stat
                          label="Last run"
                          value={data.lastRun ? relativeTime(data.lastRun.startedAt, now) : 'never'}
                          hint={data.lastRun ? `${data.lastRun.status}, ${data.lastRun.trigger}` : undefined}
                        />
                      </div>
                    </section>

                    {data.alerts.length > 0 && (
                      <section className="card tr-alerts" aria-labelledby="tr-alerts-h">
                        <div className="tr-sec-head">
                          <h2 id="tr-alerts-h">
                            {data.alerts.length} active {data.alerts.length === 1 ? 'alert' : 'alerts'}
                          </h2>
                          <Link to="/alerts" className="btn sm">
                            <BellRing size={13} aria-hidden="true" /> Open alerts
                          </Link>
                        </div>
                        <ul className="tr-alert-list">
                          {data.alerts.map((a) => (
                            <li key={a.id}>
                              <SeverityBadge severity={a.severity} />
                              <Link to="/alerts" className="tr-link">
                                {a.checkName}
                              </Link>
                              <span className="muted tr-alert-msg">{a.message}</span>
                              <span className="faint" title={a.openedAt}>
                                {a.status === 'acknowledged' ? 'acknowledged · ' : ''}opened {relativeTime(a.openedAt, now)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    <section className="card" aria-labelledby="tr-path-h">
                      <div className="tr-sec-head">
                        <h2 id="tr-path-h">End-to-end path</h2>
                        <span className="muted">Row counts are from the last run</span>
                      </div>
                      <PathView detail={data} />
                    </section>

                    <section className="card" aria-labelledby="tr-lin-h">
                      <div className="tr-sec-head">
                        <h2 id="tr-lin-h">Field lineage</h2>
                        <span className="muted">How each value in the model is produced</span>
                      </div>
                      <FieldLineageTable lineage={data.fieldLineage} modelNames={modelNames} />
                    </section>

                    <section className="card" aria-labelledby="tr-runs-h">
                      <div className="tr-sec-head">
                        <h2 id="tr-runs-h">Runs</h2>
                        <span className="muted">Most recent first</span>
                      </div>
                      <RunsTable detail={data} now={now} />
                    </section>

                    <section className="card" id="tr-record" aria-labelledby="tr-rec-h">
                      <div className="tr-sec-head">
                        <h2 id="tr-rec-h">Record trace</h2>
                        <span className="muted">One record, from its sources to its current values</span>
                      </div>
                      {models.error && <ErrorBanner message={`Models could not be loaded: ${models.error}`} onRetry={() => void models.reload()} />}
                      <RecordTracePanel
                        models={modelOptions}
                        modelId={recModel}
                        recordKey={recKey}
                        onLookup={(m, k) => setQuery({ model: m, key: k })}
                        version={version}
                        now={now}
                      />
                    </section>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

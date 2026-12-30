import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Boxes, Cable, ChevronRight, CircleCheck, Globe, MapPin, MapPinned, Navigation, RotateCcw, Rows3, SlidersHorizontal, Workflow } from 'lucide-react';
import type { PipelineRun } from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { EmptyState, ErrorBanner, Loading } from '../components/Feedback.tsx';
import { formatDuration, formatNumber, relativeTime, useNow } from '../components/format.ts';
import { useAsync, useDebouncedCallback } from '../components/useAsync.ts';
import { stageOf, useDomain } from '../domain/useDomain.ts';
import './OverviewPage.css';

function StatTile({ label, value, icon, tone, title }: { label: string; value: number; icon: ReactNode; tone?: string; title?: string }) {
  return (
    <div className="card ov-stat" title={title}>
      <div className={`ov-stat-icon ${tone ?? ''}`} aria-hidden="true">
        {icon}
      </div>
      <div>
        <div className="ov-stat-value">{formatNumber(value)}</div>
        <div className="ov-stat-label">{label}</div>
      </div>
    </div>
  );
}

function RunStatus({ status }: { status: PipelineRun['status'] }) {
  if (status === 'success') return <span className="badge green">Success</span>;
  if (status === 'failed') return <span className="badge red">Failed</span>;
  return (
    <span className="badge amber">
      <span className="dot live" /> Running
    </span>
  );
}

function runDuration(run: PipelineRun, now: number): string {
  const start = Date.parse(run.startedAt);
  const end = run.finishedAt ? Date.parse(run.finishedAt) : now;
  return formatDuration(Math.max(0, end - start));
}

export default function OverviewPage() {
  const overview = useAsync(() => api.overview(), []);
  // Run rows only carry a pipeline id; names are a nicety, so a failure here must not break the page.
  const pipelines = useAsync(() => api.pipelines().catch(() => []), []);
  // What the tracker follows is named and staged by the domain configuration, not by this page.
  const { domain } = useDomain();
  const terms = domain.terms;
  const item = terms.item.trim().toLowerCase() || 'item';
  const items = terms.items.trim().toLowerCase() || 'items';
  const places = terms.places.trim().toLowerCase() || 'places';
  // The breakdown by stage and the number of places are extras: the page stands without them.
  const tracked = useAsync(() => api.shipments().catch(() => undefined), []);
  const sites = useAsync(() => api.sites().catch(() => undefined), []);
  const [resetError, setResetError] = useState<string>();
  const [resetDone, setResetDone] = useState(false);
  const now = useNow();

  const refresh = useDebouncedCallback(() => {
    void overview.reload();
    void tracked.reload();
    void sites.reload();
  }, 400, 2500);
  useServerEvents((e) => {
    if (e.type === 'run' || e.type === 'records' || e.type === 'domain') refresh();
  });

  /** How many items are in each configured stage, in journey order; unknown values count under the default stage. */
  const byStage = useMemo(() => {
    const list = tracked.data;
    if (!list || list.length === 0) return undefined;
    const counts = new Map<string, number>();
    for (const s of list) {
      const id = stageOf(domain, s.stage).id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return { total: list.length, stages: [...domain.stages].sort((a, b) => a.progress - b.progress).map((st) => ({ stage: st, count: counts.get(st.id) ?? 0 })) };
  }, [tracked.data, domain]);
  // "Delivered", "Reported", "On shelf"…: when exactly one regular stage ends the journey, completed items carry its name.
  const endings = domain.stages.filter((s) => s.terminal && !s.exception);
  const completedLabel = endings.length === 1 ? endings[0]!.label : 'Completed';

  const names = new Map((pipelines.data ?? []).map((p) => [p.id, p.name]));
  const data = overview.data;

  async function reset() {
    setResetError(undefined);
    setResetDone(false);
    await api.resetDemo();
    setResetDone(true);
    await Promise.all([overview.reload(), pipelines.reload(), tracked.reload(), sites.reload()]);
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p>Connect sources, shape the data, and follow every {item} from where it starts to where it ends.</p>
        </div>
        <ConfirmButton
          onConfirm={reset}
          onError={setResetError}
          confirmLabel="Reset"
          prompt="Wipe everything and re-seed the demo?"
          title="Replace all connections, models, pipelines and records with the demo content"
        >
          <RotateCcw size={16} /> Reset demo data
        </ConfirmButton>
      </div>

      {resetError && <ErrorBanner message={`Reset failed: ${resetError}`} />}
      {resetDone && !resetError && (
        <div className="banner ok ov-gap" role="status">
          Demo data was reset.
        </div>
      )}
      {overview.error && <ErrorBanner message={overview.error} onRetry={() => void overview.reload()} />}
      {!data && overview.loading && <Loading label="Loading overview…" />}

      {data && (
        <>
          <section className="ov-stats" aria-label="Totals">
            <StatTile label="Connections" value={data.connections} icon={<Cable size={16} />} tone="blue" />
            <StatTile label="Pipelines" value={data.pipelines} icon={<Workflow size={16} />} tone="violet" />
            <StatTile label="Models" value={data.models} icon={<Boxes size={16} />} tone="accent" />
            <StatTile label="Records" value={data.records} icon={<Rows3 size={16} />} />
            <StatTile label={`${terms.items} under way`} value={data.inTransit} icon={<Navigation size={16} />} tone="amber" title={`${terms.items} that have left their origin and whose journey is not over`} />
            <StatTile label={completedLabel} value={data.delivered} icon={<CircleCheck size={16} />} tone="green" title={`${terms.items} in a stage that ends the journey`} />
            <StatTile label="Cross-border" value={data.international} icon={<Globe size={16} />} title={`${terms.items} whose origin and destination are in different countries`} />
            {sites.data && <StatTile label={terms.places} value={sites.data.length} icon={<MapPin size={16} />} tone="violet" title={`Records of your place models: where ${items} start, stop and end`} />}
          </section>

          <section className="ov-section" aria-labelledby="ov-flow-h">
            <h2 id="ov-flow-h">How data flows</h2>
            <ol className="ov-flow">
              <li>
                <Link to="/connections" className="card clickable ov-step blue">
                  <span className="ov-step-icon"><Cable size={16} /></span>
                  <span className="eyebrow">Sources</span>
                  <span className="ov-step-count">{formatNumber(data.connections)}</span>
                  <span className="muted">Kafka, databases, APIs, warehouses and files you have connected.</span>
                </Link>
              </li>
              <li className="ov-arrow" aria-hidden="true"><ChevronRight size={16} /></li>
              <li>
                <Link to="/pipelines" className="card clickable ov-step violet">
                  <span className="ov-step-icon"><Workflow size={16} /></span>
                  <span className="eyebrow">Pipelines</span>
                  <span className="ov-step-count">{formatNumber(data.pipelines)}</span>
                  <span className="muted">Visual logic that filters, joins and reshapes source rows.</span>
                </Link>
              </li>
              <li className="ov-arrow" aria-hidden="true"><ChevronRight size={16} /></li>
              <li>
                <Link to="/models" className="card clickable ov-step accent">
                  <span className="ov-step-icon"><Boxes size={16} /></span>
                  <span className="eyebrow">Models</span>
                  <span className="ov-step-count">{formatNumber(data.models)}</span>
                  <span className="muted">Destination models holding {formatNumber(data.records)} records.</span>
                </Link>
              </li>
              <li className="ov-arrow" aria-hidden="true"><ChevronRight size={16} /></li>
              <li>
                <Link to="/tracking" className="card clickable ov-step amber">
                  <span className="ov-step-icon"><MapPinned size={16} /></span>
                  <span className="eyebrow">Tracking</span>
                  <span className="ov-step-count">{formatNumber(data.shipments)}</span>
                  <span className="muted">
                    {terms.items} on the globe, {formatNumber(data.inTransit)} under way right now{sites.data && sites.data.length > 0 ? `, between ${formatNumber(sites.data.length)} ${places}` : ''}.
                  </span>
                </Link>
              </li>
            </ol>
          </section>

          <section className="ov-section" aria-labelledby="ov-stages-h">
            <div className="row">
              <h2 id="ov-stages-h">Where {items} are</h2>
              <span className="spacer" />
              <Link to="/configure?tab=stages" className="btn sm ghost" title="Stages, vocabulary, transport modes and place types are yours to define">
                <SlidersHorizontal size={14} /> Configure stages
              </Link>
            </div>
            {!byStage ? (
              <div className="card ov-stages-empty muted">
                {tracked.loading && !tracked.data
                  ? `Counting ${items}…`
                  : `No ${items} to show yet. Tag a model's fields with item roles and run a pipeline into it; each record then moves through your stages: ${[...domain.stages]
                      .sort((a, b) => a.progress - b.progress)
                      .filter((s) => !s.exception)
                      .map((s) => s.label)
                      .join(' → ')}.`}
              </div>
            ) : (
              <div className="card ov-stages">
                <div className="ov-stage-bar" role="img" aria-label={byStage.stages.filter((x) => x.count > 0).map((x) => `${x.stage.label}: ${x.count}`).join(', ')}>
                  {byStage.stages
                    .filter((x) => x.count > 0)
                    .map((x) => (
                      <span key={x.stage.id} style={{ flexGrow: x.count, background: x.stage.color }} title={`${x.stage.label}: ${formatNumber(x.count)}`} />
                    ))}
                </div>
                <ul className="ov-stage-legend">
                  {byStage.stages.map((x) => (
                    <li key={x.stage.id} className={x.count === 0 ? 'none' : undefined}>
                      <span className="ov-stage-dot" style={{ background: x.stage.color }} />
                      <span className="ov-stage-name">{x.stage.label}</span>
                      {x.stage.exception && <span className="badge red">Problem</span>}
                      <strong>{formatNumber(x.count)}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="ov-section" aria-labelledby="ov-runs-h">
            <div className="row">
              <h2 id="ov-runs-h">Recent pipeline runs</h2>
              <span className="spacer" />
              <Link to="/pipelines" className="btn sm ghost">
                All pipelines <ChevronRight size={14} />
              </Link>
            </div>
            {data.recentRuns.length === 0 ? (
              <EmptyState
                title="No runs yet"
                action={
                  <Link to="/pipelines" className="btn primary">
                    Open pipelines
                  </Link>
                }
              >
                Run a pipeline to load records into a model. Runs appear here as they happen.
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Pipeline</th>
                      <th scope="col">Status</th>
                      <th scope="col">Trigger</th>
                      <th scope="col" className="ov-num">Rows written</th>
                      <th scope="col" className="ov-num">Duration</th>
                      <th scope="col">Started</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentRuns.map((run) => (
                      <tr key={run.id}>
                        <td>
                          <Link to={`/pipelines/${run.pipelineId}`} className="ov-run-link">
                            {names.get(run.pipelineId) ?? <span className="mono">{run.pipelineId}</span>}
                          </Link>
                          {run.error && (
                            <div className="ov-run-error" title={run.error}>
                              {run.error}
                            </div>
                          )}
                        </td>
                        <td><RunStatus status={run.status} /></td>
                        <td className="muted">{run.trigger === 'schedule' ? 'Schedule' : 'Manual'}</td>
                        <td className="num">{formatNumber(run.rowsWritten)}</td>
                        <td className="num">{runDuration(run, now)}</td>
                        <td className="muted" title={new Date(run.startedAt).toLocaleString()}>
                          {relativeTime(run.startedAt, now)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

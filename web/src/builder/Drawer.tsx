import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, Loader2, Maximize2, Minimize2, RefreshCw } from 'lucide-react';
import type { ColumnInfo, NodePreview, PipelineRun, Row, ValidationIssue } from '@conflux/shared';
import type { FlowNode } from './graph.ts';
import { KIND_META } from './nodeKinds.ts';
import { fmtMs, fmtNum, relTime, runDuration } from './util.ts';

export type DrawerTab = 'preview' | 'runs' | 'issues';

function cellText(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

export function DataTable({ columns, rows }: { columns: ColumnInfo[]; rows: Row[] }) {
  if (columns.length === 0) return <p className="pb-drawer-note">This step currently outputs no columns.</p>;
  return (
    <div className="pb-table-wrap">
      <table className="table pb-table">
        <thead>
          <tr>
            <th className="pb-rownum">#</th>
            {columns.map((c) => (
              <th key={c.name}>
                {c.name}
                <span className={`pb-coltype t-${c.type}`}>{c.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length + 1} className="muted">
                No rows.
              </td>
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i}>
                <td className="pb-rownum">{i + 1}</td>
                {columns.map((c) => {
                  const v = r[c.name];
                  const text = cellText(v);
                  const cls = v === null || v === undefined ? 'pb-null' : typeof v === 'number' ? 'num' : typeof v === 'object' ? 'mono' : undefined;
                  return (
                    <td key={c.name} className={cls} title={text.length > 30 ? text : undefined}>
                      {text}
                    </td>
                  );
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export interface PreviewInput {
  key: string;
  label: string;
  nodeId: string;
}

interface PreviewPaneProps {
  selected?: FlowNode;
  inputs: PreviewInput[];
  previews: Record<string, NodePreview>;
  loading: boolean;
  error?: string;
  hasNodes: boolean;
  onRefresh: () => void;
}

function PreviewPane({ selected, inputs, previews, loading, error, hasNodes, onRefresh }: PreviewPaneProps) {
  const [view, setView] = useState('out');
  const selectedId = selected?.id;
  useEffect(() => setView('out'), [selectedId]);

  const active = inputs.find((i) => i.key === view);
  const shownId = active ? active.nodeId : selectedId;
  const pv = shownId ? previews[shownId] : undefined;

  return (
    <div className="pb-pane">
      <div className="pb-pane-bar">
        {selected ? (
          <div className="pb-subtabs" role="tablist">
            {inputs.map((i) => (
              <button key={i.key} role="tab" aria-selected={view === i.key} className={view === i.key ? 'active' : ''} onClick={() => setView(i.key)}>
                {i.label}
              </button>
            ))}
            <button role="tab" aria-selected={!active} className={!active ? 'active' : ''} onClick={() => setView('out')}>
              Output
            </button>
          </div>
        ) : (
          <span className="muted">Select a step to see the rows it produces.</span>
        )}
        <span className="spacer" />
        {pv && !pv.error && (
          <span className="pb-pane-stats">
            {pv.rows.length < pv.rowCount ? `showing ${fmtNum(pv.rows.length)} of ${fmtNum(pv.rowCount)} rows` : `${fmtNum(pv.rowCount)} ${pv.rowCount === 1 ? 'row' : 'rows'}`}
            {' · '}
            {pv.columns.length} columns · {fmtMs(pv.ms)}
          </span>
        )}
        <button className="btn sm" onClick={onRefresh} disabled={loading || !hasNodes} title={selected ? 'Re-run the preview for this step' : 'Preview every step'}>
          {loading ? <Loader2 size={13} className="pb-spin" /> : <RefreshCw size={13} />} {selected ? 'Refresh' : 'Preview all'}
        </button>
      </div>

      <div className="pb-pane-body">
        {error && (
          <div className="banner error" role="alert">
            Preview failed: {error}
          </div>
        )}
        {!hasNodes ? (
          <p className="pb-drawer-note">Add a source from the palette to start. Previews never write data or move stream cursors.</p>
        ) : !selected ? null : !pv ? (
          loading ? (
            <p className="pb-drawer-note">
              <Loader2 size={13} className="pb-spin" /> Running preview…
            </p>
          ) : (
            !error && <p className="pb-drawer-note">No preview for this step yet — press Refresh.</p>
          )
        ) : (
          <>
            {pv.error && (
              <div className="banner error" role="alert">
                {active ? `${active.label} failed: ` : 'This step failed: '}
                {pv.error}
              </div>
            )}
            {pv.warnings && pv.warnings.length > 0 && (
              <details className="banner warn pb-warnings" open={pv.warnings.length <= 3}>
                <summary>
                  <AlertTriangle size={13} /> {pv.warnings.length} row-level {pv.warnings.length === 1 ? 'warning' : 'warnings'}
                </summary>
                <ul>
                  {pv.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
            {(!pv.error || pv.columns.length > 0) && (
              <div className={`pb-tablebox${loading ? ' pb-stale' : ''}`}>
                <DataTable columns={pv.columns} rows={pv.rows} />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function statusBadge(run: PipelineRun) {
  if (run.status === 'running')
    return (
      <span className="badge amber">
        <span className="dot live" /> running
      </span>
    );
  return <span className={`badge ${run.status === 'success' ? 'green' : 'red'}`}>{run.status}</span>;
}

function RunsPane(props: { runs: PipelineRun[] | null; error?: string; nodes: FlowNode[]; onSelectNode: (id: string) => void; onReload: () => void }) {
  const [openId, setOpenId] = useState<string>();
  const { runs } = props;
  const latest = runs?.[0]?.id;
  useEffect(() => setOpenId(latest), [latest]);
  const byId = new Map(props.nodes.map((n) => [n.id, n]));

  if (props.error)
    return (
      <div className="pb-pane-body">
        <div className="banner error row">
          <span>Could not load runs: {props.error}</span>
          <span className="spacer" />
          <button className="btn sm" onClick={props.onReload}>
            Retry
          </button>
        </div>
      </div>
    );
  if (runs === null) return <p className="pb-drawer-note">Loading runs…</p>;
  if (runs.length === 0) return <p className="pb-drawer-note">This pipeline has not run yet. Press Run in the top bar to execute it and write to the destination.</p>;

  return (
    <div className="pb-pane-body pb-runs">
      {runs.map((run) => {
        const open = openId === run.id;
        const order = [...props.nodes.map((n) => n.id).filter((id) => run.nodeStats[id]), ...Object.keys(run.nodeStats).filter((id) => !byId.has(id))];
        return (
          <div key={run.id} className={`pb-run${open ? ' open' : ''}`}>
            <button className="pb-run-head" onClick={() => setOpenId(open ? undefined : run.id)} aria-expanded={open}>
              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {statusBadge(run)}
              <span title={run.startedAt}>{relTime(run.startedAt)}</span>
              <span className="faint">·</span>
              <span>{run.trigger}</span>
              <span className="faint">·</span>
              <span>{runDuration(run)}</span>
              <span className="spacer" />
              <span>
                <strong>{fmtNum(run.rowsWritten)}</strong> rows written
              </span>
            </button>
            {open && (
              <div className="pb-run-body">
                {run.error && <div className="banner error">{run.error}</div>}
                {order.length === 0 ? (
                  <p className="muted">No per-step statistics were recorded.</p>
                ) : (
                  <table className="table pb-table">
                    <thead>
                      <tr>
                        <th>Step</th>
                        <th>Rows in</th>
                        <th>Rows out</th>
                        <th>Errors</th>
                        <th>Time</th>
                        <th>First error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.map((id) => {
                        const st = run.nodeStats[id];
                        const node = byId.get(id);
                        return (
                          <tr key={id} className={node ? 'pb-clickrow' : undefined} onClick={node ? () => props.onSelectNode(id) : undefined}>
                            <td>
                              {node ? (
                                <>
                                  <span className={`pb-kdot pb-k-${KIND_META[node.data.kind].group}`} /> {node.data.label || KIND_META[node.data.kind].label}
                                </>
                              ) : (
                                <span className="faint">{id} (removed)</span>
                              )}
                            </td>
                            <td className="num">{fmtNum(st.rowsIn)}</td>
                            <td className="num">{fmtNum(st.rowsOut)}</td>
                            <td className={`num${st.errors ? ' pb-errcell' : ''}`}>{fmtNum(st.errors)}</td>
                            <td className="num">{fmtMs(st.ms)}</td>
                            <td className="pb-errcell" title={st.error}>
                              {st.error ?? ''}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function IssuesPane(props: { issues: ValidationIssue[] | null; error?: string; loading: boolean; nodes: FlowNode[]; onSelectNode: (id: string) => void }) {
  const byId = new Map(props.nodes.map((n) => [n.id, n]));
  if (props.error)
    return (
      <div className="pb-pane-body">
        <div className="banner error">Validation could not run: {props.error}</div>
      </div>
    );
  if (props.issues === null) return <p className="pb-drawer-note">{props.loading ? 'Validating…' : 'Not validated yet.'}</p>;
  if (props.issues.length === 0)
    return (
      <div className="pb-pane-body">
        <div className="banner ok">No issues — this pipeline is valid.</div>
      </div>
    );
  return (
    <ul className="pb-pane-body pb-issues">
      {props.issues.map((issue, i) => {
        const node = issue.nodeId ? byId.get(issue.nodeId) : undefined;
        return (
          <li key={i}>
            <button className={`pb-issue ${issue.severity}`} disabled={!node} onClick={() => node && props.onSelectNode(node.id)} title={node ? 'Select this step' : undefined}>
              <AlertTriangle size={14} />
              <span className={`badge ${issue.severity === 'error' ? 'red' : 'amber'}`}>{issue.severity}</span>
              <span className="pb-issue-node">{node ? node.data.label || KIND_META[node.data.kind].label : 'Pipeline'}</span>
              <span className="pb-issue-msg">{issue.message}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export interface DrawerProps extends PreviewPaneProps {
  open: boolean;
  onOpen: (open: boolean) => void;
  tab: DrawerTab;
  onTab: (t: DrawerTab) => void;
  nodes: FlowNode[];
  runs: PipelineRun[] | null;
  runsError?: string;
  onReloadRuns: () => void;
  issues: ValidationIssue[] | null;
  issuesError?: string;
  issuesLoading: boolean;
  onSelectNode: (id: string) => void;
}

export function Drawer(props: DrawerProps) {
  const [tall, setTall] = useState(false);
  const errors = props.issues?.filter((i) => i.severity === 'error').length ?? 0;
  const warnings = (props.issues?.length ?? 0) - errors;
  const pick = (t: DrawerTab) => {
    props.onTab(t);
    props.onOpen(true);
  };
  const selLabel = props.selected ? props.selected.data.label || KIND_META[props.selected.data.kind].label : undefined;

  return (
    <section className={`pb-drawer${props.open ? ' open' : ''}${tall ? ' tall' : ''}`} aria-label="Data preview, runs and issues">
      <div className="pb-drawer-head">
        <div className="tabs pb-drawer-tabs" role="tablist">
          <button role="tab" aria-selected={props.tab === 'preview'} className={`tab${props.open && props.tab === 'preview' ? ' active' : ''}`} onClick={() => pick('preview')}>
            Data preview{selLabel ? <span className="pb-tab-sub"> · {selLabel}</span> : null}
            {props.loading && <Loader2 size={12} className="pb-spin pb-tab-spin" />}
          </button>
          <button role="tab" aria-selected={props.tab === 'runs'} className={`tab${props.open && props.tab === 'runs' ? ' active' : ''}`} onClick={() => pick('runs')}>
            Runs{props.runs?.length ? <span className="pb-count">{props.runs.length}</span> : null}
          </button>
          <button role="tab" aria-selected={props.tab === 'issues'} className={`tab${props.open && props.tab === 'issues' ? ' active' : ''}`} onClick={() => pick('issues')}>
            Issues
            {errors > 0 && <span className="pb-count err">{errors}</span>}
            {warnings > 0 && <span className="pb-count warn">{warnings}</span>}
          </button>
        </div>
        <span className="spacer" />
        {props.open && (
          <button className="btn ghost icon sm" onClick={() => setTall(!tall)} aria-label={tall ? 'Shrink panel' : 'Enlarge panel'} title={tall ? 'Shrink' : 'Enlarge'}>
            {tall ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        )}
        <button className="btn ghost icon sm" onClick={() => props.onOpen(!props.open)} aria-label={props.open ? 'Collapse panel' : 'Expand panel'} title={props.open ? 'Collapse' : 'Expand'}>
          {props.open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      </div>
      {props.open && (
        <div className="pb-drawer-body">
          {props.tab === 'preview' && (
            <PreviewPane selected={props.selected} inputs={props.inputs} previews={props.previews} loading={props.loading} error={props.error} hasNodes={props.hasNodes} onRefresh={props.onRefresh} />
          )}
          {props.tab === 'runs' && <RunsPane runs={props.runs} error={props.runsError} nodes={props.nodes} onSelectNode={props.onSelectNode} onReload={props.onReloadRuns} />}
          {props.tab === 'issues' && <IssuesPane issues={props.issues} error={props.issuesError} loading={props.issuesLoading} nodes={props.nodes} onSelectNode={props.onSelectNode} />}
        </div>
      )}
    </section>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Clock, Loader2, Pencil, Play, Plus, Trash2, Workflow } from 'lucide-react';
import type { DataModel, Pipeline, PipelineDraft, PipelineRun } from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { Switch } from '../builder/Switch.tsx';
import { errMsg, fmtNum, relTime, runDuration, scheduleText } from '../builder/util.ts';
import './PipelinesPage.css';

function toDraft(p: Pipeline, patch: Partial<PipelineDraft> = {}): PipelineDraft {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    nodes: p.nodes,
    edges: p.edges,
    schedule: p.schedule,
    enabled: p.enabled,
    ...patch,
  };
}

function summary(p: Pipeline, models: DataModel[]) {
  const sources = p.nodes.filter((n) => n.kind === 'source').length;
  const dests = p.nodes.filter((n) => n.kind === 'destination');
  const steps = p.nodes.length - sources - dests.length;
  const names = [
    ...new Set(
      dests.map((d) => (d.kind === 'destination' ? models.find((m) => m.id === d.config.modelId)?.name : undefined) ?? 'unmapped model'),
    ),
  ];
  return { sources, steps, dest: names.length ? names.join(', ') : 'no destination' };
}

function RunStatus({ run }: { run?: PipelineRun }) {
  if (!run) return <span className="badge">Never run</span>;
  if (run.status === 'running')
    return (
      <span className="badge amber">
        <span className="dot live" /> Running
      </span>
    );
  if (run.status === 'success')
    return (
      <span className="badge green">
        <span className="dot" /> Success
      </span>
    );
  return (
    <span className="badge red">
      <span className="dot" /> Failed
    </span>
  );
}

export default function PipelinesPage() {
  const navigate = useNavigate();
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [models, setModels] = useState<DataModel[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<Record<string, 'run' | 'delete' | 'toggle'>>({});
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const [ps, ms] = await Promise.all([api.pipelines(), api.models().catch(() => [] as DataModel[])]);
      setPipelines(ps);
      setModels(ms);
    } catch (e) {
      setLoadError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // keeps the relative timestamps fresh
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 20_000);
    return () => clearInterval(t);
  }, []);

  useServerEvents((e) => {
    if (e.type !== 'run') return;
    setPipelines((ps) => {
      if (!ps) return ps;
      if (!ps.some((p) => p.id === e.run.pipelineId)) {
        void load();
        return ps;
      }
      return ps.map((p) => (p.id === e.run.pipelineId ? { ...p, lastRun: e.run } : p));
    });
  });

  const setBusyFor = (id: string, v?: 'run' | 'delete' | 'toggle') =>
    setBusy((b) => {
      const next = { ...b };
      if (v) next[id] = v;
      else delete next[id];
      return next;
    });

  const create = async () => {
    setCreating(true);
    setActionError(undefined);
    try {
      const existing = new Set((pipelines ?? []).map((p) => p.name));
      let name = 'Untitled pipeline';
      for (let i = 2; existing.has(name); i++) name = `Untitled pipeline ${i}`;
      const p = await api.createPipeline({ name, nodes: [], edges: [], schedule: { mode: 'manual' }, enabled: true });
      navigate(`/pipelines/${p.id}`);
    } catch (e) {
      setActionError(`Could not create pipeline: ${errMsg(e)}`);
      setCreating(false);
    }
  };

  const runNow = async (p: Pipeline) => {
    setBusyFor(p.id, 'run');
    setActionError(undefined);
    try {
      const run = await api.runPipeline(p.id);
      setPipelines((ps) => ps?.map((x) => (x.id === p.id ? { ...x, lastRun: run } : x)) ?? ps);
    } catch (e) {
      setActionError(`Run of "${p.name}" failed: ${errMsg(e)}`);
    } finally {
      setBusyFor(p.id);
    }
  };

  const toggle = async (p: Pipeline, enabled: boolean) => {
    setBusyFor(p.id, 'toggle');
    setActionError(undefined);
    setPipelines((ps) => ps?.map((x) => (x.id === p.id ? { ...x, enabled } : x)) ?? ps);
    try {
      const saved = await api.updatePipeline(p.id, toDraft(p, { enabled }));
      setPipelines((ps) => ps?.map((x) => (x.id === p.id ? { ...saved, lastRun: saved.lastRun ?? x.lastRun } : x)) ?? ps);
    } catch (e) {
      setPipelines((ps) => ps?.map((x) => (x.id === p.id ? { ...x, enabled: p.enabled } : x)) ?? ps);
      setActionError(`Could not update "${p.name}": ${errMsg(e)}`);
    } finally {
      setBusyFor(p.id);
    }
  };

  const remove = async (p: Pipeline) => {
    setBusyFor(p.id, 'delete');
    setActionError(undefined);
    try {
      await api.deletePipeline(p.id);
      setPipelines((ps) => ps?.filter((x) => x.id !== p.id) ?? ps);
    } catch (e) {
      setActionError(`Could not delete "${p.name}": ${errMsg(e)}`);
    } finally {
      setBusyFor(p.id);
      setConfirmDelete(undefined);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Pipelines</h1>
          <p>Read from your sources, shape the data visually and write it into a destination model.</p>
        </div>
        <button className="btn primary" onClick={create} disabled={creating}>
          {creating ? <Loader2 size={15} className="pl-spin" /> : <Plus size={15} />} New pipeline
        </button>
      </div>

      {actionError && (
        <div className="banner error pl-banner" role="alert">
          {actionError}
        </div>
      )}

      {loadError ? (
        <div className="banner error" role="alert">
          <div className="row">
            <span>Could not load pipelines: {loadError}</span>
            <span className="spacer" />
            <button className="btn sm" onClick={() => void load()}>
              Retry
            </button>
          </div>
        </div>
      ) : pipelines === null ? (
        <div className="pl-grid" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card pl-skeleton" />
          ))}
        </div>
      ) : pipelines.length === 0 ? (
        <div className="empty">
          <h3>No pipelines yet</h3>
          <p>A pipeline connects sources to a destination model through steps you design on a canvas.</p>
          <button className="btn primary pl-empty-btn" onClick={create} disabled={creating}>
            <Plus size={15} /> New pipeline
          </button>
        </div>
      ) : (
        <div className="pl-grid">
          {pipelines.map((p) => {
            const s = summary(p, models);
            const run = p.lastRun;
            const state = busy[p.id];
            const running = state === 'run' || run?.status === 'running';
            return (
              <article key={p.id} className={`card pl-card${p.enabled ? '' : ' off'}`}>
                <header className="pl-card-head">
                  <span className="pl-icon">
                    <Workflow size={16} />
                  </span>
                  <div className="pl-title">
                    <Link to={`/pipelines/${p.id}`} className="pl-name">
                      {p.name}
                    </Link>
                    <p className="pl-desc">{p.description || 'No description'}</p>
                  </div>
                  <Switch
                    checked={p.enabled}
                    disabled={state === 'toggle'}
                    onChange={(v) => void toggle(p, v)}
                    label={p.enabled ? 'Enabled — click to disable' : 'Disabled — click to enable'}
                  />
                </header>

                <div className="pl-flow">
                  <span className="pl-flow-part src">
                    {s.sources} {s.sources === 1 ? 'source' : 'sources'}
                  </span>
                  <ArrowRight size={13} />
                  <span className="pl-flow-part tr">
                    {s.steps} {s.steps === 1 ? 'step' : 'steps'}
                  </span>
                  <ArrowRight size={13} />
                  <span className="pl-flow-part dst" title={s.dest}>
                    {s.dest}
                  </span>
                </div>

                <div className="pl-meta">
                  <span className="pl-sched">
                    <Clock size={13} /> {scheduleText(p.schedule)}
                    {!p.enabled && p.schedule.mode === 'interval' ? ' (paused)' : ''}
                  </span>
                  <span className="spacer" />
                  <RunStatus run={run} />
                </div>

                <div className="pl-run">
                  {run ? (
                    <>
                      <span>
                        <strong>{fmtNum(run.rowsWritten)}</strong> rows written
                      </span>
                      <span className="faint">·</span>
                      <span title={run.startedAt}>{relTime(run.finishedAt ?? run.startedAt)}</span>
                      {run.finishedAt && (
                        <>
                          <span className="faint">·</span>
                          <span>{runDuration(run)}</span>
                        </>
                      )}
                      <span className="faint">·</span>
                      <span>{run.trigger}</span>
                    </>
                  ) : (
                    <span className="faint">This pipeline has not run yet.</span>
                  )}
                </div>
                {run?.status === 'failed' && run.error && (
                  <div className="pl-run-error" title={run.error}>
                    {run.error}
                  </div>
                )}

                <footer className="pl-actions">
                  <Link to={`/pipelines/${p.id}`} className="btn sm">
                    <Pencil size={13} /> Edit
                  </Link>
                  <button className="btn sm" onClick={() => void runNow(p)} disabled={running || !!state}>
                    {running ? <Loader2 size={13} className="pl-spin" /> : <Play size={13} />} {running ? 'Running…' : 'Run now'}
                  </button>
                  <span className="spacer" />
                  {confirmDelete === p.id ? (
                    <>
                      <span className="pl-confirm">Delete permanently?</span>
                      <button className="btn sm danger" onClick={() => void remove(p)} disabled={state === 'delete'}>
                        {state === 'delete' ? 'Deleting…' : 'Delete'}
                      </button>
                      <button className="btn sm ghost" onClick={() => setConfirmDelete(undefined)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      className="btn sm ghost icon"
                      aria-label={`Delete ${p.name}`}
                      title="Delete"
                      onClick={() => setConfirmDelete(p.id)}
                      disabled={!!state}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

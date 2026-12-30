import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useBlocker, useNavigate, useParams, Link } from 'react-router-dom';
import type { BlockerFunction } from 'react-router-dom';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
} from '@xyflow/react';
import type { Connection as FlowConnection, EdgeChange, NodeChange, NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowLeft, CheckCircle2, CircleAlert, LayoutGrid, Loader2, Play, Save, ShieldCheck } from 'lucide-react';
import type {
  Connection,
  ConnectorSpec,
  DataModel,
  NodeConfigMap,
  NodeKind,
  NodePreview,
  PipelineDraft,
  PipelineRun,
  PipelineSchedule,
  ValidationIssue,
} from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { BuilderContext } from './context.ts';
import type { BuilderContextValue, NodeChip } from './context.ts';
import { NumInput } from './controls.tsx';
import { Drawer } from './Drawer.tsx';
import type { DrawerTab, PreviewInput } from './Drawer.tsx';
import { layeredLayout, mergeColumns, toFlowEdges, toFlowNodes, toPipelineEdges, toPipelineNodes, wouldCycle } from './graph.ts';
import type { FlowEdge, FlowNode } from './graph.ts';
import { Inspector } from './Inspector.tsx';
import { GROUP_COLOR, KIND_META, PALETTE_GROUPS, defaultConfig } from './nodeKinds.ts';
import { StepNode } from './StepNode.tsx';
import { Switch } from './Switch.tsx';
import { errMsg, fmtNum, runDuration, uid } from './util.ts';
import './builder.css';

const DND_TYPE = 'application/x-conflux-node';
const nodeTypes: NodeTypes = { step: StepNode };

const DEFAULT_INTERVAL_SEC = 60;

/** Preview and validation ignore the name, but the server rejects a blank one — never let that block them. */
const engineDraft = (d: PipelineDraft): PipelineDraft => (d.name ? d : { ...d, name: 'Untitled pipeline' });

interface Meta {
  name: string;
  description: string;
  schedule: PipelineSchedule;
  enabled: boolean;
}

function buildDraft(id: string, meta: Meta, nodes: FlowNode[], edges: FlowEdge[]): PipelineDraft {
  return {
    id,
    name: meta.name.trim(),
    description: meta.description.trim() || undefined,
    nodes: toPipelineNodes(nodes),
    edges: toPipelineEdges(edges),
    // an emptied interval field means "the default" until the user types a value
    schedule: meta.schedule.mode === 'interval' ? { mode: 'interval', intervalSec: meta.schedule.intervalSec ?? DEFAULT_INTERVAL_SEC } : { mode: 'manual' },
    enabled: meta.enabled,
  };
}

function Palette({ onAdd }: { onAdd: (kind: NodeKind) => void }) {
  return (
    <aside className="pb-palette" aria-label="Step palette">
      {PALETTE_GROUPS.map((g) => (
        <section key={g.group} className={`pb-k-${g.group}`}>
          <div className="eyebrow">{g.title}</div>
          {g.kinds.map((kind) => {
            const meta = KIND_META[kind];
            const Icon = meta.icon;
            return (
              <button
                key={kind}
                type="button"
                className="pb-pal-item"
                draggable
                aria-label={`Add ${meta.label} step`}
                title={`${meta.label} — ${meta.description}. Drag onto the canvas, or click to add.`}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DND_TYPE, kind);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => onAdd(kind)}
              >
                <span className="pb-node-icon">
                  <Icon size={14} />
                </span>
                <span className="pb-pal-text">
                  <strong>{meta.label}</strong>
                  <span>{meta.description}</span>
                </span>
              </button>
            );
          })}
        </section>
      ))}
      <p className="pb-pal-tip">Drag from a step's right handle to another step's left handle to connect them. With the canvas focused, Backspace deletes the selection; shift-drag selects several.</p>
    </aside>
  );
}

function Builder({ id }: { id: string }) {
  const navigate = useNavigate();
  const rf = useReactFlow<FlowNode, FlowEdge>();
  const canvasRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string>();
  const [meta, setMeta] = useState<Meta>({ name: '', description: '', schedule: { mode: 'manual' }, enabled: true });
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [edges, setEdges] = useState<FlowEdge[]>([]);
  const [savedKey, setSavedKey] = useState('');

  const [connections, setConnections] = useState<Connection[]>([]);
  const [specs, setSpecs] = useState<ConnectorSpec[]>([]);
  const [models, setModels] = useState<DataModel[]>([]);
  const [refsLoading, setRefsLoading] = useState(true);
  const [refsError, setRefsError] = useState<string>();

  const [previews, setPreviews] = useState<Record<string, NodePreview>>({});
  const [chips, setChips] = useState<Record<string, NodeChip>>({});
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string>();

  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [issuesError, setIssuesError] = useState<string>();

  const [runs, setRuns] = useState<PipelineRun[] | null>(null);
  const [runsError, setRunsError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<{ run?: PipelineRun; error?: string }>();

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('preview');

  // ── load ──
  const loadRefs = useCallback(async () => {
    const [c, s, m] = await Promise.allSettled([api.connections(), api.connectors(), api.models()]);
    if (c.status === 'fulfilled') setConnections(c.value);
    if (s.status === 'fulfilled') setSpecs(s.value);
    if (m.status === 'fulfilled') setModels(m.value);
    const failed = [c, s, m].find((r) => r.status === 'rejected');
    setRefsError(failed && failed.status === 'rejected' ? `Could not load connections or models: ${errMsg(failed.reason)}` : undefined);
    setRefsLoading(false);
  }, []);

  const loadRuns = useCallback(async () => {
    setRunsError(undefined);
    try {
      setRuns(await api.runs(id, 20));
    } catch (e) {
      setRunsError(errMsg(e));
    }
  }, [id]);

  const loadPipeline = useCallback(async () => {
    setStatus('loading');
    setLoadError(undefined);
    try {
      const p = await api.pipeline(id);
      const m: Meta = { name: p.name, description: p.description ?? '', schedule: p.schedule ?? { mode: 'manual' }, enabled: p.enabled };
      const ns = toFlowNodes(p.nodes ?? []);
      const es = toFlowEdges(p.edges ?? []);
      setMeta(m);
      setNodes(ns);
      setEdges(es);
      setSavedKey(JSON.stringify(buildDraft(id, m, ns, es)));
      if (p.lastRun) {
        const stats = p.lastRun.nodeStats;
        setChips(Object.fromEntries(Object.entries(stats).map(([nid, st]) => [nid, { rows: st.rowsOut, from: 'run' as const, error: st.error }])));
      }
      setStatus('ready');
    } catch (e) {
      setLoadError(errMsg(e));
      setStatus('error');
    }
  }, [id]);

  useEffect(() => {
    void loadPipeline();
    void loadRefs();
    void loadRuns();
  }, [loadPipeline, loadRefs, loadRuns]);

  // connections/models are edited on other pages (often another tab) — pick changes up on return
  useEffect(() => {
    const onFocus = () => void loadRefs();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadRefs]);

  // ── draft ──
  const draft = useMemo(() => buildDraft(id, meta, nodes, edges), [id, meta, nodes, edges]);
  const draftKey = useMemo(() => JSON.stringify(draft), [draft]);
  // what the engine computes from: ignores labels, positions and pipeline settings
  const logicKey = useMemo(() => JSON.stringify({ n: draft.nodes.map((n) => [n.id, n.kind, n.config]), e: draft.edges.map((e) => [e.source, e.target, e.targetHandle]) }), [draft]);
  const ready = status === 'ready';
  const dirty = ready && draftKey !== savedKey;

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const logicKeyRef = useRef(logicKey);
  logicKeyRef.current = logicKey;

  // Every in-app navigation away (sidebar, links, browser Back) is held while there are unsaved edits.
  const shouldBlock = useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => dirtyRef.current && currentLocation.pathname !== nextLocation.pathname, []);
  const blocker = useBlocker(shouldBlock);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    // saved (or reverted) while the prompt was showing: nothing left to lose
    if (blocker.state === 'blocked' && !dirty) blocker.proceed();
  }, [blocker, dirty]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const selectedNodes = useMemo(() => nodes.filter((n) => n.selected), [nodes]);
  const selected = selectedNodes.length === 1 ? selectedNodes[0] : undefined;
  const selectedId = selected?.id;

  // ── preview ──
  const previewSeq = useRef(0);
  /** logicKey the last applied whole-pipeline preview was computed from. */
  const wholeKey = useRef<string | null>(null);
  const runPreview = useCallback(async (nodeId?: string) => {
    const d = draftRef.current;
    if (d.nodes.length === 0) return;
    const key = logicKeyRef.current;
    // `seq` only owns the loading/error indicator. Whether a response is applied depends on the logic it
    // was computed from, so a node-scoped request never cancels a whole-pipeline one (or vice versa).
    const seq = ++previewSeq.current;
    setPreviewLoading(true);
    setPreviewError(undefined);
    try {
      const res = await api.previewPipeline({ pipeline: engineDraft(d), nodeId, limit: 50 });
      if (key === logicKeyRef.current) {
        if (!nodeId) wholeKey.current = key;
        setPreviews((p) => ({ ...p, ...res.nodes }));
        setChips((c) => {
          const next = { ...c };
          for (const [nid, pv] of Object.entries(res.nodes)) next[nid] = { rows: pv.rowCount, from: 'preview', error: pv.error };
          return next;
        });
      }
    } catch (e) {
      if (seq === previewSeq.current) setPreviewError(errMsg(e));
    } finally {
      if (seq === previewSeq.current) setPreviewLoading(false);
    }
  }, []);

  // The graph changed: forget steps that are gone and flag every remaining preview as out of date
  // until a response computed from the new logic replaces it.
  useEffect(() => {
    const ids = new Set(nodesRef.current.map((n) => n.id));
    setPreviews((p) => {
      const keep = Object.entries(p).filter(([nid]) => ids.has(nid));
      return keep.length === Object.keys(p).length ? p : Object.fromEntries(keep);
    });
    setChips((c) => {
      let changed = false;
      const next: Record<string, NodeChip> = {};
      for (const [nid, chip] of Object.entries(c)) {
        if (!ids.has(nid)) changed = true;
        else if (chip.from === 'preview' && !chip.stale) {
          next[nid] = { ...chip, stale: true };
          changed = true;
        } else next[nid] = chip;
      }
      return changed ? next : c;
    });
  }, [logicKey]);

  const hasNodes = nodes.length > 0;
  useEffect(() => {
    if (!ready || !hasNodes) return;
    // A selected step refreshes just its upstream; with nothing selected (which is how every delete
    // leaves things) the whole pipeline is refreshed whenever its logic moved on since the last full preview.
    if (!selectedId && wholeKey.current === logicKey) return;
    const t = setTimeout(() => void runPreview(selectedId), selectedId || wholeKey.current !== null ? 500 : 150);
    return () => clearTimeout(t);
  }, [ready, hasNodes, logicKey, selectedId, runPreview]);

  // ── validation ──
  const validateSeq = useRef(0);
  const runValidate = useCallback(async () => {
    const seq = ++validateSeq.current;
    setIssuesLoading(true);
    try {
      const res = await api.validatePipeline(engineDraft(draftRef.current));
      if (seq !== validateSeq.current) return;
      setIssues(res);
      setIssuesError(undefined);
    } catch (e) {
      if (seq === validateSeq.current) setIssuesError(errMsg(e));
    } finally {
      if (seq === validateSeq.current) setIssuesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => void runValidate(), 600);
    return () => clearTimeout(t);
  }, [ready, logicKey, runValidate]);

  const issuesByNode = useMemo(() => {
    const map: Record<string, ValidationIssue[]> = {};
    for (const i of issues ?? []) if (i.nodeId) (map[i.nodeId] ??= []).push(i);
    return map;
  }, [issues]);
  const errorCount = issues?.filter((i) => i.severity === 'error').length ?? 0;

  // ── runs ──
  const applyRun = useCallback((run: PipelineRun) => {
    setRuns((rs) => {
      const list = rs ?? [];
      return list.some((r) => r.id === run.id) ? list.map((r) => (r.id === run.id ? run : r)) : [run, ...list].slice(0, 50);
    });
    if (run.status !== 'running') {
      setChips((c) => {
        const next = { ...c };
        for (const [nid, st] of Object.entries(run.nodeStats)) next[nid] = { rows: st.rowsOut, from: 'run', error: st.error };
        return next;
      });
    }
  }, []);

  useServerEvents((e) => {
    if (e.type === 'run' && e.run.pipelineId === id) applyRun(e.run);
  });

  // ── save / run ──
  const save = useCallback(async (): Promise<boolean> => {
    const d = draftRef.current;
    if (!d.name) {
      setSaveError('Give the pipeline a name before saving.');
      return false;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      await api.updatePipeline(id, d);
      setSavedKey(JSON.stringify(d));
      return true;
    } catch (e) {
      setSaveError(`Save failed: ${errMsg(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [id]);

  const run = async () => {
    if (dirtyRef.current && !(await save())) return;
    setRunning(true);
    setRunResult(undefined);
    setDrawerTab('runs');
    setDrawerOpen(true);
    try {
      const r = await api.runPipeline(id);
      setRunResult({ run: r });
      applyRun(r);
    } catch (e) {
      setRunResult({ error: errMsg(e) });
    } finally {
      setRunning(false);
    }
  };

  const validateNow = () => {
    setDrawerTab('issues');
    setDrawerOpen(true);
    void runValidate();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirtyRef.current) void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  // ── graph editing ──
  const onNodesChange = useCallback((changes: NodeChange<FlowNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns)), []);
  const onEdgesChange = useCallback((changes: EdgeChange<FlowEdge>[]) => setEdges((es) => applyEdgeChanges(changes, es)), []);

  const isValidConnection = useCallback((c: FlowEdge | FlowConnection): boolean => {
    const { source, target } = c;
    const handle = c.targetHandle ?? null;
    if (!source || !target || source === target) return false;
    const s = nodesRef.current.find((n) => n.id === source);
    const t = nodesRef.current.find((n) => n.id === target);
    if (!s || !t) return false;
    if (s.data.kind === 'destination' || t.data.kind === 'source') return false;
    if (t.data.kind === 'join' && handle !== 'left' && handle !== 'right') return false;
    const into = edgesRef.current.filter((e) => e.target === target && (e.targetHandle ?? null) === handle);
    if (t.data.kind === 'union') {
      if (into.some((e) => e.source === source)) return false;
    } else if (into.length > 0) return false;
    return !wouldCycle(edgesRef.current, source, target);
  }, []);

  const onConnect = useCallback(
    (c: FlowConnection) => {
      if (!isValidConnection(c)) return;
      setEdges((es) => [...es, { id: uid('e'), source: c.source, target: c.target, targetHandle: c.targetHandle ?? null }]);
    },
    [isValidConnection],
  );

  const addNode = useCallback(
    (kind: NodeKind, at?: { x: number; y: number }) => {
      let pos = at;
      if (!pos) {
        const rect = canvasRef.current?.getBoundingClientRect();
        pos = rf.screenToFlowPosition(rect ? { x: rect.left + rect.width / 2 - 110, y: rect.top + rect.height / 2 - 60 } : { x: 200, y: 200 });
        const taken = (p: { x: number; y: number }) => nodesRef.current.some((n) => Math.abs(n.position.x - p.x) < 230 && Math.abs(n.position.y - p.y) < 100);
        while (taken(pos)) pos = { x: pos.x + 24, y: pos.y + 112 };
      }
      const base = KIND_META[kind].label;
      const used = new Set(nodesRef.current.map((n) => n.data.label));
      let label = base;
      for (let i = 2; used.has(label); i++) label = `${base} ${i}`;
      const node: FlowNode = {
        id: uid('n'),
        type: 'step',
        position: { x: Math.round(pos.x), y: Math.round(pos.y) },
        data: { kind, label, config: defaultConfig(kind) },
        selected: true,
      };
      setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), node]);
    },
    [rf],
  );

  const onDrop = (e: DragEvent) => {
    const kind = e.dataTransfer.getData(DND_TYPE) as NodeKind;
    if (!kind || !(kind in KIND_META)) return;
    e.preventDefault();
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(kind, { x: p.x - 110, y: p.y - 36 });
  };

  const selectNode = useCallback(
    (nodeId: string) => {
      setNodes((ns) => ns.map((n) => (!!n.selected === (n.id === nodeId) ? n : { ...n, selected: n.id === nodeId })));
      const n = nodesRef.current.find((x) => x.id === nodeId);
      if (n) void rf.setCenter(n.position.x + (n.measured?.width ?? 220) / 2, n.position.y + (n.measured?.height ?? 80) / 2, { zoom: Math.max(rf.getZoom(), 0.8), duration: 300 });
    },
    [rf],
  );

  // Deleting is scoped to the canvas: xyflow's own handler is document-wide and also fires when focus
  // sits on an inspector button or has fallen back to <body>.
  const onCanvasKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, select, textarea, button, a, [contenteditable]:not([contenteditable="false"]), .nokey')) return;
    const ns = nodesRef.current.filter((n) => n.selected);
    const es = edgesRef.current.filter((x) => x.selected);
    if (ns.length === 0 && es.length === 0) return;
    e.preventDefault();
    void rf.deleteElements({ nodes: ns.map((n) => ({ id: n.id })), edges: es.map((x) => ({ id: x.id })) });
  };

  const autoLayout = () => {
    const pos = layeredLayout(nodesRef.current, edgesRef.current);
    setNodes((ns) => ns.map((n) => (pos[n.id] ? { ...n, position: pos[n.id] } : n)));
    requestAnimationFrame(() => void rf.fitView({ padding: 0.2, maxZoom: 1, duration: 300 }));
  };

  const patchData = (nodeId: string, patch: Partial<FlowNode['data']>) => setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n)));

  // ── selection-derived data ──
  const inputs = useMemo<PreviewInput[]>(() => {
    if (!selected) return [];
    const labelOf = (nid: string) => {
      const n = nodes.find((x) => x.id === nid);
      return n ? n.data.label || KIND_META[n.data.kind].label : nid;
    };
    const into = edges.filter((e) => e.target === selected.id);
    if (selected.data.kind === 'join') {
      return (['left', 'right'] as const).flatMap((h) =>
        into.filter((e) => e.targetHandle === h).map((e) => ({ key: h, label: `${h === 'left' ? 'Left' : 'Right'} · ${labelOf(e.source)}`, nodeId: e.source })),
      );
    }
    return into.map((e, i) => ({ key: e.source, label: into.length > 1 ? `Input ${i + 1} · ${labelOf(e.source)}` : 'Input', nodeId: e.source }));
  }, [selected, nodes, edges]);

  const fields = useMemo(() => mergeColumns(inputs.map((i) => previews[i.nodeId]?.columns)), [inputs, previews]);
  const leftFields = useMemo(() => mergeColumns(inputs.filter((i) => i.key === 'left').map((i) => previews[i.nodeId]?.columns)), [inputs, previews]);
  const rightFields = useMemo(() => mergeColumns(inputs.filter((i) => i.key === 'right').map((i) => previews[i.nodeId]?.columns)), [inputs, previews]);

  const ctx = useMemo<BuilderContextValue>(() => ({ issuesByNode, chips, connections, models }), [issuesByNode, chips, connections, models]);
  const refs = useMemo(() => ({ connections, specs, models, error: refsError, loading: refsLoading }), [connections, specs, models, refsError, refsLoading]);

  if (status === 'loading') return <div className="page-loading">Loading pipeline…</div>;
  if (status === 'error')
    return (
      <div className="page">
        <div className="banner error" role="alert">
          Could not load this pipeline: {loadError}
        </div>
        <div className="row pb-load-actions">
          <Link to="/pipelines" className="btn">
            <ArrowLeft size={14} /> Back to pipelines
          </Link>
          <button className="btn" onClick={() => void loadPipeline()}>
            Retry
          </button>
        </div>
      </div>
    );

  const counts = {
    sources: nodes.filter((n) => n.data.kind === 'source').length,
    dests: nodes.filter((n) => n.data.kind === 'destination').length,
  };

  return (
    <BuilderContext.Provider value={ctx}>
      <div className="pb-root">
        <header className="pb-top">
          {blocked ? (
            <div className="pb-leave" role="alertdialog" aria-label="Unsaved changes">
              <span>Discard unsaved changes?</span>
              <button className="btn sm danger" onClick={() => blocker.proceed()}>
                Leave
              </button>
              <button className="btn sm" autoFocus onClick={() => blocker.reset()}>
                Stay
              </button>
            </div>
          ) : (
            <button className="btn ghost icon" aria-label="Back to pipelines" title="Back to pipelines" onClick={() => navigate('/pipelines')}>
              <ArrowLeft size={16} />
            </button>
          )}
          <input
            className={`pb-name${meta.name.trim() ? '' : ' invalid'}`}
            aria-label="Pipeline name"
            placeholder="Pipeline name"
            value={meta.name}
            onChange={(e) => setMeta((m) => ({ ...m, name: e.target.value }))}
          />
          <span className={`pb-dirty${dirty ? ' on' : ''}`} aria-live="polite" title={dirty ? 'Unsaved changes' : 'All changes saved'}>
            {saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved'}
          </span>
          <span className="spacer" />

          {runResult && !running && (
            <button
              className={`pb-result ${runResult.run?.status === 'success' ? 'ok' : 'bad'}`}
              onClick={() => {
                setDrawerTab('runs');
                setDrawerOpen(true);
              }}
              title={runResult.error ?? runResult.run?.error ?? 'Show run details'}
            >
              {runResult.run?.status === 'success' ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
              {runResult.run
                ? runResult.run.status === 'success'
                  ? `Run succeeded · ${fmtNum(runResult.run.rowsWritten)} rows written · ${runDuration(runResult.run)}`
                  : `Run ${runResult.run.status}${runResult.run.error ? ` · ${runResult.run.error}` : ''}`
                : `Run failed · ${runResult.error}`}
            </button>
          )}
          {saveError && (
            <span className="pb-result bad" role="alert">
              <CircleAlert size={14} /> {saveError}
            </span>
          )}

          <div className="pb-sched">
            <select
              className="select"
              aria-label="Schedule"
              value={meta.schedule.mode}
              onChange={(e) =>
                setMeta((m) => ({ ...m, schedule: e.target.value === 'interval' ? { mode: 'interval', intervalSec: m.schedule.intervalSec ?? DEFAULT_INTERVAL_SEC } : { mode: 'manual', intervalSec: m.schedule.intervalSec } }))
              }
            >
              <option value="manual">Manual</option>
              <option value="interval">Every…</option>
            </select>
            {meta.schedule.mode === 'interval' && (
              <>
                <NumInput
                  className="pb-sched-n"
                  ariaLabel="Interval in seconds"
                  min={1}
                  placeholder={String(DEFAULT_INTERVAL_SEC)}
                  value={meta.schedule.intervalSec}
                  onChange={(n) => setMeta((m) => ({ ...m, schedule: { mode: 'interval', intervalSec: n } }))}
                />
                <span className="muted">sec</span>
              </>
            )}
          </div>
          <label className="pb-enabled">
            <Switch checked={meta.enabled} onChange={(enabled) => setMeta((m) => ({ ...m, enabled }))} label={meta.enabled ? 'Enabled' : 'Disabled'} />
            <span>{meta.enabled ? 'Enabled' : 'Disabled'}</span>
          </label>

          <button className="btn" onClick={validateNow} disabled={issuesLoading}>
            {issuesLoading ? <Loader2 size={14} className="pb-spin" /> : <ShieldCheck size={14} />} Validate
            {errorCount > 0 && <span className="pb-count err">{errorCount}</span>}
          </button>
          <button className="btn" onClick={() => void save()} disabled={!dirty || saving} title="Save (⌘S)">
            {saving ? <Loader2 size={14} className="pb-spin" /> : <Save size={14} />} Save
          </button>
          <button className="btn primary" onClick={() => void run()} disabled={running || saving || !hasNodes} title={dirty ? 'Saves, then runs the pipeline' : 'Run the pipeline now'}>
            {running ? <Loader2 size={14} className="pb-spin" /> : <Play size={14} />} {running ? 'Running…' : 'Run'}
          </button>
        </header>

        <div className="pb-main">
          <Palette onAdd={(k) => addNode(k)} />

          <div className="pb-center">
            <div
              className="pb-canvas"
              ref={canvasRef}
              tabIndex={-1}
              onKeyDown={onCanvasKeyDown}
              onPointerDownCapture={() => {
                // the pane itself is not focusable; keep keyboard focus in the canvas while working in it
                const el = canvasRef.current;
                if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes(DND_TYPE)) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                }
              }}
              onDrop={onDrop}
            >
              <ReactFlow<FlowNode, FlowEdge>
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                isValidConnection={isValidConnection}
                colorMode="light"
                fitView
                fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
                minZoom={0.2}
                maxZoom={1.75}
                deleteKeyCode={null}
                multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
                selectionKeyCode="Shift"
                defaultEdgeOptions={{ type: 'default' }}
                connectionRadius={28}
              >
                <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="#b9c4d3" />
                <Controls showInteractive={false} position="bottom-left" />
                <MiniMap
                  pannable
                  zoomable
                  position="bottom-right"
                  className="pb-minimap"
                  style={{ width: 150, height: 96 }}
                  nodeColor={(n) => GROUP_COLOR[KIND_META[(n as FlowNode).data.kind].group]}
                  nodeStrokeWidth={0}
                  nodeBorderRadius={6}
                  maskColor="rgba(226, 232, 240, 0.7)"
                />
                <Panel position="top-right">
                  <button className="btn sm" onClick={autoLayout} disabled={!hasNodes} title="Arrange steps left to right">
                    <LayoutGrid size={13} /> Auto-layout
                  </button>
                </Panel>
              </ReactFlow>
              {!hasNodes && (
                <div className="pb-canvas-empty">
                  <h3>Start with a source</h3>
                  <p>Drag a Source from the palette onto the canvas, add transform steps, and finish with a Destination.</p>
                  <button className="btn primary" onClick={() => addNode('source')}>
                    Add a source
                  </button>
                </div>
              )}
            </div>

            <Drawer
              open={drawerOpen}
              onOpen={setDrawerOpen}
              tab={drawerTab}
              onTab={setDrawerTab}
              selected={selected}
              inputs={inputs}
              previews={previews}
              loading={previewLoading}
              error={previewError}
              hasNodes={hasNodes}
              onRefresh={() => void runPreview(selectedId)}
              nodes={nodes}
              runs={runs}
              runsError={runsError}
              onReloadRuns={() => void loadRuns()}
              issues={issues}
              issuesError={issuesError}
              issuesLoading={issuesLoading}
              onSelectNode={selectNode}
            />
          </div>

          {selected ? (
            <Inspector
              key={selected.id}
              node={selected}
              issues={issuesByNode[selected.id] ?? []}
              refs={refs}
              fields={fields}
              leftFields={leftFields}
              rightFields={rightFields}
              inputCount={inputs.length}
              onLabel={(label) => patchData(selected.id, { label })}
              onConfig={(config: NodeConfigMap[NodeKind]) => patchData(selected.id, { config })}
              onDelete={() => void rf.deleteElements({ nodes: [{ id: selected.id }] })}
            />
          ) : (
            <aside className="pb-inspector" aria-label="Pipeline settings">
              <header className="pb-insp-head">
                <div className="pb-insp-title">
                  <span className="eyebrow">Pipeline</span>
                  <strong>{selectedNodes.length > 1 ? `${selectedNodes.length} steps selected` : 'Settings'}</strong>
                </div>
              </header>
              <div className="pb-insp-body">
                {selectedNodes.length > 1 ? (
                  <>
                    <p className="pb-hint">Select a single step to edit it. Drag to move the selection together, or remove it.</p>
                    <button className="btn danger" onClick={() => void rf.deleteElements({ nodes: selectedNodes.map((n) => ({ id: n.id })) })}>
                      Delete {selectedNodes.length} steps
                    </button>
                  </>
                ) : (
                  <>
                    <div className="field">
                      <label htmlFor="pb-desc">Description</label>
                      <textarea
                        id="pb-desc"
                        className="textarea"
                        placeholder="What does this pipeline produce, and for whom?"
                        value={meta.description}
                        onChange={(e) => setMeta((m) => ({ ...m, description: e.target.value }))}
                      />
                    </div>
                    <dl className="pb-facts">
                      <div>
                        <dt>Sources</dt>
                        <dd>{counts.sources}</dd>
                      </div>
                      <div>
                        <dt>Transforms</dt>
                        <dd>{nodes.length - counts.sources - counts.dests}</dd>
                      </div>
                      <div>
                        <dt>Destinations</dt>
                        <dd>{counts.dests}</dd>
                      </div>
                      <div>
                        <dt>Connections</dt>
                        <dd>{edges.length}</dd>
                      </div>
                    </dl>
                    <p className="pb-hint">Select a step on the canvas to configure it. Its incoming and outgoing rows show in the data preview below.</p>
                    {refsError && <div className="banner error">{refsError}</div>}
                  </>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </BuilderContext.Provider>
  );
}

export default function PipelineBuilderPage() {
  const { id } = useParams<{ id: string }>();
  if (!id) return <div className="page-loading">No pipeline selected.</div>;
  return (
    <ReactFlowProvider key={id}>
      <Builder id={id} />
    </ReactFlowProvider>
  );
}

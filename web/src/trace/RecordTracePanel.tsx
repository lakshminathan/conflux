import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import type { DataModel, Lineage, RecordTrace } from '@conflux/shared';
import { ApiError, api } from '../api.ts';
import { ConnectorIcon } from '../components/ConnectorIcon.tsx';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { relativeTime } from '../components/format.ts';
import { errorMessage, useAsync } from '../components/useAsync.ts';
import { SeverityBadge, recordKeyOf } from '../quality/meta.tsx';

function show(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function LineageBlock({ lineage }: { lineage: Lineage }) {
  return (
    <div className="tr-rec-lineage">
      <div className="tr-rec-lineage-head">
        <Link to={`/traceability/${encodeURIComponent(lineage.pipelineId)}`} className="tr-link">
          {lineage.pipelineName}
        </Link>
        <span className="faint mono" title="Run that last wrote through this path">
          run {lineage.runId.slice(0, 8)}
        </span>
      </div>
      <div className="tr-chips">
        {lineage.sources.map((s) => (
          <span key={s.nodeId} className="tr-chip blue" title={`${s.kind} connection, source step "${s.nodeLabel}"`}>
            <ConnectorIcon kind={s.kind} size={12} /> {s.connectionName}
          </span>
        ))}
        {lineage.sources.length === 0 && <span className="faint">No contributing source recorded</span>}
      </div>
      <ol className="tr-rec-steps" aria-label="Steps the record passed through">
        {lineage.steps.map((s) => (
          <li key={s.nodeId} className={`tr-chip ${s.kind === 'source' ? 'blue' : s.kind === 'destination' ? 'teal' : 'violet'}`}>
            {s.label}
          </li>
        ))}
      </ol>
    </div>
  );
}

function HistoryItem({ entry, now, initiallyOpen }: { entry: RecordTrace['history'][number]; now: number; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const fields = Object.keys(entry.changes);
  const bodyId = useId();
  return (
    <li className="tr-hist-item">
      <button type="button" className="tr-hist-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <span title={entry.at}>{relativeTime(entry.at, now) || entry.at}</span>
        <span className="muted">
          {fields.length} {fields.length === 1 ? 'field' : 'fields'} changed
        </span>
        <span className="faint tr-hist-by">by {entry.lineage.pipelineName}</span>
      </button>
      {open && (
        <div id={bodyId} className="tr-hist-body">
          {fields.length === 0 ? (
            <p className="faint">Written with no field-level change.</p>
          ) : (
            <table className="table tr-hist-table">
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                </tr>
              </thead>
              <tbody>
                {fields.map((f) => {
                  const c = entry.changes[f];
                  return (
                    <tr key={f}>
                      <td className="mono">{f}</td>
                      <td className="mono muted" title={show(c.from)}>
                        {c.from === undefined ? <span className="faint">(not set)</span> : show(c.from)}
                      </td>
                      <td className="mono" title={show(c.to)}>
                        {show(c.to)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="faint tr-hist-meta">
            {new Date(entry.at).toLocaleString()} · run <span className="mono">{entry.lineage.runId.slice(0, 8)}</span> · sources:{' '}
            {entry.lineage.sources.map((s) => s.connectionName).join(', ') || 'none recorded'}
          </p>
        </div>
      )}
    </li>
  );
}

export interface RecordTracePanelProps {
  /** Models offered in the picker (the integration's destinations, plus one preselected from the URL). */
  models: DataModel[];
  modelId: string;
  recordKey: string;
  /** Called when the user looks a record up, so the page can keep it in the URL. */
  onLookup: (modelId: string, key: string) => void;
  /** Bumped by the page on live events so an open trace stays current. */
  version: number;
  now: number;
}

export function RecordTracePanel({ models, modelId, recordKey, onLookup, version, now }: RecordTracePanelProps) {
  const [model, setModel] = useState(modelId);
  const [key, setKey] = useState(recordKey);
  useEffect(() => setModel(modelId), [modelId]);
  useEffect(() => setKey(recordKey), [recordKey]);
  const modelSelectId = useId();
  const keyInputId = useId();

  const current = models.find((m) => m.id === model);
  const samples = useAsync(async () => {
    if (!current) return [] as string[];
    const page = await api.records(current.id, { limit: 6 });
    const keys: string[] = [];
    for (const row of page.rows) {
      const k = recordKeyOf(current, row);
      if (k !== undefined && !keys.includes(k)) keys.push(k);
    }
    return keys;
  }, [current?.id]);

  const [trace, setTrace] = useState<{ loading: boolean; data?: RecordTrace; error?: string; notFound?: boolean }>({ loading: false });
  const lastLookup = useRef('');
  useEffect(() => {
    if (!modelId || !recordKey) {
      lastLookup.current = '';
      setTrace({ loading: false });
      return;
    }
    let live = true;
    // A live refresh of the same record (only `version` moved) keeps "No such record" or the error on screen
    // until the new answer is in; clearing them first made them blink on every server event.
    const lookup = `${modelId}\u0000${recordKey}`;
    const sameRecord = lastLookup.current === lookup;
    lastLookup.current = lookup;
    setTrace((t) => (sameRecord ? { ...t, loading: true } : { ...t, loading: true, error: undefined, notFound: false }));
    api
      .traceRecord(modelId, recordKey)
      .then((data) => live && setTrace({ loading: false, data }))
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setTrace({ loading: false, notFound: true });
        else setTrace({ loading: false, error: errorMessage(e) });
      });
    return () => {
      live = false;
    };
  }, [modelId, recordKey, version]);

  const history = useMemo(() => (trace.data ? [...trace.data.history].reverse() : []), [trace.data]);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setShowAll(false), [modelId, recordKey]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (model && key.trim()) onLookup(model, key.trim());
  }

  const data = trace.data && trace.data.modelId === modelId && trace.data.recordKey === recordKey ? trace.data : undefined;
  const modelOfTrace = models.find((m) => m.id === modelId);
  const fieldNames = data ? [...new Set([...(modelOfTrace?.fields.map((f) => f.name) ?? []), ...Object.keys(data.record)])] : [];

  return (
    <div className="tr-rec">
      <form className="tr-rec-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor={modelSelectId}>Destination model</label>
          <select id={modelSelectId} className="select" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.length === 0 && <option value="">No destination model</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field tr-rec-key">
          <label htmlFor={keyInputId}>
            Record key{current ? <span className="faint"> ({current.primaryKey.join(' | ')})</span> : null}
          </label>
          <input
            id={keyInputId}
            className="input mono"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Type or paste a record key"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <button type="submit" className="btn primary" disabled={!model || !key.trim()}>
          <Search size={14} aria-hidden="true" /> Trace record
        </button>
      </form>

      <div className="tr-rec-samples">
        <span className="faint">Sample keys:</span>
        {samples.loading && !samples.data && <span className="faint">loading…</span>}
        {samples.error && <span className="faint">could not load samples ({samples.error})</span>}
        {samples.data && samples.data.length === 0 && <span className="faint">this model has no records yet</span>}
        {samples.data?.map((k) => (
          <button
            key={k}
            type="button"
            className="tr-chip tr-chip-btn mono"
            onClick={() => {
              setKey(k);
              if (model) onLookup(model, k);
            }}
          >
            {k}
          </button>
        ))}
      </div>

      {trace.loading && !data && !trace.notFound && !trace.error && <Loading label="Tracing record…" />}
      {trace.error && <ErrorBanner message={trace.error} />}
      {trace.notFound && (
        <div className="empty" role="status">
          <h3>No such record</h3>
          <p>
            <span className="mono">{recordKey}</span> is not a key in {modelOfTrace?.name ?? 'this model'}. Keys are case-sensitive.
          </p>
        </div>
      )}
      {!modelId || !recordKey ? (
        <p className="muted tr-rec-hint">Pick a model and a key to see where one record came from, how it changed and whether it breaks any check.</p>
      ) : null}

      {data && (
        <div className="tr-rec-result" aria-live="polite">
          <div className="tr-rec-title">
            <h3 className="mono">{data.recordKey}</h3>
            <span className="muted" title={data.updatedAt}>
              last written {relativeTime(data.updatedAt, now) || data.updatedAt}
            </span>
          </div>

          {data.violations.length > 0 ? (
            <ul className="tr-viol" aria-label="Check violations">
              {data.violations.map((v) => (
                <li key={v.checkId}>
                  <SeverityBadge severity={v.severity} />
                  <Link to="/alerts?tab=checks" className="tr-link">
                    {v.checkName}
                  </Link>
                  <span className="muted">{v.message}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tr-ok">This record passes every row-level check on its model.</p>
          )}

          <div className="tr-rec-cols">
            <section aria-label="Current values">
              <h4 className="eyebrow">Current values</h4>
              <dl className="tr-kv">
                {fieldNames.map((f) => (
                  <div key={f}>
                    <dt className="mono">{f}</dt>
                    <dd className="mono" title={show(data.record[f])}>
                      {show(data.record[f])}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
            <div className="tr-rec-side">
              <section aria-label="Produced by">
                <h4 className="eyebrow">Produced by</h4>
                {data.lineage.length === 0 ? (
                  <p className="faint">No lineage was recorded for this record.</p>
                ) : (
                  data.lineage.map((l) => <LineageBlock key={`${l.pipelineId}:${l.runId}`} lineage={l} />)
                )}
              </section>
              <section aria-label="Change history">
                <h4 className="eyebrow">Change history · newest first</h4>
                {history.length === 0 ? (
                  <p className="faint">No change events stored.</p>
                ) : (
                  <>
                    <ul className="tr-hist">
                      {(showAll ? history : history.slice(0, 8)).map((h, i) => (
                        <HistoryItem key={h.id} entry={h} now={now} initiallyOpen={i === 0} />
                      ))}
                    </ul>
                    {history.length > 8 && (
                      <button type="button" className="btn sm ghost" onClick={() => setShowAll((s) => !s)}>
                        {showAll ? 'Show fewer' : `Show all ${history.length} changes`}
                      </button>
                    )}
                  </>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

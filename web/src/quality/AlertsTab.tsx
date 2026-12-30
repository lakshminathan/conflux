import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, CheckCheck } from 'lucide-react';
import type { Alert, Severity } from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { relativeTime, useNow } from '../components/format.ts';
import { errorMessage, useAsync, useDebouncedCallback } from '../components/useAsync.ts';
import { KIND_META, SEVERITIES, SEVERITY_META, SeverityBadge, alertTargetHref, alertTargetKind, recordTraceHref } from './meta.tsx';

type StatusFilter = 'active' | 'resolved' | 'all';
type SeverityFilter = Severity | 'all';

function matches(a: Alert, status: StatusFilter): boolean {
  if (status === 'all') return true;
  if (status === 'resolved') return a.status === 'resolved';
  return a.status !== 'resolved';
}

const STATUS_ORDER: Record<Alert['status'], number> = { open: 0, acknowledged: 1, resolved: 2 };

/** True when `a` describes a later state of the same alert than `b`: an alert only moves open → acknowledged → resolved, and only gains occurrences. */
function isLater(a: Alert, b: Alert): boolean {
  if (a.status !== b.status) return STATUS_ORDER[a.status] > STATUS_ORDER[b.status];
  return a.occurrences > b.occurrences;
}

function byNewest(a: Alert, b: Alert): number {
  return Date.parse(b.openedAt) - Date.parse(a.openedAt);
}

export function AlertsTab({ onOpenChecks }: { onOpenChecks: () => void }) {
  const now = useNow();
  const [status, setStatus] = useState<StatusFilter>('active');
  const [severity, setSeverity] = useState<SeverityFilter>('all');
  const [alerts, setAlerts] = useState<Alert[] | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  /** Alerts with a request in flight: live events for them wait, so they cannot fight the optimistic state. */
  const pending = useRef(new Set<string>());
  /** The latest event that waited, per alert; applied when the request settles. */
  const held = useRef(new Map<string, Alert>());
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const seq = useRef(0);
  const summary = useAsync(() => api.alertSummary(), []);
  const reloadSummary = useDebouncedCallback(() => void summary.reload(), 400);
  const statusRef = useRef(status);
  statusRef.current = status;
  const statusId = useId();
  const severityId = useId();

  function load() {
    const id = ++seq.current;
    setLoading(true);
    api
      .alerts(status === 'all' ? undefined : status)
      .then((list) => {
        if (seq.current !== id) return;
        setAlerts([...list].sort(byNewest));
        setError(undefined);
      })
      .catch((e) => seq.current === id && setError(errorMessage(e)))
      .finally(() => seq.current === id && setLoading(false));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [status]);

  function upsert(alert: Alert) {
    setAlerts((list) => {
      if (!list) return list;
      const rest = list.filter((a) => a.id !== alert.id);
      return matches(alert, statusRef.current) ? [...rest, alert].sort(byNewest) : rest;
    });
  }

  useServerEvents((e) => {
    if (e.type === 'hello') {
      // Sent on every (re)connect of the stream. Alerts that opened or resolved while it was down produced no
      // event here, so the list and the tiles are read again.
      load();
      reloadSummary();
      return;
    }
    if (e.type !== 'alert') return;
    reloadSummary();
    if (pending.current.has(e.alert.id)) held.current.set(e.alert.id, e.alert);
    else upsert(e.alert);
  });

  async function act(alert: Alert, action: 'acknowledge' | 'resolve') {
    if (pending.current.has(alert.id)) return;
    pending.current.add(alert.id);
    setBusy((b) => ({ ...b, [alert.id]: true }));
    setActionError(undefined);
    const at = new Date().toISOString();
    // optimistic: show the outcome immediately, put the original back if the server refuses
    upsert(action === 'acknowledge' ? { ...alert, status: 'acknowledged', acknowledgedAt: at } : { ...alert, status: 'resolved', resolvedAt: at });
    try {
      const saved = action === 'acknowledge' ? await api.acknowledgeAlert(alert.id) : await api.resolveAlert(alert.id);
      // An event that arrived meanwhile may describe a later state than the response (it resolved by itself, say).
      const waited = held.current.get(alert.id);
      upsert(waited && isLater(waited, saved) ? waited : saved);
    } catch (e) {
      // Put back what the server last said about it, not the copy from before the click, which may be out of date;
      // then read the list again in case the refusal itself means this view was stale.
      const back = held.current.get(alert.id) ?? alert;
      setAlerts((list) => {
        if (!list) return list;
        const rest = list.filter((a) => a.id !== alert.id);
        return matches(back, statusRef.current) ? [...rest, back].sort(byNewest) : rest;
      });
      setActionError(`Could not ${action} “${alert.checkName}”: ${errorMessage(e)}`);
      load();
    } finally {
      pending.current.delete(alert.id);
      held.current.delete(alert.id);
      setBusy((b) => {
        const next = { ...b };
        delete next[alert.id];
        return next;
      });
      reloadSummary();
    }
  }

  const shown = useMemo(() => (alerts ?? []).filter((a) => severity === 'all' || a.severity === severity), [alerts, severity]);
  const s = summary.data;

  return (
    <div className="ql-tab">
      <div className="ql-summary" role="group" aria-label="Alert summary">
        <div className={s && s.open > 0 ? 'ql-tile hot' : 'ql-tile'}>
          <span className="ql-tile-n">{s ? s.open : '–'}</span>
          <span className="ql-tile-l">Open</span>
        </div>
        <div className="ql-tile">
          <span className="ql-tile-n">{s ? s.acknowledged : '–'}</span>
          <span className="ql-tile-l">Acknowledged</span>
        </div>
        {SEVERITIES.map((sev) => (
          <div key={sev} className={`ql-tile sev-${sev}`}>
            <span className="ql-tile-n">{s ? (s.bySeverity?.[sev] ?? 0) : '–'}</span>
            <span className="ql-tile-l">{SEVERITY_META[sev].label} · active</span>
          </div>
        ))}
      </div>
      {summary.error && <ErrorBanner message={`Summary unavailable: ${summary.error}`} onRetry={() => void summary.reload()} />}

      <div className="ql-toolbar">
        <div className="field ql-inline">
          <label htmlFor={statusId}>Status</label>
          <select id={statusId} className="select" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
            <option value="active">Active (open + acknowledged)</option>
            <option value="resolved">Resolved</option>
            <option value="all">All</option>
          </select>
        </div>
        <div className="field ql-inline">
          <label htmlFor={severityId}>Severity</label>
          <select id={severityId} className="select" value={severity} onChange={(e) => setSeverity(e.target.value as SeverityFilter)}>
            <option value="all">Any severity</option>
            {SEVERITIES.map((sev) => (
              <option key={sev} value={sev}>
                {SEVERITY_META[sev].label}
              </option>
            ))}
          </select>
        </div>
        <span className="spacer" />
        <span className="faint" aria-live="polite">
          {alerts ? `${shown.length} ${shown.length === 1 ? 'alert' : 'alerts'}` : ''}
        </span>
      </div>

      {actionError && <ErrorBanner message={actionError} />}
      {error && <ErrorBanner message={error} onRetry={load} />}
      {loading && !alerts && <Loading label="Loading alerts…" />}

      {alerts && shown.length === 0 && !error && (
        <div className="empty" role="status">
          {status === 'active' && severity === 'all' ? (
            <>
              <h3>Nothing is wrong right now</h3>
              <p>No check is currently failing. Alerts open here when one does, and close again when it passes.</p>
              <div className="cx-empty-action">
                <button type="button" className="btn" onClick={onOpenChecks}>
                  Review the checks
                </button>
              </div>
            </>
          ) : (
            <>
              <h3>No alerts match these filters</h3>
              <p>Try another status or severity.</p>
            </>
          )}
        </div>
      )}

      {shown.length > 0 && (
        <ul className="ql-alerts">
          {shown.map((a) => {
            const href = alertTargetHref(a.target);
            const working = busy[a.id] === true;
            return (
              <li key={a.id} className={`ql-alert sev-${a.severity}${a.status === 'resolved' ? ' resolved' : ''}`}>
                <div className="ql-alert-main">
                  <div className="ql-alert-top">
                    <SeverityBadge severity={a.severity} />
                    <h3>{a.checkName}</h3>
                    <span className="badge">{KIND_META[a.kind]?.label ?? a.kind}</span>
                    {a.status === 'acknowledged' && <span className="badge blue">Acknowledged</span>}
                    {a.status === 'resolved' && <span className="badge green">Resolved</span>}
                  </div>
                  <p className="ql-alert-msg">{a.message}</p>
                  <div className="ql-alert-meta">
                    <span>
                      {alertTargetKind(a.target)}:{' '}
                      {href ? (
                        <Link to={href} className="ql-link">
                          {a.target.name}
                        </Link>
                      ) : (
                        <strong>{a.target.name}</strong>
                      )}
                    </span>
                    {a.target.pipelineId && (
                      <Link to={`/traceability/${encodeURIComponent(a.target.pipelineId)}`} className="ql-link">
                        View trace
                      </Link>
                    )}
                    <span title={new Date(a.openedAt).toLocaleString()}>opened {relativeTime(a.openedAt, now)}</span>
                    <span title={new Date(a.lastSeenAt).toLocaleString()}>last seen {relativeTime(a.lastSeenAt, now)}</span>
                    {a.resolvedAt && <span title={new Date(a.resolvedAt).toLocaleString()}>resolved {relativeTime(a.resolvedAt, now)}</span>}
                    <span>
                      {a.occurrences} {a.occurrences === 1 ? 'occurrence' : 'occurrences'}
                    </span>
                    {a.violations > 0 && (
                      <span>
                        {a.violations} {a.violations === 1 ? 'violation' : 'violations'}
                      </span>
                    )}
                  </div>
                  {a.target.modelId && a.sampleKeys && a.sampleKeys.length > 0 && (
                    <div className="ql-keys">
                      <span className="faint">Offending records:</span>
                      {[...new Set(a.sampleKeys)].map((k) => (
                        <Link key={k} to={recordTraceHref(a.target.modelId!, k)} className="ql-key mono" title="Trace this record">
                          {k}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
                {a.status !== 'resolved' && (
                  <div className="ql-alert-actions">
                    {a.status === 'open' && (
                      <button type="button" className="btn sm" disabled={working} onClick={() => void act(a, 'acknowledge')} aria-label={`Acknowledge ${a.checkName}`}>
                        <Check size={13} aria-hidden="true" /> Acknowledge
                      </button>
                    )}
                    <button type="button" className="btn sm" disabled={working} onClick={() => void act(a, 'resolve')} aria-label={`Resolve ${a.checkName}`} title="Close it by hand; it reopens if the check still fails later">
                      <CheckCheck size={13} aria-hidden="true" /> Resolve
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Play, Plus, Trash2 } from 'lucide-react';
import type { Check, CheckDraft, CheckResult } from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { relativeTime, useNow } from '../components/format.ts';
import { errorMessage, useAsync, useDebouncedCallback } from '../components/useAsync.ts';
import { CheckEditor } from './CheckEditor.tsx';
import { KIND_META, ResultBadge, SeverityBadge, describeSpec, specTarget, type Names } from './meta.tsx';

function toDraft(c: Check, patch: Partial<CheckDraft> = {}): CheckDraft {
  return { name: c.name, description: c.description, severity: c.severity, enabled: c.enabled, spec: c.spec, ...patch };
}

/** The worst outcome of a fanned-out run, for the one-line summary under the row. */
function summarise(results: CheckResult[]): { status: CheckResult['status'] | 'none'; text: string } {
  if (results.length === 0) return { status: 'none', text: 'Nothing to evaluate yet.' };
  const worst = results.find((r) => r.status === 'fail') ?? results.find((r) => r.status === 'error') ?? results[0];
  const failed = results.filter((r) => r.status !== 'pass').length;
  return { status: worst.status, text: results.length > 1 ? `${failed} of ${results.length} targets not passing. ${worst.message}` : worst.message };
}

/** How long the "Run now" outcome stays under a row at most. */
const RAN_NOTE_MS = 60_000;

export function ChecksTab() {
  const now = useNow();
  const checks = useAsync(() => api.checks(), []);
  const lookups = useAsync(async () => {
    const [models, pipelines, connections] = await Promise.all([api.models(), api.pipelines(), api.connections()]);
    return { models, pipelines, connections };
  }, []);
  const [editing, setEditing] = useState<{ check?: Check } | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [running, setRunning] = useState<Record<string, boolean>>({});
  /** The outcome of the last "Run now" per check, kept only while it is still the newest thing known about the check. */
  const [ran, setRan] = useState<Record<string, { results: CheckResult[]; at: number; shownAt: number; checkUpdatedAt: string }>>({});
  const [override, setOverride] = useState<Record<string, boolean>>({});

  // results change as pipelines run and alerts open or resolve
  const refresh = useDebouncedCallback(() => void checks.reload(), 1500);
  useServerEvents((e) => {
    if (e.type === 'alert' || e.type === 'run') refresh();
  });

  const names = useMemo<Names>(
    () => ({
      models: new Map((lookups.data?.models ?? []).map((m) => [m.id, m.name])),
      pipelines: new Map((lookups.data?.pipelines ?? []).map((p) => [p.id, p.name])),
      connections: new Map((lookups.data?.connections ?? []).map((c) => [c.id, c.name])),
    }),
    [lookups.data],
  );

  async function toggle(c: Check, enabled: boolean) {
    setError(undefined);
    setOverride((o) => ({ ...o, [c.id]: enabled }));
    try {
      await api.updateCheck(c.id, toDraft(c, { enabled }));
      await checks.reload();
    } catch (e) {
      setError(`Could not ${enabled ? 'enable' : 'disable'} “${c.name}”: ${errorMessage(e)}`);
    } finally {
      setOverride((o) => {
        const next = { ...o };
        delete next[c.id];
        return next;
      });
    }
  }

  async function runNow(c: Check) {
    setError(undefined);
    setRunning((r) => ({ ...r, [c.id]: true }));
    try {
      const results = await api.runCheck(c.id);
      // `at` is the newest evaluation time in the answer (server clock): a later evaluation retires the note.
      const times = results.map((r) => Date.parse(r.evaluatedAt)).filter((t) => !Number.isNaN(t));
      setRan((r) => ({ ...r, [c.id]: { results, at: times.length ? Math.max(...times) : 0, shownAt: Date.now(), checkUpdatedAt: c.updatedAt } }));
      await checks.reload();
    } catch (e) {
      setError(`Could not run “${c.name}”: ${errorMessage(e)}`);
    } finally {
      setRunning((r) => {
        const next = { ...r };
        delete next[c.id];
        return next;
      });
    }
  }

  async function remove(c: Check) {
    setError(undefined);
    await api.deleteCheck(c.id);
    await checks.reload();
  }

  const list = checks.data;
  const canCreate = lookups.data !== undefined;

  return (
    <div className="ql-tab">
      <div className="ql-toolbar">
        <div>
          <h2>What is right and what is wrong</h2>
          <p className="muted">Each check states what right looks like. When it is violated an alert opens; when it passes again the alert resolves.</p>
        </div>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => setEditing({})} disabled={!canCreate} title={canCreate ? undefined : 'Loading models, pipelines and connections…'}>
          <Plus size={15} aria-hidden="true" /> New check
        </button>
      </div>

      {error && <ErrorBanner message={error} />}
      {checks.error && <ErrorBanner message={checks.error} onRetry={() => void checks.reload()} />}
      {lookups.error && <ErrorBanner message={`Models, pipelines or connections could not be loaded: ${lookups.error}`} onRetry={() => void lookups.reload()} />}
      {checks.loading && !list && <Loading label="Loading checks…" />}

      {list && list.length === 0 && (
        <div className="empty">
          <h3>No checks yet</h3>
          <p>Without checks nothing can be wrong, so no alert will ever open. Start with a run-failure check for all pipelines.</p>
          <div className="cx-empty-action">
            <button type="button" className="btn primary" onClick={() => setEditing({})} disabled={!canCreate}>
              <Plus size={15} aria-hidden="true" /> New check
            </button>
          </div>
        </div>
      )}

      {list && list.length > 0 && (
        <div className="table-wrap">
          <table className="table ql-checks-table">
            <thead>
              <tr>
                <th scope="col">On</th>
                <th scope="col">Check</th>
                <th scope="col">Kind</th>
                <th scope="col">Target</th>
                <th scope="col">Severity</th>
                <th scope="col">Last result</th>
                <th scope="col">
                  <span className="ql-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => {
                const enabled = override[c.id] ?? c.enabled;
                const target = specTarget(c.spec, names);
                const last = c.lastResult;
                const manual = ran[c.id];
                // Shown only until something newer is known: the check was edited or toggled, or it has been evaluated since.
                // A minute is the upper limit either way, so the note can never sit under a result it contradicts.
                const superseded =
                  manual !== undefined &&
                  (manual.checkUpdatedAt !== c.updatedAt || (last !== undefined && Date.parse(last.evaluatedAt) > manual.at) || now - manual.shownAt > RAN_NOTE_MS);
                const sum = manual && !superseded ? summarise(manual.results) : undefined;
                return (
                  <tr key={c.id} className={enabled ? undefined : 'ql-off'}>
                    <td>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={`${c.name} enabled`}
                        className={enabled ? 'ql-switch on' : 'ql-switch'}
                        disabled={c.id in override}
                        onClick={() => void toggle(c, !enabled)}
                      >
                        <span />
                      </button>
                    </td>
                    <td className="ql-check-name">
                      <strong>{c.name}</strong>
                      <span className="muted ql-check-spec">Right when: {describeSpec(c.spec)}</span>
                      {c.description && <span className="faint ql-check-spec">{c.description}</span>}
                    </td>
                    <td>
                      <span className="badge" title={KIND_META[c.spec.kind].guards}>
                        {KIND_META[c.spec.kind].label}
                      </span>
                    </td>
                    <td>
                      {target.href ? (
                        <Link to={target.href} className="ql-link">
                          {target.text}
                        </Link>
                      ) : (
                        target.text
                      )}
                    </td>
                    <td>
                      <SeverityBadge severity={c.severity} />
                    </td>
                    <td className="ql-last">
                      {running[c.id] ? (
                        <span className="muted">Running…</span>
                      ) : last ? (
                        <>
                          <span className="ql-last-top">
                            <ResultBadge status={last.status} />
                            <span className="faint" title={new Date(last.evaluatedAt).toLocaleString()}>
                              {relativeTime(last.evaluatedAt, now)}
                            </span>
                          </span>
                          <span className="ql-last-msg" title={last.message}>
                            {last.message}
                          </span>
                        </>
                      ) : (
                        <span className="faint">Not evaluated yet</span>
                      )}
                      {sum && !running[c.id] && (
                        <span className="ql-last-msg faint" role="status">
                          Run now: {sum.status === 'none' ? sum.text : `${sum.status} — ${sum.text}`}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="ql-row-actions">
                        <button type="button" className="btn sm" disabled={running[c.id] === true} onClick={() => void runNow(c)} aria-label={`Run ${c.name} now`}>
                          <Play size={13} aria-hidden="true" /> Run now
                        </button>
                        <button type="button" className="btn sm icon" onClick={() => setEditing({ check: c })} aria-label={`Edit ${c.name}`} title="Edit" disabled={!canCreate}>
                          <Pencil size={13} />
                        </button>
                        <ConfirmButton
                          className="btn sm icon danger"
                          confirmLabel="Delete"
                          prompt="Delete check? Its open alerts resolve."
                          onConfirm={() => remove(c)}
                          onError={(m) => setError(`Could not delete “${c.name}”: ${m}`)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span className="ql-sr">Delete {c.name}</span>
                        </ConfirmButton>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && lookups.data && (
        <CheckEditor
          check={editing.check}
          models={lookups.data.models}
          pipelines={lookups.data.pipelines}
          connections={lookups.data.connections}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            void checks.reload();
          }}
        />
      )}
    </div>
  );
}

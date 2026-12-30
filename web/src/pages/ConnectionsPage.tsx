import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { List, Plus, Waypoints } from 'lucide-react';
import type { Connection, ConnectorSpec } from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { ConnectorBadge } from '../components/ConnectorIcon.tsx';
import { EmptyState, ErrorBanner } from '../components/Feedback.tsx';
import { formatNumber, useNow } from '../components/format.ts';
import { Modal } from '../components/Modal.tsx';
import { useAsync, useDebouncedCallback } from '../components/useAsync.ts';
import { ConnectionEditor, ConnectorPicker, TestBadge } from '../flow/ConnectionEditor.tsx';
import { FlowMap, FlowSkeleton } from '../flow/FlowMap.tsx';
import { buildFlowView, defaultFocus, type SystemView } from '../flow/model.ts';
import '../flow/flow.css';
import './ConnectionsPage.css';

type Dialog = { step: 'pick' } | { step: 'edit'; spec: ConnectorSpec; connection?: Connection; fromPicker: boolean };

export default function ConnectionsPage() {
  const specs = useAsync(() => api.connectors(), []);
  const connections = useAsync(() => api.connections(), []);
  const models = useAsync(() => api.models(), []);
  const traces = useAsync(() => api.traceIntegrations(), []);
  const [dialog, setDialog] = useState<Dialog>();
  const [pageError, setPageError] = useState<string>();
  const [picked, setPicked] = useState<string>();
  const [params, setParams] = useSearchParams();
  const mode: 'map' | 'list' = params.get('view') === 'list' ? 'list' : 'map';
  const now = useNow();

  // The default focus is chosen once per set of integrations, so live row counts do not move it around.
  const integrations = traces.data;
  const idsKey = (integrations ?? []).map((i) => i.id).join('|');
  const fallback = useRef<{ key: string; id: string | undefined }>({ key: '', id: undefined });
  if (integrations && fallback.current.key !== idsKey) fallback.current = { key: idsKey, id: defaultFocus(integrations) };
  const focusId = picked && integrations?.some((i) => i.id === picked) ? picked : fallback.current.id;

  const detail = useAsync(() => (focusId ? api.traceIntegration(focusId) : Promise.resolve(undefined)), [focusId]);

  const refreshFlow = useDebouncedCallback(() => {
    void traces.reload();
    void models.reload();
    void detail.reload();
  }, 700);
  const refreshAll = useDebouncedCallback(() => {
    void connections.reload();
    void traces.reload();
    void models.reload();
    void detail.reload();
  }, 250);
  useServerEvents((e) => {
    if (e.type === 'run' || e.type === 'records' || e.type === 'alert') refreshFlow();
  });
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshAll();
    };
    window.addEventListener('focus', refreshAll);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', refreshAll);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshAll]);

  const view = useMemo(
    () => (connections.data ? buildFlowView(connections.data, specs.data ?? [], models.data ?? [], traces.data ?? []) : undefined),
    [connections.data, specs.data, models.data, traces.data],
  );

  const firstLoad =
    (!connections.data && connections.loading) || (!specs.data && specs.loading) || (!models.data && models.loading) || (!traces.data && traces.loading);
  const coreError = connections.error ?? specs.error;
  const flowError = traces.error ?? models.error;
  const reloadEverything = () => {
    void specs.reload();
    void connections.reload();
    void models.reload();
    void traces.reload();
    void detail.reload();
  };

  function open(connection: Connection) {
    const spec = specs.data?.find((s) => s.kind === connection.kind);
    if (!spec) {
      setPageError(`"${connection.name}" uses connector type "${connection.kind}", which this server does not provide.`);
      return;
    }
    setPageError(undefined);
    setDialog({ step: 'edit', spec, connection, fromPicker: false });
  }

  function setMode(next: 'map' | 'list') {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === 'list') p.set('view', 'list');
        else p.delete('view');
        return p;
      },
      { replace: true },
    );
  }

  const newButton = (
    <button type="button" className="btn primary" disabled={!specs.data} onClick={() => setDialog({ step: 'pick' })}>
      <Plus size={16} /> New connection
    </button>
  );
  const totals = view?.totals;

  return (
    <div className="page fl-page">
      <div className="page-head">
        <div>
          <h1>Connections &amp; data flow</h1>
          <p>Every connected system, the integrations that read from it, and the global model they assemble — read left to right.</p>
        </div>
        <div className="row">
          <div className="fl-toggle" role="group" aria-label="View">
            <button type="button" className={mode === 'map' ? 'is-active' : undefined} aria-pressed={mode === 'map'} onClick={() => setMode('map')}>
              <Waypoints size={15} aria-hidden="true" /> Flow map
            </button>
            <button type="button" className={mode === 'list' ? 'is-active' : undefined} aria-pressed={mode === 'list'} onClick={() => setMode('list')}>
              <List size={15} aria-hidden="true" /> List
            </button>
          </div>
          {newButton}
        </div>
      </div>

      {totals && (
        <dl className="fl-totals" aria-label="Totals">
          <div className="tone-source">
            <dt>Systems</dt>
            <dd>{formatNumber(totals.systems)}</dd>
          </div>
          <div className="tone-step">
            <dt>Integrations</dt>
            <dd>{traces.data ? formatNumber(totals.integrations) : '—'}</dd>
          </div>
          <div className="tone-dest">
            <dt>Models</dt>
            <dd>{models.data ? formatNumber(totals.models) : '—'}</dd>
          </div>
          <div>
            <dt>Rows moved, last 24h</dt>
            <dd>{traces.data ? formatNumber(totals.rows24h) : '—'}</dd>
          </div>
          <div className={totals.failing > 0 ? 'is-bad' : undefined}>
            <dt>Failing integrations</dt>
            <dd>
              {traces.data ? formatNumber(totals.failing) : '—'}
              {totals.openAlerts > 0 && (
                <Link to="/alerts" className="fl-totals-link">
                  {totals.openAlerts} open {totals.openAlerts === 1 ? 'alert' : 'alerts'}
                </Link>
              )}
            </dd>
          </div>
        </dl>
      )}

      {pageError && <ErrorBanner message={pageError} />}
      {coreError && <ErrorBanner message={`Connections could not be loaded: ${coreError}`} onRetry={reloadEverything} />}
      {!coreError && flowError && view && (
        <ErrorBanner message={`The flow between systems and models could not be loaded: ${flowError}`} onRetry={reloadEverything} />
      )}

      {firstLoad && <FlowSkeleton />}

      {!firstLoad && view && view.systems.length === 0 && (
        <EmptyState title="No systems connected yet" action={newButton}>
          Connect Kafka, a database, a REST API, BigQuery or a file. Once a pipeline reads from it, this page draws the flow from that system, through
          each transform step, into your model.
        </EmptyState>
      )}

      {!firstLoad && view && view.systems.length > 0 && mode === 'map' && (
        <FlowMap
          view={view}
          focusId={focusId}
          onFocus={setPicked}
          detail={detail.data && detail.data.id === focusId ? detail.data : undefined}
          detailError={detail.data && detail.data.id === focusId ? undefined : detail.error}
          onRetryDetail={() => void detail.reload()}
          traceUnavailable={!traces.data}
          onOpenConnection={(s) => open(s.connection)}
          now={now}
        />
      )}

      {!firstLoad && view && view.systems.length > 0 && mode === 'list' && <ConnectionList systems={view.systems} onOpen={(s) => open(s.connection)} now={now} />}

      {dialog?.step === 'pick' && (
        <Modal wide title="New connection" subtitle="Step 1 of 2 — choose what to connect to" onClose={() => setDialog(undefined)}>
          <ConnectorPicker specs={specs.data ?? []} onPick={(spec) => setDialog({ step: 'edit', spec, fromPicker: true })} />
        </Modal>
      )}
      {dialog?.step === 'edit' && (
        <ConnectionEditor
          key={dialog.connection?.id ?? `new-${dialog.spec.kind}`}
          spec={dialog.spec}
          initial={dialog.connection}
          onBack={dialog.fromPicker ? () => setDialog({ step: 'pick' }) : undefined}
          onClose={() => setDialog(undefined)}
          onChanged={() => {
            void connections.reload();
            void traces.reload();
          }}
        />
      )}
    </div>
  );
}

function ConnectionList({ systems, onOpen, now }: { systems: SystemView[]; onOpen: (s: SystemView) => void; now: number }) {
  const sorted = useMemo(() => [...systems].sort((a, b) => a.connection.name.localeCompare(b.connection.name)), [systems]);
  return (
    <div className="table-wrap">
      <table className="table fl-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Kind</th>
            <th scope="col">Mode</th>
            <th scope="col">Status</th>
            <th scope="col">Used by</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((s) => (
            <tr key={s.connection.id}>
              <td>
                <button type="button" className="fl-table-name" onClick={() => onOpen(s)} title="Open connection settings">
                  <ConnectorBadge kind={s.connection.kind} size={14} />
                  <span>{s.connection.name}</span>
                </button>
              </td>
              <td>{s.spec?.label ?? s.connection.kind}</td>
              <td>{s.mode ? (s.mode === 'stream' ? 'Stream' : 'Batch') : '—'}</td>
              <td>
                <TestBadge test={s.connection.lastTest} now={now} />
              </td>
              <td className="fl-table-used">
                {s.usedBy.length === 0 ? (
                  <span className="faint">Not used yet</span>
                ) : (
                  s.usedBy.map((u, n) => (
                    <span key={u.integration.id}>
                      {n > 0 && ', '}
                      <Link to={`/pipelines/${u.integration.id}`}>{u.integration.name}</Link>
                    </span>
                  ))
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

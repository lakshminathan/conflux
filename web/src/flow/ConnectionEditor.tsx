/**
 * Connection create / edit / test / sample / delete flows. Moved here unchanged from the old
 * card-grid Connections page; the data-flow map and the list view both open these dialogs.
 */
import { useMemo, useState } from 'react';
import { ArrowLeft, Play, Trash2, Zap } from 'lucide-react';
import type { Connection, ConnectorSpec, SampleResult, TestResult } from '@conflux/shared';
import { api } from '../api.ts';
import { ConfigForm, missingRequired } from '../components/ConfigForm.tsx';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { ConnectorBadge } from '../components/ConnectorIcon.tsx';
import { DataTable } from '../components/DataTable.tsx';
import { EmptyState, ErrorBanner } from '../components/Feedback.tsx';
import { relativeTime } from '../components/format.ts';
import { Modal } from '../components/Modal.tsx';
import { errorMessage } from '../components/useAsync.ts';
import './editor.css';

const CATEGORY_ORDER: ConnectorSpec['category'][] = ['stream', 'database', 'warehouse', 'api', 'file', 'demo'];
const CATEGORY_LABELS: Record<ConnectorSpec['category'], string> = {
  stream: 'Streams',
  database: 'Databases',
  warehouse: 'Warehouses',
  api: 'APIs',
  file: 'Files',
  demo: 'Demo',
};

export function TestBadge({ test, now }: { test: TestResult | undefined; now: number }) {
  if (!test) return <span className="badge">Not tested</span>;
  const when = relativeTime(test.at, now);
  return (
    <span className={test.ok ? 'badge green' : 'badge red'} title={test.message}>
      <span className="dot" /> {test.ok ? 'Connected' : 'Failed'}
      {when && <span className="cn-badge-when">· {when}</span>}
    </span>
  );
}

export function ConnectorPicker({ specs, onPick }: { specs: ConnectorSpec[]; onPick: (s: ConnectorSpec) => void }) {
  const groups = useMemo(() => {
    const known = CATEGORY_ORDER.map((c) => ({ category: c, items: specs.filter((s) => s.category === c) }));
    return known.filter((g) => g.items.length > 0);
  }, [specs]);
  if (specs.length === 0) return <EmptyState title="No connectors available">The server did not report any connector types.</EmptyState>;
  return (
    <div className="col cn-picker">
      {groups.map((g) => (
        <section key={g.category} aria-label={CATEGORY_LABELS[g.category]}>
          <div className="eyebrow cn-picker-head">{CATEGORY_LABELS[g.category]}</div>
          <div className="cn-picker-grid">
            {g.items.map((s) => (
              <button type="button" key={s.kind} className="card clickable cn-pick" onClick={() => onPick(s)}>
                <ConnectorBadge kind={s.kind} />
                <span className="cn-pick-text">
                  <span className="cn-pick-label">
                    {s.label}
                    <span className="badge">{s.mode === 'stream' ? 'Stream' : 'Batch'}</span>
                  </span>
                  <span className="muted">{s.description}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function SamplePanel({ connection, spec, dirty }: { connection: Connection; spec: ConnectorSpec; dirty: boolean }) {
  const [options, setOptions] = useState<Record<string, unknown>>({});
  const [valid, setValid] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<SampleResult>();
  const missing = missingRequired(spec.sourceFields, options);

  async function fetchSample() {
    setBusy(true);
    setError(undefined);
    try {
      setResult(await api.sampleConnection(connection.id, options, 20));
    } catch (e) {
      setResult(undefined);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="col cn-sample">
      <p className="muted">
        Read a few rows through this connection. The same options are set on a source node when you use it in a pipeline.
      </p>
      {dirty && <div className="banner warn">Sampling uses the saved settings. Save your changes to sample with them.</div>}
      <ConfigForm fields={spec.sourceFields} value={options} onChange={setOptions} onValidityChange={setValid} />
      <div className="row">
        <button type="button" className="btn" disabled={busy || !valid || missing.length > 0} onClick={() => void fetchSample()}>
          <Play size={16} /> {busy ? 'Fetching…' : 'Fetch sample'}
        </button>
        {missing.length > 0 && <span className="faint">Required: {missing.join(', ')}</span>}
        {result && !busy && (
          <span className="muted">
            {result.rows.length} {result.rows.length === 1 ? 'row' : 'rows'} · {result.columns.length} columns
          </span>
        )}
      </div>
      {error && <ErrorBanner message={error} />}
      {result && (
        <>
          {result.columns.length > 0 && (
            <div className="cn-columns" aria-label="Detected columns">
              {result.columns.map((c) => (
                <span key={c.name} className="badge blue">
                  {c.name} <span className="cn-col-type">{c.type}</span>
                </span>
              ))}
            </div>
          )}
          <DataTable
            rows={result.rows}
            columns={result.columns.map((c) => c.name)}
            maxHeight={320}
            emptyMessage="The source returned no rows"
          />
        </>
      )}
    </div>
  );
}

export interface ConnectionEditorProps {
  spec: ConnectorSpec;
  initial: Connection | undefined;
  onBack: (() => void) | undefined;
  onClose: () => void;
  onChanged: () => void;
}

export function ConnectionEditor({ spec, initial, onBack, onClose, onChanged }: ConnectionEditorProps) {
  const [saved, setSaved] = useState<Connection | undefined>(initial);
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [config, setConfig] = useState<Record<string, unknown>>(initial?.config ?? {});
  const [formKey, setFormKey] = useState(0);
  const [valid, setValid] = useState(true);
  const [tab, setTab] = useState<'settings' | 'sample'>('settings');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [test, setTest] = useState<TestResult>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [showProblems, setShowProblems] = useState(false);

  const missing = missingRequired(spec.connectionFields, config);
  const problems = [
    ...(name.trim() ? [] : ['Name is required']),
    ...(missing.length ? [`Fill in: ${missing.join(', ')}`] : []),
    ...(valid ? [] : ['Fix the invalid JSON field']),
  ];

  async function runTest() {
    setBusy('test');
    setError(undefined);
    setNotice(undefined);
    try {
      setTest(await api.testConnection({ kind: spec.kind, config, id: saved?.id }));
      if (saved) onChanged();
    } catch (e) {
      setTest({ ok: false, message: errorMessage(e), at: new Date().toISOString() });
    } finally {
      setBusy(undefined);
    }
  }

  async function save() {
    if (problems.length) {
      setShowProblems(true);
      setTab('settings');
      return;
    }
    setBusy('save');
    setError(undefined);
    setNotice(undefined);
    try {
      const body = { name: name.trim(), description: description.trim() || undefined, config };
      if (saved) {
        await api.updateConnection(saved.id, body);
        onChanged();
        onClose();
        return;
      }
      const created = await api.createConnection({ ...body, kind: spec.kind });
      onChanged();
      // Stay open in edit mode so the new connection can be sampled straight away.
      setSaved(created);
      setConfig(created.config);
      setFormKey((k) => k + 1);
      setDirty(false);
      setShowProblems(false);
      setNotice('Connection saved. You can fetch sample data from it now.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }

  async function remove() {
    if (!saved) return;
    setError(undefined);
    await api.deleteConnection(saved.id);
    onChanged();
    onClose();
  }

  return (
    <Modal
      wide
      icon={<ConnectorBadge kind={spec.kind} />}
      title={saved ? saved.name : `New ${spec.label} connection`}
      subtitle={spec.description}
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          {saved && (
            <ConfirmButton
              onConfirm={remove}
              onError={(m) => setError(m)}
              confirmLabel="Delete"
              prompt="Delete this connection?"
            >
              <Trash2 size={16} /> Delete
            </ConfirmButton>
          )}
          {!saved && onBack && (
            <button type="button" className="btn ghost" onClick={onBack}>
              <ArrowLeft size={16} /> Change connector
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" disabled={busy !== undefined || !valid} onClick={() => void runTest()}>
            <Zap size={16} /> {busy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="button" className="btn primary" disabled={busy !== undefined} onClick={() => void save()}>
            {busy === 'save' ? 'Saving…' : saved ? 'Save changes' : 'Save connection'}
          </button>
        </>
      }
    >
      {saved && (
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'tab active' : 'tab'} onClick={() => setTab('settings')}>
            Settings
          </button>
          <button type="button" role="tab" aria-selected={tab === 'sample'} className={tab === 'sample' ? 'tab active' : 'tab'} onClick={() => setTab('sample')}>
            Sample data
          </button>
        </div>
      )}

      {error && <ErrorBanner message={error} />}
      {notice && (
        <div className="banner ok" role="status">
          {notice}
        </div>
      )}

      <div hidden={tab !== 'settings'} className="col cn-settings">
        <div className="cn-meta">
          <div className="field">
            <label htmlFor="cn-name">
              Name<span className="cx-req" aria-hidden="true">*</span>
            </label>
            <input
              id="cn-name"
              className={showProblems && !name.trim() ? 'input invalid' : 'input'}
              value={name}
              required
              data-autofocus
              placeholder={`e.g. ${spec.label} production`}
              onChange={(e) => {
                setName(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="cn-desc">Description</label>
            <input
              id="cn-desc"
              className="input"
              value={description}
              placeholder="What this connection is used for"
              onChange={(e) => {
                setDescription(e.target.value);
                setDirty(true);
              }}
            />
          </div>
        </div>
        {spec.connectionFields.length > 0 && <hr className="divider" />}
        <ConfigForm
          key={formKey}
          fields={spec.connectionFields}
          value={config}
          onValidityChange={setValid}
          onChange={(next, meta) => {
            setConfig(next);
            // defaults the form fills in by itself are not something the user could lose
            if (!meta?.auto) setDirty(true);
          }}
        />
        {showProblems && problems.length > 0 && (
          <div className="banner warn" role="alert">
            {problems.join(' · ')}
          </div>
        )}
        {test && (
          <div className={test.ok ? 'banner ok' : 'banner error'} role="status">
            <strong>{test.ok ? 'Connection OK' : 'Connection failed'}</strong> — {test.message}
          </div>
        )}
      </div>

      {/* kept mounted, like the settings pane, so the query and fetched rows survive tab switches */}
      {saved && (
        <div hidden={tab !== 'sample'}>
          <SamplePanel key={saved.id} connection={saved} spec={spec} dirty={dirty} />
        </div>
      )}
    </Modal>
  );
}

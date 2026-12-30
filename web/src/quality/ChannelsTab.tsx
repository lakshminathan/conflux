import { useId, useState } from 'react';
import { Pencil, Plus, Send, Trash2, Webhook } from 'lucide-react';
import type { Alert, AlertChannel, AlertChannelDraft, Severity } from '@conflux/shared';
import { api } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { relativeTime, useNow } from '../components/format.ts';
import { Modal } from '../components/Modal.tsx';
import { errorMessage, useAsync } from '../components/useAsync.ts';
import { SEVERITIES, SEVERITY_META, SeverityBadge } from './meta.tsx';

const EXAMPLE_ALERT: Alert = {
  id: 'alr_8f2c1e',
  checkId: 'chk_41ab07',
  checkName: 'Shipment: weight_kg at least 0',
  kind: 'bounds',
  severity: 'warning',
  status: 'open',
  message: '3 of 240 records have weight_kg below 0',
  target: { modelId: 'mdl_shipment', name: 'Shipment' },
  openedAt: '2026-01-15T09:30:00.000Z',
  lastSeenAt: '2026-01-15T09:30:00.000Z',
  occurrences: 1,
  violations: 3,
  sampleKeys: ['SHP-10422', 'SHP-10431', 'SHP-10507'],
};
const EXAMPLE_PAYLOAD = JSON.stringify({ event: 'opened', alert: EXAMPLE_ALERT, sentAt: '2026-01-15T09:30:01.000Z', source: 'conflux' }, null, 2);

function ChannelEditor({ channel, onClose, onSaved }: { channel?: AlertChannel; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(channel?.name ?? '');
  const [url, setUrl] = useState(channel?.url ?? '');
  const [minSeverity, setMinSeverity] = useState<Severity>(channel?.minSeverity ?? 'warning');
  const [notifyResolved, setNotifyResolved] = useState(channel?.notifyResolved ?? true);
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const uid = useId();

  const urlProblem = (() => {
    const u = url.trim();
    if (!u) return undefined;
    try {
      const parsed = new URL(u);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? undefined : 'The URL must start with http:// or https://';
    } catch {
      return 'This is not a valid URL.';
    }
  })();
  const valid = name.trim() !== '' && url.trim() !== '' && !urlProblem;
  const touch = () => {
    setDirty(true);
    setError(undefined);
  };

  async function save() {
    if (!valid) return;
    setSaving(true);
    setError(undefined);
    const draft: AlertChannelDraft = { name: name.trim(), type: 'webhook', url: url.trim(), minSeverity, notifyResolved, enabled };
    try {
      if (channel) await api.updateChannel(channel.id, draft);
      else await api.createChannel(draft);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  }

  return (
    <Modal
      title={channel ? 'Edit channel' : 'New webhook channel'}
      subtitle="Alerts are also POSTed here as JSON when they open, and optionally when they resolve."
      icon={<Webhook size={18} aria-hidden="true" />}
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!valid || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : channel ? 'Save changes' : 'Create channel'}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor={`${uid}-name`}>Name</label>
        <input
          id={`${uid}-name`}
          className="input"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            touch();
          }}
          placeholder="e.g. On-call webhook"
          maxLength={120}
        />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-url`}>Webhook URL</label>
        <input
          id={`${uid}-url`}
          className={urlProblem ? 'input mono invalid' : 'input mono'}
          type="url"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            touch();
          }}
          placeholder="https://example.com/hooks/conflux"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={urlProblem ? true : undefined}
          aria-describedby={`${uid}-url-h`}
        />
        <span className={urlProblem ? 'error' : 'help'} id={`${uid}-url-h`}>
          {urlProblem ?? 'Receives an HTTP POST with a JSON body. The request is sent by the Conflux server, not by your browser.'}
        </span>
      </div>
      <div className="field">
        <label htmlFor={`${uid}-sev`}>Minimum severity</label>
        <select
          id={`${uid}-sev`}
          className="select"
          value={minSeverity}
          onChange={(e) => {
            setMinSeverity(e.target.value as Severity);
            touch();
          }}
          aria-describedby={`${uid}-sev-h`}
        >
          {[...SEVERITIES].reverse().map((s) => (
            <option key={s} value={s}>
              {SEVERITY_META[s].label}
              {s === 'info' ? ' and above (everything)' : s === 'warning' ? ' and above' : ' only'}
            </option>
          ))}
        </select>
        <span className="help" id={`${uid}-sev-h`}>
          Alerts below this severity stay in the app and are not sent to this channel.
        </span>
      </div>
      <label className="ql-check">
        <input
          type="checkbox"
          className="checkbox"
          checked={notifyResolved}
          onChange={(e) => {
            setNotifyResolved(e.target.checked);
            touch();
          }}
        />
        <span>Also notify when an alert resolves</span>
      </label>
      <label className="ql-check">
        <input
          type="checkbox"
          className="checkbox"
          checked={enabled}
          onChange={(e) => {
            setEnabled(e.target.checked);
            touch();
          }}
        />
        <span>Enabled</span>
      </label>
      {error && <ErrorBanner message={error} />}
    </Modal>
  );
}

export function ChannelsTab() {
  const now = useNow();
  const channels = useAsync(() => api.channels(), []);
  const [editing, setEditing] = useState<{ channel?: AlertChannel } | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [tested, setTested] = useState<Record<string, { ok: boolean; message: string }>>({});
  const list = channels.data;

  async function sendTest(c: AlertChannel) {
    setTesting((t) => ({ ...t, [c.id]: true }));
    setTested((t) => {
      const next = { ...t };
      delete next[c.id];
      return next;
    });
    try {
      const res = await api.testChannel(c.id);
      setTested((t) => ({ ...t, [c.id]: res }));
    } catch (e) {
      setTested((t) => ({ ...t, [c.id]: { ok: false, message: errorMessage(e) } }));
    } finally {
      setTesting((t) => {
        const next = { ...t };
        delete next[c.id];
        return next;
      });
      void channels.reload();
    }
  }

  return (
    <div className="ql-tab">
      <div className="ql-toolbar">
        <div>
          <h2>Where alerts are delivered</h2>
          <p className="muted">Every alert is listed in this app. Channels additionally push it to your own systems over a webhook.</p>
        </div>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => setEditing({})}>
          <Plus size={15} aria-hidden="true" /> New channel
        </button>
      </div>

      {error && <ErrorBanner message={error} />}
      {channels.error && <ErrorBanner message={channels.error} onRetry={() => void channels.reload()} />}
      {channels.loading && !list && <Loading label="Loading channels…" />}

      {list && list.length === 0 && (
        <div className="empty">
          <h3>No channels yet</h3>
          <p>Alerts are only visible in this app until you add a webhook.</p>
          <div className="cx-empty-action">
            <button type="button" className="btn primary" onClick={() => setEditing({})}>
              <Plus size={15} aria-hidden="true" /> New channel
            </button>
          </div>
        </div>
      )}

      {list && list.length > 0 && (
        <ul className="ql-channels">
          {list.map((c) => {
            const t = tested[c.id];
            return (
              <li key={c.id} className={c.enabled ? 'card ql-channel' : 'card ql-channel off'}>
                <div className="ql-channel-main">
                  <div className="ql-channel-top">
                    <Webhook size={16} aria-hidden="true" />
                    <h3>{c.name}</h3>
                    {!c.enabled && <span className="badge">Disabled</span>}
                  </div>
                  <code className="ql-channel-url">{c.url}</code>
                  <div className="ql-alert-meta">
                    <span className="ql-channel-sev">
                      From <SeverityBadge severity={c.minSeverity} />
                    </span>
                    <span>{c.notifyResolved ? 'Notifies on open and resolve' : 'Notifies on open only'}</span>
                    {c.lastDelivery ? (
                      <span className={c.lastDelivery.ok ? 'ql-ok' : 'ql-bad'} title={new Date(c.lastDelivery.at).toLocaleString()}>
                        Last delivery {c.lastDelivery.ok ? 'succeeded' : 'failed'} {relativeTime(c.lastDelivery.at, now)}: {c.lastDelivery.message}
                      </span>
                    ) : (
                      <span className="faint">Nothing delivered yet</span>
                    )}
                  </div>
                  <div aria-live="polite">
                    {t && (
                      <p className={t.ok ? 'ql-test-out ql-ok' : 'ql-test-out ql-bad'}>
                        Test {t.ok ? 'delivered' : 'failed'}: {t.message}
                      </p>
                    )}
                  </div>
                </div>
                <div className="ql-row-actions">
                  <button type="button" className="btn sm" disabled={testing[c.id] === true} onClick={() => void sendTest(c)} aria-label={`Send a test payload to ${c.name}`}>
                    <Send size={13} aria-hidden="true" /> {testing[c.id] ? 'Sending…' : 'Send test'}
                  </button>
                  <button type="button" className="btn sm icon" onClick={() => setEditing({ channel: c })} aria-label={`Edit ${c.name}`} title="Edit">
                    <Pencil size={13} />
                  </button>
                  <ConfirmButton
                    className="btn sm icon danger"
                    confirmLabel="Delete"
                    prompt="Delete channel?"
                    onConfirm={async () => {
                      setError(undefined);
                      await api.deleteChannel(c.id);
                      await channels.reload();
                    }}
                    onError={(m) => setError(`Could not delete “${c.name}”: ${m}`)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span className="ql-sr">Delete {c.name}</span>
                  </ConfirmButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <section className="card ql-payload" aria-labelledby="ql-payload-h">
        <h3 id="ql-payload-h">What a receiver gets</h3>
        <p className="muted">
          An HTTP <code>POST</code> with <code>Content-Type: application/json</code>. <code>event</code> is <code>"opened"</code> or{' '}
          <code>"resolved"</code> (<code>"test"</code>, with <code>test: true</code>, for Send test); <code>alert</code> is the same object the Alerts
          tab shows. The values below are an example.
        </p>
        <pre className="ql-pre mono" tabIndex={0} aria-label="Example webhook payload">
          {EXAMPLE_PAYLOAD}
        </pre>
      </section>

      {editing && (
        <ChannelEditor
          channel={editing.channel}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            void channels.reload();
          }}
        />
      )}
    </div>
  );
}

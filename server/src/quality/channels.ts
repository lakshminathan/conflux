import type { Alert, AlertChannel } from '@conflux/shared';
import { postJson, type PostOutcome } from '../connectors/download.ts';
import type { Store } from '../contracts.ts';
import { SEVERITY_RANK, type AlertNotice } from './alerts.ts';

export const WEBHOOK_TIMEOUT_MS = 5000;

export interface WebhookPayload {
  event: AlertNotice | 'test';
  alert: Alert;
  sentAt: string;
  source: 'conflux';
  /** Present (and true) only on the sample sent by "test channel". */
  test?: true;
}

export type Post = (url: URL, payload: unknown, timeoutMs: number) => Promise<PostOutcome>;

/**
 * Delivers alerts to webhook channels. Deliveries run in the background and never block or fail an
 * evaluation; the outcome of the latest one is recorded on the channel. Requests go through postJson,
 * which refuses loopback, link-local and private-network addresses unless CONFLUX_ALLOW_PRIVATE_URLS is set.
 */
export function createNotifier(store: Store, post: Post = postJson) {
  const pending = new Set<Promise<unknown>>();

  async function deliver(channel: AlertChannel, payload: WebhookPayload): Promise<{ ok: boolean; message: string }> {
    let outcome: { ok: boolean; message: string };
    try {
      const result = await post(new URL(channel.url), payload, WEBHOOK_TIMEOUT_MS);
      outcome = { ok: result.ok, message: result.message };
    } catch (e) {
      outcome = { ok: false, message: `Could not deliver: ${e instanceof Error ? e.message : String(e)}` };
    }
    try {
      store.setChannelDelivery(channel.id, { ...outcome, at: new Date().toISOString() });
    } catch (err) {
      console.error('[channels] could not record delivery:', err);
    }
    return outcome;
  }

  return {
    notify(event: AlertNotice, alert: Alert): void {
      for (const channel of store.listChannels()) {
        if (!channel.enabled) continue;
        if (SEVERITY_RANK[channel.minSeverity] > SEVERITY_RANK[alert.severity]) continue;
        if (event === 'resolved' && !channel.notifyResolved) continue;
        const job = deliver(channel, { event, alert, sentAt: new Date().toISOString(), source: 'conflux' });
        pending.add(job);
        void job.finally(() => pending.delete(job));
      }
    },

    /** Sends a clearly marked sample to one channel (enabled or not) and waits for the outcome. */
    test(channel: AlertChannel): Promise<{ ok: boolean; message: string }> {
      const at = new Date().toISOString();
      const sample: Alert = {
        id: 'test-alert',
        checkId: 'test-check',
        checkName: 'Test notification from Conflux',
        kind: 'row_rule',
        severity: channel.minSeverity,
        status: 'open',
        message: `This is a test of the alert channel "${channel.name}". No check failed and no action is needed.`,
        target: { name: 'Test target (no real data is affected)' },
        openedAt: at,
        lastSeenAt: at,
        occurrences: 1,
        violations: 0,
      };
      return deliver(channel, { event: 'test', test: true, alert: sample, sentAt: at, source: 'conflux' });
    },

    /** Resolves when every delivery started so far has finished (tests, shutdown). */
    async idle(): Promise<void> {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;

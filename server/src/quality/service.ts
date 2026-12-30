import type { Alert, AlertChannel, AlertSummary, Check, CheckResult, CheckSpec, ServerEvent } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import type { ConnectorRegistry, EventBus, Store } from '../contracts.ts';
import { createAlertManager } from './alerts.ts';
import { createNotifier, type Post } from './channels.ts';
import { evaluateCheck, modelIdOf, type EvalScope } from './evaluate.ts';
import { MIN_CONNECTION_INTERVAL_SEC, parseChannelDraft, parseCheckDraft } from './validate.ts';

export interface QualityDeps {
  store: Store;
  connectors: ConnectorRegistry;
  bus: EventBus;
  /** Webhook transport; defaults to the guarded POST in connectors/download.ts. */
  post?: Post;
  /** Timings, overridable in tests. */
  debounceMs?: number;
  freshnessSweepMs?: number;
  bootDelayMs?: number;
}

/** Model checks wait this long after a write before re-evaluating, so a pipeline on a short interval does not make them thrash. */
export const RECORDS_DEBOUNCE_MS = 2000;
export const FRESHNESS_SWEEP_MS = 15_000;
const BOOT_DELAY_MS = 1500;

const PIPELINE_KINDS = new Set<CheckSpec['kind']>(['volume', 'run_failure', 'error_rate']);

/**
 * Checks, alerts and channels behind the /checks, /alerts and /channels routes, plus the scheduler that
 * keeps them evaluated:
 *   model checks      after a 'records' event for their model (debounced per check)
 *   pipeline checks   after every finished run of a pipeline they cover
 *   freshness         on a sweep, because staleness is the absence of events
 *   connection checks on their own interval
 *   everything        once shortly after start()
 * Nothing here throws into the bus or the engine; a check that cannot be evaluated yields a result with status 'error'.
 */
export function createQuality(deps: QualityDeps) {
  const { store, connectors, bus } = deps;
  const debounceMs = deps.debounceMs ?? RECORDS_DEBOUNCE_MS;
  const notifier = createNotifier(store, deps.post);
  const alerts = createAlertManager({ store, bus, notify: notifier.notify });

  let running = false;
  /** Bumped by stop(): evaluations that started before it must not write afterwards (the store may have been wiped). */
  let generation = 0;
  let unsubscribe: (() => void) | undefined;
  let sweepTimer: NodeJS.Timeout | undefined;
  let bootTimer: NodeJS.Timeout | undefined;
  const debounce = new Map<string, NodeJS.Timeout>();
  const probeTimers = new Map<string, { timer: NodeJS.Timeout; everySec: number }>();
  /** One evaluation at a time per check, so two results for the same check cannot race each other into the alert state. */
  const chains = new Map<string, Promise<unknown>>();

  function requireCheck(id: string): Check {
    const check = store.getCheck(id);
    if (!check) throw new HttpError(404, `Check ${id} not found`);
    return check;
  }

  function requireChannel(id: string): AlertChannel {
    const channel = store.getChannel(id);
    if (!channel) throw new HttpError(404, `Channel ${id} not found`);
    return channel;
  }

  function targetExists(kind: CheckSpec['kind'], targetId: string): boolean {
    if (kind === 'connection') return store.getConnection(targetId) !== undefined;
    if (PIPELINE_KINDS.has(kind)) return store.getPipeline(targetId) !== undefined;
    return true;
  }

  /** Evaluates and records. Resolves with the results (empty when the check vanished or changed meanwhile); never rejects. */
  function evaluateAndRecord(checkId: string, scope: EvalScope = {}): Promise<CheckResult[]> {
    const startedIn = generation;
    const job = (chains.get(checkId) ?? Promise.resolve()).then(async (): Promise<CheckResult[]> => {
      try {
        const check = store.getCheck(checkId);
        if (!check || !check.enabled || startedIn !== generation) return [];
        const results = await evaluateCheck(check, { store, connectors, recordProbes: true }, scope);
        // Probes are awaited: the check may have been edited, disabled or deleted, or the store wiped, since.
        const current = store.getCheck(checkId);
        if (!current || !current.enabled || current.updatedAt !== check.updatedAt || startedIn !== generation) return [];
        // A pipeline or connection deleted during the await has had its alerts and results cleaned up by
        // targetDeleted(); a result for it would open an alert nothing could ever resolve.
        const kept = results.filter((r) => r.targetId === undefined || targetExists(current.spec.kind, r.targetId));
        for (const result of kept) {
          store.saveCheckResult(result);
          alerts.apply(current, result);
        }
        return kept;
      } catch (err) {
        console.error(`[quality] evaluation of check ${checkId} failed:`, err);
        return [];
      }
    });
    chains.set(checkId, job);
    void job.finally(() => {
      if (chains.get(checkId) === job) chains.delete(checkId);
    });
    return job;
  }

  function enabledChecks(): Check[] {
    return store.listChecks().filter((c) => c.enabled);
  }

  function onEvent(event: ServerEvent): void {
    if (!running) return;
    if (event.type === 'records') {
      for (const check of enabledChecks()) {
        if (modelIdOf(check.spec) !== event.modelId || debounce.has(check.id)) continue;
        const timer = setTimeout(() => {
          debounce.delete(check.id);
          void evaluateAndRecord(check.id);
        }, debounceMs);
        timer.unref?.();
        debounce.set(check.id, timer);
      }
    } else if (event.type === 'run' && event.run.status !== 'running') {
      for (const check of enabledChecks()) {
        const spec = check.spec;
        if (!PIPELINE_KINDS.has(spec.kind)) continue;
        const only = (spec as { pipelineId?: string }).pipelineId;
        if (only && only !== event.run.pipelineId) continue;
        void evaluateAndRecord(check.id, { targetId: event.run.pipelineId });
      }
    }
  }

  /** Makes the probe timers match the enabled connection checks. */
  function syncProbes(): void {
    const wanted = new Map<string, number>();
    if (running) {
      for (const check of enabledChecks()) {
        if (check.spec.kind === 'connection') wanted.set(check.id, Math.max(MIN_CONNECTION_INTERVAL_SEC, check.spec.intervalSec));
      }
    }
    for (const [id, entry] of probeTimers) {
      if (wanted.get(id) === entry.everySec) continue;
      clearInterval(entry.timer);
      probeTimers.delete(id);
    }
    for (const [id, everySec] of wanted) {
      if (probeTimers.has(id)) continue;
      const timer = setInterval(() => void evaluateAndRecord(id), everySec * 1000);
      timer.unref?.();
      probeTimers.set(id, { timer, everySec });
    }
  }

  function sweepFreshness(): void {
    for (const check of enabledChecks()) if (check.spec.kind === 'freshness') void evaluateAndRecord(check.id);
  }

  /** Forget everything known about a check's outcome: its definition changed, or it no longer applies. */
  function retire(checkId: string): void {
    const pending = debounce.get(checkId);
    if (pending) clearTimeout(pending);
    debounce.delete(checkId);
    alerts.resolveForCheck(checkId);
  }

  return {
    alerts,
    notifier,

    start(): void {
      if (running) return;
      running = true;
      unsubscribe = bus.subscribe(onEvent);
      sweepTimer = setInterval(sweepFreshness, deps.freshnessSweepMs ?? FRESHNESS_SWEEP_MS);
      sweepTimer.unref?.();
      bootTimer = setTimeout(() => {
        for (const check of enabledChecks()) void evaluateAndRecord(check.id);
      }, deps.bootDelayMs ?? BOOT_DELAY_MS);
      bootTimer.unref?.();
      syncProbes();
    },

    stop(): void {
      running = false;
      generation++;
      unsubscribe?.();
      unsubscribe = undefined;
      clearInterval(sweepTimer);
      clearTimeout(bootTimer);
      for (const timer of debounce.values()) clearTimeout(timer);
      debounce.clear();
      syncProbes();
    },

    /** Resolves when no evaluation or webhook delivery is in flight (tests, shutdown). */
    async idle(): Promise<void> {
      while (chains.size) await Promise.allSettled([...chains.values()]);
      await notifier.idle();
    },

    // ───────────── checks ─────────────

    listChecks: (): Check[] => store.listChecks(),

    createCheck(raw: unknown): Check {
      const check = store.createCheck(parseCheckDraft(raw, store));
      syncProbes();
      if (check.enabled && running) void evaluateAndRecord(check.id);
      return check;
    },

    updateCheck(id: string, raw: unknown): Check {
      const before = requireCheck(id);
      const draft = parseCheckDraft(raw, store);
      const redefined = JSON.stringify(before.spec) !== JSON.stringify(draft.spec);
      // Old alerts and results describe the old definition; a disabled check asserts nothing.
      if (redefined || !draft.enabled) retire(id);
      if (redefined) store.deleteCheckResults(id);
      const check = store.updateCheck(id, draft);
      alerts.relabel(check);
      syncProbes();
      if (check.enabled && running) void evaluateAndRecord(check.id);
      return check;
    },

    deleteCheck(id: string): void {
      requireCheck(id);
      retire(id);
      store.deleteCheck(id);
      syncProbes();
    },

    /** Dry run of a draft: nothing is stored and no alert is touched. */
    evaluateDraft(raw: unknown): Promise<CheckResult[]> {
      const draft = parseCheckDraft(raw, store);
      return evaluateCheck({ id: 'draft', spec: draft.spec }, { store, connectors });
    },

    /** Evaluate now. A disabled check is evaluated as a dry run: it must not open alerts. */
    async runCheck(id: string): Promise<CheckResult[]> {
      const check = requireCheck(id);
      if (!check.enabled) return evaluateCheck(check, { store, connectors });
      return evaluateAndRecord(id);
    },

    // ───────────── alerts ─────────────

    listAlerts(status: string | undefined, limit: number | undefined): Alert[] {
      const allowed = ['open', 'acknowledged', 'resolved', 'active'];
      if (status !== undefined && !allowed.includes(status)) throw new HttpError(400, `"status" must be one of: ${allowed.join(', ')}`);
      return store.listAlerts({ status: status as Alert['status'] | 'active' | undefined, limit });
    },

    alertSummary: (): AlertSummary => alerts.summary(),
    acknowledgeAlert: (id: string): Alert => alerts.acknowledge(id),
    resolveAlert: (id: string): Alert => alerts.resolve(id),

    // ───────────── channels ─────────────

    listChannels: (): AlertChannel[] => store.listChannels(),
    createChannel: (raw: unknown): AlertChannel => store.createChannel(parseChannelDraft(raw)),

    updateChannel(id: string, raw: unknown): AlertChannel {
      requireChannel(id);
      return store.updateChannel(id, parseChannelDraft(raw));
    },

    deleteChannel(id: string): void {
      requireChannel(id);
      store.deleteChannel(id);
    },

    testChannel: (id: string): Promise<{ ok: boolean; message: string }> => notifier.test(requireChannel(id)),

    // ───────────── dependents ─────────────

    /**
     * Call after a model's definition was edited. Its checks are evaluated again at once: a check whose field
     * was removed or retyped turns to 'error' (closing its alert), and row rules see the rewritten records.
     */
    modelChanged(modelId: string): void {
      if (!running) return;
      for (const check of enabledChecks()) {
        if (modelIdOf(check.spec) !== modelId) continue;
        const pending = debounce.get(check.id);
        if (pending) clearTimeout(pending);
        debounce.delete(check.id);
        void evaluateAndRecord(check.id);
      }
    },

    /**
     * Call after a model, pipeline or connection was deleted. Checks that target it specifically are deleted
     * with it (their alerts resolve); checks that cover every pipeline or connection just drop that target.
     */
    targetDeleted(kind: 'model' | 'pipeline' | 'connection', id: string): void {
      for (const check of store.listChecks()) {
        const spec = check.spec as { kind: CheckSpec['kind']; modelId?: string; pipelineId?: string; connectionId?: string };
        const specific = kind === 'model' ? spec.modelId : kind === 'pipeline' ? spec.pipelineId : spec.connectionId;
        if (specific === id) {
          retire(check.id);
          store.deleteCheck(check.id);
          continue;
        }
        const fansOut = (kind === 'pipeline' && PIPELINE_KINDS.has(spec.kind) && !spec.pipelineId) || (kind === 'connection' && spec.kind === 'connection' && !spec.connectionId);
        if (fansOut) {
          alerts.resolveForCheck(check.id, id);
          store.deleteCheckResults(check.id, id);
        }
      }
      syncProbes();
    },
  };
}

export type Quality = ReturnType<typeof createQuality>;

import { randomUUID } from 'node:crypto';
import type { Alert, AlertSummary, Check, CheckResult, Severity } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import type { EventBus, Store } from '../contracts.ts';

export const MAX_RESOLVED_ALERTS = 500;
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

export type AlertNotice = 'opened' | 'resolved';

export interface AlertManagerDeps {
  store: Store;
  bus: EventBus;
  /** Called after an alert opened or resolved; must not block or throw. */
  notify?: (event: AlertNotice, alert: Alert) => void;
  now?: () => number;
}

/** What an alert is about; '' for a target that could not be determined. */
export function targetKey(target: Alert['target']): string {
  return target.modelId ?? target.pipelineId ?? target.connectionId ?? '';
}

function targetOf(check: Check, result: CheckResult, store: Store): Alert['target'] {
  const spec = check.spec;
  switch (spec.kind) {
    case 'row_rule':
    case 'bounds':
    case 'required':
    case 'freshness':
      return { modelId: spec.modelId, name: store.getModel(spec.modelId)?.name ?? spec.modelId };
    case 'volume':
    case 'run_failure':
    case 'error_rate': {
      const id = result.targetId ?? spec.pipelineId ?? '';
      return { pipelineId: id, name: store.getPipeline(id)?.name ?? id };
    }
    case 'connection': {
      const id = result.targetId ?? spec.connectionId ?? '';
      return { connectionId: id, name: store.getConnection(id)?.name ?? id };
    }
  }
}

/**
 * The alert lifecycle. There is at most one active (open or acknowledged) alert per (check, target):
 * a failing result opens it or bumps it, a passing result resolves it, and a later failure opens a new one.
 */
export function createAlertManager({ store, bus, notify, now = Date.now }: AlertManagerDeps) {
  const stamp = () => new Date(now()).toISOString();

  function changed(alert: Alert): Alert {
    store.saveAlert(alert);
    bus.publish({ type: 'alert', alert });
    return alert;
  }

  function close(alert: Alert, because?: string): Alert {
    const out = changed({ ...alert, status: 'resolved', resolvedAt: stamp(), ...(because ? { message: because } : {}) });
    store.trimResolvedAlerts(MAX_RESOLVED_ALERTS);
    try {
      notify?.('resolved', out);
    } catch (err) {
      console.error('[alerts] notify failed:', err);
    }
    return out;
  }

  function active(checkId: string): Alert[] {
    return store.listAlerts({ status: 'active', checkId, limit: 2000 });
  }

  return {
    /**
     * Applies one evaluation result. A result with status 'error' says nothing about the data: it opens no
     * alert, and an alert that is active is closed, because what it claims can no longer be verified and it
     * would otherwise stay active for good. The closed alert says why; the check itself shows the error.
     */
    apply(check: Check, result: CheckResult): Alert | undefined {
      const target = targetOf(check, result, store);
      const key = targetKey(target);
      const current = active(check.id).find((a) => targetKey(a.target) === key);

      if (result.status === 'error') {
        return current ? close(current, `Closed without a verdict: this check can no longer be evaluated. ${result.message.replace(/^The check could not be evaluated: /, '')}`) : undefined;
      }

      if (result.status === 'pass') return current ? close(current) : undefined;

      const facts = {
        checkName: check.name,
        severity: check.severity,
        message: result.message,
        violations: result.violations,
        lastSeenAt: result.evaluatedAt,
        target,
      };
      if (current) {
        const next: Alert = { ...current, ...facts, occurrences: current.occurrences + 1 };
        if (result.sampleKeys?.length) next.sampleKeys = result.sampleKeys;
        else delete next.sampleKeys;
        return changed(next);
      }
      const opened: Alert = {
        id: randomUUID(),
        checkId: check.id,
        kind: check.spec.kind,
        status: 'open',
        openedAt: result.evaluatedAt,
        occurrences: 1,
        ...facts,
        ...(result.sampleKeys?.length ? { sampleKeys: result.sampleKeys } : {}),
      };
      changed(opened);
      try {
        notify?.('opened', opened);
      } catch (err) {
        console.error('[alerts] notify failed:', err);
      }
      return opened;
    },

    acknowledge(id: string): Alert {
      const alert = store.getAlert(id);
      if (!alert) throw new HttpError(404, `Alert ${id} not found`);
      if (alert.status === 'resolved') throw new HttpError(409, 'This alert is already resolved');
      if (alert.status === 'acknowledged') return alert;
      return changed({ ...alert, status: 'acknowledged', acknowledgedAt: stamp() });
    },

    /** Manual resolve. If the check still fails at its next evaluation, a new alert opens. */
    resolve(id: string): Alert {
      const alert = store.getAlert(id);
      if (!alert) throw new HttpError(404, `Alert ${id} not found`);
      return alert.status === 'resolved' ? alert : close(alert);
    },

    /** Resolves every active alert of a check (it was deleted, disabled or redefined), or only those about one target. */
    resolveForCheck(checkId: string, onlyTargetId?: string): void {
      for (const alert of active(checkId)) {
        if (onlyTargetId === undefined || targetKey(alert.target) === onlyTargetId) close(alert);
      }
    },

    /** Keeps the name and severity shown on active alerts in step with an edited check. */
    relabel(check: Check): void {
      for (const alert of active(check.id)) {
        if (alert.checkName !== check.name || alert.severity !== check.severity) changed({ ...alert, checkName: check.name, severity: check.severity });
      }
    },

    summary(): AlertSummary {
      const out: AlertSummary = { open: 0, acknowledged: 0, bySeverity: { info: 0, warning: 0, critical: 0 } };
      for (const alert of store.listAlerts({ status: 'active', limit: 2000 })) {
        if (alert.status === 'open') out.open++;
        else out.acknowledged++;
        out.bySeverity[alert.severity]++;
      }
      return out;
    },
  };
}

export type AlertManager = ReturnType<typeof createAlertManager>;

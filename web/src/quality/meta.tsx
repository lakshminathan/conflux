import type { ReactNode } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, CircleDashed, Info, XCircle } from 'lucide-react';
import type { Alert, CheckKind, CheckResult, CheckSpec, DataModel, HealthStatus, Row, Severity } from '@conflux/shared';

export const SEVERITIES: Severity[] = ['critical', 'warning', 'info'];

export const SEVERITY_META: Record<Severity, { label: string; badge: string; meaning: string }> = {
  critical: { label: 'Critical', badge: 'red', meaning: 'Data or delivery is broken — someone should act now.' },
  warning: { label: 'Warning', badge: 'amber', meaning: 'Something is off and should be looked at soon.' },
  info: { label: 'Info', badge: 'blue', meaning: 'Worth knowing, no action expected.' },
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  const m = SEVERITY_META[severity] ?? SEVERITY_META.info;
  const Icon = severity === 'critical' ? AlertOctagon : severity === 'warning' ? AlertTriangle : Info;
  return (
    <span className={`badge ${m.badge}`}>
      <Icon size={12} aria-hidden="true" /> {m.label}
    </span>
  );
}

const HEALTH: Record<HealthStatus, { label: string; badge: string }> = {
  healthy: { label: 'Healthy', badge: 'green' },
  degraded: { label: 'Degraded', badge: 'amber' },
  failing: { label: 'Failing', badge: 'red' },
  idle: { label: 'Idle', badge: '' },
};

export function HealthPill({ health }: { health: HealthStatus }) {
  const m = HEALTH[health] ?? HEALTH.idle;
  return (
    <span className={`badge ${m.badge}`}>
      <span className="dot" aria-hidden="true" /> {m.label}
    </span>
  );
}

export function ResultBadge({ status }: { status: CheckResult['status'] }) {
  if (status === 'pass')
    return (
      <span className="badge green">
        <CheckCircle2 size={12} aria-hidden="true" /> Pass
      </span>
    );
  if (status === 'fail')
    return (
      <span className="badge red">
        <XCircle size={12} aria-hidden="true" /> Fail
      </span>
    );
  return (
    <span className="badge amber">
      <CircleDashed size={12} aria-hidden="true" /> Error
    </span>
  );
}

export type KindGroup = 'Data rules' | 'Delivery' | 'Integration health';

export const KIND_META: Record<CheckKind, { label: string; group: KindGroup; guards: string; target: 'model' | 'pipeline' | 'connection' }> = {
  row_rule: {
    label: 'Row rule',
    group: 'Data rules',
    guards: 'Guards against records that break a business rule you write as an expression, such as a negative weight or an ETA before departure.',
    target: 'model',
  },
  bounds: {
    label: 'Bounds',
    group: 'Data rules',
    guards: 'Guards against a number or date drifting outside the range you consider plausible.',
    target: 'model',
  },
  required: {
    label: 'Required fields',
    group: 'Data rules',
    guards: 'Guards against records arriving with important fields empty.',
    target: 'model',
  },
  freshness: {
    label: 'Freshness',
    group: 'Delivery',
    guards: 'Guards against a model silently going stale because nothing has been written for too long.',
    target: 'model',
  },
  volume: {
    label: 'Volume',
    group: 'Delivery',
    guards: 'Guards against a run writing far fewer or far more rows than a normal run does.',
    target: 'pipeline',
  },
  run_failure: {
    label: 'Run failures',
    group: 'Integration health',
    guards: 'Guards against an integration failing several runs in a row without anyone noticing.',
    target: 'pipeline',
  },
  error_rate: {
    label: 'Error rate',
    group: 'Integration health',
    guards: 'Guards against too large a share of rows being rejected or failing in a transform during a run.',
    target: 'pipeline',
  },
  connection: {
    label: 'Connection',
    group: 'Integration health',
    guards: 'Guards against a source system becoming unreachable, by probing its connectivity test on a timer.',
    target: 'connection',
  },
};

export const KIND_GROUPS: { group: KindGroup; kinds: CheckKind[] }[] = [
  { group: 'Data rules', kinds: ['row_rule', 'bounds', 'required'] },
  { group: 'Delivery', kinds: ['freshness', 'volume'] },
  { group: 'Integration health', kinds: ['run_failure', 'error_rate', 'connection'] },
];

export interface Names {
  models: Map<string, string>;
  pipelines: Map<string, string>;
  connections: Map<string, string>;
}

/** Where a check points, as text and (when it is one thing) as an in-app link. */
export function specTarget(spec: CheckSpec, names: Names): { text: string; href?: string } {
  switch (spec.kind) {
    case 'row_rule':
    case 'bounds':
    case 'required':
    case 'freshness':
      return { text: names.models.get(spec.modelId) ?? 'Deleted model', href: '/models' };
    case 'volume':
      return { text: names.pipelines.get(spec.pipelineId) ?? 'Deleted pipeline', href: `/pipelines/${encodeURIComponent(spec.pipelineId)}` };
    case 'run_failure':
    case 'error_rate':
      return spec.pipelineId
        ? { text: names.pipelines.get(spec.pipelineId) ?? 'Deleted pipeline', href: `/pipelines/${encodeURIComponent(spec.pipelineId)}` }
        : { text: 'All pipelines' };
    case 'connection':
      return spec.connectionId
        ? { text: names.connections.get(spec.connectionId) ?? 'Deleted connection', href: '/connections' }
        : { text: 'All connections' };
  }
}

export function alertTargetHref(target: Alert['target']): string | undefined {
  if (target.pipelineId) return `/pipelines/${encodeURIComponent(target.pipelineId)}`;
  if (target.modelId) return '/models';
  if (target.connectionId) return '/connections';
  return undefined;
}

export function alertTargetKind(target: Alert['target']): string {
  if (target.pipelineId) return 'Pipeline';
  if (target.modelId) return 'Model';
  if (target.connectionId) return 'Connection';
  return 'Target';
}

export function recordTraceHref(modelId: string, key: string): string {
  return `/traceability?model=${encodeURIComponent(modelId)}&key=${encodeURIComponent(key)}`;
}

export function formatAge(sec: number): string {
  if (sec % 86400 === 0) return `${sec / 86400} d`;
  if (sec % 3600 === 0) return `${sec / 3600} h`;
  if (sec % 60 === 0) return `${sec / 60} min`;
  return `${sec} s`;
}

/** One line saying what the check considers right. */
export function describeSpec(spec: CheckSpec): ReactNode {
  const tol = 'tolerancePct' in spec && spec.tolerancePct ? ` (up to ${spec.tolerancePct}% may violate)` : '';
  switch (spec.kind) {
    case 'row_rule':
      return (
        <>
          <code>{spec.expression}</code>
          {tol}
        </>
      );
    case 'bounds': {
      const lo = spec.min !== undefined && spec.min !== '' ? String(spec.min) : undefined;
      const hi = spec.max !== undefined && spec.max !== '' ? String(spec.max) : undefined;
      const range = lo && hi ? `between ${lo} and ${hi}` : lo ? `at least ${lo}` : hi ? `at most ${hi}` : 'unbounded';
      return (
        <>
          <code>{spec.field}</code> {range}
          {tol}
        </>
      );
    }
    case 'required':
      return (
        <>
          {spec.fields.map((f, i) => (
            <span key={f}>
              {i > 0 && ', '}
              <code>{f}</code>
            </span>
          ))}{' '}
          not empty{tol}
        </>
      );
    case 'freshness':
      return <>a write at least every {formatAge(spec.maxAgeSec)}</>;
    case 'volume': {
      const lo = spec.minRows;
      const hi = spec.maxRows;
      return <>{lo != null && hi != null ? `${lo}–${hi}` : lo != null ? `at least ${lo}` : hi != null ? `at most ${hi}` : 'any number of'} rows per run</>;
    }
    case 'run_failure':
      return <>fewer than {spec.consecutive} failed {spec.consecutive === 1 ? 'run' : 'runs in a row'}</>;
    case 'error_rate':
      return <>row errors under {spec.maxErrorPct}% per run</>;
    case 'connection':
      return <>connectivity test passes, probed every {formatAge(spec.intervalSec)}</>;
  }
}

function keyPart(value: unknown): string {
  if (value !== null && typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/**
 * The record key the server derives from a row's primary key: a single field keeps its plain text,
 * composite keys are joined with "|" with "\" and "|" escaped inside each part.
 */
export function recordKeyOf(model: Pick<DataModel, 'primaryKey'>, row: Row): string | undefined {
  const parts = model.primaryKey.map((k) => row[k]);
  if (parts.length === 0 || parts.some((p) => p === undefined || p === null)) return undefined;
  if (parts.length === 1) return keyPart(parts[0]);
  return parts.map((p) => keyPart(p).replace(/[\\|]/g, (c) => `\\${c}`)).join('|');
}

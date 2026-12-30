import type { PipelineRun } from '@conflux/shared';

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function relTime(iso?: string, now = Date.now()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

export function runDuration(run: PipelineRun): string {
  if (!run.finishedAt) return 'running';
  const ms = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) ? fmtMs(Math.max(0, ms)) : '';
}

export function scheduleText(s: { mode: 'manual' | 'interval'; intervalSec?: number }): string {
  if (s.mode === 'manual') return 'Manual';
  const n = s.intervalSec ?? 60;
  if (n % 3600 === 0) return `Every ${n / 3600}h`;
  if (n % 60 === 0) return `Every ${n / 60}m`;
  return `Every ${n}s`;
}

export const isIdent = (s: string): boolean => /^[A-Za-z_]\w*$/.test(s);
/** How a column is referenced in the expression language. */
export const fieldRef = (name: string): string => (isIdent(name) ? name : '`' + name + '`');

export function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

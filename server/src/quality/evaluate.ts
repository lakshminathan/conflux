import { compile, parseDate, toNum, truthy } from '@conflux/shared';
import type { CheckResult, CheckSpec, Connection, DataModel, ModelField, Pipeline, PipelineRun, Row } from '@conflux/shared';
import type { ConnectorRegistry, Store, StoredRecord } from '../contracts.ts';
import { boundValue, MAX_CONSECUTIVE_FAILURES } from './validate.ts';

/**
 * One function per check kind. They are pure (records, runs and the clock are passed in), return what a
 * CheckResult needs, and throw only for a check that cannot be evaluated at all (the caller turns that
 * into a result with status 'error').
 */

export const MAX_SAMPLE_KEYS = 20;
const PROBE_TIMEOUT_MS = 20_000;

export type Outcome = Pick<CheckResult, 'status' | 'message' | 'examined' | 'violations' | 'sampleKeys'>;

type Spec<K extends CheckSpec['kind']> = Extract<CheckSpec, { kind: K }>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function show(value: unknown): string {
  if (typeof value === 'string') return value.length > 60 ? `${value.slice(0, 57)}…` : value;
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

function pct(n: number): string {
  return `${Math.round(n * 10) / 10}%`;
}

/** Applies the tolerance: a share of violating records up to tolerancePct still passes. */
function verdict(examined: number, violations: number, tolerancePct: number | undefined): { status: 'pass' | 'fail'; note: string } {
  if (violations === 0) return { status: 'pass', note: '' };
  const tolerance = tolerancePct ?? 0;
  const share = examined === 0 ? 0 : (violations / examined) * 100;
  if (tolerance > 0 && share <= tolerance) return { status: 'pass', note: ` — ${pct(share)}, within the ${pct(tolerance)} tolerance` };
  return { status: 'fail', note: tolerance > 0 ? ` — ${pct(share)}, above the ${pct(tolerance)} tolerance` : '' };
}

// ───────────── row-level checks (also used to explain a single record) ─────────────

/** Why one record breaks a row-level check, or null when it satisfies it. */
export type RowTest = (data: Row) => string | null;

function isMissing(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function fieldOf(model: DataModel, name: string): ModelField {
  const field = model.fields.find((f) => f.name === name);
  if (!field) throw new Error(`Field "${name}" is no longer part of model "${model.name}"`);
  return field;
}

function comparable(value: unknown, type: ModelField['type']): number | null {
  if (type === 'datetime') return value instanceof Date || typeof value === 'string' || typeof value === 'number' ? (parseDate(value)?.getTime() ?? null) : null;
  return toNum(value);
}

function boundsText(spec: Spec<'bounds'>): string {
  if (spec.min !== undefined && spec.max !== undefined) return `between ${spec.min} and ${spec.max}`;
  return spec.min !== undefined ? `at least ${spec.min}` : `at most ${spec.max}`;
}

/** Builds the per-record test of a row-level check; throws when the check no longer fits the model. */
export function rowTest(spec: CheckSpec, model: DataModel): RowTest | null {
  switch (spec.kind) {
    case 'row_rule': {
      const expr = compile(spec.expression);
      return (data) => {
        try {
          return truthy(expr.evaluate(data)) ? null : `${spec.expression} is not true`;
        } catch (e) {
          // A rule that cannot be evaluated for a record has not been shown to hold for it.
          return `${spec.expression} could not be evaluated: ${e instanceof Error ? e.message : String(e)}`;
        }
      };
    }
    case 'bounds': {
      const field = fieldOf(model, spec.field);
      if (field.type !== 'number' && field.type !== 'datetime') throw new Error(`Field "${field.name}" is now a ${field.type} field; bounds need a number or datetime field`);
      const lo = boundValue(spec.min, field.type);
      const hi = boundValue(spec.max, field.type);
      return (data) => {
        const raw = data[field.name];
        // Absent values are the business of a 'required' check, not of bounds.
        if (isMissing(raw)) return null;
        const value = comparable(raw, field.type);
        if (value === null) return `${field.name} = ${show(raw)} is not a ${field.type === 'datetime' ? 'date/time' : 'number'}`;
        if (lo !== null && value < lo) return `${field.name} = ${show(raw)} is below the minimum ${spec.min}`;
        if (hi !== null && value > hi) return `${field.name} = ${show(raw)} is above the maximum ${spec.max}`;
        return null;
      };
    }
    case 'required': {
      const fields = spec.fields.map((name) => fieldOf(model, name).name);
      return (data) => {
        const missing = fields.filter((name) => isMissing(data[name]));
        return missing.length ? `missing ${missing.join(', ')}` : null;
      };
    }
    default:
      return null;
  }
}

export function evalRowRule(spec: Spec<'row_rule'>, model: DataModel, records: StoredRecord[]): Outcome {
  const test = rowTest(spec, model)!;
  const keys: string[] = [];
  let violations = 0;
  for (const record of records) {
    if (test(record.data) === null) continue;
    violations++;
    if (keys.length < MAX_SAMPLE_KEYS) keys.push(record.key);
  }
  if (records.length === 0) return { status: 'pass', message: `${model.name} has no records to examine`, examined: 0, violations: 0 };
  const v = verdict(records.length, violations, spec.tolerancePct);
  const message =
    violations === 0
      ? `All ${plural(records.length, 'record')} satisfy ${spec.expression}`
      : `${violations} of ${plural(records.length, 'record')} violate ${spec.expression}${v.note}; e.g. ${keys.slice(0, 3).join(', ')}`;
  return { status: v.status, message, examined: records.length, violations, ...(keys.length ? { sampleKeys: keys } : {}) };
}

export function evalBounds(spec: Spec<'bounds'>, model: DataModel, records: StoredRecord[]): Outcome {
  const field = fieldOf(model, spec.field);
  const test = rowTest(spec, model)!;
  const lo = boundValue(spec.min, field.type);
  const hi = boundValue(spec.max, field.type);
  const keys: string[] = [];
  let violations = 0;
  let nulls = 0;
  let worst: { key: string; raw: unknown; distance: number } | undefined;
  for (const record of records) {
    const raw = record.data[field.name];
    if (isMissing(raw)) {
      nulls++;
      continue;
    }
    if (test(record.data) === null) continue;
    violations++;
    if (keys.length < MAX_SAMPLE_KEYS) keys.push(record.key);
    const value = comparable(raw, field.type);
    // A value that is not comparable at all is further out than any number.
    const distance = value === null ? Infinity : lo !== null && value < lo ? lo - value : hi !== null && value > hi ? value - hi : 0;
    if (!worst || distance > worst.distance) worst = { key: record.key, raw, distance };
  }
  if (records.length === 0) return { status: 'pass', message: `${model.name} has no records to examine`, examined: 0, violations: 0 };
  const range = `${field.name} ${boundsText(spec)}`;
  const v = verdict(records.length, violations, spec.tolerancePct);
  const empty = nulls ? ` (${plural(nulls, 'record has', 'records have')} no value and ${nulls === 1 ? 'is' : 'are'} not counted)` : '';
  const message =
    violations === 0
      ? `All ${plural(records.length, 'record')} have ${range}${empty}`
      : `${violations} of ${plural(records.length, 'record')} violate ${range}${v.note}; worst: ${worst!.key} = ${show(worst!.raw)}`;
  return { status: v.status, message, examined: records.length, violations, ...(keys.length ? { sampleKeys: keys } : {}) };
}

export function evalRequired(spec: Spec<'required'>, model: DataModel, records: StoredRecord[]): Outcome {
  const fields = spec.fields.map((name) => fieldOf(model, name).name);
  const perField = new Map<string, number>(fields.map((name) => [name, 0]));
  const keys: string[] = [];
  let violations = 0;
  for (const record of records) {
    let missing = false;
    for (const name of fields) {
      if (!isMissing(record.data[name])) continue;
      perField.set(name, perField.get(name)! + 1);
      missing = true;
    }
    if (!missing) continue;
    violations++;
    if (keys.length < MAX_SAMPLE_KEYS) keys.push(record.key);
  }
  if (records.length === 0) return { status: 'pass', message: `${model.name} has no records to examine`, examined: 0, violations: 0 };
  const v = verdict(records.length, violations, spec.tolerancePct);
  const breakdown = [...perField].filter(([, n]) => n > 0).map(([name, n]) => `${name} (${n})`).join(', ');
  const message =
    violations === 0
      ? `All ${plural(records.length, 'record')} have ${fields.join(', ')}`
      : `${violations} of ${plural(records.length, 'record')} ${violations === 1 ? 'is' : 'are'} missing required values: ${breakdown}${v.note}; e.g. ${keys.slice(0, 3).join(', ')}`;
  return { status: v.status, message, examined: records.length, violations, ...(keys.length ? { sampleKeys: keys } : {}) };
}

// ───────────── freshness ─────────────

function age(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 120) return `${sec}s`;
  if (sec < 7200) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86_400)} days`;
}

export function evalFreshness(spec: Spec<'freshness'>, model: DataModel, latestWriteAt: string | undefined, now: number): Outcome {
  const limit = age(spec.maxAgeSec * 1000);
  if (!latestWriteAt) {
    // A model that holds nothing is as old as the moment it was created (or emptied): a brand-new model is not stale yet.
    const since = Date.parse(model.updatedAt || model.createdAt);
    const waited = Number.isNaN(since) ? Infinity : now - since;
    const stale = waited > spec.maxAgeSec * 1000;
    return {
      status: stale ? 'fail' : 'pass',
      message: stale
        ? `${model.name} holds no records and has not received a write${Number.isFinite(waited) ? ` in ${age(waited)}` : ''}; the limit is ${limit}`
        : `${model.name} holds no records yet; it was set up ${age(waited)} ago (limit ${limit})`,
      examined: 1,
      violations: stale ? 1 : 0,
    };
  }
  const elapsed = now - Date.parse(latestWriteAt);
  const stale = elapsed > spec.maxAgeSec * 1000;
  return {
    status: stale ? 'fail' : 'pass',
    message: stale
      ? `${model.name} last received a write ${age(elapsed)} ago (at ${latestWriteAt}); the limit is ${limit}`
      : `${model.name} received a write ${age(elapsed)} ago (limit ${limit})`,
    examined: 1,
    violations: stale ? 1 : 0,
  };
}

// ───────────── pipeline checks (runs are newest first) ─────────────

const finished = (runs: PipelineRun[]) => runs.filter((r) => r.status !== 'running');

/** Rows a run handed to its destination nodes — unlike rowsWritten this also counts records that were already up to date. */
export function rowsDelivered(pipeline: Pick<Pipeline, 'nodes'>, run: PipelineRun): number {
  let rows = 0;
  for (const node of pipeline.nodes) if (node.kind === 'destination') rows += run.nodeStats[node.id]?.rowsOut ?? 0;
  return rows;
}

export function evalVolume(spec: Spec<'volume'>, pipeline: Pipeline, runs: PipelineRun[]): Outcome {
  // A failed run delivers nothing by definition; that is what run_failure reports.
  const run = finished(runs).find((r) => r.status === 'success');
  if (!run) return { status: 'pass', message: `"${pipeline.name}" has no successful run to measure yet`, examined: 0, violations: 0 };
  const rows = rowsDelivered(pipeline, run);
  const low = spec.minRows !== undefined && rows < spec.minRows;
  const high = spec.maxRows !== undefined && rows > spec.maxRows;
  const range =
    spec.minRows !== undefined && spec.maxRows !== undefined
      ? `between ${spec.minRows} and ${spec.maxRows}`
      : spec.minRows !== undefined
        ? `at least ${spec.minRows}`
        : `at most ${spec.maxRows}`;
  const what = `The last successful run of "${pipeline.name}" (${run.startedAt}) delivered ${plural(rows, 'row')} to its destination${run.rowsWritten !== rows ? `, ${run.rowsWritten} of them new or changed` : ''}`;
  return {
    status: low || high ? 'fail' : 'pass',
    message: low || high ? `${what}; expected ${range}` : `${what} (expected ${range})`,
    examined: 1,
    violations: low || high ? 1 : 0,
  };
}

export function evalRunFailure(spec: Spec<'run_failure'>, pipeline: Pipeline, runs: PipelineRun[]): Outcome {
  const done = finished(runs);
  if (done.length === 0) return { status: 'pass', message: `"${pipeline.name}" has not run yet`, examined: 0, violations: 0 };
  let streak = 0;
  while (streak < done.length && done[streak].status === 'failed') streak++;
  const examined = Math.min(done.length, Math.max(spec.consecutive, streak));
  if (streak >= spec.consecutive) {
    const more = streak === done.length ? ' or more' : '';
    return {
      status: 'fail',
      message: `"${pipeline.name}" has failed ${streak}${more} times in a row (limit ${spec.consecutive}). Last error: ${done[0].error ?? 'unknown error'}`,
      examined,
      violations: streak,
    };
  }
  return {
    status: 'pass',
    message: streak === 0 ? `The last run of "${pipeline.name}" succeeded` : `"${pipeline.name}" failed ${plural(streak, 'time')} in a row; the limit is ${spec.consecutive}`,
    examined,
    violations: streak,
  };
}

export function evalErrorRate(spec: Spec<'error_rate'>, pipeline: Pipeline, runs: PipelineRun[]): Outcome {
  const run = finished(runs)[0];
  if (!run) return { status: 'pass', message: `"${pipeline.name}" has not run yet`, examined: 0, violations: 0 };
  let read = 0;
  let errors = 0;
  let firstError: string | undefined;
  for (const node of pipeline.nodes) {
    const stats = run.nodeStats[node.id];
    if (!stats) continue;
    if (node.kind === 'source') read += stats.rowsOut;
    errors += stats.errors;
    if (stats.errors > 0) firstError ??= `${node.label}: ${stats.error ?? 'unknown error'}`;
  }
  const rate = errors === 0 ? 0 : read === 0 ? 100 : Math.min(100, (errors / read) * 100);
  const over = rate > spec.maxErrorPct;
  const base = `The last run of "${pipeline.name}" had ${plural(errors, 'row error')} for ${plural(read, 'row')} read (${pct(rate)})`;
  return {
    status: over ? 'fail' : 'pass',
    message: over ? `${base}; the limit is ${pct(spec.maxErrorPct)}. First error — ${firstError}` : `${base}; the limit is ${pct(spec.maxErrorPct)}`,
    examined: read,
    violations: errors,
  };
}

// ───────────── connection probe ─────────────

export async function evalConnection(connection: Connection, connectors: ConnectorRegistry): Promise<Outcome & { probe: { ok: boolean; message: string } }> {
  const connector = connectors[connection.kind];
  if (!connector) throw new Error(`No connector is registered for kind "${connection.kind}"`);
  let timer: NodeJS.Timeout | undefined;
  let ok = false;
  let message: string;
  try {
    const outcome = await Promise.race([
      connector.test(connection.config),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Connection test timed out after ${PROBE_TIMEOUT_MS / 1000}s`)), PROBE_TIMEOUT_MS);
      }),
    ]);
    ok = outcome.ok === true;
    message = outcome.message || (ok ? 'Connected' : 'Connection failed');
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  } finally {
    clearTimeout(timer);
  }
  return {
    status: ok ? 'pass' : 'fail',
    message: ok ? `"${connection.name}" is reachable: ${message}` : `"${connection.name}" failed its connectivity test: ${message}`,
    examined: 1,
    violations: ok ? 0 : 1,
    probe: { ok, message },
  };
}

// ───────────── dispatch ─────────────

export interface EvalContext {
  store: Store;
  connectors: ConnectorRegistry;
  now?: () => number;
  /** Record connection probes as the connection's last test (off for dry runs, which must store nothing). */
  recordProbes?: boolean;
}

export interface EvalScope {
  /** Restrict a fanned-out check to one pipeline or connection. */
  targetId?: string;
}

const RUNS_EXAMINED = 50;
/** Runs loaded on top of a run_failure streak, so runs still in progress do not hide the end of it. */
const RUNS_MARGIN = 10;

function errorResult(checkId: string, at: string, e: unknown, targetId?: string): CheckResult {
  const message = e instanceof Error ? e.message : String(e);
  return { checkId, status: 'error', evaluatedAt: at, message: `The check could not be evaluated: ${message}`, examined: 0, violations: 0, ...(targetId ? { targetId } : {}) };
}

/**
 * Evaluates one check. Never throws: anything that goes wrong becomes a result with status 'error'.
 * Model checks give one result; pipeline and connection checks give one per target, each with `targetId`.
 */
export async function evaluateCheck(check: { id: string; spec: CheckSpec }, ctx: EvalContext, scope: EvalScope = {}): Promise<CheckResult[]> {
  const { store, connectors } = ctx;
  const now = ctx.now ? ctx.now() : Date.now();
  const at = new Date(now).toISOString();
  const spec = check.spec;
  const result = (outcome: Outcome, targetId?: string): CheckResult => ({ checkId: check.id, evaluatedAt: at, ...outcome, ...(targetId ? { targetId } : {}) });

  try {
    switch (spec.kind) {
      case 'row_rule':
      case 'bounds':
      case 'required':
      case 'freshness': {
        const model = store.getModel(spec.modelId);
        if (!model) throw new Error(`Model ${spec.modelId} no longer exists`);
        if (spec.kind === 'freshness') return [result(evalFreshness(spec, model, store.latestRecordAt(model.id), now))];
        const records = store.allRecords(model.id);
        if (spec.kind === 'row_rule') return [result(evalRowRule(spec, model, records))];
        if (spec.kind === 'bounds') return [result(evalBounds(spec, model, records))];
        return [result(evalRequired(spec, model, records))];
      }
      case 'volume':
      case 'run_failure':
      case 'error_rate': {
        let pipelines: Pipeline[];
        if (spec.pipelineId) {
          const pipeline = store.getPipeline(spec.pipelineId);
          if (!pipeline) throw new Error(`Pipeline ${spec.pipelineId} no longer exists`);
          pipelines = [pipeline];
        } else {
          pipelines = store.listPipelines();
        }
        if (scope.targetId) pipelines = pipelines.filter((p) => p.id === scope.targetId);
        return pipelines.map((pipeline) => {
          try {
            // A check stored before the limit existed must say so instead of passing forever.
            if (spec.kind === 'run_failure' && spec.consecutive > MAX_CONSECUTIVE_FAILURES) {
              throw new Error(`consecutive is ${spec.consecutive}, but at most ${MAX_CONSECUTIVE_FAILURES} failures in a row can be observed; lower it`);
            }
            const wanted = spec.kind === 'run_failure' ? Math.max(RUNS_EXAMINED, spec.consecutive + RUNS_MARGIN) : RUNS_EXAMINED;
            const runs = store.listRuns(pipeline.id, wanted);
            const outcome =
              spec.kind === 'volume' ? evalVolume(spec, pipeline, runs) : spec.kind === 'run_failure' ? evalRunFailure(spec, pipeline, runs) : evalErrorRate(spec, pipeline, runs);
            return result(outcome, pipeline.id);
          } catch (e) {
            return errorResult(check.id, at, e, pipeline.id);
          }
        });
      }
      case 'connection': {
        let ids: string[];
        if (spec.connectionId) {
          if (!store.getConnection(spec.connectionId)) throw new Error(`Connection ${spec.connectionId} no longer exists`);
          ids = [spec.connectionId];
        } else {
          ids = store.listConnections().map((c) => c.id);
        }
        if (scope.targetId) ids = ids.filter((id) => id === scope.targetId);
        const probed = await Promise.all(
          ids.map(async (id): Promise<CheckResult | null> => {
            try {
              const connection = store.getConnection(id, { unmasked: true });
              if (!connection) throw new Error(`Connection ${id} no longer exists`);
              const { probe, ...outcome } = await evalConnection(connection, connectors);
              // The probe can take a while; a connection deleted meanwhile has no result to report.
              if (!store.getConnection(id)) return null;
              const probedAt = new Date(ctx.now ? ctx.now() : Date.now()).toISOString();
              // The probe is a real connectivity test, so the Connections page shows it too.
              if (ctx.recordProbes) store.setConnectionTest(id, { ...probe, at: probedAt });
              return { ...result(outcome, id), evaluatedAt: probedAt };
            } catch (e) {
              return errorResult(check.id, at, e, id);
            }
          }),
        );
        return probed.filter((r): r is CheckResult => r !== null);
      }
      default:
        throw new Error(`Unknown check kind "${String((spec as { kind: unknown }).kind)}"`);
    }
  } catch (e) {
    return [errorResult(check.id, at, e)];
  }
}

/** Target ids a row-level or freshness check is about, for alerts. */
export function modelIdOf(spec: CheckSpec): string | undefined {
  return 'modelId' in spec ? spec.modelId : undefined;
}

import { compile, parseDate, toNum } from '@conflux/shared';
import type { AlertChannelDraft, CheckDraft, CheckKind, CheckSpec, DataModel, ModelField, Severity } from '@conflux/shared';
import { HttpError } from '../contracts.ts';
import type { Store } from '../contracts.ts';
import { MAX_RUNS_PER_PIPELINE } from '../store.ts';

export const SEVERITIES: Severity[] = ['info', 'warning', 'critical'];
export const CHECK_KINDS: CheckKind[] = ['row_rule', 'bounds', 'required', 'freshness', 'volume', 'run_failure', 'error_rate', 'connection'];
export const MIN_CONNECTION_INTERVAL_SEC = 15;
/**
 * The longest failure streak a run_failure check can ask for. The store keeps MAX_RUNS_PER_PIPELINE runs per
 * pipeline, some of which may still be in progress, so a longer streak could never be observed and the check
 * would silently never fire.
 */
export const MAX_CONSECUTIVE_FAILURES = MAX_RUNS_PER_PIPELINE - 10;

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bad(message: string): never {
  throw new HttpError(400, message);
}

function severityOf(value: unknown, what: string): Severity {
  if (!SEVERITIES.includes(value as Severity)) bad(`"${what}" must be one of: ${SEVERITIES.join(', ')}`);
  return value as Severity;
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function finiteNumber(value: unknown, what: string): number {
  const n = typeof value === 'string' ? toNum(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) bad(`${what} must be a number`);
  return n as number;
}

function requireModel(store: Store, spec: Obj): DataModel {
  if (typeof spec.modelId !== 'string' || !spec.modelId) bad('spec.modelId is required: choose the model this check applies to');
  const model = store.getModel(spec.modelId as string);
  if (!model) bad(`Unknown model "${String(spec.modelId)}"`);
  return model as DataModel;
}

function requireField(model: DataModel, name: unknown): ModelField {
  if (typeof name !== 'string' || !name.trim()) bad('A field name is required');
  const field = model.fields.find((f) => f.name === (name as string).trim());
  if (!field) bad(`Field "${String(name)}" is not a field of model "${model.name}"`);
  return field as ModelField;
}

function optionalPipeline(store: Store, spec: Obj, required: boolean): string | undefined {
  if (isBlank(spec.pipelineId)) {
    if (required) bad('spec.pipelineId is required: choose the pipeline this check applies to');
    return undefined;
  }
  if (typeof spec.pipelineId !== 'string' || !store.getPipeline(spec.pipelineId)) bad(`Unknown pipeline "${String(spec.pipelineId)}"`);
  return spec.pipelineId as string;
}

function tolerance(spec: Obj): { tolerancePct?: number } {
  if (isBlank(spec.tolerancePct)) return {};
  const pct = finiteNumber(spec.tolerancePct, 'tolerancePct');
  if (pct < 0 || pct > 100) bad('tolerancePct must be between 0 and 100');
  return pct === 0 ? {} : { tolerancePct: pct };
}

/** A bound as it will be compared: a number for number fields, an instant (kept as the user's text) for datetime fields. */
function bound(value: unknown, field: ModelField, side: 'min' | 'max'): number | string | undefined {
  if (isBlank(value)) return undefined;
  if (field.type === 'number') return finiteNumber(value, `${side} for the number field "${field.name}"`);
  if (typeof value !== 'string' && typeof value !== 'number') bad(`${side} for the datetime field "${field.name}" must be a date/time`);
  if (parseDate(value) === null) bad(`${side} "${String(value)}" is not a date/time the datetime field "${field.name}" can be compared with`);
  return value as number | string;
}

/** Bounds as comparable numbers (epoch milliseconds for datetime fields). */
export function boundValue(value: number | string | undefined, type: ModelField['type']): number | null {
  if (value === undefined || value === null || value === '') return null;
  if (type === 'datetime') return parseDate(value)?.getTime() ?? null;
  return toNum(value);
}

function parseSpec(raw: unknown, store: Store): CheckSpec {
  if (!isObject(raw)) bad('"spec" is required and must be an object');
  const spec = raw as Obj;
  const kind = spec.kind as CheckKind;
  if (!CHECK_KINDS.includes(kind)) bad(`spec.kind "${String(spec.kind)}" is not one of: ${CHECK_KINDS.join(', ')}`);

  switch (kind) {
    case 'row_rule': {
      const model = requireModel(store, spec);
      if (typeof spec.expression !== 'string' || !spec.expression.trim()) bad('A row rule needs an expression that is true for a correct record');
      const expression = spec.expression as string;
      try {
        compile(expression);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const pos = (e as { pos?: unknown }).pos;
        const at = typeof pos === 'number' && !/position \d+/.test(message) ? ` (at position ${pos})` : '';
        bad(`The expression does not compile: ${message}${at}`);
      }
      return { kind, modelId: model.id, expression, ...tolerance(spec) };
    }
    case 'bounds': {
      const model = requireModel(store, spec);
      const field = requireField(model, spec.field);
      if (field.type !== 'number' && field.type !== 'datetime') {
        bad(`Bounds need a number or datetime field; "${field.name}" is a ${field.type} field. Use a row rule for it instead.`);
      }
      const min = bound(spec.min, field, 'min');
      const max = bound(spec.max, field, 'max');
      if (min === undefined && max === undefined) bad('Bounds need a min, a max or both');
      const lo = boundValue(min, field.type);
      const hi = boundValue(max, field.type);
      if (lo !== null && hi !== null && lo > hi) bad(`min (${String(min)}) is greater than max (${String(max)})`);
      return { kind, modelId: model.id, field: field.name, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...tolerance(spec) };
    }
    case 'required': {
      const model = requireModel(store, spec);
      if (!Array.isArray(spec.fields) || spec.fields.length === 0) bad('List at least one field that must be present');
      const fields = [...new Set((spec.fields as unknown[]).map((name) => requireField(model, name).name))];
      return { kind, modelId: model.id, fields, ...tolerance(spec) };
    }
    case 'freshness': {
      const model = requireModel(store, spec);
      const maxAgeSec = finiteNumber(spec.maxAgeSec, 'maxAgeSec');
      if (maxAgeSec <= 0) bad('maxAgeSec must be greater than 0');
      return { kind, modelId: model.id, maxAgeSec };
    }
    case 'volume': {
      const pipelineId = optionalPipeline(store, spec, true) as string;
      const minRows = isBlank(spec.minRows) ? undefined : finiteNumber(spec.minRows, 'minRows');
      const maxRows = isBlank(spec.maxRows) ? undefined : finiteNumber(spec.maxRows, 'maxRows');
      if (minRows === undefined && maxRows === undefined) bad('A volume check needs minRows, maxRows or both');
      if ((minRows !== undefined && minRows < 0) || (maxRows !== undefined && maxRows < 0)) bad('minRows and maxRows cannot be negative');
      if (minRows !== undefined && maxRows !== undefined && minRows > maxRows) bad(`minRows (${minRows}) is greater than maxRows (${maxRows})`);
      return { kind, pipelineId, ...(minRows !== undefined ? { minRows } : {}), ...(maxRows !== undefined ? { maxRows } : {}) };
    }
    case 'run_failure': {
      const pipelineId = optionalPipeline(store, spec, false);
      const consecutive = finiteNumber(spec.consecutive, 'consecutive');
      if (!Number.isInteger(consecutive) || consecutive < 1) bad('consecutive must be a whole number of at least 1');
      if (consecutive > MAX_CONSECUTIVE_FAILURES) {
        bad(`consecutive cannot be more than ${MAX_CONSECUTIVE_FAILURES}: only the latest ${MAX_RUNS_PER_PIPELINE} runs of a pipeline are kept, so a longer streak could never be seen`);
      }
      return { kind, ...(pipelineId ? { pipelineId } : {}), consecutive };
    }
    case 'error_rate': {
      const pipelineId = optionalPipeline(store, spec, false);
      const maxErrorPct = finiteNumber(spec.maxErrorPct, 'maxErrorPct');
      if (maxErrorPct < 0 || maxErrorPct > 100) bad('maxErrorPct must be between 0 and 100');
      return { kind, ...(pipelineId ? { pipelineId } : {}), maxErrorPct };
    }
    case 'connection': {
      let connectionId: string | undefined;
      if (!isBlank(spec.connectionId)) {
        if (typeof spec.connectionId !== 'string' || !store.getConnection(spec.connectionId)) bad(`Unknown connection "${String(spec.connectionId)}"`);
        connectionId = spec.connectionId as string;
      }
      const intervalSec = finiteNumber(spec.intervalSec, 'intervalSec');
      if (intervalSec <= 0) bad('intervalSec must be greater than 0');
      // Probing a real system more often than this is rarely welcome; shorter values are raised, not refused.
      return { kind, ...(connectionId ? { connectionId } : {}), intervalSec: Math.max(MIN_CONNECTION_INTERVAL_SEC, Math.round(intervalSec)) };
    }
  }
}

/** Validates a CheckDraft against the current models, pipelines and connections. Throws HttpError(400) with a specific message. */
export function parseCheckDraft(raw: unknown, store: Store): CheckDraft {
  if (!isObject(raw)) bad('Request body must be a JSON object');
  const body = raw as Obj;
  if (typeof body.name !== 'string' || !body.name.trim()) bad('"name" is required and must be a non-empty string');
  if (body.description !== undefined && body.description !== null && typeof body.description !== 'string') bad('"description" must be a string');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') bad('"enabled" must be a boolean');
  const draft: CheckDraft = {
    name: (body.name as string).trim(),
    severity: severityOf(body.severity, 'severity'),
    enabled: body.enabled !== false,
    spec: parseSpec(body.spec, store),
  };
  if (typeof body.description === 'string' && body.description.trim()) draft.description = body.description.trim();
  return draft;
}

export function parseChannelDraft(raw: unknown): AlertChannelDraft {
  if (!isObject(raw)) bad('Request body must be a JSON object');
  const body = raw as Obj;
  if (typeof body.name !== 'string' || !body.name.trim()) bad('"name" is required and must be a non-empty string');
  if (body.type !== undefined && body.type !== 'webhook') bad('"type" must be "webhook"');
  if (typeof body.url !== 'string' || !body.url.trim()) bad('"url" is required: the address the alert is POSTed to');
  let url: URL;
  try {
    url = new URL((body.url as string).trim());
  } catch {
    bad(`"${String(body.url)}" is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') bad('The webhook URL must start with http:// or https://');
  if (url.username || url.password) bad('Webhook URLs with embedded credentials are not supported');
  for (const key of ['notifyResolved', 'enabled'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') bad(`"${key}" must be a boolean`);
  }
  return {
    name: (body.name as string).trim(),
    type: 'webhook',
    url: url.toString(),
    minSeverity: body.minSeverity === undefined ? 'info' : severityOf(body.minSeverity, 'minSeverity'),
    notifyResolved: body.notifyResolved === true,
    enabled: body.enabled !== false,
  };
}

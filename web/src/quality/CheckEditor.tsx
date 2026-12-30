import { useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, FlaskConical } from 'lucide-react';
import type { Check, CheckDraft, CheckKind, CheckResult, CheckSpec, ColumnInfo, Connection, DataModel, Pipeline, Severity } from '@conflux/shared';
import { parseDate } from '@conflux/shared';
import { api } from '../api.ts';
import { ExprEditor } from '../builder/ExprEditor.tsx';
import '../builder/builder.css'; // the expression editor's own styles (pb-expr-*)
import { ErrorBanner } from '../components/Feedback.tsx';
import { Modal } from '../components/Modal.tsx';
import { errorMessage } from '../components/useAsync.ts';
import { KIND_GROUPS, KIND_META, ResultBadge, SEVERITIES, SEVERITY_META, recordTraceHref } from './meta.tsx';

type Unit = 's' | 'min' | 'h' | 'd';
const UNIT_SEC: Record<Unit, number> = { s: 1, min: 60, h: 3600, d: 86400 };
/** The server's limit for run_failure (quality/validate.ts): a longer streak than the kept run history cannot be observed. */
const MAX_CONSECUTIVE = 90;
const UNIT_LABEL: Record<Unit, string> = { s: 'seconds', min: 'minutes', h: 'hours', d: 'days' };

interface StoredBound {
  value: number | string;
  shown: string;
}

interface Form {
  kind: CheckKind;
  name: string;
  nameEdited: boolean;
  description: string;
  severity: Severity;
  enabled: boolean;
  modelId: string;
  /** '' means every pipeline / every connection where the contract allows it. */
  pipelineId: string;
  connectionId: string;
  expression: string;
  field: string;
  min: string;
  max: string;
  /**
   * The datetime bounds of the check being edited, exactly as stored, with the text the inputs were given for
   * them. A bound the user leaves alone is saved back unchanged: the inputs cannot show seconds below the minute
   * the stored value may carry, a zone-less string or epoch seconds, so rebuilding it from them would alter it.
   */
  storedBounds?: { modelId: string; field: string; min?: StoredBound; max?: StoredBound };
  fields: string[];
  tolerance: string;
  ageValue: string;
  ageUnit: Unit;
  minRows: string;
  maxRows: string;
  consecutive: string;
  maxErrorPct: string;
  intervalValue: string;
  intervalUnit: Unit;
}

function splitSeconds(sec: number): { value: string; unit: Unit } {
  for (const unit of ['d', 'h', 'min'] as Unit[]) {
    if (sec >= UNIT_SEC[unit] && sec % UNIT_SEC[unit] === 0) return { value: String(sec / UNIT_SEC[unit]), unit };
  }
  return { value: String(sec), unit: 's' };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
/**
 * A stored datetime bound → value for <input type="datetime-local"> in the browser's zone. Read with the same
 * parseDate the server compares bounds with (zone-less text is UTC, small numbers are epoch seconds), so the
 * input shows the instant the server means.
 */
function toLocalInput(v: string | number | undefined): string {
  if (v === undefined || v === '') return '';
  const d = parseDate(v);
  if (d === null || Number.isNaN(d.getTime())) return '';
  const seconds = d.getSeconds() === 0 ? '' : `:${pad(d.getSeconds())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${seconds}`;
}

/** One datetime bound of the form: the stored value when the input still shows what it was given, else the input's local time. */
function dateBound(text: string, stored: StoredBound | undefined): { value?: number | string; time?: number; invalid?: boolean } {
  if (stored && text === stored.shown) {
    const at = parseDate(stored.value);
    return { value: stored.value, ...(at ? { time: at.getTime() } : {}) };
  }
  if (!text) return {};
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? { invalid: true } : { value: at.toISOString(), time: at.getTime() };
}

function blankForm(kind: CheckKind, models: DataModel[], pipelines: Pipeline[]): Form {
  return {
    kind,
    name: '',
    nameEdited: false,
    description: '',
    severity: kind === 'run_failure' || kind === 'connection' ? 'critical' : 'warning',
    enabled: true,
    modelId: models[0]?.id ?? '',
    pipelineId: kind === 'volume' ? (pipelines[0]?.id ?? '') : '',
    connectionId: '',
    expression: '',
    field: '',
    min: '',
    max: '',
    fields: [],
    tolerance: '0',
    ageValue: '15',
    ageUnit: 'min',
    minRows: '1',
    maxRows: '',
    consecutive: '2',
    maxErrorPct: '5',
    intervalValue: '5',
    intervalUnit: 'min',
  };
}

function formFromCheck(check: Check, models: DataModel[], pipelines: Pipeline[]): Form {
  const f = blankForm(check.spec.kind, models, pipelines);
  f.name = check.name;
  f.nameEdited = true;
  f.description = check.description ?? '';
  f.severity = check.severity;
  f.enabled = check.enabled;
  const spec = check.spec;
  switch (spec.kind) {
    case 'row_rule':
      f.modelId = spec.modelId;
      f.expression = spec.expression;
      f.tolerance = String(spec.tolerancePct ?? 0);
      break;
    case 'bounds': {
      f.modelId = spec.modelId;
      f.field = spec.field;
      const type = models.find((m) => m.id === spec.modelId)?.fields.find((x) => x.name === spec.field)?.type;
      const conv = (v: number | string | undefined) => (v === undefined ? '' : type === 'datetime' ? toLocalInput(v) : String(v));
      f.min = conv(spec.min);
      f.max = conv(spec.max);
      if (type === 'datetime') {
        f.storedBounds = {
          modelId: spec.modelId,
          field: spec.field,
          ...(spec.min !== undefined ? { min: { value: spec.min, shown: f.min } } : {}),
          ...(spec.max !== undefined ? { max: { value: spec.max, shown: f.max } } : {}),
        };
      }
      f.tolerance = String(spec.tolerancePct ?? 0);
      break;
    }
    case 'required':
      f.modelId = spec.modelId;
      f.fields = [...spec.fields];
      f.tolerance = String(spec.tolerancePct ?? 0);
      break;
    case 'freshness': {
      f.modelId = spec.modelId;
      const s = splitSeconds(spec.maxAgeSec);
      f.ageValue = s.value;
      f.ageUnit = s.unit;
      break;
    }
    case 'volume':
      f.pipelineId = spec.pipelineId;
      f.minRows = spec.minRows == null ? '' : String(spec.minRows);
      f.maxRows = spec.maxRows == null ? '' : String(spec.maxRows);
      break;
    case 'run_failure':
      f.pipelineId = spec.pipelineId ?? '';
      f.consecutive = String(spec.consecutive);
      break;
    case 'error_rate':
      f.pipelineId = spec.pipelineId ?? '';
      f.maxErrorPct = String(spec.maxErrorPct);
      break;
    case 'connection': {
      f.connectionId = spec.connectionId ?? '';
      const s = splitSeconds(spec.intervalSec);
      f.intervalValue = s.value;
      f.intervalUnit = s.unit;
      break;
    }
  }
  return f;
}

function num(text: string): number | undefined {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

function tolerancePct(f: Form): { value?: number; error?: string } {
  const n = num(f.tolerance);
  if (n === undefined || n === 0) return {};
  if (Number.isNaN(n) || n < 0 || n > 100) return { error: 'Tolerance must be a percentage between 0 and 100.' };
  return { value: n };
}

/** Turns the form into the contract's CheckSpec, or says in plain words what is still missing. */
function buildSpec(f: Form, models: DataModel[]): { spec?: CheckSpec; error?: string } {
  const model = models.find((m) => m.id === f.modelId);
  const tol = tolerancePct(f);
  switch (f.kind) {
    case 'row_rule': {
      if (!model) return { error: 'Choose the model whose records are checked.' };
      if (!f.expression.trim()) return { error: 'Write the rule: an expression that is true for a record that is right.' };
      if (tol.error) return { error: tol.error };
      return { spec: { kind: 'row_rule', modelId: model.id, expression: f.expression.trim(), ...(tol.value !== undefined ? { tolerancePct: tol.value } : {}) } };
    }
    case 'bounds': {
      if (!model) return { error: 'Choose the model whose records are checked.' };
      const field = model.fields.find((x) => x.name === f.field);
      if (!field) return { error: 'Choose the number or date field to keep within bounds.' };
      let min: number | string | undefined;
      let max: number | string | undefined;
      if (field.type === 'datetime') {
        const kept = f.storedBounds && f.storedBounds.modelId === model.id && f.storedBounds.field === field.name ? f.storedBounds : undefined;
        const lo = dateBound(f.min, kept?.min);
        const hi = dateBound(f.max, kept?.max);
        if (lo.invalid || hi.invalid) return { error: 'Enter valid dates for the bounds.' };
        if (lo.time !== undefined && hi.time !== undefined && lo.time > hi.time) return { error: 'The earliest date must not be after the latest date.' };
        min = lo.value;
        max = hi.value;
      } else {
        const lo = num(f.min);
        const hi = num(f.max);
        if (Number.isNaN(lo) || Number.isNaN(hi)) return { error: 'Bounds must be numbers.' };
        if (lo !== undefined && hi !== undefined && lo > hi) return { error: 'The minimum must not be greater than the maximum.' };
        min = lo;
        max = hi;
      }
      if (min === undefined && max === undefined) return { error: 'Set a minimum, a maximum, or both.' };
      if (tol.error) return { error: tol.error };
      return {
        spec: {
          kind: 'bounds',
          modelId: model.id,
          field: field.name,
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(tol.value !== undefined ? { tolerancePct: tol.value } : {}),
        },
      };
    }
    case 'required': {
      if (!model) return { error: 'Choose the model whose records are checked.' };
      const fields = f.fields.filter((name) => model.fields.some((x) => x.name === name));
      if (fields.length === 0) return { error: 'Tick at least one field that must not be empty.' };
      if (tol.error) return { error: tol.error };
      return { spec: { kind: 'required', modelId: model.id, fields, ...(tol.value !== undefined ? { tolerancePct: tol.value } : {}) } };
    }
    case 'freshness': {
      if (!model) return { error: 'Choose the model that must keep receiving writes.' };
      const n = num(f.ageValue);
      if (n === undefined || Number.isNaN(n) || n <= 0) return { error: 'Maximum age must be a number greater than zero.' };
      return { spec: { kind: 'freshness', modelId: model.id, maxAgeSec: Math.round(n * UNIT_SEC[f.ageUnit]) } };
    }
    case 'volume': {
      if (!f.pipelineId) return { error: 'Choose the pipeline whose runs are measured.' };
      const lo = num(f.minRows);
      const hi = num(f.maxRows);
      if (Number.isNaN(lo) || Number.isNaN(hi) || (lo !== undefined && lo < 0) || (hi !== undefined && hi < 0)) return { error: 'Row limits must be numbers of zero or more.' };
      if (lo === undefined && hi === undefined) return { error: 'Set a minimum, a maximum, or both.' };
      if (lo !== undefined && hi !== undefined && lo > hi) return { error: 'The minimum must not be greater than the maximum.' };
      return { spec: { kind: 'volume', pipelineId: f.pipelineId, ...(lo !== undefined ? { minRows: lo } : {}), ...(hi !== undefined ? { maxRows: hi } : {}) } };
    }
    case 'run_failure': {
      const n = num(f.consecutive);
      if (n === undefined || Number.isNaN(n) || n < 1 || !Number.isInteger(n)) return { error: 'Consecutive failures must be a whole number of 1 or more.' };
      if (n > MAX_CONSECUTIVE) return { error: `Consecutive failures can be at most ${MAX_CONSECUTIVE}: only the latest 100 runs of a pipeline are kept, so a longer streak could never be seen.` };
      return { spec: { kind: 'run_failure', ...(f.pipelineId ? { pipelineId: f.pipelineId } : {}), consecutive: n } };
    }
    case 'error_rate': {
      const n = num(f.maxErrorPct);
      if (n === undefined || Number.isNaN(n) || n < 0 || n > 100) return { error: 'Maximum error rate must be a percentage between 0 and 100.' };
      return { spec: { kind: 'error_rate', ...(f.pipelineId ? { pipelineId: f.pipelineId } : {}), maxErrorPct: n } };
    }
    case 'connection': {
      const n = num(f.intervalValue);
      if (n === undefined || Number.isNaN(n) || n <= 0) return { error: 'Probe interval must be a number greater than zero.' };
      return { spec: { kind: 'connection', ...(f.connectionId ? { connectionId: f.connectionId } : {}), intervalSec: Math.round(n * UNIT_SEC[f.intervalUnit]) } };
    }
  }
}

function suggestName(f: Form, models: DataModel[], pipelines: Pipeline[], connections: Connection[]): string {
  const model = models.find((m) => m.id === f.modelId)?.name ?? 'Model';
  const pipeline = pipelines.find((p) => p.id === f.pipelineId)?.name ?? 'Any pipeline';
  const connection = connections.find((c) => c.id === f.connectionId)?.name ?? 'Every connection';
  switch (f.kind) {
    case 'row_rule': {
      const e = f.expression.trim().replace(/\s+/g, ' ');
      return e ? `${model}: ${e.length > 48 ? `${e.slice(0, 47)}…` : e}` : `${model}: row rule`;
    }
    case 'bounds': {
      if (!f.field) return `${model}: bounds`;
      const lo = f.min.trim().replace('T', ' ');
      const hi = f.max.trim().replace('T', ' ');
      const range = lo && hi ? `between ${lo} and ${hi}` : lo ? `at least ${lo}` : hi ? `at most ${hi}` : 'within bounds';
      return `${model}: ${f.field} ${range}`;
    }
    case 'required':
      return f.fields.length === 0 ? `${model}: required fields` : `${model}: ${f.fields.slice(0, 3).join(', ')}${f.fields.length > 3 ? ` +${f.fields.length - 3}` : ''} required`;
    case 'freshness':
      return `${model}: updated within ${f.ageValue.trim() || '?'} ${f.ageUnit}`;
    case 'volume': {
      const lo = f.minRows.trim();
      const hi = f.maxRows.trim();
      return `${pipeline}: ${lo && hi ? `${lo}–${hi}` : lo ? `at least ${lo}` : hi ? `at most ${hi}` : 'expected'} rows per run`;
    }
    case 'run_failure':
      return `${pipeline}: ${f.consecutive.trim() || '?'} failed ${f.consecutive.trim() === '1' ? 'run' : 'runs in a row'}`;
    case 'error_rate':
      return `${pipeline}: row errors under ${f.maxErrorPct.trim() || '?'}%`;
    case 'connection':
      return `${connection}: reachable`;
  }
}

function KindPicker({ onPick }: { onPick: (k: CheckKind) => void }) {
  return (
    <div className="ql-kinds">
      {KIND_GROUPS.map((g, gi) => (
        <section key={g.group} aria-labelledby={`ql-kg-${gi}`}>
          <h3 id={`ql-kg-${gi}`} className="eyebrow">
            {g.group}
          </h3>
          <div className="ql-kind-grid">
            {g.kinds.map((k, ki) => (
              <button key={k} type="button" className="ql-kind" onClick={() => onPick(k)} data-autofocus={gi === 0 && ki === 0 ? '' : undefined}>
                <span className="ql-kind-name">{KIND_META[k].label}</span>
                <span className="ql-kind-desc">{KIND_META[k].guards}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function TestResults({ results, modelId }: { results: CheckResult[]; modelId?: string }) {
  if (results.length === 0) return <p className="muted">The check had nothing to evaluate yet (no matching target or no data).</p>;
  return (
    <ul className="ql-test-list">
      {results.map((r, i) => (
        <li key={`${r.targetId ?? ''}:${i}`}>
          <div className="ql-test-top">
            <ResultBadge status={r.status} />
            <span>
              {r.violations} of {r.examined} examined {r.violations === 1 ? 'violates' : 'violate'}
            </span>
          </div>
          <p className="ql-test-msg">{r.message}</p>
          {r.sampleKeys && r.sampleKeys.length > 0 && (
            <div className="ql-keys">
              <span className="faint">Offending records:</span>
              {[...new Set(r.sampleKeys)].map((k) =>
                modelId ? (
                  <Link key={k} to={recordTraceHref(modelId, k)} target="_blank" rel="noreferrer" className="ql-key mono" title="Trace this record in a new tab">
                    {k}
                  </Link>
                ) : (
                  <span key={k} className="ql-key mono">
                    {k}
                  </span>
                ),
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export interface CheckEditorProps {
  /** Existing check to edit; a new check starts at the kind picker. */
  check?: Check;
  models: DataModel[];
  pipelines: Pipeline[];
  connections: Connection[];
  onClose: () => void;
  onSaved: (check: Check) => void;
}

export function CheckEditor({ check, models, pipelines, connections, onClose, onSaved }: CheckEditorProps) {
  const [form, setForm] = useState<Form | undefined>(() => (check ? formFromCheck(check, models, pipelines) : undefined));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [test, setTest] = useState<{ loading: boolean; results?: CheckResult[]; error?: string; stale?: boolean; modelId?: string }>({ loading: false });
  /** Identifies the latest dry run; a response to an earlier one, or to one abandoned by "Change kind", is dropped. */
  const testSeq = useRef(0);
  /** Set by any edit: a dry run that was in flight at the time describes settings that have since changed. */
  const editedSinceTest = useRef(false);
  const uid = useId();
  const id = (s: string) => `${uid}-${s}`;

  function set(patch: Partial<Form>) {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setDirty(true);
    setSaveError(undefined);
    editedSinceTest.current = true;
    setTest((t) => (t.results || t.error ? { ...t, stale: true } : t));
  }

  const model = form ? models.find((m) => m.id === form.modelId) : undefined;
  const exprFields = useMemo<ColumnInfo[]>(() => (model?.fields ?? []).map((x) => ({ name: x.name, type: x.type })), [model]);
  const boundFields = useMemo(() => (model?.fields ?? []).filter((x) => x.type === 'number' || x.type === 'datetime'), [model]);

  if (!form) {
    return (
      <Modal key="kind" title="New check" subtitle="Step 1 of 2 · What should this check guard against?" onClose={onClose} wide>
        <KindPicker
          onPick={(k) => {
            const f = blankForm(k, models, pipelines);
            setForm(f);
          }}
        />
      </Modal>
    );
  }

  const meta = KIND_META[form.kind];
  const built = buildSpec(form, models);
  const suggested = suggestName(form, models, pipelines, connections);
  const name = form.nameEdited ? form.name : suggested;
  const boundField = model?.fields.find((x) => x.name === form.field);
  const isDate = boundField?.type === 'datetime';
  const missingTarget =
    meta.target === 'model' ? models.length === 0 : form.kind === 'volume' ? pipelines.length === 0 : false;

  function draft(): CheckDraft | undefined {
    if (!built.spec) return undefined;
    return { name: name.trim(), description: form!.description.trim() || undefined, severity: form!.severity, enabled: form!.enabled, spec: built.spec };
  }

  async function runTest() {
    const d = draft();
    if (!d) return;
    const run = ++testSeq.current;
    editedSinceTest.current = false;
    // The record links of the result must lead to the model that was tested, whatever the form says later.
    const modelId = 'modelId' in d.spec ? d.spec.modelId : undefined;
    setTest({ loading: true });
    try {
      const results = await api.evaluateCheck({ ...d, name: d.name || 'Draft check' });
      if (testSeq.current === run) setTest({ loading: false, results, modelId, stale: editedSinceTest.current });
    } catch (e) {
      if (testSeq.current === run) setTest({ loading: false, error: errorMessage(e), stale: editedSinceTest.current });
    }
  }

  async function save() {
    const d = draft();
    if (!d) return;
    if (!d.name) {
      setSaveError('Give the check a name.');
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      const saved = check ? await api.updateCheck(check.id, d) : await api.createCheck(d);
      onSaved(saved);
    } catch (e) {
      setSaveError(errorMessage(e));
      setSaving(false);
    }
  }

  const tolerance = (
    <div className="field">
      <label htmlFor={id('tol')}>Tolerance</label>
      <div className="ql-unit">
        <input id={id('tol')} className="input" type="number" min={0} max={100} step="any" value={form.tolerance} onChange={(e) => set({ tolerance: e.target.value })} aria-describedby={id('tol-h')} />
        <span>% of records</span>
      </div>
      <span className="help" id={id('tol-h')}>
        Share of records allowed to break the rule before the check fails. 0 means every record must be right.
      </span>
    </div>
  );

  const modelPicker = (label: string) => (
    <div className="field">
      <label htmlFor={id('model')}>{label}</label>
      <select
        id={id('model')}
        className="select"
        value={form.modelId}
        onChange={(e) => set({ modelId: e.target.value, field: '', fields: [], min: '', max: '' })}
        data-autofocus=""
      >
        {models.length === 0 && <option value="">No models defined</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </div>
  );

  const pipelinePicker = (allowAll: boolean) => (
    <div className="field">
      <label htmlFor={id('pipe')}>Pipeline</label>
      <select id={id('pipe')} className="select" value={form.pipelineId} onChange={(e) => set({ pipelineId: e.target.value })} data-autofocus="">
        {allowAll && <option value="">All pipelines</option>}
        {!allowAll && pipelines.length === 0 && <option value="">No pipelines defined</option>}
        {pipelines.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {allowAll && <span className="help">“All pipelines” also covers pipelines created later; each one gets its own alert.</span>}
    </div>
  );

  return (
    <Modal
      key="form"
      title={check ? `Edit check · ${meta.label}` : `New check · ${meta.label}`}
      subtitle={check ? meta.guards : `Step 2 of 2 · ${meta.guards}`}
      onClose={onClose}
      dirty={dirty}
      wide
      footer={
        <>
          {!check && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setForm(undefined);
                setDirty(false);
                testSeq.current++;
                setTest({ loading: false });
                setSaveError(undefined);
              }}
            >
              <ArrowLeft size={14} aria-hidden="true" /> Change kind
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!built.spec || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : check ? 'Save changes' : 'Create check'}
          </button>
        </>
      }
    >
      {missingTarget && (
        <div className="banner warn" role="status">
          {meta.target === 'model' ? 'There is no model yet. Define one on the Models page first.' : 'There is no pipeline yet. Create one on the Pipelines page first.'}
        </div>
      )}

      <fieldset className="ql-fs">
        <legend>What is right</legend>

        {form.kind === 'row_rule' && (
          <>
            {modelPicker('Model')}
            <div className="field">
              <span className="label" id={id('expr-l')}>
                Rule
              </span>
              <ExprEditor value={form.expression} onChange={(v) => set({ expression: v })} fields={exprFields} placeholder="e.g. weight_kg > 0 and eta >= departed_at" ariaLabel="Rule expression: records are right when this is true" />
              <span className="help ql-right">
                Records are <strong>RIGHT</strong> when this is true. Any record for which it is false, empty or fails to evaluate counts as wrong.
              </span>
            </div>
            {tolerance}
          </>
        )}

        {form.kind === 'bounds' && (
          <>
            <div className="ql-grid2">
              {modelPicker('Model')}
              <div className="field">
                <label htmlFor={id('field')}>Field</label>
                <select id={id('field')} className="select" value={form.field} onChange={(e) => set({ field: e.target.value, min: '', max: '' })}>
                  <option value="">Choose a field…</option>
                  {boundFields.map((x) => (
                    <option key={x.name} value={x.name}>
                      {x.name} ({x.type})
                    </option>
                  ))}
                </select>
                <span className="help">
                  {model && boundFields.length === 0 ? 'This model has no number or datetime field.' : 'Only number and datetime fields can have bounds.'}
                </span>
              </div>
            </div>
            <div className="ql-grid2">
              <div className="field">
                <label htmlFor={id('min')}>{isDate ? 'Not earlier than' : 'Minimum'}</label>
                <input id={id('min')} className="input" type={isDate ? 'datetime-local' : 'number'} step={isDate ? undefined : 'any'} value={form.min} onChange={(e) => set({ min: e.target.value })} disabled={!boundField} />
                <span className="help">Leave empty for no lower bound.</span>
              </div>
              <div className="field">
                <label htmlFor={id('max')}>{isDate ? 'Not later than' : 'Maximum'}</label>
                <input id={id('max')} className="input" type={isDate ? 'datetime-local' : 'number'} step={isDate ? undefined : 'any'} value={form.max} onChange={(e) => set({ max: e.target.value })} disabled={!boundField} />
                <span className="help">Leave empty for no upper bound.{isDate ? ' Times are in your local time zone.' : ''}</span>
              </div>
            </div>
            <span className="help ql-right">
              Records are <strong>RIGHT</strong> when the value is inside these bounds (bounds included).
            </span>
            {tolerance}
          </>
        )}

        {form.kind === 'required' && (
          <>
            {modelPicker('Model')}
            <div className="field" role="group" aria-labelledby={id('req-l')}>
              <span className="label" id={id('req-l')}>
                Fields that must not be empty
              </span>
              {model && model.fields.length > 0 ? (
                <div className="ql-checks">
                  {model.fields.map((x) => (
                    <label key={x.name} className="ql-check">
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={form.fields.includes(x.name)}
                        onChange={(e) => set({ fields: e.target.checked ? [...form.fields, x.name] : form.fields.filter((n) => n !== x.name) })}
                      />
                      <span className="mono">{x.name}</span>
                      <span className="faint">{x.type}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <span className="help">Choose a model to pick its fields.</span>
              )}
              <span className="help ql-right">
                Records are <strong>RIGHT</strong> when every ticked field has a value (not null and not an empty string).
              </span>
            </div>
            {tolerance}
          </>
        )}

        {form.kind === 'freshness' && (
          <div className="ql-grid2">
            {modelPicker('Model')}
            <div className="field">
              <label htmlFor={id('age')}>Maximum age of the last write</label>
              <div className="ql-unit">
                <input id={id('age')} className="input" type="number" min={0} step="any" value={form.ageValue} onChange={(e) => set({ ageValue: e.target.value })} />
                <select className="select" aria-label="Unit of maximum age" value={form.ageUnit} onChange={(e) => set({ ageUnit: e.target.value as Unit })}>
                  {(Object.keys(UNIT_LABEL) as Unit[]).map((u) => (
                    <option key={u} value={u}>
                      {UNIT_LABEL[u]}
                    </option>
                  ))}
                </select>
              </div>
              <span className="help ql-right">
                The model is <strong>RIGHT</strong> when something was written to it within this time.
              </span>
            </div>
          </div>
        )}

        {form.kind === 'volume' && (
          <>
            {pipelinePicker(false)}
            <div className="ql-grid2">
              <div className="field">
                <label htmlFor={id('minrows')}>Minimum rows written per run</label>
                <div className="ql-unit">
                  <input id={id('minrows')} className="input" type="number" min={0} step={1} value={form.minRows} onChange={(e) => set({ minRows: e.target.value })} />
                  <span>rows</span>
                </div>
                <span className="help">Leave empty for no minimum.</span>
              </div>
              <div className="field">
                <label htmlFor={id('maxrows')}>Maximum rows written per run</label>
                <div className="ql-unit">
                  <input id={id('maxrows')} className="input" type="number" min={0} step={1} value={form.maxRows} onChange={(e) => set({ maxRows: e.target.value })} />
                  <span>rows</span>
                </div>
                <span className="help">Leave empty for no maximum.</span>
              </div>
            </div>
            <span className="help ql-right">
              A run is <strong>RIGHT</strong> when the rows it writes fall inside this range.
            </span>
          </>
        )}

        {form.kind === 'run_failure' && (
          <div className="ql-grid2">
            {pipelinePicker(true)}
            <div className="field">
              <label htmlFor={id('consec')}>Alert after</label>
              <div className="ql-unit">
                <input id={id('consec')} className="input" type="number" min={1} max={MAX_CONSECUTIVE} step={1} value={form.consecutive} onChange={(e) => set({ consecutive: e.target.value })} />
                <span>failed runs in a row</span>
              </div>
              <span className="help ql-right">
                A pipeline is <strong>RIGHT</strong> while it has fewer consecutive failures than this. 1 alerts on the first failure.
              </span>
            </div>
          </div>
        )}

        {form.kind === 'error_rate' && (
          <div className="ql-grid2">
            {pipelinePicker(true)}
            <div className="field">
              <label htmlFor={id('errpct')}>Maximum row error rate</label>
              <div className="ql-unit">
                <input id={id('errpct')} className="input" type="number" min={0} max={100} step="any" value={form.maxErrorPct} onChange={(e) => set({ maxErrorPct: e.target.value })} />
                <span>% of rows read</span>
              </div>
              <span className="help ql-right">
                A run is <strong>RIGHT</strong> when row errors divided by rows read stays under this.
              </span>
            </div>
          </div>
        )}

        {form.kind === 'connection' && (
          <div className="ql-grid2">
            <div className="field">
              <label htmlFor={id('conn')}>Connection</label>
              <select id={id('conn')} className="select" value={form.connectionId} onChange={(e) => set({ connectionId: e.target.value })} data-autofocus="">
                <option value="">All connections</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.kind})
                  </option>
                ))}
              </select>
              <span className="help">“All connections” also covers connections created later; each one gets its own alert.</span>
            </div>
            <div className="field">
              <label htmlFor={id('interval')}>Probe every</label>
              <div className="ql-unit">
                <input id={id('interval')} className="input" type="number" min={0} step="any" value={form.intervalValue} onChange={(e) => set({ intervalValue: e.target.value })} />
                <select className="select" aria-label="Unit of probe interval" value={form.intervalUnit} onChange={(e) => set({ intervalUnit: e.target.value as Unit })}>
                  {(Object.keys(UNIT_LABEL) as Unit[]).map((u) => (
                    <option key={u} value={u}>
                      {UNIT_LABEL[u]}
                    </option>
                  ))}
                </select>
              </div>
              <span className="help ql-right">
                A connection is <strong>RIGHT</strong> when its connectivity test passes.
              </span>
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="ql-fs">
        <legend>How it is reported</legend>
        <div className="field">
          <label htmlFor={id('name')}>Name</label>
          <div className="ql-unit">
            <input
              id={id('name')}
              className="input"
              value={name}
              onChange={(e) => set({ name: e.target.value, nameEdited: true })}
              aria-describedby={id('name-h')}
              maxLength={120}
            />
            {form.nameEdited && !check && (
              <button type="button" className="btn sm ghost" onClick={() => set({ nameEdited: false, name: '' })}>
                Use suggestion
              </button>
            )}
          </div>
          <span className="help" id={id('name-h')}>
            {form.nameEdited ? 'Shown on the alert and in notifications.' : 'Suggested from the settings above; type to choose your own.'}
          </span>
        </div>
        <div className="field">
          <label htmlFor={id('desc')}>Description (optional)</label>
          <textarea id={id('desc')} className="textarea ql-desc" value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="Why this matters, or what to do when it fails" />
        </div>
        <div className="field" role="radiogroup" aria-labelledby={id('sev-l')}>
          <span className="label" id={id('sev-l')}>
            Severity when it fails
          </span>
          <div className="ql-sev">
            {SEVERITIES.map((sev) => (
              <label key={sev} className={form.severity === sev ? `ql-sev-opt sev-${sev} on` : `ql-sev-opt sev-${sev}`}>
                <input type="radio" name={id('sev')} value={sev} checked={form.severity === sev} onChange={() => set({ severity: sev })} />
                <span className="ql-sev-name">{SEVERITY_META[sev].label}</span>
                <span className="ql-sev-mean">{SEVERITY_META[sev].meaning}</span>
              </label>
            ))}
          </div>
        </div>
        <label className="ql-check">
          <input type="checkbox" className="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>Enabled — evaluate this check and open alerts</span>
        </label>
      </fieldset>

      <section className="ql-test" aria-labelledby={id('test-h')}>
        <div className="ql-test-head">
          <div>
            <h3 id={id('test-h')}>Test against current data</h3>
            <p className="muted">A dry run: nothing is saved and no alert is opened. Use it to tune what counts as wrong.</p>
          </div>
          <button type="button" className="btn" disabled={!built.spec || test.loading} onClick={() => void runTest()}>
            <FlaskConical size={14} aria-hidden="true" /> {test.loading ? 'Testing…' : 'Test against current data'}
          </button>
        </div>
        <div aria-live="polite">
          {test.error && <ErrorBanner message={test.error} />}
          {test.results && (
            <>
              {test.stale && <p className="ql-stale">The settings changed since this result. Test again to refresh it.</p>}
              <TestResults results={test.results} modelId={test.modelId} />
            </>
          )}
        </div>
      </section>

      {!built.spec && built.error && !missingTarget && (
        <p className="ql-need" role="status">
          To continue: {built.error}
        </p>
      )}
      {saveError && <ErrorBanner message={saveError} />}
    </Modal>
  );
}

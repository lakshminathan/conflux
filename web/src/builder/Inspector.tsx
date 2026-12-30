import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Plus, Sparkles, Trash2 } from 'lucide-react';
import type {
  AggregateFn,
  ColumnInfo,
  Connection,
  ConnectorSpec,
  DataModel,
  NodeConfigMap,
  NodeKind,
  ValidationIssue,
} from '@conflux/shared';
import { ConfigForm, Field, MultiPick, NumInput, RowTools, Segmented, move } from './controls.tsx';
import { ExprEditor } from './ExprEditor.tsx';
import type { FlowNode, KindConfig } from './graph.ts';
import { KIND_META } from './nodeKinds.ts';
import { fieldRef } from './util.ts';

export interface InspectorRefs {
  connections: Connection[];
  specs: ConnectorSpec[];
  models: DataModel[];
  /** Set when connections / connectors / models could not be loaded. */
  error?: string;
  loading: boolean;
}

interface EditorProps<K extends NodeKind> {
  nodeId: string;
  config: NodeConfigMap[K];
  onChange: (config: NodeConfigMap[K]) => void;
  fields: ColumnInfo[];
}

function NoFieldsHint({ fields, connected }: { fields: ColumnInfo[]; connected: boolean }) {
  if (fields.length > 0) return null;
  return (
    <p className="pb-hint">
      {connected
        ? 'Incoming fields appear here once the data preview has loaded for the upstream steps.'
        : 'Connect an input to this step to get field suggestions.'}
    </p>
  );
}

function SourceEditor({ nodeId, config, onChange, refs }: EditorProps<'source'> & { refs: InspectorRefs }) {
  const conn = refs.connections.find((c) => c.id === config.connectionId);
  const spec = conn ? refs.specs.find((s) => s.kind === conn.kind) : undefined;

  const pick = (connectionId: string) => {
    const next = refs.connections.find((c) => c.id === connectionId);
    const nextSpec = next ? refs.specs.find((s) => s.kind === next.kind) : undefined;
    // options are connector-specific: keep them only when the connector kind stays the same
    const options: Record<string, unknown> = next && conn && next.kind === conn.kind ? { ...config.options } : {};
    for (const f of nextSpec?.sourceFields ?? []) {
      if (options[f.key] === undefined && f.default !== undefined) options[f.key] = f.default;
    }
    onChange({ ...config, connectionId, options });
  };

  return (
    <>
      <Field
        label="Connection"
        aside={
          <Link to="/connections" target="_blank" rel="noreferrer" className="pb-link">
            Manage connections
          </Link>
        }
        error={
          config.connectionId && !conn && !refs.loading ? 'This connection no longer exists — pick another.' : !config.connectionId ? 'Pick the connection to read from.' : undefined
        }
      >
        <select className="select" aria-label="Connection" value={conn ? config.connectionId : ''} onChange={(e) => pick(e.target.value)}>
          <option value="">{refs.loading ? 'Loading connections…' : '— select a connection —'}</option>
          {refs.connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} — {c.kind}
            </option>
          ))}
        </select>
      </Field>
      {!refs.loading && refs.connections.length === 0 && !refs.error && (
        <p className="pb-hint">
          No connections exist yet. <Link to="/connections" target="_blank" rel="noreferrer" className="pb-link">Create one</Link> first.
        </p>
      )}
      {conn && (
        <div className="pb-conn">
          <span className="badge blue">{spec?.label ?? conn.kind}</span>
          {spec && <span className="badge">{spec.mode}</span>}
          {conn.lastTest && <span className={`badge ${conn.lastTest.ok ? 'green' : 'red'}`}>{conn.lastTest.ok ? 'test ok' : 'test failed'}</span>}
          {conn.description && <span className="pb-conn-desc">{conn.description}</span>}
        </div>
      )}
      {conn && !spec && !refs.loading && <div className="banner warn">No connector definition for kind “{conn.kind}”.</div>}
      {spec && spec.sourceFields.length > 0 && (
        <ConfigForm idPrefix={`src-${nodeId}`} fields={spec.sourceFields} values={config.options} onChange={(options) => onChange({ ...config, options })} />
      )}
      <Field label="Row limit" help="Maximum rows read per run. Defaults to 5000.">
        <NumInput value={config.limit} min={1} placeholder="5000" ariaLabel="Row limit" onChange={(limit) => onChange({ ...config, limit })} />
      </Field>
    </>
  );
}

function FilterEditor({ config, onChange, fields }: EditorProps<'filter'>) {
  return (
    <Field label="Keep rows where" help="Rows are kept when the expression is truthy.">
      <ExprEditor value={config.expression} onChange={(expression) => onChange({ ...config, expression })} fields={fields} placeholder="status == 'shipped' && qty > 0" />
    </Field>
  );
}

function MapEditor({ config, onChange, fields }: EditorProps<'map'>) {
  const setField = (i: number, patch: Partial<{ name: string; expression: string }>) =>
    onChange({ ...config, fields: config.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const names = config.fields.map((f) => f.name.trim());
  return (
    <>
      <Field label="Mode">
        <Segmented
          value={config.mode}
          onChange={(mode) => onChange({ ...config, mode })}
          options={[
            { value: 'extend', label: 'Extend', hint: 'Keep incoming fields and add or overwrite' },
            { value: 'replace', label: 'Replace', hint: 'Output only the fields listed below' },
          ]}
        />
        <span className="help">
          {config.mode === 'extend' ? 'Incoming fields are kept; the fields below are added or overwritten.' : 'Only the fields below are output.'}
        </span>
      </Field>

      <div className="pb-section">
        <div className="pb-section-head">
          <span className="label">Fields ({config.fields.length})</span>
        </div>
        {config.fields.length === 0 && <p className="pb-hint">No computed fields yet.</p>}
        {config.fields.map((f, i) => {
          const dup = f.name.trim() !== '' && names.indexOf(f.name.trim()) !== i;
          return (
            <div className="pb-item" key={i}>
              <div className="pb-item-head">
                <input
                  className={`input mono${f.name.trim() === '' || dup ? ' invalid' : ''}`}
                  aria-label="Output field name"
                  placeholder="field name"
                  value={f.name}
                  onChange={(e) => setField(i, { name: e.target.value })}
                />
                <RowTools index={i} count={config.fields.length} onMove={(a, b) => onChange({ ...config, fields: move(config.fields, a, b) })} onRemove={() => onChange({ ...config, fields: config.fields.filter((_, j) => j !== i) })} />
              </div>
              {dup && <span className="pb-inline-err">Duplicate name — the later one wins.</span>}
              <ExprEditor value={f.expression} onChange={(expression) => setField(i, { expression })} fields={fields} ariaLabel={`Expression for ${f.name || 'field'}`} />
            </div>
          );
        })}
        <button type="button" className="btn sm" onClick={() => onChange({ ...config, fields: [...config.fields, { name: '', expression: '' }] })}>
          <Plus size={13} /> Add field
        </button>
      </div>

      {config.mode === 'extend' && (
        <Field label="Drop fields" help="Removed from the output after the fields above are computed.">
          <MultiPick value={config.drop ?? []} options={fields} ariaLabel="Drop fields" onChange={(drop) => onChange({ ...config, drop: drop.length ? drop : undefined })} />
        </Field>
      )}
      <NoFieldsHint fields={fields} connected />
    </>
  );
}

function JoinEditor({ config, onChange, leftFields, rightFields }: EditorProps<'join'> & { leftFields: ColumnInfo[]; rightFields: ColumnInfo[] }) {
  return (
    <>
      <Field label="Join type">
        <Segmented
          value={config.type}
          onChange={(type) => onChange({ ...config, type })}
          options={[
            { value: 'inner', label: 'Inner', hint: 'Only rows with a match on both sides' },
            { value: 'left', label: 'Left', hint: 'Every left row, with the right side when it matches' },
            { value: 'full', label: 'Full', hint: 'Every row from both sides' },
          ]}
        />
      </Field>
      <Field label="Left key" help={`Evaluated on rows arriving at the “left” handle${leftFields.length ? ` (${leftFields.length} fields)` : ' — nothing connected or previewed yet'}.`}>
        <ExprEditor value={config.leftKey} onChange={(leftKey) => onChange({ ...config, leftKey })} fields={leftFields} placeholder="po_number" ariaLabel="Left key" />
      </Field>
      <Field label="Right key" help={`Evaluated on rows arriving at the “right” handle${rightFields.length ? ` (${rightFields.length} fields)` : ' — nothing connected or previewed yet'}.`}>
        <ExprEditor value={config.rightKey} onChange={(rightKey) => onChange({ ...config, rightKey })} fields={rightFields} placeholder="poNumber" ariaLabel="Right key" />
      </Field>
      <Field label="Right-side prefix" help="Prepended to every right-side field. Leave empty to let right fields overwrite left ones on a name clash.">
        <input className="input mono" aria-label="Right-side prefix" placeholder="e.g. carrier_" value={config.rightPrefix ?? ''} onChange={(e) => onChange({ ...config, rightPrefix: e.target.value })} />
      </Field>
    </>
  );
}

const AGG_FNS: { value: AggregateFn; label: string }[] = [
  { value: 'count', label: 'count' },
  { value: 'sum', label: 'sum' },
  { value: 'avg', label: 'avg' },
  { value: 'min', label: 'min' },
  { value: 'max', label: 'max' },
  { value: 'first', label: 'first' },
  { value: 'last', label: 'last' },
  { value: 'collect', label: 'collect (array)' },
];

function AggregateEditor({ config, onChange, fields }: EditorProps<'aggregate'>) {
  const setAgg = (i: number, patch: Partial<{ name: string; fn: AggregateFn; expression: string | undefined }>) =>
    onChange({ ...config, aggregations: config.aggregations.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  return (
    <>
      <Field label="Group by" help="One output row per distinct combination. Leave empty to aggregate all rows into one.">
        <MultiPick value={config.groupBy} options={fields} ariaLabel="Group by fields" onChange={(groupBy) => onChange({ ...config, groupBy })} />
      </Field>
      <div className="pb-section">
        <div className="pb-section-head">
          <span className="label">Aggregations ({config.aggregations.length})</span>
        </div>
        {config.aggregations.length === 0 && <p className="pb-hint">Add at least one aggregation.</p>}
        {config.aggregations.map((a, i) => (
          <div className="pb-item" key={i}>
            <div className="pb-item-head">
              <input className={`input mono${a.name.trim() === '' ? ' invalid' : ''}`} aria-label="Output name" placeholder="output name" value={a.name} onChange={(e) => setAgg(i, { name: e.target.value })} />
              <select className="select pb-fn-select" aria-label="Function" value={a.fn} onChange={(e) => setAgg(i, { fn: e.target.value as AggregateFn })}>
                {AGG_FNS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
              <RowTools
                index={i}
                count={config.aggregations.length}
                onMove={(x, y) => onChange({ ...config, aggregations: move(config.aggregations, x, y) })}
                onRemove={() => onChange({ ...config, aggregations: config.aggregations.filter((_, j) => j !== i) })}
              />
            </div>
            <ExprEditor
              value={a.expression ?? ''}
              optional={a.fn === 'count'}
              placeholder={a.fn === 'count' ? 'optional — counts rows where this is not null' : 'value expression'}
              onChange={(expression) => setAgg(i, { expression: expression === '' ? undefined : expression })}
              fields={fields}
              ariaLabel={`Expression for ${a.name || a.fn}`}
            />
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => onChange({ ...config, aggregations: [...config.aggregations, { name: '', fn: 'sum', expression: '' }] })}>
          <Plus size={13} /> Add aggregation
        </button>
      </div>
      <NoFieldsHint fields={fields} connected />
    </>
  );
}

function DedupeEditor({ config, onChange, fields }: EditorProps<'dedupe'>) {
  return (
    <>
      <Field label="Key fields" help="Rows sharing the same values for these fields are duplicates." error={config.keys.length === 0 ? 'Pick at least one key field.' : undefined}>
        <MultiPick value={config.keys} options={fields} ariaLabel="Key fields" onChange={(keys) => onChange({ ...config, keys })} />
      </Field>
      <Field label="Keep">
        <Segmented
          value={config.keep}
          onChange={(keep) => onChange({ ...config, keep })}
          options={[
            { value: 'first', label: 'First' },
            { value: 'last', label: 'Last' },
          ]}
        />
      </Field>
      <Field label="Order by" help="Optional. Rows are ordered by this before the first/last one is kept — e.g. an updated-at timestamp.">
        <ExprEditor optional value={config.orderBy ?? ''} onChange={(v) => onChange({ ...config, orderBy: v === '' ? undefined : v })} fields={fields} placeholder="updated_at" ariaLabel="Order by" />
      </Field>
      <NoFieldsHint fields={fields} connected />
    </>
  );
}

function SortEditor({ config, onChange, fields }: EditorProps<'sort'>) {
  const setBy = (i: number, patch: Partial<{ expression: string; dir: 'asc' | 'desc' }>) => onChange({ ...config, by: config.by.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  return (
    <>
      <div className="pb-section">
        <div className="pb-section-head">
          <span className="label">Sort by ({config.by.length})</span>
        </div>
        {config.by.length === 0 && <p className="pb-hint">No sort keys — rows keep their incoming order.</p>}
        {config.by.map((b, i) => (
          <div className="pb-item" key={i}>
            <div className="pb-item-head">
              <span className="pb-ord">{i + 1}</span>
              <Segmented
                value={b.dir}
                onChange={(dir) => setBy(i, { dir })}
                options={[
                  { value: 'asc', label: 'Ascending' },
                  { value: 'desc', label: 'Descending' },
                ]}
              />
              <span className="spacer" />
              <RowTools index={i} count={config.by.length} onMove={(x, y) => onChange({ ...config, by: move(config.by, x, y) })} onRemove={() => onChange({ ...config, by: config.by.filter((_, j) => j !== i) })} />
            </div>
            <ExprEditor value={b.expression} onChange={(expression) => setBy(i, { expression })} fields={fields} ariaLabel={`Sort key ${i + 1}`} />
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => onChange({ ...config, by: [...config.by, { expression: '', dir: 'asc' }] })}>
          <Plus size={13} /> Add sort key
        </button>
      </div>
      <Field label="Limit" help="Optional. Keep only the first N rows after sorting.">
        <NumInput value={config.limit} min={1} placeholder="no limit" ariaLabel="Limit" onChange={(limit) => onChange({ ...config, limit })} />
      </Field>
    </>
  );
}

const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function DestinationEditor({ config, onChange, fields, refs }: EditorProps<'destination'> & { refs: InspectorRefs }) {
  const [note, setNote] = useState<string>();
  const model = refs.models.find((m) => m.id === config.modelId);
  const exprOf = new Map(config.mappings.map((m) => [m.field, m.expression]));

  const setExpr = (field: string, expression: string) => {
    const rest = config.mappings.filter((m) => m.field !== field);
    const next = expression.trim() === '' ? rest : [...rest, { field, expression }];
    if (model) {
      const order = new Map(model.fields.map((f, i) => [f.name, i]));
      next.sort((a, b) => (order.get(a.field) ?? 1e9) - (order.get(b.field) ?? 1e9));
    }
    setNote(undefined);
    onChange({ ...config, mappings: next });
  };

  const pickModel = (modelId: string) => {
    const next = refs.models.find((m) => m.id === modelId);
    const keep = next ? config.mappings.filter((m) => next.fields.some((f) => f.name === m.field)) : config.mappings;
    setNote(undefined);
    onChange({ ...config, modelId, mappings: keep });
  };

  const autoMap = () => {
    if (!model) return;
    const byNorm = new Map<string, string>();
    for (const f of fields) if (!byNorm.has(normName(f.name))) byNorm.set(normName(f.name), f.name);
    const next = config.mappings.filter((m) => m.expression.trim() !== '');
    let added = 0;
    for (const mf of model.fields) {
      if (next.some((m) => m.field === mf.name)) continue;
      const hit = byNorm.get(normName(mf.name));
      if (hit) {
        next.push({ field: mf.name, expression: fieldRef(hit) });
        added++;
      }
    }
    const order = new Map(model.fields.map((f, i) => [f.name, i]));
    next.sort((a, b) => (order.get(a.field) ?? 1e9) - (order.get(b.field) ?? 1e9));
    onChange({ ...config, mappings: next });
    setNote(added ? `Mapped ${added} ${added === 1 ? 'field' : 'fields'} by name.` : 'No unmapped field matches an incoming field name.');
  };

  const mustMap = (name: string, required?: boolean) => !!required || !!model?.primaryKey.includes(name);
  const mapped = model ? model.fields.filter((f) => (exprOf.get(f.name) ?? '').trim() !== '').length : 0;
  const missing = model ? model.fields.filter((f) => mustMap(f.name, f.required) && (exprOf.get(f.name) ?? '').trim() === '') : [];
  const stale = model ? config.mappings.filter((m) => !model.fields.some((f) => f.name === m.field)) : [];

  return (
    <>
      <Field
        label="Destination model"
        aside={
          <Link to="/models" target="_blank" rel="noreferrer" className="pb-link">
            Manage models
          </Link>
        }
        error={config.modelId && !model && !refs.loading ? 'This model no longer exists — pick another.' : !config.modelId ? 'Pick the model to write into.' : undefined}
      >
        <select className="select" aria-label="Destination model" value={model ? config.modelId : ''} onChange={(e) => pickModel(e.target.value)}>
          <option value="">{refs.loading ? 'Loading models…' : '— select a model —'}</option>
          {refs.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.fields.length} fields)
            </option>
          ))}
        </select>
      </Field>
      {!refs.loading && refs.models.length === 0 && !refs.error && (
        <p className="pb-hint">
          No destination models exist yet. <Link to="/models" target="_blank" rel="noreferrer" className="pb-link">Define one</Link> first.
        </p>
      )}

      <Field label="Write mode">
        <Segmented
          value={config.writeMode}
          onChange={(writeMode) => onChange({ ...config, writeMode })}
          options={[
            { value: 'upsert', label: 'Upsert', hint: 'Insert or update by primary key' },
            { value: 'append', label: 'Append', hint: 'Always insert new records' },
          ]}
        />
        <span className="help">
          {config.writeMode === 'upsert'
            ? `Records are matched on the primary key${model?.primaryKey.length ? ` (${model.primaryKey.join(', ')})` : ''} and updated in place.`
            : 'Every row becomes a new record.'}
        </span>
      </Field>

      {model && (
        <div className="pb-section">
          <div className="pb-section-head">
            <span className="label">
              Field mapping · {mapped} of {model.fields.length} mapped
            </span>
            <span className="spacer" />
            <button type="button" className="btn sm" onClick={autoMap} disabled={fields.length === 0} title={fields.length === 0 ? 'Needs the incoming fields — connect an input and wait for the preview' : 'Map unmapped fields to incoming fields with the same name (ignoring case and underscores)'}>
              <Sparkles size={13} /> Auto-map by name
            </button>
          </div>
          {missing.length > 0 ? (
            <div className="banner error pb-map-banner">
              <AlertTriangle size={14} />
              <span>
                {missing.length} required {missing.length === 1 ? 'field is' : 'fields are'} unmapped: <code>{missing.map((f) => f.name).join(', ')}</code>
              </span>
            </div>
          ) : (
            mapped > 0 && <div className="banner ok pb-map-banner">All required fields are mapped.</div>
          )}
          {note && <p className="pb-hint">{note}</p>}
          {model.trackable && <p className="pb-hint">This model is trackable — records written here appear in the shipment tracker.</p>}

          {model.fields.map((f) => {
            const expr = exprOf.get(f.name) ?? '';
            const need = mustMap(f.name, f.required);
            const unmapped = expr.trim() === '';
            return (
              <div className={`pb-item pb-map${unmapped && need ? ' missing' : ''}${unmapped ? '' : ' mapped'}`} key={f.name}>
                <div className="pb-map-head" title={f.description}>
                  <code className="pb-map-name">{f.name}</code>
                  <span className="pb-map-type">{f.type}</span>
                  {model.primaryKey.includes(f.name) && <span className="badge amber">PK</span>}
                  {f.required && <span className="badge">required</span>}
                  {f.role && <span className="badge accent">{f.role}</span>}
                  <span className="spacer" />
                  {unmapped && need && <span className="pb-map-flag">unmapped</span>}
                </div>
                <ExprEditor optional={!need} value={expr} onChange={(v) => setExpr(f.name, v)} fields={fields} placeholder={need ? 'required — expression' : 'not written'} ariaLabel={`Expression for ${f.name}`} />
              </div>
            );
          })}

          {stale.length > 0 && (
            <div className="banner warn pb-map-banner">
              <span>
                {stale.length} mapping{stale.length === 1 ? '' : 's'} target fields the model no longer has: <code>{stale.map((m) => m.field).join(', ')}</code>
              </span>
              <button type="button" className="btn sm" onClick={() => onChange({ ...config, mappings: config.mappings.filter((m) => !stale.includes(m)) })}>
                Remove
              </button>
            </div>
          )}
          {config.mappings.length > 0 && (
            <button type="button" className="btn sm ghost" onClick={() => onChange({ ...config, mappings: [] })}>
              Clear all mappings
            </button>
          )}
        </div>
      )}
      <NoFieldsHint fields={fields} connected />
    </>
  );
}

export interface InspectorProps {
  node: FlowNode;
  issues: ValidationIssue[];
  refs: InspectorRefs;
  /** Fields arriving at the node (all inputs merged). */
  fields: ColumnInfo[];
  leftFields: ColumnInfo[];
  rightFields: ColumnInfo[];
  inputCount: number;
  onLabel: (label: string) => void;
  onConfig: (config: NodeConfigMap[NodeKind]) => void;
  onDelete: () => void;
}

export function Inspector({ node, issues, refs, fields, leftFields, rightFields, inputCount, onLabel, onConfig, onDelete }: InspectorProps) {
  const meta = KIND_META[node.data.kind];
  const Icon = meta.icon;
  const kc = { kind: node.data.kind, config: node.data.config } as KindConfig;
  const common = { nodeId: node.id, fields, onChange: onConfig };

  let body;
  switch (kc.kind) {
    case 'source':
      body = <SourceEditor {...common} config={kc.config} refs={refs} />;
      break;
    case 'filter':
      body = <FilterEditor {...common} config={kc.config} />;
      break;
    case 'map':
      body = <MapEditor {...common} config={kc.config} />;
      break;
    case 'join':
      body = <JoinEditor {...common} config={kc.config} leftFields={leftFields} rightFields={rightFields} />;
      break;
    case 'aggregate':
      body = <AggregateEditor {...common} config={kc.config} />;
      break;
    case 'union':
      body = (
        <div className="pb-explain">
          <p>
            Union stacks the rows of every connected input into one stream, in connection order. It has no settings — connect as many inputs to its left handle as you need.
          </p>
          <p>Fields are matched by name. A field missing from one input is null on that input's rows, so use a Map step upstream to align names first.</p>
          <p className="muted">
            {inputCount === 0 ? 'No inputs connected yet.' : `${inputCount} ${inputCount === 1 ? 'input' : 'inputs'} connected · ${fields.length} distinct fields.`}
          </p>
        </div>
      );
      break;
    case 'dedupe':
      body = <DedupeEditor {...common} config={kc.config} />;
      break;
    case 'sort':
      body = <SortEditor {...common} config={kc.config} />;
      break;
    case 'destination':
      body = <DestinationEditor {...common} config={kc.config} refs={refs} />;
      break;
  }

  return (
    <aside className={`pb-inspector pb-k-${meta.group}`} aria-label="Step settings">
      <header className="pb-insp-head">
        <span className="pb-node-icon">
          <Icon size={15} />
        </span>
        <div className="pb-insp-title">
          <span className="eyebrow">{meta.label}</span>
          <input className="pb-insp-label" aria-label="Step label" value={node.data.label} placeholder={meta.label} onChange={(e) => onLabel(e.target.value)} />
        </div>
        <button type="button" className="btn ghost icon sm" aria-label="Delete step" title="Delete step" onClick={onDelete}>
          <Trash2 size={14} />
        </button>
      </header>
      <div className="pb-insp-body">
        {refs.error && <div className="banner error">{refs.error}</div>}
        {issues.length > 0 && (
          <ul className="pb-insp-issues">
            {issues.map((i, n) => (
              <li key={n} className={i.severity}>
                <AlertTriangle size={13} /> <span>{i.message}</span>
              </li>
            ))}
          </ul>
        )}
        {body}
      </div>
      <footer className="pb-insp-foot">
        <span>{meta.description}</span>
        <code title="Node id">{node.id}</code>
      </footer>
    </aside>
  );
}

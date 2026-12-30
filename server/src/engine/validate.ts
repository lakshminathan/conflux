import { validate as validateExpr, type PipelineDraft, type PipelineNode, type ValidationIssue } from '@conflux/shared';
import type { EngineDeps } from '../contracts.ts';
import { buildGraph } from './graph.ts';
import { groupByName, positionSuffix } from './ops.ts';
import { MIN_INTERVAL_SEC } from './schedule.ts';

const KINDS = new Set(['source', 'filter', 'map', 'join', 'aggregate', 'union', 'dedupe', 'sort', 'destination']);
const AGG_FNS = new Set(['count', 'sum', 'avg', 'min', 'max', 'first', 'last', 'collect']);

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function duplicates(names: string[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const n of names) (seen.has(n) ? dupes : seen).add(n);
  return [...dupes];
}

export function validatePipeline(deps: Pick<EngineDeps, 'store' | 'connectors'>, draft: PipelineDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const nodes = Array.isArray(draft?.nodes) ? draft.nodes : [];
  const edges = Array.isArray(draft?.edges) ? draft.edges : [];
  const error = (nodeId: string | undefined, message: string) => issues.push({ nodeId, severity: 'error', message });
  const warning = (nodeId: string | undefined, message: string) => issues.push({ nodeId, severity: 'warning', message });

  if (nodes.length === 0) {
    warning(undefined, 'The pipeline is empty — add a source to get started');
    return issues;
  }

  for (const id of duplicates(nodes.map((n) => n.id))) error(id, `Duplicate node id "${id}"`);
  const graph = buildGraph(nodes, edges);
  for (const e of graph.dangling) {
    const known = graph.nodes.has(e.source) ? e.source : graph.nodes.has(e.target) ? e.target : undefined;
    error(known, `Edge "${e.id}" is connected to a node that does not exist`);
  }
  for (const id of graph.cyclic) {
    error(id, `"${graph.nodes.get(id)!.label}" is part of a cycle — pipelines must flow in one direction`);
  }
  if (!nodes.some((n) => n.kind === 'destination')) {
    warning(undefined, 'The pipeline has no destination, so running it will not write any records');
  }
  if (draft.schedule?.mode === 'interval') {
    const sec = Number(draft.schedule.intervalSec);
    if (!Number.isFinite(sec) || sec <= 0) error(undefined, 'Interval schedule needs a positive number of seconds');
    else if (sec < MIN_INTERVAL_SEC) warning(undefined, `Intervals shorter than ${MIN_INTERVAL_SEC}s run every ${MIN_INTERVAL_SEC}s`);
  }

  for (const node of graph.nodes.values()) {
    const expr = (what: string, src: unknown) => {
      if (isBlank(src)) return void error(node.id, `${what} is empty`);
      const result = validateExpr(String(src));
      if (!result.ok) error(node.id, `${what}: ${result.error}${positionSuffix(result.error, result.pos)}`);
    };
    /** Config lists come straight from the request body: report a wrong shape instead of crashing on it. */
    const list = <T>(what: string, value: unknown, entries: 'object' | 'string'): T[] => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value)) {
        error(node.id, `${what} must be a list`);
        return [];
      }
      const ok = value.filter((v) => (entries === 'string' ? typeof v === 'string' : typeof v === 'object' && v !== null && !Array.isArray(v)));
      if (ok.length !== value.length) error(node.id, `${what} contains ${entries === 'string' ? 'an entry that is not text' : 'a malformed entry'}`);
      return ok as T[];
    };
    const incoming = graph.incoming.get(node.id)!;
    const outgoing = graph.outgoing.get(node.id)!;

    if (!KINDS.has(node.kind)) {
      error(node.id, `Unknown node kind "${String(node.kind)}"`);
      continue;
    }
    if (!node.config || typeof node.config !== 'object') {
      error(node.id, 'Node is not configured');
      continue;
    }

    if (node.kind === 'source') {
      if (incoming.length) error(node.id, 'Source nodes cannot have inputs');
      if (outgoing.length === 0) warning(node.id, 'Source is not connected to anything');
    } else if (incoming.length === 0) {
      error(node.id, 'Node has no input — connect an upstream node');
    }
    if (node.kind === 'destination' && outgoing.length) error(node.id, 'Destination nodes cannot have outputs');

    checkNode(node);

    function checkNode(n: PipelineNode): void {
      switch (n.kind) {
        case 'source': {
          const { connectionId, options, limit } = n.config;
          if (isBlank(connectionId)) return void error(n.id, 'Choose a connection for this source');
          const connection = deps.store.getConnection(connectionId);
          if (!connection) return void error(n.id, `Connection "${connectionId}" does not exist`);
          const spec = deps.connectors[connection.kind]?.spec;
          if (!spec) return void error(n.id, `No connector is available for kind "${connection.kind}"`);
          for (const f of spec.sourceFields) {
            if (f.required && isBlank(options?.[f.key]) && isBlank(f.default)) {
              error(n.id, `${f.label} is required`);
            }
          }
          if (limit !== undefined && limit !== null && !(typeof limit === 'number' && Number.isInteger(limit) && limit >= 1)) {
            error(n.id, 'Row limit must be a whole number of at least 1');
          }
          return;
        }
        case 'filter':
          return void expr('Filter expression', n.config.expression);
        case 'map': {
          const fields = list<(typeof n.config.fields)[number]>('Map fields', n.config.fields, 'object');
          const drop = list<string>('Dropped columns', n.config.drop, 'string');
          if (fields.length === 0 && !drop.length) warning(n.id, 'Map has no fields, so it changes nothing');
          if (n.config.mode === 'replace' && fields.length === 0) error(n.id, 'Replace mode needs at least one field');
          for (const f of fields) {
            if (isBlank(f.name)) error(n.id, 'A mapped field has no name');
            expr(`Field "${f.name}"`, f.expression);
          }
          for (const d of duplicates(fields.map((f) => f.name).filter((x) => !isBlank(x)))) {
            warning(n.id, `Field "${d}" is defined more than once; the last definition wins`);
          }
          return;
        }
        case 'join': {
          const left = incoming.filter((e) => e.targetHandle === 'left').length;
          const right = incoming.filter((e) => e.targetHandle === 'right').length;
          if (left !== 1 || right !== 1 || incoming.length !== 2) {
            error(n.id, `Join needs exactly one left and one right input (has ${left} left, ${right} right${incoming.length - left - right ? `, ${incoming.length - left - right} unattached` : ''})`);
          }
          if (!['inner', 'left', 'full'].includes(n.config.type)) error(n.id, 'Join type must be inner, left or full');
          expr('Left key', n.config.leftKey);
          expr('Right key', n.config.rightKey);
          return;
        }
        case 'aggregate': {
          const groupBy = list<string>('Group-by expressions', n.config.groupBy, 'string');
          const aggs = list<(typeof n.config.aggregations)[number]>('Aggregations', n.config.aggregations, 'object');
          if (groupBy.length === 0 && aggs.length === 0) error(n.id, 'Aggregate needs at least one group-by or aggregation');
          for (const g of groupBy) expr(`Group by "${g}"`, g);
          for (const a of aggs) {
            if (isBlank(a.name)) error(n.id, 'An aggregation has no output name');
            if (!AGG_FNS.has(a.fn)) error(n.id, `Aggregation "${a.name}": unknown function "${String(a.fn)}"`);
            else if (isBlank(a.expression)) {
              if (a.fn !== 'count') error(n.id, `Aggregation "${a.name}": ${a.fn} needs an expression`);
            } else expr(`Aggregation "${a.name}"`, a.expression);
          }
          for (const d of duplicates([...groupBy.map((g) => groupByName(g)), ...aggs.map((a) => a.name)].filter((x) => !isBlank(x)))) {
            warning(n.id, `Output column "${d}" is produced more than once; the last one wins`);
          }
          return;
        }
        case 'union':
          if (incoming.length === 1) warning(n.id, 'Union has a single input, so it changes nothing');
          return;
        case 'dedupe': {
          const keys = list<string>('Dedupe keys', n.config.keys, 'string');
          if (keys.length === 0) warning(n.id, 'Dedupe has no keys, so only one row will survive');
          for (const k of keys) expr(`Dedupe key "${k}"`, k);
          if (!isBlank(n.config.orderBy)) expr('Order by', n.config.orderBy);
          return;
        }
        case 'sort': {
          const by = list<(typeof n.config.by)[number]>('Sort keys', n.config.by, 'object');
          if (by.length === 0 && n.config.limit === undefined) warning(n.id, 'Sort has no keys, so it changes nothing');
          by.forEach((b, i) => expr(`Sort key ${i + 1}`, b.expression));
          const limit = n.config.limit;
          if (limit !== undefined && limit !== null && !(typeof limit === 'number' && limit >= 0)) {
            error(n.id, 'Limit must be zero or a positive number');
          }
          return;
        }
        case 'destination': {
          const { modelId, writeMode } = n.config;
          const mappings = list<(typeof n.config.mappings)[number]>('Mappings', n.config.mappings, 'object');
          if (isBlank(modelId)) return void error(n.id, 'Choose a destination model');
          const model = deps.store.getModel(modelId);
          if (!model) return void error(n.id, `Destination model "${modelId}" does not exist`);
          const fieldNames = new Set(model.fields.map((f) => f.name));
          const mapped = new Set<string>();
          for (const m of mappings) {
            if (!fieldNames.has(m.field)) {
              error(n.id, `Mapping targets "${m.field}", which is not a field of model "${model.name}"`);
              continue;
            }
            expr(`Field "${m.field}"`, m.expression);
            if (!isBlank(m.expression)) mapped.add(m.field);
          }
          for (const d of duplicates(mappings.map((m) => m.field))) {
            warning(n.id, `Field "${d}" is mapped more than once; the last mapping wins`);
          }
          for (const f of model.fields) {
            if (mapped.has(f.name) || mappings.some((m) => m.field === f.name)) continue;
            const isKey = model.primaryKey.includes(f.name) && writeMode !== 'append';
            if (isKey) error(n.id, `Primary-key field "${f.name}" has no mapping`);
            else if (f.required) error(n.id, `Required field "${f.name}" has no mapping`);
          }
          return;
        }
      }
    }
  }

  return issues;
}

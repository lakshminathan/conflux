import type {
  ColumnInfo,
  LineageSource,
  NodePreview,
  NodeStats,
  PipelineEdge,
  PipelineNode,
  Row,
  SourceConfig,
} from '@conflux/shared';
import type { EngineDeps, WriteRecord } from '../contracts.ts';
import { inferColumns } from './columns.ts';
import { destinationOp } from './destination.ts';
import { buildGraph, type Graph } from './graph.ts';
import { lineageBuilder, LineageTracker, type LineageContext } from './lineage.ts';
import { aggregateOp, dedupeOp, errorMessage, filterOp, joinOp, mapOp, NodeFailure, RowErrors, sortOp } from './ops.ts';

export const DEFAULT_SOURCE_LIMIT = 5000;
export const PREVIEW_SOURCE_LIMIT = 500;

export interface ExecuteOptions {
  deps: EngineDeps;
  pipeline: { name: string; nodes: PipelineNode[]; edges: PipelineEdge[] };
  pipelineId: string;
  runId: string;
  mode: 'preview' | 'run';
  /** Restrict execution to these nodes (must be closed under "upstream of"). */
  only?: Set<string>;
  /** Rows kept per node for NodePreview (preview mode). */
  previewLimit?: number;
  cursorFor(nodeId: string): unknown;
}

export interface NodeOutcome {
  node: PipelineNode;
  status: 'ok' | 'failed' | 'skipped';
  stats: NodeStats;
  preview?: NodePreview;
  /** Present when a source returned a new cursor. */
  cursor?: { value: unknown };
  /** Present for destinations that executed. */
  write?: { modelId: string; writeMode: 'upsert' | 'append'; records: WriteRecord[] };
}

export interface ExecuteResult {
  graph: Graph;
  /** In execution order. */
  outcomes: NodeOutcome[];
}

interface NodeResult {
  rows: Row[];
  rowsIn: number;
  columns?: ColumnInfo[];
  warnings?: string[];
  cursor?: { value: unknown };
  write?: NodeOutcome['write'];
}

export const CYCLE_ERROR = 'The pipeline contains a cycle through or upstream of this node';

function normaliseSourceRow(raw: unknown): Row | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  // Copying also guarantees each source node owns its row objects, which lineage tagging relies on.
  const row: Row = {};
  for (const [k, v] of Object.entries(raw)) {
    row[k] = typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()) : v;
  }
  return row;
}

export async function execute(opts: ExecuteOptions): Promise<ExecuteResult> {
  const { deps, pipeline, mode } = opts;
  const graph = buildGraph(pipeline.nodes, pipeline.edges);
  const lineage = new LineageTracker();
  const lineageCtx: LineageContext = {
    pipelineId: opts.pipelineId,
    pipelineName: pipeline.name,
    runId: opts.runId,
    graph,
    sources: new Map<string, LineageSource>(),
  };
  const included = (id: string) => !opts.only || opts.only.has(id);

  const outputs = new Map<string, Row[]>();
  const pendingConsumers = new Map<string, number>();
  for (const id of graph.order) {
    pendingConsumers.set(id, graph.outgoing.get(id)!.filter((e) => included(e.target)).length);
  }
  /** For every node that failed or was skipped: the label of the node that originally failed. */
  const failedRoot = new Map<string, string>();
  const outcomes: NodeOutcome[] = [];

  async function runNode(node: PipelineNode, errors: RowErrors): Promise<NodeResult> {
    const inEdges = graph.incoming.get(node.id)!;
    const rowsFrom = (edges: PipelineEdge[]): Row[] => {
      if (edges.length === 1) return outputs.get(edges[0].source) ?? [];
      return edges.flatMap((e) => outputs.get(e.source) ?? []);
    };
    const ctx = { lineage, errors };

    if (node.kind === 'source') {
      if (inEdges.length) throw new NodeFailure('Source nodes cannot have inputs');
      const config: Partial<SourceConfig> = node.config ?? {};
      if (!config.connectionId) throw new NodeFailure('No connection selected');
      const connection = deps.store.getConnection(config.connectionId, { unmasked: true });
      if (!connection) throw new NodeFailure(`Connection "${config.connectionId}" no longer exists`);
      const connector = deps.connectors[connection.kind];
      if (!connector) throw new NodeFailure(`No connector available for kind "${connection.kind}"`);

      // A fractional limit must never round down to "read nothing".
      const configured = typeof config.limit === 'number' && config.limit > 0 ? Math.max(1, Math.floor(config.limit)) : DEFAULT_SOURCE_LIMIT;
      const limit = mode === 'preview' ? Math.min(configured, PREVIEW_SOURCE_LIMIT) : configured;
      const result = await connector.read({
        config: connection.config,
        options: config.options ?? {},
        limit,
        cursor: opts.cursorFor(node.id),
        preview: mode === 'preview',
      });
      lineageCtx.sources.set(node.id, {
        nodeId: node.id,
        nodeLabel: node.label,
        connectionId: connection.id,
        connectionName: connection.name,
        kind: connection.kind,
      });
      const tag = lineage.forSource(node.id);
      const rows: Row[] = [];
      for (const raw of Array.isArray(result?.rows) ? result.rows : []) {
        if (rows.length >= limit) break;
        const row = normaliseSourceRow(raw);
        if (row) rows.push(lineage.tag(row, tag));
        else errors.add('Connector returned a row that is not an object');
      }
      return { rows, rowsIn: 0, cursor: result.cursor !== undefined ? { value: result.cursor } : undefined };
    }

    if (inEdges.length === 0) throw new NodeFailure('Node has no input — connect an upstream node');

    if (node.kind === 'join') {
      const leftEdges = inEdges.filter((e) => e.targetHandle === 'left');
      const rightEdges = inEdges.filter((e) => e.targetHandle === 'right');
      if (leftEdges.length !== 1 || rightEdges.length !== 1 || inEdges.length !== 2) {
        throw new NodeFailure('Join needs exactly one input on its left handle and one on its right handle');
      }
      const left = rowsFrom(leftEdges);
      const right = rowsFrom(rightEdges);
      return { rows: joinOp(left, right, node.config, ctx), rowsIn: left.length + right.length };
    }

    const input = rowsFrom(inEdges);
    switch (node.kind) {
      case 'filter':
        return { rows: filterOp(input, node.config, ctx), rowsIn: input.length };
      case 'map':
        return { rows: mapOp(input, node.config, ctx), rowsIn: input.length };
      case 'aggregate':
        return { rows: aggregateOp(input, node.config, ctx), rowsIn: input.length };
      case 'union':
        return { rows: input, rowsIn: input.length };
      case 'dedupe':
        return { rows: dedupeOp(input, node.config, ctx), rowsIn: input.length };
      case 'sort':
        return { rows: sortOp(input, node.config, ctx), rowsIn: input.length };
      case 'destination': {
        const config = node.config ?? {};
        if (!config.modelId) throw new NodeFailure('No destination model selected');
        const model = deps.store.getModel(config.modelId);
        if (!model) throw new NodeFailure(`Destination model "${config.modelId}" no longer exists`);
        const out = destinationOp(input, config, model, ctx, lineageBuilder(lineageCtx, node.id), deps.domain ?? (() => deps.store.getDomain()));
        return {
          rows: out.rows,
          rowsIn: input.length,
          columns: model.fields.map((f) => ({ name: f.name, type: f.type })),
          warnings: out.warnings,
          write: { modelId: model.id, writeMode: config.writeMode === 'append' ? 'append' : 'upsert', records: out.records },
        };
      }
      default:
        throw new NodeFailure(`Unknown node kind "${String((node as { kind: unknown }).kind)}"`);
    }
  }

  const emptyPreview = (error: string): NodePreview | undefined =>
    mode === 'preview' ? { columns: [], rows: [], rowCount: 0, ms: 0, error } : undefined;

  for (const id of graph.order) {
    if (!included(id)) continue;
    const node = graph.nodes.get(id)!;
    const inEdges = graph.incoming.get(id)!;

    const root = inEdges.map((e) => failedRoot.get(e.source)).find((r) => r !== undefined);
    if (root !== undefined) {
      failedRoot.set(id, root);
      const error = `Upstream node "${root}" failed`;
      outcomes.push({ node, status: 'skipped', stats: { rowsIn: 0, rowsOut: 0, errors: 0, ms: 0, error }, preview: emptyPreview(error) });
      continue;
    }

    const errors = new RowErrors();
    const started = performance.now();
    let result: NodeResult | undefined;
    let failure: string | undefined;
    try {
      result = await runNode(node, errors);
    } catch (e) {
      failure = errorMessage(e);
    }
    const ms = Math.round((performance.now() - started) * 100) / 100;

    for (const e of inEdges) {
      const left = (pendingConsumers.get(e.source) ?? 1) - 1;
      pendingConsumers.set(e.source, left);
      if (left <= 0) outputs.delete(e.source);
    }

    if (!result) {
      failedRoot.set(id, node.label);
      outcomes.push({
        node,
        status: 'failed',
        stats: { rowsIn: 0, rowsOut: 0, errors: errors.count, ms, error: failure },
        preview: mode === 'preview' ? { columns: [], rows: [], rowCount: 0, ms, error: failure } : undefined,
      });
      continue;
    }

    const stats: NodeStats = { rowsIn: result.rowsIn, rowsOut: result.rows.length, errors: errors.count, ms };
    if (errors.first) stats.error = errors.first;
    const outcome: NodeOutcome = { node, status: 'ok', stats, cursor: result.cursor, write: result.write };
    if (mode === 'preview') {
      const warnings = [...new Set([...errors.samples, ...(result.warnings ?? [])])].slice(0, 5);
      outcome.preview = {
        columns: result.columns ?? inferColumns(result.rows),
        rows: result.rows.slice(0, opts.previewLimit ?? 50),
        rowCount: result.rows.length,
        ms,
        ...(warnings.length ? { warnings } : {}),
      };
    }
    outcomes.push(outcome);
    if ((pendingConsumers.get(id) ?? 0) > 0) outputs.set(id, result.rows);
  }

  for (const id of graph.blocked) {
    if (!included(id)) continue;
    outcomes.push({
      node: graph.nodes.get(id)!,
      status: 'failed',
      stats: { rowsIn: 0, rowsOut: 0, errors: 0, ms: 0, error: CYCLE_ERROR },
      preview: emptyPreview(CYCLE_ERROR),
    });
  }

  return { graph, outcomes };
}

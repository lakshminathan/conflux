import { randomUUID } from 'node:crypto';
import type { NodeStats, PipelineEdge, PipelineNode, PipelineRun, PreviewRequest, PreviewResult } from '@conflux/shared';
import { HttpError, type EngineDeps } from '../contracts.ts';
import { execute } from './execute.ts';
import { buildGraph, upstreamClosure } from './graph.ts';
import { errorMessage } from './ops.ts';

export async function previewPipeline(deps: EngineDeps, req: PreviewRequest): Promise<PreviewResult> {
  const draft = req?.pipeline;
  if (!draft || !Array.isArray(draft.nodes) || !Array.isArray(draft.edges)) {
    throw new HttpError(400, 'Preview needs a pipeline with nodes and edges');
  }
  let only: Set<string> | undefined;
  if (req.nodeId) {
    only = upstreamClosure(buildGraph(draft.nodes, draft.edges), req.nodeId);
    if (only.size === 0) throw new HttpError(400, `Node "${req.nodeId}" is not part of the pipeline`);
  }
  const limit = typeof req.limit === 'number' && req.limit > 0 ? Math.min(Math.floor(req.limit), 1000) : 50;

  const { outcomes } = await execute({
    deps,
    pipeline: { name: draft.name ?? 'Untitled pipeline', nodes: draft.nodes, edges: draft.edges },
    pipelineId: draft.id ?? 'draft',
    runId: 'preview',
    mode: 'preview',
    only,
    previewLimit: limit,
    // Previews always read from the start so repeated previews show the same data.
    cursorFor: () => undefined,
  });

  const nodes: PreviewResult['nodes'] = {};
  for (const o of outcomes) if (o.preview) nodes[o.node.id] = o.preview;
  return { nodes };
}

/** What a run's results depend on: everything about the nodes and edges except layout and labels. */
function logicSignature(pipeline: { nodes: PipelineNode[]; edges: PipelineEdge[] }): string {
  const nodes = pipeline.nodes.map((n) => ({ id: n.id, kind: n.kind, config: n.config })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const edges = pipeline.edges.map((e) => `${e.source}>${e.target}:${e.targetHandle ?? ''}`).sort();
  return JSON.stringify({ nodes, edges });
}

export function createRunner(deps: EngineDeps) {
  const { store, bus } = deps;
  const running = new Set<string>();

  async function run(pipelineId: string, trigger: 'manual' | 'schedule'): Promise<PipelineRun> {
    const pipeline = store.getPipeline(pipelineId);
    if (!pipeline) throw new HttpError(404, `Pipeline "${pipelineId}" not found`);

    const run: PipelineRun = {
      id: randomUUID(),
      pipelineId,
      status: 'running',
      trigger,
      startedAt: new Date().toISOString(),
      nodeStats: {},
      rowsWritten: 0,
    };
    if (running.has(pipelineId)) {
      return { ...run, status: 'failed', finishedAt: run.startedAt, error: 'already running' };
    }

    running.add(pipelineId);
    const written: { modelId: string; keys: string[] }[] = [];
    // Cursor values as this run read them; a different value afterwards means someone reset them meanwhile.
    const cursorsRead = new Map<string, string>();
    let deleted = false;
    try {
      bus.publish({ type: 'run', run: { ...run } });

      const { outcomes } = await execute({
        deps,
        pipeline,
        pipelineId,
        runId: run.id,
        mode: 'run',
        cursorFor: (nodeId) => {
          const cursor = store.getCursor(pipelineId, nodeId);
          cursorsRead.set(nodeId, JSON.stringify(cursor ?? null));
          return cursor;
        },
      });
      for (const o of outcomes) run.nodeStats[o.node.id] = o.stats;

      // The connectors were awaited, so the pipeline may have been edited, reset or deleted since the snapshot.
      // Results of the old definition must not be written, and its cursors must not come back.
      const current = store.getPipeline(pipelineId);
      const cursorsReset = [...cursorsRead].some(([nodeId, before]) => JSON.stringify(store.getCursor(pipelineId, nodeId) ?? null) !== before);
      const destinations = outcomes.filter((o) => o.write);
      const rowErrors = outcomes.reduce((n, o) => n + (o.status === 'ok' ? o.stats.errors : 0), 0);

      const failed = outcomes.filter((o) => o.status === 'failed');
      if (!current) {
        deleted = true;
        run.error = 'The pipeline was deleted while it was running; nothing was written';
      } else if (logicSignature(current) !== logicSignature(pipeline)) {
        run.error = 'The pipeline was edited while it was running; the results of the old version were discarded';
      } else if (cursorsReset) {
        run.error = 'The source positions of this pipeline were reset while it was running; the results were discarded';
      } else if (failed.length) {
        run.error = failed.map((o) => `Node "${o.node.label}" failed: ${o.stats.error ?? 'unknown error'}`).join('; ');
      } else if (rowErrors > 0 && destinations.length > 0 && destinations.every((o) => o.write!.records.length === 0)) {
        // Every row was lost to row-level errors. Advancing the source cursors now would consume those rows for good.
        const first = outcomes.find((o) => o.status === 'ok' && o.stats.errors > 0);
        run.error =
          `No rows could be written: ${rowErrors} row error${rowErrors === 1 ? '' : 's'}` +
          `${first ? ` (first in "${first.node.label}": ${first.stats.error ?? 'unknown error'})` : ''}. Source positions were not advanced.`;
      } else {
        // Nothing is written unless every node succeeded, so a partial failure never leaves
        // destinations ahead of the (unsaved) source cursors.
        for (const o of outcomes) {
          if (!o.write) continue;
          const stats: NodeStats = run.nodeStats[o.node.id];
          try {
            const summary = store.writeRecords(o.write.modelId, o.write.records, o.write.writeMode);
            run.rowsWritten += summary.inserted + summary.updated;
            if (summary.changedKeys.length) written.push({ modelId: o.write.modelId, keys: summary.changedKeys });
          } catch (e) {
            stats.error = `Write failed: ${errorMessage(e)}`;
            run.error = `Node "${o.node.label}" failed: ${stats.error}`;
            break;
          }
        }
      }

      if (!run.error) {
        for (const o of outcomes) {
          if (o.cursor) store.setCursor(pipelineId, o.node.id, o.cursor.value);
        }
      }
    } catch (e) {
      run.error = errorMessage(e);
    } finally {
      running.delete(pipelineId);
    }

    run.status = run.error ? 'failed' : 'success';
    run.finishedAt = new Date().toISOString();
    try {
      // A run row for a pipeline that no longer exists would never be cleaned up.
      if (!deleted && store.getPipeline(pipelineId)) store.saveRun(run);
    } catch (e) {
      run.status = 'failed';
      run.error = `${run.error ? `${run.error}; ` : ''}could not save run: ${errorMessage(e)}`;
    }
    bus.publish({ type: 'run', run: { ...run } });
    for (const w of written) bus.publish({ type: 'records', modelId: w.modelId, keys: w.keys });
    return run;
  }

  return { run, isRunning: (pipelineId: string) => running.has(pipelineId) };
}

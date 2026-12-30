import { createHash } from 'node:crypto';
import type { DataModel, Pipeline, PipelineRun, TraceSource } from '@conflux/shared';

/**
 * OpenLineage RunEvents (https://openlineage.io) for the runs of one integration, so a lineage backend
 * such as Marquez can ingest what Conflux did without knowing anything about Conflux.
 */

export const OPENLINEAGE_PRODUCER = 'https://conflux.invalid/server/0.1.0';
export const OPENLINEAGE_SCHEMA_URL = 'https://openlineage.io/spec/2-0-2/OpenLineage.json#/$defs/RunEvent';
const FACET = (name: string, version: string) => `https://openlineage.io/spec/facets/${version}/${name}.json#/$defs/${name}`;
export const JOB_NAMESPACE = 'conflux';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** OpenLineage requires run.runId to be a UUID. Run ids that already are one are kept; anything else maps to a stable name-based (v5-style) UUID. */
export function runUuid(runId: string): string {
  if (UUID.test(runId)) return runId.toLowerCase();
  const hash = createHash('sha1').update(`conflux:run:${runId}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

interface Facet {
  _producer: string;
  _schemaURL: string;
  [key: string]: unknown;
}

export interface OpenLineageDataset {
  namespace: string;
  name: string;
  facets?: Record<string, Facet>;
  outputFacets?: Record<string, Facet>;
}

export interface OpenLineageRunEvent {
  eventType: 'START' | 'COMPLETE' | 'FAIL';
  eventTime: string;
  producer: string;
  schemaURL: string;
  run: { runId: string; facets?: Record<string, Facet> };
  job: { namespace: string; name: string; facets?: Record<string, Facet> };
  inputs: OpenLineageDataset[];
  outputs: OpenLineageDataset[];
}

const facet = (name: string, version: string, body: Record<string, unknown>): Facet => ({ _producer: OPENLINEAGE_PRODUCER, _schemaURL: FACET(name, version), ...body });

export interface OutputModel {
  nodeId: string;
  model: DataModel;
}

/** START and, once finished, COMPLETE or FAIL for each run; oldest event first. */
export function openLineageEvents(pipeline: Pipeline, runs: PipelineRun[], sources: TraceSource[], outputs: OutputModel[]): OpenLineageRunEvent[] {
  const inputs: OpenLineageDataset[] = sources.map((s) => ({ namespace: `${s.kind}://${s.connectionName}`, name: s.detail }));
  const job: OpenLineageRunEvent['job'] = { namespace: JOB_NAMESPACE, name: pipeline.name };
  if (pipeline.description) job.facets = { documentation: facet('DocumentationJobFacet', '1-0-1', { description: pipeline.description }) };

  const datasets = (run?: PipelineRun): OpenLineageDataset[] =>
    outputs.map(({ nodeId, model }) => {
      const dataset: OpenLineageDataset = {
        namespace: JOB_NAMESPACE,
        name: model.name,
        facets: {
          schema: facet('SchemaDatasetFacet', '1-1-1', {
            fields: model.fields.map((f) => ({ name: f.name, type: f.type, ...(f.description ? { description: f.description } : {}) })),
          }),
        },
      };
      const stats = run?.nodeStats[nodeId];
      if (stats) dataset.outputFacets = { outputStatistics: facet('OutputStatisticsOutputDatasetFacet', '1-0-2', { rowCount: stats.rowsOut }) };
      return dataset;
    });

  const events: OpenLineageRunEvent[] = [];
  for (const run of runs) {
    const base = { producer: OPENLINEAGE_PRODUCER, schemaURL: OPENLINEAGE_SCHEMA_URL, job, inputs };
    const runId = runUuid(run.id);
    events.push({ eventType: 'START', eventTime: run.startedAt, ...base, run: { runId }, outputs: datasets() });
    if (run.status === 'running' || !run.finishedAt) continue;
    if (run.status === 'failed') {
      events.push({
        eventType: 'FAIL',
        eventTime: run.finishedAt,
        ...base,
        run: { runId, facets: { errorMessage: facet('ErrorMessageRunFacet', '1-0-1', { message: run.error ?? 'The run failed', programmingLanguage: 'typescript' }) } },
        outputs: datasets(run),
      });
    } else {
      events.push({ eventType: 'COMPLETE', eventTime: run.finishedAt, ...base, run: { runId }, outputs: datasets(run) });
    }
  }
  // Stable for equal timestamps, so a run's START stays ahead of its own terminal event.
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => Date.parse(a.event.eventTime) - Date.parse(b.event.eventTime) || a.index - b.index)
    .map((e) => e.event);
}

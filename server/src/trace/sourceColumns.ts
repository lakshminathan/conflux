import type { Pipeline } from '@conflux/shared';
import type { ConnectorRegistry, Store } from '../contracts.ts';

/**
 * Field lineage needs to know which source a column comes from when sources are joined. The only place that
 * knowledge exists is the source itself, so each source node is sampled with a small side-effect-free preview
 * read and the column names are cached. A source that cannot be sampled in time is simply unknown.
 */

const SAMPLE_ROWS = 25;
const SAMPLE_TIMEOUT_MS = 4000;
const CACHE_OK_MS = 5 * 60_000;
const CACHE_FAILED_MS = 60_000;
const MAX_ENTRIES = 200;

interface Entry {
  at: number;
  columns: Set<string> | null;
  pending?: Promise<Set<string> | null>;
}

export function createSourceColumnSampler(store: Store, connectors: ConnectorRegistry) {
  const cache = new Map<string, Entry>();

  async function sample(connectionId: string, options: Record<string, unknown>): Promise<Set<string> | null> {
    const connection = store.getConnection(connectionId, { unmasked: true });
    const connector = connection ? connectors[connection.kind] : undefined;
    if (!connection || !connector) return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        connector.read({ config: connection.config, options, limit: SAMPLE_ROWS, preview: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), SAMPLE_TIMEOUT_MS);
        }),
      ]);
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      if (rows.length === 0) return null;
      const columns = new Set<string>();
      for (const row of rows) if (row && typeof row === 'object') for (const key of Object.keys(row)) columns.add(key);
      return columns;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    /** Known top-level columns per source node id; sources that could not be sampled are absent. */
    async forPipeline(pipeline: Pick<Pipeline, 'nodes'>): Promise<Map<string, Set<string>>> {
      const out = new Map<string, Set<string>>();
      await Promise.all(
        pipeline.nodes.map(async (node) => {
          if (node.kind !== 'source' || !node.config?.connectionId) return;
          const connection = store.getConnection(node.config.connectionId);
          if (!connection) return;
          const options = node.config.options ?? {};
          // A changed connection or changed source options is a different source.
          const key = JSON.stringify([connection.id, connection.updatedAt, options]);
          const now = Date.now();
          let entry = cache.get(key);
          if (!entry || (!entry.pending && now - entry.at > (entry.columns ? CACHE_OK_MS : CACHE_FAILED_MS))) {
            const created: Entry = { at: now, columns: null };
            created.pending = sample(connection.id, options).then((columns) => {
              created.columns = columns;
              created.at = Date.now();
              created.pending = undefined;
              return columns;
            });
            entry = created;
            if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
            cache.set(key, entry);
          }
          const columns = entry.pending ? await entry.pending : entry.columns;
          if (columns) out.set(node.id, columns);
        }),
      );
      return out;
    },
  };
}

export type SourceColumnSampler = ReturnType<typeof createSourceColumnSampler>;

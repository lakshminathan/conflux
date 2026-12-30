import { ArrowUpDown, Combine, CopyMinus, Database, Filter, GitMerge, Sigma, Target, Wand2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Connection, DataModel, NodeConfigMap, NodeKind } from '@conflux/shared';
import type { KindConfig } from './graph.ts';

export type KindGroup = 'source' | 'transform' | 'destination';

export interface KindMeta {
  label: string;
  description: string;
  group: KindGroup;
  icon: LucideIcon;
}

export const KIND_META: Record<NodeKind, KindMeta> = {
  source: { label: 'Source', description: 'Read rows from a connection', group: 'source', icon: Database },
  filter: { label: 'Filter', description: 'Keep rows matching a condition', group: 'transform', icon: Filter },
  map: { label: 'Map', description: 'Compute, rename or drop fields', group: 'transform', icon: Wand2 },
  join: { label: 'Join', description: 'Combine two inputs on a key', group: 'transform', icon: GitMerge },
  aggregate: { label: 'Aggregate', description: 'Group rows and summarise', group: 'transform', icon: Sigma },
  union: { label: 'Union', description: 'Stack rows from several inputs', group: 'transform', icon: Combine },
  dedupe: { label: 'Dedupe', description: 'Keep one row per key', group: 'transform', icon: CopyMinus },
  sort: { label: 'Sort', description: 'Order rows, optionally limit', group: 'transform', icon: ArrowUpDown },
  destination: { label: 'Destination', description: 'Write into a destination model', group: 'destination', icon: Target },
};

export const PALETTE_GROUPS: { group: KindGroup; title: string; kinds: NodeKind[] }[] = [
  { group: 'source', title: 'Sources', kinds: ['source'] },
  { group: 'transform', title: 'Transforms', kinds: ['filter', 'map', 'join', 'aggregate', 'union', 'dedupe', 'sort'] },
  { group: 'destination', title: 'Destination', kinds: ['destination'] },
];

export const GROUP_COLOR: Record<KindGroup, string> = {
  source: '#1d5fd0',
  transform: '#6a3fd4',
  destination: '#0b7a6e',
};

export function defaultConfig<K extends NodeKind>(kind: K): NodeConfigMap[K] {
  const all: NodeConfigMap = {
    source: { connectionId: '', options: {}, limit: 5000 },
    filter: { expression: 'true' },
    map: { mode: 'extend', fields: [] },
    join: { type: 'inner', leftKey: '', rightKey: '', rightPrefix: '' },
    aggregate: { groupBy: [], aggregations: [{ name: 'count', fn: 'count' }] },
    union: {},
    dedupe: { keys: [], keep: 'last' },
    sort: { by: [] },
    destination: { modelId: '', mappings: [], writeMode: 'upsert' },
  };
  return all[kind];
}

const clip = (s: string, n = 46): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};

/** One-line description of a node's configuration, shown on the canvas. */
export function summarize(node: KindConfig, ctx: { connections: Connection[]; models: DataModel[] }): string {
  switch (node.kind) {
    case 'source': {
      const c = ctx.connections.find((x) => x.id === node.config.connectionId);
      if (!node.config.connectionId) return 'No connection selected';
      return c ? `${c.name} · ${c.kind}` : 'Connection not found';
    }
    case 'filter':
      return node.config.expression.trim() ? clip(node.config.expression) : 'No condition';
    case 'map': {
      const n = node.config.fields.length;
      const drop = node.config.mode === 'extend' ? (node.config.drop?.length ?? 0) : 0;
      if (!n && !drop) return 'No fields defined';
      const names = clip(node.config.fields.map((f) => f.name || '?').join(', '), 30);
      return `${node.config.mode === 'replace' ? 'select' : 'set'} ${names || '—'}${drop ? ` · drop ${drop}` : ''}`;
    }
    case 'join': {
      const { type, leftKey, rightKey } = node.config;
      if (!leftKey.trim() || !rightKey.trim()) return `${type} join · keys not set`;
      return clip(`${type} join on ${leftKey} = ${rightKey}`);
    }
    case 'aggregate': {
      const aggs = node.config.aggregations.map((a) => a.name || a.fn).join(', ');
      const by = node.config.groupBy.length ? `by ${node.config.groupBy.join(', ')}` : 'all rows';
      return clip(`${aggs || 'no aggregations'} ${by}`);
    }
    case 'union':
      return 'Stack all inputs';
    case 'dedupe':
      return node.config.keys.length ? clip(`keep ${node.config.keep} per ${node.config.keys.join(', ')}`) : 'No key fields';
    case 'sort': {
      const by = node.config.by.map((b) => `${b.expression} ${b.dir}`).join(', ');
      const lim = node.config.limit != null ? ` · limit ${node.config.limit}` : '';
      return by ? clip(`${by}${lim}`) : `Unsorted${lim}`;
    }
    case 'destination': {
      const m = ctx.models.find((x) => x.id === node.config.modelId);
      if (!node.config.modelId) return 'No model selected';
      if (!m) return 'Model not found';
      const n = node.config.mappings.length;
      return `→ ${m.name} (${n} ${n === 1 ? 'field' : 'fields'})`;
    }
  }
}

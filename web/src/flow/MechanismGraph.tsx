import { useMemo, type ReactNode } from 'react';
import { ArrowRight, ArrowUpDown, Combine, CopyMinus, Filter, GitMerge, Sigma, Target, Wand2, type LucideIcon } from 'lucide-react';
import type { IntegrationTrace, IntegrationTraceDetail, NodeKind } from '@conflux/shared';
import { ConnectorIcon } from '../components/ConnectorIcon.tsx';
import { formatNumber } from '../components/format.ts';
import { LinkLayer, type FlowLink } from './LinkLayer.tsx';
import { layoutGraph, mechanismText, plural } from './model.ts';

export const STEP_ICON: Record<NodeKind, LucideIcon> = {
  source: ArrowRight,
  filter: Filter,
  map: Wand2,
  join: GitMerge,
  aggregate: Sigma,
  union: Combine,
  dedupe: CopyMinus,
  sort: ArrowUpDown,
  destination: Target,
};

const KIND_LABEL: Record<NodeKind, string> = {
  source: 'Source',
  filter: 'Filter',
  map: 'Map',
  join: 'Join',
  aggregate: 'Aggregate',
  union: 'Union',
  dedupe: 'Dedupe',
  sort: 'Sort',
  destination: 'Write',
};

interface NodeView {
  id: string;
  tone: 'source' | 'step' | 'dest';
  icon: ReactNode;
  eyebrow: string;
  label: string;
  /** What the node does, one line. */
  summary: string;
  rows: string;
  errors: number;
}

function nodeViews(integration: IntegrationTrace): Map<string, NodeView> {
  const out = new Map<string, NodeView>();
  for (const s of integration.sources) {
    out.set(s.nodeId, {
      id: s.nodeId,
      tone: 'source',
      icon: <ConnectorIcon kind={s.kind} size={14} />,
      eyebrow: `${s.connectionName} · ${s.mode}`,
      label: s.nodeLabel,
      summary: s.detail || mechanismText(s.kind, s.mode),
      rows: `${formatNumber(s.rowsLastRun)} ${s.rowsLastRun === 1 ? 'row' : 'rows'} read`,
      errors: 0,
    });
  }
  for (const s of integration.steps) {
    const Icon = STEP_ICON[s.kind] ?? Wand2;
    out.set(s.nodeId, {
      id: s.nodeId,
      tone: 'step',
      icon: <Icon size={14} />,
      eyebrow: KIND_LABEL[s.kind] ?? s.kind,
      label: s.label,
      summary: s.summary,
      rows: `${formatNumber(s.rowsIn)} → ${formatNumber(s.rowsOut)} rows`,
      errors: s.errors,
    });
  }
  for (const d of integration.destinations) {
    out.set(d.nodeId, {
      id: d.nodeId,
      tone: 'dest',
      icon: <Target size={14} />,
      eyebrow: `Write · ${d.writeMode}`,
      label: d.modelName,
      summary: `${plural(d.mappedFields, 'field')} mapped onto the model`,
      rows: `${formatNumber(d.rowsLastRun)} ${d.rowsLastRun === 1 ? 'row' : 'rows'} written`,
      errors: 0,
    });
  }
  return out;
}

function NodeChip({ node, lit }: { node: NodeView; lit: boolean }) {
  return (
    <div
      className={`fl-gnode tone-${node.tone}${lit ? ' is-lit' : ''}`}
      data-graph-anchor={node.id}
      title={node.summary ? `${node.label} — ${node.summary}` : node.label}
    >
      <span className="fl-gnode-eyebrow">
        <span className="fl-gnode-icon" aria-hidden="true">
          {node.icon}
        </span>
        <span className="fl-clip">{node.eyebrow}</span>
      </span>
      <span className="fl-gnode-label">{node.label}</span>
      {node.summary && <span className="fl-gnode-summary mono">{node.summary}</span>}
      <span className="fl-gnode-rows">
        {node.rows}
        {node.errors > 0 && <span className="badge red fl-gnode-err">{plural(node.errors, 'error')}</span>}
      </span>
    </div>
  );
}

/**
 * The mechanism of one integration as a simplified layered picture of its real graph: sources on the left,
 * each transform one column right of its furthest input (so joins visibly merge their inputs), writes on the right.
 */
export function MechanismGraph({ detail, litNodes }: { detail: IntegrationTraceDetail; litNodes: Set<string> | undefined }) {
  const layout = useMemo(() => layoutGraph(detail.nodes ?? [], detail.edges ?? []), [detail.nodes, detail.edges]);
  const views = useMemo(() => nodeViews(detail), [detail]);
  const kindById = useMemo(() => new Map((detail.nodes ?? []).map((n) => [n.id, n])), [detail.nodes]);

  const links = useMemo<FlowLink[]>(
    () =>
      layout.edges.map((e) => {
        const target = kindById.get(e.target)?.kind;
        const lit = litNodes ? litNodes.has(e.source) && litNodes.has(e.target) : false;
        return {
          id: e.id,
          from: e.source,
          to: e.target,
          width: 1.5,
          tone: kindById.get(e.source)?.kind === 'source' ? 'source' : target === 'destination' ? 'dest' : 'step',
          lit,
          dim: litNodes ? !lit : false,
        };
      }),
    [layout.edges, kindById, litNodes],
  );

  if (layout.layers.length === 0) return <p className="faint fl-graph-empty">This integration has no steps yet.</p>;

  return (
    <div className="fl-graph-scroll" role="group" aria-label={`Steps of ${detail.name}, left to right`} tabIndex={0}>
      <div className={litNodes ? 'fl-graph has-hl' : 'fl-graph'}>
        <LinkLayer attr="data-graph-anchor" links={links} cap={400} className="fl-graph-links" />
        {layout.layers.map((ids, i) => (
          <div className="fl-graph-col" key={i}>
            {ids.map((id) => {
              const raw = kindById.get(id);
              const view =
                views.get(id) ??
                (raw && {
                  id,
                  tone: raw.kind === 'source' ? ('source' as const) : raw.kind === 'destination' ? ('dest' as const) : ('step' as const),
                  icon: (() => {
                    const Icon = STEP_ICON[raw.kind] ?? Wand2;
                    return <Icon size={14} />;
                  })(),
                  eyebrow: KIND_LABEL[raw.kind] ?? raw.kind,
                  label: raw.label,
                  summary: '',
                  rows: 'not run yet',
                  errors: 0,
                });
              return view ? <NodeChip key={id} node={view} lit={litNodes?.has(id) ?? false} /> : null;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Ordered list of the same nodes, used while the full graph is loading or could not be loaded. */
export function StepChain({ integration }: { integration: IntegrationTrace }) {
  const views = nodeViews(integration);
  const ordered = [...integration.sources.map((s) => s.nodeId), ...integration.steps.map((s) => s.nodeId), ...integration.destinations.map((d) => d.nodeId)];
  return (
    <ol className="fl-chainlist" aria-label={`Steps of ${integration.name}, in order`}>
      {ordered.map((id) => {
        const v = views.get(id);
        return v ? (
          <li key={id}>
            <NodeChip node={v} lit={false} />
          </li>
        ) : null;
      })}
    </ol>
  );
}

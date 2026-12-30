import { memo, useContext } from 'react';
import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import { AlertTriangle } from 'lucide-react';
import { BuilderContext } from './context.ts';
import type { FlowNode, KindConfig } from './graph.ts';
import { KIND_META, summarize } from './nodeKinds.ts';
import { fmtNum } from './util.ts';

export const StepNode = memo(function StepNode({ id, data, selected }: NodeProps<FlowNode>) {
  const ctx = useContext(BuilderContext);
  const meta = KIND_META[data.kind];
  const Icon = meta.icon;
  const issues = ctx.issuesByNode[id] ?? [];
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  const chip = ctx.chips[id];
  const summary = summarize({ kind: data.kind, config: data.config } as KindConfig, ctx);
  const isJoin = data.kind === 'join';

  return (
    <div
      className={`pb-node pb-k-${meta.group}${selected ? ' selected' : ''}${errors ? ' invalid' : ''}${isJoin ? ' join' : ''}`}
      title={issues.map((i) => i.message).join('\n') || undefined}
    >
      {data.kind !== 'source' &&
        (isJoin ? (
          <>
            <Handle type="target" position={Position.Left} id="left" style={{ top: '34%' }} />
            <Handle type="target" position={Position.Left} id="right" style={{ top: '74%' }} />
            <span className="pb-handle-label" style={{ top: '34%' }}>
              left
            </span>
            <span className="pb-handle-label" style={{ top: '74%' }}>
              right
            </span>
          </>
        ) : (
          <Handle type="target" position={Position.Left} />
        ))}

      <div className="pb-node-head">
        <span className="pb-node-icon">
          <Icon size={14} />
        </span>
        <span className="pb-node-kind">{meta.label}</span>
        <span className="spacer" />
        {errors > 0 && (
          <span className="pb-node-issues err" aria-label={`${errors} errors`}>
            <AlertTriangle size={11} /> {errors}
          </span>
        )}
        {errors === 0 && warnings > 0 && (
          <span className="pb-node-issues warn" aria-label={`${warnings} warnings`}>
            <AlertTriangle size={11} /> {warnings}
          </span>
        )}
      </div>
      <div className="pb-node-label">{data.label || meta.label}</div>
      <div className="pb-node-summary">{summary}</div>
      {chip && (
        <div
          className={`pb-node-chip${chip.error ? ' err' : ''}${chip.stale ? ' stale' : ''}`}
          title={
            chip.stale
              ? 'From a preview taken before the pipeline changed — select this step or refresh the preview to update it'
              : (chip.error ?? (chip.from === 'run' ? 'Rows out in the last run' : 'Rows out in the last preview'))
          }
        >
          {chip.error ? 'failed' : `${fmtNum(chip.rows)} ${chip.rows === 1 ? 'row' : 'rows'}`}
          <span className="pb-node-chip-from">{chip.from}</span>
        </div>
      )}

      {data.kind !== 'destination' && <Handle type="source" position={Position.Right} />}
    </div>
  );
});

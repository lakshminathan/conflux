import { Cable, Database, FileText, FlaskConical, Globe, Radio, Warehouse } from 'lucide-react';
import type { ConnectorKind } from '@conflux/shared';

export function ConnectorIcon({ kind, size = 16 }: { kind: ConnectorKind | string; size?: number }) {
  switch (kind) {
    case 'kafka':
      return <Radio size={size} />;
    case 'postgres':
    case 'mysql':
      return <Database size={size} />;
    case 'rest':
      return <Globe size={size} />;
    case 'bigquery':
      return <Warehouse size={size} />;
    case 'file':
      return <FileText size={size} />;
    case 'simulator':
      return <FlaskConical size={size} />;
    default:
      return <Cable size={size} />;
  }
}

/** Sources are always blue in Conflux; this is the standard tile for a connector kind. */
export function ConnectorBadge({ kind, size = 16 }: { kind: ConnectorKind | string; size?: number }) {
  return (
    <span className="cx-kind-tile" aria-hidden="true">
      <ConnectorIcon kind={kind} size={size} />
    </span>
  );
}

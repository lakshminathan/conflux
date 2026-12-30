import { useMemo, type ReactNode } from 'react';
import type { Row } from '@conflux/shared';

export interface DataTableProps {
  rows: Row[];
  /** Column order; inferred from the union of row keys when omitted. */
  columns?: string[];
  /** CSS max-height of the scroll area (header stays pinned). */
  maxHeight?: number | string;
  emptyMessage?: string;
  onRowClick?: (row: Row, index: number) => void;
}

export function inferColumns(rows: Row[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) seen.add(k);
  return [...seen];
}

function compact(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

export function renderCell(v: unknown): { node: ReactNode; className?: string; title?: string } {
  if (v === null || v === undefined) return { node: <span className="cx-null">—</span> };
  if (typeof v === 'number' || typeof v === 'bigint') return { node: String(v), className: 'num' };
  if (typeof v === 'boolean') return { node: <span className="mono">{String(v)}</span> };
  if (v instanceof Date) return { node: v.toISOString() };
  if (typeof v === 'object') {
    const s = compact(v);
    return { node: <span className="mono cx-json">{s}</span>, title: s.length > 40 ? s : undefined };
  }
  const s = String(v);
  return { node: s, title: s.length > 40 ? s : undefined };
}

export function DataTable({ rows, columns, maxHeight = 420, emptyMessage = 'No rows', onRowClick }: DataTableProps) {
  const cols = useMemo(() => {
    const inferred = inferColumns(rows);
    if (!columns) return inferred;
    return [...columns, ...inferred.filter((c) => !columns.includes(c))];
  }, [rows, columns]);
  const numeric = useMemo(() => {
    const out = new Set<string>();
    for (const c of cols) {
      let any = false;
      let all = true;
      for (const r of rows) {
        const v = r[c];
        if (v == null) continue;
        any = true;
        if (typeof v !== 'number') {
          all = false;
          break;
        }
      }
      if (any && all) out.add(c);
    }
    return out;
  }, [rows, cols]);

  if (cols.length === 0) return <div className="empty cx-table-empty">{emptyMessage}</div>;

  return (
    <div className="table-wrap" style={{ maxHeight }} tabIndex={0} role="region" aria-label="Data table">
      <table className="table">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c} scope="col" className={numeric.has(c) ? 'cx-th-num' : undefined}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={cols.length} className="cx-table-none">
                {emptyMessage}
              </td>
            </tr>
          )}
          {rows.map((r, i) => (
            <tr
              key={i}
              className={onRowClick ? 'cx-row-click' : undefined}
              onClick={onRowClick ? () => onRowClick(r, i) : undefined}
            >
              {cols.map((c) => {
                const cell = renderCell(r[c]);
                return (
                  <td key={c} className={cell.className} title={cell.title}>
                    {cell.node}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

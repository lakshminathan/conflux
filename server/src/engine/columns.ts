import type { ColumnInfo, FieldType, Row } from '@conflux/shared';

const ISO_LIKE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function typeOf(value: unknown): FieldType {
  if (typeof value === 'number' || typeof value === 'bigint') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value instanceof Date) return 'datetime';
  if (typeof value === 'string') return ISO_LIKE.test(value) ? 'datetime' : 'string';
  return 'json';
}

/** Union of keys in the first 200 rows; each column typed by its first non-null value. */
export function inferColumns(rows: Row[]): ColumnInfo[] {
  const types = new Map<string, FieldType | null>();
  for (let i = 0; i < rows.length && i < 200; i++) {
    const row = rows[i];
    for (const name of Object.keys(row)) {
      const known = types.get(name);
      if (known) continue;
      const v = row[name];
      types.set(name, v === null || v === undefined ? null : typeOf(v));
    }
  }
  return [...types].map(([name, type]) => ({ name, type: type ?? 'string' }));
}

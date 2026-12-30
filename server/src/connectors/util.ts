import type { Row, TestResult } from '@conflux/shared';

export const TEST_TIMEOUT_MS = 8000;

export function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  const s = String(v).trim();
  return s === '' ? fallback : s;
}

export function num(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function bool(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off', ''].includes(s)) return false;
  }
  if (typeof v === 'number') return v !== 0;
  return fallback;
}

export function errMsg(e: unknown): string {
  if (e instanceof AggregateError && e.errors.length) return e.errors.map(errMsg).join('; ');
  if (e instanceof Error) {
    const cause = (e as { cause?: unknown }).cause;
    const base = e.message || e.name;
    return cause instanceof Error && cause.message && !base.includes(cause.message) ? `${base}: ${cause.message}` : base;
  }
  return String(e);
}

/** A config value of type 'json' may arrive as an object or as the JSON text the user typed. */
export function jsonValue(v: unknown, label: string): unknown {
  if (v === null || v === undefined) return undefined;
  if (typeof v !== 'string') return v;
  if (v.trim() === '') return undefined;
  try {
    return JSON.parse(v);
  } catch (e) {
    throw new Error(`${label} is not valid JSON: ${errMsg(e)}`);
  }
}

export function jsonObject(v: unknown, label: string): Record<string, unknown> {
  const parsed = jsonValue(v, label);
  if (parsed === undefined) return {};
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${label} must be a JSON object`);
  return parsed as Record<string, unknown>;
}

export class TimeoutError extends Error {}

export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${what} timed out after ${Math.round(ms / 100) / 10}s`)), ms);
  });
  // The losing promise may still reject later; it must not become an unhandled rejection.
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Runs a connection test so that it can never throw and never hangs. */
export async function runTest(what: string, fn: () => Promise<string>, ms = TEST_TIMEOUT_MS): Promise<Omit<TestResult, 'at'>> {
  try {
    return { ok: true, message: await withTimeout(fn(), ms, what) };
  } catch (e) {
    return { ok: false, message: errMsg(e) };
  }
}

/** Makes a driver value JSON-safe. */
export function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (Buffer.isBuffer(v)) return v.toString('base64');
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto === Object.prototype || proto === null) {
      const o: Row = {};
      for (const [k, val] of Object.entries(v)) o[k] = plain(val);
      return o;
    }
    // Driver wrapper types (BigQueryTimestamp, Big, pg intervals…) print as their canonical text.
    const value = (v as { value?: unknown }).value;
    if (typeof value === 'string') return value;
    const json = typeof (v as { toJSON?: unknown }).toJSON === 'function' ? (v as { toJSON(): unknown }).toJSON() : undefined;
    if (json !== undefined && json !== v) return plain(json);
    return String(v);
  }
  return v;
}

export function plainRow(row: Record<string, unknown>): Row {
  const o: Row = {};
  for (const k of Object.keys(row)) o[k] = plain(row[k]);
  return o;
}

export function getPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)];
    else if (typeof cur === 'object') cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

/** Turns any JSON payload into rows: arrays are records, a lone object is one record, scalars are wrapped. */
export function toRows(data: unknown): Row[] {
  if (data === null || data === undefined) return [];
  const list = Array.isArray(data) ? data : [data];
  return list.map((item) => (typeof item === 'object' && item !== null && !Array.isArray(item) ? (item as Row) : { value: item }));
}

export function clampLimit(limit: unknown, fallback = 5000): number {
  const n = Math.floor(num(limit, fallback));
  return n > 0 ? n : fallback;
}

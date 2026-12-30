import type { BinaryOp } from './ast.ts';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const hasOwn = Object.prototype.hasOwnProperty;

export function isNil(v: unknown): v is null | undefined {
  return v === null || v === undefined;
}

/**
 * Own-property-only member access. Expressions are user input, so nothing inherited
 * (constructor, __proto__, methods) may ever be reachable through a path.
 */
export function safeGet(obj: unknown, key: unknown): unknown {
  if (isNil(obj) || isNil(key)) return null;
  const k = typeof key === 'number' ? String(key) : key;
  if (typeof k !== 'string' || FORBIDDEN_KEYS.has(k)) return null;
  if (typeof obj === 'string') {
    if (k === 'length') return obj.length;
    return /^\d+$/.test(k) && Number(k) < obj.length ? obj[Number(k)] : null;
  }
  if (typeof obj !== 'object' || obj instanceof Date) return null;
  if (Array.isArray(obj)) {
    if (k === 'length') return obj.length;
    if (/^-\d+$/.test(k)) return clean(obj[obj.length + Number(k)]);
    return /^\d+$/.test(k) && Number(k) < obj.length ? clean(obj[Number(k)]) : null;
  }
  return hasOwn.call(obj, k) ? clean((obj as Record<string, unknown>)[k]) : null;
}

function clean(v: unknown): unknown {
  return v === undefined || typeof v === 'function' || typeof v === 'symbol' ? null : v;
}

export function truthy(v: unknown): boolean {
  if (isNil(v) || v === false || v === '' || v === 0) return false;
  if (typeof v === 'number' && Number.isNaN(v)) return false;
  return true;
}

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** Strict numeric coercion used by operators; anything not clearly a number is null. */
export function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!NUMERIC.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

export function toStr(v: unknown): string {
  if (isNil(v)) return '';
  if (typeof v === 'string') return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v) ?? '';
    } catch {
      return '';
    }
  }
  return String(v);
}

const ISO_LIKE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}.*)?$/;
const NAIVE_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

export function isIsoLike(v: unknown): v is string {
  return typeof v === 'string' && ISO_LIKE.test(v.trim());
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
/** A trailing zone designator on a free-form date: a zone name, or a numeric offset after a time or after GMT/UTC. */
const HAS_ZONE =
  /(?:\b(?:Z|UT|UTC|GMT|[ECMP][SD]T)|(?:\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[AP]M)?|GMT|UTC)\s*[+-]\d{1,2}(?::?\d{2})?)\s*(?:\([^)]*\))?$/i;

/** Compact calendar dates (20240115) and bare years (2024) are far likelier than epochs in 1970. */
function compactDate(n: number): Date | null {
  if (!Number.isInteger(n)) return null;
  if (n >= 1900 && n <= 2199) return new Date(Date.UTC(n, 0, 1));
  if (n < 19000101 || n > 21991231) return null;
  const year = Math.floor(n / 10000);
  const month = Math.floor(n / 100) % 100;
  const day = n % 100;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d : null;
}

/** Parses a date string that carries no zone as UTC, whatever the host time zone is. */
function parseZoneless(s: string): Date {
  const utc = new Date(`${s} UTC`);
  if (!Number.isNaN(utc.getTime())) return utc;
  // Formats the engine only accepts without a suffix: re-read the local wall-clock fields as UTC.
  const local = new Date(s);
  if (Number.isNaN(local.getTime())) return local;
  return new Date(
    Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), local.getHours(), local.getMinutes(), local.getSeconds(), local.getMilliseconds()),
  );
}

/**
 * Accepts Date, date strings, epoch seconds or epoch milliseconds (also as numeric strings).
 * Strings without a zone are always read as UTC; whole numbers shaped like YYYYMMDD or a year are calendar dates.
 */
export function parseDate(v: unknown): Date | null {
  if (isNil(v) || typeof v === 'boolean') return null;
  let d: Date;
  if (v instanceof Date) {
    d = v;
  } else if (typeof v === 'number' || typeof v === 'bigint') {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    // Below 1e11 a value is read as seconds (covers years up to 5138); above, as milliseconds.
    d = compactDate(n) ?? new Date(Math.abs(n) < 1e11 ? n * 1000 : n);
  } else if (typeof v === 'string') {
    const s = v.trim();
    if (s === '') return null;
    if (NUMERIC.test(s)) return parseDate(Number(s));
    const naive = NAIVE_DATETIME.exec(s);
    if (naive) d = new Date(`${naive[1]}T${naive[2]}Z`);
    else if (DATE_ONLY.test(s) || ISO_ZONED.test(s) || HAS_ZONE.test(s)) d = new Date(s);
    else d = parseZoneless(s);
  } else {
    return null;
  }
  return Number.isNaN(d.getTime()) ? null : d;
}

function deepEqual(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > 50) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => looseEq(x, b[i], depth + 1));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  return ka.every((k) => hasOwn.call(rb, k) && looseEq(ra[k], rb[k], depth + 1));
}

export function looseEq(a: unknown, b: unknown, depth = 0): boolean {
  if (isNil(a) || isNil(b)) return isNil(a) && isNil(b);
  if (a instanceof Date || b instanceof Date) {
    const da = parseDate(a);
    const db = parseDate(b);
    return da !== null && db !== null && da.getTime() === db.getTime();
  }
  const ta = typeof a;
  const tb = typeof b;
  if (ta === tb) {
    if (ta === 'object') return deepEqual(a, b, depth);
    return a === b;
  }
  if (ta === 'object' || tb === 'object') return false;
  if (ta === 'boolean' || tb === 'boolean') {
    const [bool, other] = ta === 'boolean' ? [a, b] : [b, a];
    if (typeof other === 'string') {
      const s = other.trim().toLowerCase();
      return s === 'true' ? bool === true : s === 'false' ? bool === false : false;
    }
    return toNum(other) === (bool ? 1 : 0);
  }
  const na = toNum(a);
  const nb = toNum(b);
  return na !== null && nb !== null && na === nb;
}

/** Ordering of two values, or null when they cannot be ordered (any relational test is then false). */
export function compare(a: unknown, b: unknown): number | null {
  if (isNil(a) || isNil(b)) return null;
  if (a instanceof Date || b instanceof Date || (isIsoLike(a) && isIsoLike(b))) {
    const da = parseDate(a);
    const db = parseDate(b);
    if (da === null || db === null) return null;
    return Math.sign(da.getTime() - db.getTime());
  }
  if (typeof a === 'object' || typeof b === 'object') return null;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null) return Math.sign(na - nb);
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

export function binary(op: BinaryOp, a: unknown, b: unknown): unknown {
  switch (op) {
    case '==':
      return looseEq(a, b);
    case '!=':
      return !looseEq(a, b);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const c = compare(a, b);
      if (c === null) return false;
      return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
    }
    case '+':
      // Concatenation treats null as an empty string so a missing part never erases a label.
      if (typeof a === 'string' || typeof b === 'string') return toStr(a) + toStr(b);
      return arith(op, a, b);
    default:
      return arith(op, a, b);
  }
}

function arith(op: '+' | '-' | '*' | '/' | '%', a: unknown, b: unknown): number | null {
  if (isNil(a) || isNil(b)) return null;
  const x = toNum(a);
  const y = toNum(b);
  if (x === null || y === null) return null;
  let r: number;
  switch (op) {
    case '+':
      r = x + y;
      break;
    case '-':
      r = x - y;
      break;
    case '*':
      r = x * y;
      break;
    case '/':
      if (y === 0) return null;
      r = x / y;
      break;
    case '%':
      if (y === 0) return null;
      r = x % y;
      break;
  }
  return Number.isFinite(r) ? r : null;
}

export function isIn(needle: unknown, haystack: unknown): boolean {
  if (isNil(haystack)) return false;
  if (Array.isArray(haystack)) return haystack.some((x) => looseEq(needle, x));
  if (typeof haystack === 'string') return !isNil(needle) && haystack.includes(toStr(needle));
  if (typeof haystack === 'object' && !(haystack instanceof Date)) {
    return typeof needle === 'string' && !FORBIDDEN_KEYS.has(needle) && hasOwn.call(haystack, needle);
  }
  return false;
}

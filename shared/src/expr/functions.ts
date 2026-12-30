import { COUNTRIES, PORTS, bearingDeg, haversineKm } from '../geo.ts';
import type { FunctionSignature } from './parser.ts';
import { isIn, isNil, looseEq, parseDate, safeGet, toNum, toStr, truthy } from './values.ts';

export type FunctionCategory = 'text' | 'number' | 'logic' | 'date' | 'geo' | 'data';

export interface FunctionDoc {
  name: string;
  signature: string;
  description: string;
  category: FunctionCategory;
  example: string;
}

type Thunk = () => unknown;

interface FunctionDef {
  min: number;
  max: number;
  fn?: (...args: unknown[]) => unknown;
  /** Receives unevaluated arguments so branches that are not taken never run. */
  lazy?: (args: Thunk[]) => unknown;
}

const defs = new Map<string, FunctionDef>();
const byLowerName = new Map<string, string>();
export const FUNCTIONS: FunctionDoc[] = [];

function arity(signature: string): { min: number; max: number } {
  const inner = signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')')).trim();
  if (inner === '') return { min: 0, max: 0 };
  const params = inner.split(',').map((p) => p.trim());
  const variadic = params.some((p) => p.startsWith('...'));
  const required = params.filter((p) => !p.startsWith('...') && !p.endsWith('?')).length;
  return { min: required, max: variadic ? Infinity : params.length };
}

/** Arity is derived from the signature: `name?` is optional, `...name` is variadic. */
function define(
  category: FunctionCategory,
  signature: string,
  description: string,
  example: string,
  impl: ((...args: any[]) => unknown) | { lazy: (args: Thunk[]) => unknown },
  minOverride?: number,
): void {
  const name = signature.slice(0, signature.indexOf('('));
  const a = arity(signature);
  const def: FunctionDef = { min: minOverride ?? a.min, max: a.max };
  if (typeof impl === 'function') def.fn = impl;
  else def.lazy = impl.lazy;
  defs.set(name, def);
  byLowerName.set(name.toLowerCase(), name);
  FUNCTIONS.push({ name, signature, description, category, example });
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

/** Function names are matched case-insensitively so SQL-style UPPER(x) works. */
export function lookupFunction(name: string): FunctionSignature | { suggestion?: string } {
  const canonical = defs.has(name) ? name : byLowerName.get(name.toLowerCase());
  if (canonical !== undefined) {
    const d = defs.get(canonical)!;
    return { name: canonical, min: d.min, max: d.max };
  }
  let best: string | undefined;
  let bestDist = Math.max(1, Math.floor(name.length / 3)) + 1;
  for (const [lower, real] of byLowerName) {
    const dist = editDistance(name.toLowerCase(), lower);
    if (dist < bestDist) {
      best = real;
      bestDist = dist;
    }
  }
  return { suggestion: best };
}

export function callFunction(name: string, args: Thunk[]): unknown {
  const def = defs.get(name)!;
  const out = def.lazy ? def.lazy(args) : def.fn!(...args.map((a) => a() ?? null));
  if (out === undefined || (typeof out === 'number' && !Number.isFinite(out))) return null;
  return out;
}

// ───────────────────────────── helpers ─────────────────────────────

const MAX_STRING = 100_000;

/** Wraps a string function so a null subject yields null instead of an empty string. */
const text =
  <A extends unknown[]>(f: (s: string, ...rest: A) => unknown) =>
  (v: unknown, ...rest: A): unknown =>
    isNil(v) ? null : f(toStr(v), ...rest);

const num =
  (f: (n: number) => number) =>
  (v: unknown): number | null => {
    const n = lenientNumber(v);
    return n === null ? null : f(n);
  };

/** Like toNum but forgiving about thousands separators, currency symbols and percent signs. */
function lenientNumber(v: unknown): number | null {
  if (typeof v === 'string') {
    const s = v.replace(/[\s,_]/g, '').replace(/^([+-]?)[$€£¥₹]/, '$1').replace(/%$/, '');
    return s === '' ? null : toNum(s);
  }
  return toNum(v);
}

function roundTo(n: number, digits: number): number {
  const f = 10 ** Math.max(-15, Math.min(15, Math.trunc(digits)));
  const abs = Math.abs(n);
  // The relative epsilon nudges values such as 1.005 that sit just below the half in binary.
  return (Math.sign(n) * Math.round((abs + abs * Number.EPSILON) * f)) / f;
}

// ───────────── regular expressions ─────────────
// Patterns come from users and run synchronously, so three guards keep one cell from stalling the process:
// patterns that can backtrack exponentially are rejected when compiled, the subject length is capped, and
// calls whose worst case is large run under a hard time limit where the runtime offers one (Node).

const MAX_REGEX_SUBJECT = 100_000;
const REGEX_BUDGET_MS = 100;
/** Estimated backtracking steps below which a call is cheap enough to run without the time limit. */
const REGEX_DIRECT_STEPS = 1e7;
const REGEX_BLOCK_MS = 5 * 60_000;

interface Quantifier {
  min: number;
  max: number;
  end: number;
}

function quantifierAt(src: string, i: number): Quantifier | null {
  const c = src[i];
  let q: Quantifier | null = null;
  if (c === '*') q = { min: 0, max: Infinity, end: i + 1 };
  else if (c === '+') q = { min: 1, max: Infinity, end: i + 1 };
  else if (c === '?') q = { min: 0, max: 1, end: i + 1 };
  else if (c === '{') {
    const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(src.slice(i, i + 24));
    if (!m) return null;
    const min = Number(m[1]);
    q = { min, max: m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]), end: i + m[0].length };
  }
  if (q && src[q.end] === '?') q.end++;
  return q;
}

interface GroupFrame {
  /** A quantifier other than an exact count occurs somewhere inside. */
  quantified: boolean;
  /** An alternation inside cannot be shown to be unambiguous. */
  ambiguous: boolean;
  /** First atom of each alternative: a literal character, or null when it is anything else. */
  firsts: (string | null)[];
  atStart: boolean;
}

const newFrame = (): GroupFrame => ({ quantified: false, ambiguous: false, firsts: [null], atStart: true });

function closeFrame(f: GroupFrame, ignoreCase: boolean): void {
  if (f.firsts.length < 2) return;
  const keys = f.firsts.map((k) => (k !== null && ignoreCase ? k.toLowerCase() : k));
  if (keys.includes(null) || new Set(keys).size !== keys.length) f.ambiguous = true;
}

/**
 * Rejects the pattern shapes that backtrack exponentially — a repeated group that itself contains a
 * quantifier, or alternatives that can match the same text — and returns the number of unbounded quantifiers.
 */
function inspectPattern(src: string, ignoreCase: boolean): number {
  const stack: GroupFrame[] = [newFrame()];
  let unbounded = 0;
  let i = 0;
  while (i < src.length) {
    const top = stack[stack.length - 1]!;
    const c = src[i]!;
    let literal: string | null = null;
    let closed: GroupFrame | null = null;
    if (c === '|') {
      top.firsts.push(null);
      top.atStart = true;
      i++;
      continue;
    }
    if (c === '(') {
      const prefix = /^\((?:\?(?::|=|!|<=|<!|<[^>]*>))?/.exec(src.slice(i))!;
      top.atStart = false;
      stack.push(newFrame());
      i += prefix[0].length;
      continue;
    }
    if (c === ')') {
      if (stack.length > 1) {
        closed = stack.pop()!;
        closeFrame(closed, ignoreCase);
        const parent = stack[stack.length - 1]!;
        parent.quantified ||= closed.quantified;
        parent.ambiguous ||= closed.ambiguous;
      }
      i++;
    } else if (c === '\\') {
      const next = src[i + 1] ?? '';
      if (!/[A-Za-z0-9]/.test(next)) literal = next;
      i += 2;
    } else if (c === '[') {
      i++;
      if (src[i] === '^') i++;
      if (src[i] === ']') i++;
      while (i < src.length && src[i] !== ']') i += src[i] === '\\' ? 2 : 1;
      i++;
    } else {
      if (!'.^$'.includes(c)) literal = c;
      i++;
    }

    const frame = stack[stack.length - 1]!;
    if (!closed && frame.atStart) frame.firsts[frame.firsts.length - 1] = literal;
    frame.atStart = false;

    const q = quantifierAt(src, i);
    if (!q) continue;
    i = q.end;
    if (q.min === q.max) continue;
    if (q.max === Infinity || q.max > 1000) unbounded++;
    if (q.max > 1 && closed && (closed.quantified || closed.ambiguous)) {
      throw new Error(
        `regular expression "${src}" repeats a group that itself contains ${closed.quantified ? 'a quantifier' : 'overlapping alternatives'}, ` +
          'which can take exponential time; rewrite it without the nested repetition',
      );
    }
    for (const f of stack) f.quantified = true;
  }
  return unbounded;
}

interface SafeRegex {
  re: RegExp;
  unbounded: number;
  blockedUntil: number;
}

interface VmLike {
  createContext(sandbox: object): object;
  Script: new (code: string) => { runInContext(context: object, options: { timeout: number }): unknown };
}

type RegexOp = 'test' | 'exec' | 'replace';
let timedRunner: ((op: RegexOp, re: RegExp, s: string, replacement: string) => unknown) | null | undefined;

/** Node can interrupt a running regular expression; browsers cannot, so there the runner is null. */
function getTimedRunner(): typeof timedRunner {
  if (timedRunner !== undefined) return timedRunner;
  timedRunner = null;
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
    const vm = proc?.getBuiltinModule?.('node:vm') as VmLike | undefined;
    if (vm) {
      const sandbox: { re: RegExp | null; s: string; r: string } = { re: null, s: '', r: '' };
      const context = vm.createContext(sandbox);
      const scripts: Record<RegexOp, InstanceType<VmLike['Script']>> = {
        test: new vm.Script('re.test(s)'),
        exec: new vm.Script('re.exec(s)'),
        replace: new vm.Script('s.replace(re, r)'),
      };
      timedRunner = (op, re, s, replacement) => {
        sandbox.re = re;
        sandbox.s = s;
        sandbox.r = replacement;
        try {
          return scripts[op].runInContext(context, { timeout: REGEX_BUDGET_MS });
        } finally {
          sandbox.re = null;
          sandbox.s = '';
        }
      };
    }
  } catch {
    timedRunner = null;
  }
  return timedRunner;
}

const regexCache = new Map<string, SafeRegex>();
function regex(pattern: unknown, flags: string): SafeRegex {
  const src = toStr(pattern);
  if (src.length > 500) throw new Error('pattern is too long');
  const key = `${flags}/${src}`;
  let entry = regexCache.get(key);
  if (!entry) {
    let re: RegExp;
    try {
      re = new RegExp(src, flags);
    } catch {
      throw new Error(`invalid regular expression "${src}"`);
    }
    entry = { re, unbounded: inspectPattern(src, flags.includes('i')), blockedUntil: 0 };
    if (regexCache.size > 500) regexCache.clear();
    regexCache.set(key, entry);
  }
  return entry;
}

function runRegex(entry: SafeRegex, op: RegexOp, subject: string, replacement = ''): unknown {
  const { re } = entry;
  if (subject.length > MAX_REGEX_SUBJECT) {
    throw new Error(`text is too long for a regular expression (${subject.length} characters, limit ${MAX_REGEX_SUBJECT})`);
  }
  re.lastIndex = 0;
  const direct = (): unknown => (op === 'test' ? re.test(subject) : op === 'exec' ? re.exec(subject) : subject.replace(re, replacement));
  // Each unbounded quantifier, and the search for a starting point, can multiply the work by the subject length.
  const steps = Math.max(1, subject.length) ** (entry.unbounded === 0 ? 1 : entry.unbounded + 1);
  if (steps <= REGEX_DIRECT_STEPS) return direct();
  const slow = `regular expression "${re.source}" is too slow on this text (possible catastrophic backtracking)`;
  if (entry.blockedUntil > Date.now()) throw new Error(slow);
  const timed = getTimedRunner();
  if (!timed) {
    if (steps > REGEX_DIRECT_STEPS * 100) throw new Error(slow);
    return direct();
  }
  try {
    return timed(op, re, subject, replacement);
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
    // One timeout is enough: later long inputs fail at once instead of each burning the budget again.
    entry.blockedUntil = Date.now() + REGEX_BLOCK_MS;
    throw new Error(slow);
  }
}

function words(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9\u00C0-\uFFFF]+/)
    .filter((w) => w !== '');
}

function flatNumbers(args: unknown[]): number[] {
  const out: number[] = [];
  for (const a of args) {
    for (const v of Array.isArray(a) ? a : [a]) {
      const n = lenientNumber(v);
      if (n !== null) out.push(n);
    }
  }
  return out;
}

const UNIT_MS: Record<string, number> = {
  millisecond: 1,
  ms: 1,
  second: 1000,
  sec: 1000,
  s: 1000,
  minute: 60_000,
  min: 60_000,
  m: 60_000,
  hour: 3_600_000,
  hr: 3_600_000,
  h: 3_600_000,
  day: 86_400_000,
  d: 86_400_000,
  week: 604_800_000,
  w: 604_800_000,
};

function unitOf(unit: unknown): string {
  const raw = toStr(unit).trim().toLowerCase();
  const u = raw.length > 2 && raw.endsWith('s') ? raw.slice(0, -1) : raw;
  if (u in UNIT_MS || u === 'month' || u === 'year') return u;
  throw new Error(`unknown unit "${toStr(unit)}" (use 'second', 'minute', 'hour', 'day', 'week', 'month' or 'year')`);
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());
const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

const datePart =
  (f: (d: Date) => number) =>
  (v: unknown): number | null => {
    const d = parseDate(v);
    return d === null ? null : f(d);
  };

/** Calendar-month arithmetic that stays in the target month: Jan 31 + 1 month is the last day of February. */
function addMonths(d: Date, months: number): Date {
  const out = new Date(d.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const daysInMonth = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, daysInMonth));
  return out;
}

function monthsBetween(a: Date, b: Date): number {
  const sign = b.getTime() >= a.getTime() ? 1 : -1;
  const [from, to] = sign === 1 ? [a, b] : [b, a];
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (addMonths(from, months).getTime() > to.getTime()) months--;
  return sign * months;
}

const own = <T>(table: Record<string, T>, key: string): T | null =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key]! : null;

const country = (code: unknown) => (isNil(code) ? null : own(COUNTRIES, toStr(code).trim().toUpperCase()));
const port = (code: unknown) => (isNil(code) ? null : own(PORTS, toStr(code).replace(/[\s-]/g, '').toUpperCase()));

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US',
  'united states of america': 'US',
  america: 'US',
  uk: 'GB',
  'great britain': 'GB',
  britain: 'GB',
  england: 'GB',
  'korea republic of': 'KR',
  'republic of korea': 'KR',
  korea: 'KR',
  'russian federation': 'RU',
  'czech republic': 'CZ',
  turkiye: 'TR',
  uae: 'AE',
  'viet nam': 'VN',
  'ivory coast': 'CI',
  burma: 'MM',
  holland: 'NL',
  'democratic republic of the congo': 'CD',
  'peoples republic of china': 'CN',
  prc: 'CN',
  macau: 'MO',
  swaziland: 'SZ',
};

let countryByName: Map<string, string> | undefined;
function countryCode(v: unknown): string | null {
  if (isNil(v)) return null;
  const s = toStr(v).trim();
  if (s.length === 2 && own(COUNTRIES, s.toUpperCase())) return s.toUpperCase();
  if (!countryByName) {
    countryByName = new Map(Object.entries(COUNTRY_ALIASES));
    for (const [code, info] of Object.entries(COUNTRIES)) countryByName.set(fold(info.name), code);
  }
  return countryByName.get(fold(s)) ?? null;
}

let portByName: Map<string, string> | undefined;
function portCode(v: unknown): string | null {
  if (isNil(v)) return null;
  const s = toStr(v);
  if (port(s)) return s.replace(/[\s-]/g, '').toUpperCase();
  if (!portByName) {
    portByName = new Map();
    for (const [code, info] of Object.entries(PORTS)) {
      // "Nhava Sheva (Mumbai)" answers to the full name and to each of its parts.
      for (const part of [info.name, ...info.name.split(/[()/]/)]) {
        const key = fold(part);
        if (key !== '' && !portByName.has(key)) portByName.set(key, code);
      }
    }
  }
  return portByName.get(fold(s)) ?? null;
}

function coords(args: unknown[]): number[] | null {
  const out = args.map(lenientNumber);
  return out.some((n) => n === null) ? null : (out as number[]);
}

function splitPath(path: string): string[] {
  return path
    .replace(/\[\s*(?:"([^"]*)"|'([^']*)'|([^\]]*))\s*\]/g, (_m, a, b, c) => `.${a ?? b ?? c}`)
    .split('.')
    .filter((p) => p !== '');
}

// ───────────────────────────── text ─────────────────────────────

define('text', 'upper(text)', 'Converts text to upper case.', "upper(carrier_code) → 'MAEU'", text((s) => s.toUpperCase()));
define('text', 'lower(text)', 'Converts text to lower case.', "lower(email) → 'ops@acme.com'", text((s) => s.toLowerCase()));
define('text', 'trim(text)', 'Removes whitespace from both ends.', "trim('  CNSHA ') → 'CNSHA'", text((s) => s.trim()));
define('text', 'ltrim(text)', 'Removes leading whitespace.', "ltrim('  A1') → 'A1'", text((s) => s.trimStart()));
define('text', 'rtrim(text)', 'Removes trailing whitespace.', "rtrim('A1  ') → 'A1'", text((s) => s.trimEnd()));
define(
  'text',
  'concat(...values)',
  'Joins values into one string; nulls are skipped.',
  "concat(origin_port, '/', dest_port) → 'CNSHA/NLRTM'",
  (...args: unknown[]) => args.map(toStr).join(''),
  1,
);
define(
  'text',
  'substr(text, start, length?)',
  'Part of a string from a 0-based start; a negative start counts from the end.',
  "substr(container_no, 0, 4) → 'MSCU'",
  text((s, start: unknown, length?: unknown) => {
    const len = s.length;
    let from = Math.trunc(toNum(start) ?? 0);
    if (from < 0) from = Math.max(0, len + from);
    const count = isNil(length) ? len : Math.max(0, Math.trunc(toNum(length) ?? 0));
    return s.slice(from, from + count);
  }),
);
define(
  'text',
  'replace(text, search, replacement)',
  'Replaces every occurrence of search with replacement.',
  "replace(sku, '-', '') → 'AB1234'",
  text((s, search: unknown, replacement: unknown) => {
    const find = toStr(search);
    return find === '' ? s : s.split(find).join(toStr(replacement));
  }),
);
define(
  'text',
  'split(text, separator)',
  'Splits a string into an array.',
  "split('CNSHA>SGSIN>NLRTM', '>') → ['CNSHA','SGSIN','NLRTM']",
  text((s, sep: unknown) => s.split(toStr(sep))),
);
define(
  'text',
  'join(array, separator?)',
  'Joins array items into a string (default separator ", ").',
  "join(tags, ' | ') → 'fragile | cold-chain'",
  (arr: unknown, sep?: unknown) =>
    isNil(arr) ? null : (Array.isArray(arr) ? arr : [arr]).map(toStr).join(isNil(sep) ? ', ' : toStr(sep)),
);
define(
  'text',
  'length(value)',
  'Number of characters in a string or items in an array.',
  'length(container_no) → 11',
  (v: unknown) => {
    if (isNil(v)) return null;
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'object' && !(v instanceof Date)) return Object.keys(v).length;
    return toStr(v).length;
  },
);
define(
  'text',
  'contains(value, search)',
  'True when a string contains the search text, or an array contains the item.',
  "contains(description, 'lithium') → true",
  // A null search matches nothing (as with the `in` operator); every string would "contain" an empty one.
  (v: unknown, search: unknown) => (isNil(v) ? false : Array.isArray(v) ? isIn(search, v) : !isNil(search) && toStr(v).includes(toStr(search))),
);
define(
  'text',
  'startsWith(text, prefix)',
  'True when the text begins with prefix.',
  "startsWith(hs_code, '8507') → true",
  (v: unknown, prefix: unknown) => !isNil(v) && !isNil(prefix) && toStr(v).startsWith(toStr(prefix)),
);
define(
  'text',
  'endsWith(text, suffix)',
  'True when the text ends with suffix.',
  "endsWith(file_name, '.csv') → true",
  (v: unknown, suffix: unknown) => !isNil(v) && !isNil(suffix) && toStr(v).endsWith(toStr(suffix)),
);
define(
  'text',
  'indexOf(text, search)',
  'Position of the first occurrence of search (0-based), or -1.',
  "indexOf('MSCU1234567', '1') → 4",
  (v: unknown, search: unknown) =>
    isNil(v) ? null : Array.isArray(v) ? v.findIndex((x) => looseEq(x, search)) : isNil(search) ? null : toStr(v).indexOf(toStr(search)),
);
define(
  'text',
  'lpad(text, length, pad?)',
  'Pads the start of the text to the given length (default pad is a space).',
  "lpad(order_no, 8, '0') → '00004217'",
  text((s, length: unknown, fill?: unknown) =>
    s.padStart(Math.min(MAX_STRING, Math.trunc(toNum(length) ?? 0)), isNil(fill) ? ' ' : toStr(fill)),
  ),
);
define(
  'text',
  'rpad(text, length, pad?)',
  'Pads the end of the text to the given length (default pad is a space).',
  "rpad(code, 5, 'X') → 'ABXXX'",
  text((s, length: unknown, fill?: unknown) =>
    s.padEnd(Math.min(MAX_STRING, Math.trunc(toNum(length) ?? 0)), isNil(fill) ? ' ' : toStr(fill)),
  ),
);
define(
  'text',
  'regexMatch(text, pattern, flags?)',
  'True when the text matches the regular expression.',
  "regexMatch(container_no, '^[A-Z]{4}\\\\d{7}$') → true",
  (v: unknown, pattern: unknown, flags?: unknown) =>
    !isNil(v) && runRegex(regex(pattern, toStr(flags).replace(/[^imsu]/g, '')), 'test', toStr(v)) === true,
);
define(
  'text',
  'regexExtract(text, pattern, group?)',
  'First match of the pattern, or the given capture group; null when there is no match.',
  "regexExtract(reference, 'PO-(\\\\d+)', 1) → '4217'",
  (v: unknown, pattern: unknown, group?: unknown) => {
    if (isNil(v)) return null;
    const m = runRegex(regex(pattern, ''), 'exec', toStr(v)) as RegExpExecArray | null;
    if (!m) return null;
    return m[Math.max(0, Math.trunc(toNum(group) ?? 0))] ?? null;
  },
);
define(
  'text',
  'regexReplace(text, pattern, replacement)',
  'Replaces every match of the pattern; $1, $2 refer to capture groups.',
  "regexReplace(phone, '[^0-9]', '') → '31201234567'",
  text((s, pattern: unknown, replacement: unknown) => runRegex(regex(pattern, 'g'), 'replace', s, toStr(replacement))),
);
define(
  'text',
  'titleCase(text)',
  'Capitalises the first letter of every word.',
  "titleCase('port of rotterdam') → 'Port Of Rotterdam'",
  text((s) => s.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_m, pre: string, ch: string) => pre + ch.toUpperCase())),
);
define(
  'text',
  'lowerCamel(text)',
  'Converts words, snake_case or kebab-case to lowerCamelCase.',
  "lowerCamel('Estimated arrival_date') → 'estimatedArrivalDate'",
  text((s) =>
    words(s)
      .map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase()))
      .join(''),
  ),
);
define(
  'text',
  'snakeCase(text)',
  'Converts words or camelCase to snake_case.',
  "snakeCase('estimatedArrival Date') → 'estimated_arrival_date'",
  text((s) => words(s).map((w) => w.toLowerCase()).join('_')),
);
define(
  'text',
  'toString(value)',
  'Converts any value to text (objects become JSON); null stays null.',
  "toString(4217) → '4217'",
  (v: unknown) => (isNil(v) ? null : toStr(v)),
);

// ───────────────────────────── number ─────────────────────────────

define(
  'number',
  'toNumber(value)',
  'Parses a number; tolerates thousands separators, currency symbols and %. Null when not numeric.',
  "toNumber('1,250.50') → 1250.5",
  lenientNumber,
);
define(
  'number',
  'toInt(value)',
  'Parses a number and drops the fractional part.',
  "toInt('42.9') → 42",
  num((n) => Math.trunc(n)),
);
define(
  'number',
  'round(value, digits?)',
  'Rounds half away from zero to the given number of decimals (default 0).',
  'round(weight_kg * 2.20462, 1) → 121.3',
  (v: unknown, digits?: unknown) => {
    const n = lenientNumber(v);
    return n === null ? null : roundTo(n, toNum(digits) ?? 0);
  },
);
define('number', 'floor(value)', 'Rounds down to the nearest integer.', 'floor(7.8) → 7', num(Math.floor));
define('number', 'ceil(value)', 'Rounds up to the nearest integer.', 'ceil(pallets / 33) → 3', num(Math.ceil));
define('number', 'abs(value)', 'Absolute value.', 'abs(delay_hours) → 6', num(Math.abs));
define(
  'number',
  'min(...values)',
  'Smallest of the numbers (arrays are expanded, nulls ignored).',
  'min(quoted_price, contract_price) → 1180',
  (...args: unknown[]) => {
    const ns = flatNumbers(args);
    return ns.length ? ns.reduce((a, b) => (b < a ? b : a)) : null;
  },
  1,
);
define(
  'number',
  'max(...values)',
  'Largest of the numbers (arrays are expanded, nulls ignored).',
  'max(gross_weight, volumetric_weight) → 412',
  (...args: unknown[]) => {
    const ns = flatNumbers(args);
    return ns.length ? ns.reduce((a, b) => (b > a ? b : a)) : null;
  },
  1,
);
define(
  'number',
  'sum(...values)',
  'Adds the numbers (arrays are expanded, nulls ignored).',
  'sum(freight, insurance, duty) → 2340.5',
  (...args: unknown[]) => flatNumbers(args).reduce((a, b) => a + b, 0),
  1,
);
define(
  'number',
  'clamp(value, low, high)',
  'Limits a number to the range low..high.',
  'clamp(progress, 0, 1) → 1',
  (v: unknown, low: unknown, high: unknown) => {
    const n = lenientNumber(v);
    const lo = toNum(low);
    const hi = toNum(high);
    if (n === null) return null;
    return Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, n));
  },
);
define(
  'number',
  'sqrt(value)',
  'Square root; null for negative numbers.',
  'sqrt(144) → 12',
  num((n) => (n < 0 ? NaN : Math.sqrt(n))),
);
define(
  'number',
  'pow(base, exponent)',
  'Raises base to the exponent.',
  'pow(2, 10) → 1024',
  (base: unknown, exp: unknown) => {
    const b = lenientNumber(base);
    const e = lenientNumber(exp);
    return b === null || e === null ? null : b ** e;
  },
);

// ───────────────────────────── logic ─────────────────────────────

define(
  'logic',
  'if(condition, then, else?)',
  'Returns then when the condition is truthy, otherwise else (null when omitted).',
  "if(weight_kg > 1000, 'heavy', 'standard') → 'heavy'",
  { lazy: (a) => (truthy(a[0]!()) ? a[1]!() : a[2] ? a[2]() : null) },
);
define(
  'logic',
  'coalesce(...values)',
  'First value that is not null.',
  "coalesce(actual_arrival, estimated_arrival, 'unknown')",
  {
    lazy: (a) => {
      for (const t of a) {
        const v = t();
        if (!isNil(v)) return v;
      }
      return null;
    },
  },
  1,
);
define(
  'logic',
  'switch(value, case1, result1, ..., default?)',
  'Returns the result paired with the first case equal to value, else the trailing default (or null).',
  "switch(status, 'DEP', 'at_sea', 'ARR', 'destination_port', 'origin')",
  {
    lazy: (a) => {
      const v = a[0]!();
      let i = 1;
      for (; i + 1 < a.length; i += 2) {
        if (looseEq(v, a[i]!())) return a[i + 1]!();
      }
      return i < a.length ? a[i]!() : null;
    },
  },
);
defs.get('switch')!.min = 3;
defs.get('switch')!.max = Infinity;
define('logic', 'isNull(value)', 'True when the value is null or missing.', 'isNull(customs_cleared_at) → true', (v: unknown) => isNil(v));
define(
  'logic',
  'isEmpty(value)',
  'True for null, blank text, and empty arrays or objects.',
  "isEmpty(trim(notes)) → true",
  (v: unknown) => {
    if (isNil(v)) return true;
    if (typeof v === 'string') return v.trim() === '';
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object' && !(v instanceof Date)) return Object.keys(v).length === 0;
    return false;
  },
);
define(
  'logic',
  'nullIf(value, match)',
  'Null when value equals match, otherwise value. Handy for sentinel values.',
  "nullIf(eta, 'N/A') → null",
  (v: unknown, match: unknown) => (looseEq(v, match) ? null : v),
);
define(
  'logic',
  'toBool(value)',
  "Parses booleans: true/yes/y/1/on and false/no/n/0/off. Null when unrecognised.",
  "toBool('Y') → true",
  (v: unknown) => {
    if (isNil(v)) return null;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v !== 'string') return true;
    const s = v.trim().toLowerCase();
    if (['true', 't', 'yes', 'y', '1', 'on'].includes(s)) return true;
    if (['false', 'f', 'no', 'n', '0', 'off', ''].includes(s)) return false;
    return null;
  },
);

// ───────────────────────────── date ─────────────────────────────

define('date', 'now()', 'Current time as an ISO-8601 string.', "now() → '2026-03-14T09:26:53.000Z'", () => new Date().toISOString());
define(
  'date',
  'toDate(value)',
  'Parses an ISO string, epoch seconds, epoch milliseconds or date into an ISO-8601 string. Zone-less times are read as UTC.',
  "toDate(1767225600) → '2026-01-01T00:00:00.000Z'",
  (v: unknown) => iso(parseDate(v)),
);
define(
  'date',
  'dateAdd(date, amount, unit)',
  "Adds an amount of 'second', 'minute', 'hour', 'day', 'week', 'month' or 'year' to a date.",
  "dateAdd(departed_at, 21, 'day') → '2026-02-05T08:00:00.000Z'",
  (v: unknown, amount: unknown, unit: unknown) => {
    const d = parseDate(v);
    const n = toNum(amount);
    if (d === null || n === null) return null;
    const u = unitOf(unit);
    if (u === 'month' || u === 'year') {
      const out = addMonths(d, Math.trunc(n) * (u === 'year' ? 12 : 1));
      return iso(Number.isNaN(out.getTime()) ? null : out);
    }
    const out = new Date(d.getTime() + n * UNIT_MS[u]!);
    return iso(Number.isNaN(out.getTime()) ? null : out);
  },
);
define(
  'date',
  'dateDiff(start, end, unit)',
  'Time from start to end in the given unit (end − start; fractional, negative when end is earlier). Months and years are whole calendar units.',
  "dateDiff(departed_at, arrived_at, 'day') → 21.5",
  (a: unknown, b: unknown, unit: unknown) => {
    const from = parseDate(a);
    const to = parseDate(b);
    if (from === null || to === null) return null;
    const u = unitOf(unit);
    if (u === 'month') return monthsBetween(from, to);
    if (u === 'year') return Math.trunc(monthsBetween(from, to) / 12);
    return (to.getTime() - from.getTime()) / UNIT_MS[u]!;
  },
);
define(
  'date',
  'formatDate(date, format)',
  "Formats a date in UTC using yyyy, yy, MM, dd, HH, mm, ss and SSS tokens; text in 'single quotes' is kept as is.",
  "formatDate(eta, 'dd/MM/yyyy HH:mm') → '05/02/2026 08:00'",
  (v: unknown, format: unknown) => {
    const d = parseDate(v);
    if (d === null) return null;
    return toStr(format).replace(/'([^']*)'|yyyy|yy|MM|dd|HH|mm|ss|SSS/g, (m, literal?: string) => {
      if (literal !== undefined) return literal;
      switch (m) {
        case 'yyyy':
          return pad(d.getUTCFullYear(), 4);
        case 'yy':
          return pad(d.getUTCFullYear() % 100);
        case 'MM':
          return pad(d.getUTCMonth() + 1);
        case 'dd':
          return pad(d.getUTCDate());
        case 'HH':
          return pad(d.getUTCHours());
        case 'mm':
          return pad(d.getUTCMinutes());
        case 'ss':
          return pad(d.getUTCSeconds());
        default:
          return pad(d.getUTCMilliseconds(), 3);
      }
    });
  },
);
define('date', 'year(date)', 'Year of a date (UTC).', 'year(departed_at) → 2026', datePart((d) => d.getUTCFullYear()));
define('date', 'month(date)', 'Month of a date, 1–12 (UTC).', 'month(departed_at) → 1', datePart((d) => d.getUTCMonth() + 1));
define('date', 'day(date)', 'Day of the month, 1–31 (UTC).', 'day(departed_at) → 15', datePart((d) => d.getUTCDate()));
define('date', 'hour(date)', 'Hour of the day, 0–23 (UTC).', 'hour(gate_in_at) → 8', datePart((d) => d.getUTCHours()));
define(
  'date',
  'dayOfWeek(date)',
  'ISO day of the week, 1 (Monday) to 7 (Sunday), in UTC.',
  'dayOfWeek(eta) → 4',
  datePart((d) => d.getUTCDay() || 7),
);
define(
  'date',
  'startOfDay(date)',
  'Midnight (UTC) of the given date as an ISO-8601 string.',
  "startOfDay(eta) → '2026-02-05T00:00:00.000Z'",
  (v: unknown) => {
    const d = parseDate(v);
    return d === null ? null : iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())));
  },
);
define(
  'date',
  'toEpoch(date)',
  'Seconds since 1970-01-01 UTC.',
  "toEpoch('2026-01-01') → 1767225600",
  datePart((d) => Math.floor(d.getTime() / 1000)),
);

// ───────────────────────────── geo ─────────────────────────────

define('geo', 'countryName(iso2)', 'Country name for an ISO-3166 alpha-2 code.', "countryName('NL') → 'Netherlands'", (v: unknown) => country(v)?.name ?? null);
define('geo', 'countryLat(iso2)', 'Latitude of the country centroid.', "countryLat('CN') → 35.9", (v: unknown) => country(v)?.lat ?? null);
define('geo', 'countryLng(iso2)', 'Longitude of the country centroid.', "countryLng('CN') → 104.2", (v: unknown) => country(v)?.lng ?? null);
define(
  'geo',
  'countryCode(name)',
  'ISO-3166 alpha-2 code for a country name (common aliases such as USA and UK are understood).',
  "countryCode('South Korea') → 'KR'",
  countryCode,
);
define('geo', 'portName(unlocode)', 'Name of a port or air hub from its UN/LOCODE.', "portName('NLRTM') → 'Rotterdam'", (v: unknown) => port(v)?.name ?? null);
define('geo', 'portCountry(unlocode)', 'ISO-2 country of a port.', "portCountry('CNSHA') → 'CN'", (v: unknown) => port(v)?.country ?? null);
define('geo', 'portLat(unlocode)', 'Latitude of a port.', "portLat('SGSIN') → 1.264", (v: unknown) => port(v)?.lat ?? null);
define('geo', 'portLng(unlocode)', 'Longitude of a port.', "portLng('SGSIN') → 103.84", (v: unknown) => port(v)?.lng ?? null);
define(
  'geo',
  'portCode(name)',
  'UN/LOCODE for a known port name.',
  "portCode('Rotterdam') → 'NLRTM'",
  portCode,
);
define(
  'geo',
  'distanceKm(lat1, lng1, lat2, lng2)',
  'Great-circle distance between two coordinates in kilometres.',
  "distanceKm(portLat('CNSHA'), portLng('CNSHA'), portLat('NLRTM'), portLng('NLRTM')) → 8944.07",
  (...args: unknown[]) => {
    const p = coords(args);
    return p === null ? null : haversineKm({ lat: p[0]!, lng: p[1]! }, { lat: p[2]!, lng: p[3]! });
  },
);
define(
  'geo',
  'bearingDeg(lat1, lng1, lat2, lng2)',
  'Initial compass bearing from the first coordinate to the second, 0–360°.',
  'bearingDeg(51.95, 4.14, 40.68, -74.1) → 290.67',
  (...args: unknown[]) => {
    const p = coords(args);
    return p === null ? null : bearingDeg({ lat: p[0]!, lng: p[1]! }, { lat: p[2]!, lng: p[3]! });
  },
);

// ───────────────────────────── data ─────────────────────────────

define(
  'data',
  'get(object, path)',
  'Reads a nested value by path; null when any step is missing.',
  "get(payload, 'legs[0].vessel.name') → 'MSC Oscar'",
  (obj: unknown, path: unknown) => {
    let v: unknown = obj;
    for (const key of Array.isArray(path) ? path : splitPath(toStr(path))) {
      if (isNil(v)) return null;
      v = safeGet(v, typeof key === 'number' ? key : toStr(key));
    }
    return v;
  },
);
define(
  'data',
  'jsonParse(text)',
  'Parses JSON text into a value; null when the text is not valid JSON.',
  "jsonParse(raw_event).container.id → 'MSCU1234567'",
  (v: unknown) => {
    if (typeof v !== 'string') return v;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return null;
    }
  },
);
define(
  'data',
  'jsonStringify(value)',
  'Serialises a value as JSON text.',
  "jsonStringify([origin, destination]) → '[\"CN\",\"NL\"]'",
  (v: unknown) => {
    try {
      return JSON.stringify(v instanceof Date ? v.toISOString() : v) ?? null;
    } catch {
      return null;
    }
  },
);
define('data', 'first(array)', 'First item of an array.', "first(split(route, '>')) → 'CNSHA'", (v: unknown) =>
  Array.isArray(v) ? safeGet(v, 0) : null,
);
define('data', 'last(array)', 'Last item of an array.', "last(split(route, '>')) → 'NLRTM'", (v: unknown) =>
  Array.isArray(v) ? safeGet(v, -1) : null,
);
define(
  'data',
  'at(array, index)',
  'Item at a 0-based index; negative indexes count from the end.',
  'at(legs, -1).port → \'NLRTM\'',
  (v: unknown, index: unknown) => {
    const i = toNum(index);
    return i === null || !(Array.isArray(v) || typeof v === 'string') ? null : safeGet(v, Math.trunc(i));
  },
);
define(
  'data',
  'typeOf(value)',
  "Type of a value: 'null', 'string', 'number', 'boolean', 'array', 'object' or 'date'.",
  "typeOf(payload) → 'object'",
  (v: unknown) => (isNil(v) ? 'null' : Array.isArray(v) ? 'array' : v instanceof Date ? 'date' : typeof v),
);

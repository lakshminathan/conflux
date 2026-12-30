import { ExprError } from './ast.ts';
import type { BinaryOp, LogicalOp, Node } from './ast.ts';

interface Token {
  k: 'num' | 'str' | 'ident' | 'op' | 'eof';
  /** Operator text, identifier name, or string contents. */
  v: string;
  n?: number;
  /** Lower-cased keyword when an unquoted identifier is one. */
  kw?: string;
  quoted?: boolean;
  pos: number;
}

export interface FunctionSignature {
  name: string;
  min: number;
  max: number;
}

export type FunctionLookup = (name: string) => FunctionSignature | { suggestion?: string };

const KEYWORDS = new Set(['true', 'false', 'null', 'and', 'or', 'not', 'in']);
const OPERATORS = [
  '===', '!==', '==', '!=', '<=', '>=', '<>', '&&', '||', '??',
  '+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '(', ')', '[', ']', ',', '.', '=',
];
const OP_ALIASES: Record<string, string> = { '===': '==', '!==': '!=', '<>': '!=', '=': '==' };
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '0': '\0' };
const MAX_DEPTH = 200;
const MAX_LENGTH = 20000;

const fail = (message: string, pos: number): never => {
  throw new ExprError(`${message} at position ${pos}`, pos);
};

const isIdentStart = (ch: string) => /[A-Za-z_$]/.test(ch) || ch > '\x7f';
const isIdentPart = (ch: string) => /[A-Za-z0-9_$]/.test(ch) || ch > '\x7f';
const isDigit = (ch: string) => ch >= '0' && ch <= '9';

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const start = i;
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] ?? ''))) {
      while (isDigit(src[i] ?? '')) i++;
      if (src[i] === '.' && isDigit(src[i + 1] ?? '')) {
        i++;
        while (isDigit(src[i] ?? '')) i++;
      } else if (src[i] === '.' && !isIdentStart(src[i + 1] ?? '')) {
        i++;
      }
      if (/[eE]/.test(src[i] ?? '') && /[0-9+-]/.test(src[i + 1] ?? '')) {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j++;
        if (isDigit(src[j] ?? '')) {
          i = j;
          while (isDigit(src[i] ?? '')) i++;
        }
      }
      if (isIdentStart(src[i] ?? '')) fail(`Invalid number "${src.slice(start, i + 1)}"`, start);
      out.push({ k: 'num', v: src.slice(start, i), n: Number(src.slice(start, i)), pos: start });
      continue;
    }
    if (ch === '"' || ch === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) fail('Unterminated string', start);
        const cur = src[i]!;
        if (cur === ch) {
          i++;
          break;
        }
        if (cur === '\\') {
          const next = src[i + 1];
          if (next === undefined) fail('Unterminated string', start);
          if (next === 'u') {
            const hex = src.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Invalid \\u escape in string', i);
            s += String.fromCharCode(parseInt(hex, 16));
            i += 6;
          } else {
            s += ESCAPES[next as string] ?? next;
            i += 2;
          }
          continue;
        }
        s += cur;
        i++;
      }
      out.push({ k: 'str', v: s, pos: start });
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end < 0) fail('Unterminated `quoted` field name', start);
      const name = src.slice(i + 1, end);
      if (name === '') fail('Empty `quoted` field name', start);
      out.push({ k: 'ident', v: name, quoted: true, pos: start });
      i = end + 1;
      continue;
    }
    if (isIdentStart(ch)) {
      while (i < src.length && isIdentPart(src[i]!)) i++;
      const v = src.slice(start, i);
      const lower = v.toLowerCase();
      const kw = KEYWORDS.has(lower) && (v === lower || v === v.toUpperCase()) ? lower : undefined;
      out.push({ k: 'ident', v, kw, pos: start });
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) {
      const hint = ch === '&' ? ' (use && or "and")' : ch === '|' ? ' (use || or "or")' : '';
      fail(`Unexpected character "${ch}"${hint}`, start);
    } else {
      out.push({ k: 'op', v: OP_ALIASES[op] ?? op, pos: start });
      i += op.length;
    }
  }
  out.push({ k: 'eof', v: '', pos: src.length });
  return out;
}

// Binding powers, lowest to highest. Unary `!`/`-` bind at 9, the keyword `not` at 5
// so that `not a == b` reads as `not (a == b)`.
const INFIX: Record<string, number> = {
  '?': 1,
  '??': 2,
  '||': 3,
  '&&': 4,
  '==': 5, '!=': 5,
  '<': 6, '<=': 6, '>': 6, '>=': 6, in: 6,
  '+': 7, '-': 7,
  '*': 8, '/': 8, '%': 8,
};

const depth = (...nodes: Node[]): number => {
  let d = 0;
  for (const n of nodes) if (n.d > d) d = n.d;
  if (d + 1 > MAX_DEPTH) fail('Expression is too deeply nested', nodes[0]?.pos ?? 0);
  return d + 1;
};

const describe = (t: Token): string =>
  t.k === 'eof' ? 'end of expression' : t.k === 'str' ? 'string' : t.k === 'num' ? `number ${t.v}` : `"${t.v}"`;

export function parse(src: string, lookup: FunctionLookup): Node {
  if (typeof src !== 'string') fail('Expression must be a string', 0);
  if (src.length > MAX_LENGTH) fail(`Expression is too long (max ${MAX_LENGTH} characters)`, MAX_LENGTH);
  const tokens = tokenize(src);
  let p = 0;
  let nesting = 0;

  const peek = (): Token => tokens[p]!;
  const next = (): Token => tokens[p++]!;
  const isOp = (v: string): boolean => peek().k === 'op' && peek().v === v;
  const expect = (v: string, context: string): Token => {
    if (!isOp(v)) fail(`Expected "${v}" ${context} but found ${describe(peek())}`, peek().pos);
    return next();
  };

  const infixOp = (): string | null => {
    const t = peek();
    if (t.k === 'op') return t.v in INFIX ? t.v : null;
    if (t.k === 'ident' && t.kw) {
      if (t.kw === 'and') return '&&';
      if (t.kw === 'or') return '||';
      if (t.kw === 'in') return 'in';
      if (t.kw === 'not' && tokens[p + 1]?.kw === 'in') return 'in';
    }
    return null;
  };

  const parseExpr = (minBp: number): Node => {
    if (++nesting > MAX_DEPTH) fail('Expression is too deeply nested', peek().pos);
    let left = parsePrefix();
    for (;;) {
      const op = infixOp();
      if (op === null) break;
      const bp = INFIX[op]!;
      if (bp < minBp) break;
      const tok = next();
      if (op === '?') {
        const a = parseExpr(0);
        expect(':', 'in conditional (cond ? a : b)');
        const b = parseExpr(bp);
        left = { t: 'cond', c: left, a, b, pos: tok.pos, d: depth(left, a, b) };
      } else if (op === 'in') {
        const neg = tok.kw === 'not';
        if (neg) next();
        const r = parseExpr(bp + 1);
        left = { t: 'in', l: left, r, neg, pos: tok.pos, d: depth(left, r) };
      } else if (op === '&&' || op === '||' || op === '??') {
        const r = parseExpr(bp + 1);
        left = { t: 'logical', op: op as LogicalOp, l: left, r, pos: tok.pos, d: depth(left, r) };
      } else {
        const r = parseExpr(bp + 1);
        left = { t: 'binary', op: op as BinaryOp, l: left, r, pos: tok.pos, d: depth(left, r) };
      }
    }
    nesting--;
    return left;
  };

  const parseArgs = (close: string, what: string): Node[] => {
    const items: Node[] = [];
    if (isOp(close)) {
      next();
      return items;
    }
    for (;;) {
      items.push(parseExpr(0));
      if (isOp(',')) {
        next();
        if (close === ']' && isOp(close)) break;
        continue;
      }
      break;
    }
    expect(close, `to close ${what}`);
    return items;
  };

  const parseCall = (tok: Token): Node => {
    const found = lookup(tok.v);
    if (!('name' in found)) {
      const hint = found.suggestion ? ` — did you mean ${found.suggestion}()?` : '';
      throw new ExprError(`Unknown function "${tok.v}" at position ${tok.pos}${hint}`, tok.pos);
    }
    next();
    const args = parseArgs(')', `the arguments of ${found.name}()`);
    if (args.length < found.min || args.length > found.max) {
      const want =
        found.min === found.max
          ? `${found.min}`
          : found.max === Infinity
            ? `at least ${found.min}`
            : `${found.min} to ${found.max}`;
      fail(
        `${found.name}() expects ${want} argument${want === '1' ? '' : 's'} but got ${args.length}`,
        tok.pos,
      );
    }
    return { t: 'call', name: found.name, args, pos: tok.pos, d: depth(...args) };
  };

  const parsePrefix = (): Node => {
    const tok = next();
    let node: Node;
    switch (tok.k) {
      case 'num':
        node = { t: 'lit', v: tok.n, pos: tok.pos, d: 1 };
        break;
      case 'str':
        node = { t: 'lit', v: tok.v, pos: tok.pos, d: 1 };
        break;
      case 'ident':
        if (tok.kw === 'true' || tok.kw === 'false') {
          node = { t: 'lit', v: tok.kw === 'true', pos: tok.pos, d: 1 };
        } else if (tok.kw === 'null') {
          node = { t: 'lit', v: null, pos: tok.pos, d: 1 };
        } else if (tok.kw === 'not') {
          const arg = parseExpr(5);
          return { t: 'unary', op: '!', arg, pos: tok.pos, d: depth(arg) };
        } else if (tok.kw) {
          return fail(`Unexpected keyword "${tok.v}" — an operand is missing before it`, tok.pos);
        } else if (!tok.quoted && isOp('(')) {
          node = parseCall(tok);
        } else {
          node = { t: 'field', path: [tok.v], pos: tok.pos, d: 1 };
        }
        break;
      case 'op':
        if (tok.v === '(') {
          node = parseExpr(0);
          expect(')', 'to close "("');
        } else if (tok.v === '[') {
          const items = parseArgs(']', 'the array');
          node = { t: 'array', items, pos: tok.pos, d: depth(...items) };
        } else if (tok.v === '-' || tok.v === '+' || tok.v === '!') {
          if (++nesting > MAX_DEPTH) fail('Expression is too deeply nested', tok.pos);
          const arg = parseExpr(9);
          nesting--;
          return { t: 'unary', op: tok.v, arg, pos: tok.pos, d: depth(arg) };
        } else {
          return fail(`Unexpected "${tok.v}"`, tok.pos);
        }
        break;
      default:
        return fail(tokens.length === 1 ? 'Expression is empty' : 'Unexpected end of expression', tok.pos);
    }
    return parsePostfix(node);
  };

  const parsePostfix = (start: Node): Node => {
    let node = start;
    for (;;) {
      if (isOp('.')) {
        next();
        const name = peek();
        if (name.k !== 'ident') fail(`Expected a field name after "." but found ${describe(name)}`, name.pos);
        next();
        node =
          node.t === 'field'
            ? { ...node, path: [...node.path, name.v] }
            : { t: 'member', obj: node, name: name.v, pos: name.pos, d: depth(node) };
      } else if (isOp('[')) {
        const open = next();
        const idx = parseExpr(0);
        expect(']', 'to close "["');
        node = { t: 'index', obj: node, idx, pos: open.pos, d: depth(node, idx) };
      } else if (isOp('(')) {
        fail('Only named functions can be called', peek().pos);
      } else {
        return node;
      }
    }
  };

  const root = parseExpr(0);
  const rest = peek();
  if (rest.k !== 'eof') {
    const hint = rest.k === 'op' ? '' : ' — an operator is missing before it';
    fail(`Unexpected ${describe(rest)}${hint}`, rest.pos);
  }
  return root;
}

/** Distinct top-level field names referenced, in order of first appearance. */
export function collectFields(root: Node): string[] {
  const seen = new Set<string>();
  const walk = (n: Node): void => {
    switch (n.t) {
      case 'lit':
        return;
      case 'field':
        seen.add(n.path[0]!);
        return;
      case 'array':
        n.items.forEach(walk);
        return;
      case 'unary':
        walk(n.arg);
        return;
      case 'binary':
      case 'logical':
      case 'in':
        walk(n.l);
        walk(n.r);
        return;
      case 'cond':
        walk(n.c);
        walk(n.a);
        walk(n.b);
        return;
      case 'member':
        walk(n.obj);
        return;
      case 'index':
        walk(n.obj);
        walk(n.idx);
        return;
      case 'call':
        n.args.forEach(walk);
        return;
    }
  };
  walk(root);
  return [...seen];
}

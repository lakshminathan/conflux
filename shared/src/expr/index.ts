import type { Row } from '../types.ts';
import { ExprError } from './ast.ts';
import type { Node } from './ast.ts';
import { FUNCTIONS, callFunction, lookupFunction } from './functions.ts';
import type { FunctionCategory, FunctionDoc } from './functions.ts';
import { collectFields, parse } from './parser.ts';
import { binary, isIn, isNil, safeGet, toNum, truthy } from './values.ts';

export { ExprError, FUNCTIONS };
/** Value semantics of the expression language, for callers that must agree with it (sorting, coercion). */
export { compare, isIsoLike, parseDate, toNum, truthy } from './values.ts';
export type { FunctionCategory, FunctionDoc };

export interface CompiledExpr {
  /**
   * Evaluates against a row. `scope` supplies extra named values that are consulted
   * when the row itself has no field of that name.
   */
  evaluate(row: Row, scope?: Record<string, unknown>): unknown;
  /** Distinct top-level field names the expression references. */
  fields: string[];
  /** Set when the whole expression is one field reference: its path, unquoted (`\`order id\`` → ['order id']). */
  fieldPath?: string[];
}

interface Ctx {
  row: unknown;
  scope: unknown;
}

function root(name: string, ctx: Ctx): unknown {
  const v = safeGet(ctx.row, name);
  return isNil(v) ? safeGet(ctx.scope, name) : v;
}

function field(path: string[], ctx: Ctx): unknown {
  let v = root(path[0]!, ctx);
  for (let i = 1; i < path.length && !isNil(v); i++) v = safeGet(v, path[i]);
  if (!isNil(v) || path.length === 1) return v ?? null;
  // Joined or flattened rows often carry literal dotted column names such as "orders.id".
  for (let n = path.length; n >= 2; n--) {
    let w = root(path.slice(0, n).join('.'), ctx);
    for (let i = n; i < path.length && !isNil(w); i++) w = safeGet(w, path[i]);
    if (!isNil(w)) return w;
  }
  return null;
}

function run(n: Node, ctx: Ctx): unknown {
  switch (n.t) {
    case 'lit':
      return n.v;
    case 'field':
      return field(n.path, ctx);
    case 'array':
      return n.items.map((x) => run(x, ctx));
    case 'unary': {
      const v = run(n.arg, ctx);
      if (n.op === '!') return !truthy(v);
      const num = toNum(v);
      if (isNil(v) || num === null) return null;
      return n.op === '-' ? -num : num;
    }
    case 'binary':
      return binary(n.op, run(n.l, ctx), run(n.r, ctx));
    case 'logical': {
      const l = run(n.l, ctx);
      if (n.op === '&&') return truthy(l) ? run(n.r, ctx) : l;
      if (n.op === '||') return truthy(l) ? l : run(n.r, ctx);
      return isNil(l) ? run(n.r, ctx) : l;
    }
    case 'cond':
      return truthy(run(n.c, ctx)) ? run(n.a, ctx) : run(n.b, ctx);
    case 'in':
      return isIn(run(n.l, ctx), run(n.r, ctx)) !== n.neg;
    case 'member':
      return safeGet(run(n.obj, ctx), n.name);
    case 'index':
      return safeGet(run(n.obj, ctx), run(n.idx, ctx));
    case 'call':
      try {
        return callFunction(
          n.name,
          n.args.map((a) => () => run(a, ctx)),
        );
      } catch (e) {
        if (e instanceof ExprError) throw e;
        throw new ExprError(`${n.name}(): ${e instanceof Error ? e.message : String(e)}`, n.pos);
      }
  }
}

/** Parses and checks an expression once so it can be evaluated against many rows. Throws ExprError. */
export function compile(src: string): CompiledExpr {
  const ast = parse(src, lookupFunction);
  return {
    fields: collectFields(ast),
    ...(ast.t === 'field' ? { fieldPath: [...ast.path] } : {}),
    evaluate(row, scope) {
      const v = run(ast, { row, scope });
      return v === undefined ? null : v;
    },
  };
}

export function evaluate(src: string, row: Row): unknown {
  return compile(src).evaluate(row);
}

export function validate(src: string): { ok: true; fields: string[] } | { ok: false; error: string; pos: number } {
  try {
    return { ok: true, fields: compile(src).fields };
  } catch (e) {
    if (e instanceof ExprError) return { ok: false, error: e.message, pos: e.pos };
    return { ok: false, error: e instanceof Error ? e.message : String(e), pos: 0 };
  }
}

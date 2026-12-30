export class ExprError extends Error {
  /** 0-based character offset into the expression source. */
  pos: number;
  constructor(message: string, pos: number) {
    super(message);
    this.name = 'ExprError';
    this.pos = pos;
  }
}

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=';
export type LogicalOp = '&&' | '||' | '??';

interface Base {
  pos: number;
  /** Height of the subtree, used to bound evaluator recursion. */
  d: number;
}

export type Node =
  | (Base & { t: 'lit'; v: unknown })
  | (Base & { t: 'field'; path: string[] })
  | (Base & { t: 'array'; items: Node[] })
  | (Base & { t: 'unary'; op: '!' | '-' | '+'; arg: Node })
  | (Base & { t: 'binary'; op: BinaryOp; l: Node; r: Node })
  | (Base & { t: 'logical'; op: LogicalOp; l: Node; r: Node })
  | (Base & { t: 'cond'; c: Node; a: Node; b: Node })
  | (Base & { t: 'in'; l: Node; r: Node; neg: boolean })
  | (Base & { t: 'member'; obj: Node; name: string })
  | (Base & { t: 'index'; obj: Node; idx: Node })
  | (Base & { t: 'call'; name: string; args: Node[] });

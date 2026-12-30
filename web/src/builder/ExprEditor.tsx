import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { FUNCTIONS, validate } from '@conflux/shared';
import type { ColumnInfo } from '@conflux/shared';
import { fieldRef } from './util.ts';

type Fn = (typeof FUNCTIONS)[number];
type Suggestion = { kind: 'field'; name: string; type: string } | { kind: 'fn'; fn: Fn };
type Check = { ok: true; fields: string[] } | { ok: false; error: string; pos: number };

const NO_FIELDS: ColumnInfo[] = [];
const MAX_SUGGESTIONS = 12;
const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'true', 'false', 'null']);

interface Token {
  start: number;
  text: string;
  quoted: boolean;
}

/** The identifier being typed at the caret, or null inside a string literal / outside any word. */
function tokenAt(text: string, caret: number): Token | null {
  const before = text.slice(0, caret);
  let quote: string | null = null;
  let quoteStart = -1;
  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      quoteStart = i;
    }
  }
  if (quote === '`') return { start: quoteStart, text: before.slice(quoteStart + 1), quoted: true };
  if (quote) return null;
  const m = /[A-Za-z_][\w.]*$/.exec(before);
  return m ? { start: m.index, text: m[0], quoted: false } : null;
}

function rank(name: string, q: string): number {
  const n = name.toLowerCase();
  if (!q) return 1;
  if (n.startsWith(q)) return 0;
  if (n.includes(q)) return 1;
  return -1;
}

function suggest(token: Token | null, fields: ColumnInfo[], forced: boolean): Suggestion[] {
  if (!token && !forced) return [];
  if (token && !token.quoted && !forced && KEYWORDS.has(token.text)) return [];
  const q = (token?.text ?? '').toLowerCase();
  const scored: { s: Suggestion; r: number }[] = [];
  for (const f of fields) {
    const r = rank(f.name, q);
    if (r >= 0) scored.push({ s: { kind: 'field', name: f.name, type: f.type }, r });
  }
  if (!token?.quoted) {
    for (const fn of FUNCTIONS) {
      const r = rank(fn.name, q);
      if (r >= 0) scored.push({ s: { kind: 'fn', fn }, r: r + 0.5 });
    }
  }
  scored.sort((a, b) => a.r - b.r);
  const out = scored.slice(0, MAX_SUGGESTIONS).map((x) => x.s);
  // nothing to offer once the only candidate is exactly what is already typed
  if (out.length === 1 && out[0].kind === 'field' && token && !token.quoted && out[0].name === token.text) return [];
  return out;
}

function check(src: string): Check {
  try {
    return validate(src);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), pos: 0 };
  }
}

function FunctionsPopover(props: { anchor: DOMRect; onPick: (fn: Fn) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) props.onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      // Esc pressed inside the popover is handled by its own onKeyDown.
      if (e.key === 'Escape' && !(e.target instanceof Node && ref.current?.contains(e.target))) props.onClose();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [props]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const map = new Map<string, Fn[]>();
    for (const fn of FUNCTIONS) {
      if (needle && !`${fn.name} ${fn.description} ${fn.category}`.toLowerCase().includes(needle)) continue;
      const list = map.get(fn.category);
      if (list) list.push(fn);
      else map.set(fn.category, [fn]);
    }
    return [...map.entries()];
  }, [q]);

  // The popover is portalled to <body> but is still a React child of whatever holds the editor. Inside a Modal
  // its keys would bubble to the dialog, where Esc closes (or asks to discard) the whole form and Tab is pulled
  // back to the dialog's first control. So Esc and Tab are handled here and go no further.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    e.stopPropagation();
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>('input, button:not([disabled])'));
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !ref.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !ref.current.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };

  const width = 380;
  const height = Math.min(460, window.innerHeight - 24);
  const left = Math.max(12, Math.min(props.anchor.right - width, window.innerWidth - width - 12));
  const top = Math.max(12, Math.min(props.anchor.bottom + 6, window.innerHeight - height - 12));

  return createPortal(
    <div ref={ref} className="pb-fn-pop" style={{ left, top, width, maxHeight: height }} role="dialog" aria-label="Function reference" onKeyDown={onKeyDown}>
      <div className="pb-fn-pop-head">
        <strong>Functions</strong>
        <input className="input" autoFocus placeholder="Search functions…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="pb-fn-pop-body">
        {groups.length === 0 && <p className="muted pb-fn-none">No function matches “{q}”.</p>}
        {groups.map(([category, fns]) => (
          <section key={category}>
            <div className="eyebrow">{category}</div>
            {fns.map((fn) => (
              <button type="button" key={fn.name} className="pb-fn-item" onClick={() => props.onPick(fn)} title="Insert at cursor">
                <code className="pb-fn-sig">{fn.signature}</code>
                <span className="pb-fn-desc">{fn.description}</span>
                {fn.example && <code className="pb-fn-ex">{fn.example}</code>}
              </button>
            ))}
          </section>
        ))}
      </div>
      <div className="pb-fn-pop-foot">
        Bare names read fields of the row · <code>a.b</code> reaches into objects · <code>`odd name`</code> for unusual names
      </div>
    </div>,
    document.body,
  );
}

export interface ExprEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Upstream fields offered by autocomplete and used to flag unknown references. */
  fields?: ColumnInfo[];
  placeholder?: string;
  /** Empty is valid. */
  optional?: boolean;
  ariaLabel?: string;
}

export function ExprEditor({ value, onChange, fields = NO_FIELDS, placeholder, optional, ariaLabel }: ExprEditorProps) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const fnBtn = useRef<HTMLButtonElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const pendingValue = useRef<string | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [open, setOpen] = useState(false);
  const [forced, setForced] = useState(false);
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const [fnAnchor, setFnAnchor] = useState<DOMRect | null>(null);

  const empty = value.trim() === '';
  const result = useMemo<Check | null>(() => (empty ? null : check(value)), [value, empty]);
  const token = useMemo(() => tokenAt(value, caret), [value, caret]);
  const suggestions = useMemo(() => (open ? suggest(token, fields, forced) : []), [open, token, fields, forced]);
  const activeIdx = Math.min(active, Math.max(0, suggestions.length - 1));

  const unknown = useMemo(() => {
    if (!result?.ok || fields.length === 0) return [];
    const names = new Set(fields.map((f) => f.name));
    return result.fields.filter((f) => !names.has(f) && !names.has(f.split('.')[0]));
  }, [result, fields]);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);

  useLayoutEffect(() => {
    if (pendingCaret.current == null) return;
    // Only ever applies to the value that replaceRange produced; anything else means it went stale.
    if (ta.current && pendingValue.current === value) ta.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
    pendingValue.current = null;
  }, [value]);

  const replaceRange = (start: number, end: number, text: string) => {
    const next = value.slice(0, start) + text + value.slice(end);
    const pos = start + text.length;
    setCaret(pos);
    ta.current?.focus();
    if (next === value) {
      // Nothing to re-render, so the [value] layout effect will not run: place the caret now
      // instead of leaving it armed for whatever keystroke comes next.
      pendingCaret.current = null;
      pendingValue.current = null;
      ta.current?.setSelectionRange(pos, pos);
      return;
    }
    pendingCaret.current = pos;
    pendingValue.current = next;
    onChange(next);
  };

  const accept = (s: Suggestion) => {
    const pos = ta.current?.selectionStart ?? caret;
    const start = token ? token.start : pos;
    let end = pos;
    if (token?.quoted && value[end] === '`') end += 1;
    replaceRange(start, end, s.kind === 'field' ? fieldRef(s.name) : `${s.fn.name}(`);
    setOpen(false);
    setForced(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === ' ') {
      e.preventDefault();
      setCaret(e.currentTarget.selectionStart);
      setOpen(true);
      setForced(true);
      setActive(0);
      return;
    }
    if (suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((activeIdx + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((activeIdx - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        accept(suggestions[activeIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setForced(false);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) e.preventDefault();
  };

  /** Closes the function reference; focus goes back to the expression instead of falling out of the page. */
  const closeFunctions = () => {
    const inside = document.activeElement instanceof Element && document.activeElement.closest('.pb-fn-pop') !== null;
    setFnAnchor(null);
    if (inside) ta.current?.focus();
  };

  // Mirror of the text behind the transparent textarea; only the error span is visible.
  let mirror = null;
  if (result && !result.ok) {
    const pos = Math.max(0, Math.min(result.pos, value.length));
    const word = /^[\w.]+/.exec(value.slice(pos));
    const end = pos < value.length ? pos + (word ? word[0].length : 1) : pos;
    mirror = (
      <div className="pb-expr-mirror" aria-hidden="true">
        {value.slice(0, pos)}
        <span className="pb-expr-mark">{pos < value.length ? value.slice(pos, end) : '\u00a0\u00a0'}</span>
        {value.slice(end)}
      </div>
    );
  }

  const invalid = (result && !result.ok) || (empty && !optional);

  return (
    <div
      className="pb-expr"
      onKeyDown={(e) => {
        // With the function reference open, Esc closes that and nothing behind it (a dialog, say).
        if (fnAnchor && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeFunctions();
        }
      }}
    >
      <div className={`pb-expr-box${invalid ? ' invalid' : ''}${focused ? ' focused' : ''}`}>
        {mirror}
        <textarea
          ref={ta}
          rows={1}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={ariaLabel ?? 'Expression'}
          aria-invalid={invalid || undefined}
          className="pb-expr-input nodrag nowheel"
          placeholder={placeholder ?? (optional ? 'expression (optional)' : 'expression')}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setCaret(e.target.selectionStart);
            setOpen(true);
            setForced(false);
            setActive(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setOpen(false);
            setForced(false);
          }}
        />
        <button
          ref={fnBtn}
          type="button"
          className="pb-expr-fn"
          title="Function reference"
          aria-label="Function reference"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setFnAnchor(fnAnchor ? null : (fnBtn.current?.getBoundingClientRect() ?? null))}
        >
          ƒ Functions
        </button>
        {suggestions.length > 0 && (
          <ul className="pb-expr-suggest" role="listbox">
            {suggestions.map((s, i) => (
              <li
                key={s.kind === 'field' ? `f:${s.name}` : `fn:${s.fn.name}`}
                role="option"
                aria-selected={i === activeIdx}
                className={i === activeIdx ? 'active' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(s);
                }}
                onMouseEnter={() => setActive(i)}
              >
                {s.kind === 'field' ? (
                  <>
                    <span className="pb-sg-tag field">field</span>
                    <code>{s.name}</code>
                    <span className="pb-sg-type">{s.type}</span>
                  </>
                ) : (
                  <>
                    <span className="pb-sg-tag fn">ƒ</span>
                    <code>{s.fn.signature}</code>
                    <span className="pb-sg-desc">{s.fn.description}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {result && !result.ok ? (
        <div className="pb-expr-msg err" role="alert">
          {result.error}
          {!/position|col(umn)?\b/i.test(result.error) && <span className="pb-expr-pos"> · at position {Math.min(result.pos, value.length)}</span>}
        </div>
      ) : empty && !optional ? (
        <div className="pb-expr-msg err">An expression is required</div>
      ) : unknown.length > 0 ? (
        <div className="pb-expr-msg warn">
          Not in the incoming fields: <code>{unknown.join(', ')}</code>
        </div>
      ) : null}

      {fnAnchor && (
        <FunctionsPopover
          anchor={fnAnchor}
          onClose={closeFunctions}
          onPick={(fn) => {
            const pos = focused ? (ta.current?.selectionStart ?? caret) : caret;
            const at = Math.min(pos, value.length);
            replaceRange(at, at, `${fn.name}(`);
            setFnAnchor(null);
          }}
        />
      )}
    </div>
  );
}

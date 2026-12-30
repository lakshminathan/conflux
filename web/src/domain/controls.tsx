import { Component, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, Lock, TriangleAlert, X } from 'lucide-react';
import type { Appearance } from '@conflux/shared';
import { AppearancePreview } from '../three/AppearanceModel.tsx';
import { SWATCHES, contrastOnWhite, isHex, type Issue } from './draft.ts';

// ───────────── chip input ─────────────

/** Free-text values as removable chips. Enter or comma adds, Backspace in the empty box removes the last one. */
export function ChipInput(props: { id?: string; values: string[]; onChange: (values: string[]) => void; placeholder?: string; label: string; invalid?: boolean }) {
  const { values, onChange } = props;
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  function commit(raw: string) {
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const next = [...values];
    for (const p of parts) if (!next.some((v) => v.toLowerCase() === p.toLowerCase())) next.push(p);
    onChange(next);
    setText('');
  }
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',') {
      if (text.trim()) {
        e.preventDefault();
        commit(text);
      } else if (e.key === ',') e.preventDefault();
    } else if (e.key === 'Backspace' && text === '' && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  }

  return (
    <div className={props.invalid ? 'dm-chips invalid' : 'dm-chips'} onClick={() => inputRef.current?.focus()}>
      {values.map((v) => (
        <span key={v} className="dm-chip">
          <span className="mono">{v}</span>
          <button
            type="button"
            aria-label={`Remove ${v}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(values.filter((x) => x !== v));
              inputRef.current?.focus();
            }}
          >
            <X size={12} />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        id={props.id}
        value={text}
        aria-label={props.label}
        placeholder={values.length === 0 ? props.placeholder : undefined}
        spellCheck={false}
        onChange={(e) => (e.target.value.includes(',') ? commit(e.target.value) : setText(e.target.value))}
        onKeyDown={onKeyDown}
        onBlur={() => commit(text)}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text');
          if (/[,\n]/.test(pasted)) {
            e.preventDefault();
            commit(pasted.replace(/\n/g, ','));
          }
        }}
      />
    </div>
  );
}

// ───────────── colour ─────────────

export function ColorField(props: { value: string; onChange: (hex: string) => void; label: string; invalid?: boolean }) {
  const { value, onChange } = props;
  const id = useId();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const valid = isHex(value);
  const ratio = valid ? contrastOnWhite(value) : 0;
  const inPalette = SWATCHES.some((s) => s.hex === value.toLowerCase());

  return (
    <div className="dm-color">
      <div className="dm-swatches" role="radiogroup" aria-label={`${props.label}: palette`}>
        {SWATCHES.map((s) => {
          const on = s.hex === value.toLowerCase();
          return (
            <button key={s.hex} type="button" role="radio" aria-checked={on} aria-label={s.name} title={`${s.name} ${s.hex}`} className={on ? 'dm-swatch on' : 'dm-swatch'} style={{ background: s.hex }} onClick={() => onChange(s.hex)}>
              {on && <Check size={12} strokeWidth={3} />}
            </button>
          );
        })}
      </div>
      <div className="dm-color-custom">
        <label htmlFor={`${id}-pick`} className="label">
          Custom
        </label>
        <input id={`${id}-pick`} type="color" className="dm-color-pick" value={valid ? value.toLowerCase() : '#475569'} onChange={(e) => onChange(e.target.value)} />
        <input
          className={props.invalid || !isHex(text) ? 'input mono invalid dm-color-hex' : 'input mono dm-color-hex'}
          value={text}
          aria-label={`${props.label} as #rrggbb`}
          maxLength={7}
          spellCheck={false}
          onChange={(e) => {
            const t = e.target.value.trim();
            setText(t);
            if (isHex(t)) onChange(t.toLowerCase());
          }}
          onBlur={() => setText(value)}
        />
        {valid && !inPalette && (
          <span className={ratio >= 4.5 ? 'dm-contrast ok' : 'dm-contrast low'} title="Contrast of this colour against the white surface; 4.5:1 keeps labels readable">
            {ratio >= 4.5 ? <Check size={12} /> : <TriangleAlert size={12} />} {ratio.toFixed(1)}:1{ratio < 4.5 ? ' — hard to read as text' : ''}
          </span>
        )}
      </div>
    </div>
  );
}

// ───────────── explained choices ─────────────

export interface Choice<T extends string> {
  value: T;
  title: string;
  text: string;
  visual?: ReactNode;
}

/** A radio group whose options explain themselves. */
export function ChoiceCards<T extends string>(props: { name: string; label: string; value: T; choices: Choice<T>[]; onChange: (v: T) => void; columns?: number }) {
  return (
    <div className="dm-choices" role="radiogroup" aria-label={props.label} style={{ gridTemplateColumns: `repeat(${props.columns ?? 2}, minmax(0, 1fr))` }}>
      {props.choices.map((c) => (
        <label key={c.value} className={c.value === props.value ? 'dm-choice on' : 'dm-choice'}>
          <input type="radio" name={props.name} value={c.value} checked={c.value === props.value} onChange={() => props.onChange(c.value)} />
          {c.visual && <span className="dm-choice-visual" aria-hidden="true">{c.visual}</span>}
          <span className="dm-choice-text">
            <strong>{c.title}</strong>
            <span>{c.text}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

// ───────────── the id of an entry ─────────────

/**
 * The value pipelines write. Free while the entry is new; once it exists on the server it is locked,
 * because changing it leaves every record that already carries the old value unmatched.
 */
export function IdField(props: { value: string; savedId: string | undefined; onChange: (id: string) => void; noun: string; invalid?: boolean; error?: string }) {
  const id = useId();
  const [unlocked, setUnlocked] = useState(false);
  const locked = props.savedId !== undefined && !unlocked;
  const changed = props.savedId !== undefined && props.value.trim() !== props.savedId;
  return (
    <div className="field">
      <label htmlFor={id}>
        Id <span className="faint">— the value pipelines write</span>
      </label>
      <div className="dm-id">
        <input
          id={id}
          className={props.invalid ? 'input mono invalid' : 'input mono'}
          value={props.value}
          readOnly={locked}
          aria-readonly={locked}
          aria-describedby={`${id}-help`}
          spellCheck={false}
          onChange={(e) => props.onChange(e.target.value.toLowerCase().replace(/\s+/g, '_'))}
        />
        {props.savedId !== undefined && !unlocked && (
          <button type="button" className="btn sm" onClick={() => setUnlocked(true)} title="Allow changing this id">
            <Lock size={13} /> Change…
          </button>
        )}
        {changed && (
          <button type="button" className="btn sm" onClick={() => props.onChange(props.savedId!)}>
            Restore “{props.savedId}”
          </button>
        )}
      </div>
      {props.error && <span className="error">{props.error}</span>}
      <span id={`${id}-help`} className={changed || (unlocked && props.savedId !== undefined) ? 'dm-id-warn' : 'help'}>
        {props.savedId === undefined
          ? `Filled in from the label. Pipelines write this value into the field tagged with the ${props.noun} role.`
          : changed || unlocked
            ? `Records and pipelines that already write “${props.savedId}” will no longer match this ${props.noun} and fall back to the default. To accept another spelling, keep the id and add an alias instead.`
            : `Locked because pipelines and existing records use it. Add an alias to accept other spellings.`}
      </span>
    </div>
  );
}

// ───────────── issues ─────────────

export function IssueList({ issues }: { issues: Issue[] }) {
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  if (issues.length === 0) return null;
  return (
    <>
      {errors.length > 0 && (
        <div className="banner error dm-issues" role="alert">
          <strong>Fix before saving</strong>
          <ul>
            {errors.map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="banner warn dm-issues" role="status">
          <ul>
            {warnings.map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// ───────────── 3D preview that cannot take the page down ─────────────

class PreviewBoundary extends Component<{ children: ReactNode; resetKey: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (this.state.failed) return <div className="dm-preview-msg">The 3D preview could not be drawn in this browser.</div>;
    return this.props.children;
  }
}

/**
 * A turntable of an appearance. AppearancePreview already creates its canvas only while it is on screen and
 * labels itself; this adds a fixed-height slot (no layout jump while a model loads) and makes sure a preview
 * that cannot be drawn never takes the form around it down.
 */
export function Preview(props: { appearance: Appearance; color?: string; height?: number; autoRotate?: boolean; label: string }) {
  const height = props.height ?? 160;
  const a = props.appearance;
  return (
    <div className="dm-preview" style={{ height }} title={props.label}>
      <PreviewBoundary resetKey={`${a.shape}|${a.assetId ?? ''}`}>
        <Suspense fallback={<div className="dm-preview-msg">Loading model…</div>}>
          <AppearancePreview appearance={a} color={props.color} height={height} autoRotate={props.autoRotate ?? true} />
        </Suspense>
      </PreviewBoundary>
    </div>
  );
}

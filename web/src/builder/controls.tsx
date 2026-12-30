import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import type { ColumnInfo, ConfigField } from '@conflux/shared';

export function Field(props: { label: ReactNode; help?: ReactNode; error?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="field">
      <div className="pb-field-head">
        <span className="label">{props.label}</span>
        {props.aside}
      </div>
      {props.children}
      {props.error ? <span className="error">{props.error}</span> : props.help ? <span className="help">{props.help}</span> : null}
    </div>
  );
}

export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string; hint?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="pb-seg" role="radiogroup">
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          title={o.hint}
          className={props.value === o.value ? 'active' : ''}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function NumInput(props: {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  min?: number;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <input
      type="number"
      className={`input ${props.className ?? ''}`}
      aria-label={props.ariaLabel}
      min={props.min}
      placeholder={props.placeholder}
      value={props.value ?? ''}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === '') return props.onChange(undefined);
        const n = Number(raw);
        if (Number.isFinite(n)) props.onChange(props.min != null ? Math.max(props.min, n) : n);
      }}
    />
  );
}

export function RowTools(props: { index: number; count: number; onMove: (from: number, to: number) => void; onRemove: () => void }) {
  return (
    <div className="pb-rowtools">
      <button type="button" className="btn ghost icon sm" aria-label="Move up" title="Move up" disabled={props.index === 0} onClick={() => props.onMove(props.index, props.index - 1)}>
        <ArrowUp size={13} />
      </button>
      <button
        type="button"
        className="btn ghost icon sm"
        aria-label="Move down"
        title="Move down"
        disabled={props.index === props.count - 1}
        onClick={() => props.onMove(props.index, props.index + 1)}
      >
        <ArrowDown size={13} />
      </button>
      <button type="button" className="btn ghost icon sm" aria-label="Remove" title="Remove" onClick={props.onRemove}>
        <X size={13} />
      </button>
    </div>
  );
}

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Pick several field names: offers the known upstream fields but accepts any typed name. */
export function MultiPick(props: { value: string[]; onChange: (v: string[]) => void; options: ColumnInfo[]; placeholder?: string; ariaLabel?: string }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const needle = text.trim().toLowerCase();
  const avail = props.options.filter((o) => !props.value.includes(o.name) && (!needle || o.name.toLowerCase().includes(needle)));
  const idx = Math.min(active, Math.max(0, avail.length - 1));

  const add = (name: string) => {
    const n = name.trim();
    if (n && !props.value.includes(n)) props.onChange([...props.value, n]);
    setText('');
    setActive(0);
  };

  return (
    <div className="pb-multi">
      <div className="pb-multi-box">
        {props.value.map((v) => (
          <span key={v} className={`pb-chip${props.options.length && !props.options.some((o) => o.name === v) ? ' unknown' : ''}`}>
            <code>{v}</code>
            <button type="button" aria-label={`Remove ${v}`} onClick={() => props.onChange(props.value.filter((x) => x !== v))}>
              <X size={11} />
            </button>
          </span>
        ))}
        <input
          className="pb-multi-input"
          aria-label={props.ariaLabel ?? 'Add field'}
          placeholder={props.value.length ? 'add…' : (props.placeholder ?? 'pick or type a field')}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            if (text.trim()) add(text);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && avail.length) {
              e.preventDefault();
              setOpen(true);
              setActive((idx + 1) % avail.length);
            } else if (e.key === 'ArrowUp' && avail.length) {
              e.preventDefault();
              setActive((idx - 1 + avail.length) % avail.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (open && avail.length) add(avail[idx].name);
              else add(text);
            } else if (e.key === ',') {
              e.preventDefault();
              add(text);
            } else if (e.key === 'Backspace' && text === '' && props.value.length) {
              props.onChange(props.value.slice(0, -1));
            } else if (e.key === 'Escape' && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        />
      </div>
      {open && avail.length > 0 && (
        <ul className="pb-multi-list" role="listbox">
          {avail.slice(0, 40).map((o, i) => (
            <li
              key={o.name}
              role="option"
              aria-selected={i === idx}
              className={i === idx ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                add(o.name);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <code>{o.name}</code>
              <span className="pb-sg-type">{o.type}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function JsonInput(props: { value: unknown; onChange: (v: unknown) => void; placeholder?: string; id: string }) {
  const format = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  const [text, setText] = useState(() => format(props.value));
  const [error, setError] = useState<string>();
  // resync when the value is replaced from outside (e.g. another connection chosen)
  useEffect(() => {
    setText((cur) => {
      try {
        if (cur.trim() && JSON.stringify(JSON.parse(cur)) === JSON.stringify(props.value)) return cur;
      } catch {
        return cur;
      }
      return format(props.value);
    });
  }, [props.value]);

  return (
    <>
      <textarea
        id={props.id}
        className={`textarea mono${error ? ' invalid' : ''}`}
        spellCheck={false}
        placeholder={props.placeholder ?? '{ }'}
        value={text}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          if (raw.trim() === '') {
            setError(undefined);
            props.onChange(undefined);
            return;
          }
          try {
            props.onChange(JSON.parse(raw));
            setError(undefined);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Invalid JSON');
          }
        }}
      />
      {error && <span className="error">Invalid JSON — last valid value kept. {error}</span>}
    </>
  );
}

/** Renders any connector-declared ConfigField list as a form. */
export function ConfigForm(props: { fields: ConfigField[]; values: Record<string, unknown>; onChange: (values: Record<string, unknown>) => void; idPrefix: string }) {
  const set = (key: string, v: unknown) => {
    const next = { ...props.values };
    if (v === undefined) delete next[key];
    else next[key] = v;
    props.onChange(next);
  };
  return (
    <>
      {props.fields.map((f) => {
        const id = `${props.idPrefix}-${f.key}`;
        const v = props.values[f.key];
        const str = v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
        const missing = f.required && (v === undefined || v === null || v === '');
        let control: ReactNode;
        switch (f.type) {
          case 'boolean':
            control = (
              <label className="pb-check" htmlFor={id}>
                <input id={id} type="checkbox" className="checkbox" checked={v === true || v === 'true'} onChange={(e) => set(f.key, e.target.checked)} />
                <span>{f.placeholder ?? 'Enabled'}</span>
              </label>
            );
            break;
          case 'select':
            control = (
              <select id={id} className="select" value={str} onChange={(e) => set(f.key, e.target.value === '' ? undefined : e.target.value)}>
                {(!f.required || str === '') && <option value="">{f.placeholder ?? '— select —'}</option>}
                {(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            );
            break;
          case 'number':
            control = (
              <input
                id={id}
                type="number"
                className={`input${missing ? ' invalid' : ''}`}
                placeholder={f.placeholder}
                value={str}
                onChange={(e) => set(f.key, e.target.value === '' ? undefined : Number(e.target.value))}
              />
            );
            break;
          case 'textarea':
          case 'sql':
            control = (
              <textarea
                id={id}
                className={`textarea${f.type === 'sql' ? ' mono pb-sql' : ''}${missing ? ' invalid' : ''}`}
                spellCheck={f.type !== 'sql'}
                placeholder={f.placeholder ?? (f.type === 'sql' ? 'SELECT …' : undefined)}
                value={str}
                onChange={(e) => set(f.key, e.target.value === '' ? undefined : e.target.value)}
              />
            );
            break;
          case 'json':
            control = <JsonInput id={id} value={v} placeholder={f.placeholder} onChange={(nv) => set(f.key, nv)} />;
            break;
          case 'password':
          case 'text':
          default:
            control = (
              <input
                id={id}
                type={f.type === 'password' ? 'password' : 'text'}
                autoComplete="off"
                className={`input${missing ? ' invalid' : ''}`}
                placeholder={f.placeholder}
                value={str}
                onChange={(e) => set(f.key, e.target.value === '' ? undefined : e.target.value)}
              />
            );
        }
        return (
          <div className="field" key={f.key}>
            <label htmlFor={id}>
              {f.label}
              {f.required && <span className="pb-req"> *</span>}
            </label>
            {control}
            {missing ? <span className="error">Required</span> : f.help ? <span className="help">{f.help}</span> : null}
          </div>
        );
      })}
    </>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import { SECRET_MASK, type ConfigField } from '@conflux/shared';

export interface ConfigFormProps {
  fields: ConfigField[];
  value: Record<string, unknown>;
  /** `meta.auto` is set when the form itself filled in field defaults, i.e. not a user edit. */
  onChange: (next: Record<string, unknown>, meta?: { auto?: boolean }) => void;
  /** Reports false while any JSON field holds text that does not parse. */
  onValidityChange?: (valid: boolean) => void;
  disabled?: boolean;
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '';
}

/** Labels of required fields that have no value yet (a masked secret counts as present). */
export function missingRequired(fields: ConfigField[], value: Record<string, unknown>): string[] {
  return fields.filter((f) => f.required && isEmpty(value[f.key])).map((f) => f.label);
}

function jsonText(v: unknown): string {
  if (v === undefined) return '';
  try {
    return JSON.stringify(v, null, 2) ?? '';
  } catch {
    return String(v);
  }
}

export function ConfigForm({ fields, value, onChange, onValidityChange, disabled }: ConfigFormProps) {
  const uid = useId();
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [jsonDrafts, setJsonDrafts] = useState<Record<string, string>>({});
  const [jsonErrors, setJsonErrors] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState<Record<string, boolean>>({});
  const secretRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | null>>({});

  function set(key: string, v: unknown) {
    const next = { ...valueRef.current };
    if (v === undefined) delete next[key];
    else next[key] = v;
    valueRef.current = next;
    onChangeRef.current(next);
  }

  useEffect(() => {
    let next: Record<string, unknown> | undefined;
    for (const f of fields) {
      if (f.default !== undefined && valueRef.current[f.key] === undefined) {
        next ??= { ...valueRef.current };
        next[f.key] = f.default;
      }
    }
    if (next) {
      valueRef.current = next;
      onChangeRef.current(next, { auto: true });
    }
  }, [fields]);

  const valid = Object.keys(jsonErrors).length === 0;
  const validityRef = useRef(onValidityChange);
  validityRef.current = onValidityChange;
  useEffect(() => {
    validityRef.current?.(valid);
  }, [valid]);

  function commitJson(key: string, text: string) {
    const clearError = () =>
      setJsonErrors((e) => {
        if (!(key in e)) return e;
        const { [key]: _drop, ...rest } = e;
        return rest;
      });
    if (text.trim() === '') {
      clearError();
      set(key, undefined);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      clearError();
      set(key, parsed);
    } catch (err) {
      setJsonErrors((e) => ({ ...e, [key]: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }));
    }
  }

  if (fields.length === 0) return null;

  return (
    <div className="cx-config-form">
      {fields.map((f) => {
        const id = `${uid}-${f.key}`;
        const helpId = f.help ? `${id}-help` : undefined;
        const v = value[f.key];
        const req = f.required ? (
          <span className="cx-req" aria-hidden="true">
            *
          </span>
        ) : null;
        const help = f.help ? (
          <span className="help" id={helpId}>
            {f.help}
          </span>
        ) : null;

        if (f.type === 'boolean') {
          return (
            <div className="field" key={f.key}>
              <label className="cx-check" htmlFor={id}>
                <input
                  id={id}
                  type="checkbox"
                  className="checkbox"
                  checked={v === true || v === 'true'}
                  disabled={disabled}
                  aria-describedby={helpId}
                  onChange={(e) => set(f.key, e.target.checked)}
                />
                <span>{f.label}</span>
              </label>
              {help}
            </div>
          );
        }

        // Secrets are marked by `secret`, whatever control they use (BigQuery's key is a textarea).
        const secret = f.secret === true || f.type === 'password';
        const replacingSecret = secret && replacing[f.key] === true;
        const keepSaved = replacingSecret ? (
          <button
            type="button"
            className="btn sm ghost"
            disabled={disabled}
            onClick={() => {
              setReplacing((r) => ({ ...r, [f.key]: false }));
              set(f.key, SECRET_MASK);
            }}
          >
            Keep saved
          </button>
        ) : null;
        // While replacing, an emptied secret stays '' (not "unset") so it never silently reverts.
        const setText = (text: string) => set(f.key, text === '' && !replacingSecret ? undefined : text);

        let control;
        if (secret && v === SECRET_MASK) {
          // A saved secret is a read-only placeholder for every field type: never editable text.
          control = (
            <div className="cx-secret">
              <input
                id={id}
                type="text"
                className="input"
                value={SECRET_MASK}
                readOnly
                disabled={disabled}
                aria-describedby={helpId}
                aria-label={`${f.label} (saved, hidden)`}
              />
              <button
                type="button"
                className="btn sm"
                disabled={disabled}
                onClick={() => {
                  setReplacing((r) => ({ ...r, [f.key]: true }));
                  set(f.key, '');
                  requestAnimationFrame(() => secretRefs.current[f.key]?.focus());
                }}
              >
                Replace
              </button>
            </div>
          );
        } else if (f.type === 'select') {
          const current = isEmpty(v) ? '' : String(v);
          const options = f.options ?? [];
          const known = options.some((o) => o.value === current);
          control = (
            <select
              id={id}
              className="select"
              value={current}
              disabled={disabled}
              required={f.required}
              aria-describedby={helpId}
              onChange={(e) => set(f.key, e.target.value === '' ? undefined : e.target.value)}
            >
              {(!f.required || current === '') && <option value="">{f.placeholder ?? 'Select…'}</option>}
              {!known && current !== '' && <option value={current}>{current}</option>}
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          );
        } else if (f.type === 'number') {
          control = (
            <input
              id={id}
              type="number"
              className="input"
              value={typeof v === 'number' ? v : typeof v === 'string' ? v : ''}
              placeholder={f.placeholder}
              disabled={disabled}
              required={f.required}
              aria-describedby={helpId}
              onChange={(e) => {
                const n = e.target.valueAsNumber;
                set(f.key, e.target.value === '' || !Number.isFinite(n) ? undefined : n);
              }}
            />
          );
        } else if (f.type === 'textarea' || f.type === 'sql') {
          const area = (
            <textarea
              id={id}
              ref={
                secret
                  ? (el) => {
                      secretRefs.current[f.key] = el;
                    }
                  : undefined
              }
              className={`textarea${f.type === 'sql' ? ' mono cx-sql' : ''}${secret ? ' cx-secret-text' : ''}`}
              value={isEmpty(v) ? '' : String(v)}
              placeholder={replacingSecret ? 'Enter a new value' : f.placeholder}
              autoComplete={secret ? 'off' : undefined}
              disabled={disabled}
              required={f.required}
              spellCheck={f.type === 'sql' || secret ? false : undefined}
              aria-describedby={helpId}
              onChange={(e) => setText(e.target.value)}
            />
          );
          control = keepSaved ? (
            <div className="cx-secret cx-secret-area">
              {area}
              {keepSaved}
            </div>
          ) : (
            area
          );
        } else if (f.type === 'json') {
          const text = jsonDrafts[f.key] ?? jsonText(v);
          const err = jsonErrors[f.key];
          control = (
            <>
              <textarea
                id={id}
                className={err ? 'textarea mono invalid' : 'textarea mono'}
                value={text}
                placeholder={f.placeholder ?? '{ }'}
                disabled={disabled}
                required={f.required}
                spellCheck={false}
                aria-invalid={err ? true : undefined}
                aria-describedby={helpId}
                onChange={(e) => setJsonDrafts((d) => ({ ...d, [f.key]: e.target.value }))}
                onBlur={(e) => commitJson(f.key, e.target.value)}
              />
              {err && (
                <span className="error" role="alert">
                  {err}
                </span>
              )}
            </>
          );
        } else if (f.type === 'password') {
          control = (
            <div className="cx-secret">
              <input
                id={id}
                ref={(el) => {
                  secretRefs.current[f.key] = el;
                }}
                type="password"
                className="input"
                value={isEmpty(v) ? '' : String(v)}
                placeholder={replacingSecret ? 'Enter a new value' : f.placeholder}
                autoComplete="new-password"
                disabled={disabled}
                required={f.required}
                aria-describedby={helpId}
                onChange={(e) => setText(e.target.value)}
              />
              {keepSaved}
            </div>
          );
        } else {
          const input = (
            <input
              id={id}
              ref={
                secret
                  ? (el) => {
                      secretRefs.current[f.key] = el;
                    }
                  : undefined
              }
              type={secret ? 'password' : 'text'}
              className="input"
              value={isEmpty(v) ? '' : String(v)}
              placeholder={replacingSecret ? 'Enter a new value' : f.placeholder}
              autoComplete={secret ? 'new-password' : undefined}
              disabled={disabled}
              required={f.required}
              aria-describedby={helpId}
              onChange={(e) => setText(e.target.value)}
            />
          );
          control = keepSaved ? (
            <div className="cx-secret">
              {input}
              {keepSaved}
            </div>
          ) : (
            input
          );
        }

        const wide = f.type === 'textarea' || f.type === 'sql' || f.type === 'json';
        return (
          <div className={wide ? 'field cx-field-wide' : 'field'} key={f.key}>
            <label htmlFor={id}>
              {f.label}
              {req}
            </label>
            {control}
            {help}
          </div>
        );
      })}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // Clipboard API is unavailable on insecure origins; fall back to a hidden textarea.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
    }
    setState(ok ? 'done' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1600);
  }

  return (
    <button type="button" className="btn sm ghost" onClick={() => void copy()} aria-live="polite">
      {state === 'done' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {state === 'done' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    </button>
  );
}

/** Pretty-printed JSON with a collapse toggle and a copy button. */
export function JsonView({ value, label, defaultOpen = true, maxHeight = 340 }: { value: unknown; label: string; defaultOpen?: boolean; maxHeight?: number }) {
  const [open, setOpen] = useState(defaultOpen);
  const text = useMemo(() => {
    try {
      return JSON.stringify(value, null, 2) ?? 'undefined';
    } catch {
      return String(value);
    }
  }, [value]);
  const lines = useMemo(() => text.split('\n').length, [text]);
  return (
    <div className="tr-json">
      <div className="tr-json-head">
        <button type="button" className="tr-json-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <span>{label}</span>
          <span className="faint">
            {lines} {lines === 1 ? 'line' : 'lines'}
          </span>
        </button>
        <CopyButton text={text} label="Copy JSON" />
      </div>
      {open && (
        <pre className="tr-json-body mono" style={{ maxHeight }} tabIndex={0} aria-label={label}>
          {text}
        </pre>
      )}
    </div>
  );
}

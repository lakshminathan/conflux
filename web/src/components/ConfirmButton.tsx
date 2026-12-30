import { useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from './useAsync.ts';

export interface ConfirmButtonProps {
  onConfirm: () => void | Promise<void>;
  /** Called with a readable message when onConfirm throws/rejects. */
  onError?: (message: string) => void;
  children: ReactNode;
  /** Label of the second-step button, e.g. "Delete". */
  confirmLabel?: string;
  /** Short question shown beside the second-step buttons. */
  prompt?: string;
  className?: string;
  disabled?: boolean;
  title?: string;
}

/** Two-step inline confirmation: first click arms, second click (on a different control) performs. */
export function ConfirmButton({
  onConfirm,
  onError,
  children,
  confirmLabel = 'Confirm',
  prompt = 'Are you sure?',
  className = 'btn danger',
  disabled,
  title,
}: ConfirmButtonProps) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const wasArmed = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (armed) cancelRef.current?.focus();
    else if (wasArmed.current) triggerRef.current?.focus();
    wasArmed.current = armed;
  }, [armed]);

  async function run() {
    setBusy(true);
    try {
      await onConfirm();
    } catch (e) {
      onError?.(errorMessage(e));
    } finally {
      if (mounted.current) {
        setBusy(false);
        setArmed(false);
      }
    }
  }

  if (!armed) {
    return (
      <button
        ref={triggerRef}
        type="button"
        className={className}
        disabled={disabled}
        title={title}
        onClick={() => setArmed(true)}
      >
        {children}
      </button>
    );
  }
  return (
    <span
      className="cx-confirm"
      role="group"
      aria-label={prompt}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          setArmed(false);
        }
      }}
    >
      <span className="cx-confirm-prompt">{prompt}</span>
      <button ref={cancelRef} type="button" className="btn sm" disabled={busy} onClick={() => setArmed(false)}>
        Cancel
      </button>
      <button type="button" className="btn sm danger cx-confirm-yes" disabled={busy} onClick={() => void run()}>
        {busy ? 'Working…' : confirmLabel}
      </button>
    </span>
  );
}

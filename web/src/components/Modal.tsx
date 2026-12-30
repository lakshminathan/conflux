import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
}

export interface ModalProps {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /**
   * The dialog holds unsaved input. Esc, a backdrop click and the X button then ask
   * "Discard changes?" inside the dialog instead of closing it outright.
   */
  dirty?: boolean;
}

export function Modal({ title, subtitle, icon, onClose, children, footer, wide, dirty }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const asking = confirming && dirty === true;

  /** Implicit dismissal (Esc, backdrop, X): never loses unsaved input without asking. */
  function requestClose() {
    if (dirty) setConfirming(true);
    else onClose();
  }
  function keepEditing() {
    setConfirming(false);
    // the focused button is about to unmount; keep focus (and Esc/Tab handling) inside the dialog
    ref.current?.focus();
  }
  const titleId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (el) {
      const body = el.querySelector<HTMLElement>('.modal-body');
      const target =
        el.querySelector<HTMLElement>('[data-autofocus]') ?? (body ? focusables(body)[0] : undefined) ?? el;
      target.focus();
    }
    return () => previous?.focus?.();
  }, []);

  // Focus can fall out of the dialog onto <body> (a focused button that becomes disabled while it works, or a
  // focused control that unmounts). The dialog's own key handler never sees keys then, so Esc and Tab would be dead.
  // Pull focus back into the topmost dialog and let it handle the key.
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  const askingRef = useRef(asking);
  askingRef.current = asking;
  useEffect(() => {
    function onDocKey(e: globalThis.KeyboardEvent) {
      const el = ref.current;
      if (!el || (e.key !== 'Escape' && e.key !== 'Tab')) return;
      const active = document.activeElement;
      // focus inside a dialog, or a popover that presents itself as one: its own handler deals with the key
      if (active instanceof Element && active.closest('[role="dialog"]')) return;
      const dialogs = document.querySelectorAll('.modal[role="dialog"]');
      if (dialogs[dialogs.length - 1] !== el) return;
      e.preventDefault();
      el.focus();
      if (e.key === 'Escape') {
        if (askingRef.current) setConfirming(false);
        else requestCloseRef.current();
      } else {
        const items = focusables(el);
        (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
      }
    }
    document.addEventListener('keydown', onDocKey);
    return () => document.removeEventListener('keydown', onDocKey);
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      // A second Esc backs out of the question; it never confirms the discard.
      if (asking) keepEditing();
      else requestClose();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    // Portalled children still bubble through React; a nested modal handles its own Tab.
    e.stopPropagation();
    const items = focusables(ref.current);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    } else if (!ref.current.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={ref}
        className={wide ? 'modal wide' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="modal-head">
          {icon}
          <div className="cx-modal-title">
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          <button type="button" className="btn ghost icon sm" onClick={requestClose} aria-label="Close dialog">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {asking && (
          <div className="modal-discard" role="alertdialog" aria-label="Unsaved changes">
            <span>Discard unsaved changes?</span>
            <button type="button" className="btn sm danger" onClick={onClose}>
              Discard
            </button>
            <button type="button" className="btn sm" autoFocus onClick={keepEditing}>
              Keep editing
            </button>
          </div>
        )}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

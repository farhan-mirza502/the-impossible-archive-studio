import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  variant?: 'default' | 'danger';
  requireCheckboxLabel?: string;
  requireTypedPhrase?: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  details?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  variant = 'default',
  requireCheckboxLabel,
  requireTypedPhrase,
  busy = false,
  confirmDisabled = false,
  details,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [checked, setChecked] = useState(false);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!open) {
      setChecked(false);
      setTyped('');
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    cancelBtnRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onCancel();
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open, busy, onCancel]);

  if (!open) return null;

  const checkboxSatisfied = !requireCheckboxLabel || checked;
  const phraseSatisfied =
    !requireTypedPhrase || typed.trim().toUpperCase() === requireTypedPhrase.toUpperCase();
  const canConfirm = !busy && !confirmDisabled && checkboxSatisfied && phraseSatisfied;

  return (
    <>
      <div
        className="dialog-backdrop"
        onClick={busy ? undefined : onCancel}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        className={`dialog${variant === 'danger' ? ' dialog--danger' : ''}`}
        role={variant === 'danger' ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-desc"
      >
        <div className="dialog__header">
          <div className="cluster" style={{ gap: '10px', flex: 1, minWidth: 0 }}>
            <span
              className={`dialog__icon${variant === 'danger' ? ' dialog__icon--danger' : ''}`}
              aria-hidden="true"
            >
              {variant === 'danger' ? (
                <ShieldAlert size={18} strokeWidth={1.65} />
              ) : (
                <AlertTriangle size={18} strokeWidth={1.65} />
              )}
            </span>
            <h2 id="confirm-dialog-title" className="section-heading" style={{ fontSize: '1.25rem' }}>
              {title}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onCancel}
            disabled={busy}
            aria-label="Close confirmation dialog"
          >
            <X size={18} strokeWidth={1.65} />
          </button>
        </div>

        <div className="dialog__body">
          <p id="confirm-dialog-desc" className="body-muted">
            {description}
          </p>

          {details}

          {requireCheckboxLabel ? (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                disabled={busy}
              />
              <span>{requireCheckboxLabel}</span>
            </label>
          ) : null}

          {requireTypedPhrase ? (
            <label className="form-field">
              <span className="meta-label">
                Type <strong style={{ color: '#E7E0D3' }}>{requireTypedPhrase}</strong> to confirm
              </span>
              <input
                type="text"
                className="form-input font-mono"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={requireTypedPhrase}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                disabled={busy}
              />
            </label>
          ) : null}
        </div>

        <div className="dialog__actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="btn btn--ghost"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${variant === 'danger' ? 'btn--danger' : 'btn--primary'}`}
            onClick={onConfirm}
            disabled={!canConfirm}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </>
  );
}

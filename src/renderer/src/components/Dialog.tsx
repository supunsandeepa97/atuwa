// A window over the scrim: focus starts inside and stays inside, Esc closes. Keys pressed in it do
// not reach the page below.
import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { WindowDim } from '../lib/windowDim.tsx';

interface DialogProps {
  title: string;
  closeLabel: string;
  testId: string;
  /** Absent while the window may not be closed (a job is running). */
  onClose?: () => void;
  className: string;
  children: ReactNode;
}

/** True while such a window is on screen: the app's own shortcuts wait until it is closed. */
export function dialogOpen(): boolean {
  return document.querySelector('[data-dialog]') !== null;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]';

export function Dialog({ title, closeLabel, testId, onClose, className, children }: DialogProps) {
  const titleId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    boxRef.current?.focus();
    // also when focus fell out of the window (a button that went disabled)
    const onEsc = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[data-testid="confirm-dialog"]')) return;
      e.preventDefault();
      closeRef.current?.();
    };
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('keydown', onEsc);
      before?.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Tab') return;
    const all = [...(boxRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => el.closest('[inert]') === null);
    const first = all[0];
    const last = all.at(-1);
    const at = document.activeElement;
    if (e.shiftKey ? at === first || at === boxRef.current : at === last || first === undefined) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-(--tk-z-modal) flex items-center justify-center bg-scrim">
      <WindowDim />
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-dialog=""
        data-testid={testId}
        onKeyDown={onKeyDown}
        className={`flex max-w-9/10 flex-col overflow-hidden rounded-xl border border-border bg-surface-raised shadow-modal outline-none ${className}`}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <h2 id={titleId} className="m-0 min-w-0 truncate text-base font-semibold text-fg">
            {title}
          </h2>
          {onClose ? (
            <button type="button" aria-label={closeLabel} data-testid={`${testId}-close`} className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-fg" onClick={onClose}>
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

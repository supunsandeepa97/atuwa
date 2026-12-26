// The confirm window: a question, a danger
// button and Cancel. Focus starts on Cancel, stays inside, and Esc cancels. A click on the scrim
// does not close it.
import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../strings/index.ts';
import { WindowDim } from '../lib/windowDim.tsx';

interface ConfirmProps {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: ConfirmProps) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    return () => before?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      (document.activeElement === cancelRef.current ? okRef.current : cancelRef.current)?.focus();
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-(--tk-z-modal) flex items-center justify-center bg-scrim">
      <WindowDim />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-testid="confirm-dialog"
        onKeyDown={onKeyDown}
        className="flex w-(--tk-modal-moveto-width) max-w-9/10 flex-col gap-3 rounded-xl border border-border bg-surface-raised p-4 shadow-modal"
      >
        <h2 id={titleId} className="text-lg text-fg">
          {title}
        </h2>
        <p id={bodyId} className="text-sm text-muted">
          {body}
        </p>
        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            data-testid="confirm-cancel"
            className="h-(--tk-control-md) rounded-md border border-border-input bg-bg px-3 text-sm text-fg hover:bg-surface-hover"
            onClick={onCancel}
          >
            {t.shell.trash.cancel}
          </button>
          <button
            ref={okRef}
            type="button"
            data-testid="confirm-ok"
            className="h-(--tk-control-md) rounded-md bg-danger px-3 text-sm text-on-danger hover:bg-danger-hover"
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

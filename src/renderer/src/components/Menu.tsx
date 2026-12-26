// An action menu: focus moves onto the items, there is
// no text box. Used for the sidebar row menu and the page menu.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';

export type MenuItem =
  | { kind: 'action'; id: string; label: string; shortcut?: string; danger?: boolean; disabled?: boolean; onRun: () => void }
  | { kind: 'check'; id: string; label: string; checked: boolean; onRun: () => void }
  | { kind: 'radio'; id: string; label: string; checked: boolean; onRun: () => void }
  | { kind: 'separator' }
  | { kind: 'label'; label: string };

export interface MenuProps {
  label: string;
  items: MenuItem[];
  /** The element the menu opens under; focus goes back to it on close. */
  anchor: HTMLElement;
  onClose: () => void;
  /** Lines under the menu that are not actions (word count, edited date). */
  footer?: ReactNode;
  testId?: string;
}

export function Menu({ label, items, anchor, onClose, footer, testId }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const runnable = items.flatMap((it, i) => (it.kind === 'separator' || it.kind === 'label' ? [] : [i]));
  const [active, setActive] = useState(runnable[0] ?? 0);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const el = ref.current;
    const w = el?.offsetWidth ?? 260;
    const h = el?.offsetHeight ?? 300;
    let top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    let left = r.left;
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
    setPos({ top, left });
  }, [anchor]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.focus();
  }, [active]);

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [anchor, onClose]);

  const close = (): void => {
    onClose();
    anchor.focus();
  };

  const run = (i: number): void => {
    const it = items[i];
    if (!it || it.kind === 'separator' || it.kind === 'label') return;
    if (it.kind === 'action' && it.disabled) return;
    onClose();
    // back to the button first, so the keyboard is somewhere; the action may move it on
    if (anchor.isConnected) anchor.focus();
    it.onRun();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const at = runnable.indexOf(active);
    switch (e.key) {
      case 'ArrowDown':
        setActive(runnable[(at + 1) % runnable.length] ?? active);
        break;
      case 'ArrowUp':
        setActive(runnable[(at - 1 + runnable.length) % runnable.length] ?? active);
        break;
      case 'Home':
        setActive(runnable[0] ?? active);
        break;
      case 'End':
        setActive(runnable[runnable.length - 1] ?? active);
        break;
      case 'Escape':
        close();
        break;
      case 'Tab':
        close();
        break;
      case 'Enter':
      case ' ':
        run(active);
        break;
      default: {
        if (e.key.length !== 1) return;
        const ch = e.key.toLowerCase();
        const order = [...runnable.slice(at + 1), ...runnable.slice(0, at + 1)];
        const hit = order.find((i) => {
          const it = items[i];
          return it !== undefined && 'label' in it && it.label.toLowerCase().startsWith(ch);
        });
        if (hit !== undefined) setActive(hit);
        else return;
      }
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return createPortal(
    <div
      ref={ref}
      data-testid={testId}
      className="fixed z-(--tk-z-popover) flex max-h-[calc(100vh-16px)] w-(--tk-menu-width) flex-col rounded-lg border border-border bg-surface-raised p-1 shadow-pop"
      style={{ top: pos.top, left: pos.left }}
      onKeyDown={onKeyDown}
    >
      <div role="menu" aria-label={label} className="max-h-(--tk-menu-max-height) min-h-0 overflow-y-auto">
        {items.map((it, i) => {
          if (it.kind === 'separator') return <div key={`sep${i}`} role="separator" className="my-1 h-px bg-border" />;
          if (it.kind === 'label') {
            return (
              <div key={`lab${i}`} role="presentation" className="px-2 pt-2 pb-1 text-xs text-faint">
                {it.label}
              </div>
            );
          }
          const role = it.kind === 'check' ? 'menuitemcheckbox' : it.kind === 'radio' ? 'menuitemradio' : 'menuitem';
          const checked = it.kind === 'action' ? undefined : it.checked;
          const disabled = it.kind === 'action' ? it.disabled === true : false;
          const danger = it.kind === 'action' && it.danger === true;
          return (
            <div
              key={it.id}
              role={role}
              data-index={i}
              data-item={it.id}
              tabIndex={-1}
              aria-checked={checked}
              aria-disabled={disabled || undefined}
              aria-keyshortcuts={it.kind === 'action' ? it.shortcut : undefined}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => run(i)}
              className={`flex h-(--tk-menu-item-height) cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none ${
                i === active ? 'bg-surface-hover' : ''
              } ${disabled ? 'text-disabled' : danger ? 'text-danger' : 'text-fg'}`}
            >
              <span aria-hidden="true" className="inline-flex w-4 shrink-0 justify-center">
                {checked ? <Check size={14} strokeWidth={2} /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.kind === 'action' && it.shortcut ? <span className="text-xs text-faint">{it.shortcut}</span> : null}
            </div>
          );
        })}
      </div>
      {footer ? <div className="shrink-0 border-t border-border px-2 pt-1 pb-1 text-xs text-faint">{footer}</div> : null}
    </div>,
    document.body,
  );
}

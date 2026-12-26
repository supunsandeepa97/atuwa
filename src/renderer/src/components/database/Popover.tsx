// A panel anchored to an element.
// Escape or a click outside closes it and gives focus back to the anchor, so keys typed next never
// go nowhere (a class of bugs this app has had before). role="dialog" keeps the page's key guard off.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface PopoverProps {
  anchor: HTMLElement;
  label: string;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  /** Width in px (default: fits its content, at least 240). */
  width?: number;
  /** Give focus back to the anchor on close (default true). */
  restoreFocus?: boolean;
  /** Line the panel up with the anchor's top edge, covering it (cell editors). */
  cover?: boolean;
}

export function Popover({ anchor, label, onClose, children, testId, width, restoreFocus = true, cover = false }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const place = (): void => {
      const r = anchor.getBoundingClientRect();
      const el = ref.current;
      const w = el?.offsetWidth ?? width ?? 260;
      const h = el?.offsetHeight ?? 200;
      let top = cover ? r.top : r.bottom + 4;
      if (top + h > window.innerHeight - 8) top = Math.max(8, (cover ? r.bottom : r.top) - h - 4);
      let left = r.left;
      if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
      setPos({ top, left });
    };
    place();
    const frame = window.requestAnimationFrame(place); // again once the content has its size
    return () => window.cancelAnimationFrame(frame);
  }, [anchor, cover, width]);

  useEffect(() => {
    // first field, else the panel itself
    const el = ref.current;
    if (!el) return;
    // the field marked for it first (a picked option's remove button may come earlier in the panel)
    const first = el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector<HTMLElement>('input, select, textarea, button');
    (first ?? el).focus();
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      // a click inside another popover opened from this one (nested) does not close this one
      if (target instanceof Element && target.closest('[data-popover]') && !ref.current?.contains(target)) {
        const other = target.closest('[data-popover]');
        if (other && other !== ref.current && Number(other.getAttribute('data-depth') ?? 0) > Number(ref.current?.getAttribute('data-depth') ?? 0)) return;
      }
      if (anchor.contains(target)) return;
      closeRef.current();
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [anchor]);

  useEffect(
    () => () => {
      if (restoreFocus && anchor.isConnected) anchor.focus();
    },
    [anchor, restoreFocus],
  );

  const depth = Number(anchor.closest('[data-popover]')?.getAttribute('data-depth') ?? -1) + 1;

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      data-popover=""
      data-depth={depth}
      data-testid={testId}
      tabIndex={-1}
      className="fixed z-(--tk-z-popover) flex max-h-[min(480px,calc(100vh-16px))] flex-col overflow-auto rounded-lg border border-border bg-surface-raised p-1 text-sm text-fg shadow-pop focus-visible:outline-none"
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: width ?? undefined, minWidth: width ? undefined : 240 }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeRef.current();
        }
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

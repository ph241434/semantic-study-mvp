import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/** shortcut: the key that does the same, shown beside the label. */
export type ContextMenuItem = { label: string; onSelect: () => void; shortcut?: string };

type Props = { x: number; y: number; items: ContextMenuItem[]; onClose: () => void };

/** A small, dependency-free right-click menu. Clamped to the viewport; closes on outside click, Escape, or scroll. */
export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', top: y, left: x, visibility: 'hidden' });

  useLayoutEffect(() => {
    return () => {
      const target = returnFocus.current;
      queueMicrotask(() => { if (document.activeElement === document.body && target?.isConnected) target.focus(); });
    };
  }, []);

  useLayoutEffect(() => {
    if (style.visibility === 'visible') ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [style.visibility]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 8);
    const top = Math.min(y, window.innerHeight - rect.height - 8);
    setStyle({ position: 'fixed', left: Math.max(8, left), top: Math.max(8, top), visibility: 'visible' });
  }, [x, y]);

  useLayoutEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    }
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="flow-context-menu" style={style} role="menu" data-testid="flow-context-menu" onKeyDown={(event) => {
      const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      } else if (event.key === 'Tab') onClose();
    }}>
      {items.map((item, index) => (
        <button
          key={index}
          type="button"
          role="menuitem"
          className="flow-context-menu-item"
          aria-keyshortcuts={item.shortcut ? item.shortcut.replace('⌥', 'Alt+').replace(' ', '+') : undefined}
          onClick={() => {
            if (returnFocus.current?.isConnected) returnFocus.current.focus();
            item.onSelect();
            onClose();
          }}
        >
          <span>{item.label}</span>{item.shortcut && <kbd className="workspace-kbd flow-context-menu-kbd">{item.shortcut}</kbd>}
        </button>
      ))}
    </div>
  );
}

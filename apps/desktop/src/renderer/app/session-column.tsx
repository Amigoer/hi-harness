import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { t } from '../i18n/locale.js';

const minSavedWidth = 160;
const maxColumnWidth = 480;

export function useResizableColumn<T extends HTMLElement>({
  enabled,
  storageKey,
  defaultWidth,
  controlsId,
  onInteractingChange,
}: {
  enabled: boolean;
  storageKey: string;
  defaultWidth: number | ((availableWidth: number) => number);
  controlsId: string;
  onInteractingChange?: (active: boolean) => void;
}) {
  const column = useRef<T>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const hover = useRef(false);
  const drag = useRef<{
    pointerId: number;
    x: number;
    start: number;
    previous: number | undefined;
    width: number;
  } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [preferredWidth, setPreferredWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (saved >= minSavedWidth && saved <= maxColumnWidth) return saved;
    } catch {
      // The width remains adjustable for this session when storage is unavailable.
    }
    return undefined;
  });
  const [availableWidth, setAvailableWidth] = useState(() => window.innerWidth);
  const maximum = Math.min(maxColumnWidth, Math.max(minSavedWidth, Math.floor(availableWidth / 2)));
  const minimum = Math.min(200, maximum);
  const clamp = (value: number) => Math.round(Math.min(maximum, Math.max(minimum, value)));
  const initialWidth =
    typeof defaultWidth === 'function' ? defaultWidth(availableWidth) : defaultWidth;
  const width = clamp(preferredWidth ?? initialWidth);

  useLayoutEffect(() => {
    if (!enabled) return;
    const update = () => {
      if (column.current) {
        setAvailableWidth(window.innerWidth - column.current.getBoundingClientRect().left);
      }
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) {
      if (drag.current) setPreferredWidth(drag.current.previous);
      drag.current = null;
      hover.current = false;
      setResizing(false);
      onInteractingChange?.(false);
    }
  }, [enabled, onInteractingChange]);
  useEffect(() => () => onInteractingChange?.(false), [onInteractingChange]);

  function save(value: number | undefined) {
    setPreferredWidth(value);
    try {
      if (value === undefined) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(value));
    } catch {
      // Keep the in-memory width when storage is unavailable.
    }
  }
  function finish(commit: boolean) {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (handleRef.current?.hasPointerCapture(current.pointerId))
      handleRef.current.releasePointerCapture(current.pointerId);
    setResizing(false);
    if (commit) save(current.width);
    else setPreferredWidth(current.previous);
    onInteractingChange?.(hover.current || document.activeElement === handleRef.current);
  }

  const handle = enabled && (
    <div
      ref={handleRef}
      className="session-resize-handle"
      data-resizing={resizing || undefined}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('desktop.sessions.resize')}
      aria-controls={controlsId}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={width}
      data-ui-tooltip={t('desktop.sessions.resizeHint')}
      onMouseEnter={() => {
        hover.current = true;
        onInteractingChange?.(true);
      }}
      onMouseLeave={() => {
        hover.current = false;
        if (!drag.current && document.activeElement !== handleRef.current)
          onInteractingChange?.(false);
      }}
      onFocus={() => onInteractingChange?.(true)}
      onBlur={() => {
        if (!drag.current && !hover.current) onInteractingChange?.(false);
      }}
      onPointerDown={(event) => {
        const element = column.current;
        if (event.button !== 0 || !event.isPrimary || !element || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          start: element.getBoundingClientRect().width,
          previous: preferredWidth,
          width,
        };
        setResizing(true);
        onInteractingChange?.(true);
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const next = clamp(current.start + event.clientX - current.x);
        current.width = next;
        setPreferredWidth(next);
      }}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onLostPointerCapture={() => finish(false)}
      onDoubleClick={() => save(undefined)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && drag.current) {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
          return;
        }
        const step = event.shiftKey ? 50 : 10;
        const next =
          event.key === 'ArrowLeft'
            ? width - step
            : event.key === 'ArrowRight'
              ? width + step
              : event.key === 'Home'
                ? minimum
                : event.key === 'End'
                  ? maximum
                  : undefined;
        if (next !== undefined) {
          event.preventDefault();
          save(clamp(next));
        }
      }}
    />
  );
  return { column, handle, width, resizing };
}

type DrawerMode = 'hover' | 'open' | 'closed' | undefined;

export function useSessionDrawer(active: boolean, pinned: boolean) {
  // Navigation clears the temporary mode so even a late chat load uses the current pin.
  const [mode, setMode] = useState<DrawerMode>();
  const timer = useRef<number | undefined>(undefined);
  const open = mode === undefined ? pinned : mode !== 'closed';

  function cancelTimer() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }
  function change(next: DrawerMode) {
    cancelTimer();
    setMode(next);
  }
  function enter(event: PointerEvent<HTMLElement>) {
    if (!active || pinned || event.pointerType !== 'mouse' || event.buttons) return;
    cancelTimer();
    if (!open) timer.current = window.setTimeout(() => change('hover'), 160);
  }
  function dismissPreview() {
    cancelTimer();
    // A click or focus may have made the preview explicit before the leave timer runs.
    setMode((current) => (current === 'hover' ? undefined : current));
  }
  function leave(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== 'mouse') return;
    cancelTimer();
    // Allow crossing the gap between the rail and the expanding column.
    if (mode === 'hover') timer.current = window.setTimeout(dismissPreview, 220);
  }
  function keepOpen() {
    if (mode === 'hover') change('open');
  }
  useEffect(() => {
    if (!active || pinned) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') dismissPreview();
    }
    window.addEventListener('blur', dismissPreview);
    window.addEventListener('keydown', escape);
    return () => {
      cancelTimer();
      window.removeEventListener('blur', dismissPreview);
      window.removeEventListener('keydown', escape);
    };
  }, [active, pinned]);

  return {
    open,
    change,
    previewing: mode === 'hover',
    trigger: { onPointerEnter: enter, onPointerLeave: leave },
    panel: {
      onPointerEnter: cancelTimer,
      onPointerLeave: leave,
      onFocusCapture: keepOpen,
      onPointerDownCapture: keepOpen,
    },
  };
}

export function SessionColumn({
  open,
  hidden,
  onInteractingChange,
  children,
}: {
  open: boolean;
  hidden: boolean;
  onInteractingChange(active: boolean): void;
  children: ReactNode;
}) {
  const { column, handle, width, resizing } = useResizableColumn<HTMLDivElement>({
    enabled: open && !hidden,
    storageKey: 'hh.sessionListWidth',
    defaultWidth: 240,
    controlsId: 'session-list',
    onInteractingChange,
  });
  return (
    <div
      ref={column}
      className={'session-column' + (open ? ' is-open' : '') + (resizing ? ' is-resizing' : '')}
      hidden={hidden}
      style={{ '--session-column-width': `${width}px` } as CSSProperties}
    >
      {children}
      {handle}
    </div>
  );
}

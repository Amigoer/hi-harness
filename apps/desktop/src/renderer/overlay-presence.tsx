import { createContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export const OverlayClosingContext = createContext(false);

/** Retain the last dialog until its exit finishes, including closes after a successful save. */
export function OverlayPresence({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const previous = useRef<ReactNode>(null);
  const [exiting, setExiting] = useState<ReactNode>(null);
  const content = children || exiting || previous.current;
  useLayoutEffect(() => {
    if (children) {
      previous.current = children;
      setExiting(null);
      return;
    }
    if (!previous.current) return;
    const elements = [
      ...(host.current?.querySelectorAll<HTMLElement>(
        'dialog, [role="dialog"], .run-modal-layer, .settings-subpage, [data-overlay-surface]',
      ) ?? []),
    ];
    setExiting(previous.current);
    previous.current = null;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setExiting(null);
      return;
    }
    for (const element of elements) {
      element.dataset.overlayClosing = '';
      element.inert = true;
    }
    const timer = window.setTimeout(() => setExiting(null), 180);
    return () => {
      window.clearTimeout(timer);
      for (const element of elements) {
        delete element.dataset.overlayClosing;
        element.inert = false;
      }
    };
  }, [children]);
  return (
    <OverlayClosingContext.Provider value={!children && Boolean(content)}>
      <div className="overlay-presence" ref={host}>
        {content}
      </div>
    </OverlayClosingContext.Provider>
  );
}

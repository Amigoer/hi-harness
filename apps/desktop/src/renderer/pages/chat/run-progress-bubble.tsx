import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';
import { LoadingSpinner } from '../../ui/loading.js';

const debounceMs = 420;
const maxWaitMs = 900;

export function RunProgressBubble({ label, onOpen }: { label: string; onOpen?: () => void }) {
  const [shown, setShown] = useState<{ text: string; previous?: string }>({ text: label });
  const pendingSince = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (label === shown.text) {
      pendingSince.current = undefined;
      return;
    }
    const now = performance.now();
    pendingSince.current ??= now;
    // Continuous tool activity should still surface a recent step.
    const wait = Math.min(debounceMs, Math.max(0, pendingSince.current + maxWaitMs - now));
    const timer = window.setTimeout(() => {
      pendingSince.current = undefined;
      setShown(
        matchMedia('(prefers-reduced-motion: reduce)').matches
          ? { text: label }
          : { text: label, previous: shown.text },
      );
    }, wait);
    return () => window.clearTimeout(timer);
  }, [label, shown.text]);

  const content = (
    <>
      <LoadingSpinner />
      <span className="processing-text" key={shown.text} title={shown.text}>
        {shown.previous && (
          <span className="processing-previous" aria-hidden="true">
            {shown.previous}
          </span>
        )}
        <span className="processing-label" onAnimationEnd={() => setShown({ text: shown.text })}>
          {shown.text}
        </span>
      </span>
    </>
  );
  return (
    <div className="message-group assistant processing-message" role="status">
      {onOpen ? (
        <button
          type="button"
          className="bubble assistant processing-bubble"
          aria-haspopup="dialog"
          aria-label={shown.text + ' · ' + t('desktop.chat.viewTrace')}
          data-ui-tooltip={t('desktop.chat.viewTrace')}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onOpen();
          }}
        >
          {content}
          <Icon name="chevron" />
        </button>
      ) : (
        <div className="bubble assistant processing-bubble">{content}</div>
      )}
    </div>
  );
}

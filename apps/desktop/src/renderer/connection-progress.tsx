import { useEffect, useState } from 'react';
import { t } from './locale.js';

type ProgressProps = {
  label: string;
  startedAt: number;
  percent?: number | undefined;
  limit?: number | undefined;
  help?: string | undefined;
  cancelling?: boolean;
  onCancel?: (() => void) | undefined;
};

export function ConnectionProgress({
  label,
  startedAt,
  percent,
  limit,
  help,
  cancelling,
  onCancel,
}: ProgressProps) {
  const [now, setNow] = useState(Date.now);
  const indeterminate = percent === undefined;
  useEffect(() => {
    if (!indeterminate) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [indeterminate, startedAt]);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <div className="connection-progress">
      <p role="status">{cancelling ? t('settings.connections.cancelling') : label}</p>
      {help && !cancelling && <p>{help}</p>}
      <div className="connection-progress-line">
        <progress aria-label={label} max={100} value={percent} />
        <span>
          {percent !== undefined
            ? percent + '%'
            : limit === undefined
              ? t('settings.connections.elapsed', { seconds })
              : t('settings.connections.elapsedLimit', { seconds, limit })}
        </span>
        {onCancel && (
          <button disabled={cancelling} onClick={onCancel}>
            {t('settings.connections.cancelConnection')}
          </button>
        )}
      </div>
    </div>
  );
}

export function ConnectionFailure({
  message,
  retry,
}: {
  message: string;
  retry?: (() => void) | undefined;
}) {
  return (
    <div className="connection-progress">
      <p role="alert" className="ingestion-error">
        {message}
      </p>
      {retry && <button onClick={retry}>{t('settings.connections.retry')}</button>}
    </div>
  );
}

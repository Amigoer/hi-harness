import { useEffect, useState } from 'react';
import type { Schedule, GoalScheduleRun } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import { client } from '../../host/chat-client.js';
import { LoadingLabel } from '../../ui/loading.js';
import './schedule-runs.css';

export function ScheduleRuns({
  schedule,
  formatTime,
}: {
  schedule: Schedule;
  formatTime(value: string, zone: string): string;
}) {
  const [runs, setRuns] = useState<readonly GoalScheduleRun[]>([]);
  const [next, setNext] = useState<string>();
  const [request, setRequest] = useState<{ cursor?: string | undefined }>({});
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let live = true;
    setState('loading');
    void client.goalScheduleRuns(schedule.scheduleId, request.cursor).then(
      (page) => {
        if (!live) return;
        setRuns((previous) => (request.cursor ? [...previous, ...page.items] : page.items));
        setNext(page.nextCursor);
        setState('ready');
      },
      () => {
        if (live) setState('error');
      },
    );
    return () => {
      live = false;
    };
  }, [schedule.scheduleId, request]);
  const last = schedule.lastFiredAt;
  return (
    <section className="schedule-detail-section schedule-runs">
      <h4>{t('settings.scheduleRuns.runs')}</h4>
      {state === 'ready' && !runs.length && !last && <p>{t('settings.scheduleRuns.emptyRuns')}</p>}
      {state === 'ready' &&
        last &&
        (!runs[0] || Date.parse(last) > Date.parse(runs[0].plannedAt)) && (
          <p>
            {formatTime(last, schedule.timezone)} · {t('settings.scheduleRuns.unconfirmed')}
          </p>
        )}
      {runs.map((run) => {
        const duration =
          run.startedAt && run.endedAt
            ? Date.parse(run.endedAt) - Date.parse(run.startedAt)
            : undefined;
        return (
          <details key={run.plannedAt}>
            <summary>
              <time dateTime={run.plannedAt}>{formatTime(run.plannedAt, schedule.timezone)}</time>
              <span data-state={run.state}>{t(`settings.scheduleRuns.${run.state}`)}</span>
            </summary>
            {run.startedAt && (
              <p>
                {t('settings.scheduleRuns.started')} {formatTime(run.startedAt, schedule.timezone)}
                {duration !== undefined &&
                  duration >= 0 &&
                  ' · ' +
                    t('settings.scheduleRuns.duration', {
                      seconds: Math.round(duration / 100) / 10,
                    })}
              </p>
            )}
            {run.failureReason && (
              <p>
                <code>{run.failureReason}</code>
              </p>
            )}
            {run.input && (
              <>
                <h5>{t('settings.scheduleRuns.input')}</h5>
                <p>{run.input}</p>
              </>
            )}
          </details>
        );
      })}
      {state === 'loading' ? (
        <LoadingLabel>{t('desktop.action.loading')}</LoadingLabel>
      ) : state === 'error' ? (
        <div role="alert">
          {t('settings.scheduleRuns.runsUnavailable')}{' '}
          <button className="pill" onClick={() => setRequest({ ...request })}>
            {t('settings.schedules.retry')}
          </button>
        </div>
      ) : (
        next && (
          <button className="pill" onClick={() => setRequest({ cursor: next })}>
            {t('settings.scheduleRuns.olderRuns')}
          </button>
        )
      )}
    </section>
  );
}

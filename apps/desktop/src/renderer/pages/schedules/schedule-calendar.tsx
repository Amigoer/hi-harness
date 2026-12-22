import type { Schedule } from '@hi-harness/contracts';
import cronstrue from 'cronstrue';
import 'cronstrue/locales/zh_CN.js';
import { Icon } from '../../ui/components.js';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { type ScheduleForm, type Frequency, intervalUnits } from './schedule-form.js';

const choices: Frequency[] = [
  'once',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'interval',
  'custom',
];
export function scheduleZone(zone: string) {
  return zone === 'Asia/Shanghai' ? t('settings.scheduleEdit.beijing') : zone;
}
function unitLabel(unit: number) {
  return t(
    unit === 1
      ? 'settings.scheduleEdit.secondsUnit'
      : unit === 60
        ? 'settings.schedules.minutes'
        : unit === 3600
          ? 'settings.schedules.hours'
          : 'settings.schedules.days',
  );
}
function weekday(day: number) {
  return new Intl.DateTimeFormat(desktopLanguage(), {
    weekday: desktopLanguage() === 'en' ? 'short' : 'narrow',
    timeZone: 'UTC',
  }).format(Date.UTC(2023, 0, day + 1));
}
export function frequency(rule: Schedule['rule']): string {
  if (rule.kind === 'once') return t('settings.schedules.oneTime');
  if (rule.kind === 'cron') {
    if (rule.additionalExpressions)
      return [rule.expression, ...rule.additionalExpressions]
        .map((expression) => frequency({ kind: 'cron', expression }))
        .join(' · ');
    // cron-parser also supports these aliases; cRonstrue does not.
    const aliases: Record<string, string> = {
      '@minutely': t('settings.schedules.everyMinute'),
      '@secondly': t('settings.schedules.everySecond'),
      '@weekdays': t('settings.schedules.weekdaysAtMidnight'),
      '@weekends': t('settings.schedules.weekendsAtMidnight'),
    };
    if (aliases[rule.expression]) return aliases[rule.expression]!;
    const expression = rule.expression.trim().replace(/\s+/g, ' ').replace(/\?/g, '*');
    try {
      // Six fields always include seconds in our scheduler, never a year field.
      return cronstrue.toString(
        expression.split(' ').length === 6 ? expression + ' *' : expression,
        {
          locale: desktopLanguage() === 'en' ? 'en' : 'zh_CN',
          use24HourTimeFormat: true,
          verbose: true,
        },
      );
    } catch {
      // Valid scheduler extensions such as H have no cRonstrue description.
      return t('settings.schedules.customSchedule', { expression: rule.expression });
    }
  }
  for (const [seconds, unit] of [
    [86400, t('settings.schedules.days')],
    [3600, t('settings.schedules.hours')],
    [60, t('settings.schedules.minutes')],
  ] as const) {
    if (rule.seconds % seconds === 0)
      return t('settings.schedules.every', { value: rule.seconds / seconds, unit: unit });
  }
  return t('settings.schedules.everySeconds', { seconds: rule.seconds });
}

export function timing(d: ScheduleForm) {
  const sep = desktopLanguage() === 'en' ? ', ' : '、';
  if (d.frequency === 'interval')
    return t('settings.schedules.every', { value: d.amount, unit: unitLabel(d.unit) });
  if (d.frequency === 'once') return d.date + ' ' + d.times[0];
  if (d.frequency === 'custom')
    return d.expression
      .trim()
      .split('\n')
      .map((expression) => frequency({ kind: 'cron', expression }))
      .join(' · ');
  const label =
    d.frequency === 'monthly'
      ? t('settings.scheduleEdit.monthlyOn', { days: d.dates.join(sep) })
      : d.frequency === 'weekly'
        ? t('settings.scheduleEdit.weekly') + ' ' + d.days.map(weekday).join(sep)
        : t(`settings.scheduleEdit.${d.frequency}`);
  return label + ' ' + [...d.times].sort().join(sep);
}

const zoneList = Intl.supportedValuesOf('timeZone');
export function CalendarEditor({
  data: d,
  change,
}: {
  data: ScheduleForm;
  change: (patch: Partial<ScheduleForm>) => void;
}) {
  const repeat = ['weekly', 'daily', 'monthly', 'weekdays'].includes(d.frequency);
  const daysLabel = t('settings.scheduleEdit.days');
  const fields = d.frequency === 'weekly' ? 'days' : 'dates';
  const weekly = d.frequency === 'weekly';
  const setTime = (i: number, v: string) =>
    change({ times: d.times.map((value, j) => (j === i ? v : value)) });
  function addTime() {
    const previous = d.times.at(-1) || '08:00';
    const [hour = 8, minute = 0] = previous.split(':').map(Number);
    const taken = new Set(d.times);
    for (let i = 0; i < 1440; i++) {
      const next = (hour * 60 + minute + ((i % 24) + 1) * 60 + Math.floor(i / 24)) % 1440;
      const time =
        String(Math.floor(next / 60)).padStart(2, '0') + ':' + String(next % 60).padStart(2, '0');
      if (!taken.has(time)) {
        change({ times: [...d.times, time] });
        return;
      }
    }
  }
  return (
    <>
      <div className="calendar-row">
        <span>{t('settings.scheduleEdit.repeat')}</span>
        <select
          aria-label={t('settings.scheduleEdit.repeat')}
          value={d.frequency}
          onChange={(event) => change({ frequency: event.target.value as Frequency })}
        >
          {choices.map((k) => (
            <option key={k} value={k}>
              {t(`settings.scheduleEdit.${k}`)}
            </option>
          ))}
        </select>
      </div>
      {d.frequency === 'once' && (
        <label className="calendar-row">
          <span>{t('settings.scheduleEdit.date')}</span>
          <input type="date" value={d.date} onChange={(e) => change({ date: e.target.value })} />
        </label>
      )}
      {(weekly || d.frequency === 'monthly') && (
        <div className="calendar-row">
          <span>{daysLabel}</span>
          <div>
            <div role="group" aria-label={daysLabel} className="week-picker">
              {(weekly ? [1, 2, 3, 4, 5, 6, 0] : Array.from({ length: 31 }, (_, i) => i + 1)).map(
                (day) => {
                  const picked = d[fields].includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={picked}
                      onClick={() =>
                        change({
                          [fields]: picked
                            ? d[fields].filter((x) => x !== day)
                            : [...d[fields], day].sort((a, b) => (a || 7) - (b || 7)),
                        })
                      }
                    >
                      {weekly ? weekday(day) : day}
                    </button>
                  );
                },
              )}
            </div>
            {!weekly && d.dates.some((n) => n > 28) && (
              <small>{t('settings.scheduleEdit.skip')}</small>
            )}
          </div>
        </div>
      )}
      {d.frequency === 'interval' && (
        <div className="calendar-row">
          <span>{t('settings.scheduleEdit.every')}</span>
          <div className="calendar-times">
            <input
              type="number"
              aria-label={t('settings.scheduleEdit.every')}
              min="1"
              value={d.amount}
              onChange={(e) => change({ amount: e.target.value })}
            />
            <select
              aria-label={t('settings.scheduleEdit.unit')}
              value={d.unit}
              onChange={(e) => change({ unit: Number(e.target.value) })}
            >
              {intervalUnits.map((value) => (
                <option key={value} value={value}>
                  {unitLabel(value)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      {d.frequency === 'custom' && (
        <div className="calendar-extra">
          <label>
            <span>{t('settings.scheduleEdit.cron')}</span>
            <textarea
              rows={Math.min(4, d.expression.split('\n').length)}
              value={d.expression}
              spellCheck={false}
              onChange={(event) => change({ expression: event.target.value })}
            />
          </label>
          <small>{t('settings.scheduleEdit.example')}</small>
        </div>
      )}
      {(repeat || d.frequency === 'once') && (
        <div className="calendar-row">
          <span>{t('settings.scheduleEdit.time')}</span>
          <div className="calendar-times">
            {d.times.slice(0, repeat ? undefined : 1).map((time, i) => (
              <div className="time-choice" key={i}>
                <label className="clock-field">
                  <input
                    type="time"
                    aria-label={t('settings.scheduleEdit.numbered', { index: i + 1 })}
                    value={time}
                    onChange={(e) => setTime(i, e.target.value)}
                  />
                  <Icon name="clock" />
                </label>
                {repeat && d.times.length > 1 && (
                  <button
                    type="button"
                    aria-label={t('settings.scheduleEdit.remove', { index: i + 1 })}
                    onClick={() => change({ times: d.times.filter((_, index) => index !== i) })}
                  >
                    <Icon name="close" />
                  </button>
                )}
              </div>
            ))}
            {repeat && d.times.length < 1440 && (
              <button className="next-time" type="button" onClick={addTime}>
                <Icon name="plus" />
                {t('settings.scheduleEdit.add')}
              </button>
            )}
          </div>
        </div>
      )}
      {d.frequency !== 'interval' && (
        <label className="calendar-row">
          <span>{t('settings.scheduleEdit.zone')}</span>
          <select value={d.timezone} onChange={(e) => change({ timezone: e.target.value })}>
            {[...new Set(['Asia/Shanghai', 'UTC', d.timezone, ...zoneList])].map((zone) => (
              <option key={zone} value={zone}>
                {scheduleZone(zone)}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

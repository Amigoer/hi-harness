import { useEffect, useState } from 'react';
import {
  outputReviewModelKey,
  type OutputReviewModelOption,
  type OutputSettings,
} from '@hh/contracts';
import { client } from './chat-client.js';
import { Icon } from './components.js';
import { UiSelect } from './ui-select.js';
import { t } from './locale.js';
import { LoadingLabel } from './loading.js';

function timeOptions(count: number) {
  return Array.from({ length: count }, (_, n) => ({
    value: String(n),
    label: String(n).padStart(2, '0'),
  }));
}
const hours = timeOptions(24);
const minutes = timeOptions(60);

const cooldownPresets = [0, 5, 10, 15, 30, 60, 120];

function editableRules({
  reviewModel,
  cooldownMinutes,
  quietEnabled,
  quietStart,
  quietStartMinute,
  quietEnd,
  quietEndMinute,
}: OutputSettings) {
  return {
    reviewModel,
    cooldownMinutes,
    quietEnabled,
    quietStart,
    quietStartMinute,
    quietEnd,
    quietEndMinute,
  };
}

function TimePicker({
  label,
  hour,
  minute,
  disabled,
  nextDay,
  onHour,
  onMinute,
}: {
  label: string;
  hour: number;
  minute: number;
  disabled: boolean;
  nextDay?: boolean;
  onHour(value: number): void;
  onMinute(value: number): void;
}) {
  return (
    <div className="output-time-field" role="group" aria-label={label}>
      <div className="output-time-label">
        {label}
        {nextDay && <span className="output-next-day">{t('settings.output.nextDay')}</span>}
      </div>
      <div className="output-time-picker">
        <UiSelect
          appearance="compact"
          label={t('settings.output.hour', { field: label })}
          value={String(hour)}
          options={hours}
          disabled={disabled}
          onChange={(value) => onHour(Number(value))}
        />
        <span aria-hidden="true">:</span>
        <UiSelect
          appearance="compact"
          label={t('settings.output.minute', { field: label })}
          value={String(minute)}
          options={minutes}
          disabled={disabled}
          onChange={(value) => onMinute(Number(value))}
        />
      </div>
    </div>
  );
}

export function OutputRulesSettings() {
  const [saved, setSaved] = useState<ReturnType<typeof editableRules>>();
  const [draft, setDraft] = useState<ReturnType<typeof editableRules>>();
  const [models, setModels] = useState<OutputReviewModelOption[]>([]);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<
    'loading' | 'ready' | 'loadFailed' | 'saving' | 'saveFailed' | 'saved'
  >('loading');
  useEffect(() => {
    let active = true;
    setCatalogFailed(false);
    client.outputReviewModels().then(
      (value) => {
        if (active) {
          setModels(value.options);
          setCatalogFailed(value.incomplete);
        }
      },
      () => {
        if (active) setCatalogFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [catalogAttempt]);
  useEffect(() => {
    let active = true;
    setStatus('loading');
    client.outputSettings().then(
      (settings) => {
        if (!active) return;
        const value = editableRules(settings);
        setDraft(value);
        setSaved(value);
        setStatus('ready');
      },
      () => {
        if (active) setStatus('loadFailed');
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  if (status === 'loadFailed')
    return (
      <div role="alert">
        {t('settings.output.loadFailed')}{' '}
        <button className="pill" onClick={() => setAttempt(attempt + 1)}>
          {t('settings.connections.retry')}
        </button>
      </div>
    );
  if (!draft || !saved) return <LoadingLabel>{t('settings.memory.loading')}</LoadingLabel>;
  const start = draft.quietStart * 60 + draft.quietStartMinute;
  const end = draft.quietEnd * 60 + draft.quietEndMinute;
  const invalid = draft.quietEnabled && start === end;
  const cooldownChanged = draft.cooldownMinutes !== saved.cooldownMinutes;
  const quietChanged =
    draft.quietEnabled !== saved.quietEnabled ||
    draft.quietStart !== saved.quietStart ||
    draft.quietStartMinute !== saved.quietStartMinute ||
    draft.quietEnd !== saved.quietEnd ||
    draft.quietEndMinute !== saved.quietEndMinute;
  const modelKey = outputReviewModelKey(draft.reviewModel);
  const modelChoices = models.map(({ selection, label }) => ({
    value: outputReviewModelKey(selection),
    label,
  }));
  if (draft.reviewModel && !modelChoices.some((item) => item.value === modelKey))
    modelChoices.push({ value: modelKey, label: draft.reviewModel.model });
  const modelChanged = modelKey !== outputReviewModelKey(saved.reviewModel);
  const changed = cooldownChanged || quietChanged || modelChanged;
  const cooldownChoices = cooldownPresets.includes(saved.cooldownMinutes)
    ? cooldownPresets
    : [...cooldownPresets, saved.cooldownMinutes].sort((a, b) => a - b);
  const timeDisabled = !draft.quietEnabled || status === 'saving';
  function edit(value: Partial<NonNullable<typeof draft>>) {
    setDraft((current) => current && { ...current, ...value });
    setStatus('ready');
  }
  async function save() {
    if (!draft || invalid || !changed || status === 'saving') return;
    setStatus('saving');
    try {
      const { reviewModel, cooldownMinutes, ...quiet } = draft;
      const settings = await client.saveOutputSettings({
        ...(modelChanged && { reviewModel }),
        ...(cooldownChanged && { cooldownMinutes }),
        ...(quietChanged && quiet),
      });
      const value = editableRules(settings);
      setDraft(value);
      setSaved(value);
      setStatus('saved');
    } catch {
      setStatus('saveFailed');
    }
  }
  return (
    <form
      className="output-rules-settings"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <section className="output-rule-row">
        <div className="output-rule-copy">
          <h3>
            <Icon name="moon" />
            {t('settings.output.quiet')}
          </h3>
          <p id="output-quiet-hint">{t('settings.output.hint')}</p>
          <small>{t('settings.output.zone')}</small>
        </div>
        <div className="output-rule-controls">
          <div className="output-toggle-control">
            <span>
              {t(draft.quietEnabled ? 'settings.output.enabled' : 'settings.output.disabled')}
            </span>
            <button
              type="button"
              className="output-switch"
              role="switch"
              aria-label={t('settings.output.quiet')}
              aria-checked={draft.quietEnabled}
              aria-describedby="output-quiet-hint"
              disabled={status === 'saving'}
              onClick={() => edit({ quietEnabled: !draft.quietEnabled })}
            >
              <span />
            </button>
          </div>
          <div className="output-quiet-times">
            <TimePicker
              label={t('settings.output.start')}
              hour={draft.quietStart}
              minute={draft.quietStartMinute}
              disabled={timeDisabled}
              onHour={(quietStart) => edit({ quietStart })}
              onMinute={(quietStartMinute) => edit({ quietStartMinute })}
            />
            <span className="output-time-separator" aria-hidden="true">
              —
            </span>
            <TimePicker
              label={t('settings.output.end')}
              hour={draft.quietEnd}
              minute={draft.quietEndMinute}
              nextDay={draft.quietEnabled && end < start}
              disabled={timeDisabled}
              onHour={(quietEnd) => edit({ quietEnd })}
              onMinute={(quietEndMinute) => edit({ quietEndMinute })}
            />
          </div>
          {invalid && (
            <p className="output-rule-error" role="alert">
              {t('settings.output.invalid')}
            </p>
          )}
        </div>
      </section>
      <section className="output-rule-row output-cooldown">
        <div className="output-rule-copy">
          <h3>
            <Icon name="clock" />
            {t('settings.output.cooldown')}
          </h3>
          <p>{t('settings.output.cooldownHint')}</p>
        </div>
        <div className="output-rule-controls">
          <UiSelect
            appearance="compact"
            label={t('settings.output.cooldown')}
            value={String(draft.cooldownMinutes)}
            options={cooldownChoices.map((minutes) => ({
              value: String(minutes),
              label:
                minutes === 0
                  ? t('settings.output.noCooldown')
                  : t('settings.output.minutes', { minutes }),
            }))}
            disabled={status === 'saving'}
            onChange={(value) => edit({ cooldownMinutes: Number(value) })}
          />
        </div>
      </section>
      <section className="output-rule-row output-cooldown">
        <div className="output-rule-copy">
          <h3>
            <Icon name="computer" />
            {t('settings.output.reviewModel')}
          </h3>
          <p>{t('settings.output.reviewModelHint')}</p>
        </div>
        <div className="output-rule-controls">
          <UiSelect
            appearance="compact"
            label={t('settings.output.reviewModel')}
            value={modelKey}
            options={[{ value: 'auto', label: t('settings.output.autoModel') }, ...modelChoices]}
            disabled={status === 'saving'}
            onChange={(key) =>
              edit({
                reviewModel:
                  models.find((item) => outputReviewModelKey(item.selection) === key)?.selection ??
                  null,
              })
            }
          />
          {catalogFailed && (
            <span role="alert">
              {t('settings.output.modelsFailed')}{' '}
              <button
                type="button"
                className="pill"
                onClick={() => setCatalogAttempt(catalogAttempt + 1)}
              >
                {t('settings.connections.retry')}
              </button>
            </span>
          )}
        </div>
      </section>
      <div className="output-rules-actions">
        <span role="status">
          {status === 'saved'
            ? t('settings.output.saved')
            : changed
              ? t('settings.output.unsaved')
              : ''}
        </span>
        {status === 'saveFailed' && (
          <span className="output-rule-error" role="alert">
            {t('settings.memory.saveFailed')}
          </span>
        )}
        <button
          className="output-save"
          type="submit"
          disabled={invalid || !changed || status === 'saving'}
        >
          {t(status === 'saving' ? 'settings.memory.saving' : 'settings.memory.save')}
        </button>
      </div>
    </form>
  );
}

import { t } from './locale.js';
import { LoadingLabel } from './loading.js';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './components.js';
import {
  notificationSubscriptions,
  setNotificationSubscription,
  addNotificationApplication,
  removeNotificationApplication,
  type NotificationSubscriptions,
} from './native-channels.js';

/** The installed device capability supplies the app picker and owns its preferences. */
export function NotificationApplicationList({ onSaved }: { onSaved(count: number): void }) {
  const [subscriptions, setSubscriptions] = useState<NotificationSubscriptions>();
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    void notificationSubscriptions().then(
      (value) => {
        if (mounted.current) setSubscriptions(value);
      },
      () => {
        if (mounted.current)
          setError(t('settings.notificationSubscriptions.couldNotLoadAppsReopen'));
      },
    );
    return () => {
      mounted.current = false;
    };
  }, []);

  async function save(action: () => Promise<NotificationSubscriptions>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const value = await action();
      if (mounted.current) {
        const added = value.applications.find(
          (app) => !subscriptions?.applications.some((old) => old.appId === app.appId),
        );
        setSelected(
          added?.appId ?? value.applications.find((app) => app.appId === selected)?.appId,
        );
        setSubscriptions(value);
        onSaved(value.selectedCount);
      }
    } catch {
      if (mounted.current)
        setError(t('settings.notificationSubscriptions.couldNotSaveAppSettings'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <section className="notification-subscriptions">
      <div className="notification-subscriptions-heading">
        <h3>{t('settings.notificationSubscriptions.subscribedApps')}</h3>
        {subscriptions && (
          <span>
            {subscriptions.selectedCount}
            {t('settings.notificationSubscriptions.enabled')}
          </span>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!subscriptions && !error && (
        <p role="status">
          <LoadingLabel>{t('settings.notificationSubscriptions.loadingApps')}</LoadingLabel>
        </p>
      )}
      {subscriptions && (
        <div className="notification-app-picker" aria-busy={busy}>
          <div className="notification-app-list">
            {subscriptions.applications.map((app) => (
              <div
                className={`notification-app-row${selected === app.appId ? ' selected' : ''}`}
                key={app.appId}
              >
                <button
                  type="button"
                  className="notification-app-select"
                  aria-pressed={selected === app.appId}
                  onClick={() => setSelected(app.appId)}
                >
                  <span className="notification-app-icon">
                    {app.icon ? <img src={app.icon} alt="" /> : <Icon name="computer" />}
                  </span>
                  <span className="notification-app-name" title={app.name}>
                    {app.name}
                  </span>
                </button>
                <button
                  type="button"
                  className="notification-app-switch"
                  role="switch"
                  aria-checked={app.enabled}
                  aria-label={t('settings.notificationSubscriptions.subscribeToNotificationsFrom', {
                    name: app.name,
                  })}
                  disabled={busy}
                  onClick={() =>
                    void save(() => setNotificationSubscription(app.appId, !app.enabled))
                  }
                >
                  <span />
                </button>
              </div>
            ))}
            {subscriptions.applications.length === 0 && (
              <p className="notification-app-empty">
                {t('settings.notificationSubscriptions.addAppsThatHhShould')}
              </p>
            )}
          </div>
          <div className="notification-app-toolbar">
            <button
              type="button"
              aria-label={t('settings.notificationSubscriptions.addNotificationApp')}
              title={t('settings.notificationSubscriptions.addApp')}
              disabled={busy}
              onClick={() => void save(addNotificationApplication)}
            >
              ＋
            </button>
            <button
              type="button"
              aria-label={t('settings.notificationSubscriptions.removeSelectedApps')}
              title={t('settings.notificationSubscriptions.removeSelectedApps')}
              disabled={busy || !selected}
              onClick={() => selected && void save(() => removeNotificationApplication(selected))}
            >
              −
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

import { localizePluginDisplay } from '@hh/plugin-sdk/browser';
import { desktopLanguage, t } from './locale.js';
import { Icon } from './components.js';
import { LoadingLabel } from './loading.js';
import { useEffect, useState } from 'react';
import type { PluginCatalogEntry, PluginView } from '@hh/contracts';
import { client } from './chat-client.js';

const stateNames = {
  registered: 'plugins.state.registered',
  enabling: 'plugins.state.enabling',
  enabled: 'plugins.state.enabled',
  disabling: 'plugins.state.disabling',
  error: 'plugins.state.error',
} as const;
const kinds = {
  pet: 'plugins.kind.pet',
  extension: 'plugins.kind.extension',
  channel: 'plugins.kind.channel',
  decision: 'plugins.kind.decision',
  runtime: 'plugins.kind.runtime',
  'agent-definition': 'plugins.kind.agentDefinition',
} as const;
export function PluginsPanel({ onConnections }: { onConnections(): void }) {
  const [catalog, setCatalog] = useState<readonly PluginCatalogEntry[]>();
  const [instances, setInstances] = useState<readonly PluginView[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState('');
  const [draft, setDraft] = useState('');
  async function refresh() {
    const [list, views] = await Promise.all([client.pluginCatalog(), client.plugins()]);
    setCatalog(list);
    setInstances(views.items);
  }
  useEffect(() => {
    let active = true;
    void Promise.all([client.pluginCatalog(), client.plugins()])
      .then(([list, views]) => {
        if (active) {
          setCatalog(list);
          setInstances(views.items);
        }
      })
      .catch(() => {
        if (active) setError(t('plugins.loadError'));
      });
    return () => {
      active = false;
    };
  }, []);
  async function action(id: string, run: () => Promise<unknown>) {
    setBusy(id);
    setError('');
    try {
      await run();
    } catch {
      setError(t('plugins.actionUnconfirmed'));
    } finally {
      try {
        await refresh();
      } catch {
        setError(t('plugins.refreshError'));
      }
      window.dispatchEvent(new Event('hh-plugins-changed'));
      setBusy('');
    }
  }
  return (
    <section className="page plugin-manager">
      <div className="page-top">
        <p>{t('plugins.description')}</p>
      </div>
      {error && (
        <p className="runtime-error" role="alert">
          {error}
        </p>
      )}
      {!catalog && !error && (
        <p role="status">
          <LoadingLabel>{t('plugins.loading')}</LoadingLabel>
        </p>
      )}
      {catalog?.map((entry) => {
        const manifest = localizePluginDisplay(entry.manifest, desktopLanguage());
        const view = instances.find((item) => item.manifest.id === manifest.id);
        const locked = view?.configurationSource === 'file';
        return (
          <details className="plugin-item" key={manifest.id}>
            <summary className="plugin-item-heading">
              <div>
                <h2>{manifest.name ?? manifest.id}</h2>
                <p>
                  {t(kinds[manifest.kind])} · {manifest.version}
                  {manifest.ui && <> · {t('plugins.hasInterface')}</>}
                </p>
              </div>
              <span
                className={
                  'plugin-state ' +
                  (view?.state === 'error' || entry.installation?.state === 'error' ? 'danger' : '')
                }
              >
                {view
                  ? t(stateNames[view.state])
                  : entry.installation?.state === 'error'
                    ? t('plugins.state.unavailable')
                    : t('plugins.state.installed')}
              </span>
              <Icon name="chevron" />
            </summary>
            <div className="plugin-item-body">
              {manifest.description && <p>{manifest.description}</p>}
              {(view?.error || entry.installation?.error) && (
                <p className="runtime-error">{t('plugins.issue')}</p>
              )}
              {locked && <p className="plugin-note">{t('plugins.fileManaged')}</p>}
              {!locked && view && (view.desiredEnabled || view.state === 'enabled') && (
                <p className="plugin-note">{t('plugins.disableToEdit')}</p>
              )}
              {view && (
                <div className="plugin-actions">
                  <button
                    className={'pill ' + (view.state === 'enabled' ? '' : 'primary')}
                    disabled={Boolean(busy) || locked || manifest.implementation === 'scaffold'}
                    onClick={() =>
                      void action(manifest.id, () =>
                        client.setPluginEnabled(
                          manifest.id,
                          !view.desiredEnabled && view.state !== 'enabled',
                        ),
                      )
                    }
                  >
                    {busy === manifest.id ? (
                      <LoadingLabel>{t('plugins.working')}</LoadingLabel>
                    ) : view.desiredEnabled || view.state === 'enabled' ? (
                      t('plugins.disable')
                    ) : (
                      t('plugins.enable')
                    )}
                  </button>
                  <button
                    className="pill"
                    disabled={
                      Boolean(busy) || locked || view.desiredEnabled || view.state === 'enabled'
                    }
                    onClick={() => {
                      setEditing(editing === manifest.id ? '' : manifest.id);
                      setDraft(JSON.stringify(view.config, null, 2));
                    }}
                  >
                    {t('plugins.configure')}
                  </button>
                </div>
              )}
              {!view &&
                (manifest.kind === 'channel' ? (
                  <button className="pill" onClick={onConnections}>
                    {t('plugins.manageConnections')}
                  </button>
                ) : (
                  <p className="plugin-note">{t('plugins.serviceManaged')}</p>
                ))}
              {editing === manifest.id && view && (
                <form
                  className="plugin-config"
                  onSubmit={(event) => {
                    event.preventDefault();
                    let config: unknown;
                    try {
                      config = JSON.parse(draft);
                      if (!config || typeof config !== 'object' || Array.isArray(config))
                        throw new Error();
                    } catch {
                      setError(t('plugins.invalidConfig'));
                      return;
                    }
                    void action(manifest.id, async () => {
                      await client.configurePlugin(
                        manifest.id,
                        config as Record<string, import('@hh/contracts').JsonValue>,
                      );
                      setEditing('');
                    });
                  }}
                >
                  <label>
                    {t('plugins.configLabel')}
                    <textarea
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      rows={6}
                      spellCheck={false}
                    />
                  </label>
                  <p className="plugin-note">{t('plugins.credentialsHelp')}</p>
                  <button className="pill primary" disabled={Boolean(busy)}>
                    {t('plugins.saveConfig')}
                  </button>
                </form>
              )}
            </div>
          </details>
        );
      })}
    </section>
  );
}

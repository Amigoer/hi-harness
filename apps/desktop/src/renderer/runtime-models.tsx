import { useEffect, useState } from 'react';
import type { RuntimeModel, RuntimeModelSelection } from '@hh/contracts';
import { client } from './chat-client.js';
import { LoadingLabel } from './loading.js';
import { t } from './locale.js';

import { modelKey, modelSourceLabel } from './model-catalog.js';

export function RuntimeModelList({
  profileId,
  revision,
  showProfileName,
  current,
  selected,
  showUnlistedSelection,
}: {
  profileId: string;
  revision: number;
  showProfileName: boolean;
  current: boolean;
  selected: RuntimeModelSelection | undefined;
  showUnlistedSelection: boolean;
}) {
  const [models, setModels] = useState<RuntimeModel[] | 'error'>();
  useEffect(() => {
    let active = true;
    client.models(profileId).then(
      (items) => {
        if (active) setModels(items);
      },
      () => {
        if (active) setModels('error');
      },
    );
    return () => {
      active = false;
    };
  }, [profileId, revision]);

  const selectedKey = selected && modelKey(selected);
  const selectedModel = Array.isArray(models)
    ? models.find((model) => modelKey(model) === selectedKey)
    : undefined;
  const inUse = <span className="runtime-model-in-use">{t('settings.runtimeModels.inUse')}</span>;
  return (
    <div className="runtime-model-group">
      {showProfileName && <h4>{profileId}</h4>}
      {showUnlistedSelection && selected && !selectedModel && (
        <div className="runtime-model-item">
          <span>{selected.id}</span>
          {inUse}
        </div>
      )}
      {models === undefined ? (
        <div role="status">
          <LoadingLabel>{t('settings.harnessSettings.loading')}</LoadingLabel>
        </div>
      ) : models === 'error' ? (
        <p role="alert">{t('desktop.chat.modelListUnavailable')}</p>
      ) : models.length === 0 ? (
        <p>{t('settings.runtimeModels.empty')}</p>
      ) : (
        <ul className="runtime-model-list">
          {(selectedModel
            ? [selectedModel, ...models.filter((m) => m !== selectedModel)]
            : models
          ).map((model) => {
            return (
              <li className="runtime-model-item" key={modelKey(model)}>
                <div>
                  <span className="runtime-model-name" title={model.id}>
                    {model.name}
                  </span>
                  <small className="runtime-model-source">{modelSourceLabel(model)}</small>
                  {model.available === false && (
                    <small className="runtime-model-reason">
                      {model.unavailableReason || t('desktop.chat.unavailable')}
                    </small>
                  )}
                </div>
                {model === selectedModel && inUse}
              </li>
            );
          })}
        </ul>
      )}
      {current &&
        !(showUnlistedSelection ? selected : selectedModel) &&
        Array.isArray(models) &&
        models.length > 0 && <p>{t('settings.runtimeModels.noSelection')}</p>}
    </div>
  );
}

import { t } from './locale.js';
import { LoadingLabel } from './loading.js';
import { useEffect, useState } from 'react';
import type { ComputerUseAppGrant } from '@hh/contracts';
import { client } from './chat-client.js';

export function ComputerUseAccessPanel() {
  const [grants, setGrants] = useState<ComputerUseAppGrant[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState('');
  useEffect(() => {
    let active = true;
    void client
      .computerUseApps()
      .then((items) => {
        if (active) {
          setGrants(items);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) setError(t('settings.computerUseAccess.couldNotLoadAppPermissions'));
      });
    return () => {
      active = false;
    };
  }, []);
  async function revoke(id: string) {
    if (revoking) return;
    setRevoking(id);
    setError('');
    try {
      await client.revokeComputerUseApp(id);
      setGrants((items) => items.filter((item) => item.id !== id));
    } catch {
      setError(t('settings.computerUseAccess.revocationIsUnconfirmedReopenConnections'));
    } finally {
      setRevoking('');
    }
  }
  return (
    <section className="computer-use-access">
      <h2>{t('settings.computerUseAccess.computerUseAppPermissions')}</h2>
      <p>{t('settings.computerUseAccess.theseAppsAreAlwaysAllowed')}</p>
      {error && (
        <p className="runtime-error" role="alert">
          {error}
        </p>
      )}
      {loaded && !grants.length && (
        <p>{t('settings.computerUseAccess.noPersistentPermissionsSelectAlways')}</p>
      )}
      {grants.map((grant) => (
        <div className="surface" key={grant.id}>
          <strong>{grant.appName}</strong>
          <p>
            {t('settings.computerUseAccess.runtime')}
            {grant.profileId}
          </p>
          <button
            className="pill"
            disabled={Boolean(revoking)}
            onClick={() => void revoke(grant.id)}
          >
            {revoking === grant.id ? (
              <LoadingLabel>{t('settings.computerUseAccess.revoking')}</LoadingLabel>
            ) : (
              t('settings.computerUseAccess.revokeAccess')
            )}
          </button>
        </div>
      ))}
    </section>
  );
}

import { Button } from '@heroui/react/button';
import { Card } from '@heroui/react/card';
import { Input } from '@heroui/react/input';
import { useEffect, useRef, useState } from 'react';
import type { NativeCliSetupStatus } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { CliCode } from '../../ui/cli-code.js';
import { FeedbackToast } from '../../ui/result-toast.js';

export function GeminiSetupCard({
  kind,
  revision,
  canManage,
  disabled,
  onRefreshed,
}: {
  kind: 'gemini';
  revision: number;
  canManage: boolean;
  disabled: boolean;
  onRefreshed(): void;
}) {
  const [setup, setSetup] = useState<NativeCliSetupStatus | null | undefined>(undefined);
  const [apiKey, setApiKey] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    if (!canManage) {
      setSetup(null);
      return;
    }
    if (typeof client.harnessSetupStatus === 'function') {
      void client.harnessSetupStatus(kind).then(
        (value) => {
          if (current) setSetup(value);
        },
        () => {
          if (current) setSetup(null);
        },
      );
    } else setSetup(null);
    return () => {
      current = false;
    };
  }, [kind, revision, canManage]);

  async function saveApiKey() {
    const trimmed = apiKey.trim();
    if (!trimmed || busy || typeof client.configureGemini !== 'function') return;
    setBusy('save');
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await client.configureGemini({ apiKey: trimmed });
      if (!mounted.current) return;
      setSetup(result.setup);
      if (result.status === 'failed') {
        setError(
          t(
            result.setup.maskedCredential
              ? 'settings.harnessSettings.geminiKeyPreserved'
              : 'settings.harnessSettings.geminiConfigureFailed',
          ),
        );
      } else {
        setApiKey('');
        setNotice(t('settings.harnessSettings.geminiConfigureSuccess'));
        onRefreshed();
      }
    } catch {
      if (mounted.current) setError(t('settings.harnessSettings.geminiConfigureFailed'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function clearApiKey() {
    if (busy || typeof client.configureGemini !== 'function') return;
    setBusy('clear');
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await client.configureGemini({ clear: true });
      if (!mounted.current) return;
      setSetup(result.setup);
      setApiKey('');
      setNotice(t('settings.harnessSettings.geminiKeyCleared'));
      onRefreshed();
    } catch {
      if (mounted.current) setError(t('settings.harnessSettings.geminiConfigureFailed'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  if (setup === undefined) return null;
  if (setup === null) {
    return <p>{t('settings.harnessSettings.geminiSignIn')}</p>;
  }

  const canConfigure = canManage && setup.installed && setup.canManage;

  return (
    <div className="grouped-settings cr-groups">
      <Card className="settings-group cr-section">
        <div className="cr-row">
          <div className="cr-copy">
            <h3>{t('settings.harnessSettings.geminiSetupHeading')}</h3>
            <p role="status">
              {t(
                setup.installed
                  ? 'settings.harnessSettings.geminiCliInstalled'
                  : 'settings.harnessSettings.geminiCliMissing',
              )}
              {' · '}
              {t(
                setup.apiKeyVerified
                  ? 'settings.harnessSettings.geminiKeyVerified'
                  : setup.providerConfigured
                    ? 'settings.harnessSettings.geminiKeyUnverified'
                    : 'settings.harnessSettings.geminiLoginUnverified',
              )}
              {' · '}
              {t('settings.harnessSettings.geminiInferenceUnverified')}
            </p>
            {setup.maskedCredential && (
              <p>
                {t('settings.harnessSettings.geminiSavedKeyHint', {
                  masked: setup.maskedCredential,
                })}
              </p>
            )}
          </div>
        </div>

        {canConfigure && (
          <form
            className="settings-form-body cr-gemini-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveApiKey();
            }}
          >
            <label className="settings-form-field">
              <span className="settings-key-heading">
                <span>{t('settings.decisionSettings.apiKey')}</span>
                <a
                  className="settings-key-link"
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('settings.harnessSettings.geminiGetApiKey')}
                </a>
              </span>
              <Input
                variant="secondary"
                fullWidth
                type={revealed ? 'text' : 'password'}
                autoComplete="new-password"
                disabled={disabled || busy !== null}
                placeholder={t('settings.harnessSettings.geminiApiKeyPlaceholder')}
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setError(undefined);
                }}
              />
            </label>
            <p className="cr-gemini-key-guide">
              {t('settings.harnessSettings.geminiApiKeySourceHint')}
            </p>
            <div className="cr-actions">
              <Button
                size="sm"
                variant="primary"
                type="submit"
                isDisabled={disabled || busy !== null || !apiKey.trim()}
              >
                {busy === 'save'
                  ? t('settings.harnessSettings.geminiConfiguring')
                  : t('settings.harnessSettings.geminiConfigureButton')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                type="button"
                isDisabled={disabled || busy !== null}
                onPress={() => setRevealed((current) => !current)}
              >
                {t(
                  revealed
                    ? 'settings.harnessSettings.geminiHideKey'
                    : 'settings.harnessSettings.geminiShowKey',
                )}
              </Button>
              {setup.maskedCredential && (
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  isDisabled={disabled || busy !== null}
                  onPress={() => void clearApiKey()}
                >
                  {t('settings.harnessSettings.geminiClearKey')}
                </Button>
              )}
            </div>
          </form>
        )}

        {setup.installed && !canConfigure && (
          <p>
            {t('settings.harnessSettings.geminiRemoteGuidance', {
              host: setup.host,
              user: setup.user,
            })}
          </p>
        )}
        {setup.installed && !canConfigure && setup.commandHint && (
          <CliCode>{setup.commandHint}</CliCode>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && (
          <FeedbackToast tone="danger" onDismiss={() => setError(undefined)}>
            {error}
          </FeedbackToast>
        )}
      </Card>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionFailure, ConnectionProgress } from './connection-progress.js';
import { desktopIdentity } from './account-client.js';
import { t } from './locale.js';

type Action =
  | 'dingtalkConnect'
  | 'dingtalkAddAccount'
  | 'dingtalkRefreshAccount'
  | 'dingtalkSignOut'
  | 'dingtalkStatus';

const phases = {
  checkingCLI: 'settings.dingtalk.checkingCLI',
  downloading: 'settings.dingtalk.downloading',
  installing: 'settings.dingtalk.installing',
  checkingLogin: 'settings.dingtalk.checkingLogin',
  signingOut: 'settings.dingtalk.signingOut',
  authorizing: 'settings.dingtalk.authorizing',
  verifyingLogin: 'settings.dingtalk.verifyingLogin',
} as const;
type Progress = {
  phase: keyof typeof phases;
  startedAt: number;
  limit?: number;
  percent?: number;
  cancelId?: string;
};

function connectionError(cause: unknown, action?: Action) {
  switch (cause instanceof Error ? cause.message : '') {
    case 'dingtalk_channel_failed':
      return t('settings.dingtalk.channelFailed');
    case 'dingtalk_download_timeout':
      return t('settings.dingtalk.downloadTimeout');
    case 'dingtalk_login_timeout':
      return t('settings.dingtalk.loginTimeout');
    case 'dingtalk_status_timeout':
      return t('settings.dingtalk.statusTimeout');
    case 'dingtalk_refresh_failed':
      return t('settings.dingtalk.refreshFailed');
    case 'dingtalk_logout_failed':
      return t('settings.dingtalk.logoutFailed');
    case 'dingtalk_install_failed':
      return t('settings.dingtalk.installFailed');
    case 'dingtalk_status_failed':
      return t('settings.dingtalk.statusFailed');
    default:
      return action === 'dingtalkSignOut'
        ? t('settings.dingtalk.logoutFailed')
        : t('settings.dingtalk.loginFailed');
  }
}

type LoginStatus = {
  authenticated: boolean;
  accounts: {
    id: string;
    accountName?: string;
    userId: string;
    organizationName?: string;
    organizationId: string;
    authorizationExpiresAt?: number;
    authorizationExpired: boolean;
  }[];
  cliName?: string;
  cliVersion?: string;
};

export type DingTalkStatusCache = {
  dingTalk?: LoginStatus;
  dingTalkRead?: Promise<LoginStatus>;
};

function invoke(method: Action, profile?: string) {
  return window.webkit!.messageHandlers!.hh!.postMessage({
    method,
    profile,
    identity: desktopIdentity(),
  }) as Promise<LoginStatus>;
}

export function useDingTalkConnection(cache: DingTalkStatusCache, enabled: boolean) {
  const [login, setLogin] = useState(cache.dingTalk);
  const [phase, setPhase] = useState<'connecting' | 'unknown'>();
  const state =
    phase ?? (login ? (login.authenticated ? 'connected' : 'disconnected') : 'checking');
  const cli = login?.cliName ? { name: login.cliName, version: login.cliVersion } : undefined;
  const [progress, setProgress] = useState<Progress>();
  const [cancelling, setCancelling] = useState<string>();
  const showingProgress = state === 'connecting' && progress;
  const [retryAction, setRetryAction] = useState<{
    action: 'dingtalkConnect' | 'dingtalkAddAccount' | 'dingtalkRefreshAccount';
    profile: string | undefined;
  }>();
  const [error, setError] = useState('');
  const revision = useRef(0);
  const activeAction = useRef<Action | undefined>(undefined);
  const showStatus = useCallback(
    (status: LoginStatus) => {
      cache.dingTalk = status;
      setLogin(status);
      setPhase(undefined);
    },
    [cache],
  );

  const refresh = useCallback(async () => {
    if (activeAction.current) return;
    const request = ++revision.current;
    const read = (cache.dingTalkRead ??= invoke('dingtalkStatus'));
    try {
      const status = await read;
      if (revision.current === request) {
        showStatus(status);
        setError('');
      }
    } catch (cause) {
      if (revision.current === request) {
        setPhase(cache.dingTalk ? undefined : 'unknown');
        setError(
          cause instanceof Error && cause.message.startsWith('dingtalk_')
            ? connectionError(cause)
            : t('settings.dingtalk.statusFailed'),
        );
      }
    } finally {
      if (cache.dingTalkRead === read) delete cache.dingTalkRead;
    }
  }, [cache, showStatus]);

  useEffect(() => {
    if (!enabled) return;
    function receiveProgress(event: Event) {
      const { identity, progress } = (
        event as CustomEvent<{ identity: string; progress: Progress }>
      ).detail;
      if (identity !== desktopIdentity()) return;
      setPhase('connecting');
      setProgress(progress);
    }
    window.addEventListener('hh-dingtalk-progress', receiveProgress);
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      revision.current++;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('hh-dingtalk-progress', receiveProgress);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || !login || state !== 'connected') return;
    const pending = login.accounts.flatMap((a) =>
      !a.authorizationExpired && a.authorizationExpiresAt !== undefined
        ? [a.authorizationExpiresAt]
        : [],
    );
    if (!pending.length) return;
    const delay = Math.min(...pending) - Date.now();
    const timer = window.setTimeout(
      () => void refresh(),
      Math.min(Math.max(0, delay), 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [enabled, login, state, refresh]);

  async function runAction(action: Exclude<Action, 'dingtalkStatus'>, profile?: string) {
    if (activeAction.current) return;
    const request = ++revision.current;
    delete cache.dingTalkRead;
    activeAction.current = action;
    setRetryAction(undefined);
    setProgress({ phase: 'checkingCLI', startedAt: Date.now() });
    setPhase('connecting');
    setError('');
    try {
      const status = await invoke(action, profile);
      if (revision.current === request) showStatus(status);
    } catch (cause) {
      if (revision.current !== request) return;
      const message = connectionError(cause, action);
      try {
        const status = await invoke('dingtalkStatus');
        if (revision.current === request) {
          showStatus(status);
          setError(message);
          if (
            action !== 'dingtalkSignOut' &&
            !(action === 'dingtalkConnect' && status.authenticated)
          )
            setRetryAction({ action, profile });
        }
      } catch {
        if (revision.current === request) {
          setPhase('unknown');
          setError(message + ' ' + t('settings.dingtalk.statusFailed'));
        }
      }
    } finally {
      activeAction.current = undefined;
    }
  }

  const statusLabel = {
    checking: t('settings.connections.checking'),
    connected: t('settings.connections.connected'),
    disconnected: t('settings.connections.disconnected'),
    connecting:
      activeAction.current === 'dingtalkSignOut' || progress?.phase === 'signingOut'
        ? t('settings.dingtalk.signingOut')
        : t('settings.connections.connecting'),
    unknown: t('settings.dingtalk.statusUnknown'),
  }[state];
  const cancelId = showingProgress ? showingProgress.cancelId : undefined;
  async function cancel() {
    if (!cancelId || cancelling === cancelId) return;
    setCancelling(cancelId);
    try {
      await window.webkit!.messageHandlers!.hh!.postMessage({
        method: 'dingtalkCancel',
        cancelId,
        identity: desktopIdentity(),
      });
    } catch {
      setCancelling(undefined);
      setError(t('settings.dingtalk.cancelFailed'));
    }
  }
  const feedback = (
    <>
      {showingProgress && (
        <ConnectionProgress
          label={t(phases[showingProgress.phase])}
          startedAt={showingProgress.startedAt}
          percent={showingProgress.percent}
          limit={showingProgress.limit}
          help={
            showingProgress.phase === 'authorizing'
              ? t('settings.dingtalk.authorizationHelp')
              : undefined
          }
          cancelling={Boolean(cancelId && cancelling === cancelId)}
          onCancel={cancelId ? cancel : undefined}
        />
      )}
      {error && (
        <ConnectionFailure
          message={error}
          retry={
            state === 'unknown'
              ? refresh
              : retryAction && !showingProgress
                ? () => void runAction(retryAction.action, retryAction.profile)
                : undefined
          }
        />
      )}
    </>
  );
  return {
    state,
    statusLabel,
    accounts: login?.accounts ?? [],
    cli,
    feedback,
    refresh,
    runAction,
  };
}

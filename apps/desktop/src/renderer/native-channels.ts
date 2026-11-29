import { desktopIdentity } from './account-client.js';

declare global {
  interface Window {
    webkit?: { messageHandlers?: { hh?: { postMessage(input: unknown): Promise<unknown> } } };
  }
}
export const nativeDesktop = Boolean(window.webkit?.messageHandlers?.hh);
export async function activateFileReference(
  path: string,
  conversationId?: string | undefined,
): Promise<'revealed' | 'copied'> {
  const native = window.webkit?.messageHandlers?.hh;
  if (native) {
    await native.postMessage({
      method: conversationId ? 'revealAuthorizedFile' : 'revealLocalFile',
      identity: desktopIdentity(),
      path,
      ...(conversationId ? { conversationId } : {}),
    });
    return 'revealed';
  }
  await navigator.clipboard.writeText(path);
  return 'copied';
}
export async function downloadAuthorizedFile(conversationId: string, path: string): Promise<void> {
  const native = window.webkit?.messageHandlers?.hh;
  if (!native) throw new Error('unavailable');
  await native.postMessage({
    method: 'downloadFile',
    identity: desktopIdentity(),
    conversationId,
    path,
  });
}

export type DesktopStatus = {
  notificationDatabase: string;
  verification: boolean;
  selectedApplications: number;
  collector?: { state: string; timestamp: string; captured: number; uploaded: number };
};
export async function notificationStatus(): Promise<DesktopStatus> {
  return window.webkit!.messageHandlers!.hh!.postMessage({
    method: 'desktopStatus',
    identity: desktopIdentity(),
  }) as Promise<DesktopStatus>;
}
export async function openNotificationPermissions() {
  await window.webkit!.messageHandlers!.hh!.postMessage({
    method: 'openPermissions',
    identity: desktopIdentity(),
  });
}

export interface NotificationSubscriptions {
  applications: { appId: string; name: string; icon?: string; enabled: boolean }[];
  selectedCount: number;
}
export async function notificationSubscriptions(): Promise<NotificationSubscriptions> {
  return window.webkit!.messageHandlers!.hh!.postMessage({
    method: 'notificationSubscriptions',
    identity: desktopIdentity(),
  }) as Promise<NotificationSubscriptions>;
}
export async function setNotificationSubscription(
  appId: string,
  enabled: boolean,
): Promise<NotificationSubscriptions> {
  return window.webkit!.messageHandlers!.hh!.postMessage({
    method: 'setNotificationSubscription',
    identity: desktopIdentity(),
    appId,
    enabled,
  }) as Promise<NotificationSubscriptions>;
}
export async function addNotificationApplication(): Promise<NotificationSubscriptions> {
  return window.webkit!.messageHandlers!.hh!.postMessage({
    method: 'addNotificationApplication',
    identity: desktopIdentity(),
  }) as Promise<NotificationSubscriptions>;
}
export async function removeNotificationApplication(
  appId: string,
): Promise<NotificationSubscriptions> {
  return window.webkit!.messageHandlers!.hh!.postMessage({
    method: 'removeNotificationApplication',
    identity: desktopIdentity(),
    appId,
  }) as Promise<NotificationSubscriptions>;
}

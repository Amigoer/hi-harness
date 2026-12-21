import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { desktopIdentity } from '../host/account-client.js';
import { desktopBridge, windowsHost } from '../host/desktop-bridge.js';

type Delivery = { identity: string; deliveryId: string };

// A reminder can require a lookup before the destination chat is mounted.
// Keep the old view from reporting reads during that gap, including on failure.
export function useCompanionNavigation() {
  const version = useRef(0);
  const [navigation, setNavigation] = useState<{ delivery: Delivery; pending: boolean }>();
  const windows = Boolean(windowsHost());

  function beginNavigation(target: { identity: string; deliveryId?: string }) {
    const request = ++version.current;
    const { identity, deliveryId } = target;
    if (deliveryId) {
      const delivery = { identity, deliveryId };
      const begin = () => setNavigation({ delivery, pending: true });
      // Dispose the old page's scheduled visibility receipts before returning
      // to WebView2, even when React would normally batch the update.
      if (windows) flushSync(begin);
      else begin();
    }
    return () => request === version.current && identity === desktopIdentity();
  }

  function finishNavigation(destination: 'conversation' | 'other') {
    version.current++;
    // Opening settings cancels the lookup but does not select the chat
    // underneath. Only an explicit chat selection may resume Windows reads.
    if (windows && destination !== 'conversation') return;
    setNavigation((current) => (current?.pending ? { ...current, pending: false } : current));
  }

  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  useEffect(() => {
    if (!navigation || navigation.pending || navigation.delivery.identity !== desktopIdentity())
      return;
    void desktopBridge()
      ?.postMessage({ method: 'companionNavigationHandled', ...navigation.delivery })
      .catch(() => {});
  }, [navigation]);

  return {
    beginNavigation,
    finishNavigation,
    readsPaused: windows && navigation?.pending === true,
    companionDeliveryId: windows ? navigation?.delivery.deliveryId : undefined,
  };
}

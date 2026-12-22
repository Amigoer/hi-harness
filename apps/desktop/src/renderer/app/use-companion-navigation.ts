import { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { desktopIdentity } from '../host/account-client.js';
import { desktopBridge } from '../host/desktop-bridge.js';
import type { NavigationIntentGuard } from '../pages/chat/conversation-search.js';

type Delivery = { identity: string; deliveryId: string };
type Destination = 'conversation' | 'other';

// Native dialogs can be portalled outside the page, including an editor
// owned by a now-hidden sidebar. Keep unsaved forms intact while they block
// the destination. Observe only the open attribute, not timeline changes.
function useDialogOpen() {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const update = () => setOpen(Boolean(document.querySelector('dialog[open]')));
    const observer = new window.MutationObserver(update);
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    update();
    return () => observer.disconnect();
  }, []);
  return open;
}

// A reminder can require a lookup before the destination chat is mounted.
// Keep the old view from reporting reads during that gap, including on failure.
export function useCompanionNavigation(covered: boolean, guard: NavigationIntentGuard) {
  const dialogOpen = useDialogOpen();
  const [petPanelOpen, setPetPanelOpen] = useState(false);
  useEffect(() => {
    const changed = (event: Event) => {
      flushSync(() => setPetPanelOpen((event as CustomEvent<boolean>).detail));
    };
    window.addEventListener('hh-pet-panel', changed);
    return () => window.removeEventListener('hh-pet-panel', changed);
  }, []);
  const [navigation, setNavigation] = useState<{ delivery: Delivery; destination?: Destination }>();
  // Visibility reports outlive the navigation acknowledgement. Keep the
  // document's current ID even after closing a native settings overlay.
  const [companionDeliveryId, setCompanionDeliveryId] = useState<string>();

  function beginNavigation(target: { identity: string; deliveryId?: string }) {
    // A sidebar selection supersedes this request as soon as its lookup starts.
    const request = guard.advance();
    const { identity, deliveryId } = target;
    if (deliveryId) {
      const delivery = { identity, deliveryId };
      // Dispose scheduled visibility receipts before either web view handles focus.
      flushSync(() => {
        setCompanionDeliveryId(deliveryId);
        setNavigation({ delivery });
      });
    }
    return () => guard.isCurrent(request) && identity === desktopIdentity();
  }

  function openSettings(deliveryId: string | undefined, navigate: () => void) {
    flushSync(() => {
      // A cold-start app link can arrive before the Windows account is ready.
      if (deliveryId) setCompanionDeliveryId(deliveryId);
      navigate();
    });
  }

  function finishNavigation(destination: Destination) {
    guard.advance();
    // A terminal failure or settings can acknowledge the macOS delivery
    // without confirming that the chat underneath has been read.
    setNavigation((current) =>
      !current || current.destination === 'conversation' || current.destination === destination
        ? current
        : { ...current, destination },
    );
  }

  useEffect(
    () => () => {
      guard.advance();
    },
    [guard],
  );
  const handled = navigation?.destination && navigation.delivery;
  useEffect(() => {
    if (!handled || handled.identity !== desktopIdentity()) return;
    void desktopBridge()
      ?.postMessage({ method: 'companionNavigationHandled', ...handled })
      .catch(() => {});
  }, [handled]);

  return {
    beginNavigation,
    openSettings,
    finishNavigation,
    readsPaused:
      covered ||
      dialogOpen ||
      petPanelOpen ||
      Boolean(navigation && navigation.destination !== 'conversation'),
    companionDeliveryId,
  };
}

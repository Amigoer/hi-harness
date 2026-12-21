import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { rememberIdentity } from '../host/account-client.js';
import { useCompanionNavigation } from './use-companion-navigation.js';

test('Windows focus cannot read the old chat during a delayed, failed or superseded pet navigation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window,
    document,
    Event: window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.assign(document, { visibilityState: 'visible', hasFocus: () => true });
  rememberIdentity({ session: null, revision: 'account' });
  Object.assign(window, {
    __hhWindowsHost: true,
    chrome: { webview: new EventTarget() },
    IntersectionObserver: class {
      constructor(private notify: (entries: unknown[]) => void) {}
      observe(target: HTMLElement) {
        this.notify([{ target, isIntersecting: true, intersectionRect: { height: 20 } }]);
      }
      unobserve() {}
      disconnect() {}
    },
  });
  const reads: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    reads.push([url, JSON.parse(String(options.body))]);
    return Response.json({ ok: true });
  });
  const { useVisibleReceipts } = await import('../host/use-visible-receipts.js');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  let navigation!: ReturnType<typeof useCompanionNavigation>;
  function Chat({ conversationId }: { conversationId: string }) {
    navigation = useCompanionNavigation();
    const ref = useVisibleReceipts('account', !navigation.readsPaused, {
      kind: 'speak',
      conversationId,
    });
    return createElement('div', {
      key: conversationId,
      ref,
      'data-chat-message': conversationId + '-unread',
    });
  }
  function begin(deliveryId: string) {
    return navigation.beginNavigation({ identity: 'account', deliveryId });
  }
  await act(() => root.render(createElement(Chat, { conversationId: 'A' })));
  // A has a pending debounce. B's lookup fails and the original chat stays mounted.
  let first!: () => boolean;
  await act(() => {
    first = begin('first');
  });
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(250);
  assert.equal(first(), true);
  assert.deepEqual(reads, []);
  // Opening settings cancels the lookup. The covered chat must not be
  // reactivated, even when the overlay closes and the window gets focus.
  await act(() => navigation.finishNavigation('other'));
  assert.equal(first(), false);
  assert.equal(navigation.readsPaused, true);
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(500);
  assert.deepEqual(reads, []);
  let retry!: () => boolean;
  await act(() => {
    retry = begin('retry');
  });
  assert.equal(first(), false);
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(5000);
  assert.deepEqual(reads, []);
  assert.equal(retry(), true);
  await act(() => {
    navigation.finishNavigation('conversation');
    root.render(createElement(Chat, { conversationId: 'B' }));
  });
  assert.equal(navigation.companionDeliveryId, 'retry');
  t.mock.timers.tick(150);
  assert.deepEqual(reads, [
    ['/hh-api/v1/notifications/read', { conversationId: 'B', messageIds: ['B-unread'] }],
  ]);

  // A failed request must not lock out a later manual parent-chat selection
  // or the switch back to Main Chat after archiving a side chat.
  for (const id of ['parent', 'main']) {
    const deliveryId = 'failed-' + id;
    let failed!: () => boolean;
    await act(() => {
      failed = begin(deliveryId);
    });
    t.mock.timers.tick(500);
    await act(() => {
      navigation.finishNavigation('conversation');
      root.render(createElement(Chat, { conversationId: id }));
    });
    assert.equal(failed(), false);
    assert.equal(navigation.readsPaused, false);
    assert.equal(navigation.companionDeliveryId, deliveryId);
    t.mock.timers.tick(150);
    assert.deepEqual(reads.at(-1), [
      '/hh-api/v1/notifications/read',
      { conversationId: id, messageIds: [id + '-unread'] },
    ]);
  }
  assert.equal(reads.length, 3);
});

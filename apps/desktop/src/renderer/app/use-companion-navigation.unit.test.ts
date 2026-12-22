import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { rememberIdentity } from '../host/account-client.js';
import { createNavigationIntentGuard } from '../pages/chat/conversation-search.js';
import { useCompanionNavigation } from './use-companion-navigation.js';

for (const platform of ['Windows', 'macOS'] as const) {
  test(
    platform +
      ' focus cannot read the old chat during a delayed, failed or superseded pet navigation',
    async (t) => checkNavigation(t, await setupNavigation(t, platform)),
  );
  test(
    platform + ' the latest manual or pet selection wins regardless of lookup order',
    async (t) => checkLookupOrder(t, await setupNavigation(t, platform)),
  );
}

test('a sidechat editor covering the destination blocks reads until the last dialog closes', async (t) => {
  const fixture = await setupNavigation(t, 'Windows');
  const { renderChat, window, reads, begin } = fixture;
  // Linkedom only delivers subtree attribute records when childList is enabled.
  const prototype = window.MutationObserver.prototype;
  const observe = prototype.observe;
  t.mock.method(
    prototype,
    'observe',
    function (this: MutationObserver, target: Node, options: MutationObserverInit) {
      observe.call(this, target, { ...options, childList: true });
    },
  );
  await act(() => renderChat('old'));
  const editor = document.createElement('dialog');
  const confirm = document.createElement('dialog');
  document.body.append(editor, confirm);
  await act(async () => {
    editor.setAttribute('open', '');
    confirm.setAttribute('open', '');
  });
  await act(() => {
    begin('new');
  });
  await act(() => {
    fixture.navigation.finishNavigation('conversation');
    renderChat('new');
  });
  await act(async () => {
    confirm.removeAttribute('open');
  });
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(500);
  assert.equal(fixture.navigation.readsPaused, true);
  assert.deepEqual(reads, []);
  await act(async () => {
    editor.removeAttribute('open');
    editor.remove();
  });
  t.mock.timers.tick(150);
  assert.deepEqual(reads, [
    ['/v1/notifications/read', { conversationId: 'new', messageIds: ['new-unread'] }],
  ]);
});

test('a Windows pet popup takes priority over a still-focused WebView2', async (t) => {
  const fixture = await setupNavigation(t, 'Windows');
  const { renderChat, window, reads, begin } = fixture;
  const panel = (open: boolean) =>
    act(() => {
      window.dispatchEvent(new window.CustomEvent('hh-pet-panel', { detail: open }));
    });
  await act(() => renderChat('previous'));
  await panel(true);
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(500);
  assert.deepEqual(reads, []);
  await panel(false);
  t.mock.timers.tick(150);
  assert.equal(reads.splice(0).length, 1);

  await panel(true);
  await act(() => renderChat('behind'));
  await act(() => {
    begin('next');
  });
  await panel(false);
  t.mock.timers.tick(500);
  assert.deepEqual(reads, []);
  await act(() => {
    fixture.navigation.finishNavigation('conversation');
    renderChat('target');
  });
  t.mock.timers.tick(150);
  assert.deepEqual(reads, [
    ['/v1/notifications/read', { conversationId: 'target', messageIds: ['target-unread'] }],
  ]);
});

async function setupNavigation(t: TestContext, platform: 'Windows' | 'macOS') {
  const windows = platform === 'Windows';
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
  const reads: unknown[] = [];
  const acknowledgements: string[] = [];
  const native = {
    async postMessage(message: {
      method: string;
      path: string;
      body: unknown;
      deliveryId: string;
    }) {
      if (message.method === 'chatRequest') reads.push([message.path, message.body]);
      if (message.method === 'companionNavigationHandled')
        acknowledgements.push(message.deliveryId);
      return { ok: true };
    },
  };
  Object.assign(window, {
    __hhWindowsHost: windows,
    webkit: windows ? undefined : { messageHandlers: { hh: native } },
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
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/hh-api/v1/notifications/read');
    reads.push([url.slice('/hh-api'.length), JSON.parse(String(options.body))]);
    return Response.json({ ok: true });
  });
  const { useVisibleReceipts } = await import('../host/use-visible-receipts.js');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  const guard = createNavigationIntentGuard();
  let navigation!: ReturnType<typeof useCompanionNavigation>;
  function Chat({
    conversationId,
    settingsOpen = false,
  }: {
    conversationId: string;
    settingsOpen?: boolean;
  }) {
    navigation = useCompanionNavigation(settingsOpen, guard);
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
  const renderChat = (conversationId: string) =>
    root.render(createElement(Chat, { conversationId }));
  return {
    windows,
    reads,
    acknowledgements,
    guard,
    window,
    begin,
    renderChat,
    renderSettings: (settingsOpen: boolean, conversationId = 'covered') =>
      root.render(createElement(Chat, { conversationId, settingsOpen })),
    get navigation() {
      return navigation;
    },
  };
}
type Fixture = Awaited<ReturnType<typeof setupNavigation>>;

async function checkLookupOrder(t: TestContext, fixture: Fixture) {
  const { windows, reads, acknowledgements, guard, window, begin, renderChat } = fixture;
  const selected: string[] = [];
  function select(id: string) {
    selected.push(id);
    fixture.navigation.finishNavigation('conversation');
    renderChat(id);
  }
  const lookup = () => {
    let resolve!: (id: string) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<string>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    return { promise, resolve, reject };
  };
  for (const order of ['pet-first', 'manual-first', 'pet-failed'] as const) {
    const previous = 'A-' + order;
    const target = 'B-' + order;
    await act(() => renderChat(previous));
    const pet = lookup();
    const manual = lookup();
    let current!: () => boolean;
    await act(() => {
      current = begin(order);
    });
    const result = pet.promise.then(
      (id) => {
        if (current()) select(id);
      },
      () => {
        if (current()) fixture.navigation.finishNavigation('other');
      },
    );
    // The sidebar advances the same guard before it starts an uncached lookup.
    const opening = guard.openLatest(() => manual.promise, select);
    const finishManual = () =>
      act(async () => {
        manual.resolve(target);
        assert.equal(await opening, true);
      });
    if (order === 'manual-first') await finishManual();
    await act(async () => {
      if (order === 'pet-failed') pet.reject(new Error('not_found'));
      else pet.resolve(previous);
      await result;
    });
    if (order !== 'manual-first') {
      window.dispatchEvent(new Event('focus'));
      t.mock.timers.tick(500);
      assert.equal(fixture.navigation.readsPaused, true);
      assert.deepEqual(acknowledgements, []);
      assert.deepEqual(reads, []);
      await finishManual();
    }
    t.mock.timers.tick(150);
    assert.deepEqual(selected.splice(0), [target]);
    assert.deepEqual(reads.splice(0), [
      ['/v1/notifications/read', { conversationId: target, messageIds: [target + '-unread'] }],
    ]);
    assert.deepEqual(acknowledgements.splice(0), windows ? [] : [order]);
    assert.equal(fixture.navigation.companionDeliveryId, order);
  }
  // Returning via Sessions restores the previous target without a new lookup.
  // It supersedes a reminder both from another page and after leaving chat.
  for (const leave of [false, true]) {
    const id = leave ? 'via-todo' : 'via-sessions';
    const previous = 'restored-' + id;
    await act(() => renderChat(previous));
    let pending!: () => boolean;
    await act(() => {
      pending = begin(id);
    });
    if (leave) await act(() => fixture.navigation.finishNavigation('other'));
    t.mock.timers.tick(200);
    assert.deepEqual(reads, []);
    await act(() => select(previous));
    assert.equal(pending(), false);
    t.mock.timers.tick(150);
    assert.deepEqual(reads.splice(0), [
      ['/v1/notifications/read', { conversationId: previous, messageIds: [previous + '-unread'] }],
    ]);
    assert.deepEqual(acknowledgements.splice(0), windows ? [] : [id]);
    assert.deepEqual(selected.splice(0), [previous]);
  }
  let superseded!: () => boolean;
  await act(() => {
    superseded = begin('before-search');
  });
  const search = lookup();
  const failedSearch = guard.openLatest(() => search.promise, select);
  await act(async () => {
    search.reject(new Error('offline'));
    await assert.rejects(failedSearch, /offline/);
    fixture.navigation.finishNavigation('other');
  });
  assert.equal(superseded(), false);
  assert.equal(fixture.navigation.readsPaused, true);
  assert.deepEqual(acknowledgements.splice(0), windows ? [] : ['before-search']);
  const manual = lookup();
  const opening = guard.openLatest(() => manual.promise, select);
  await act(() => {
    const latest = begin('last-pet');
    assert.equal(latest(), true);
    select('newer-pet');
  });
  manual.resolve('obsolete-manual');
  assert.equal(await opening, false);
  assert.deepEqual(selected, ['newer-pet']);
}

async function checkNavigation(t: TestContext, fixture: Fixture) {
  const { windows, reads, acknowledgements, window, begin, renderChat, renderSettings } = fixture;
  // Manage Pets can open over an existing chat without a pending conversation lookup.
  await act(() => renderSettings(false));
  const settingsId = 'pet-settings';
  await act(() =>
    fixture.navigation.openSettings(settingsId, () => {
      fixture.navigation.finishNavigation('other');
      renderSettings(true);
    }),
  );
  assert.equal(fixture.navigation.companionDeliveryId, settingsId);
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(500);
  assert.equal(fixture.navigation.readsPaused, true);
  assert.deepEqual(reads, []);
  await act(() => renderSettings(false));
  assert.equal(fixture.navigation.companionDeliveryId, settingsId);
  t.mock.timers.tick(150);
  assert.deepEqual(reads.splice(0), [
    ['/v1/notifications/read', { conversationId: 'covered', messageIds: ['covered-unread'] }],
  ]);

  await act(() => renderChat('A'));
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
  await act(() => fixture.navigation.finishNavigation('other'));
  assert.equal(first(), false);
  assert.equal(fixture.navigation.readsPaused, true);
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
    fixture.navigation.finishNavigation('conversation');
    renderChat('B');
  });
  assert.equal(fixture.navigation.companionDeliveryId, 'retry');
  assert.deepEqual(acknowledgements, windows ? [] : ['first', 'retry']);
  t.mock.timers.tick(150);
  assert.deepEqual(reads, [
    ['/v1/notifications/read', { conversationId: 'B', messageIds: ['B-unread'] }],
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
    if (id === 'parent') {
      await act(() => fixture.navigation.finishNavigation('other'));
      assert.equal(fixture.navigation.readsPaused, true);
      t.mock.timers.tick(500);
    }
    await act(() => {
      fixture.navigation.finishNavigation('conversation');
      renderChat(id);
    });
    assert.equal(failed(), false);
    assert.equal(fixture.navigation.readsPaused, false);
    assert.equal(fixture.navigation.companionDeliveryId, deliveryId);
    t.mock.timers.tick(150);
    assert.deepEqual(reads.at(-1), [
      '/v1/notifications/read',
      { conversationId: id, messageIds: [id + '-unread'] },
    ]);
  }
  // A delayed report from the previous navigation cannot share the new
  // settings token, including after a conversation was already confirmed.
  await act(() =>
    fixture.navigation.openSettings('settings-after-main', () => {
      fixture.navigation.finishNavigation('other');
      renderSettings(true, 'main');
    }),
  );
  assert.equal(fixture.navigation.companionDeliveryId, 'settings-after-main');
  assert.equal(fixture.navigation.readsPaused, true);
  assert.equal(reads.length, 3);
  assert.deepEqual(
    acknowledgements,
    windows ? [] : ['first', 'retry', 'failed-parent', 'failed-main'],
  );
}

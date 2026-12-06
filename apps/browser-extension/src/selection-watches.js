import { bindingKey, keyFor, session, store } from './shared.js';
import { nativeClient, request } from './native.js';

// A conversation has at most one native watch, even when several pages have pending selections.
const groups = new Map();
function drop(group, port) {
  group.items.delete(port);
  if (group.items.size || groups.get(group.key) !== group) return;
  groups.delete(group.key);
  clearTimeout(group.timer);
  group.link?.close();
}
function sendState(group, port, item, state, shared = false) {
  if (item.state === state && item.shared === shared) return;
  item.state = state;
  item.shared = shared;
  try {
    port.postMessage({ state, shared });
  } catch {
    drop(group, port);
  } // Chrome can close a tab just before onDisconnect is delivered.
}
function watch(group) {
  clearTimeout(group.timer);
  group.link?.close();
  const link = nativeClient();
  group.link = link;
  const current = () => groups.get(group.key) === group && group.link === link;
  void link
    .request(
      'watch',
      group.binding,
      { destination: group.destination, selectionTurns: true },
      ({ turns }) => {
        if (!current()) return;
        group.delay = 500;
        for (const [port, item] of group.items) {
          const turn = turns.find(
            (t) => t.messageId === item.messageId || (item.runId && t.runId === item.runId),
          );
          const shared =
            !!turn?.runId &&
            [...group.items.values()].some(
              (other) => other.runId === turn.runId && other.messageId !== turn.messageId,
            );
          sendState(group, port, item, turn?.state ?? 'done', shared);
          if (!turn) drop(group, port);
        }
      },
    )
    .catch((e) => {
      if (!current()) return;
      const revoked = ['forbidden', 'unauthenticated', 'not_found', 'invalid_request'].includes(
        e.message,
      );
      for (const [port, item] of group.items) {
        sendState(group, port, item, revoked ? 'done' : 'offline');
        if (revoked) drop(group, port);
      }
      if (current()) {
        link.close();
        group.timer = setTimeout(() => watch(group), group.delay);
        group.delay = Math.min(group.delay * 2, 15000);
      }
    });
}

export function clearSelectionWatches() {
  for (const group of groups.values())
    for (const [port, item] of group.items) {
      sendState(group, port, item, 'done');
      drop(group, port);
    }
}

export function followSelection(port, id, assertSite) {
  const sender = port.sender;
  let group,
    closed = false;
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    closed = true;
    if (group) drop(group, port);
  });
  void (async () => {
    await assertSite(sender.url);
    const { binding } = await store.get('binding');
    if (!binding) throw Error('unpaired');
    const slot = 'send:' + bindingKey(binding) + ':' + id;
    const item = (await session.get(slot))[slot]?.selection;
    if (
      !item ||
      item.tabId !== sender.tab.id ||
      item.documentId !== sender.documentId ||
      item.url !== sender.url ||
      (await store.get('binding')).binding?.grant !== binding.grant
    )
      throw Error('changed');
    if (closed) return;
    const key = keyFor(binding, item.destination);
    group = groups.get(key) ?? {
      key,
      binding,
      destination: item.destination,
      items: new Map(),
      delay: 500,
    };
    groups.set(key, group);
    group.items.set(port, item);
    let stopping = false;
    port.onMessage.addListener(async (message) => {
      if (
        message?.action !== 'stop' ||
        closed ||
        stopping ||
        !group.items.has(port) ||
        !['working', 'waiting'].includes(item.state)
      )
        return;
      stopping = true;
      try {
        await assertSite(sender.url);
        if ((await store.get('binding')).binding?.grant !== binding.grant) throw Error('changed');
        const reply = await request('stopSelection', binding, { id });
        if (!closed && group.items.has(port)) {
          sendState(group, port, item, reply.state, item.shared);
          if (reply.state === 'done') drop(group, port);
        }
      } catch (e) {
        if (!closed && group.items.has(port)) {
          port.postMessage({ error: e.message });
          watch(group);
        }
      } finally {
        stopping = false;
      }
    });
    // A new selection may have been accepted after the previous watch's last update.
    watch(group);
  })().catch(() => {
    if (!closed) port.postMessage({ state: 'done' });
  });
}

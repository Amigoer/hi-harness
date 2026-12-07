import { bindingKey, keyFor, samePanelMessage, session, store } from './shared.js';
import { nativeClient } from './native.js';

const watches = new Map();
let bindingRevision = 0;

// Only the most recent desktop page (at most 60 messages) crosses this boundary.
function samePage(a, b) {
  return (
    a.hasEarlier === b.hasEarlier &&
    JSON.stringify(a.historyCursor) === JSON.stringify(b.historyCursor) &&
    JSON.stringify(a.sidechat) === JSON.stringify(b.sidechat) &&
    a.messages.length === b.messages.length &&
    a.messages.every((message, i) => samePanelMessage(message, b.messages[i]))
  );
}
function close(watch) {
  if (watches.get(watch.key) !== watch) return;
  watches.delete(watch.key);
  watch.members.clear();
  watch.snapshot = undefined;
  watch.link.close();
}
function drop(watch, port) {
  if (watch?.members.delete(port) && !watch.members.size) close(watch);
}
function send(watch, port, message) {
  try {
    port.postMessage({ ...message, generation: watch.members.get(port) });
  } catch {
    drop(watch, port);
  }
}
async function listen(watch, binding, dest) {
  try {
    await watch.link.request('watch', binding, { destination: dest }, (data) => {
      if (watches.get(watch.key) !== watch) return;
      const previous = watch.snapshot;
      watch.snapshot = data;
      const id = data.sidechat?.conversationId;
      if (id && previous?.sidechat?.conversationId !== id && dest.kind === 'temporary')
        void session.set({ ['sidechat-route:' + bindingKey(binding) + '/' + id]: dest.key });
      const unchanged = previous && samePage(previous, data);
      if (
        unchanged &&
        previous.progress?.messageId === data.progress?.messageId &&
        previous.progress?.state === data.progress?.state
      )
        return;
      const message = unchanged
        ? { type: 'progress', progress: data.progress }
        : { type: 'snapshot', data };
      for (const port of watch.members.keys()) send(watch, port, message);
    });
  } catch (e) {
    for (const port of watch.members.keys())
      send(watch, port, { type: 'offline', code: e.message });
  } finally {
    // An empty temporary chat is a one-shot snapshot. Its first send opens a fresh watch.
    close(watch);
  }
}
export function clearPanelWatches() {
  bindingRevision++;
  for (const watch of watches.values()) close(watch);
}
export function watchPanel(port, validDest) {
  let current,
    sequence = 0;
  port.onMessage.addListener(async (m) => {
    if (m.type !== 'watch' || !validDest(m.dest)) return;
    const request = ++sequence;
    let revision, binding;
    do {
      revision = bindingRevision;
      ({ binding } = await store.get('binding'));
      if (request !== sequence) return;
    } while (revision !== bindingRevision);
    if (!binding || bindingKey(binding) !== m.owner) {
      drop(current, port);
      current = undefined;
      return;
    }
    const key = keyFor(binding, m.dest);
    const joined = watches.get(key);
    if (current !== joined) drop(current, port);
    current = joined;
    if (current && current.grant !== binding.grant) {
      close(current);
      current = undefined;
    }
    if (current) {
      current.members.set(port, m.generation);
      if (current.snapshot) send(current, port, { type: 'snapshot', data: current.snapshot });
      return;
    }
    current = {
      key,
      grant: binding.grant,
      members: new Map([[port, m.generation]]),
      link: nativeClient(),
    };
    watches.set(key, current);
    void listen(current, binding, m.dest);
  });
  port.onDisconnect.addListener(() => {
    sequence++;
    drop(current, port);
  });
}

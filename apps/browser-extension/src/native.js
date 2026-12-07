const host = 'com.hiharness.browser';
const requestTimeout = 35000;
const idleTimeout = 12000;
let shared;

export function nativeClient() {
  let active,
    sequence = 0;
  const links = new Set();
  function drop(link) {
    if (!links.delete(link)) return;
    clearTimeout(link.idle);
    if (active === link) active = undefined;
    link.port.disconnect();
    for (const p of link.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('offline'));
    }
    link.pending.clear();
  }
  // A port closes once nothing waits on it: after an idle period while it is the current one,
  // at once when it stopped answering and was replaced.
  function settled(link) {
    if (link.pending.size) return;
    if (link !== active) return drop(link);
    link.idle = setTimeout(() => drop(link), idleTimeout);
  }
  function connect() {
    if (active) return active;
    const link = { port: chrome.runtime.connectNative(host), pending: new Map(), idle: undefined };
    links.add(link);
    active = link;
    link.port.onMessage.addListener((r) => {
      const p = link.pending.get(r.id);
      // Unknown IDs include requests that timed out and requests sent on another port.
      if (!p) return;
      clearTimeout(p.timer);
      if (r.update && r.ok) {
        if (!p.subscription) p.timer = setTimeout(p.unavailable, requestTimeout);
        p.update?.(r.data);
        return;
      }
      link.pending.delete(r.id);
      settled(link);
      if (r.ok) p.resolve(r.data);
      else p.reject(Error(r.code || 'offline'));
    });
    link.port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      drop(link);
    });
    return link;
  }
  function request(op, binding, data, update) {
    return new Promise((resolve, reject) => {
      const id = String(++sequence);
      let link;
      try {
        link = connect();
      } catch {
        return reject(Error('offline'));
      }
      clearTimeout(link.idle);
      // A timeout retires the port for new calls. Unrelated requests can still finish on it.
      function unavailable() {
        clearTimeout(entry.timer);
        link.pending.delete(id);
        if (active === link) active = undefined;
        reject(Error('offline'));
        settled(link);
      }
      const entry = {
        resolve,
        reject,
        update,
        subscription: op === 'watch' || op === 'stateChannel',
        unavailable,
        timer: setTimeout(unavailable, requestTimeout),
      };
      link.pending.set(id, entry);
      try {
        link.port.postMessage({
          id,
          op,
          ...(binding ? { instance: binding.instance, grant: binding.grant } : {}),
          data,
        });
      } catch {
        unavailable();
      }
    });
  }
  return {
    request,
    close() {
      for (const link of links) drop(link);
    },
  };
}
export const request = (...args) => (shared ??= nativeClient()).request(...args);

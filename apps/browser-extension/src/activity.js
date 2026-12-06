import { browserRecapMinutes } from '@hh/contracts/browser-activity';
import { activityUrl, rankedPages, blockedSite, addPageTime } from './index.ts';
import { store, session, bindingKey } from './shared.js';
const maxGap = 75000;
let chain = Promise.resolve();
export function activity(fn) {
  const next = chain.then(fn);
  chain = next.catch(() => {});
  return next;
}
async function focused(blockedSites) {
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
  if (
    !win.focused ||
    win.state === 'minimized' ||
    win.incognito ||
    (await chrome.idle.queryState(60)) !== 'active'
  )
    return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  const url = activityUrl(tab?.url);
  if (
    !url ||
    tab.incognito ||
    blockedSite(new URL(url).hostname, blockedSites) ||
    !(await chrome.permissions.contains({ origins: [new URL(url).origin + '/*'] }))
  )
    return null;
  return { tabId: tab.id, url, title: (tab.title || new URL(url).hostname).slice(0, 512) };
}
export async function observe(now = Date.now(), inputTab, options = {}) {
  const {
    recap,
    binding,
    recapMinutes,
    activityLog,
    blockedSites = [],
  } = await store.get(['recap', 'binding', 'recapMinutes', 'activityLog', 'blockedSites']);
  const owner = bindingKey(binding);
  if (!recap || !owner) return { pages: [] };
  const minutes = browserRecapMinutes.includes(recapMinutes)
    ? recapMinutes
    : browserRecapMinutes[0];
  const windowMs = minutes * 60000;
  const permitted = (p) => !blockedSite(new URL(p.url).hostname, blockedSites);
  let log = activityLog?.owner === owner ? activityLog : undefined;
  // Preserve the in-flight 30-minute window when upgrading from per-visit storage.
  if (log?.spans) {
    const totals = {};
    for (const span of log.spans) {
      if (permitted(span))
        addPageTime(
          totals,
          span,
          Math.min(span.end, log.next) - Math.max(span.start, log.next - 1800000),
        );
    }
    log = {
      owner,
      minutes: 30,
      next: log.next,
      totals,
      lastInput: log.inputs.at(-1),
      pending: log.pending,
    };
  }
  if (!log || log.minutes !== minutes || now < log.next - windowMs)
    log = {
      owner,
      minutes,
      next: now + windowMs,
      totals: {},
      pending: log?.pending,
      lastInput: log?.lastInput,
    };
  if (options.prune) {
    for (const row of Object.values(log.totals)) if (!permitted(row)) delete log.totals[row.url];
  }
  if (log.pending && log.pending.pages.some((p) => !permitted(p))) delete log.pending;
  const { activeSegment: previous } = await session.get('activeSegment');
  function credit(start, end) {
    if (
      previous?.owner === owner &&
      previous.page &&
      now >= previous.at &&
      now - previous.at <= maxGap &&
      permitted(previous.page)
    )
      addPageTime(log.totals, previous.page, end - Math.max(previous.at, start));
  }
  if (now >= log.next) {
    const end = log.next,
      start = end - windowMs;
    credit(start, end);
    if (now < end + windowMs && log.lastInput >= start && log.lastInput < end) {
      const pages = rankedPages(Object.values(log.totals));
      if (pages.length)
        log.pending = {
          id: crypto.randomUUID(),
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
          pages,
        };
    }
    log.next = end + (1 + Math.floor((now - end) / windowMs)) * windowMs;
    log.totals = {};
  }
  credit(log.next - windowMs, now);
  const page = await focused(blockedSites).catch(() => null);
  if (page && inputTab === page.tabId) log.lastInput = now;
  await session.set({ activeSegment: { owner, page, at: now } });
  if (log.pending) {
    const end = Date.parse(log.pending.end);
    const period = end - Date.parse(log.pending.start);
    if (now - end >= period || log.lastInput < now - period) delete log.pending;
  }
  await store.set({ activityLog: log });
  if (options.publish && log.pending) {
    try {
      await options.publish(binding, log.pending);
    } catch {
      return;
    }
    delete log.pending;
    await store.set({ activityLog: log });
  }
  if (options.preview)
    return {
      pages: log.lastInput >= log.next - windowMs ? rankedPages(Object.values(log.totals)) : [],
    };
}
export async function resetActivity() {
  await chrome.alarms.clear('hi-browsing');
  await store.remove('activityLog');
  await session.remove('activeSegment');
}
export async function startActivity() {
  if (!(await chrome.alarms.get('hi-browsing')))
    await chrome.alarms.create('hi-browsing', { periodInMinutes: 0.5 });
  await observe();
}

export const store = chrome.storage.local,
  session = chrome.storage.session;
export function language(pref) {
  return (pref || chrome.i18n.getUILanguage()).toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}
export const translate = (lang, key) =>
  __HI_MESSAGES__[language(lang)][key] || __HI_MESSAGES__.en[key] || key;
export function errorText(lang, code) {
  return translate(
    lang,
    {
      unauthenticated: 'signin',
      offline: 'offline',
      native_missing: 'unbound',
      too_large: 'invalid_request',
      connection_lost: 'offline',
    }[code] || (__HI_MESSAGES__.en[code] ? code : 'unavailable'),
  );
}
export const bindingKey = (b) => (b ? b.instance + '/' + b.scope : '');
export const keyFor = (b, d) =>
  bindingKey(b) +
  '/' +
  (d.kind === 'goal' ? 'goal/' + d.goalId : d.kind === 'temporary' ? 'temporary/' + d.key : 'main');
// Compare the fields the conversation UI renders or uses to reconcile optimistic messages.
export function samePanelMessage(a, b) {
  return (
    a === b ||
    (a.id === b.id &&
      a.role === b.role &&
      a.text === b.text &&
      a.createdAt === b.createdAt &&
      a.clientMessageId === b.clientMessageId &&
      a.truncated === b.truncated &&
      a.selection?.quote === b.selection?.quote &&
      a.selection?.title === b.selection?.title &&
      a.selection?.url === b.selection?.url &&
      a.images?.length === b.images?.length &&
      (!a.images ||
        a.images.every((image, i) => {
          const other = b.images[i];
          return (
            image.token === other.token && image.name === other.name && image.src === other.src
          );
        })))
  );
}
// Multiple tabs may submit passages to the same conversation while the desktop is offline.
export async function updateSelectionDraft(slot, id, entry) {
  await navigator.locks.request(slot, async () => {
    const items = (await session.get(slot))[slot] ?? [];
    const remaining = items.filter((item) => item.id !== id);
    if (entry) remaining.push(entry);
    if (remaining.length) await session.set({ [slot]: remaining });
    else await session.remove(slot);
  });
}
// A quote-only clip retains its document anchors, not the surrounding prose or page snapshot.
export function clipExcerpt({ url, title, quote, selectedAt, captureTime, locator }) {
  return {
    url,
    title,
    quote,
    selectedAt,
    captureTime,
    ...(locator
      ? { locator: { start: locator.start, end: locator.end, prefix: '', suffix: '', heading: '' } }
      : {}),
  };
}
export function pageUrl(value) {
  try {
    const u = new URL(value);
    if (u.username || u.password) return null;
    if (u.protocol === 'file:')
      return !u.host && !u.pathname.startsWith('//') && !u.pathname.endsWith('/') ? u : null;
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u;
  } catch {
    return null;
  }
}
export function webUrl(value) {
  const url = pageUrl(value);
  return url?.protocol === 'file:' ? null : url;
}
export async function call(op, data) {
  const res = await chrome.runtime.sendMessage({ op, data });
  if (!res?.ok) throw Error(res?.code || 'offline');
  return res.data;
}
export const main = { kind: 'main' };
export function labelSend(button, label, showText) {
  button.ariaLabel = button.title = label;
  button.classList.toggle('labeled', showText);
  button.querySelector('.action-label').textContent = label;
}
export function labelPage(lang) {
  document.documentElement.lang = language(lang);
  for (const el of document.querySelectorAll('[data-i18n]'))
    el.textContent = translate(lang, el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-placeholder]'))
    el.placeholder = translate(lang, el.dataset.placeholder);
  for (const el of document.querySelectorAll('[data-label]')) {
    const label = translate(lang, el.dataset.label);
    el.setAttribute('aria-label', label);
    el.title = label;
  }
}
export function choices(
  select,
  goals,
  dest,
  lang,
  temporary = dest.kind === 'temporary' ? dest : undefined,
) {
  select.replaceChildren();
  if (temporary) select.add(new Option(translate(lang, 'temporary'), 'temporary:' + temporary.key));
  select.add(new Option(translate(lang, 'main'), 'main'));
  if (goals.length) {
    const group = document.createElement('optgroup');
    group.label = translate(lang, 'goals');
    for (const g of goals) group.append(new Option(g.title, 'goal:' + g.id));
    select.append(group);
  }
  if (temporary) select.add(new Option(translate(lang, 'newSidechat'), 'new:' + temporary.key));
  select.value =
    dest.kind === 'goal'
      ? 'goal:' + dest.goalId
      : dest.kind === 'temporary'
        ? 'temporary:' + dest.key
        : 'main';
  if (!select.value) {
    const missing = new Option(translate(lang, 'not_found'), 'missing', true, true);
    missing.disabled = true;
    select.add(missing);
  }
}
export function selected(value) {
  if (value === 'main') return main;
  if (value.startsWith('temporary:')) return { kind: 'temporary', key: value.slice(10) };
  if (value.startsWith('new:')) return { kind: 'new', key: value.slice(4) };
  return { kind: 'goal', goalId: value.slice(5) };
}

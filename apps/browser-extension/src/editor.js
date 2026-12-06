import {
  bindingKey,
  choices,
  selected,
  session,
  translate,
  errorText,
  keyFor,
  labelSend,
} from './shared.js';
import { commandMenu, commandDestination, mainCommand } from './commands.js';
import { renderTaskReceipt } from './task-receipt.js';
const el = (id) => document.getElementById(id);
window.addEventListener('message', function connect(e) {
  if (
    e.source !== parent ||
    !location.hash ||
    e.data?.key !== location.hash.slice(1) ||
    e.ports.length !== 1
  )
    return;
  window.removeEventListener('message', connect);
  const port = e.ports[0],
    { prefs, quote, focus, save } = e.data;
  function fitViewport(height) {
    if (height > 0) document.documentElement.style.setProperty('--page-height', height + 'px');
  }
  fitViewport(e.data.viewportHeight);
  const t = (k) => translate(prefs.lang, k),
    input = el('input');
  el('close').onclick = () => port.postMessage({ op: 'close' });
  const excerpt = el('excerpt'),
    toggle = el('toggleExcerpt');
  excerpt.textContent = quote;
  let requestedGoals = false,
    goalCursor;
  function excerptLabel() {
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.textContent = t(expanded ? 'collapseQuote' : 'expandQuote');
    toggle.hidden = !expanded && excerpt.scrollHeight <= excerpt.clientHeight + 1;
  }
  toggle.onclick = () => {
    const expanded = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(expanded));
    excerpt.classList.toggle('expanded', expanded);
    excerptLabel();
  };
  new ResizeObserver(excerptLabel).observe(excerpt);
  const dest = el('destination');
  let receipt = e.data.receipt;
  const receiptBox = el('taskReceipt');
  function paintReceipt() {
    receiptBox.hidden = !receipt;
    if (!receipt) return;
    receiptBox.querySelector('summary').textContent = t('task_' + receipt.state);
    renderTaskReceipt(receiptBox.querySelector('.task-receipt'), receipt, t);
    el('receiptChat').textContent = t('continueMain');
  }
  el('receiptChat').onclick = async () => {
    try {
      await chrome.sidePanel.open({ windowId: prefs.windowId });
      port.postMessage({ op: 'followTask' });
    } catch {
      result = { error: 'panelUnavailable' };
      showResult();
    }
  };
  if (e.data.receiptOnly) {
    input.hidden = document.querySelector('footer').hidden = true;
    receiptBox.open = true;
  }
  function labels() {
    document.documentElement.lang = prefs.lang;
    document.querySelector('main').ariaLabel = t('floatName');
    el('close').ariaLabel = el('close').title = t('close');
    input.placeholder = t(kind === 'send' ? 'shortcutHint' : kind + 'Hint');
    input.ariaLabel = t('askSelection');
    el('options').ariaLabel = el('options').title = t('commands');
    dest.ariaLabel = t('destination');
    dest.hidden = mainCommand(kind);
    el('taskTarget').hidden = !dest.hidden;
    el('taskTarget').textContent = t('sendToMain');
    if (kind === 'send') {
      choices(dest, prefs.goals, prefs.dest, prefs.lang, prefs.temporary);
      if (goalCursor) dest.add(new Option(t('moreGoals'), 'more-goals'));
    } else if (!dest.hidden) {
      dest.replaceChildren(
        new Option(t('sendToSide'), 'temporary'),
        new Option(t('sendToMain'), 'main'),
      );
      dest.value = commandDestination(kind, prefs.dest, prefs.temporary, choice).kind;
    }
    dest.title = dest.selectedOptions[0]?.textContent ?? '';
    excerptLabel();
    paintReceipt();
  }
  let kind = save ? 'remember' : 'send',
    pending = false,
    choosing = false,
    retry,
    result,
    choice;
  function buttons() {
    const action = retry && !pending ? 'retry' : kind;
    labelSend(el('send'), t(action), action !== 'send');
    el('send').disabled = choosing || pending || (!retry && kind === 'send' && !input.value.trim());
    el('options').disabled = choosing || pending || !!retry;
    input.disabled = pending || !!retry;
    dest.disabled = !prefs.binding || choosing || pending || !!retry;
  }
  function submit(command) {
    if (pending || choosing) return;
    const note = input.value.trim();
    if (!retry && command === 'send' && !note) return;
    // Older page scripts route the bare strings "todo" and "remember" to retired operations.
    // Their ordinary send path forwards a command descriptor and the original quote unchanged.
    const legacyPage = !e.data.messageCommands;
    const destination = commandDestination(command, prefs.dest, prefs.temporary, choice);
    // An existing tab can keep its content script while loading the new editor.
    const op = retry ?? {
      op: 'submit',
      id: crypto.randomUUID(),
      from: prefs.dest,
      command:
        (legacyPage || prefs.binding) && command !== 'send'
          ? { id: command, language: prefs.lang, label: t(command) }
          : command,
      text: note,
      note,
      dest: destination,
      ...(legacyPage ? { destination } : {}),
    };
    retry = op;
    pending = true;
    buttons();
    if (chrome.sidePanel?.open && prefs.windowId !== undefined)
      chrome.sidePanel.open({ windowId: prefs.windowId }).then(
        () => port.postMessage({ ...op, panelOpened: true }),
        () => port.postMessage(op),
      );
    else port.postMessage(op);
  }
  const menu = commandMenu(input, el('commands'), el('options'), t, (command, note) => {
    if (retry || pending) return;
    kind = command;
    input.value = note;
    choice = undefined;
    labels();
    buttons();
    input.focus();
  });
  el('options').onclick = menu.toggle;
  el('send').onclick = () => {
    if (!menu.pick()) submit(kind);
  };
  input.oninput = buttons;
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!el('send').disabled) submit(kind);
    } else if (e.key === 'Escape' && kind !== 'send' && !pending && !retry) {
      kind = 'send';
      labels();
      buttons();
    } else if (e.key === 'Escape') port.postMessage({ op: 'close' });
  };
  dest.onfocus = () => {
    if (kind === 'send' && !requestedGoals && prefs.binding) {
      requestedGoals = true;
      port.postMessage({ op: 'goals' });
    }
  };
  dest.onchange = () => {
    if (kind !== 'send') {
      choice = dest.value;
      return;
    }
    if (dest.value === 'more-goals') {
      labels();
      port.postMessage({ op: 'goals', cursor: goalCursor });
      return;
    }
    choosing = true;
    buttons();
    port.postMessage({ op: 'choose', dest: selected(dest.value) });
  };
  chrome.runtime.onMessage.addListener((m, sender) => {
    if (m.type === 'browserTargetChanged' && sender.id === chrome.runtime.id && !sender.tab)
      port.postMessage({ op: 'readRoute' });
  });
  function showResult() {
    if (!result) return;
    const status = el('status');
    status.textContent = result.error
      ? errorText(prefs.lang, result.error)
      : t(result.done === 'temporary' ? 'sentToSide' : 'sentToMain');
    status.hidden = false;
  }
  port.onmessage = async ({ data }) => {
    if (data.viewportHeight) return fitViewport(data.viewportHeight);
    if (data.receipt) {
      receipt = data.receipt;
      paintReceipt();
      if (data.expand) receiptBox.open = true;
    } else if (data.lang) {
      prefs.lang = data.lang;
      labels();
      menu.relabel();
      buttons();
      showResult();
    } else if (data.goalPage) {
      prefs.goals = data.goalPage.goals;
      goalCursor = data.goalPage.nextCursor;
      labels();
    } else if (data.route) {
      if (!data.chosen && choosing) return;
      Object.assign(prefs, data.route);
      labels();
      choosing = false;
      buttons();
    } else if (data.error === 'selectionDraftSaved') {
      result = { error: data.error };
      showResult();
      input.readOnly = true;
      document.querySelector('footer').hidden = true;
    } else if (data.error) {
      if (result?.done) return;
      if (choosing) {
        choices(dest, prefs.goals, prefs.dest, prefs.lang, prefs.temporary);
        choosing = false;
      }
      pending = false;
      result = data;
      showResult();
      buttons();
    } else if (data.done) {
      result = { done: data.done };
      showResult();
      input.hidden = document.querySelector('footer').hidden = el('commands').hidden = true;
      // An older worker can acknowledge the send before this frame hears about a manual switch.
      const binding = prefs.binding;
      if (!retry || !binding) return;
      const from = keyFor(binding, retry.from);
      if (from === keyFor(binding, prefs.dest) && from !== keyFor(binding, retry.dest)) {
        const slot = 'browser-target:' + bindingKey(binding);
        try {
          const saved = (await session.get(slot))[slot];
          if (saved && keyFor(binding, saved.dest) === from)
            port.postMessage({ op: 'choose', dest: retry.dest, from: retry.from });
        } catch {
          console.warn('Could not show the accepted selection in the side panel.');
        }
      }
    }
  };
  new ResizeObserver(() =>
    port.postMessage({
      op: 'resize',
      height: document.querySelector('main').getBoundingClientRect().height,
    }),
  ).observe(document.querySelector('main'));
  document.querySelector('main').onpointerdown = (e) => {
    if (
      e.button !== 0 ||
      e.target.closest('button, select, textarea, blockquote, details, [role="listbox"], #status')
    )
      return;
    const h = e.currentTarget;
    h.setPointerCapture(e.pointerId);
    port.postMessage({ op: 'dragStart' });
    const x = e.screenX,
      y = e.screenY;
    h.onpointermove = (m) => port.postMessage({ op: 'drag', x: m.screenX - x, y: m.screenY - y });
    h.onpointerup = h.onpointercancel = () => {
      h.onpointermove = null;
    };
  };
  labels();
  buttons();
  if (focus) input.focus({ preventScroll: true });
});

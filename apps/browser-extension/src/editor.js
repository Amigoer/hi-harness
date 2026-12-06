import { choices, selected, translate, errorText, labelSend, main } from './shared.js';
import { commandMenu, commandRequest } from './commands.js';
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
    dest.hidden = kind === 'todo';
    el('taskTarget').hidden = !dest.hidden;
    el('taskTarget').textContent = t('main');
    const saving = kind === 'remember';
    choices(
      dest,
      prefs.goals,
      saving && prefs.dest.kind === 'temporary' ? main : prefs.dest,
      prefs.lang,
      saving ? null : prefs.temporary,
    );
    if (goalCursor) dest.add(new Option(t('moreGoals'), 'more-goals'));
    dest.title = dest.selectedOptions[0]?.textContent ?? '';
    excerptLabel();
    paintReceipt();
  }
  let kind = save ? 'remember' : 'send',
    pending = false,
    choosing = false,
    retry,
    result,
    quoteOnly = false;
  function buttons() {
    const action = quoteOnly
      ? 'only'
      : retry && !pending
        ? 'retry'
        : kind === 'todo'
          ? 'confirmTodo'
          : kind;
    labelSend(el('send'), t(action), action !== 'send');
    el('send').disabled = choosing || pending || (!retry && kind === 'send' && !input.value.trim());
    el('options').disabled = choosing || pending || !!retry;
    input.disabled = pending || !!retry;
    dest.disabled = !prefs.binding || choosing || pending || !!retry;
  }
  function submit(command) {
    if (pending || choosing) return;
    const note = input.value.trim();
    const text = commandRequest(command, note, t);
    if (!retry && command === 'send' && !text) return;
    const op = retry ?? {
      op: 'submit',
      id: crypto.randomUUID(),
      command,
      text,
      note,
      dest: command === 'todo' ? main : selected(dest.value),
      scope: quoteOnly ? 'quote' : 'full',
    };
    retry = op;
    pending = true;
    buttons();
    if (
      chrome.sidePanel?.open &&
      prefs.windowId !== undefined &&
      (command === 'send' || ['translate', 'polish', 'explain'].includes(command) || !prefs.binding)
    )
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
    quoteOnly = false;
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
    if (!requestedGoals && prefs.binding) {
      requestedGoals = true;
      port.postMessage({ op: 'goals' });
    }
  };
  dest.onchange = () => {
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
      : result.done === 'todo'
        ? t('taskSaved')
        : t('queued') + ' · ' + (result.goalTitle ?? t('main'));
    status.hidden = false;
  }
  port.onmessage = ({ data }) => {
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
      if (choosing) {
        choices(dest, prefs.goals, prefs.dest, prefs.lang, prefs.temporary);
        choosing = false;
      }
      pending = false;
      if (data.error === 'captureFailed' && retry?.command === 'remember') {
        retry = undefined;
        quoteOnly = true;
        kind = 'remember';
      }
      result = data;
      showResult();
      buttons();
    } else if (data.done) {
      const target = retry.dest;
      result = {
        done: data.done,
        goalTitle:
          target.kind === 'goal'
            ? (prefs.goals.find((g) => g.id === target.goalId)?.title ?? target.goalId)
            : undefined,
      };
      showResult();
      input.hidden = document.querySelector('footer').hidden = el('commands').hidden = true;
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

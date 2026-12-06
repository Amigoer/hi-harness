import { call, translate, bindingKey } from './shared.js';
import { readPublicSelection, selectionLocator } from './page-context.js';
import { locate, selectionMarks } from './selection-marks.js';
import floatingStyles from './floating.css';
if (!globalThis.hiHarnessSelection) {
  globalThis.hiHarnessSelection = true;
  install();
} else {
  document.dispatchEvent(new Event('hh-recheck-site'));
}
function selectionEndRect(range) {
  let node = range.endContainer;
  let offset = range.endOffset;
  // At an element boundary, offset counts children. Start just before that boundary.
  if (node.nodeType === Node.ELEMENT_NODE && offset > 0) {
    node = node.childNodes[offset - 1];
    while (node.lastChild) node = node.lastChild;
    offset = node.length;
  }
  const text = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  text.currentNode = node;
  const caret = range.cloneRange();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE && offset > 0) {
      if (!range.intersectsNode(node)) break;
      const start = node === range.startContainer ? range.startOffset : 0;
      while (offset > start && /\s/u.test(node.data[offset - 1])) offset--;
      if (offset > start) {
        caret.setEnd(node, offset);
        caret.collapse(false);
        const [rect] = caret.getClientRects();
        if (rect?.height) return rect;
      }
    }
    node = text.previousNode();
    offset = node?.length;
  }
}
function install() {
  let siteEnabled = false,
    selectionMode = 'off',
    host,
    shadow,
    card,
    selectedPassage,
    selectedRange,
    taskReceipt,
    settings,
    rect,
    sequence = 0,
    framePort,
    stage = 'dot',
    lastInput = 0,
    offset,
    pending = false;
  let uiLanguage;
  const t = (k) => translate(uiLanguage ?? settings?.lang, k);
  const marks = selectionMarks(t);
  function remove() {
    host?.remove();
    host = null;
    shadow = null;
    framePort?.close();
    framePort = undefined;
    sequence++;
  }
  function node(tag, text) {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function btn(text, fn, label = text) {
    const b = node('button', text);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.onclick = (e) => {
      if (e.isTrusted) void fn();
    };
    return b;
  }
  function place() {
    if (!card || !host || !rect) return;
    // The entrance animation moves the surface. Anchor to its final layout box.
    const width = card.offsetWidth,
      height = card.offsetHeight;
    const anchor = stage === 'dot' ? (selectionEndRect(selectedRange) ?? rect) : rect;
    const x = offset?.x ?? (stage === 'dot' ? anchor.right - 2 : anchor.right - width * 0.72);
    const above =
      stage === 'dot' || stage === 'bar'
        ? anchor.bottom + height + 6 > innerHeight - 6
        : anchor.top > innerHeight - anchor.bottom;
    card.toggleAttribute('data-above', above);
    const y = offset?.y ?? (above ? anchor.top - height - 4 : anchor.bottom + 4);
    host.style.setProperty(
      'left',
      Math.max(4, Math.min(x, innerWidth - width - 6)) + 'px',
      'important',
    );
    host.style.setProperty(
      'top',
      Math.max(4, Math.min(y, innerHeight - height - 6)) + 'px',
      'important',
    );
  }
  function mount() {
    host = node('div');
    host.dataset.hhBrowser = '';
    host.style.cssText =
      'all:initial!important;position:fixed!important;z-index:2147483647!important;display:block!important;inset:auto!important;';
    shadow = host.attachShadow({ mode: 'closed' });
    const style = node('style');
    style.textContent = __HI_SURFACES__ + floatingStyles;
    card = node('section');
    shadow.append(style, card);
    document.documentElement.append(host);
  }
  async function openSelection(next) {
    const attempt = ++sequence;
    show('checking');
    let current;
    try {
      current = await call('prefs', { checkDesktop: true });
    } catch (error) {
      if (attempt !== sequence) return;
      if (['privateSite', 'fileAccessNeeded', 'siteBlocked', 'forbidden'].includes(error.message))
        remove();
      else show('connection');
      return;
    }
    if (attempt !== sequence || !host) return;
    settings = current;
    if (
      current.desktopConnected &&
      !selectedPassage.locator &&
      selectedRange?.commonAncestorContainer.isConnected &&
      location.href === selectedPassage.url &&
      selectedRange.toString().trim() === selectedPassage.quote
    ) {
      selectedPassage.locator = selectionLocator(selectedRange);
    }
    show(current.desktopConnected ? next : 'connection', true);
  }
  function show(next, focus = false) {
    if (!host) return;
    stage = next;
    card.replaceChildren();
    card.className =
      stage === 'dot' ? 'dot' : ['bar', 'taskNotice'].includes(stage) ? 'toolbar' : 'window';
    if (stage === 'connection' || stage === 'checking') {
      card.className = 'window connection-notice';
      const message = node(
        'strong',
        t(stage === 'checking' ? 'selectionConnecting' : 'selectionDisconnected'),
      );
      message.setAttribute('role', 'status');
      card.append(message, btn('×', remove, t('close')));
      if (stage === 'connection') {
        const help = node(
          'p',
          t(settings?.binding ? 'selectionReconnectHelp' : 'selectionConnectHelp'),
        );
        const open = btn(
          t(settings?.binding ? 'openConnectionSettings' : 'connectDesktop'),
          async () => {
            try {
              await call('openConnectionPanel');
              if (card.contains(open)) remove();
            } catch {
              help.textContent = t('panelUnavailable');
              place();
            }
          },
        );
        open.className = 'open-panel';
        card.append(help, open);
        if (focus) open.focus({ preventScroll: true });
      }
      place();
      return;
    }
    if (stage === 'taskNotice') {
      card.append(
        btn(t('task_' + taskReceipt.state), () => show('receipt', true)),
        btn('×', remove, t('close')),
      );
      place();
      return;
    }
    if (stage === 'dot') {
      card.append(btn('', () => openSelection('window'), t('openPanel')));
      place();
      return;
    }
    if (stage === 'bar') {
      card.append(
        btn(t('chat'), () => openSelection('window')),
        btn(t('remember'), () => openSelection('save')),
      );
      place();
      return;
    }
    const iframe = node('iframe'),
      key = crypto.randomUUID(),
      surface = host;
    iframe.title = t('floatName');
    iframe.className = 'editor-frame';
    const origin = chrome.runtime.getURL('').slice(0, -1);
    iframe.src = chrome.runtime.getURL('editor.html') + '#' + key;
    framePort?.close();
    const channel = new MessageChannel();
    framePort = channel.port1;
    let drag;
    iframe.onload = async () => {
      let current;
      try {
        current = await call('prefs');
      } catch {
        if (host === surface) remove();
        return;
      }
      if (host !== surface) return;
      if (
        next !== 'receipt' &&
        (!current.binding || bindingKey(current.binding) !== bindingKey(settings.binding))
      ) {
        void openSelection(next);
        return;
      }
      settings = current;
      iframe.contentWindow.postMessage(
        {
          key,
          prefs: settings,
          quote: selectedPassage.quote,
          focus,
          save: next === 'save',
          receiptOnly: next === 'receipt',
          receipt: taskReceipt,
        },
        origin,
        [channel.port2],
      );
      if (settings.binding && !taskReceipt) {
        const receipt = await call('taskReceipt', {
          owner: bindingKey(settings.binding),
          passage: selectedPassage,
        }).catch(() => null);
        if (receipt && host === surface && framePort === channel.port1) {
          taskReceipt = receipt;
          framePort.postMessage({ receipt });
        }
      }
    };
    channel.port1.onmessage = async ({ data }) => {
      if (host !== surface) return;
      if (data.op === 'resize') {
        iframe.style.height = Math.min(Math.ceil(data.height), innerHeight - 12) + 'px';
        place();
        return;
      }
      if (data.op === 'close') {
        remove();
        return;
      }
      if (data.op === 'dragStart') {
        drag = host.getBoundingClientRect();
        return;
      }
      if (data.op === 'drag' && drag) {
        offset = { x: drag.left + data.x, y: drag.top + data.y };
        place();
        return;
      }
      try {
        if (data.op === 'followTask' && taskReceipt) {
          await call('followTask', { id: taskReceipt.id, owner: bindingKey(settings.binding) });
          return;
        }
        if (data.op === 'goals' && settings.binding) {
          const page = await call('goals', {
            owner: bindingKey(settings.binding),
            cursor: data.cursor,
          });
          if (host === surface) channel.port1.postMessage({ goalPage: page });
          return;
        }
        if (data.op === 'choose' || data.op === 'readRoute') {
          const result =
            data.op === 'choose'
              ? await call('choose', { dest: data.dest, owner: bindingKey(settings.binding) })
              : await call('prefs');
          if (host !== surface) return;
          if (
            data.op === 'readRoute' &&
            bindingKey(result.binding) !== bindingKey(settings.binding)
          ) {
            remove();
            return;
          }
          const route = { dest: result.dest, temporary: result.temporary };
          Object.assign(settings, route);
          channel.port1.postMessage({ route, chosen: data.op === 'choose' });
          return;
        }
        if (data.op !== 'submit' || pending) return;
        pending = true;
        const clip = data.command === 'remember',
          todo = data.command === 'todo';
        if (!settings.binding) {
          await call('pairUI', {
            passage: selectedPassage,
            dest: data.dest,
            action: todo ? 'todo' : clip ? 'remember' : 'chat',
            text: data.note ?? data.text,
            command: data.command,
            panelOpened: data.panelOpened,
          });
        } else if (clip || todo) {
          await call(clip ? 'remember' : 'todo', {
            owner: bindingKey(settings.binding),
            id: data.id,
            dest: data.dest,
            passage: selectedPassage,
            note: data.text,
            scope: data.scope,
          });
          if (todo && host === surface) {
            const receipt = await call('taskReceipt', {
              owner: bindingKey(settings.binding),
              id: data.id,
            }).catch(() => null);
            if (receipt && host === surface) {
              taskReceipt = receipt;
              channel.port1.postMessage({ receipt, expand: true });
            }
          }
        } else {
          await call('sendSelection', {
            note: data.note,
            owner: bindingKey(settings.binding),
            payload: {
              id: data.id,
              destination: data.dest,
              text: data.text,
              command: data.command,
              passage: selectedPassage,
            },
          });
        }
        if (host !== surface) return;
        if (settings.binding && (clip || todo)) channel.port1.postMessage({ done: data.command });
        else remove();
      } catch (e) {
        if (host === surface) channel.port1.postMessage({ error: e.message || 'offline' });
      } finally {
        if (host === surface) pending = false;
      }
    };
    card.append(iframe);
    // Keep site shortcuts out of the interval before the embedded textarea finishes loading.
    if (focus) iframe.focus({ preventScroll: true });
    place();
  }
  function readSelection() {
    if (!siteEnabled || selectionMode === 'off') return;
    const selected = readPublicSelection();
    if (!selected) {
      remove();
      return;
    }
    const { range, quote } = selected;
    const r = range.getBoundingClientRect();
    if (!r.width && !r.height) return;
    remove();
    const selectedAt = new Date().toISOString();
    const passage = {
      url: location.href,
      title: document.title.slice(0, 1000),
      quote,
      selectedAt,
      captureTime: selectedAt,
    };
    selectedPassage = passage;
    taskReceipt = undefined;
    selectedRange = range.cloneRange();
    rect = r;
    pending = false;
    offset = null;
    mount();
    show(selectionMode);
  }
  document.addEventListener(
    'pointerup',
    (e) => {
      if (
        siteEnabled &&
        selectionMode !== 'off' &&
        e.isTrusted &&
        e.target !== host &&
        !e.target?.hasAttribute?.('data-hh-progress') &&
        e.button === 0
      )
        setTimeout(readSelection, 0);
    },
    true,
  );
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.isTrusted && e.shiftKey && e.key.startsWith('Arrow')) void readSelection();
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && host && !e.target?.hasAttribute?.('data-hh-progress')) {
        remove();
        return;
      }
    },
    true,
  );
  window.addEventListener(
    'scroll',
    () => {
      if (host && ['dot', 'bar', 'taskNotice'].includes(stage)) remove();
    },
    { capture: true, passive: true },
  );
  window.addEventListener('resize', place);
  const authorized = new Set(['pointerdown', 'keydown', 'wheel', 'touchstart']);
  function input(e) {
    if (
      !e.isTrusted ||
      !authorized.has(e.type) ||
      document.visibilityState !== 'visible' ||
      Date.now() - lastInput < 5000
    )
      return;
    lastInput = Date.now();
    void call('input').catch(() => {});
  }
  function arm(on) {
    for (const event of authorized) {
      if (on) document.addEventListener(event, input, { capture: true, passive: true });
      else document.removeEventListener(event, input, true);
    }
  }
  function applyLanguage(lang) {
    if (uiLanguage === lang) return;
    uiLanguage = lang;
    marks.relabel();
    if (!host) return;
    if (settings) settings.lang = lang;
    if (framePort) {
      card.querySelector('iframe').title = t('floatName');
      framePort.postMessage({ lang });
    } else show(stage);
  }
  function setSelectionMode(mode) {
    if (selectionMode === mode) return;
    selectionMode = mode;
    if (host && (stage === 'bar' || stage === 'dot')) {
      if (mode === 'off') remove();
      else show(mode);
    }
  }
  async function recheck() {
    try {
      const p = await call('selectionPrefs');
      setSelectionMode(p.mode);
      siteEnabled = true;
      applyLanguage(p.lang);
      arm(p.recap);
    } catch {
      siteEnabled = false;
      marks.clear();
      arm(false);
      remove();
    }
    return { enabled: siteEnabled };
  }
  window.addEventListener('languagechange', () => void recheck());
  document.addEventListener('hh-recheck-site', () => void recheck());
  void recheck();
  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (
      m.type === 'taskChanged' &&
      _sender.id === chrome.runtime.id &&
      !_sender.tab &&
      siteEnabled &&
      !document.hidden &&
      m.url === location.href
    ) {
      void (async () => {
        const receipt = await call('taskReceipt', { owner: m.owner, id: m.id });
        if (!receipt || receipt.source.url !== location.href || document.hidden) return;
        if (host && taskReceipt?.id === m.id && framePort) {
          taskReceipt = receipt;
          framePort.postMessage({ receipt, expand: true });
          return document.hasFocus();
        }
        if (host || !document.hasFocus()) return;
        const ref = receipt.source,
          range = locate({ locator: ref.location, quote: ref.quote });
        if (!range) return;
        const bounds = range.getBoundingClientRect();
        if (bounds.bottom < 0 || bounds.top > innerHeight || !bounds.width) return;
        const current = await call('prefs');
        if (
          host ||
          !siteEnabled ||
          !range.commonAncestorContainer.isConnected ||
          location.href !== ref.url ||
          bindingKey(current.binding) !== m.owner ||
          current.mode === 'off'
        )
          return;
        settings = current;
        rect = bounds;
        offset = undefined;
        taskReceipt = receipt;
        selectedRange = range;
        selectedPassage = { ...ref, locator: ref.location, captureTime: ref.selectedAt };
        mount();
        show('taskNotice');
        return true;
      })().then(
        (shown) => reply(shown === true),
        () => reply(false),
      );
      return true;
    }
    if (
      m.type === 'selectionAccepted' &&
      siteEnabled &&
      _sender.id === chrome.runtime.id &&
      !_sender.tab
    ) {
      // A fresh selection of the same words elsewhere must not replace the submitted range.
      marks.accept(m, selectedPassage?.selectedAt === m.selectedAt ? selectedRange : undefined);
    }
    if (m.type === 'selectionMode') setSelectionMode(m.mode);
    if (m.type === 'uiLanguage') applyLanguage(m.lang);
    if (m.type === 'recapChanged') arm(siteEnabled && m.on);
    if (m.type === 'permissionsChanged') {
      void recheck().then(reply);
      return true;
    }
  });
}

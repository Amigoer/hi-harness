// Runs in Chrome's isolated world. Only the extension owns these nodes and block handles.
export function readingPreview(request, url, owner, restoreLabel) {
  if (location.href !== url || document.hidden) return { status: 'page_changed' };
  const slot = 'hiHarnessReadingPreview';
  let view = globalThis[slot];
  function clear() {
    if (view) for (const { host } of view.nodes.values()) host.remove();
    view?.events.abort();
    if (globalThis[slot] === view) delete globalThis[slot];
  }
  if (view && (view.url !== url || view.owner !== owner)) {
    clear();
    view = undefined;
  }
  if (request.operation === 'restore') {
    clear();
    return { status: 'restored' };
  }
  const protectedElements =
    'form, input, textarea, select, button, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [data-hh-browser], [data-hh-progress]';
  const hidden = '[hidden], [aria-hidden="true"]';
  const excluded = protectedElements + ', ' + hidden;
  function readableText(el) {
    if (
      !el.isConnected ||
      el.closest(excluded) ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      el.querySelector(protectedElements)
    )
      return '';
    // innerText omits display:none descendants. Visually rendered aria-hidden text must stay private.
    for (const child of el.querySelectorAll(hidden)) {
      if (child.textContent.trim() && getComputedStyle(child).display !== 'none') return '';
    }
    return el.innerText.trim();
  }
  if (request.operation === 'read_blocks') {
    if (!view) {
      view = globalThis[slot] = {
        url,
        owner,
        blocks: new Map(),
        ids: new WeakMap(),
        nodes: new Map(),
        events: new AbortController(),
      };
      const options = { signal: view.events.signal };
      window.addEventListener('pagehide', clear, options);
      window.navigation?.addEventListener(
        'currententrychange',
        () => {
          if (location.href !== url) clear();
        },
        options,
      );
    }
    const blocks = [];
    // A landing page can have its title before the first article, and several articles below it.
    if (!request.offset) {
      view.truncated = false;
      view.elements = document.body.querySelectorAll(
        'h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption',
      );
    }
    if (!view.elements) return { status: 'page_changed' };
    let length = 0;
    let nextOffset;
    const start = request.offset ?? 0;
    for (let index = start; index < view.elements.length; index++) {
      if (blocks.length === 20 || index - start === 128) {
        nextOffset = index;
        break;
      }
      const el = view.elements[index];
      if (el.querySelector('p,li,blockquote')) continue;
      const text = readableText(el);
      if (!text) continue;
      if (text.length > 8000) {
        view.truncated = true;
        continue;
      }
      if (blocks.length && length + text.length > 12000) {
        nextOffset = index;
        break;
      }
      let id = view.ids.get(el);
      if (!id || view.blocks.get(id)?.text !== text) {
        if (id) view.blocks.delete(id);
        id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('');
        view.ids.set(el, id);
        view.blocks.set(id, { el, text });
      }
      length += text.length;
      blocks.push({ id, text });
    }
    return {
      status: 'available',
      blocks,
      ...(nextOffset !== undefined && { nextOffset }),
      ...(view.truncated && { truncated: true }),
    };
  }
  if (request.operation !== 'preview' || !view) return { status: 'page_changed' };
  for (const { id } of request.edits) {
    const block = view.blocks.get(id);
    if (!block || readableText(block.el) !== block.text) return { status: 'page_changed' };
  }
  for (const { id, text } of request.edits) {
    const { el } = view.blocks.get(id);
    let entry = view.nodes.get(el);
    if (!entry?.host.isConnected) {
      const host = document.createElement('div');
      host.dataset.hhBrowser = 'reading-preview';
      const root = host.attachShadow({ mode: 'closed' });
      const preview = document.createElement('div');
      preview.style.cssText =
        'white-space:pre-wrap;overflow-wrap:anywhere;margin:.3em 0 .9em;padding-inline-start:.75em;border-inline-start:2px solid #8ba9cf;font:inherit;color:inherit';
      root.append(preview);
      if (!view.nodes.size) {
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.textContent = restoreLabel;
        undo.style.cssText =
          'font:inherit;font-size:.85em;background:transparent;color:inherit;border:0;text-decoration:underline;cursor:pointer';
        undo.onclick = clear;
        root.append(undo);
      }
      entry = { host, preview };
      el.after(host);
      view.nodes.set(el, entry);
    }
    entry.preview.textContent = text;
  }
  return {
    status: 'previewed',
    count: request.edits.length,
    ...(view.truncated && { truncated: true }),
  };
}

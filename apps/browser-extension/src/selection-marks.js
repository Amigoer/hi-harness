import { privateElements, selectionLocator } from './page-context.js';
import { selectionSurface } from './selection-surface.js';

const working = 'hi-harness-selection-working',
  waiting = 'hi-harness-selection-waiting';
const styles = `
::highlight(hi-harness-selection-working) { background-color: rgb(98 161 219 / .07); }
::highlight(hi-harness-selection-waiting) { background-color: rgb(98 161 219 / .09); text-decoration: underline dotted #779bc1; }
@media (forced-colors: active) {
 ::highlight(hi-harness-selection-working), ::highlight(hi-harness-selection-waiting) {color:HighlightText;background-color:Highlight;}
}`;
const compact = (text) => text.replace(/\s+/gu, '');
const elementOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
function matches(range, quote, rangeText) {
  return (
    range &&
    !range.collapsed &&
    range.commonAncestorContainer.isConnected &&
    !elementOf(range.startContainer)?.closest(privateElements) &&
    !elementOf(range.endContainer)?.closest(privateElements) &&
    (rangeText === undefined
      ? compact(range.toString()) === compact(quote)
      : range.toString() === rangeText)
  );
}
export function locate({ locator, quote, rangeText }) {
  if (!locator) return;
  const range = document.createRange();
  try {
    for (const [point, apply] of [
      [locator.start, 'setStart'],
      [locator.end, 'setEnd'],
    ]) {
      const parent = document.querySelector(point.selector);
      const node = point.textNode === null ? parent : parent?.childNodes[point.textNode];
      if (!node || (point.textNode !== null && node.nodeType !== Node.TEXT_NODE)) return;
      range[apply](node, point.offset);
    }
  } catch {
    return;
  } // A document editor may already have replaced either boundary.
  if (!matches(range, quote, rangeText)) return;
  const context = selectionLocator(range);
  if (context && context.prefix === locator.prefix && context.suffix === locator.suffix)
    return range;
}

export function selectionMarks(t) {
  const entries = new Map();
  let sheet, surface, frame;
  function queuePaint() {
    if (entries.size && !frame && !document.hidden) frame = requestAnimationFrame(paint);
  }
  const observer = new MutationObserver(queuePaint),
    resize = new ResizeObserver(queuePaint);
  function stop(id) {
    const item = entries.get(id);
    if (!item?.port || item.stopPending || !['working', 'waiting'].includes(item.state)) return;
    item.stopPending = true;
    item.error = false;
    try {
      item.port.postMessage({ action: 'stop' });
    } catch {
      item.stopPending = false;
      item.error = true;
    }
    paint();
  }
  function remove(id) {
    const item = entries.get(id);
    if (!item) return;
    entries.delete(id);
    clearTimeout(item.retry);
    item.port?.disconnect();
  }
  function paint() {
    cancelAnimationFrame(frame);
    frame = 0;
    const active = [],
      paused = [];
    for (const [id, item] of entries) {
      if (item.url !== location.href) {
        remove(id);
        continue;
      }
      if (document.hidden) continue;
      if (!matches(item.range, item.quote, item.rangeText)) item.range = locate(item);
      if (!item.range) {
        remove(id);
        continue;
      }
      if (item.state === 'working') active.push(item.range);
      else if (item.state === 'waiting' || item.state === 'stopping') paused.push(item.range);
    }
    surface?.paint(entries);
    for (const [name, ranges] of [
      [working, active],
      [waiting, paused],
    ]) {
      const highlight = CSS.highlights.get(name);
      if (!ranges.length) {
        if (highlight) CSS.highlights.delete(name);
      } else if (!highlight) CSS.highlights.set(name, new Highlight(...ranges));
      else {
        for (const range of highlight) if (!ranges.includes(range)) highlight.delete(range);
        for (const range of ranges) if (!highlight.has(range)) highlight.add(range);
      }
    }
    if (!entries.size && sheet) {
      observer.disconnect();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      sheet = undefined;
      resize.disconnect();
      surface?.close();
      surface = undefined;
      window.removeEventListener('scroll', queuePaint, true);
      window.removeEventListener('resize', queuePaint);
      window.visualViewport?.removeEventListener('resize', queuePaint);
      window.visualViewport?.removeEventListener('scroll', queuePaint);
      document.fonts?.removeEventListener('loadingdone', queuePaint);
      document.removeEventListener('visibilitychange', paint);
      window.navigation?.removeEventListener('currententrychange', paint);
      window.removeEventListener('pagehide', clear);
    }
  }
  function clear() {
    if (!entries.size) return;
    for (const id of entries.keys()) remove(id);
    paint();
  }
  function connect(id, item) {
    try {
      const port = chrome.runtime.connect({ name: 'selection:' + id });
      item.port = port;
      port.onMessage.addListener(({ state, shared, error }) => {
        if (item.port !== port || entries.get(id) !== item) return;
        if (error) {
          item.stopPending = false;
          item.error = true;
        } else if (state === 'done') remove(id);
        else {
          item.state = state;
          item.shared = shared;
          item.stopPending = false;
        }
        paint();
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (item.port !== port || entries.get(id) !== item) return;
        item.state = 'offline';
        item.stopPending = false;
        paint();
        if (entries.has(id)) item.retry = setTimeout(() => connect(id, item), 1000);
      });
    } catch {
      remove(id);
      paint();
    } // The old isolated world can outlive an extension reload.
  }
  return {
    clear,
    relabel: queuePaint,
    accept(ref, retained) {
      if (!ref.locator || !ref.quote || ref.url !== location.href || entries.has(ref.id)) return;
      const range = matches(retained, ref.quote) ? retained.cloneRange() : locate(ref);
      if (!range) return;
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(styles);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        surface = selectionSurface(t, stop);
        resize.observe(document.documentElement);
        window.addEventListener('scroll', queuePaint, { capture: true, passive: true });
        window.addEventListener('resize', queuePaint, { passive: true });
        window.visualViewport?.addEventListener('resize', queuePaint);
        window.visualViewport?.addEventListener('scroll', queuePaint);
        document.fonts?.addEventListener('loadingdone', queuePaint);
        document.addEventListener('visibilitychange', paint);
        window.navigation?.addEventListener('currententrychange', paint);
        window.addEventListener('pagehide', clear);
      }
      const item = { ...ref, range, rangeText: range.toString(), state: 'offline' };
      entries.set(ref.id, item);
      connect(ref.id, item);
    },
  };
}

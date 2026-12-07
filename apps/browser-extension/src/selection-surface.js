import styles from './selection-surface.css';

// Paint outside the editor so its selection, undo history and layout stay intact.
function visibleLines(range) {
  let left = 0,
    top = 0,
    right = document.documentElement.clientWidth,
    bottom = innerHeight;
  const root = range.commonAncestorContainer;
  for (
    let el = root.nodeType === Node.ELEMENT_NODE ? root : root.parentElement;
    el && el !== document.documentElement;
    el = el.parentElement
  ) {
    const css = getComputedStyle(el);
    if (css.overflowX === 'visible' && css.overflowY === 'visible') continue;
    const rect = el.getBoundingClientRect();
    if (css.overflowX !== 'visible') {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
    }
    if (css.overflowY !== 'visible') {
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
  }
  const lines = [];
  for (const r of range.getClientRects()) {
    const x = Math.max(left, r.left),
      y = Math.max(top, r.top),
      end = Math.min(right, r.right),
      base = Math.min(bottom, r.bottom);
    if (end - x < 1 || base - y < 1) continue;
    const last = lines.at(-1);
    if (
      last &&
      Math.abs(last.top - y) < 1 &&
      Math.abs(last.bottom - base) < 1 &&
      x <= last.right + 1 &&
      end >= last.left - 1
    ) {
      last.left = Math.min(last.left, x);
      last.right = Math.max(last.right, end);
    } else lines.push({ left: x, top: y, right: end, bottom: base });
  }
  return lines;
}
export function selectionSurface(t, stop) {
  const host = document.createElement('div');
  host.dataset.hhProgress = '';
  host.style.cssText =
    'all:initial!important;display:block!important;position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important;';
  const shadow = host.attachShadow({ mode: 'closed' }),
    sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  shadow.adoptedStyleSheets = [sheet];
  document.documentElement.append(host);
  const views = new Map();
  let open;
  function close(focus = false) {
    if (!open) return;
    open.menu.hidden = true;
    open.marker.setAttribute('aria-expanded', 'false');
    if (focus) open.marker.focus({ preventScroll: true });
    open = undefined;
  }
  const outside = (e) => {
    if (!e.composedPath().includes(host)) close();
  };
  document.addEventListener('pointerdown', outside, true);
  function create(id) {
    const group = document.createElement('div');
    group.className = 'group';
    group.innerHTML =
      '<div class="pieces"></div><div class="anchor"><button type="button" class="marker" aria-haspopup="dialog" aria-expanded="false"><span class="orbit" aria-hidden="true"></span></button><div class="menu" role="dialog" hidden><span class="status" role="status"></span><button class="stop" type="button"></button></div></div>';
    const q = (selector) => group.querySelector(selector);
    const view = {
      group,
      pieces: q('.pieces'),
      anchor: q('.anchor'),
      marker: q('.marker'),
      menu: q('.menu'),
      status: q('.status'),
      stop: q('.stop'),
    };
    view.marker.onpointerdown = (e) => e.preventDefault();
    view.marker.onclick = (e) => {
      if (!e.isTrusted) return;
      if (open === view) {
        close();
        return;
      }
      close();
      open = view;
      view.menu.hidden = false;
      view.marker.setAttribute('aria-expanded', 'true');
      if (e.detail === 0) view.stop.focus({ preventScroll: true });
    };
    view.stop.onclick = (e) => {
      if (e.isTrusted && !view.stop.disabled) stop(id);
    };
    group.onkeydown = (e) => {
      if (e.key === 'Escape' && open === view) {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    group.onfocusout = (e) => {
      if (open === view && e.relatedTarget && !group.contains(e.relatedTarget)) close();
    };
    shadow.append(group);
    views.set(id, view);
    return view;
  }
  function paint(entries) {
    for (const [id, v] of views)
      if (!entries.has(id)) {
        if (open === v) close();
        v.group.remove();
        views.delete(id);
      }
    const anchors = [];
    for (const [id, entry] of entries) {
      const lines =
        entry.range && !document.hidden && entry.state !== 'offline'
          ? visibleLines(entry.range)
          : [];
      const view = views.get(id) ?? (lines.length ? create(id) : undefined);
      if (!view) continue;
      view.group.hidden = !lines.length;
      if (!lines.length) {
        if (open === view) close();
        continue;
      }
      view.group.dataset.state = entry.state;
      const children = view.pieces.children;
      while (children.length > lines.length) view.pieces.lastChild.remove();
      lines.forEach(({ left, top, right, bottom }, i) => {
        let film = children[i];
        if (!film) {
          film = document.createElement('i');
          film.className = 'film';
          view.pieces.append(film);
        }
        film.style.cssText =
          'left:' +
          left +
          'px;top:' +
          top +
          'px;width:' +
          (right - left) +
          'px;height:' +
          (bottom - top) +
          'px';
      });
      const line = lines.at(-1);
      let x = line.right + 1,
        y = (line.top + line.bottom - 24) / 2;
      if (x + 24 > innerWidth - 3) {
        x = line.right - 23;
        y = line.bottom;
      }
      x = Math.min(innerWidth - 26, Math.max(2, x));
      y = Math.min(innerHeight - 26, Math.max(2, y));
      for (const a of anchors)
        if (Math.abs(a.x - x) < 23 && Math.abs(a.y - y) < 23)
          y = y + 25 < innerHeight - 25 ? y + 25 : y - 25;
      anchors.push({ x, y });
      view.anchor.style.left = x + 'px';
      view.anchor.style.top = y + 'px';
      view.anchor.classList.toggle('end', x > innerWidth / 2);
      view.anchor.classList.toggle('above', y > innerHeight - 120);
      const state = entry.stopPending ? 'stopping' : entry.state;
      const label = t('selection_' + state);
      view.marker.title = view.marker.ariaLabel = label + ' · ' + t('selectionOptions');
      view.menu.ariaLabel = t('selectionOptions');
      view.status.textContent = entry.error
        ? t('stopFailed')
        : entry.shared
          ? t('sharedTurn')
          : label;
      view.stop.disabled = state === 'stopping';
      view.stop.textContent = t(
        state === 'stopping' ? 'selection_stopping' : entry.shared ? 'stopTurn' : 'stopSelection',
      );
    }
  }
  return {
    paint,
    close() {
      close();
      document.removeEventListener('pointerdown', outside, true);
      host.remove();
      views.clear();
    },
  };
}

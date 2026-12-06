import { privateElements } from './page-context.js';

// Retain the order of the rendered DOM, including recommendation cards that a reader view may omit.
export function renderedText(viewport, limit) {
  if (!document.body) return { text: '', truncated: false };
  const parts = [];
  const includedLinks = new WeakSet();
  let length = 0;
  let truncated = false;
  const intersects = (r) =>
    r.width > 0 &&
    r.height > 0 &&
    r.bottom > 0 &&
    r.right > 0 &&
    r.top < innerHeight &&
    r.left < innerWidth;
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.matches(privateElements)) return NodeFilter.FILTER_REJECT;
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.visibility === 'hidden')
            return NodeFilter.FILTER_REJECT;
          if (!viewport)
            return node.localName === 'img' && node.alt
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_SKIP;
          const bounds = node.getBoundingClientRect();
          if (bounds.width && bounds.height && !intersects(bounds)) return NodeFilter.FILTER_REJECT;
          return node.localName === 'img' && node.alt && intersects(bounds)
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        }
        if (!node.textContent.trim()) return NodeFilter.FILTER_REJECT;
        const range = document.createRange();
        range.selectNodeContents(node);
        const b = range.getBoundingClientRect();
        return (viewport ? intersects(b) : b.width && b.height)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    },
  );
  while (walker.nextNode()) {
    const n = walker.currentNode;
    let text = (n.nodeType === Node.TEXT_NODE ? n.textContent : n.alt).trim().replace(/\s+/g, ' ');
    const link = n.parentElement?.closest('a[href]');
    if (
      link instanceof HTMLAnchorElement &&
      !includedLinks.has(link) &&
      ['https:', 'http:'].includes(link.protocol) &&
      !link.username &&
      !link.password &&
      !link.getAttribute('href').startsWith('#') &&
      link.href.length <= 2048
    ) {
      includedLinks.add(link);
      if (text !== link.href) text += ' (' + link.href + ')';
    }
    const left = limit - length;
    if (text.length > left) {
      parts.push(text.slice(0, Math.max(0, left)));
      truncated = true;
      break;
    }
    parts.push(text);
    length += text.length + 1;
    if (length >= limit) {
      truncated = true;
      break;
    }
  }
  return { text: parts.join('\n'), truncated };
}
export function readViewport() {
  const { text, truncated } = renderedText(true, 4800);
  return {
    at: new Date().toISOString(),
    viewportText: text,
    scrollY: Math.round(scrollY),
    width: innerWidth,
    height: innerHeight,
    truncated,
  };
}

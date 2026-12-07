// Slate exposes the document itself as a textbox. Ordinary form fields remain private.
const privateElements =
  'input,textarea,select,[role="textbox"]:not([data-slate-editor="true"]),[contenteditable]:not([contenteditable="false"]):not([data-slate-editor="true"]),[data-hh-browser],[data-hh-progress],script,style,noscript,template,[hidden],[aria-hidden="true"]';
export { privateElements };
function containsPrivateText(range) {
  const node = range.commonAncestorContainer;
  const root = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  return (
    !root ||
    !!root.closest?.(privateElements) ||
    Array.from(root.querySelectorAll?.(privateElements) ?? []).some((el) =>
      range.intersectsNode(el),
    )
  );
}
export function readPublicSelection() {
  const selection = getSelection();
  if (
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed ||
    document.activeElement?.matches('input,textarea')
  )
    return;
  const range = selection.getRangeAt(0);
  if (containsPrivateText(range)) return;
  const quote = selection.toString().trim();
  if (quote && quote.length <= 12000) return { range, quote };
}
function boundary(node, offset) {
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const path = [];
  for (let current = element; current && path.length < 24; current = current.parentElement) {
    if (current.id && document.getElementById(current.id) === current) {
      path.unshift('#' + CSS.escape(current.id));
      break;
    }
    let index = 1;
    for (
      let sibling = current.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    )
      if (sibling.localName === current.localName) index++;
    path.unshift(current.localName + ':nth-of-type(' + index + ')');
  }
  return {
    selector: path.join(' > ').slice(0, 1200),
    textNode:
      node.nodeType === Node.TEXT_NODE
        ? Array.prototype.indexOf.call(element.childNodes, node)
        : null,
    offset,
  };
}
export function selectionLocator(range) {
  const el =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer
      : range.startContainer.parentElement;
  if (!el || el.closest(privateElements)) return;
  const block = el.closest('p,li,pre,td,blockquote,h1,h2,h3,h4,h5,h6,article,section') || el;
  const before = range.cloneRange(),
    after = range.cloneRange();
  before.selectNodeContents(block);
  before.setEnd(range.startContainer, range.startOffset);
  const tail =
    range.endContainer.nodeType === Node.ELEMENT_NODE
      ? range.endContainer
      : range.endContainer.parentElement;
  after.selectNodeContents(
    tail.closest('p,li,pre,td,blockquote,h1,h2,h3,h4,h5,h6,article,section') || tail,
  );
  after.setStart(range.endContainer, range.endOffset);
  let heading;
  for (const h of document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')) {
    if (
      h === el ||
      h.contains(el) ||
      h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
    ) {
      if (!h.closest(privateElements) && !h.querySelector(privateElements)) heading = h;
    } else break;
  }
  const resource = el.closest('[data-file-path],[data-path]'),
    line = el.closest('[data-line-number],[data-line]');
  return {
    start: boundary(range.startContainer, range.startOffset),
    end: boundary(range.endContainer, range.endOffset),
    prefix: containsPrivateText(before) ? '' : before.toString().slice(-240),
    suffix: containsPrivateText(after) ? '' : after.toString().slice(0, 240),
    heading: heading?.innerText.trim().slice(0, 200) ?? '',
    ...(resource
      ? { file: (resource.dataset.filePath || resource.dataset.path || '').slice(0, 512) }
      : {}),
    ...(line ? { line: (line.dataset.lineNumber || line.dataset.line || '').slice(0, 40) } : {}),
  };
}

export function selectedPassage(includeLocator = true) {
  const selected = readPublicSelection();
  return selected
    ? {
        quote: selected.quote,
        ...(includeLocator && { locator: selectionLocator(selected.range) }),
      }
    : { quote: '' };
}

import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';

const options = { extensions: [gfm()], htmlExtensions: [gfmHtml()] };

export function renderMarkdown(text, images = [], openFile) {
  // Keep the template inert until every link and image has been filtered. Windows drive
  // paths would otherwise be stripped as unknown URI schemes before we can recognize them.
  const template = document.createElement('template');
  template.innerHTML = micromark(text, { ...options, allowDangerousProtocol: true });
  for (const link of template.content.querySelectorAll('a')) {
    const href = link.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      continue;
    }
    if (openFile && /^(?:\/(?![\\/])|[a-z]:\/)/i.test(href)) {
      let path;
      try {
        path = decodeURIComponent(href);
      } catch {
        // Malformed encodings remain readable as plain text.
      }
      if (path && !/^[\\/]{2}|[\x00-\x1f\x7f]/u.test(path) && !path.split(/[\\/]/).includes('..')) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'link');
        button.className = 'markdown-file-link';
        button.title = path;
        button.append(...link.childNodes);
        button.onclick = () => openFile(path);
        link.replaceWith(button);
        continue;
      }
    }
    link.replaceWith(...link.childNodes);
  }
  // Keep remote images inert in shared chat history.
  for (const img of template.content.querySelectorAll('img')) {
    let src = img.getAttribute('src') || '';
    try {
      src = decodeURIComponent(src);
    } catch {
      /* Keep the label for malformed links. */
    }
    img.replaceWith(
      images.some((image) => image.src === src || image.name === img.alt) ? '' : img.alt,
    );
  }
  return template.content;
}

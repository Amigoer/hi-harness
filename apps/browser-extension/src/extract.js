import Defuddle from 'defuddle/full';
import { privateElements, selectedPassage } from './page-context.js';

import { readViewport, renderedText } from './rendered-page.js';

globalThis.hiHarnessSnapshot = (includeLocator = true) => {
  const viewport = readViewport(),
    loaded = renderedText(false, 48000);
  let article = '';
  if (document.body) {
    const copy = document.cloneNode(true);
    for (const n of copy.querySelectorAll(privateElements)) n.remove();
    try {
      const parsed = new Defuddle(copy, {
        url: location.href,
        markdown: true,
        useAsync: false,
        fetch: () => Promise.reject(Error('offline')),
      }).parse();
      article = parsed.contentMarkdown || parsed.content || '';
    } catch {
      /* A feed can have no extractable article. Its rendered text is still available. */
    }
  }
  const markdown = [
    '## Rendered page',
    loaded.text,
    ...(article && article.trim() !== loaded.text
      ? ['## Article (Markdown)', article.slice(0, 40000)]
      : []),
  ].join('\n\n');
  return {
    ...selectedPassage(includeLocator),
    snapshot: {
      ...viewport,
      markdown,
      truncated: loaded.truncated || viewport.truncated || article.length > 40000,
    },
  };
};

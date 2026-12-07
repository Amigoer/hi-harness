import { renderMarkdown } from './markdown.js';
import { pageUrl } from './shared.js';

export function renderTaskReceipt(container, receipt, t, openFile) {
  container.replaceChildren();
  if (!receipt) {
    container.textContent = t('taskGone');
    return;
  }
  const heading = document.createElement('strong');
  heading.textContent = t('task_' + receipt.state) + ' · ' + receipt.title;
  container.append(heading);
  for (const paragraph of new Set(
    [receipt.question, receipt.context, receipt.summary].filter(Boolean),
  )) {
    const body = document.createElement('div');
    body.className = 'markdown';
    body.append(renderMarkdown(paragraph, [], openFile));
    container.append(body);
  }
  if (receipt.state === 'done' && !receipt.summary) {
    const detail = document.createElement('p');
    detail.textContent = t('noTaskDetails');
    container.append(detail);
  }
  const source = receipt.source,
    url = pageUrl(source?.url);
  if (!url) return;
  if (
    !url.hash &&
    !url.searchParams.has('anchorId') &&
    !url.searchParams.has('blockId') &&
    source.quote
  ) {
    const quote = Array.from(source.quote.trim()),
      encode = (text) => encodeURIComponent(text).replace(/-/g, '%2D');
    const terms =
      quote.length > 160
        ? [quote.slice(0, 72).join(''), quote.slice(-72).join('')]
        : [quote.join('')];
    url.hash = ':~:text=' + terms.map(encode).join(',');
  }
  const link = document.createElement('a');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = t('openOriginal');
  container.append(link);
}

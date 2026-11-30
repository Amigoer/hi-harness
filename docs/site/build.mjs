import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const docs = fileURLToPath(new URL('../', import.meta.url));
const out = join(docs, '../dist/docs');
const read = (file) => readFile(join(docs, file), 'utf8');
const escape = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const groups = JSON.parse(await read('site/navigation.json'));
const layout = await read('site/layout.html');
const pages = new Map();
const destinations = new Set(['index.html']);
for (const [group, files] of Object.entries(groups)) {
  for (const file of files) {
    const tokens = marked.lexer(await read(file));
    const heading = tokens.shift();
    if (heading?.type !== 'heading' || heading.depth !== 1)
      throw Error('Missing page title: ' + file);
    const url = basename(file, '.md') + '.html';
    if (destinations.has(url)) throw Error('Duplicate public URL: ' + url);
    destinations.add(url);
    pages.set(file, { file, url, title: heading.text, group, tokens });
  }
}
const overview = { title: 'Overview', url: 'index.html' };
const ordered = [overview, ...pages.values()];
function navLink(page, current) {
  return `<a href="${page.url}"${page === current ? ' aria-current="page"' : ''}>${escape(page.title)}</a>`;
}
function navigation(current) {
  const sections = Object.entries(groups).map(([group, files]) => {
    const open =
      group === current.group || ['Get started', 'User guides', 'Developers'].includes(group);
    return `<details${open ? ' open' : ''}><summary>${escape(group)}</summary>${files.map((f) => navLink(pages.get(f), current)).join('')}</details>`;
  });
  return `<nav class="sidebar" id="navigation" aria-label="Documentation"><div class="side-inner">${navLink(overview, current)}${sections.join('')}</div></nav>`;
}
function article(page, idx) {
  marked.walkTokens(page.tokens, (token) => {
    if (token.type !== 'link' && token.type !== 'image') return;
    if (/^(?:https?:|mailto:|#)/.test(token.href)) return;
    const [file, fragment] = token.href.split('#');
    const path = posix.join(dirname(page.file), file);
    if (token.type === 'image' && path.startsWith('assets/')) token.href = path;
    else if (pages.has(path)) token.href = pages.get(path).url + (fragment ? '#' + fragment : '');
    else throw Error(`Unknown reference in ${page.file}: ${token.href}`);
  });
  const contents = [];
  const renderer = new marked.Renderer();
  renderer.heading = function (token) {
    const id = token.text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (contents.some((heading) => heading.id === id))
      throw Error('Duplicate heading: ' + page.file + '#' + id);
    contents.push({ id, title: token.text });
    return `<h${token.depth} id="${id}">${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;
  };
  const body = marked.parser(page.tokens, { renderer });
  const toc = contents.map((h) => `<a href="#${h.id}">${escape(h.title)}</a>`).join('');
  const neighbor = (item, label) =>
    item ? `<a href="${item.url}"><small>${label}</small>${escape(item.title)}</a>` : '';
  return `<main id="content" class="article-wrap"><article><p class="crumb">${escape(page.group)}</p><h1>${escape(page.title)}</h1><div class="prose">${body}</div><nav class="pager" aria-label="Adjacent pages">${neighbor(ordered[idx - 1], 'Previous')}${neighbor(ordered[idx + 1], 'Next')}</nav></article><aside class="toc"><nav class="toc-in" aria-label="On this page"><b>On this page</b>${toc}</nav></aside></main>`;
}
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const name of ['docs.css', 'docs.js', 'brand.png'])
  await cp(join(docs, 'site', name), join(out, name));
await cp(join(docs, 'assets'), join(out, 'assets'), { recursive: true });
const home = await read('site/overview.html');
for (const [idx, page] of ordered.entries()) {
  const main = idx === 0 ? home : article(page, idx);
  await writeFile(
    join(out, page.url),
    layout
      .replace('{{title}}', () => escape(page.title))
      .replace('{{navigation}}', () => navigation(page))
      .replace('{{main}}', () => main),
  );
}
console.log(`Built ${ordered.length} documentation pages in dist/docs`);

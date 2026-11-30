import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { escape, fill } from './template.mjs';
import { controls } from './controls/render.mjs';

const source = new URL('./', import.meta.url);
const output = new URL('../dist/site/', source);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(new URL('assets/', source), new URL('assets/', output), { recursive: true });
await cp(new URL('../dist/docs/', source), new URL('docs/', output), { recursive: true });
const template = await readFile(new URL('index.html', source), 'utf8');
let html = template;
for (const [, path] of template.matchAll(/(?:src|href)="(\/[^"]+\.(?:css|js))"/g)) {
  const bytes = await readFile(new URL('.' + path, output));
  const version = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  html = html.replaceAll(`"${path}"`, `"${path}?v=${version}"`);
}
const copy = JSON.parse(await readFile(new URL('copy.json', source), 'utf8'));
const demo = JSON.parse(await readFile(new URL('./demo.json', source), 'utf8'));
for (const locale of ['en', 'zh']) {
  const zh = locale === 'zh';
  const dir = zh ? new URL('zh/', output) : output;
  const text = Object.fromEntries(
    Object.entries(copy).map(([key, labels]) => [key, escape(labels[locale])]),
  );
  const story = Object.fromEntries(Object.entries(demo).map(([key, pair]) => [key, pair[locale]]));
  const page = fill(html, {
    ...text,
    ...Object.fromEntries(Object.entries(story).map(([key, value]) => [key, escape(value)])),
    demoData: JSON.stringify(story).replaceAll('<', '\\u003c'),
    lang: zh ? 'zh-CN' : 'en',
    docsUrl: zh ? '/docs/zh/' : '/docs/',
    artDir: zh ? 'zh/' : '',
    controls: controls({ english: '/', chinese: '/zh/', zh }),
  });
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('index.html', dir), page);
}

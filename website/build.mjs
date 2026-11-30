import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { controls } from './controls/render.mjs';

const source = new URL('./', import.meta.url);
const output = new URL('../dist/site/', source);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(new URL('assets/', source), new URL('assets/', output), { recursive: true });
await cp(new URL('../dist/docs/', source), new URL('docs/', output), { recursive: true });
const html = await readFile(new URL('index.html', source), 'utf8');
await writeFile(
  new URL('index.html', output),
  html.replace('{{controls}}', controls({ english: '/docs/', chinese: '/docs/zh/' })),
);

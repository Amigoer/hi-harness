import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createFileSecretStore } from '../packages/credentials/dist/index.js';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hh-file-secrets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'auth', 'provider.json');
}

test('parallel instances and processes do not overwrite other credential records', async (t) => {
  const file = await fixture(t);
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      createFileSecretStore(file).write('local-' + i, 'value-' + i),
    ),
  );
  const module = new URL('../packages/credentials/dist/index.js', import.meta.url).href;
  const script = `import {createFileSecretStore} from ${JSON.stringify(module)};
    const s=createFileSecretStore(process.argv[1]);
    for(let i=0;i<10;i++) await s.write(process.argv[2]+'-'+i,'child-value');`;
  await Promise.all(
    ['one', 'two', 'three'].map((id) =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, file, id]),
    ),
  );
  const records = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(Object.keys(records).length, 50);
  assert.equal(records['local-19'], 'value-19');
  assert.equal(records['three-9'], 'child-value');
  await assert.rejects(stat(file + '.lock'), { code: 'ENOENT' });
});

test('invalid files fail explicitly without leaking or overwriting their contents', async (t) => {
  const file = await fixture(t);
  await mkdir(join(file, '..'), { recursive: true });
  const store = createFileSecretStore(file);
  for (const contents of ['private-token-invalid-json', 'null', '[]', '{"key":{}}']) {
    await writeFile(file, contents);
    await assert.rejects(store.read('key'), { message: 'credential_file_invalid' });
    await assert.rejects(store.write('key', 'new'), { message: 'credential_file_invalid' });
    assert.equal(await readFile(file, 'utf8'), contents);
  }
  assert.throws(() => createFileSecretStore('relative.json'), /absolute_path_required/);
});

test('a stale lock can recover after a crashed writer; updates reject symbolic links', async (t) => {
  const file = await fixture(t);
  await mkdir(join(file, '..'), { recursive: true });
  await mkdir(file + '.lock');
  const past = new Date(Date.now() - 60_000);
  await utimes(file + '.lock', past, past);
  await createFileSecretStore(file).write('key', 'saved');
  assert.equal(await createFileSecretStore(file).read('key'), 'saved');
  const linked = file + '.linked';
  await symlink(file, linked);
  await assert.rejects(createFileSecretStore(linked).write('key', 'replaced'), /regular file/);
  assert.equal(await createFileSecretStore(file).read('key'), 'saved');
});

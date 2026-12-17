import { createThemeTools } from '../../apps/runtime-service/dist/bootstrap/conversations/theme-tools.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readSkillDocument, readSkillFile } from '../../packages/skills/dist/index.js';
import { compactPluginAssets } from '../../scripts/build/compact-runtime.mjs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import {
  assetContentDigest,
  createManagedThemes,
  createPluginRegistry,
  loadInstalledPlugins,
} from '../../packages/plugin-sdk/dist/index.js';
const { zipSync } = createRequire(resolve('packages/plugin-sdk/package.json'))('fflate');
const manifest = {
  kind: 'theme',
  contractVersion: 1,
  id: 'test-theme',
  version: '1.0.0',
  name: 'Sample',
};
const context = (accountId) => ({ scope: { accountId, tenantId: 'test', agentId: 'main' } });
const archive = (theme) => zipSync({ 'theme.json': Buffer.from(JSON.stringify(theme)) });
test('declarative themes register without loading code and imports are account scoped', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-themes-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const file = join(root, 'catalog.json');
  const contentDigest = assetContentDigest(manifest, []);
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      plugins: [{ manifest, files: [], assets: '../node_modules/test-theme', contentDigest }],
    }),
  );
  const installed = await loadInstalledPlugins(file, () =>
    assert.fail('asset plugins must not execute code'),
  );
  const registry = createPluginRegistry();
  installed.register(registry);
  assert.equal(registry.list()[0].manifest.kind, 'theme');
  const open = () => createManagedThemes(installed.themes(registry), root);
  const themes = open(),
    a = context('one'),
    b = context('two');
  await assert.rejects(themes.importArchive(a, archive(manifest), null), { code: 'conflict' });
  const theme = { ...manifest, id: 'my-theme' };
  const gif = { ...theme, preview: 'assets/test.gif' };
  const withGif = (image) =>
    zipSync({ 'theme.json': Buffer.from(JSON.stringify(gif)), [gif.preview]: image });
  await assert.rejects(themes.importArchive(a, withGif(Buffer.from('not an image')), null), {
    code: 'invalid_request',
  });
  const bytes = withGif(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  const item = await themes.importArchive(a, bytes, null);
  assert.equal((await open().catalog(a)).items.length, 2);
  assert.equal((await open().catalog(b)).items.length, 1);
  assert.deepEqual(
    Buffer.from(await open().exportArchive(a, theme.id, item.contentDigest)),
    Buffer.from(bytes),
  );
  await assert.rejects(themes.importArchive(a, archive({ ...theme, name: 'Changed' }), null), {
    code: 'conflict',
  });
  await assert.rejects(themes.remove(a, theme.id, contentDigest), { code: 'conflict' });
  await assert.rejects(
    themes.importArchive(a, archive({ ...theme, preview: '../bad.png' }), null),
    { code: 'invalid_request' },
  );
  await themes.remove(a, theme.id, item.contentDigest);
  assert.equal((await open().catalog(a)).items.length, 1);
});

test('compact runtime keeps theme resources loadable only under their own directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-runtime-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const dist = join(root, 'dist');
  const path = 'assets/image.webp';
  const bytes = await readFile('plugins/themes/alpine/assets/preview.webp');
  await mkdir(join(root, 'node_modules/test-theme/assets'), { recursive: true });
  await writeFile(join(root, 'node_modules/test-theme', path), bytes);
  const theme = { ...manifest, preview: path };
  const files = [{ path, sha256: createHash('sha256').update(bytes).digest('hex') }];
  const plugin = {
    manifest: theme,
    files,
    assets: '../node_modules/test-theme',
    contentDigest: assetContentDigest(theme, files),
  };
  await compactPluginAssets(dist, plugin);
  assert.equal(plugin.assets, './themes/test-theme');
  const file = join(dist, 'catalog.json');
  async function load(assets) {
    await writeFile(file, JSON.stringify({ version: 1, plugins: [{ ...plugin, assets }] }));
    return loadInstalledPlugins(file, () => assert.fail('unexpected code'));
  }
  const installed = await load(plugin.assets);
  const registry = createPluginRegistry();
  installed.register(registry);
  const port = installed.themes(registry);
  assert.match((await port.catalog())[0].previewUrl, /^data:image/);
  assert.ok((await port.exportArchive(theme.id, plugin.contentDigest)).length);
  for (const invalid of ['./themes/other', './pets/test-theme', './themes/../test-theme'])
    await assert.rejects(load(invalid));
});

test('built-in theme builder produces an importable archive with only declared images', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-builder-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const skill = 'hh-theme-builder';
  const { skillRoot } = await readSkillDocument(root, skill);
  const example = JSON.parse(await readSkillFile(root, skill, 'examples/theme.json'));
  const assets = join(root, 'assets');
  await mkdir(assets);
  await writeFile(join(assets, 'secret.txt'), 'not part of the theme');
  const image = 'assets/leaf.gif';
  await writeFile(
    join(root, image),
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
  );
  const output = join(root, 'theme.zip');
  const pack = () =>
    execFileSync(
      process.platform === 'win32' ? 'python' : 'python3',
      [join(skillRoot, 'scripts/pack.py'), root, output],
      { stdio: 'pipe' },
    );
  const save = (preview) =>
    writeFile(join(root, 'theme.json'), JSON.stringify({ ...example, preview }));
  await save('../secret.gif');
  assert.throws(pack, /Invalid theme image path/);
  await save(image);
  pack();
  const bytes = await readFile(output);
  assert.equal(bytes.includes('secret.txt'), false);
  const catalog = join(root, 'catalog.json');
  await writeFile(catalog, JSON.stringify({ version: 1, plugins: [] }));
  const installed = await loadInstalledPlugins(catalog, () => assert.fail('unexpected code'));
  const themes = createManagedThemes(installed.themes(createPluginRegistry()), root);
  const item = await themes.importArchive(context('builder'), bytes, null);
  assert.equal(item.manifest.id, example.id);
  assert.match(item.previewUrl, /^data:image\/gif/);
});

test('agent themes require a user run, persist selection without a desktop and protect builtins and replacements', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-agent-theme-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalog = join(root, 'catalog.json');
  await writeFile(catalog, JSON.stringify({ version: 1, plugins: [] }));
  const installed = await loadInstalledPlugins(catalog, () => assert.fail('unexpected code'));
  const builtin = installed.themes(createPluginRegistry());
  const themes = createManagedThemes(
    {
      ...builtin,
      reserved: (id) => id === 'official-default',
      catalog: async () => [
        {
          manifest: { ...manifest, id: 'official-default' },
          builtin: true,
          contentDigest: 'a'.repeat(64),
        },
      ],
    },
    root,
  );
  const ctx = { ...context('one'), principalId: 'one' };
  let text = 'import Tea Garden';
  const tools = createThemeTools(
    themes,
    () => ({
      get: async () => ({ purpose: 'main' }),
      humanInputsForRun: async () => [{ text }],
    }),
    async () => root,
  );
  const call = async (name, input, origin = {}) =>
    (
      await tools.invoke(ctx, {
        name,
        input,
        callId: '1',
        origin: { runId: 'r', conversationId: 'c', ...origin },
      })
    ).output;
  const file = join(root, 'tea.json');
  await writeFile(file, JSON.stringify({ ...manifest, name: 'Tea Garden' }));
  const args = { path: file, userQuote: text };
  assert.equal(
    (await call('theme_import', args, { freshBackground: true })).error,
    'main_chat_required',
  );
  assert.equal(
    (await call('theme_import', { ...args, userQuote: 'invented' })).error,
    'direct_user_instruction_required',
  );
  assert.equal(
    (await call('theme_import', { ...args, path: '../outside.zip' })).error,
    'use_workspace_zip_or_json',
  );
  assert.equal((await call('theme_import', { ...args, apply: false })).selected, false);
  const item = (await call('theme_list', {})).items.find((i) => !i.builtin);
  assert.equal(item.id, manifest.id);
  const changes = [];
  const stop = themes.subscribe(ctx, (event) => changes.push(event.type));
  assert.equal((await call('theme_import', { ...args, apply: false })).selected, false);
  assert.equal((await call('theme_list', {})).currentId, 'official-default');
  assert.equal((await call('theme_import', args)).selected, true);
  assert.equal((await call('theme_list', {})).currentId, item.id);
  text = 'switch to official-default';
  assert.equal(
    (await call('theme_apply', { id: 'official-default', userQuote: text })).selected,
    true,
  );
  text = 'delete official-default';
  assert.equal(
    (
      await call('theme_delete', {
        id: 'official-default',
        contentDigest: 'a'.repeat(64),
        userQuote: text,
      })
    ).error,
    'builtin_theme',
  );
  const deletion = { id: item.id, contentDigest: item.contentDigest, userQuote: '删除这个主题' };
  text = '不要删除这个主题';
  assert.equal((await call('theme_delete', deletion)).error, 'direct_user_instruction_required');
  await themes.apply(ctx, item.id, item.contentDigest);
  text = deletion.userQuote;
  assert.equal((await call('theme_delete', deletion)).deleted, true);
  text = args.userQuote;
  await call('theme_import', args);
  text = 'delete Tea Garden';
  assert.equal(
    (await call('theme_delete', { ...deletion, userQuote: text, contentDigest: 'b'.repeat(64) }))
      .error,
    'conflict',
  );
  await themes.apply(ctx, 'official-default', 'a'.repeat(64));
  text = '再试试';
  assert.equal((await call('theme_delete', { ...deletion, userQuote: text })).deleted, true);
  assert.equal((await call('theme_list', {})).items.length, 1);
  assert.ok(changes.length && changes.every((type) => type === 'theme.catalog'));
  stop();
});

test('managed imports validate dimensions and notify only after committed changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-images-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('qa');
  const events = [];
  const themes = createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  themes.subscribe(ctx, (event) => events.push(event.type));
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  const files = {};
  function asset() {
    const name = 'assets/test-' + Object.keys(files).length + '.gif';
    files[name] = gif;
    return name;
  }
  const mode = () => ({
    backgrounds: Object.fromEntries(
      ['chat', 'window', 'sidebar'].map((key) => [key, { image: asset() }]),
    ),
  });
  const theme = {
    ...manifest,
    light: mode(),
    dark: mode(),
    preview: asset(),
    decorations: { chatBottomRight: { image: asset() } },
  };
  const pack = () => zipSync({ 'theme.json': Buffer.from(JSON.stringify(theme)), ...files });
  files[theme.preview] = gif.subarray(0, 13);
  await assert.rejects(themes.importArchive(ctx, pack(), null), { code: 'invalid_request' });
  files[theme.preview] = Buffer.concat([gif.subarray(0, 26), Buffer.of(59)]);
  await assert.rejects(themes.importArchive(ctx, pack(), null), { code: 'invalid_request' });
  const large = Buffer.from(gif);
  large.writeUInt16LE(8193, 6);
  files[theme.preview] = large;
  await assert.rejects(themes.importArchive(ctx, pack(), null), { code: 'invalid_request' });
  assert.equal(events.length, 0);
  files[theme.preview] = gif;
  const item = await themes.importArchive(ctx, pack(), null);
  await themes.importArchive(ctx, pack(), null);
  await assert.rejects(themes.remove(ctx, manifest.id, 'a'.repeat(64)), { code: 'conflict' });
  await themes.remove(ctx, manifest.id, item.contentDigest);
  assert.deepEqual(events, ['theme.catalog', 'theme.catalog']);
});

test('local selection survives restart, protects replacements and resets only on active removal', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-current-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () => createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const themes = open(),
    ctx = context('one'),
    other = context('other');
  const changes = [];
  const stop = themes.subscribe(ctx, (event) => changes.push(event));
  themes.subscribe(other, () => assert.fail('cross-account notification'));
  const first = await themes.importArchive(ctx, archive(manifest), null);
  const second = await themes.importArchive(ctx, archive({ ...manifest, id: 'second' }), null);
  await themes.apply(ctx, manifest.id, first.contentDigest);
  await assert.rejects(themes.apply(ctx, 'second', second.contentDigest, first.contentDigest), {
    code: 'conflict',
  });
  assert.equal((await open().catalog(ctx)).currentId, manifest.id);
  assert.equal((await open().catalog(other)).currentId, 'official-default');
  await assert.rejects(themes.apply(ctx, manifest.id, second.contentDigest), { code: 'conflict' });
  await themes.remove(ctx, 'second', second.contentDigest);
  assert.equal((await themes.catalog(ctx)).currentId, manifest.id);
  await themes.remove(ctx, manifest.id, first.contentDigest);
  assert.equal((await open().catalog(ctx)).currentId, 'official-default');
  assert.equal(changes.length, 5);
  stop();
});
test('reading an incompatible archive never permits overwriting it without removal', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-legacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('qa');
  const open = () => createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const { assetDirectory } = await import('../../packages/plugin-sdk/dist/asset-packages.js');
  const dir = join(assetDirectory(root, ctx), manifest.id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'theme.zip');
  const legacy = archive({
    ...manifest,
    light: { backgrounds: { chat: { image: 'assets/a.webp', motion: 'assets/b.webp' } } },
  });
  await writeFile(file, legacy);
  for (const listed of [false, true]) {
    const themes = open();
    if (listed) assert.equal((await themes.catalog(ctx)).items[0].invalid, true);
    await assert.rejects(themes.importArchive(ctx, archive(manifest), null), { code: 'conflict' });
    assert.deepEqual(await readFile(file), Buffer.from(legacy));
  }
  const themes = open();
  const [broken] = (await themes.catalog(ctx)).items;
  await assert.rejects(themes.apply(ctx, manifest.id, broken.contentDigest), { code: 'conflict' });
  await themes.remove(ctx, manifest.id, broken.contentDigest);
  await themes.importArchive(ctx, archive(manifest), null);
  assert.equal((await themes.catalog(ctx)).items[0].manifest.name, manifest.name);
});

test('local preferences survive restart and are cleared on removal without a desktop', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-prefs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('qa'),
    other = context('other');
  const base = {
    manifest: { ...manifest, id: 'official-default' },
    contentDigest: 'a'.repeat(64),
    builtin: true,
  };
  const open = () =>
    createManagedThemes(
      { reserved: (id) => id === base.manifest.id, catalog: async () => [base] },
      root,
    );
  const themes = open();
  const { contentDigest } = await themes.importArchive(ctx, archive(manifest), null);
  const id = manifest.id;
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  const image = 'assets/wall.gif';
  const pack = (patch, files = {}) =>
    zipSync({
      'preferences.json': Buffer.from(JSON.stringify({ id, contentDigest, ...patch })),
      ...files,
    });
  const prefs = pack(
    { light: { image }, dark: null, colors: { accent: 'red', mainChatCardColor: 'default' } },
    { [image]: gif },
  );
  await themes.savePreferences(ctx, prefs);
  assert.deepEqual(
    Buffer.from(await open().preferences(ctx, id, contentDigest)),
    Buffer.from(prefs),
  );
  assert.equal((await themes.preferences(other, id, contentDigest)).length, 0);
  await assert.rejects(themes.savePreferences(other, prefs), { code: 'conflict' });
  await assert.rejects(themes.savePreferences(ctx, pack({ light: { image } })), {
    code: 'invalid_request',
  });
  await assert.rejects(themes.savePreferences(ctx, pack({ contentDigest: 'b'.repeat(64) })), {
    code: 'conflict',
  });
  await themes.apply(ctx, id, contentDigest);
  await themes.apply(ctx, base.manifest.id, base.contentDigest, contentDigest);
  assert.equal((await themes.catalog(ctx)).currentId, base.manifest.id);
  await assert.rejects(themes.apply(ctx, base.manifest.id, base.contentDigest, contentDigest), {
    code: 'conflict',
  });
  await themes.remove(ctx, id, contentDigest);
  await themes.importArchive(ctx, archive(manifest), null);
  assert.equal((await themes.preferences(ctx, id, contentDigest)).length, 0);
  await themes.savePreferences(ctx, prefs);
  await themes.savePreferences(ctx, pack({}));
  assert.equal((await themes.preferences(ctx, id, contentDigest)).length, 0);
});
test('rejects a PNG with intact dimensions and trailer but broken pixel data', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-png-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const themes = createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const image = 'assets/wall.png';
  const pixels = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
    'base64',
  );
  pixels.fill(0, 33, pixels.length - 12);
  const bytes = zipSync({
    'theme.json': Buffer.from(JSON.stringify({ ...manifest, preview: image })),
    [image]: pixels,
  });
  await assert.rejects(themes.importArchive(context('qa'), bytes, null), {
    code: 'invalid_request',
  });
});

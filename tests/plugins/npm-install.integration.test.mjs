import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { composePluginUi } from '@hh/plugin-sdk/browser';
import { pluginInstallCommand, pluginPackageSpec } from '@hh/contracts';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { installPluginPackage } from '../../apps/runtime-service/dist/install/harness-tools.js';
import { createGatewayClient, createChatClient } from '../../packages/client-sdk/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';

const exec = promisify(execFile);
const fixture = new URL('../fixtures/clock/', import.meta.url);
const spec = '@example/clock';
const version = '1.2.3';
const token = randomUUID();
const other = randomUUID();
const installPath = '/v1/plugins/install';
const tool = {
  name: 'the_time',
  description: 'Read fixture time',
  inputSchema: { type: 'object' },
};
const metadata = (name) => ({
  name,
  version,
  type: 'module',
  scripts: { postinstall: 'node -e "process.exit(1)"' },
  hhPlugin: { kind: 'extension', entry: 'index.js' },
});
function extension(id, fail = false) {
  return `export default {
    manifest:{id:${JSON.stringify(id)},version:'1.0.0',contractVersion:1,kind:'extension',implementation:'implemented',capabilities:['tools:register','http:register']},
    async create(ctx) {
      ctx.http.register({method:'GET',path:'/status',async handle(){return {body:ctx.request.scope}}});
      ctx.tools.register(${JSON.stringify(tool)}, async call=>({value:call.input.value,agent:ctx.request.scope.agentId}));
      return {async start(){if(${fail}) throw Error("internal failure");},async stop(){}};
    }
  };`;
}

async function registry(t) {
  const root = await testDirectory('hh-npm-registry-');
  await cp(fixture, join(root, 'package'), { recursive: true });
  const pkg = JSON.parse(await readFile(new URL('package.json', fixture), 'utf8'));
  // A failing postinstall proves that npm lifecycle scripts stay disabled.
  pkg.scripts = metadata(spec).scripts;
  await writeFile(join(root, 'package/package.json'), JSON.stringify(pkg));
  await exec('tar', ['-czf', 'clock.tgz', 'package'], { cwd: root });
  const archive = await readFile(join(root, 'clock.tgz'));
  const server = createServer((req, res) => {
    if (req.url === '/clock.tgz') return res.end(archive);
    if (decodeURIComponent(req.url) !== '/' + spec) {
      res.writeHead(404);
      return res.end('{}');
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        name: spec,
        'dist-tags': { latest: version },
        versions: {
          [version]: {
            ...pkg,
            dist: {
              tarball: url + 'clock.tgz',
              integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64'),
            },
          },
        },
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  t.after(() => server.close());
  return url;
}

async function runtime(t, installPluginPackage) {
  const root = await testDirectory('hh-installed-');
  const runtimeConfigPath = join(root, 'runtimes.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: [{ profileId: 'default', kind: 'codex', cwd: root }] }),
  );
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      storage: { dataRoot: root },
      accounts: [
        { tenantId: 'test', accountId: 'owner', token, manageHarnesses: true },
        { tenantId: 'test', accountId: 'member', token: other },
      ],
    },
  );
  let service;
  async function start() {
    service = await startRuntimeService(config, { installPluginPackage });
  }
  await start();
  t.after(() => service.stop());
  const gateway = (credential = token, agentId) =>
    createGatewayClient({ baseUrl: service.url, token: credential, agentId });
  const chat = (credential, agentId) =>
    createChatClient({
      request: (path, method = 'GET', body) =>
        gateway(credential, agentId).request(method, path, body),
    });
  const invoke = (name, input) =>
    gateway().request('POST', '/v1/runtime-tools/invoke', {
      name,
      input,
      callId: randomUUID(),
      runId: 'test',
    });
  return {
    gateway,
    chat,
    invoke,
    root,
    get url() {
      return service.url;
    },
    async restart() {
      await service.stop();
      await start();
    },
  };
}

test('only explicit package commands with a registry name and optional exact version match', () => {
  for (const text of [
    'hh install ' + spec,
    '帮我安装插件 ' + spec,
    '请安装 npm 插件 ' + spec,
    'install plugin ' + spec,
  ])
    assert.equal(pluginInstallCommand(text), spec);
  for (const name of [
    '--global',
    '../clock',
    'file:clock',
    'git+ssh://example.com/a',
    'clock@latest',
    'x@npm:clock',
    'x;echo',
    'pkg --force',
    '@scope/../file',
    'https://example.test/plugin.tgz',
  ])
    assert.equal(pluginPackageSpec(name), undefined);
  for (const text of [
    'explain hh install foo',
    '> hh install foo',
    'hh install a\nhh install b',
    'do not install plugin foo',
  ])
    assert.equal(pluginInstallCommand(text), undefined);
});

test('a real npm install enables a plugin in an initialized Runtime, persists it and keeps the existing tool catalog usable', async (t) => {
  const url = await registry(t);
  const installs = [];
  const f = await runtime(t, async (name, target) => {
    installs.push(name);
    await installPluginPackage(name, target, url);
  });
  const chat = f.chat();
  const definitions = () =>
    f
      .gateway()
      .request('GET', '/v1/runtime-extension')
      .then((d) => d.tools.map((v) => v.name));
  const page = async (client = chat) =>
    (await client.pluginUi('desktop')).items.find((item) => item.pluginId === 'test-clock');
  const asset = (item, file, credential = token) =>
    fetch(
      f.url +
        '/v1/plugins/test-clock/assets/' +
        item.version +
        '/' +
        item.activationId +
        '/' +
        file,
      { headers: { authorization: 'Bearer ' + credential } },
    );
  assert.equal(await page(), undefined);
  const before = await definitions();
  assert.ok(before.includes('plugins_execute') && before.includes('plugins_discover'));
  assert.deepEqual((await f.invoke('plugins_discover', {})).output, []);
  const { stdout } = await exec(
    process.execPath,
    ['packages/client-sdk/dist/cli.js', 'install', spec + '@' + version],
    { env: { ...process.env, HH_URL: f.url, HH_API_TOKEN: token, HH_AGENT_ID: 'default' } },
  );
  assert.deepEqual(JSON.parse(stdout), {
    name: spec,
    version,
    pluginId: 'test-clock',
    state: 'enabled',
  });
  assert.deepEqual(await definitions(), before);
  assert.deepEqual((await f.invoke('plugins_discover', {})).output, [
    { pluginId: 'test-clock', ...tool },
  ]);
  const call = () =>
    f.invoke('plugins_execute', {
      pluginId: 'test-clock',
      name: tool.name,
      arguments: { value: 42 },
    });
  assert.deepEqual((await call()).output, { agent: 'default', value: 42 });
  const status = await chat.pluginRequest('test-clock', 'GET', '/status');
  assert.equal(status.accountId, 'owner');
  assert.equal(status.agentId, 'default');
  assert.ok(Number.isSafeInteger(status.now));
  const item = await page();
  assert.equal(item.definition.entry, 'index.js');
  for (const [locale, label] of [
    ['en', 'Test clock'],
    ['zh-CN', '测试时钟'],
  ]) {
    const pages = composePluginUi('app.navigation', 'page', [], [item], locale);
    assert.equal(pages.items[0].label, label);
  }
  for (const file of ['index.js', 'style.css']) {
    const response = await asset(item, file);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), await readFile(new URL('ui/' + file, fixture), 'utf8'));
  }
  assert.equal((await asset(item, 'package.json')).status, 404);
  assert.equal((await asset(item, 'index.js', other)).status, 404);
  assert.equal(await page(f.chat(other)), undefined);
  assert.equal(
    (await chat.pluginCatalog()).find((item) => item.manifest.id === 'test-clock').installation
      .state,
    'loaded',
  );
  assert.ok(
    !(await f.chat(other).pluginCatalog()).some((item) => item.manifest.id === 'test-clock'),
  );
  const agent = await f.gateway().createAgent('Other');
  assert.ok(
    !(await f.chat(token, agent.agentId).plugins()).items.some(
      (item) => item.manifest.id === 'test-clock',
    ),
  );
  await chat.installPlugin(spec);
  await assert.rejects(chat.installPlugin(spec + '@1.0.0'), { status: 409 });
  await f.restart();
  assert.deepEqual((await call()).output, { agent: 'default', value: 42 });
  const restored = await page();
  assert.equal((await asset(restored, 'index.js')).status, 200);
  assert.equal((await asset(item, 'index.js')).status, 404);
  await chat.setPluginEnabled('test-clock', false);
  assert.equal(await page(), undefined);
  assert.equal((await asset(restored, 'index.js')).status, 404);
  assert.deepEqual((await f.invoke('plugins_discover', {})).output, []);
  await f.restart();
  assert.deepEqual((await f.invoke('plugins_discover', {})).output, []);
  await chat.installPlugin(spec);
  assert.deepEqual((await call()).output, { agent: 'default', value: 42 });
  assert.deepEqual(installs, [spec + '@' + version]);
  const reenabled = await page();
  assert.notEqual(reenabled.activationId, restored.activationId);
  const [directory] = await readdir(join(f.root, 'plugins/npm'));
  await writeFile(
    join(f.root, 'plugins/npm', directory, 'node_modules', spec, 'ui/style.css'),
    'tampered',
  );
  assert.equal((await asset(reenabled, 'style.css')).status, 503);
});

test('chat installation records the user command and receipt without dispatching a model, scopes authorization and rolls back failures', async (t) => {
  const calls = [];
  const f = await runtime(t, async (name, target) => {
    calls.push(name);
    const dir = join(target, 'node_modules', name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata(name)));
    await writeFile(
      join(dir, 'index.js'),
      extension(name === 'broken' ? 'broken' : 'test-clock', name === 'broken'),
    );
  });
  const chat = f.chat();
  await assert.rejects(f.chat(other).installPlugin('clock'), { status: 403 });
  await assert.rejects(chat.installPlugin('file:clock'), { status: 400 });
  await assert.rejects(f.gateway().request('POST', installPath, { spec: 'clock', path: 'file' }), {
    status: 400,
  });
  const { conversationId } = await chat.mainConversation();
  await assert.rejects(
    chat.installPluginFromChat(conversationId, 'Explain hh install clock', 'bad'),
    { status: 400 },
  );
  assert.deepEqual(calls, []);
  const submit = () => chat.installPluginFromChat(conversationId, '帮我安装插件 clock', 'first');
  const result = await submit();
  assert.equal(
    result.messages.find((m) => m.clientMessageId === 'first').text,
    '帮我安装插件 clock',
  );
  assert.match(result.messages.at(-1).text, /clock@1\.2\.3/);
  assert.equal(result.runs?.length ?? 0, 0);
  await submit();
  await Promise.all([chat.installPlugin('clock'), chat.installPlugin('clock')]);
  assert.deepEqual(calls, ['clock']);
  await assert.rejects(chat.installPlugin('duplicate'), { status: 409 });
  await assert.rejects(chat.installPlugin('broken'), { status: 503 });
  assert.ok(!(await chat.pluginCatalog()).some((item) => item.manifest.id === 'broken'));
  assert.equal((await readdir(join(f.root, 'plugins/npm'))).length, 1);
  assert.equal((await chat.pluginRequest('test-clock', 'GET', '/status')).accountId, 'owner');
});

test('invalid clock assets or a replacement contribution fail before publishing the plugin', async (t) => {
  let corrupt = true;
  const f = await runtime(t, async (name, target) => {
    const dir = join(target, 'node_modules', name);
    await cp(fixture, dir, { recursive: true });
    if (corrupt) {
      await writeFile(join(dir, 'ui/index.js'), 'tampered');
    } else {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
      Object.assign(pkg.hhPlugin.ui.contributions[0], { mode: 'replace', replaces: 'connections' });
      await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));
    }
  });
  const chat = f.chat();
  await assert.rejects(chat.installPlugin(spec), { status: 400 });
  corrupt = false;
  await assert.rejects(chat.installPlugin(spec), { status: 400 });
  assert.deepEqual(await readdir(join(f.root, 'plugins/npm')), []);
  assert.ok(!(await chat.pluginUi('desktop')).items.some((i) => i.pluginId === 'test-clock'));
});

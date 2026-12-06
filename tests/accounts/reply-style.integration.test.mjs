import { DatabaseSync } from 'node:sqlite';
import { openSqliteStorage } from '../../packages/storage/dist/index.js';
import { createAgentDirectory } from '../../packages/identity/dist/index.js';
import { prepareMainReplyStyle } from '../../apps/runtime-service/dist/bootstrap/conversations/reply-style.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createChatClient, createGatewayClient } from '../../packages/client-sdk/dist/index.js';
import { renderReplyStyle } from '../../packages/prompts/dist/index.js';
import { compileConversationContext } from '../../packages/context/dist/index.js';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';

test('style overrides survive base changes and restarts and are delivered only to Main', async (t) => {
  const root = await testDirectory('hh-reply-style-');
  const token = randomUUID();
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      debugExecution: 'echo',
      storage: { dataRoot: root },
      gateway: { port: 0 },
      accounts: [{ tenantId: 'test', accountId: 'owner', token }],
    },
    { cwd: root },
  );
  const observed = Promise.withResolvers();
  let service = await startRuntimeService(config, {
    context: {
      supportsIncrementalHistory: true,
      async compile(ctx, input) {
        const pack = await compileConversationContext(ctx, input);
        if (input.trigger.text === 'Style smoke check') observed.resolve(pack);
        return pack;
      },
    },
  });
  t.after(() => service.stop());
  function client(agentId) {
    return createChatClient({
      request: (path, method = 'GET', body) =>
        createGatewayClient({ baseUrl: service.url, token, agentId }).request(method, path, body),
    });
  }
  const api = client('default');
  const scope = { tenantId: 'test', accountId: 'owner', agentId: 'default' };
  const ctx = { scope, principalId: 'owner', requestId: 'r', traceId: 't' };
  const message = {
    role: 'user',
    messageId: 'm',
    seq: 1,
    text: 'Hello',
    createdAt: new Date().toISOString(),
  };
  const compile = async (style, previous, purpose = 'main') =>
    compileConversationContext(ctx, {
      agentDefinition: { workspace: root, scope, name: 'hi' },
      conversation: { conversationId: purpose, purpose },
      messages: [message],
      trigger: message,
      replyStyleText:
        style === undefined
          ? undefined
          : Object.keys(style).length
            ? await renderReplyStyle(style)
            : '',
      previousContextSnapshot: previous,
    });
  assert.deepEqual(await api.replyStyle(), {});
  const initial = await compile({});
  assert.doesNotMatch(initial.instruction, /### Reply style/);
  await Promise.all([
    api.changeReplyStyle({ key: 'emoji', value: 'more' }),
    api.changeReplyStyle({ key: 'voice', value: 'professional' }),
  ]);
  const options = await api.replyStyle();
  assert.deepEqual(options, { voice: 'professional', emoji: 'more' });
  const gateway = createGatewayClient({ baseUrl: service.url, token, agentId: 'default' });
  const chat = await gateway.main();
  await gateway.send(chat.conversationId, 'Style smoke check', randomUUID());
  const actual = await Promise.race([
    observed.promise,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Missing compiled turn')), 5000);
      timer.unref();
    }),
  ]);
  assert.match(actual.instruction, /exacting AI consultant/);
  assert.match(actual.instruction, /Use emoji more often/);
  const pack = await compile(options, initial.contextSnapshot);
  assert.match(pack.instruction, /exacting AI consultant/);
  assert.match(pack.continuation, /Use emoji more often/);
  assert.doesNotMatch(pack.instruction, /Use emoji sparingly/);
  const unavailable = await compile(undefined, pack.contextSnapshot);
  assert.equal(unavailable.contextSnapshot['Reply style'], pack.contextSnapshot['Reply style']);
  assert.doesNotMatch(unavailable.continuation, /Reply style/);
  assert.doesNotMatch(
    (await compile(options, unavailable.contextSnapshot)).continuation,
    /Reply style/,
  );
  assert.doesNotMatch(
    (await compile(options, pack.contextSnapshot)).continuation,
    /### Reply style/,
  );
  for (const purpose of ['goal', 'history']) {
    const other = await compile(options, undefined, purpose);
    const baseline = await compile({}, undefined, purpose);
    assert.equal(other.instruction, baseline.instruction);
    assert.equal(other.continuation, baseline.continuation);
  }
  await api.changeReplyStyle({ key: 'voice', value: 'efficient' });
  await service.stop();
  service = await startRuntimeService(config);
  assert.deepEqual(await api.replyStyle(), { voice: 'efficient', emoji: 'more' });
  const second = await api.createAgent('Other', 'other-style');
  assert.deepEqual(await client(second.agentId).replyStyle(), {});
  await assert.rejects(api.changeReplyStyle({ key: 'visual', value: 'more' }));
  await assert.rejects(api.changeReplyStyle({ key: 'emoji', value: 'injected prose' }));
  const inherited = await api.changeReplyStyle({ key: 'emoji', value: null });
  assert.deepEqual(inherited, { voice: 'efficient' });
  assert.match(
    (await compile(inherited, pack.contextSnapshot)).continuation,
    /Use emoji sparingly/,
  );
  const cleared = await api.changeReplyStyle({ key: 'voice', value: 'default' });
  assert.deepEqual(cleared, {});
  assert.match(
    (await compile(cleared, pack.contextSnapshot)).continuation,
    /Reply style\s+\(cleared\)/,
  );
});

test('legacy partial and unknown style fields never require a migration or a write on read', async (t) => {
  const dir = await testDirectory('hh-legacy-style-');
  const storage = await openSqliteStorage({ dataRoot: dir });
  const second = new DatabaseSync(storage.databasePath);
  t.after(async () => {
    second.close();
    await storage.close();
  });
  const directory = createAgentDirectory(storage);
  const ctx = {
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    principalId: 'owner',
    requestId: 'test',
    traceId: 'test',
  };
  const record = ['agent_config_variables', 'agent.main.expression_style'];
  const readRaw = () => storage.transaction(ctx, (tx) => tx.get(...record));
  assert.deepEqual(await directory.readReplyStyle(ctx), {});
  assert.equal(await readRaw(), null);
  await storage.transaction(ctx, (tx) =>
    tx.put(record[0], {
      id: record[1],
      expectedRevision: null,
      value: { voice: 'unknown-voice', emoji: 'more', future: 'keep' },
    }),
  );
  const before = await readRaw();
  // WAL permits this SELECT even while another connection holds the writer lock.
  second.exec('BEGIN IMMEDIATE');
  try {
    assert.deepEqual(await directory.readReplyStyle(ctx), { emoji: 'more' });
  } finally {
    second.exec('ROLLBACK');
  }
  assert.deepEqual(await readRaw(), before);
  assert.deepEqual(await directory.changeReplyStyle(ctx, { key: 'voice', value: 'professional' }), {
    voice: 'professional',
    emoji: 'more',
  });
  assert.equal((await readRaw()).value.future, 'keep');
});

test('optional style falls back on failure or timeout; a later turn can recover', async () => {
  assert.equal(await prepareMainReplyStyle(async () => ({})), '');
  assert.equal(
    await prepareMainReplyStyle(async () => {
      throw new Error('read failed');
    }),
    undefined,
  );
  const pending = Promise.withResolvers();
  let signal;
  const timed = await prepareMainReplyStyle((s) => {
    signal = s;
    return pending.promise;
  });
  assert.ok(signal.aborted);
  assert.equal(timed, undefined);
  pending.reject(new Error('read failed after deadline'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(
    await prepareMainReplyStyle(async () => ({ voice: 'professional' })),
    /exacting AI consultant/,
  );
});

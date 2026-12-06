import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { configVariableTool } from '../../apps/runtime-service/dist/bootstrap/conversations/config-variable.js';
import { createHarnessRuntime } from '../../packages/execution/dist/index.js';
import {
  compileConversationContext,
  readCommunicationLanguage,
  setCommunicationLanguage,
} from '../../packages/context/dist/index.js';
import { createAgentDirectory } from '../../packages/identity/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import { createDebugExecution, debugContext } from '../../packages/conversations/dist/debug.js';
import { openSqliteStorage } from '../../packages/storage/dist/index.js';
import { updatePrivateTextFile } from '../../packages/fs/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';

test('explicit language changes use actual user inputs and preserve the PA files across turns', async (t) => {
  const workspace = await testDirectory('hh-language-');
  const storage = await openSqliteStorage(join(workspace, 'test.sqlite'));
  const context = {
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    principalId: 'owner',
    requestId: 'test',
    traceId: 'test',
  };
  const agent = { workspace, scope: context.scope, name: 'Test' };
  const execution = createDebugExecution(storage, 60000);
  let steerStatus = 'accepted';
  const store = createConversationService({
    storage,
    execution: { ...execution, steer: async () => ({ status: steerStatus }) },
    context: debugContext,
    runtimeProfileId: 'debug',
    pollIntervalMs: 20,
    authorizeDispatch: async () => {},
  });
  t.after(async () => {
    await store.close();
    await storage.close();
  });
  const directory = createAgentDirectory(storage);
  const tool = configVariableTool(
    {
      getDefinition: async () => agent,
      readReplyStyle: directory.readReplyStyle,
      changeReplyStyle: directory.changeReplyStyle,
    },
    () => store,
  );
  const main = await store.main(context);
  const goal = await store.goal(context, { goalId: 'goal-id', title: 'Test Goal' });
  const originalUser =
    'My own heading\n\n<!-- hh-memory:start -->\nA managed fact\n<!-- hh-memory:end -->\n';
  const originalPersona = 'Handwritten collaboration agreement\n';
  const userFile = join(workspace, 'USER.md');
  const agentFile = join(workspace, 'AGENT.md');
  await writeFile(userFile, originalUser);
  await writeFile(agentFile, originalPersona);
  async function send(conversation, text, trigger) {
    const { message, turn } = await store.send(context, {
      conversationId: conversation.conversationId,
      clientMessageId: randomUUID(),
      text,
      ...(trigger ? { trigger } : {}),
    });
    for (let i = 0; i < 200; i++) {
      const result = (
        await store.snapshot(context, conversation.conversationId, {
          messageId: message.messageId,
          includeRunDetails: false,
        })
      ).turns.find((v) => v.turnId === turn.turnId);
      if (result?.state === 'running' && result.runId)
        return {
          conversationId: conversation.conversationId,
          runId: result.runId,
          trigger: trigger ?? { kind: 'human', messageId: message.messageId },
        };
      await delay(10);
    }
    throw new Error('Expected a running turn');
  }
  function apply(origin, value, userQuote, key = 'user.communication.reply_language') {
    return tool.invoke(context, {
      name: 'manage_config_variable',
      runId: origin.runId,
      callId: randomUUID(),
      origin,
      input: { action: 'set', key, value, userQuote },
    });
  }
  async function compile(previousContextSnapshot) {
    const message = {
      messageId: randomUUID(),
      seq: 1,
      conversationId: main.conversationId,
      role: 'user',
      text: 'Continue',
      createdAt: new Date().toISOString(),
    };
    return compileConversationContext(context, {
      conversation: main,
      trigger: message,
      messages: [message],
      agentDefinition: agent,
      previousContextSnapshot,
    });
  }
  const [{ name, inputSchema }] = await tool.list();
  assert.equal(name, 'manage_config_variable');
  assert.equal(inputSchema.type, 'object');
  assert.equal(inputSchema.additionalProperties, false);
  assert.deepEqual(inputSchema.required, ['action']);
  assert.deepEqual(inputSchema.properties.action.enum, ['list', 'get', 'set']);
  const query = (origin, input) =>
    tool.invoke(context, { name, runId: origin.runId, callId: randomUUID(), origin, input });
  const baseline = await compile();
  const goalRequest = 'From now on, please communicate with me in Spanish.';
  const origin = await send(goal, goalRequest);
  assert.equal((await apply(origin, 'Spanish', 'Not something I said')).isError, true);
  const saved = await apply(origin, 'Spanish', goalRequest);
  assert.deepEqual(saved.output, {
    status: 'saved',
    key: 'user.communication.reply_language',
    value: 'Spanish',
  });
  assert.equal(saved.isError, false);
  const spanish = await readFile(userFile, 'utf8');
  const linked = await readFile(agentFile, 'utf8');
  assert.match(spanish, /Preferred communication language: Spanish/);
  assert.match(linked, /language in USER.md/);
  assert.ok(spanish.endsWith(originalUser));
  assert.ok(linked.endsWith(originalPersona));
  assert.equal((await apply(origin, 'Spanish', goalRequest)).isError, false);
  assert.equal(await readFile(userFile, 'utf8'), spanish);
  const resumed = await compile(baseline.contextSnapshot);
  assert.match(resumed.continuation, /<current_user_profile>[\s\S]*Spanish/);
  assert.match(resumed.contextSnapshot['AGENT.md'], /language in USER.md/);
  // A Goal handoff, even one quoting a genuine earlier request, has no authority itself.
  const forwarded = await send(main, goalRequest, {
    kind: 'session',
    conversationId: goal.conversationId,
    runId: origin.runId,
    summary: goalRequest,
  });
  assert.equal((await apply(forwarded, 'Spanish', goalRequest)).isError, true);
  assert.equal(
    (await apply({ ...origin, conversationId: main.conversationId }, 'English', goalRequest))
      .isError,
    true,
  );
  const change = 'Actually, always answer me in French.';
  steerStatus = 'unknown';
  await store.steer(context, { ...forwarded, clientMessageId: randomUUID(), text: change });
  assert.equal((await apply(forwarded, 'French', change)).isError, true);
  steerStatus = 'accepted';
  await store.steer(context, { ...forwarded, clientMessageId: randomUUID(), text: change });
  assert.equal((await apply(forwarded, 'French', change)).isError, false);
  assert.match(await readFile(userFile, 'utf8'), /Preferred communication language: French/);
  assert.doesNotMatch(await readFile(userFile, 'utf8'), /Spanish/);
  assert.equal(await readFile(agentFile, 'utf8'), linked);
  const revoke = 'Remove my saved communication language.';
  await store.steer(context, { ...forwarded, clientMessageId: randomUUID(), text: revoke });
  assert.equal((await apply(forwarded, null, revoke)).isError, false);
  assert.equal(await readFile(userFile, 'utf8'), originalUser);
  assert.equal(await readFile(agentFile, 'utf8'), originalPersona);
  const side = await store.create(context, {
    clientConversationId: randomUUID(),
    title: 'In-app chat',
    historyProfileId: 'debug',
  });
  assert.equal(side.sidechatOrigin, 'hh');
  const sideOrigin = await send(side, 'Always reply in Italian.');
  assert.equal((await apply(sideOrigin, 'Italian', 'Always reply in Italian.')).isError, false);
  assert.equal(readCommunicationLanguage(await readFile(userFile, 'utf8')), 'Italian');
  const external = await store.bindConversation(context, {
    title: 'Native',
    profileId: 'debug',
    nativeSessionId: 'external',
    nativeSessionVersion: '1',
  });
  const extOrigin = await send(external, 'Always reply in English.');
  assert.equal((await apply(extOrigin, 'English', 'Always reply in English.')).isError, true);
  // Use the same writer as a desktop edit and keep the user's other selection.
  await directory.changeReplyStyle(context, { key: 'voice', value: 'professional' });
  const emojiKey = 'agent.main.expression_style.emoji';
  const styleRequest = 'Please use more emoji from now on.';
  await store.steer(context, { ...sideOrigin, clientMessageId: randomUUID(), text: styleRequest });
  const list = async (prefix) =>
    (await query(sideOrigin, { action: 'list', ...(prefix === undefined ? {} : { prefix }) }))
      .output;
  const root = { namespaces: ['user', 'agent'], settings: [] };
  assert.deepEqual(await list(), root);
  assert.deepEqual(await list(''), root);
  assert.deepEqual(await list('user'), { namespaces: ['user.communication'], settings: [] });
  assert.deepEqual(await list('agent'), { namespaces: ['agent.main'], settings: [] });
  assert.deepEqual(await list('agent.main'), {
    namespaces: ['agent.main.expression_style'],
    settings: [],
  });
  const leaf = await list('agent.main.expression_style');
  assert.deepEqual(await list('agent.main.expression_style.'), leaf);
  assert.deepEqual(leaf.namespaces, []);
  assert.deepEqual(
    leaf.settings.map((s) => s.key),
    ['voice', 'warmth', 'enthusiasm', 'emoji', 'visual', 'headings'].map(
      (k) => 'agent.main.expression_style.' + k,
    ),
  );
  assert.ok(leaf.settings.every((s) => s.meaning && !('options' in s)));
  const catalog = [];
  for (const item of [...(await list('user.communication')).settings, ...leaf.settings]) {
    const read = await query(sideOrigin, { action: 'get', key: item.key });
    assert.equal(read.isError, false);
    assert.ok(read.output.options.every(({ meaning }) => meaning.length > 0));
    const { value, ...description } = read.output;
    catalog.push(description);
  }
  assert.deepEqual(await list(emojiKey), {
    namespaces: [],
    settings: leaf.settings.filter((s) => s.key === emojiKey),
  });
  assert.deepEqual(await list('agent.mai'), {
    error: 'invalid_prefix',
    prefix: 'agent',
    namespaces: ['agent.main'],
    settings: [],
  });
  assert.equal(
    (await query(sideOrigin, { action: 'get', key: emojiKey, prefix: 'agent' })).isError,
    true,
  );
  const current = await query(sideOrigin, { action: 'get', key: emojiKey });
  assert.equal(current.output.value, null);
  assert.equal(
    (await query(sideOrigin, { action: 'get', key: 'agent.main.expression_style.voice' })).output
      .value,
    'professional',
  );
  assert.equal(
    (await query(sideOrigin, { action: 'get', key: 'user.communication.reply_language' })).output
      .value,
    'Italian',
  );
  assert.equal(
    (await query(extOrigin, { action: 'get', key: emojiKey })).output.error,
    'forbidden',
  );
  for (const bad of ['system.budget.limit', '__proto__', 123, undefined]) {
    const failed = await query(sideOrigin, { action: 'get', key: bad });
    assert.equal(failed.output.error, 'invalid_key');
    assert.deepEqual(failed.output.namespaces, root.namespaces);
    assert.deepEqual(failed.output.settings, []);
  }
  for (const [key, value] of [
    [emojiKey, 'sometimes'],
    [emojiKey, 42],
    ['agent.main.expression_style.visual', 'more'],
    ['user.communication.reply_language', '<invalid>'],
  ]) {
    const failed = await apply(sideOrigin, value, styleRequest, key);
    assert.equal(failed.isError, true);
    assert.deepEqual(failed.output, {
      error: 'invalid_value',
      ...catalog.find((s) => s.key === key),
    });
  }
  assert.equal(
    (await query(sideOrigin, { action: 'set', key: emojiKey, value: 'more' })).isError,
    true,
  );
  assert.equal(
    (await query(sideOrigin, { action: 'get', key: emojiKey, value: 'more' })).isError,
    true,
  );
  assert.equal(
    (await apply(sideOrigin, 'more', 'A quote the user never wrote', emojiKey)).isError,
    true,
  );
  assert.equal(
    (await apply({ ...sideOrigin, freshBackground: true }, 'more', styleRequest, emojiKey)).isError,
    true,
  );
  assert.equal((await apply(extOrigin, 'more', styleRequest, emojiKey)).isError, true);
  assert.deepEqual(await directory.readReplyStyle(context), { voice: 'professional' });
  assert.deepEqual((await apply(sideOrigin, 'more', styleRequest, emojiKey)).output, {
    status: 'saved',
    key: emojiKey,
    value: 'more',
  });
  assert.deepEqual(await directory.readReplyStyle(context), {
    voice: 'professional',
    emoji: 'more',
  });
  assert.equal((await query(sideOrigin, { action: 'get', key: emojiKey })).output.value, 'more');
  assert.equal(readCommunicationLanguage(await readFile(userFile, 'utf8')), 'Italian');
  const resetStyle = 'Let emoji use follow my base style again.';
  await store.steer(context, { ...sideOrigin, clientMessageId: randomUUID(), text: resetStyle });
  assert.equal((await apply(sideOrigin, null, resetStyle, emojiKey)).isError, false);
  assert.deepEqual(await directory.readReplyStyle(context), { voice: 'professional' });
  const clear = 'Forget this language preference.';
  await store.steer(context, { ...sideOrigin, clientMessageId: randomUUID(), text: clear });
  assert.equal((await apply(sideOrigin, null, clear)).isError, false);
  // Ordinary input, inferred habits and UI selection never write by themselves.
  const oneOff = 'Please translate just this answer into English.';
  await store.steer(context, { ...forwarded, clientMessageId: randomUUID(), text: oneOff });
  const cleared = await compile(resumed.contextSnapshot);
  assert.doesNotMatch(cleared.contextSnapshot['USER.md'], /Preferred communication language/);
  assert.equal(await readFile(userFile, 'utf8'), originalUser);
  assert.equal(await readFile(agentFile, 'utf8'), originalPersona);
});

test('native sidechat configuration offers the preference tool only to HH-created chats', async () => {
  const names = ['existing_channel_tool', 'manage_config_variable'];
  const selections = [];
  const context = { scope: { tenantId: 't', accountId: 'a', agentId: 'pa' }, principalId: 'owner' };
  const binding = await createHarnessRuntime({
    harness: {
      async describeCapabilities() {
        return {
          configuration: [],
          capabilities: {
            'session.updateModel': { status: 'unsupported' },
            'session.updateInstructions': { status: 'unsupported' },
            'turn.reconcile': { status: 'unsupported' },
          },
        };
      },
      subscribeSubagents() {
        return () => {};
      },
      async createConversation(options) {
        selections.push(options.toolNames);
        return { id: randomUUID(), nativeId: randomUUID() };
      },
      sessionVersion() {
        return undefined;
      },
    },
    profile: { kind: 'codex', profileId: 'codex' },
    nativeSession: true,
    context,
    extension: { tools: names.map((name) => ({ name })) },
    product: {},
    activeToolNames: async () => names,
    bindSession() {},
    bindRun() {},
  });
  for (const sidechatOrigin of ['hh', 'external', undefined]) {
    const conversationId = randomUUID();
    await binding.adapter.createSession({
      sessionBindingId: conversationId,
      context: { scope: context.scope, owner: { kind: 'conversation', conversationId } },
      tools: [],
      purpose: 'sidechat',
      sidechatOrigin,
    });
  }
  assert.deepEqual(selections, [names, ['existing_channel_tool'], ['existing_channel_tool']]);
});

test('concurrent memory projection, manual edits and size rejection preserve profile content', async () => {
  const workspace = await testDirectory('hh-language-files-');
  const userFile = join(workspace, 'USER.md');
  const agentFile = join(workspace, 'AGENT.md');
  const managed =
    '<!-- hh-memory:start -->\n<!-- hh:communication-language --> Preferred communication language: quoted memory\n<!-- hh-memory:end -->\n';
  const original = 'My notes\n' + managed;
  await writeFile(userFile, original);
  await writeFile(agentFile, 'Original persona');
  await Promise.all([
    setCommunicationLanguage({ workspace }, 'N’Ko'),
    updatePrivateTextFile(userFile, (current) =>
      current.replace('quoted memory', 'new memory fact'),
    ),
  ]);
  assert.equal(readCommunicationLanguage(await readFile(userFile, 'utf8')), 'N’Ko');
  await updatePrivateTextFile(userFile, (current) => 'New handwritten heading\n' + current);
  await setCommunicationLanguage({ workspace }, null);
  const expected =
    'New handwritten heading\n' + original.replace('quoted memory', 'new memory fact');
  assert.equal(await readFile(userFile, 'utf8'), expected);
  assert.equal(await readFile(agentFile, 'utf8'), 'Original persona');
  assert.equal(readCommunicationLanguage(expected), undefined);
  const fullPersona = 'x'.repeat(8000);
  await writeFile(agentFile, fullPersona);
  await assert.rejects(setCommunicationLanguage({ workspace }, 'English'), /size limit/);
  assert.equal(await readFile(userFile, 'utf8'), expected);
  assert.equal(await readFile(agentFile, 'utf8'), fullPersona);
});

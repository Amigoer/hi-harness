import assert from 'node:assert/strict';
import { createHarnessRuntime, runHarnessInference } from '@hh/execution';
import { readFile, writeFile, mkdir, unlink, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import test from 'node:test';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRuntimeHost } from '../apps/runtime-service/dist/harnesses.js';
import { createRuntimeConversationService } from '../packages/conversations/dist/index.js';
import { openSqliteStorage } from '../packages/storage/dist/index.js';
import { createSubagentResults } from '../apps/runtime-service/dist/bootstrap/subagent-results.js';
async function probe(t, mode) {
  const active = mode !== 'idle';
  const background = mode === 'background';
  const root = await mkdtemp(join(tmpdir(), 'hh-native-child-')),
    home = join(root, 'home'),
    cwd = join(root, 'workspace');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(home, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const auth = JSON.parse(
    await readFile(
      join(process.env.HH_LIVE_CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'),
      'utf8',
    ),
  );
  if (auth.auth_mode !== 'chatgpt') throw Error('Existing ChatGPT login required for live test');
  auth.tokens.refresh_token = '';
  await writeFile(join(home, 'auth.json'), JSON.stringify(auth), { mode: 0o600 });
  await writeFile(
    join(home, 'config.toml'),
    'model="gpt-6.1-sol"\n[features]\nplugins=false\napps=false\n',
  );
  const childRelease = join(cwd, 'release-child');
  let parentWaiting = false;
  const parentRelease = Promise.withResolvers();
  const marker = 'CHILD_RESULT_' + randomUUID();
  await writeFile(join(cwd, 'read-only-evidence.txt'), marker);
  const context = {
    scope: { tenantId: 'acceptance', accountId: 'isolated', agentId: 'probe' },
    principalId: 'owner',
    requestId: 'probe',
    traceId: 'probe',
  };
  const storage = await openSqliteStorage({ dataRoot: join(root, 'data') });
  const activities = [],
    spoken = [],
    errors = [];
  let bridge;
  const host = createRuntimeHost({
    bindRuntime: createHarnessRuntime,
    completeInference: runHarnessInference,
    profiles: [
      {
        profileId: 'codex',
        kind: 'codex',
        hostId: 'local',
        scope: context.scope,
        principalId: 'owner',
        driver: {
          kind: 'codex',
          options: {
            cwd,
            env: { ...process.env, CODEX_HOME: home },
            model: 'gpt-6.1-sol',
            approvalPolicy: 'never',
            sandbox: 'read-only',
            networkAccess: false,
            timeoutMs: 120000,
          },
        },
      },
    ],
    tools: {
      list: async () => [
        ...(active
          ? [
              {
                name: 'hold_parent',
                description:
                  'Wait for the host to observe the child result while this turn remains running.',
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              },
            ]
          : []),
        {
          name: 'speak',
          description: 'Deliver a concise result to the user. Local acceptance capture only.',
          inputSchema: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
            additionalProperties: false,
          },
        },
      ],
      invoke: async (_, call) => {
        if (call.name === 'hold_parent') {
          parentWaiting = true;
          await parentRelease.promise;
          return {
            callId: call.callId,
            output: { status: background ? 'receipt_accepted' : 'receipt_queued' },
          };
        }
        spoken.push({ at: Date.now(), ...call });
        return { callId: call.callId, output: { status: 'delivered' } };
      },
    },
    systemPrompt:
      'You are running an isolated native subagent lifecycle acceptance. Follow the user task. Child agents only return their requested evidence. The parent must return promptly after spawning, and must NOT wait or poll. When the host later delivers a subagent completion receipt, read the referenced result file and call speak with the evidence marker exactly once. Never send external messages or modify other files.',
    onSubagentActivity: async (c, a) => {
      activities.push({ at: Date.now(), ...a });
      await bridge.observe(c, a);
    },
    onSubagentError: (e) => errors.push(String(e)),
  });
  const bundle = createRuntimeConversationService({
    storage,
    runtimes: host,
    runtimeProfileId: 'codex',
  });
  bridge = createSubagentResults({
    storage,
    runtimes: host,
    conversations: bundle.conversations,
    directory: join(root, 'results'),
    onError: (e) => errors.push(String(e)),
  });
  let evidence;
  try {
    const main = await bundle.conversations.main(context);
    await bundle.conversations.send(context, {
      conversationId: main.conversationId,
      clientMessageId: randomUUID(),
      text: `Spawn one native subagent named delayed_probe. Tell it to wait until ${childRelease} exists using a read-only shell loop, then read ${join(cwd, 'read-only-evidence.txt')} and return its exact content as its final answer. Only the test host creates the release file; neither parent nor child may create it. Do not give it the marker yourself. You must immediately finish this turn with STARTED after spawning; do not wait or poll and do not call speak now. The host will wake you when it finishes.`,
    });
    await t.waitFor(
      async () => {
        const snapshot = await bundle.conversations.snapshot(context);
        assert.equal(snapshot.turns[0]?.state, 'succeeded');
      },
      { timeout: 60000, interval: 200 },
    );
    if (active) {
      const input = {
        conversationId: main.conversationId,
        clientMessageId: randomUUID(),
        text: 'Call hold_parent now. If it returns receipt_accepted, read the child-result receipt in this turn and call speak exactly once. If it returns receipt_queued, just finish with ACK; do not read or deliver the child result yet. Do not start another child.',
      };
      if (background)
        await bundle.conversations.deliver(context, {
          ...input,
          wake: 'now',
          trigger: { kind: 'platform', sourceId: 'busy-fixture', summary: 'Background acceptance' },
        });
      else await bundle.conversations.send(context, input);
      await t.waitFor(() => assert.ok(parentWaiting, 'parent must enter hold_parent'), {
        timeout: 60000,
        interval: 200,
      });
    }
    // Release the child only after the parent is demonstrably idle or blocked in its second turn.
    assert.equal(spoken.length, 0, 'the child result must not be delivered before release');
    await writeFile(childRelease, 'ready');
    if (active) {
      await t.waitFor(
        async () => {
          const snapshot = await bundle.conversations.snapshot(context);
          const receipt = snapshot.messages.find((m) => m.sourceRef?.startsWith('subagent:'));
          assert.ok(receipt, 'the child receipt must arrive while the parent is held');
          assert.equal(snapshot.turns[1]?.state, 'running');
          assert.equal(spoken.length, 0, 'delivery must wait for the held parent');
          if (background) {
            assert.equal(receipt.steering?.receipt.status, 'accepted');
            assert.equal(receipt.steering.runId, snapshot.turns[1].runId);
          } else {
            assert.equal(
              receipt.steering,
              undefined,
              'background results must not steer human work',
            );
            assert.equal(snapshot.turns[2]?.state, 'queued');
          }
        },
        { timeout: 60000, interval: 200 },
      );
      parentRelease.resolve();
    }
    const until = Date.now() + 150000;
    let snap;
    while (Date.now() < until) {
      snap = await bundle.conversations.snapshot(context);
      if (
        spoken.length &&
        snap.turns.every((t) => ['succeeded', 'failed', 'cancelled'].includes(t.state))
      )
        break;
      await new Promise((r) => setTimeout(r, 500));
    }
    snap = await bundle.conversations.snapshot(context);
    evidence = { marker, activities, spoken, errors, turns: snap.turns, messages: snap.messages };
    await writeFile(join(root, 'result.json'), JSON.stringify(evidence, null, 2));
    if (spoken.length !== 1 || !JSON.stringify(spoken[0]).includes(marker))
      throw Error('Expected exactly one delivered marker');
    if (
      snap.turns.length !== (mode === 'human' ? 3 : 2) ||
      snap.turns.some((t) => t.state !== 'succeeded')
    )
      throw Error('Unexpected parent turns: ' + JSON.stringify(snap.turns));
    if (errors.length) throw Error(errors.join('; '));
    const receipt = snap.messages.find((m) => m.sourceRef?.startsWith('subagent:'));
    if (background && receipt?.steering?.receipt.status !== 'accepted')
      throw Error('Expected in-flight steering');
    if (!background && receipt?.steering) throw Error('Expected queued wake, not steering');
  } finally {
    parentRelease.resolve();
    await bridge.close();
    await bundle.close();
    await host.close();
    await storage.close();
    await unlink(join(home, 'auth.json'));
  }
}
for (const [mode, behavior] of [
  ['idle', 'wakes idle parent'],
  ['human', 'queues behind busy human parent'],
  ['background', 'steers busy background parent'],
])
  test(
    `real Codex child completion ${behavior} and delivers once`,
    { skip: process.env.HH_LIVE_SUBAGENTS !== '1', timeout: 180000 },
    async (t) => probe(t, mode),
  );

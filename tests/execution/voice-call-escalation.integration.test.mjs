import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { allowsFreshBackgroundTool } from '../../packages/contracts/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import {
  createRuntimeSecretStore,
  createScopedSecretStore,
} from '../../packages/credentials/dist/index.js';
import { createVoiceCallService } from '../../packages/notifications/dist/index.js';
import { createVoiceCallToolService } from '../../packages/tools/dist/index.js';
import { createRuntimeVoiceCalls } from '../../apps/runtime-service/dist/bootstrap/conversations/voice-calls.js';

const context = {
  scope: { tenantId: 'test', accountId: 'alice', agentId: 'pa' },
  principalId: 'alice',
  requestId: 'req-1',
  traceId: 'trace-1',
};

const humanOrigin = {
  conversationId: 'conv-main',
  runId: 'run-1',
  trigger: { kind: 'human', messageId: 'msg-1' },
};

async function startMockVoiceServer(t) {
  const state = {
    calls: [],
    twilioStatus: 'no-answer',
    webhookStatus: 'no_answer',
    failNextWith: null,
    delayMs: 0,
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');

    if (state.delayMs > 0 && req.method === 'POST') {
      await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    }

    if (req.method === 'GET' && req.url?.startsWith('/voice-status/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: state.webhookStatus }));
      return;
    }

    if (req.method === 'POST' && req.url?.startsWith('/voice-webhook')) {
      const payload = JSON.parse(body);
      state.calls.push({ kind: 'webhook', url: req.url, payload, headers: req.headers });
      if (state.failNextWith) {
        const code = state.failNextWith;
        state.failNextWith = null;
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'simulated_failure' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ providerCallId: `wh_${state.calls.length}` }));
      return;
    }

    if (req.method === 'POST' && req.url?.endsWith('/Calls.json')) {
      const params = new URLSearchParams(body);
      const entry = {
        kind: 'twilio',
        url: req.url,
        to: params.get('To'),
        from: params.get('From'),
        twiml: params.get('Twiml'),
        headers: req.headers,
      };
      state.calls.push(entry);
      if (state.failNextWith) {
        const code = state.failNextWith;
        state.failNextWith = null;
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 21211, message: 'Invalid number' }));
        return;
      }
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sid: `CA_${state.calls.length}`, status: 'queued' }));
      return;
    }

    if (req.method === 'GET' && req.url?.includes('/Calls/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: state.twilioStatus }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
  };
}

function extractSixDigitCode(spokenText) {
  const digits = spokenText.match(/\d/g);
  assert.ok(digits && digits.length >= 6, `Expected 6-digit verification code in: ${spokenText}`);
  return digits.slice(0, 6).join('');
}

async function createFixture(t, mockServer, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'hh-voice-call-'));
  const storage = await openSqliteStorage({ dataRoot: directory });
  const secretFile = join(directory, 'auth', 'voice-calls.json');
  const rawSecrets = createRuntimeSecretStore(secretFile);

  const harness = {
    now: new Date(2026, 10, 23, 14, 0, 0),
    outputQuiet: {
      reviewModel: null,
      dailyLimit: 12,
      cooldownMinutes: 5,
      quietEnabled: true,
      quietStart: 22,
      quietStartMinute: 0,
      quietEnd: 8,
      quietEndMinute: 0,
      mutedItems: [],
    },
    conditionVerdict: { pending: true },
    pendingApprovals: [],
    runMap: new Map([
      ['run-1', { conversationId: 'conv-main' }],
      ['run-2', { conversationId: 'conv-main' }],
    ]),
    scheduled: new Map(),
    outcomes: [],
  };

  function makeService() {
    return createVoiceCallService({
      storage,
      secrets: {
        read: (ctx, key) =>
          createScopedSecretStore(rawSecrets, ctx, 'notifications', 'voice-call').read(key),
        write: (ctx, key, value) =>
          createScopedSecretStore(rawSecrets, ctx, 'notifications', 'voice-call').write(key, value),
        delete: (ctx, key) =>
          createScopedSecretStore(rawSecrets, ctx, 'notifications', 'voice-call').delete(key),
      },
      now: () => harness.now,
      verificationCooldownMs: options.verificationCooldownMs ?? 0,
      statusPollDelaysMs: [50],
      getOutputSettings: async () => harness.outputQuiet,
      resolveRun: async (_ctx, runId) => harness.runMap.get(runId) ?? null,
      listPendingApprovalsForConversation: async (_ctx, _convId, runId) =>
        runId
          ? harness.pendingApprovals.filter((item) => item.runId === runId)
          : harness.pendingApprovals,
      isConditionStillPending: async () => harness.conditionVerdict,
      onCallOutcome: (_ctx, record) => {
        harness.outcomes.push(record);
      },
      schedule(_ctx, key, atIso, callback) {
        harness.scheduled.set(key, { atIso, callback });
      },
      cancel(_ctx, key) {
        harness.scheduled.delete(key);
      },
    });
  }

  let service = makeService();
  t.after(async () => {
    await service.close();
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function fireDueTimers() {
    for (const [key, entry] of [...harness.scheduled.entries()]) {
      if (Date.parse(entry.atIso) <= +harness.now) {
        harness.scheduled.delete(key);
        await entry.callback();
      }
    }
    for (let i = 0; i < 100 && !service.isIdle(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async function setupVerifiedWebhook(
    phoneNumber = '+14155550199',
    endpointPath = '/voice-webhook',
    statusUrl,
  ) {
    await service.settings(context, {
      phoneNumber,
      provider: {
        id: 'webhook',
        config: {
          endpointUrl: `${mockServer.baseUrl}${endpointPath}`,
          ...(statusUrl ? { statusUrl } : {}),
        },
        secrets: {
          authToken: 'secret-webhook-token',
          signingSecret: 'secret-hmac-key',
        },
      },
    });
    const started = await service.startVerification(context);
    assert.ok(started.verificationId);
    const verifyCall = mockServer.state.calls.at(-1);
    const code = extractSixDigitCode(verifyCall.payload.message);
    await service.confirmVerification(context, { code });
    return service.settings(context, { enabled: true });
  }

  return {
    directory,
    secretFile,
    storage,
    harness,
    get service() {
      return service;
    },
    async restart() {
      await service.close();
      harness.scheduled.clear();
      service = makeService();
      await service.resume(context);
      return service;
    },
    fireDueTimers,
    setupVerifiedWebhook,
  };
}

test('P0: registered tool catalog always mounts voice tools, while live session exposure and background authorization are enforced', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  const tools = createVoiceCallToolService(fx.service);

  // Fresh background sessions must disallow all voice call tools.
  assert.equal(allowsFreshBackgroundTool('voice_call_watch_approval'), false);
  assert.equal(allowsFreshBackgroundTool('voice_call_schedule_urgent'), false);
  assert.equal(allowsFreshBackgroundTool('voice_call_cancel'), false);

  // Registered catalog MUST include all 3 tools even while calls are disabled, preventing "Session tool not mounted".
  const registered = await tools.list(context, 'native', 'registered');
  assert.deepEqual(registered.map((tool) => tool.name).sort(), [
    'voice_call_cancel',
    'voice_call_schedule_urgent',
    'voice_call_watch_approval',
  ]);

  // Per-session tool list remains empty until enabled & verified.
  assert.deepEqual(await tools.list(context, 'run-1'), []);

  await fx.setupVerifiedWebhook();
  const activeTools = await tools.list(context, 'run-1');
  assert.equal(activeTools.length, 3);

  // Isolated fresh background run is rejected at invocation time.
  const freshDenied = await tools.invoke(context, {
    name: 'voice_call_schedule_urgent',
    callId: 'c1',
    runId: 'run-bg',
    origin: { ...humanOrigin, freshBackground: true },
    input: { category: 'urgent_alert' },
  });
  assert.equal(freshDenied.isError, true);
  assert.equal(freshDenied.output.error, 'tool_not_available_in_fresh_session');

  // Non-human background trigger is rejected at invocation time.
  const eventDenied = await tools.invoke(context, {
    name: 'voice_call_schedule_urgent',
    callId: 'c2',
    runId: 'run-ev',
    origin: {
      conversationId: 'conv-main',
      runId: 'run-ev',
      trigger: { kind: 'event', sourceId: 'e1', summary: 'event' },
    },
    input: { category: 'urgent_alert', itemRef: { type: 'task', id: 'task-1' } },
  });
  assert.equal(eventDenied.isError, true);
  assert.equal(eventDenied.output.error, 'forbidden');
});

test('P0: provider credential isolation and verification trust boundary reset on destination or provider change', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);

  await fx.setupVerifiedWebhook('+14155550199', '/voice-webhook-a');
  const secretRawBefore = await readFile(fx.secretFile, 'utf8');
  assert.ok(secretRawBefore.includes('secret-webhook-token'));

  // Changing webhook endpoint URL invalidates verification, disables calls, AND deletes the old destination secret.
  const moved = await fx.service.settings(context, {
    provider: {
      id: 'webhook',
      config: { endpointUrl: `${mockServer.baseUrl}/voice-webhook-b` },
    },
  });
  assert.equal(moved.phoneNumberVerified, false);
  assert.equal(moved.enabled, false);
  assert.equal(moved.provider.configuredSecrets.authToken, false);
  assert.equal(moved.provider.configuredSecrets.signingSecret, false);

  // Old destination secret was purged and is NOT reused for the new endpoint.
  const secretRawAfter = await readFile(fx.secretFile, 'utf8');
  assert.ok(!secretRawAfter.includes('secret-webhook-token'));

  // Start verification on endpoint B, then switch endpoint before confirming -> stale code must be rejected.
  await fx.service.startVerification(context);
  const codeB = extractSixDigitCode(mockServer.state.calls.at(-1).payload.message);
  await fx.service.settings(context, {
    provider: {
      id: 'webhook',
      config: { endpointUrl: `${mockServer.baseUrl}/voice-webhook-c` },
    },
  });
  await assert.rejects(
    () => fx.service.confirmVerification(context, { code: codeB }),
    /No active phone verification|changed/,
  );
});

test('P0: concurrent verification requests enforce rate limiting atomically and place only one call', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  mockServer.state.delayMs = 40;
  const fx = await createFixture(t, mockServer, { verificationCooldownMs: 60_000 });

  await fx.service.settings(context, {
    phoneNumber: '+14155550199',
    provider: {
      id: 'webhook',
      config: { endpointUrl: `${mockServer.baseUrl}/voice-webhook` },
    },
  });

  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => fx.service.startVerification(context)),
  );
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 4);
  assert.equal(mockServer.state.calls.length, 1);
  for (const failure of rejected) {
    assert.equal(failure.reason.code, 'rate_limited');
  }
});

test('P1: run-scoped watch expires on run terminal while conversation-scoped watch persists; delay updates reschedule and cancelled escalations reopen', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  await fx.setupVerifiedWebhook();
  const tools = createVoiceCallToolService(fx.service);

  // Default tool watch is run-scoped (bound to run-1) with 2-minute delay.
  const watchRes = await tools.invoke(context, {
    name: 'voice_call_watch_approval',
    callId: 'tc-1',
    runId: 'run-1',
    origin: humanOrigin,
    input: { delayMinutes: 2 },
  });
  assert.equal(watchRes.isError, false);
  assert.equal(watchRes.output.scope, 'run');

  // Finish run-1 -> run-scoped watch must expire automatically.
  await fx.service.onRunEvent(context, 'run-1', { type: 'terminal', state: 'succeeded' });

  // Now run-2 in the SAME conversation requests approval -> must use global default (10 min), NOT run-1's 2 min!
  const startMs = +fx.harness.now;
  await fx.service.onRunEvent(context, 'run-2', {
    type: 'approval_required',
    approvalRef: 'ref-r2',
    request: { id: 'apr-r2', title: 'Approve' },
  });
  const activeRun2 = (await fx.service.listCalls(context, { state: 'active' })).items[0];
  assert.equal(Date.parse(activeRun2.scheduledFor), startMs + 10 * 60_000);

  // P1: Updating global approvalDelayMinutes from 10 -> 1 updates the existing scheduled call!
  await fx.service.settings(context, { events: { approvalDelayMinutes: 1 } });
  const rescheduled = await fx.service.getCall(context, activeRun2.callId);
  assert.equal(Date.parse(rescheduled.scheduledFor), startMs + 1 * 60_000);

  // P1: Cancelling and re-creating a watch for the same pending approval reopens the cancelled record!
  await fx.service.cancelCall(context, activeRun2.callId);
  const afterCancel = await fx.service.getCall(context, activeRun2.callId);
  assert.equal(afterCancel.state, 'cancelled');

  fx.harness.pendingApprovals = [{ runId: 'run-2', approvalRef: 'ref-r2', approvalId: 'apr-r2' }];
  await fx.service.setWatch(context, {
    conversationId: 'conv-main',
    scope: 'run',
    runId: 'run-2',
    category: 'approval_pending',
    delayMinutes: 3,
  });
  const reopened = await fx.service.getCall(context, activeRun2.callId);
  assert.equal(reopened.state, 'scheduled');

  const callsBefore = mockServer.state.calls.length;
  fx.harness.now = new Date(+fx.harness.now + 3 * 60_000);
  await fx.fireDueTimers();
  assert.equal(mockServer.state.calls.length, callsBefore + 1);
  assert.equal((await fx.service.getCall(context, activeRun2.callId)).state, 'placed');
});

test('P1: revalidates condition before dialing for non-approval categories and skips unverifiable conditions', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  await fx.setupVerifiedWebhook();
  const baseCalls = mockServer.state.calls.length;

  // Completed task -> cancelled before dialing.
  fx.harness.conditionVerdict = { pending: false, reason: 'already_handled' };
  const resolvedTaskCall = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    itemRef: { type: 'task', id: 'task-done' },
  });
  assert.equal(resolvedTaskCall.state, 'cancelled');
  assert.equal(resolvedTaskCall.reason, 'already_handled');
  assert.equal(mockServer.state.calls.length, baseCalls);

  // Unverifiable condition -> skipped before dialing.
  fx.harness.conditionVerdict = { pending: false, reason: 'unverifiable_condition' };
  const unverifiableCall = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    dedupeKey: 'alert:unverifiable',
  });
  assert.equal(unverifiableCall.state, 'skipped');
  assert.equal(unverifiableCall.reason, 'unverifiable_condition');
  assert.equal(mockServer.state.calls.length, baseCalls);
});

test('P2: restart recovers pending calls without redialing dialing calls AND resumes status polling for placed calls', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);

  await fx.setupVerifiedWebhook(
    '+14155550199',
    '/voice-webhook',
    `${mockServer.baseUrl}/voice-status/{providerCallId}`,
  );

  // Place a call that stays in 'placed' before restart.
  mockServer.state.webhookStatus = 'answered';
  const placed = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    dedupeKey: 'alert:poll-after-restart',
  });
  assert.equal(placed.state, 'placed');

  // Inject an interrupted dialing record into storage & active index.
  await fx.storage.transaction(context, async (tx) => {
    await tx.put('voice-call-requests', {
      id: 'vc_mid_crash',
      expectedRevision: null,
      value: {
        callId: 'vc_mid_crash',
        principalId: context.principalId,
        idempotencyKey: 'crash-idem',
        category: 'urgent_alert',
        triggerSource: 'agent_request',
        state: 'dialing',
        scheduledFor: fx.harness.now.toISOString(),
        createdAt: fx.harness.now.toISOString(),
        updatedAt: fx.harness.now.toISOString(),
        attemptedAt: fx.harness.now.toISOString(),
      },
    });
    const idx = await tx.get('voice-call-active-index', context.principalId);
    await tx.put('voice-call-active-index', {
      id: context.principalId,
      expectedRevision: idx?.revision ?? null,
      value: { ids: ['vc_mid_crash', ...(idx?.value.ids ?? [])] },
    });
  });

  const callsBeforeRestart = mockServer.state.calls.length;
  await fx.restart();

  // Interrupted dialing call becomes unknown_outcome and is never redialed.
  const crashed = await fx.service.getCall(context, 'vc_mid_crash');
  assert.equal(crashed.state, 'unknown_outcome');
  assert.equal(crashed.reason, 'unknown_after_restart');
  assert.equal(mockServer.state.calls.length, callsBeforeRestart);

  // Resumed status poll completes the placed call to answered.
  fx.harness.now = new Date(+fx.harness.now + 1_000);
  await fx.fireDueTimers();
  const afterPoll = await fx.service.getCall(context, placed.callId);
  assert.equal(afterPoll.state, 'answered');

  // Active list is now empty while history still contains the answered call.
  assert.equal((await fx.service.listCalls(context, { state: 'active' })).items.length, 0);
  const history = await fx.service.listCalls(context, { limit: 10 });
  assert.ok(
    history.items.some((item) => item.callId === placed.callId && item.state === 'answered'),
  );
});

test('deduplicates repeated approval events, omits sensitive text, enforces quiet hours, and cancels on approval_resolved or kill switch', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  await fx.setupVerifiedWebhook();
  const baseCalls = mockServer.state.calls.length;

  // Duplicate approval_required events schedule only one call and spoken text omits sensitive details.
  const sensitiveEvent = {
    type: 'approval_required',
    approvalRef: 'ref-priv',
    request: {
      id: 'apr-priv',
      title: 'ROTATE_PROD_SECRET_TOKEN',
      command: 'secret-cmd --token=DO_NOT_SPEAK',
    },
  };
  await fx.service.onRunEvent(context, 'run-1', sensitiveEvent);
  await fx.service.onRunEvent(context, 'run-1', sensitiveEvent);
  assert.equal((await fx.service.listCalls(context, { state: 'active' })).items.length, 1);

  fx.harness.now = new Date(+fx.harness.now + 10 * 60_000);
  await fx.fireDueTimers();
  assert.equal(mockServer.state.calls.length, baseCalls + 1);
  const spoken = mockServer.state.calls.at(-1).payload.message;
  assert.ok(!spoken.includes('ROTATE_PROD_SECRET_TOKEN'));
  assert.ok(!spoken.includes('DO_NOT_SPEAK'));

  // approval_resolved before due time cancels the scheduled call.
  await fx.service.onRunEvent(context, 'run-1', {
    type: 'approval_required',
    approvalRef: 'ref-done',
    request: { id: 'apr-done', title: 'Approve' },
  });
  await fx.service.onRunEvent(context, 'run-1', {
    type: 'approval_resolved',
    approvalRef: 'ref-done',
    decision: 'allow',
  });
  fx.harness.now = new Date(+fx.harness.now + 15 * 60_000);
  await fx.fireDueTimers();
  assert.equal(mockServer.state.calls.length, baseCalls + 1);

  // Quiet hours skips due call without dialing.
  fx.harness.now = new Date(2026, 10, 23, 23, 0, 0);
  const quietSkipped = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    dedupeKey: 'alert:quiet-skip',
  });
  assert.equal(quietSkipped.state, 'skipped');
  assert.equal(quietSkipped.reason, 'quiet_hours');
  assert.equal(mockServer.state.calls.length, baseCalls + 1);

  // Turning calls off cancels pending scheduled calls immediately.
  fx.harness.now = new Date(2026, 10, 23, 15, 0, 0);
  const pending = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 20,
    dedupeKey: 'alert:kill-switch',
  });
  assert.equal(pending.state, 'scheduled');
  await fx.service.settings(context, { enabled: false });
  const cancelled = await fx.service.getCall(context, pending.callId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.reason, 'settings_disabled');
});

test('immediate urgent_alert without itemRef dials even when clock advances between reads while delayed ones remain unverifiable', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const root = await mkdtemp(join(tmpdir(), 'hh-voice-clock-'));
  const storage = await openSqliteStorage({ dataRoot: root });
  const secrets = createRuntimeSecretStore(join(root, 'auth', 'voice-calls.json'));
  t.after(async () => {
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });

  // Clock advances by 5ms on every read, simulating a tick between timestamp captures.
  let currentMs = new Date(2026, 10, 23, 14, 0, 0, 0).getTime();
  const timers = new Map();
  const runtimeVoiceCalls = createRuntimeVoiceCalls({
    storage,
    secrets,
    conversations: {
      snapshot: async () => ({ turns: [] }),
      notifyRunUpdated: async () => {},
    },
    scheduler: () => ({
      clock: {
        schedule(_ctx, key, atMs, callback) {
          timers.set(key, { atMs, callback });
        },
        cancel(_ctx, key) {
          timers.delete(key);
        },
      },
    }),
    now: () => {
      const reading = new Date(currentMs);
      currentMs += 5;
      return reading;
    },
  });
  t.after(async () => {
    await runtimeVoiceCalls.close();
  });

  await runtimeVoiceCalls.settings(context, {
    phoneNumber: '+14155550199',
    provider: {
      id: 'webhook',
      config: { endpointUrl: `${mockServer.baseUrl}/voice-webhook` },
      secrets: { signingSecret: 'clock-secret' },
    },
  });
  await runtimeVoiceCalls.startVerification(context);
  const code = extractSixDigitCode(mockServer.state.calls.at(-1).payload.message);
  await runtimeVoiceCalls.confirmVerification(context, { code });
  await runtimeVoiceCalls.settings(context, {
    enabled: true,
    quietHours: { mode: 'off' },
    events: { urgentAlert: true },
  });

  const callsBefore = mockServer.state.calls.length;
  const immediate = await runtimeVoiceCalls.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    dedupeKey: 'alert:immediate-advancing-clock',
  });
  assert.equal(immediate.scheduledFor, immediate.createdAt);
  assert.equal(immediate.state, 'placed');
  assert.equal(mockServer.state.calls.length, callsBefore + 1);

  const delayed = await runtimeVoiceCalls.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 1,
    dedupeKey: 'alert:delayed-advancing-clock',
  });
  assert.equal(delayed.state, 'scheduled');
  assert.ok(Date.parse(delayed.scheduledFor) > Date.parse(delayed.createdAt));

  currentMs = Date.parse(delayed.scheduledFor) + 1_000;
  for (const [key, timer] of [...timers.entries()]) {
    if (timer.atMs <= currentMs) {
      timers.delete(key);
      await timer.callback();
    }
  }
  const skipped = await runtimeVoiceCalls.getCall(context, delayed.callId);
  assert.equal(skipped.state, 'skipped');
  assert.equal(skipped.reason, 'unverifiable_condition');
  assert.equal(mockServer.state.calls.length, callsBefore + 1);
});

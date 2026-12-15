import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import {
  createRuntimeSecretStore,
  createScopedSecretStore,
} from '../../packages/credentials/dist/index.js';
import { createVoiceCallService } from '../../packages/notifications/dist/index.js';
import { createVoiceCallToolService } from '../../packages/tools/dist/index.js';

const context = {
  scope: { tenantId: 'test', accountId: 'alice', agentId: 'pa' },
  principalId: 'alice',
  requestId: 'req-1',
  traceId: 'trace-1',
};

const origin = {
  conversationId: 'conv-main',
  runId: 'run-1',
  trigger: { kind: 'human', messageId: 'msg-1' },
};

async function startMockVoiceServer(t) {
  const state = {
    calls: [],
    twilioStatus: 'no-answer',
    failNextWith: null,
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');

    if (req.method === 'POST' && req.url === '/voice-webhook') {
      const payload = JSON.parse(body);
      state.calls.push({ kind: 'webhook', payload, headers: req.headers });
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

async function createFixture(t, mockServer) {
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
    pendingCondition: true,
    runMap: new Map([['run-1', { conversationId: 'conv-main' }]]),
    scheduled: new Map(),
    outcomes: [],
    approvalResolvedCount: 0,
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
      verificationCooldownMs: 0,
      statusPollDelaysMs: [50],
      getOutputSettings: async () => harness.outputQuiet,
      resolveRun: async (_ctx, runId) => harness.runMap.get(runId) ?? null,
      isConditionStillPending: async () => harness.pendingCondition,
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

  async function setupVerifiedWebhook(phoneNumber = '+14155550199') {
    await service.settings(context, {
      phoneNumber,
      provider: {
        kind: 'webhook',
        endpointUrl: `${mockServer.baseUrl}/voice-webhook`,
        authToken: 'secret-webhook-token',
        signingSecret: 'secret-hmac-key',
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

test('calls are off by default, require phone verification, redact secrets, and reset verification on phone change', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  const tools = createVoiceCallToolService(fx.service);

  const initial = await fx.service.settings(context);
  assert.equal(initial.enabled, false);
  assert.equal(initial.phoneNumberVerified, false);
  assert.deepEqual(await tools.list(context), []);

  // Cannot enable before verifying phone number.
  await fx.service.settings(context, {
    phoneNumber: '+14155550199',
    provider: {
      kind: 'webhook',
      endpointUrl: `${mockServer.baseUrl}/voice-webhook`,
      authToken: 'top-secret-token',
    },
  });
  await assert.rejects(
    () => fx.service.settings(context, { enabled: true }),
    /Verify your phone number/,
  );

  // Start verification -> wrong code rejected -> right code succeeds.
  await fx.service.startVerification(context);
  const verifyPayload = mockServer.state.calls.at(-1).payload;
  assert.equal(verifyPayload.kind, 'verification');
  const code = extractSixDigitCode(verifyPayload.message);

  await assert.rejects(
    () =>
      fx.service.confirmVerification(context, { code: code === '000000' ? '111111' : '000000' }),
    /Invalid verification code/,
  );

  const verified = await fx.service.confirmVerification(context, { code });
  assert.equal(verified.phoneNumberVerified, true);
  assert.ok(verified.verifiedAt);
  assert.equal(verified.provider.hasAuthToken, true);
  assert.ok(!JSON.stringify(verified).includes('top-secret-token'));

  const enabled = await fx.service.settings(context, { enabled: true });
  assert.equal(enabled.enabled, true);
  const listedTools = await tools.list(context);
  assert.deepEqual(listedTools.map((tool) => tool.name).sort(), [
    'voice_call_cancel',
    'voice_call_schedule_urgent',
    'voice_call_watch_approval',
  ]);

  // Verify secrets live in SecretStore file, not in settings view.
  const secretRaw = await readFile(fx.secretFile, 'utf8');
  assert.ok(secretRaw.includes('top-secret-token'));

  // Changing phone number immediately invalidates verification and turns calls off.
  const changed = await fx.service.settings(context, { phoneNumber: '+14155550188' });
  assert.equal(changed.phoneNumberVerified, false);
  assert.equal(changed.enabled, false);
  assert.deepEqual(await tools.list(context), []);
});

test('delayed approval watch calls once when still pending, deduplicates repeated events, and omits sensitive content', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  await fx.setupVerifiedWebhook();
  const tools = createVoiceCallToolService(fx.service);

  // User asks agent: "If this task needs my approval and I haven't responded in 10 minutes, call me."
  const watchRes = await tools.invoke(context, {
    name: 'voice_call_watch_approval',
    callId: 'tool-call-1',
    runId: 'run-1',
    origin,
    input: { delayMinutes: 10 },
  });
  assert.equal(watchRes.isError, false);

  const callsBeforeApproval = mockServer.state.calls.length;
  const approvalEvent = {
    type: 'approval_required',
    approvalRef: 'ref-1',
    request: {
      id: 'apr-1',
      title: 'SUPER_SECRET_DB_PASSWORD_ROTATION',
      command: 'rotate --secret=DO_NOT_SPEAK_THIS',
    },
  };
  await fx.service.onRunEvent(context, 'run-1', approvalEvent);
  // Duplicate event must not schedule or dial a second call.
  await fx.service.onRunEvent(context, 'run-1', approvalEvent);

  const active = await fx.service.listCalls(context, { state: 'active' });
  assert.equal(active.items.length, 1);
  assert.equal(active.items[0].state, 'scheduled');
  assert.equal(active.items[0].approvalId, 'apr-1');
  assert.equal(mockServer.state.calls.length, callsBeforeApproval);

  // Advance clock 10 minutes and fire due timer.
  fx.harness.now = new Date(+fx.harness.now + 10 * 60_000);
  await fx.fireDueTimers();

  assert.equal(mockServer.state.calls.length, callsBeforeApproval + 1);
  const placedPayload = mockServer.state.calls.at(-1).payload;
  assert.equal(placedPayload.category, 'approval_pending');
  assert.match(placedPayload.message, /approval/i);
  assert.ok(!placedPayload.message.includes('SUPER_SECRET_DB_PASSWORD_ROTATION'));
  assert.ok(!placedPayload.message.includes('DO_NOT_SPEAK_THIS'));

  const updated = await fx.service.getCall(context, active.items[0].callId);
  assert.equal(updated.state, 'placed');
  assert.equal(updated.providerCallId, 'wh_2');
  // Call never counts as approval.
  assert.equal(fx.harness.approvalResolvedCount, 0);
});

test('skips call when approval is already handled before due time or during quiet hours', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  await fx.setupVerifiedWebhook();
  const baseCalls = mockServer.state.calls.length;

  // Case 1: approval_resolved cancels scheduled call before timer fires.
  await fx.service.onRunEvent(context, 'run-1', {
    type: 'approval_required',
    approvalRef: 'ref-cancel',
    request: { id: 'apr-cancel', title: 'Approve' },
  });
  await fx.service.onRunEvent(context, 'run-1', {
    type: 'approval_resolved',
    approvalRef: 'ref-cancel',
    decision: 'allow',
  });
  fx.harness.now = new Date(+fx.harness.now + 15 * 60_000);
  await fx.fireDueTimers();
  assert.equal(mockServer.state.calls.length, baseCalls);
  const listAfterResolve = await fx.service.listCalls(context);
  assert.equal(listAfterResolve.items[0].state, 'cancelled');
  assert.equal(listAfterResolve.items[0].reason, 'already_handled');

  // Case 2: condition becomes handled by due time even without approval_resolved event.
  fx.harness.pendingCondition = false;
  await fx.service.onRunEvent(context, 'run-1', {
    type: 'approval_required',
    approvalRef: 'ref-recheck',
    request: { id: 'apr-recheck', title: 'Approve' },
  });
  fx.harness.now = new Date(+fx.harness.now + 15 * 60_000);
  await fx.fireDueTimers();
  assert.equal(mockServer.state.calls.length, baseCalls);

  // Case 3: quiet hours suppresses call at due time.
  fx.harness.pendingCondition = true;
  fx.harness.now = new Date(2026, 10, 23, 23, 0, 0); // inside 22:00-08:00 inherited quiet hours
  const quietRecord = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    conversationId: 'conv-main',
    dedupeKey: 'alert:quiet-test',
  });
  assert.equal(quietRecord.state, 'skipped');
  assert.equal(quietRecord.reason, 'quiet_hours');
  assert.equal(mockServer.state.calls.length, baseCalls);
});

test('restart recovers pending scheduled calls without duplicating and never redials interrupted dialing calls', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);
  await fx.setupVerifiedWebhook();
  const baseCalls = mockServer.state.calls.length;

  // Schedule an approval call due in 10 minutes, then simulate a Runtime restart.
  await fx.service.onRunEvent(context, 'run-1', {
    type: 'approval_required',
    approvalRef: 'ref-restart',
    request: { id: 'apr-restart', title: 'Approve' },
  });
  const scheduled = (await fx.service.listCalls(context, { state: 'scheduled' })).items[0];
  assert.ok(scheduled);

  // Also inject a persisted dialing record to simulate a crash mid-HTTP call.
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
  });

  // Restart service and resume.
  await fx.restart();
  const crashed = await fx.service.getCall(context, 'vc_mid_crash');
  assert.equal(crashed.state, 'unknown_outcome');
  assert.equal(crashed.reason, 'unknown_after_restart');
  // Never redialed!
  assert.equal(mockServer.state.calls.length, baseCalls);

  // Scheduled call fires exactly once after advancing clock past due time.
  fx.harness.now = new Date(+fx.harness.now + 10 * 60_000);
  await fx.fireDueTimers();
  assert.equal(mockServer.state.calls.length, baseCalls + 1);
  const afterRestart = await fx.service.getCall(context, scheduled.callId);
  assert.equal(afterRestart.state, 'placed');
});

test('records failure and unanswered Twilio status outcomes visibly and turning calls off cancels pending calls', async (t) => {
  const mockServer = await startMockVoiceServer(t);
  const fx = await createFixture(t, mockServer);

  // Configure Twilio provider pointing to local mock server.
  await fx.service.settings(context, {
    phoneNumber: '+14155550199',
    provider: {
      kind: 'twilio',
      accountSid: 'AC_LOCAL_TEST',
      fromNumber: '+14155550100',
      baseUrl: mockServer.baseUrl,
      authToken: 'twilio-secret',
    },
  });
  await fx.service.startVerification(context);
  const verifyTwiml = mockServer.state.calls.at(-1).twiml;
  const code = extractSixDigitCode(verifyTwiml);
  await fx.service.confirmVerification(context, { code });
  await fx.service.settings(context, { enabled: true });

  // 1) Failed call records failed outcome cleanly.
  mockServer.state.failNextWith = 400;
  const failed = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    conversationId: 'conv-main',
    dedupeKey: 'alert:fail-1',
  });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.reason, 'provider_error');
  assert.equal(failed.errorCode, 'twilio_21211');
  assert.ok(fx.harness.outcomes.some((o) => o.callId === failed.callId && o.state === 'failed'));

  // 2) Placed Twilio call polls status and records unanswered outcome.
  mockServer.state.twilioStatus = 'no-answer';
  const placed = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 0,
    conversationId: 'conv-main',
    dedupeKey: 'alert:unanswered-1',
  });
  assert.equal(placed.state, 'placed');

  fx.harness.now = new Date(+fx.harness.now + 1_000);
  await fx.fireDueTimers();
  const polled = await fx.service.getCall(context, placed.callId);
  assert.equal(polled.state, 'unanswered');
  assert.ok(
    fx.harness.outcomes.some((o) => o.callId === placed.callId && o.state === 'unanswered'),
  );

  // 3) Turning calls off immediately cancels pending scheduled calls.
  const pending = await fx.service.scheduleCall(context, {
    category: 'urgent_alert',
    delayMinutes: 30,
    conversationId: 'conv-main',
    dedupeKey: 'alert:pending-disable',
  });
  assert.equal(pending.state, 'scheduled');
  await fx.service.settings(context, { enabled: false });
  const cancelled = await fx.service.getCall(context, pending.callId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.reason, 'settings_disabled');
});

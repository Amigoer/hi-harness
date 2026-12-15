import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient, createGatewayClient } from '../../packages/client-sdk/dist/index.js';

test('voice call settings, verification, test call, persistence across restart, and account isolation over Gateway', async (t) => {
  const received = [];
  const voiceServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    received.push({ headers: req.headers, payload });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ providerCallId: `e2e_call_${received.length}` }));
  });
  await new Promise((resolve) => voiceServer.listen(0, '127.0.0.1', resolve));
  const voiceEndpoint = `http://127.0.0.1:${voiceServer.address().port}/voice`;

  const root = await mkdtemp(join(tmpdir(), 'hh-voice-e2e-'));
  const accounts = ['alice', 'bob'].map((accountId) => ({
    accountId,
    tenantId: 'default',
    token: randomUUID(),
  }));
  const config = readConfig(
    {},
    { version: 1, storage: { dataRoot: root }, gateway: { port: 0 }, accounts },
  );

  let service;
  t.after(async () => {
    await service?.stop();
    await new Promise((resolve) => voiceServer.close(resolve));
    await rm(root, { recursive: true, force: true });
  });

  service = await startRuntimeService(config);
  const makeChat = (account) => {
    const gw = createGatewayClient({ baseUrl: service.url, token: account.token });
    return createChatClient({
      request: (path, method, body) => gw.request(method, path, body),
    });
  };

  const alice = makeChat(accounts[0]);
  const bob = makeChat(accounts[1]);

  // 1) Defaults off.
  const defaults = await alice.voiceCallSettings();
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.phoneNumberVerified, false);

  // 2) Configure provider + phone number and verify via mock voice call.
  const secretToken = 'e2e-synthetic-voice-token';
  const saved = await alice.saveVoiceCallSettings({
    phoneNumber: '+14155550199',
    locale: 'en',
    provider: {
      kind: 'webhook',
      endpointUrl: voiceEndpoint,
      authToken: secretToken,
    },
  });
  assert.equal(saved.provider?.kind, 'webhook');
  assert.equal(saved.provider?.hasAuthToken, true);
  assert.ok(!JSON.stringify(saved).includes(secretToken));

  const started = await alice.startVoiceCallVerification();
  assert.equal(started.maskedPhoneNumber, '+14*****0199');
  const code = received[0].payload.message.match(/\d/g).slice(0, 6).join('');

  const verified = await alice.confirmVoiceCallVerification(code);
  assert.equal(verified.phoneNumberVerified, true);

  const enabled = await alice.saveVoiceCallSettings({ enabled: true });
  assert.equal(enabled.enabled, true);

  // 3) Send a test call and check recorded outcome.
  const testCall = await alice.sendVoiceCallTest();
  assert.equal(testCall.state, 'placed');
  assert.equal(testCall.providerCallId, 'e2e_call_2');

  const records = await alice.voiceCallRecords();
  assert.equal(records.items.length, 1);
  assert.equal(records.items[0].callId, testCall.callId);

  // 4) Account isolation: Bob sees defaults and zero records.
  const bobSettings = await bob.voiceCallSettings();
  assert.equal(bobSettings.enabled, false);
  assert.equal(bobSettings.phoneNumber, null);
  assert.deepEqual((await bob.voiceCallRecords()).items, []);

  // 5) Restart Runtime Service and verify settings & records persist without leaking secrets.
  await service.stop();
  service = await startRuntimeService(config);
  const aliceAfterRestart = makeChat(accounts[0]);
  const persisted = await aliceAfterRestart.voiceCallSettings();
  assert.equal(persisted.enabled, true);
  assert.equal(persisted.phoneNumberVerified, true);
  assert.equal(persisted.provider?.hasAuthToken, true);
  assert.ok(!JSON.stringify(persisted).includes(secretToken));
  assert.equal((await aliceAfterRestart.voiceCallRecords()).items.length, 1);
});

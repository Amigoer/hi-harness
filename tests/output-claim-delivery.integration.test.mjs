import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { openSqliteStorage } from '../packages/storage/dist/index.js';
import {
  createOutputService,
  builtinOutputDeclarations,
} from '../packages/notifications/dist/index.js';

const context = {
  scope: { tenantId: 'test', accountId: 'alice', agentId: 'pa' },
  principalId: 'alice',
  requestId: 'test',
  traceId: 'test',
};
const origin = {
  conversationId: 'main',
  runId: 'run',
  trigger: { kind: 'event', sourceId: 'e', summary: 'event' },
};
const input = (text = 'A material change') => ({
  content: { type: 'text', text },
  itemRef: { type: 'task', id: 't1' },
});
async function settled(service, id) {
  for (let i = 0; i < 200 && !service.isIdle(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(service.isIdle(), true);
  return service.get(context, id);
}
async function fixture(t) {
  const directory = await mkdtemp(tmpdir() + '/hh-output-');
  const storage = await openSqliteStorage({ dataRoot: directory });
  const state = {
    time: new Date(2026, 10, 23, 12),
    valid: true,
    revision: 1,
    decision: 'now',
    delivered: [],
    feedback: [],
    errors: [],
    scheduled: new Map(),
    reviews: 0,
  };
  const deps = {
    storage,
    now: () => state.time,
    messages: async () => [],
    resolve: async (_ctx, _input, source) => ({
      direct: source.trigger.kind === 'human',
      valid: state.valid,
      evidence: { revision: state.revision },
    }),
    review: async () => {
      state.reviews++;
      return { decision: state.decision, reason: 'material_change' };
    },
    feedback: async (_ctx, _source, result) => {
      state.feedback.push(result);
    },
    describe: async () => ({ title: 'Main' }),
    changed: async () => {},
    schedule: (_ctx, key, at, callback) => state.scheduled.set(key, { at, callback }),
    cancel: (_ctx, key) => state.scheduled.delete(key),
    onError: (error) => state.errors.push(error),
  };
  const services = [];
  const create = () => {
    const service = createOutputService(deps);
    services.push(service);
    for (const declaration of builtinOutputDeclarations)
      service.register({
        declaration,
        authorize: async () => true,
        deliver: async (_ctx, value, call) => {
          state.delivered.push({ value, call });
          return { state: 'written', messageId: 'message-' + call.deliveryId };
        },
      });
    return service;
  };
  t.after(async () => {
    for (const s of services) await s.close();
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  });
  const service = create();
  const request = (text, callId = 'call', source = origin) =>
    service.request(context, input(text), { origin: source, callId });
  return { state, deps, service, create, request, storage };
}

test('desktop claim is exclusive across clients and channels; accepted never downgrades to failed', async (t) => {
  const f = await fixture(t);
  const r = await settled(f.service, (await f.request()).requestId);
  const claims = await Promise.all(
    ['companion_bubble', 'desktop_notification'].map((c) =>
      f.service.claim(context, r.requestId, c),
    ),
  );
  const [delivery] = claims.filter((x) => x.deliveryId);
  assert.equal(claims.filter((x) => x.deliveryId).length, 1);
  assert.equal(
    (await f.service.get(context, r.requestId)).deliveries.at(-1).state,
    'unknown_outcome',
  );
  await f.service.receipt(context, r.requestId, delivery.deliveryId, 'accepted');
  await f.service.receipt(context, r.requestId, delivery.deliveryId, 'failed');
  assert.equal((await f.service.get(context, r.requestId)).deliveries.at(-1).state, 'accepted');
  await f.service.close();
  const restarted = f.create();
  await restarted.resume(context);
  assert.deepEqual(await restarted.claim(context, r.requestId, 'desktop_notification'), {});
});

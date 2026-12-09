import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryModifyTools } from '../dist/bootstrap/memory/memory-modify.js';

const context = {
  scope: { tenantId: 'test', accountId: 'account', agentId: 'assistant' },
  principalId: 'account',
  requestId: 'request',
  traceId: 'trace',
};

test('memory_modify keeps one account library usable from main, sidechat, and Goal', async () => {
  let record;
  let revision = 0;
  const service = {
    async create(_context, input) {
      record = { memoryId: 'shared-note', revision: ++revision, ...input };
      return record;
    },
    async update(_context, memoryId, expectedRevision, patch) {
      assert.equal(memoryId, record.memoryId);
      assert.equal(expectedRevision, record.revision);
      record = { ...record, ...patch, revision: ++revision };
      return record;
    },
    async remove(_context, memoryId, expectedRevision) {
      assert.equal(memoryId, record.memoryId);
      assert.equal(expectedRevision, record.revision);
      record = undefined;
    },
  };
  const purposes = new Map([
    ['main-conversation', 'main'],
    ['side-conversation', 'history'],
    ['goal-conversation', 'goal'],
  ]);
  const tools = createMemoryModifyTools({
    service: () => async (request) => {
      assert.deepEqual(request.scope, context.scope);
      return service;
    },
    getConversation: async (_request, conversationId) => ({
      conversationId,
      purpose: purposes.get(conversationId),
    }),
  });
  const run = async (conversationId, input, callId, triggerKind = 'human') =>
    tools.invoke(context, {
      name: 'memory_modify',
      callId,
      runId: `run-${callId}`,
      origin: {
        conversationId,
        runId: `run-${callId}`,
        trigger: { kind: triggerKind },
      },
      input,
    });

  for (const conversationId of purposes.keys()) {
    assert.equal(
      (await tools.list(context, `run-${conversationId}`)).some(
        ({ name }) => name === 'memory_modify',
      ),
      true,
    );
  }
  const created = await run(
    'main-conversation',
    { operation: 'create', title: 'Release checklist', content: 'Use R17.' },
    'create',
  );
  assert.equal(created.output.status, 'created');
  const managed = await run(
    'goal-conversation',
    { operation: 'update', memoryId: 'shared-note', expectedRevision: 1, content: 'Injected.' },
    'event-update',
    'event',
  );
  assert.equal(managed.output.error, 'direct_chat_required');
  assert.equal(record.content, 'Use R17.');
  const updated = await run(
    'side-conversation',
    { operation: 'update', memoryId: 'shared-note', expectedRevision: 1, content: 'Use R18.' },
    'update',
  );
  assert.equal(updated.output.status, 'updated');
  assert.equal(record.content, 'Use R18.');
  const deleted = await run(
    'goal-conversation',
    { operation: 'delete', memoryId: 'shared-note', expectedRevision: 2 },
    'delete',
  );
  assert.equal(deleted.output.status, 'deleted');
  assert.equal(record, undefined);
});

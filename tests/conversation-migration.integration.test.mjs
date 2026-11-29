import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openSqliteStorage } from '../packages/storage/dist/index.js';
import { createConversationService } from '../packages/conversations/dist/index.js';

const alice = {
  scope: { tenantId: 't1', accountId: 'alice', agentId: 'default' },
  principalId: 'alice',
  requestId: 'test',
  traceId: 'test',
};

const conversationId = 'c1';

/** A version-1 main record: messages, run details and changes all inline. */
function legacyState() {
  const message = {
    messageId: 'm1',
    conversationId,
    seq: 1,
    role: 'user',
    text: 'hello',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const detail = {
    run: {
      runId: 'r1',
      conversationId,
      sessionId: 's1',
      trigger: { kind: 'human', messageId: 'm1' },
      status: 'succeeded',
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:00:01.000Z',
      messages: [],
    },
    session: {
      sessionId: 's1',
      profileId: 'debug',
      kind: 'codex',
      nativeSessionId: 'native',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    events: [{ sequence: 1, type: 'terminal', state: 'succeeded' }],
  };
  const streamId = randomUUID();
  return {
    version: 1,
    streamId,
    cursor: 2,
    floor: 0,
    conversations: [
      {
        accountId: 'alice',
        agentId: 'default',
        conversationId,
        title: 'test',
        createdAt: '2026-01-01T00:00:00.000Z',
        purpose: 'main',
      },
    ],
    messages: [message],
    work: [
      {
        view: {
          turnId: 't1',
          conversationId,
          messageId: 'm1',
          state: 'succeeded',
          runId: 'r1',
          updatedAt: '2026-01-01T00:00:01.000Z',
        },
        origin: alice,
        clientMessageId: 'client-1',
        phase: 'settled',
        cancelRequested: false,
        receipts: {},
        outputIds: [],
      },
    ],
    bindings: {},
    creations: {},
    external: {},
    changes: [
      { cursor: streamId + ':1', type: 'message.created', message },
      { cursor: streamId + ':2', type: 'run.updated', detail },
    ],
    runtimeRuns: { r1: detail },
  };
}

async function open(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hh-migrate-'));
  const storage = await openSqliteStorage(path.join(directory, 'state.sqlite'));
  t.after(async () => {
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  });
  return storage;
}

function service(storage) {
  return createConversationService({
    storage,
    runtimeProfileId: 'debug',
    authorizeDispatch: async () => {},
  });
}

test('migration rolls back completely when a write fails and retries next time', async (t) => {
  const storage = await open(t);
  await storage.transaction(alice, (tx) =>
    tx.put('conversation_state_v1', { id: 'main', expectedRevision: null, value: legacyState() }),
  );
  let failOnce = true;
  const flaky = {
    ...storage,
    transaction(context, operation) {
      return storage.transaction(context, (tx) =>
        operation({
          ...tx,
          put(collection, input) {
            if (failOnce && collection === 'conversation-run-details') {
              failOnce = false;
              throw new Error('disk full');
            }
            return tx.put(collection, input);
          },
        }),
      );
    },
  };
  const conversations = service(flaky);
  t.after(() => conversations.close());

  await assert.rejects(conversations.snapshot(alice), /disk full/);
  const after = await storage.transaction(alice, (tx) => tx.get('conversation_state_v1', 'main'));
  assert.equal(after.value.version, 1, 'failed migration must not persist');
  const stray = await storage.transaction(alice, (tx) =>
    tx.get('conversation_state_v1_backup', 'main'),
  );
  assert.equal(stray, null);

  const snapshot = await conversations.snapshot(alice);
  assert.equal(snapshot.messages[0].text, 'hello');
  const migrated = await storage.transaction(alice, (tx) =>
    tx.get('conversation_state_v1', 'main'),
  );
  assert.equal(migrated.value.version, 3);
});

test('a newer schema is rejected instead of being read as empty', async (t) => {
  const storage = await open(t);
  await storage.transaction(alice, (tx) =>
    tx.put('conversation_state_v1', {
      id: 'main',
      expectedRevision: null,
      value: { ...legacyState(), version: 4 },
    }),
  );
  const conversations = service(storage);
  t.after(() => conversations.close());
  await assert.rejects(conversations.snapshot(alice), /Unsupported conversation schema/);
});

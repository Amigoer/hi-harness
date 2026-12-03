import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldToRuntime } from 'node:timers/promises';
import { test } from 'node:test';
import { StorageManager, StorageRegistry } from '../../packages/storage/dist/manager.js';
import { sqliteStoragePlugin } from '../../plugins/storage/sqlite/dist/index.js';
import { runFile } from '../../plugins/storage/sqlite/dist/v2/file-execution.js';
import { openSqliteV2Layout } from '../../plugins/storage/sqlite/dist/v2/layout.js';
import { createSqliteV2Storage } from '../../plugins/storage/sqlite/dist/v2/storage.js';
import { SqliteV2SynchronousStorage } from '../../plugins/storage/sqlite/dist/v2/synchronous.js';
import { testDirectory } from '../support/test-directory.mjs';

const v1 = { type: 'standard', format: 'sqlite', formatVersion: 1 };
const v2 = { ...v1, formatVersion: 2 };
const first = 'standard-sqlite-2-001';
const second = 'standard-sqlite-2-002';
const scope = { tenantId: 'tenant', accountId: 'account', agentId: 'default' };
const context = { scope, principalId: 'account' };

function put(storage, id, value, selected = context) {
  return storage.transaction(selected, (tx) =>
    tx.put('conversation-control', { id, value, expectedRevision: null }),
  );
}

function get(storage, id, selected = context) {
  return storage.transaction(selected, (tx) => tx.get('conversation-control', id));
}

async function command(manager, options) {
  const { snapshot } = await manager.executeStorageCommand({ action: 'list' });
  return manager.executeStorageCommand({ ...options, expectedRevision: snapshot.configRevision });
}

async function managedTest(t, wrapV2Cleanup) {
  const dataRoot = await testDirectory('sqlite-v2-synchronous-managed-');
  const registry = new StorageRegistry();
  for (const format of sqliteStoragePlugin.create()) {
    registry.registerFormat(
      format.formatVersion === 2 && wrapV2Cleanup
        ? { ...format, cleanup: wrapV2Cleanup(format.cleanup) }
        : format,
    );
  }
  async function open(storageStartupOperationId) {
    const manager = await StorageManager.open({
      dataRoot,
      registry,
      exclusive: true,
      supportsStorageStartup: true,
      initial: { ...v1, config: {} },
      storageStartupOperationId,
    });
    t.after(() => manager.close());
    return manager;
  }
  async function create(manager, operationId, makePrimary) {
    const result = await command(manager, {
      action: 'create',
      operationId,
      format: v2,
      makePrimary,
      verifyData: true,
      config: {},
    });
    assert.equal(result.storageStartupOperationId, operationId);
    await manager.close();
    return open(operationId);
  }
  const previous = await open();
  await put(previous.storage, 'in-v1', { from: 'v1' });
  return { create, open, dataRoot, manager: await create(previous, 'upgrade-v2', true) };
}

test('an exact v2 copy can make either instance primary and synchronously mirror new assistants', async (t) => {
  const { create, open, manager } = await managedTest(t);
  await put(manager.storage, 'in-v2', { from: first });
  let both = await create(manager, 'copy-v2', false);
  assert.equal(both.snapshot().primaryStorageId, first);
  assert.deepEqual((await both.layout.read()).synchronousStorageIds, [first, second]);
  for (const id of [first, second]) {
    const { storage } = both.getBackend(id);
    assert.deepEqual((await get(storage, 'in-v1')).value, { from: 'v1' });
    assert.deepEqual((await get(storage, 'in-v2')).value, { from: first });
  }

  await command(both, {
    action: 'requestPrimary',
    targetId: second,
    online: true,
    operationId: 'switch-online',
  });
  assert.equal(both.snapshot().primaryStorageId, second);
  const otherScope = { ...scope, agentId: 'mirrored-agent' };
  await both.storage.accountTransaction(context, (tx) =>
    tx.put('agent_directory_v1', {
      id: 'directory',
      expectedRevision: null,
      value: { agents: [{ accountId: scope.accountId, agentId: otherScope.agentId }] },
    }),
  );
  await put(both.storage, 'from-new-primary', { from: second }, { ...context, scope: otherScope });
  for (const id of [first, second])
    assert.deepEqual(
      (
        await get(both.getBackend(id).storage, 'from-new-primary', {
          ...context,
          scope: otherScope,
        })
      ).value,
      { from: second },
    );

  const restart = await command(both, {
    action: 'requestPrimary',
    targetId: first,
    operationId: 'switch-with-restart',
  });
  assert.equal(restart.restartRequired, true);
  await both.close();
  both = await open();
  assert.equal(both.snapshot().primaryStorageId, first);
  await put(both.storage, 'after-restart', { from: first });
  assert.deepEqual((await get(both.getBackend(second).storage, 'after-restart')).value, {
    from: first,
  });
  const identity = await both.getBackend(second).migration.identify();
  const unpublished = join(
    identity.location,
    '..',
    '..',
    'layout-00000000-0000-4000-8000-000000000000',
  );
  await mkdir(unpublished, { mode: 0o700 });
  const leftover = join(unpublished, 'shared.sqlite');
  await writeFile(leftover, 'preserved', { mode: 0o600 });
  await command(both, { action: 'retire', targetId: second, operationId: 'retire-v2' });
  await command(both, { action: 'cleanup', targetId: second, operationId: 'clean-v2' });
  await assert.rejects(stat(identity.location), { code: 'ENOENT' });
  assert.equal(await readFile(leftover, 'utf8'), 'preserved');
  for (const name of await readdir(join(identity.location, '..'))) {
    assert.doesNotMatch(name, /\.sqlite(?:$|-)/);
  }
  await put(both.storage, 'after-retirement', { from: first });
});

test('v2 cleanup resumes from its retirement inventory and releases it after success', async (t) => {
  let interrupted = false;
  const { create, open, manager } = await managedTest(t, (cleanup) => ({
    ...cleanup,
    async remove(config, context, files) {
      if (!interrupted) {
        interrupted = true;
        await unlink(context.expectedIdentity.location);
        throw new Error('Interrupted after deleting an inventoried file');
      }
      await cleanup.remove(config, context, files);
    },
  }));
  await put(manager.storage, 'before-copy', { ok: true });
  const both = await create(manager, 'copy-before-cleanup', false);
  const identity = await both.getBackend(second).migration.identify();
  await command(both, { action: 'retire', targetId: second, operationId: 'retire-copy' });
  const retired = await both.layout.read();
  const proof = retired.retiredStorages.find(({ id }) => id === second).cleanupProof;
  assert.ok(proof.files.length > 5);
  const cleanup = {
    action: 'cleanup',
    targetId: second,
    operationId: 'remove-copy',
    expectedRevision: retired.configRevision,
  };

  const unexpected = identity.location + '-journal';
  await writeFile(unexpected, 'unlisted after retirement', { mode: 0o600 });
  await assert.rejects(both.executeStorageCommand(cleanup));
  assert.equal(await readFile(unexpected, 'utf8'), 'unlisted after retirement');
  await unlink(unexpected);

  const displaced = identity.location + '.displaced';
  await rename(identity.location, displaced);
  await writeFile(identity.location, 'replaced after retirement', { mode: 0o600 });
  await assert.rejects(both.executeStorageCommand(cleanup));
  assert.equal(await readFile(identity.location, 'utf8'), 'replaced after retirement');
  await unlink(identity.location);
  await rename(displaced, identity.location);

  await assert.rejects(both.executeStorageCommand(cleanup), { code: 'unavailable' });
  assert.equal(interrupted, true);
  assert.deepEqual((await both.layout.read()).cleanupOperations.at(-1), {
    targetId: second,
    operationId: cleanup.operationId,
    expectedRevision: cleanup.expectedRevision,
    state: 'pending',
    inventory: 'retirement',
  });
  await both.close();

  const reopened = await open();
  await reopened.executeStorageCommand(cleanup);
  await assert.rejects(stat(identity.location), { code: 'ENOENT' });
  const completed = await reopened.layout.read();
  assert.deepEqual(
    completed.retiredStorages.find(({ id }) => id === second).cleanupProof.identity,
    identity,
  );
  assert.equal(
    completed.retiredStorages.find(({ id }) => id === second).cleanupProof.files,
    undefined,
  );
  assert.equal(completed.cleanupOperations.at(-1).state, 'done');
  await reopened.executeStorageCommand(cleanup);
  assert.deepEqual(await reopened.layout.read(), completed);
});

test('scoped synchronous prepares preserve FTS, binary values and rollback with an unavailable peer', async (t) => {
  const root = await testDirectory('sqlite-v2-synchronous-files-');
  const source = await openSqliteV2Layout(join(root, 'source'), 'create');
  const other = await openSqliteV2Layout(join(root, 'other'), 'create');
  const unavailable = await openSqliteV2Layout(join(root, 'unavailable'), 'create');
  t.after(() => Promise.all([source, other, unavailable].map((layout) => layout.close())));
  const primary = new SqliteV2SynchronousStorage(source, true);
  const peer = new SqliteV2SynchronousStorage(other, true);
  const broken = new SqliteV2SynchronousStorage(unavailable, true);
  await peer.writes.configure({ role: 'peer' });
  await broken.writes.configure({ role: 'peer' });
  await primary.writes.configure({ role: 'primary', targets: [peer.writes, broken.writes] });
  const { files } = await primary.ensureAgent(scope);
  const sourceMemory = files.memory;
  const peerMemory = other.getAgent(scope).files.memory;
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const blocker = runFile(peerMemory, () => wait);
  let acknowledged = false;
  const insert = primary.execution
    .write(sourceMemory, async () => {
      sourceMemory.database.exec(
        "INSERT INTO memory_recent_jsonl_imports(id,tenant,account,agent,import_key_hash) VALUES ('import','tenant','account','default','hash');" +
          "INSERT INTO memory_recent_jsonl_chunks (row_id,import_id,tenant,account,agent,line,part,body,role,indexed_at) VALUES (302,'import','tenant','account','default',1,0,'body','user',1);" +
          "INSERT INTO memory_recent_jsonl_fts(rowid,search_text) VALUES (302,'synchronous token');",
      );
    })
    .then(() => {
      acknowledged = true;
    });
  try {
    await yieldToRuntime();
    assert.equal(acknowledged, false);
  } finally {
    release();
  }
  await blocker;
  await insert;
  for (const layout of [source, other, unavailable]) {
    const database = layout.getAgent(scope).files.memory.database;
    assert.equal(
      database
        .prepare("SELECT rowid FROM memory_recent_jsonl_fts WHERE search_text MATCH 'token'")
        .get().rowid,
      302,
    );
  }
  await primary.execution.write(files.stats, async () => {
    files.stats.database
      .prepare('INSERT INTO prompt_captures VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(
        'tenant',
        'account',
        'default',
        'account',
        'capture',
        'run',
        '2000-01-01',
        'manual',
        '[]',
        Buffer.from([0, 127, 255]),
      );
  });
  assert.deepEqual(
    Buffer.from(
      other
        .getAgent(scope)
        .files.stats.database.prepare('SELECT body FROM prompt_captures WHERE id=?')
        .get('capture').body,
    ),
    Buffer.from([0, 127, 255]),
  );

  broken.stop();
  await assert.rejects(
    primary.execution.write(sourceMemory, async () => {
      sourceMemory.database.exec('DELETE FROM memory_recent_jsonl_fts WHERE rowid=302');
    }),
    /storage_synchronous_prepare_failed/,
  );
  assert.equal(
    sourceMemory.database.prepare('SELECT count(*) AS n FROM memory_recent_jsonl_fts').get().n,
    1,
  );
  assert.equal(
    peerMemory.database.prepare('SELECT count(*) AS n FROM memory_recent_jsonl_fts').get().n,
    1,
  );
});

test('retry a PA directory write after promoting a peer with only its reserved files', async (t) => {
  const root = await testDirectory('sqlite-v2-pa-after-promotion-');
  async function instance(name) {
    const layout = await openSqliteV2Layout(join(root, name), 'create');
    const sync = new SqliteV2SynchronousStorage(layout, true);
    const { storage } = createSqliteV2Storage(layout, {
      execution: sync.execution,
      ensureAgent: sync.ensureAgent.bind(sync),
      beforeClose: async () => sync.stop(),
    });
    t.after(() => storage.close());
    return { layout, sync, storage };
  }

  const a = await instance('primary');
  const b = await instance('peer');
  const c = await instance('unavailable');
  await b.sync.writes.configure({ role: 'peer' });
  await c.sync.writes.configure({ role: 'peer' });
  await a.sync.writes.configure({ role: 'primary', targets: [b.sync.writes, c.sync.writes] });
  c.sync.stop();

  const reserved = { ...scope, agentId: 'reserved-on-peer' };
  const create = (storage) =>
    storage.accountTransaction(context, (tx) =>
      tx.put('agent_directory_v1', {
        id: 'directory',
        expectedRevision: null,
        value: { agents: [{ accountId: scope.accountId, agentId: reserved.agentId }] },
      }),
    );
  await assert.rejects(create(a.storage), /storage_closed/);
  await runFile(b.layout.shared, () => {});
  assert.ok(b.layout.getAgent(reserved));
  assert.equal(a.layout.getAgent(reserved), undefined);
  assert.equal(
    await b.storage.accountTransaction(context, (tx) => tx.get('agent_directory_v1', 'directory')),
    null,
  );

  await a.sync.writes.configure({ role: 'peer' });
  await b.sync.writes.configure({ role: 'primary', targets: [a.sync.writes] });
  await create(b.storage);
  assert.ok(a.layout.getAgent(reserved));
  const agentContext = { ...context, scope: reserved };
  await put(b.storage, 'after-retrying-a-reservation', { ok: true }, agentContext);
  assert.deepEqual((await get(a.storage, 'after-retrying-a-reservation', agentContext)).value, {
    ok: true,
  });
});

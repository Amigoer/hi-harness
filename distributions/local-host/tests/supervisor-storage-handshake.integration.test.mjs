import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { publishLocalStartup } from '../dist/launch.js';
import { superviseRuntime } from '../dist/supervisor.js';

test('superviseRuntime acknowledges startup migration progress, forwards storageControlToken/storageStartupOperationId, and restarts on exit 78/80', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-supervisor-storage-ipc-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const stateFile = join(root, 'worker-runs.json');
  const mockWorkerPath = join(root, 'mock-worker.mjs');
  const mockMonitorPath = join(root, 'mock-monitor.mjs');

  await writeFile(
    mockMonitorPath,
    `process.send?.({ type: 'hh.monitoring.ready' });
setInterval(() => {}, 1000).unref();
process.on('disconnect', () => process.exit(0));
`,
  );

  // Mock supervised worker exercising:
  // Run 1: hh.startupMigrationStarted + hh.startupMigrationProgress -> expects 2x hh.startupMigrationAcknowledged -> sends hh.storageRestartReady -> exits 78
  // Run 2: verifies storageControlToken + storageStartupOperationId carried over -> exits 80
  // Run 3: verifies storageControlToken present -> sends hh.ready -> exits 0 cleanly
  await writeFile(
    mockWorkerPath,
    `import { readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';

const stateFile = ${JSON.stringify(stateFile)};

async function appendRun(entry) {
  let runs = [];
  try {
    runs = JSON.parse(await readFile(stateFile, 'utf8'));
  } catch {}
  runs.push(entry);
  await writeFile(stateFile, JSON.stringify(runs, null, 2));
  return runs.length;
}

const [launchMsg] = await once(process, 'message');
if (launchMsg?.type !== 'hh.launch') process.exit(2);

let existingRuns = [];
try {
  existingRuns = JSON.parse(await readFile(stateFile, 'utf8'));
} catch {}
const runNumber = existingRuns.length + 1;

const acks = [];
const waitForAck = () =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ack_timeout')), 5000);
    const handler = (msg) => {
      if (msg?.type === 'hh.startupMigrationAcknowledged') {
        clearTimeout(timer);
        process.off('message', handler);
        resolve(msg);
      }
    };
    process.on('message', handler);
  });

if (runNumber === 1) {
  const ack1Promise = waitForAck();
  process.send({ type: 'hh.startupMigrationStarted', progress: { phase: 'schema' } });
  const ack1 = await ack1Promise;
  acks.push(ack1);

  const ack2Promise = waitForAck();
  process.send({
    type: 'hh.startupMigrationProgress',
    progress: { phase: 'copy', completed: 5, total: 10 },
  });
  const ack2 = await ack2Promise;
  acks.push(ack2);

  await appendRun({
    runNumber,
    hasToken: typeof launchMsg.input.storageControlToken === 'string' && launchMsg.input.storageControlToken.length > 0,
    token: launchMsg.input.storageControlToken,
    storageStartupOperationId: launchMsg.input.storageStartupOperationId ?? null,
    ackCount: acks.length,
    ackDeadlinesValid: acks.every((a) => Number.isSafeInteger(a.deadlineAt) && a.remainingMs > 0),
  });

  process.send({ type: 'hh.storageRestartReady', storageStartupOperationId: 'op-storage-switch-1' });
  await new Promise((r) => setTimeout(r, 30));
  process.exit(78);
}

if (runNumber === 2) {
  await appendRun({
    runNumber,
    hasToken: typeof launchMsg.input.storageControlToken === 'string' && launchMsg.input.storageControlToken.length > 0,
    token: launchMsg.input.storageControlToken,
    storageStartupOperationId: launchMsg.input.storageStartupOperationId ?? null,
  });
  process.exit(80);
}

await appendRun({
  runNumber,
  hasToken: typeof launchMsg.input.storageControlToken === 'string' && launchMsg.input.storageControlToken.length > 0,
  token: launchMsg.input.storageControlToken,
  storageStartupOperationId: launchMsg.input.storageStartupOperationId ?? null,
});
process.send({
  type: 'hh.ready',
  ready: {
    url: 'http://127.0.0.1:4318',
    dataRoot: ${JSON.stringify(root)},
    canRestart: true,
    storageControlAvailable: true,
  },
});
await new Promise((r) => setTimeout(r, 50));
process.exit(0);
`,
  );

  let readyCount = 0;
  const publishedStates = [];
  const exitCode = await superviseRuntime({
    entry: mockWorkerPath,
    directory: root,
    resources: root,
    setup: false,
    monitoringWorker: { entry: pathToFileURL(mockMonitorPath), signalsReady: true },
    migrationStartupTimeoutMs: 15_000,
    publishStartup: async (state) => {
      publishedStates.push(structuredClone(state));
      await publishLocalStartup(root, 'nonce-test', state);
    },
    prepare: async () => ({
      warnings: [],
      input: {
        file: {},
        directory: root,
        resources: root,
        env: { HH_CONFIG: join(root, 'hh.json') },
        memoryEnvironment: {},
      },
      ready: async () => {
        readyCount += 1;
      },
    }),
  });

  assert.equal(exitCode, 0);
  assert.equal(readyCount, 1);

  const schemaState = publishedStates.find((s) => s.migration?.phase === 'schema');
  assert.ok(schemaState, 'expected schema migration startup state to be published');
  assert.equal(typeof schemaState.workerPid, 'number');
  assert.equal(typeof schemaState.migrationPhaseStartedAt, 'number');

  const copyState = publishedStates.find((s) => s.migration?.phase === 'copy');
  assert.ok(copyState, 'expected copy migration startup state to be published');
  assert.equal(copyState.migration.completed, 5);
  assert.equal(copyState.migration.total, 10);
  assert.equal(typeof copyState.migrationPhaseStartedAt, 'number');

  const startupDisk = JSON.parse(await readFile(join(root, 'desktop-startup.json'), 'utf8'));
  assert.equal(startupDisk.nonce, 'nonce-test');
  assert.equal(startupDisk.hostPid, process.pid);
  assert.equal(typeof startupDisk.workerPid, 'number');

  const runs = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(runs.length, 3);

  assert.equal(runs[0].hasToken, true);
  assert.equal(runs[0].storageStartupOperationId, null);
  assert.equal(runs[0].ackCount, 2);
  assert.equal(runs[0].ackDeadlinesValid, true);

  assert.equal(runs[1].hasToken, true);
  assert.equal(runs[1].token, runs[0].token);
  assert.equal(runs[1].storageStartupOperationId, 'op-storage-switch-1');

  assert.equal(runs[2].hasToken, true);
  assert.equal(runs[2].token, runs[0].token);
  assert.equal(runs[2].storageStartupOperationId, 'op-storage-switch-1');
});

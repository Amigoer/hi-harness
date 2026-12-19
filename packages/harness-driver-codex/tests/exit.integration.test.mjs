import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { CodexDriver } from '@hi-harness/harness-driver-codex';

const frame = (message) => JSON.stringify(message) + '\n';
const reply =
  frame({
    method: 'item/completed',
    params: {
      threadId: 'thread',
      turnId: 'turn',
      item: { id: 'answer', type: 'agentMessage', text: '中文答复' },
    },
  }) +
  frame({
    method: 'turn/completed',
    params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } },
  });

async function startTurn(t, { acknowledge = true } = {}) {
  // Deliver process exit and pipe events independently of OS scheduling.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const processes = [];
  const requests = [];
  t.mock.method(ChildProcess.prototype, 'spawn', function () {
    processes.push(this);
    this.pid = processes.length;
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin.on('data', (data) => {
      const { id, method } = JSON.parse(data);
      requests.push({ id, method });
      const respond = (result) => this.stdout.write(frame({ id, result }));
      if (method === 'initialize') respond({ userAgent: 'codex/0.166.0' });
      if (method === 'thread/start') respond({ thread: { id: 'thread' } });
      if (method === 'turn/start' && acknowledge) respond({ turn: { id: 'turn' } });
      if (method === 'thread/read')
        respond({ thread: { id: 'thread', turns: [{ id: 'turn', status: 'inProgress' }] } });
    });
  });
  const driver = new CodexDriver({
    cwd: process.cwd(),
    command: process.execPath,
    reconnectOnDisconnect: true,
    timeoutMs: 1000,
  });
  t.after(async () => {
    for (const child of processes) {
      if (child.exitCode === null) exit(child);
      child.stdout.end();
    }
    await driver.dispose();
    // Let stream close callbacks run before the next test installs its clock.
    await setImmediate();
  });
  const id = await driver.create({ tools: [], systemPrompt: '', fingerprint: 'test' });
  const callTool = t.mock.fn(async () => null);
  const result = driver.run(id, 'hello', callTool);
  await setImmediate();
  return { child: processes[0], driver, result, requests, callTool };
}

function exit(child) {
  child.exitCode = 0;
  child.emit('exit', 0, null);
}

test('Codex stops writing on exit but accepts the outstanding steer receipt', async (t) => {
  const { child, driver, result, requests, callTool } = await startTurn(t);
  const receipt = driver.steer('thread', 'turn', 'more');
  const { id } = requests.at(-1);
  exit(child);
  await assert.rejects(driver.steer('thread', 'turn', 'late'), /disconnected/);
  child.stdin.emit('error', new Error('late pipe error'));
  child.stdout.write(frame({ id, result: { turnId: 'turn' } }));
  assert.equal((await receipt).status, 'accepted');
  child.stdout.write(
    frame({
      id: 'late',
      method: 'item/tool/call',
      params: { threadId: 'thread', turnId: 'turn', tool: 'edit' },
    }),
  );
  child.stdout.write(reply);
  assert.equal((await result).status, 'completed');
  assert.equal(callTool.mock.callCount(), 0);
});

test('Codex bounds a stalled pipe after exit even for an accepted turn', async (t) => {
  const { child, result } = await startTurn(t);
  exit(child);
  t.mock.timers.tick(30_000);
  assert.equal((await result).failureReason, 'runtime_connection_lost');
});

test('Codex disposal ends an incomplete turn without waiting for stdout', async (t) => {
  const { child, driver, result } = await startTurn(t);
  exit(child);
  await driver.dispose();
  assert.equal((await result).failureReason, 'runtime_connection_lost');
});

test('Codex keeps the acceptance timeout without a turn receipt', async (t) => {
  const { child, result } = await startTurn(t, { acknowledge: false });
  t.mock.timers.tick(1000);
  assert.equal((await result).failureReason, 'runtime_timeout');
  exit(child);
});

for (const wake of [false, true]) {
  for (const timing of ['before exit', 40, 1800, 'missing']) {
    const order = typeof timing === 'number' ? timing + ' ms after exit' : timing;
    test(
      `Codex ${wake ? 'on wake' : 'while awake'}: reply ${order}`,
      { timeout: 2000 },
      async (t) => {
        const { child, result } = await startTurn(t);
        if (wake) {
          const now = Date.now();
          t.mock.method(Date, 'now', () => now + 60_000);
        }
        if (timing === 'before exit') child.stdout.write(reply);
        exit(child);
        if (typeof timing === 'number') {
          t.mock.timers.tick(timing);
          child.stdout.write(reply);
        }
        child.stdout.end();
        await setImmediate();
        if (wake) t.mock.timers.tick(5000);
        const { status, text, failureReason } = await result;
        if (timing === 'missing') {
          assert.equal(status, wake ? 'failed' : 'unknown');
          assert.equal(
            failureReason,
            wake ? 'runtime_wake_interrupted' : 'runtime_connection_lost',
          );
          assert.equal(text, '');
        } else {
          assert.equal(status, 'completed');
          assert.equal(text, '中文答复');
        }
      },
    );
  }
}

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CodexDriver } from '@hh/harness-driver-codex';

test('Codex reuses only the current access token and refreshes for the same account', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-codex-external-auth-'));
  const script = join(cwd, 'codex.mjs');
  await writeFile(
    script,
    `
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
let listId;
let refreshes = 0;
function send(frame) { console.log(JSON.stringify(frame)); }
for await (const frame of createInterface({ input: process.stdin })) {
  const request = JSON.parse(frame);
  const reply = (result) => send({ id: request.id, result });
  switch (request.method) {
    case 'initialize':
      assert.equal(request.params.capabilities.experimentalApi, true);
      reply({}); break;
    case 'account/login/start':
      assert.deepEqual(request.params, {
        type: 'chatgptAuthTokens', accessToken: 'first', chatgptAccountId: 'fixture',
      });
      reply({ type: 'chatgptAuthTokens' }); break;
    case 'model/list':
      listId = request.id;
      send({ id: 'refresh', method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
      break;
    default:
      if (request.id !== 'refresh') break;
      if (refreshes++ === 0) {
        assert.deepEqual(request.result, { accessToken: 'second', chatgptAccountId: 'fixture' });
      } else {
        assert.equal(request.error.code, -32601);
      }
      send({ id: listId, result: { data: [] } });
  }
}
`,
  );
  let login = { accessToken: 'first', chatgptAccountId: 'fixture' };
  const driver = new CodexDriver({
    cwd,
    command: process.execPath,
    commandArgs: [script],
    readChatgptLogin: async () => login,
  });
  t.after(async () => {
    await driver.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  // Wait for the initialization request to consume the original login.
  assert.equal((await driver.describe()).availability, 'ready');
  login = { accessToken: 'second', chatgptAccountId: 'fixture' };
  assert.deepEqual(await driver.listModels(), []);
  login = { accessToken: 'other-token', chatgptAccountId: 'different-account' };
  assert.deepEqual(await driver.listModels(), []);
});

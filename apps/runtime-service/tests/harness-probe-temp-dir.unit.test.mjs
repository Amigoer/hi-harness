import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isPrivateTempDirectoryError } from '@hh/fs';
import { probeHarness, probeHarnessVersion } from '../dist/install/harness-tools.js';

test('harness CLI probes propagate temp directory failures instead of reporting missing CLI', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'hh-probe-temp-test-'));
  const missingTemp = join(scratch, 'deleted-tmpdir');
  const previous = {
    TMPDIR: process.env.TMPDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(scratch, { recursive: true, force: true });
  });

  process.env.TMPDIR = missingTemp;
  process.env.TEMP = missingTemp;
  process.env.TMP = missingTemp;

  const entry = { command: process.execPath, args: [] };
  const isTempError = (error) =>
    isPrivateTempDirectoryError(error) && error.code === 'temp_dir_unavailable';

  await assert.rejects(() => probeHarnessVersion(entry), isTempError);
  await assert.rejects(() => probeHarness('codex', entry), isTempError);
  await assert.rejects(() => probeHarness('pi', entry), isTempError);
  await assert.rejects(() => probeHarness('opencode', entry), isTempError);
});

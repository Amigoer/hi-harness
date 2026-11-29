import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const exec = promisify(execFile);
test(
  'native attachments preserve GIFs and constrain reads and writes to the PA workspace',
  { skip: process.platform !== 'darwin', timeout: 120_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-attachment-check-'));
    try {
      const executable = join(directory, 'check');
      await exec('xcrun', [
        'swiftc',
        'apps/desktop/native/DesktopLanguage.swift',
        'apps/desktop/native/DesktopAttachments.swift',
        'tests/native-attachments.swift',
        '-o',
        executable,
      ]);
      for (const language of ['en', 'zh-CN']) {
        const { stdout } = await exec(executable, ['-hh.desktop.language', language]);
        assert.match(stdout, /workspace containment passed/);
        assert.ok(
          stdout.includes('native image preview ' + language + ': labels passed, zoom 125% → 100%'),
        );
        console.log(stdout.trim());
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { ChannelError, type ChannelPreparationProgress } from '@hh/contracts';
import { promisify } from 'node:util';
import { installPrivateDirectory, hashLocalFile, isLocalExecutableFile } from '@hh/fs';
import type { ChannelDesktopSetup } from '@hh/plugin-sdk';

const exec = promisify(execFile);
// 公共桌面发行版使用 Apple Silicon 归档。
const archive = 'lark-cli-1.0.100-darwin-arm64.tar.gz';
const sha256 = 'd068a27f608335016a8a7fb1b3cd1fccfb96bda92075a027e2bf1c4c23134e30';

const installations = new Map<string, Promise<void>>();

export function managedCliPath(directory: string) {
  return join(directory, 'tools', 'feishu', '1.0.100', 'lark-cli');
}

export async function prepareFeishuCli(
  binary: string,
  signal: AbortSignal,
  report: (progress: ChannelPreparationProgress) => void,
) {
  const previous = installations.get(binary);
  const installation = (previous ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      signal.throwIfAborted();
      if (await isLocalExecutableFile(binary)) return;
      try {
        await installPrivateDirectory(dirname(binary), async (target, scratch) => {
          const download = join(scratch, archive);
          report({ phase: 'downloading' });
          const transfer = exec(
            '/usr/bin/curl',
            [
              '--fail',
              '--progress-bar',
              '--show-error',
              '--location',
              '--proto',
              '=https',
              '--proto-redir',
              '=https',
              '--max-time',
              '75',
              '--output',
              download,
              'https://github.com/larksuite/cli/releases/download/v1.0.100/' + archive,
            ],
            { signal },
          );
          let line = '';
          transfer.child.stderr?.on('data', (chunk: Buffer) => {
            line += chunk.toString();
            const updates = line.split(/[\r\n]/);
            line = updates.pop() ?? '';
            for (const update of updates) {
              const match = update.match(/(\d+(?:\.\d+)?)%/);
              if (match) report({ phase: 'downloading', percent: Math.floor(Number(match[1])) });
            }
          });
          await transfer;
          report({ phase: 'installing' });
          if ((await hashLocalFile(download, 'sha256', 'hex')) !== sha256)
            throw new Error('feishu_cli_checksum_mismatch');
          await exec('/usr/bin/tar', ['-xzf', download, '-C', target, 'lark-cli', 'LICENSE'], {
            signal,
          });
          if (!(await isLocalExecutableFile(join(target, 'lark-cli'))))
            throw new Error('feishu_cli_missing');
          signal.throwIfAborted();
        });
      } catch {
        signal.throwIfAborted();
        throw new ChannelError('cli_install_failed');
      }
    });
  installations.set(binary, installation);
  try {
    await installation;
  } finally {
    if (installations.get(binary) === installation) installations.delete(binary);
  }
}

export const desktop: ChannelDesktopSetup = {
  async bundle() {},
  async prepare(_value, { directory }) {
    return { cliPath: managedCliPath(directory) };
  },
};

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

/** Isolate temporary state created by a local CLI probe and remove it after completion. */
export async function withPrivateTempDirectory<T>(
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'hh-cli-probe-'));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Stage a trusted installation beside its target and publish only after preparation succeeds. */
export async function installPrivateDirectory(
  target: string,
  prepare: (payload: string, scratch: string) => Promise<void>,
): Promise<void> {
  if (!isAbsolute(target)) throw new Error('Installation target must be absolute');
  const directory = dirname(target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(directory, '.download-'));
  let cleanup = true;
  try {
    const payload = join(scratch, 'payload');
    await mkdir(payload, { mode: 0o700 });
    await prepare(payload, scratch);
    const previous = join(scratch, 'previous');
    let replaced = false;
    try {
      await rename(target, previous);
      replaced = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      await rename(payload, target);
    } catch (error) {
      if (replaced) {
        try {
          await rename(previous, target);
        } catch (restoreError) {
          cleanup = false;
          throw new AggregateError(
            [error, restoreError],
            'Installation rollback failed; previous installation retained at ' + previous,
          );
        }
      }
      throw error;
    }
  } finally {
    if (cleanup) await rm(scratch, { recursive: true, force: true });
  }
}

/** Copy a trusted package into its private staging directory, preserving relative links. */
export function copyInstallPayload(source: string, staging: string): Promise<void> {
  if (!isAbsolute(source) || !isAbsolute(staging))
    throw new Error('Installation paths must be absolute');
  return cp(source, staging, { recursive: true, verbatimSymlinks: true });
}

export async function hashLocalFile(
  path: string,
  algorithm: 'md5' | 'sha256' | 'sha512',
  encoding: 'hex' | 'base64',
): Promise<string> {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest(encoding);
}

/** Open an application-owned log for a child process; the caller closes the handle after spawning. */
export function openPrivateAppendFile(
  path: string,
): Promise<{ fd: number; close(): Promise<void> }> {
  return open(path, 'a', 0o600);
}

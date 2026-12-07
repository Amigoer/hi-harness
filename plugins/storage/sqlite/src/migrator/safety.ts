import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ApplicationError } from '@hh/contracts';
import {
  acquireDirectoryMigrationLock,
  createPrivateDirectory,
  DirectoryMigrationLockBusyError,
  DirectoryTargetNotEmptyError,
  isLocalDirectoryEmptyOrMissing,
  listActiveDirectoryMigrationLocks,
  listDirectories,
  publishStagedPrivateDirectory,
  recoverInterruptedDirectorySwap,
  removeDirectory,
  resolveCanonicalPath,
  syncPrivateDirectoryTree,
} from '@hh/fs';
import type { SqliteV2MigrationMode } from './types.js';

export const STAGING_DIR_PREFIX = '.staging-';

export interface ResolvedMigrationPaths {
  readonly canonicalSource: string;
  readonly canonicalTarget: string;
}

function isSameOrNested(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Resolves both `sourcePath` and `targetDir` through existing ancestor symlinks and rejects
 * when they point to the same path or either is nested inside the other.
 */
export async function assertSafeMigrationPaths(
  sourcePath: string,
  targetDir: string,
): Promise<ResolvedMigrationPaths> {
  if (!sourcePath || typeof sourcePath !== 'string') {
    throw new ApplicationError('invalid_request', 'storage_migration_invalid_source');
  }
  if (!targetDir || typeof targetDir !== 'string') {
    throw new ApplicationError('invalid_request', 'storage_migration_invalid_target');
  }

  const canonicalSource = await resolveCanonicalPath(sourcePath);
  const canonicalTarget = await resolveCanonicalPath(targetDir);

  if (
    isSameOrNested(canonicalSource, canonicalTarget) ||
    isSameOrNested(canonicalTarget, canonicalSource)
  ) {
    throw new ApplicationError('invalid_request', 'storage_migration_alias');
  }

  return { canonicalSource, canonicalTarget };
}

/**
 * Enforces target existence rules: in `initialize` mode, fails closed if `canonicalTarget`
 * exists as a non-directory or is a directory containing ANY entry (even unrelated files).
 */
export async function assertMigrationTargetAllowed(
  canonicalTarget: string,
  mode: SqliteV2MigrationMode,
): Promise<void> {
  if (mode === 'replace') return;

  if (!(await isLocalDirectoryEmptyOrMissing(canonicalTarget))) {
    throw new ApplicationError('conflict', 'storage_migration_target_not_empty');
  }
}

function stagingPrefixForTarget(canonicalTarget: string): string {
  return `${STAGING_DIR_PREFIX}${path.basename(canonicalTarget)}-`;
}

/**
 * Creates a target-scoped sibling staging directory
 * `<dirname(canonicalTarget)>/.staging-<targetBasename>-<uuid>` with mode 0700.
 */
export async function createStagingDirectory(canonicalTarget: string): Promise<string> {
  const parentDir = path.dirname(canonicalTarget);
  const stagingDir = path.join(
    parentDir,
    `${stagingPrefixForTarget(canonicalTarget)}${randomUUID()}`,
  );
  await createPrivateDirectory(stagingDir);
  return stagingDir;
}

/**
 * Acquires the exclusive target migration lock, recovers any prior interrupted swap, re-validates
 * target rules under the lock, runs `work(stagingDir)` in a target-scoped sibling staging
 * directory, and atomically publishes it to `canonicalTarget` on success.
 */
export async function withMigrationStaging<T>(
  canonicalTarget: string,
  mode: SqliteV2MigrationMode,
  signal: AbortSignal | undefined,
  work: (stagingDir: string) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const parentDir = path.dirname(canonicalTarget);
  const stagingDir = path.join(
    parentDir,
    `${stagingPrefixForTarget(canonicalTarget)}${randomUUID()}`,
  );

  let releaseLock: (() => Promise<void>) | undefined;
  try {
    releaseLock = await acquireDirectoryMigrationLock(canonicalTarget, stagingDir);
  } catch (error) {
    if (error instanceof DirectoryMigrationLockBusyError) {
      throw new ApplicationError('conflict', 'storage_migration_lock_busy');
    }
    throw error;
  }

  let stagingCreated = false;
  let published = false;
  try {
    await recoverInterruptedDirectorySwap(canonicalTarget);
    await assertMigrationTargetAllowed(canonicalTarget, mode);
    signal?.throwIfAborted();

    await createPrivateDirectory(stagingDir);
    stagingCreated = true;

    const result = await work(stagingDir);
    signal?.throwIfAborted();

    // Ensure every staged file and subdirectory is durably synced bottom-up before atomic publish.
    await syncPrivateDirectoryTree(stagingDir);
    signal?.throwIfAborted();

    try {
      await publishStagedPrivateDirectory(stagingDir, canonicalTarget, {
        requireEmptyTarget: mode === 'initialize',
      });
    } catch (error) {
      if (error instanceof DirectoryTargetNotEmptyError) {
        throw new ApplicationError('conflict', 'storage_migration_target_not_empty');
      }
      throw error;
    }

    published = true;
    return result;
  } finally {
    if (stagingCreated && !published) {
      await removeDirectory(stagingDir).catch(() => undefined);
    }
    await releaseLock().catch(() => undefined);
  }
}

/**
 * Removes leftover `.staging-*` directories directly under `parentDir` from prior crashed runs.
 * - When `targetDir` is provided: acquires the exclusive target migration lock before deleting
 *   any `.staging-<targetBasename>-*` directory (skipping cleanly if a live migration holds it).
 * - When `targetDir` is omitted: inspects active `.migrate-lock-*.json` files and never deletes
 *   any staging directory owned by an active concurrent migration.
 */
export async function cleanupAbandonedStagingDirectories(
  parentDir: string,
  targetDir?: string,
): Promise<readonly string[]> {
  const resolvedParent = await resolveCanonicalPath(parentDir);

  if (targetDir !== undefined) {
    const canonicalTarget = await resolveCanonicalPath(targetDir);
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await acquireDirectoryMigrationLock(canonicalTarget, '');
    } catch (error) {
      if (error instanceof DirectoryMigrationLockBusyError) {
        return [];
      }
      throw error;
    }
    try {
      const targetPrefix = stagingPrefixForTarget(canonicalTarget);
      const entries = await listDirectories(resolvedParent);
      const removed: string[] = [];
      for (const name of entries) {
        if (!name.startsWith(targetPrefix)) continue;
        const fullPath = path.join(resolvedParent, name);
        await removeDirectory(fullPath);
        removed.push(fullPath);
      }
      return removed;
    } finally {
      await releaseLock().catch(() => undefined);
    }
  }

  const activeLocks = await listActiveDirectoryMigrationLocks(resolvedParent);
  const protectedStagingPaths = new Set<string>();
  const protectedTargetPrefixes = new Set<string>();
  for (const lock of activeLocks) {
    if (lock.stagingDir) {
      protectedStagingPaths.add(await resolveCanonicalPath(lock.stagingDir));
    }
    if (lock.targetDir) {
      protectedTargetPrefixes.add(stagingPrefixForTarget(lock.targetDir));
    }
  }

  const entries = await listDirectories(resolvedParent);
  const removed: string[] = [];
  for (const name of entries) {
    if (!name.startsWith(STAGING_DIR_PREFIX)) continue;
    const fullPath = path.join(resolvedParent, name);
    if (protectedStagingPaths.has(fullPath)) continue;
    let isProtectedTarget = false;
    for (const prefix of protectedTargetPrefixes) {
      if (name.startsWith(prefix)) {
        isProtectedTarget = true;
        break;
      }
    }
    if (isProtectedTarget) continue;
    await removeDirectory(fullPath);
    removed.push(fullPath);
  }
  return removed;
}

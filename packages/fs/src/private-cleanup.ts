import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { resolveCanonicalPath } from './local.js';
import { renameAfterUnlock } from './rename.js';

export interface PrivatePathIdentity {
  readonly location: string;
  readonly fileKey: string | undefined;
  /** Identifies the file or directory generation for destructive operations. */
  readonly cleanupFileKey: string | undefined;
  readonly kind: 'directory' | 'file';
}

export interface VerifyAndCleanupPrivateDirectoryOptions {
  readonly targetPath: string;
  readonly expectedFileKey: string;
  readonly activeProtectedPaths: readonly string[];
}

export interface VerifyAndCleanupPrivateFileOptions {
  readonly targetPath: string;
  readonly expectedFileKey: string;
  readonly activeProtectedPaths: readonly string[];
  readonly sidecarSuffixes?: readonly string[];
}

export interface PrivateDirectoryCleanupResult {
  readonly status: 'cleaned' | 'missing' | 'blocked';
  readonly reason?: string;
}

/**
 * Returns a rename-stable OS inode identity (`dev:ino`) for `stat`, or `undefined`
 * when the filesystem does not expose non-zero device/inode identifiers.
 */
export function computeStableFileKey(stat: BigIntStats): string | undefined {
  if (stat.dev !== 0n || stat.ino !== 0n) {
    return `${stat.dev.toString(10)}:${stat.ino.toString(10)}`;
  }
  return undefined;
}

function computeCleanupFileKey(stat: BigIntStats): string | undefined {
  // Filesystems can recycle an inode after the original path has been removed.
  if (stat.ino === 0n || stat.birthtimeNs <= 0n) return undefined;
  return `v2:${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function checkCleanupFileKey(identity: PrivatePathIdentity, expected: string): string | undefined {
  if (identity.cleanupFileKey === undefined || identity.fileKey === expected) {
    return 'unstable_file_key';
  }
  return identity.cleanupFileKey === expected ? undefined : 'file_key_mismatch';
}

function checkPosixOwnershipAndMode(
  stat: BigIntStats,
): 'owner_mismatch' | 'permissions_too_broad' | null {
  if (process.platform === 'win32') return null;
  if (typeof process.getuid === 'function' && stat.uid !== BigInt(process.getuid())) {
    return 'owner_mismatch';
  }
  if ((Number(stat.mode) & 0o077) !== 0) {
    return 'permissions_too_broad';
  }
  return null;
}

function isSameOrNestedPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Component-aware bidirectional containment check: returns true when `left` and `right`
 * refer to the same path or either is nested inside the other (properly distinguishing
 * `..archive` from parent traversal `..`).
 */
export function privatePathsOverlap(left: string, right: string): boolean {
  const normalizedLeft = process.platform === 'win32' ? left.toLowerCase() : left;
  const normalizedRight = process.platform === 'win32' ? right.toLowerCase() : right;
  return (
    isSameOrNestedPath(normalizedLeft, normalizedRight) ||
    isSameOrNestedPath(normalizedRight, normalizedLeft)
  );
}

async function fsyncDirectoryIfSupported(dirPath: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dirPath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Resolves a stable, symlink-free identity (`location` + `fileKey`) for an existing
 * private regular file or directory owned by the current user with `0o077 === 0`.
 */
export async function identifyPrivatePath(targetPath: string): Promise<PrivatePathIdentity> {
  if (!isAbsolute(targetPath)) {
    throw new Error('Private path must be absolute');
  }
  const stat = await lstat(targetPath, { bigint: true });
  if (stat.isSymbolicLink()) {
    throw new Error('Private path must not be a symbolic link');
  }
  const kind: 'directory' | 'file' | null = stat.isDirectory()
    ? 'directory'
    : stat.isFile()
      ? 'file'
      : null;
  if (!kind) {
    throw new Error('Private path must be a regular file or directory');
  }
  const posixFailure = checkPosixOwnershipAndMode(stat);
  if (posixFailure === 'owner_mismatch') {
    throw new Error('Private path is not owned by the current user');
  }
  if (posixFailure === 'permissions_too_broad') {
    throw new Error('Private path permissions must not expose group or world access');
  }

  const canonicalPath = await realpath(targetPath);
  const canonicalStat = await lstat(canonicalPath, { bigint: true });
  if (canonicalStat.isSymbolicLink()) {
    throw new Error('Canonical private path must not be a symbolic link');
  }
  if (
    (kind === 'directory' && !canonicalStat.isDirectory()) ||
    (kind === 'file' && !canonicalStat.isFile())
  ) {
    throw new Error('Private path type changed during identification');
  }
  if (
    (stat.dev !== 0n || stat.ino !== 0n) &&
    (canonicalStat.dev !== stat.dev || canonicalStat.ino !== stat.ino)
  ) {
    throw new Error('Private path inode changed during identification');
  }

  return {
    location: canonicalPath,
    fileKey: computeStableFileKey(canonicalStat),
    cleanupFileKey:
      canonicalStat.birthtimeNs === stat.birthtimeNs
        ? computeCleanupFileKey(canonicalStat)
        : undefined,
    kind,
  };
}

/**
 * Verifies ownership, permissions, non-symlink status, non-overlap with active protected paths,
 * and `expectedFileKey` proof before atomically staging and recursively removing a retired
 * private directory. Never silently deletes mismatched or unsafe paths.
 */
export async function verifyAndCleanupPrivateDirectory(
  options: VerifyAndCleanupPrivateDirectoryOptions,
): Promise<PrivateDirectoryCleanupResult> {
  const { targetPath, expectedFileKey, activeProtectedPaths } = options;

  if (typeof expectedFileKey !== 'string' || expectedFileKey.length === 0) {
    return { status: 'blocked', reason: 'missing_file_key' };
  }
  if (expectedFileKey.startsWith('fallback:')) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    return { status: 'blocked', reason: 'path_not_absolute' };
  }

  let stat: BigIntStats;
  try {
    stat = await lstat(targetPath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    return { status: 'blocked', reason: 'symlink_rejected' };
  }
  if (!stat.isDirectory()) {
    return { status: 'blocked', reason: 'not_a_directory' };
  }
  if (computeCleanupFileKey(stat) === undefined) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }

  const posixFailure = checkPosixOwnershipAndMode(stat);
  if (posixFailure) {
    return { status: 'blocked', reason: posixFailure };
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  const parentDir = dirname(canonicalTarget);
  if (parentDir === canonicalTarget) {
    return { status: 'blocked', reason: 'root_path_rejected' };
  }

  for (const protectedPath of activeProtectedPaths) {
    if (typeof protectedPath !== 'string' || !isAbsolute(protectedPath)) {
      return { status: 'blocked', reason: 'invalid_protected_path' };
    }
    const canonicalProtected = await resolveCanonicalPath(protectedPath);
    if (privatePathsOverlap(canonicalTarget, canonicalProtected)) {
      return { status: 'blocked', reason: 'protected_path_overlap' };
    }
  }

  let identity: PrivatePathIdentity;
  try {
    identity = await identifyPrivatePath(canonicalTarget);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'identification_failed',
    };
  }

  if (identity.kind !== 'directory') {
    return { status: 'blocked', reason: 'not_a_directory' };
  }
  const keyFailure = checkCleanupFileKey(identity, expectedFileKey);
  if (keyFailure) {
    return { status: 'blocked', reason: keyFailure };
  }

  // Stage to a sibling directory before recursive removal to close TOCTOU swap windows.
  const stagedPath = join(parentDir, `.cleanup-${randomUUID()}`);
  try {
    await renameAfterUnlock(canonicalTarget, stagedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  let stagedIdentity: PrivatePathIdentity;
  try {
    stagedIdentity = await identifyPrivatePath(stagedPath);
  } catch (error) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'staged_identification_failed',
    };
  }

  if (stagedIdentity.cleanupFileKey === undefined) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'unstable_file_key' };
  }
  if (stagedIdentity.cleanupFileKey !== expectedFileKey) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'file_key_changed_during_cleanup' };
  }

  await rm(stagedPath, { recursive: true, force: false });
  await fsyncDirectoryIfSupported(parentDir).catch(() => undefined);
  return { status: 'cleaned' };
}

const DEFAULT_SQLITE_FILE_SIDECAR_SUFFIXES = ['-wal', '-shm'] as const;

function isSafeSidecarSuffix(suffix: string): boolean {
  return (
    suffix.length > 0 &&
    !suffix.includes('/') &&
    !suffix.includes('\\') &&
    !suffix.includes('..') &&
    !suffix.includes('\0')
  );
}

/**
 * Verifies ownership, permissions, non-symlink regular-file status, non-overlap with active
 * protected paths, and `expectedFileKey` proof before atomically staging and removing a single
 * retired private file (plus best-effort direct SQLite sidecars in the same directory).
 * Never removes or modifies the parent directory or unrelated sibling files/directories.
 */
export async function verifyAndCleanupPrivateFile(
  options: VerifyAndCleanupPrivateFileOptions,
): Promise<PrivateDirectoryCleanupResult> {
  const { targetPath, expectedFileKey, activeProtectedPaths } = options;

  if (typeof expectedFileKey !== 'string' || expectedFileKey.length === 0) {
    return { status: 'blocked', reason: 'missing_file_key' };
  }
  if (expectedFileKey.startsWith('fallback:')) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    return { status: 'blocked', reason: 'path_not_absolute' };
  }

  let stat: BigIntStats;
  try {
    stat = await lstat(targetPath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    return { status: 'blocked', reason: 'symlink_rejected' };
  }
  if (!stat.isFile()) {
    return { status: 'blocked', reason: 'not_a_file' };
  }
  if (computeCleanupFileKey(stat) === undefined) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }

  const posixFailure = checkPosixOwnershipAndMode(stat);
  if (posixFailure) {
    return { status: 'blocked', reason: posixFailure };
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  const parentDir = dirname(canonicalTarget);
  if (parentDir === canonicalTarget) {
    return { status: 'blocked', reason: 'root_path_rejected' };
  }

  const canonicalProtectedPaths: string[] = [];
  for (const protectedPath of activeProtectedPaths) {
    if (typeof protectedPath !== 'string' || !isAbsolute(protectedPath)) {
      return { status: 'blocked', reason: 'invalid_protected_path' };
    }
    const canonicalProtected = await resolveCanonicalPath(protectedPath);
    canonicalProtectedPaths.push(canonicalProtected);
    if (privatePathsOverlap(canonicalTarget, canonicalProtected)) {
      return { status: 'blocked', reason: 'protected_path_overlap' };
    }
  }

  let identity: PrivatePathIdentity;
  try {
    identity = await identifyPrivatePath(canonicalTarget);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'identification_failed',
    };
  }

  if (identity.kind !== 'file') {
    return { status: 'blocked', reason: 'not_a_file' };
  }
  const keyFailure = checkCleanupFileKey(identity, expectedFileKey);
  if (keyFailure) {
    return { status: 'blocked', reason: keyFailure };
  }

  // Stage to a sibling file in the same parent directory before unlinking to close TOCTOU swap windows.
  const stagedPath = join(parentDir, `.cleanup-file-${randomUUID()}`);
  try {
    await renameAfterUnlock(canonicalTarget, stagedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  let stagedIdentity: PrivatePathIdentity;
  try {
    stagedIdentity = await identifyPrivatePath(stagedPath);
  } catch (error) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'staged_identification_failed',
    };
  }

  if (stagedIdentity.kind !== 'file') {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'not_a_file' };
  }
  if (stagedIdentity.cleanupFileKey === undefined) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'unstable_file_key' };
  }
  if (stagedIdentity.cleanupFileKey !== expectedFileKey) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'file_key_changed_during_cleanup' };
  }

  await rm(stagedPath, { force: false });

  // Best-effort removal of direct SQLite sidecars of this exact file in the same parent directory.
  const baseName = basename(canonicalTarget);
  const sidecarSuffixes = options.sidecarSuffixes ?? DEFAULT_SQLITE_FILE_SIDECAR_SUFFIXES;
  const candidateSidecars = new Set<string>();
  for (const suffix of sidecarSuffixes) {
    if (!isSafeSidecarSuffix(suffix)) continue;
    const candidate = `${canonicalTarget}${suffix}`;
    if (dirname(candidate) === parentDir) {
      candidateSidecars.add(candidate);
    }
  }
  for (const lockName of [
    `.${baseName}.storage.lock`,
    `.${baseName}.storage.lock.sqlite`,
    `.${baseName}.storage.lock.sqlite-wal`,
    `.${baseName}.storage.lock.sqlite-shm`,
    `..${baseName}.storage.lock`,
    `..${baseName}.storage.lock.sqlite`,
  ]) {
    candidateSidecars.add(join(parentDir, lockName));
  }

  for (const sidecarPath of candidateSidecars) {
    try {
      const sidecarStat = await lstat(sidecarPath, { bigint: true });
      if (sidecarStat.isSymbolicLink() || !sidecarStat.isFile()) continue;
      if (
        process.platform !== 'win32' &&
        typeof process.getuid === 'function' &&
        sidecarStat.uid !== BigInt(process.getuid())
      ) {
        continue;
      }
      const canonicalSidecar = await realpath(sidecarPath);
      if (dirname(canonicalSidecar) !== parentDir) continue;
      if (canonicalProtectedPaths.some((p) => privatePathsOverlap(canonicalSidecar, p))) {
        continue;
      }
      await rm(sidecarPath, { force: true });
    } catch {
      // Best-effort sidecar cleanup: ignore missing or inaccessible sidecars.
    }
  }

  await fsyncDirectoryIfSupported(parentDir).catch(() => undefined);
  return { status: 'cleaned' };
}

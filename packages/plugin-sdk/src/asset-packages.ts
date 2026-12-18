import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { unzipSync } from 'fflate';
import {
  ApplicationError,
  petAssetsMaxBytes,
  petZipMaxBytes,
  themeImagePath,
  themeMaxImages,
  themeZipMaxBytes,
  type RequestContext,
  type PetPluginManifest,
  type InstalledPetEntry,
} from '@hi-harness/contracts';
import type { readPrivateBytesFile } from '@hi-harness/fs';
export function assetDirectory(root: string, context?: RequestContext) {
  if (!context) throw new ApplicationError('unauthenticated', 'Account required');
  const key = createHash('sha256')
    .update(JSON.stringify([context.scope.tenantId, context.scope.accountId]))
    .digest('hex');
  return join(root, key);
}

export function createArchiveCache<Item>(parseItem: (bytes: Uint8Array, path: string) => Item) {
  // Cache only metadata, never ZIP bytes or decoded images.
  const catalogCache = new Map<string, { revision: string; item: Item | null }>();
  function remember(path: string, revision: string, item: Item | null) {
    if (!catalogCache.has(path) && catalogCache.size >= 64)
      catalogCache.delete(catalogCache.keys().next().value!);
    catalogCache.set(path, { revision, item });
    return item;
  }
  type Archive = NonNullable<Awaited<ReturnType<typeof readPrivateBytesFile>>>;
  function archiveItem(path: string, archive: Archive) {
    const cached = catalogCache.get(path);
    if (cached?.revision === archive.revision) return cached.item;
    return remember(
      path,
      archive.revision,
      archive.bytes.length ? parseItem(archive.bytes, path) : null,
    );
  }

  return { catalogCache, remember, archiveItem };
}
export function readAssetArchive(archive: Uint8Array, kind: 'theme' | 'pet' | 'preferences') {
  const manifestName = kind + '.json';
  const maxBytes = kind === 'pet' ? petZipMaxBytes : themeZipMaxBytes;
  const assetLimit = kind === 'pet' ? petAssetsMaxBytes : maxBytes;
  const assetPattern =
    kind === 'pet' ? /^assets\/[a-zA-Z0-9_-]+\.(?:png|svg|gif)$/ : themeImagePath;
  function invalid(): never {
    throw new ApplicationError('invalid_request', 'Invalid ' + kind + ' archive');
  }
  try {
    if (!archive.length || archive.length > maxBytes) invalid();
    const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
    // The exchange format has a manifest and its declared images, no ZIP64, links, or directories.
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50)
      end--;
    if (
      end < 0 ||
      end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length ||
      bytes.readUInt16LE(end + 4) !== 0 ||
      bytes.readUInt16LE(end + 6) !== 0 ||
      bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10) ||
      bytes.readUInt16LE(end + 10) < (kind === 'pet' ? 2 : 1) ||
      bytes.readUInt16LE(end + 10) > (kind === 'pet' ? 34 : themeMaxImages + 1)
    )
      invalid();
    const count = bytes.readUInt16LE(end + 10);
    let imageBytes = 0;
    let offset = bytes.readUInt32LE(end + 16);
    if (offset + bytes.readUInt32LE(end + 12) !== end) invalid();
    const checks = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) invalid();
      const length = bytes.readUInt16LE(offset + 28);
      const name = bytes.toString('utf8', offset + 46, offset + 46 + length);
      const mode = bytes.readUInt32LE(offset + 38) >>> 16;
      if ((mode & 0xf000) !== 0 && (mode & 0xf000) !== 0x8000) invalid();
      if (
        checks.has(name) ||
        bytes.readUInt16LE(offset + 8) & 1 ||
        bytes.readUInt16LE(offset + 34) !== 0
      )
        invalid();
      if (name !== manifestName && !assetPattern.test(name)) invalid();
      const max = name === manifestName ? 64 * 1024 : assetLimit;
      if (kind !== 'pet' || name !== manifestName) imageBytes += bytes.readUInt32LE(offset + 24);
      if (imageBytes > assetLimit || bytes.readUInt32LE(offset + 24) > max) invalid();
      checks.set(name, bytes.readUInt32LE(offset + 16));
      offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    }
    if (offset !== end || !checks.has(manifestName)) invalid();
    const files = unzipSync(bytes, {
      filter: (file) => {
        if (
          !checks.has(file.name) ||
          file.originalSize > (file.name === manifestName ? 65536 : assetLimit)
        )
          invalid();
        return true;
      },
    });
    for (const [name, checksum] of checks)
      if (!files[name] || crc32(files[name]!) !== checksum) invalid();

    return files;
  } catch {
    invalid();
  }
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => JSON.stringify(key) + ':' + canonical(value))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
export function assetContentDigest(
  manifest: PetPluginManifest | import('@hi-harness/contracts').ThemePluginManifest,
  files: InstalledPetEntry['files'],
): string {
  return createHash('sha256')
    .update(
      canonical({
        manifest,
        files: [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      }),
    )
    .digest('hex');
}

import { crc32 } from 'node:zlib';
import { imageSize } from 'image-size';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { z } from 'zod';
import {
  ApplicationError,
  themeImageType,
  defaultThemeId,
  type ThemeCatalogEvent,
  type ThemeCatalog,
  themeMaxImages,
  validThemeDimensions,
  themeSchema,
  themePreferencesSchema,
  themeResources,
  themeZipMaxBytes,
  type RequestContext,
  type ThemeCatalogItem,
  type ThemePluginManifest,
} from '@hi-harness/contracts';
import {
  listDirectories,
  localFileRevision,
  readPackageAsset,
  readPrivateBytesFile,
  readLocalConfigText,
  updatePrivateTextFile,
  updatePrivateBytesFile,
} from '@hi-harness/fs';
import {
  assetDirectory,
  createArchiveCache,
  readAssetArchive,
  assetContentDigest,
} from './asset-packages.js';
import type { PluginRegistry } from './registry.js';

export const installedThemeSchema = z.strictObject({
  manifest: themeSchema,
  assets: z.string().regex(/^(?:\.\.\/node_modules\/(?:@[a-z0-9-]+\/)?|\.\/themes\/)[a-z0-9-]+$/),
  files: z
    .array(z.strictObject({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
    .max(themeMaxImages),
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
type InstalledTheme = z.infer<typeof installedThemeSchema>;
function invalid(): never {
  throw new ApplicationError('invalid_request', 'Invalid theme package');
}
function conflict(): never {
  throw new ApplicationError('conflict', 'Theme changed or reserved');
}
function preview(bytes?: Uint8Array) {
  if (!bytes || bytes.length > 32768) return {};
  const type = themeImageType(bytes);
  return type
    ? { previewUrl: 'data:image/' + type + ';base64,' + Buffer.from(bytes).toString('base64') }
    : {};
}
function validateImage(bytes: Uint8Array) {
  const type = themeImageType(bytes);
  if (!type) invalid();
  // A valid dimension header alone does not make a complete image.
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'gif') {
    // Skip the global color table. A frame needs a descriptor, image data and terminator.
    const flags = data[10] ?? 0;
    const frame = data.indexOf(0x2c, 13 + (flags & 128 ? 6 << (flags & 7) : 0));
    if (frame < 0 || frame + 15 > data.length || data.at(-2) !== 0 || data.at(-1) !== 0x3b)
      invalid();
  }
  if (type === 'png') {
    let pixels = false,
      end = false;
    for (let offset = 8; offset + 12 <= data.length; ) {
      const next = offset + 12 + data.readUInt32BE(offset);
      if (
        next > data.length ||
        crc32(data.subarray(offset + 4, next - 4)) !== data.readUInt32BE(next - 4)
      )
        invalid();
      const tag = data.toString('ascii', offset + 4, offset + 8);
      if (offset === 8 && tag !== 'IHDR') invalid();
      if (tag === 'IDAT' && next > offset + 12) pixels = true;
      if (tag === 'IEND') {
        end = next === data.length && next === offset + 12;
        break;
      }
      offset = next;
    }
    if (!pixels || !end) invalid();
  }
  if (type === 'jpeg' && data.lastIndexOf(Buffer.from([0xff, 0xd9])) < 4) invalid();
  if (type === 'webp' && (data.length < 30 || data.readUInt32LE(4) + 8 !== data.length)) invalid();
  const { width, height } = imageSize(bytes);
  if (!width || !height || !validThemeDimensions(width, height)) invalid();
}
function describe(
  manifest: ThemePluginManifest,
  images: Record<string, Uint8Array>,
  builtin: boolean,
): ThemeCatalogItem {
  const files = Array.from(themeResources(manifest), (path) => {
    const bytes = images[path];
    if (!bytes) invalid();
    validateImage(bytes);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  return {
    manifest,
    builtin,
    ...preview(manifest.preview ? images[manifest.preview] : undefined),
    contentDigest: assetContentDigest(manifest, files),
  };
}
export function themeManifestArchive(bytes: Uint8Array) {
  if (bytes.length > 65536) invalid();
  return zipSync({ 'theme.json': bytes });
}
function readPreferences(bytes: Uint8Array) {
  const files = readAssetArchive(bytes, 'preferences');
  try {
    const settings = themePreferencesSchema.parse(
      JSON.parse(new TextDecoder().decode(files['preferences.json'])),
    );
    return { files, settings };
  } catch {
    invalid();
  }
}
function inspect(bytes: Uint8Array) {
  const files = readAssetArchive(bytes, 'theme');
  try {
    const manifest = themeSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['theme.json'])),
    );
    if (Object.keys(files).length !== themeResources(manifest).size + 1) invalid();
    return describe(manifest, files, false);
  } catch {
    invalid();
  }
}
export function prepareInstalledThemes(entries: InstalledTheme[], directory: string) {
  const installed = new Map(entries.map((entry) => [entry.manifest.id, entry]));
  for (const { manifest, files, contentDigest, assets } of entries) {
    const paths = themeResources(manifest);
    if (
      (assets.startsWith('./') && assets !== './themes/' + manifest.id) ||
      paths.size !== files.length ||
      !files.every((file) => paths.delete(file.path)) ||
      assetContentDigest(manifest, files) !== contentDigest
    )
      invalid();
  }
  return {
    register(registry: PluginRegistry) {
      for (const { manifest } of entries)
        registry.register({
          manifest: { ...manifest, implementation: 'implemented' },
          installation: () => ({ state: 'loaded' }),
        });
    },
    port(registry: PluginRegistry) {
      const enabled = (id: string) => registry.policy(id)?.enabled !== false;
      return {
        reserved: (id: string) => installed.has(id),
        catalog: () =>
          Promise.all(
            entries
              .filter((entry) => enabled(entry.manifest.id))
              .map(async ({ manifest, contentDigest, files, assets }) => {
                const item = { manifest, contentDigest, builtin: true };
                if (!manifest.preview) return item;
                const bytes = await readPackageAsset(
                  resolve(directory, assets),
                  manifest.preview,
                ).catch(() => undefined);
                if (
                  !bytes ||
                  createHash('sha256').update(bytes).digest('hex') !==
                    files.find((file) => file.path === manifest.preview)?.sha256
                )
                  return item;
                return { ...item, ...preview(bytes) };
              }),
          ),
        async exportArchive(id: string, digest: string) {
          const entry = installed.get(id);
          if (!entry || !enabled(id) || entry.contentDigest !== digest) conflict();
          const files: Record<string, Uint8Array> = {
            'theme.json': strToU8(JSON.stringify(entry.manifest)),
          };
          let size = files['theme.json']!.length;
          for (const { path } of entry.files) {
            const bytes = await readPackageAsset(resolve(directory, entry.assets), path);
            size += bytes.length;
            if (size > themeZipMaxBytes) invalid();
            files[path] = bytes;
          }
          if (describe(entry.manifest, files, true).contentDigest !== digest) invalid();
          const archive = zipSync(files, { level: 0 });
          if (archive.length > themeZipMaxBytes) invalid();
          return archive;
        },
      };
    },
  };
}
export type InstalledThemes = ReturnType<ReturnType<typeof prepareInstalledThemes>['port']>;
export type ThemeCatalogPort = ReturnType<typeof createManagedThemes>;
export function createManagedThemes(builtin: InstalledThemes, root: string) {
  const validId = /^[a-z][a-z0-9-]{0,63}$/;
  const directory = (ctx: RequestContext) => assetDirectory(root, ctx);
  const selection = (ctx: RequestContext) => join(directory(ctx), 'current.txt');
  function pathFor(ctx: RequestContext, id: string) {
    if (!validId.test(id)) invalid();
    if (builtin.reserved(id)) conflict();
    return join(directory(ctx), id, 'theme.zip');
  }
  const listeners = new Map<(event: ThemeCatalogEvent) => void, string>();
  function changed(ctx: RequestContext) {
    const owner = directory(ctx);
    for (const [send, key] of listeners) if (key === owner) send({ type: 'theme.catalog' });
  }
  // Invalid archives are still installed. Keep their exact byte digest for explicit removal.
  const { catalogCache, remember, archiveItem } = createArchiveCache<ThemeCatalogItem>(
    (bytes, path) => {
      const id = basename(dirname(path));
      try {
        const item = inspect(bytes);
        if (item.manifest.id !== id) invalid();
        return item;
      } catch {
        return {
          manifest: themeSchema.parse({
            id,
            name: id,
            version: '0.0.0',
            contractVersion: 1,
          }),
          builtin: false,
          invalid: true,
          contentDigest: createHash('sha256').update(bytes).digest('hex'),
        };
      }
    },
  );
  async function installed(ctx: RequestContext, id: string) {
    const path = pathFor(ctx, id);
    const cached = catalogCache.get(path);
    if (cached && cached.revision === (await localFileRevision(path))) return cached.item;
    const archive = await readPrivateBytesFile(path, themeZipMaxBytes);
    return archive && archiveItem(path, archive);
  }
  async function catalog(ctx: RequestContext): Promise<ThemeCatalog> {
    const items: ThemeCatalogItem[] = await builtin.catalog();
    for (const id of await listDirectories(directory(ctx))) {
      if (!validId.test(id) || builtin.reserved(id)) continue;
      const item = await installed(ctx, id);
      if (item) items.push(item);
    }
    const saved = await readLocalConfigText(selection(ctx), { optional: true, maxBytes: 128 });
    return {
      items,
      currentId:
        items.find((i) => !i.invalid && i.manifest.id === saved)?.manifest.id ?? defaultThemeId,
    };
  }
  const preferencesPath = (ctx: RequestContext, id: string) =>
    join(directory(ctx), id, 'preferences.zip');
  async function checked(ctx: RequestContext, id: string, digest: string) {
    const item: ThemeCatalogItem | null | undefined = builtin.reserved(id)
      ? (await builtin.catalog()).find((i) => i.manifest.id === id)
      : await installed(ctx, id);
    if (!item || item.invalid || item.contentDigest !== digest) conflict();
    return item;
  }
  async function apply(ctx: RequestContext, id: string, digest: string, failedDigest?: string) {
    let updated = false;
    await updatePrivateTextFile(
      selection(ctx),
      async (current) => {
        // A late decoder failure must never undo a newer selection.
        if (failedDigest !== undefined) {
          if (id !== defaultThemeId || !current) conflict();
          await checked(ctx, current, failedDigest);
        }
        await checked(ctx, id, digest);
        updated = current !== id;
        return id;
      },
      128,
    );
    if (updated) changed(ctx);
  }
  return {
    catalog,
    apply,
    async preferences(ctx: RequestContext, id: string, digest: string) {
      if (!validId.test(id)) invalid();
      const archive = await readPrivateBytesFile(preferencesPath(ctx, id), themeZipMaxBytes);
      if (!archive?.bytes.length) return new Uint8Array();
      try {
        const { id: owner, contentDigest } = readPreferences(archive.bytes).settings;
        if (owner === id && contentDigest === digest) return archive.bytes;
      } catch {
        // A damaged override must not prevent loading or resetting the original theme.
      }
      return new Uint8Array();
    },
    async savePreferences(ctx: RequestContext, bytes: Uint8Array) {
      const { files, settings } = readPreferences(bytes);
      const { id, contentDigest, ...patch } = settings;
      await updatePrivateBytesFile(preferencesPath(ctx, id), themeZipMaxBytes, async () => {
        const item = await checked(ctx, id, contentDigest);
        const original = themeResources(item.manifest);
        const needed = new Set<string>();
        for (const layer of [patch.light, patch.dark])
          if (layer && !original.has(layer.image)) needed.add(layer.image);
        if (Object.keys(files).length !== needed.size + 1) invalid();
        for (const path of needed) {
          const file = files[path];
          if (!file) invalid();
          try {
            validateImage(file);
          } catch {
            invalid();
          }
        }
        return Object.keys(patch).length ? bytes : new Uint8Array();
      });
    },
    subscribe(ctx: RequestContext, send: (event: ThemeCatalogEvent) => void) {
      listeners.set(send, directory(ctx));
      return () => {
        listeners.delete(send);
      };
    },
    async importArchive(ctx: RequestContext, bytes: Uint8Array, expected: string | null) {
      const item = inspect(bytes);
      const path = pathFor(ctx, item.manifest.id);
      const revision = await updatePrivateBytesFile(path, themeZipMaxBytes, async (previous) => {
        const prior = previous && archiveItem(path, previous);
        if (prior?.invalid) conflict();
        const digest = prior?.contentDigest ?? null;
        if (digest === item.contentDigest) return undefined;
        if (digest !== expected) conflict();
        return bytes;
      });
      if (revision) {
        remember(path, revision, item);
        changed(ctx);
      }
      return item;
    },
    async exportArchive(ctx: RequestContext, id: string, digest: string) {
      if (builtin.reserved(id)) return builtin.exportArchive(id, digest);
      const path = pathFor(ctx, id);
      const archive = await readPrivateBytesFile(path, themeZipMaxBytes);
      const item = archive && archiveItem(path, archive);
      if (!archive || !item || item.invalid || item.contentDigest !== digest) conflict();
      return archive.bytes;
    },
    async remove(ctx: RequestContext, id: string, digest: string) {
      const path = pathFor(ctx, id);
      await updatePrivateTextFile(
        selection(ctx),
        async (current) => {
          // Serialize uninstall with pending preference writes, including a quick reinstall.
          await updatePrivateBytesFile(
            preferencesPath(ctx, id),
            themeZipMaxBytes,
            async (prefs) => {
              const revision = await updatePrivateBytesFile(
                path,
                themeZipMaxBytes,
                async (previous) => {
                  if (!previous || archiveItem(path, previous)?.contentDigest !== digest)
                    conflict();
                  return new Uint8Array();
                },
              );
              if (revision) remember(path, revision, null);
              return prefs?.bytes.length ? new Uint8Array() : undefined;
            },
          );
          return current && current !== id ? current : defaultThemeId;
        },
        128,
      );
      changed(ctx);
    },
  };
}

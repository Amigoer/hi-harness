import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { distributionRoot } from '../dev/distribution.mjs';

const manifest = JSON.parse(await readFile(join(distributionRoot, 'package.json'), 'utf8'));
export const nativeBuild = manifest.hhMacOSBuild
  ? await import(pathToFileURL(join(distributionRoot, manifest.hhMacOSBuild)).href)
  : undefined;
export const editionSource =
  nativeBuild?.editionSource ??
  join(import.meta.dirname, '../../apps/desktop/native/DesktopEdition.swift');

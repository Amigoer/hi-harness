import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function bundleResources(resources, nativeChannels) {
  const archive = process.env.HH_MACOS_BROWSER_EXTENSION_ZIP;
  if (archive && nativeChannels.some(({ id }) => id === 'browser-side-chat'))
    await copyFile(archive, join(resources, 'hi-harness-chrome.zip'));
}

import { isAbsolute } from 'node:path';
import { readLocalConfigText, updatePrivateTextFile } from '@hh/fs';
import type { SecretStore } from './ports.js';

function decode(text: string | undefined): Record<string, string> {
  if (text === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('credential_file_invalid');
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.values(value).some((item) => typeof item !== 'string')
  )
    throw new Error('credential_file_invalid');
  return value as Record<string, string>;
}

/** Plaintext credentials in an application-owned private file; apply scoped stores as usual. */
export function createFileSecretStore(file: string): SecretStore {
  if (!isAbsolute(file)) throw new Error('credential_file_absolute_path_required');
  return {
    async read(key) {
      const values = decode(await readLocalConfigText(file, { optional: true }));
      return Object.hasOwn(values, key) ? values[key]! : null;
    },
    async write(key, value) {
      await updatePrivateTextFile(
        file,
        (current) => JSON.stringify({ ...decode(current), [key]: value }, null, 2) + '\n',
      );
    },
    async delete(key) {
      await updatePrivateTextFile(file, (current) => {
        const values = decode(current);
        delete values[key];
        return JSON.stringify(values, null, 2) + '\n';
      });
    },
  };
}

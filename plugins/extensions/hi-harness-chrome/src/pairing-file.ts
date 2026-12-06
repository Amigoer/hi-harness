import { randomUUID } from 'node:crypto';
import { ApplicationError } from '@hh/contracts';
import {
  copyPrivateFile,
  localFileRevision,
  readPrivateBytesFile,
  updatePrivateBytesFile,
} from '@hh/fs';

const limit = 1_048_576;

export class CorruptPairingFileError extends ApplicationError {
  constructor() {
    super(
      'invalid_request',
      'Browser pairing records are unreadable. Reset pairing in Connections.',
    );
  }
}

export async function readPairingFile(file: string) {
  return (await readPrivateBytesFile(file, limit))?.bytes;
}

export function parsePairingFile(contents: Uint8Array | string): unknown {
  try {
    const text =
      typeof contents === 'string'
        ? contents
        : new TextDecoder('utf-8', { fatal: true }).decode(contents);
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError)
      throw new CorruptPairingFileError();
    throw error;
  }
}

// A stale reset must preserve a repaired ledger, including records belonging to other accounts.
export async function resetCorruptPairingFile(file: string) {
  await updatePrivateBytesFile(file, limit, async (current) => {
    if (!current) return;
    try {
      parsePairingFile(current.bytes);
      return;
    } catch (error) {
      if (!(error instanceof CorruptPairingFileError)) throw error;
    }
    await copyPrivateFile(file, file + '.corrupt-' + randomUUID());
    if ((await localFileRevision(file)) !== current.revision)
      throw new ApplicationError('conflict', 'Pairing records changed during recovery');
    return Buffer.from('[]');
  });
}

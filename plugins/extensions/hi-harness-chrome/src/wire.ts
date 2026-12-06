import { Buffer } from 'node:buffer';
import type { Readable, Writable } from 'node:stream';
import { once } from 'node:events';

const maxFrame = 1024 * 1024;
// Chrome applies its 1 MiB limit to replies. An explicit 20 MiB upload may arrive as one request.
const maxUploadFrame = Math.ceil((20 * 1024 * 1024) / 3) * 4 + 4096;
function isUpload(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'op' in value && value.op === 'uploadImage';
}

export async function* frames(input: Readable, allowUpload = false): AsyncGenerator<unknown> {
  const header = Buffer.alloc(4);
  let headerSize = 0,
    length = 0,
    received = 0;
  let chunks: Buffer[] = [];
  for await (const part of input) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    let pos = 0;
    while (pos < chunk.length) {
      if (!length) {
        const n = Math.min(4 - headerSize, chunk.length - pos);
        chunk.copy(header, headerSize, pos, pos + n);
        headerSize += n;
        pos += n;
        if (headerSize < 4) continue;
        length = header.readUInt32LE(0);
        headerSize = 0;
        if (!length || length > (allowUpload ? maxUploadFrame : maxFrame))
          throw Error('invalid_frame');
      }
      const n = Math.min(length - received, chunk.length - pos);
      if (n) chunks.push(chunk.subarray(pos, pos + n));
      pos += n;
      received += n;
      if (received === length) {
        const bytes = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, length);
        const value: unknown = JSON.parse(bytes.toString('utf8'));
        if (length > maxFrame && !isUpload(value)) throw Error('invalid_frame');
        length = received = 0;
        chunks = [];
        yield value;
      }
    }
  }
  if (headerSize || length) throw Error('incomplete_frame');
}
export async function writeFrame(output: Writable, value: unknown, allowUpload = false) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > (allowUpload && isUpload(value) ? maxUploadFrame : maxFrame))
    throw Error('frame_too_large');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  if (!output.write(Buffer.concat([header, body]))) await once(output, 'drain');
}

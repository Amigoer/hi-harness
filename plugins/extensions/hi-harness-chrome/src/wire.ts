import { Buffer } from 'node:buffer';
import type { Readable, Writable } from 'node:stream';
import { once } from 'node:events';

const maxFrame = 1024 * 1024;
// Chrome applies its 1 MiB limit to replies. An explicit 20 MiB upload may arrive as one request.
const maxUploadFrame = Math.ceil((20 * 1024 * 1024) / 3) * 4 + 4096;
function isUpload(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'op' in value && value.op === 'uploadImage';
}

export async function* decodedFrames(input: Readable, allowUpload = false, retainUpload = false) {
  const header = Buffer.alloc(4);
  let headerSize = 0,
    length = 0,
    received = 0;
  let body: Buffer | undefined;
  let fragments: Buffer[] = [];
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
      if (n) {
        const bytes = chunk.subarray(pos, pos + n);
        if (n === length) body = bytes;
        else {
          // Reserve at most twice the bytes actually received. A partial header cannot
          // reserve a maximum-sized upload, and a complete upload needs no end-of-frame concat.
          if (!body && (received + n) * 2 >= length) {
            body = Buffer.allocUnsafe(length);
            let offset = 0;
            for (const fragment of fragments) offset += fragment.copy(body, offset);
            fragments = [];
          }
          if (body) bytes.copy(body, received);
          else fragments.push(bytes);
        }
      }
      pos += n;
      received += n;
      if (received === length) {
        const value: unknown = JSON.parse(body!.toString('utf8'));
        const large = length > maxFrame;
        if (large && !isUpload(value)) throw Error('invalid_frame');
        const uploadBody = large && retainUpload ? body : undefined;
        length = received = 0;
        body = undefined;
        yield { value, uploadBody };
      }
    }
  }
  if (headerSize || length) throw Error('incomplete_frame');
}
export async function* frames(input: Readable, allowUpload = false): AsyncGenerator<unknown> {
  for await (const frame of decodedFrames(input, allowUpload)) yield frame.value;
}
export async function writeFrame(
  output: Writable,
  value: unknown,
  allowUpload = false,
  decodedUpload?: Buffer,
) {
  const body = decodedUpload ?? JSON.stringify(value);
  const size = Buffer.byteLength(body);
  if (size > (allowUpload && isUpload(value) ? maxUploadFrame : maxFrame))
    throw Error('frame_too_large');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(size);
  // Both pieces enter the writable before yielding, even with concurrent replies.
  output.cork();
  output.write(header);
  const ready = output.write(body);
  output.uncork();
  if (!ready) await once(output, 'drain');
}

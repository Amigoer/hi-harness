import { AsyncLocalStorage } from 'node:async_hooks';
import { ApplicationError } from '@hh/contracts';
import type { StreamKey } from './stream-key.js';

/**
 * Per-`streamKey` in-memory FIFO serial lock.
 * Guarantees same-stream isolation and ordering (`Primary write === cache update === queue enqueue`)
 * without blocking unrelated streamKeys or holding locks across peer I/O.
 */
export class StreamLockManager {
  private readonly tails = new Map<StreamKey, Promise<void>>();
  private readonly heldStreams = new AsyncLocalStorage<ReadonlySet<StreamKey>>();

  async runExclusive<T>(streamKey: StreamKey, fn: () => Promise<T> | T): Promise<T> {
    const held = this.heldStreams.getStore();
    if (held?.has(streamKey)) {
      throw new ApplicationError(
        'internal',
        `nested_stream_lock: reentrant lock acquisition on stream "${streamKey}"`,
      );
    }

    const previous = this.tails.get(streamKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => current);
    this.tails.set(streamKey, nextTail);
    await previous;
    const nextHeld = new Set<StreamKey>(held);
    nextHeld.add(streamKey);
    try {
      return await this.heldStreams.run(nextHeld, () => fn());
    } finally {
      release();
      if (this.tails.get(streamKey) === nextTail) {
        this.tails.delete(streamKey);
      }
    }
  }

  /** Count of streamKeys with active or queued work. */
  get activeCount(): number {
    return this.tails.size;
  }
}

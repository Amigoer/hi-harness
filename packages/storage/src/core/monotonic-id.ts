/** The exact 3 cursor-bearing entities whose monotonic integer IDs replace SQLite AUTOINCREMENT. */
export const MONOTONIC_SEQUENCE_ENTITY_TYPES = [
  'goal_progress',
  'recent_message',
  'recent_jsonl_chunk',
] as const;

export type MonotonicSequenceEntityType = (typeof MONOTONIC_SEQUENCE_ENTITY_TYPES)[number];

export interface MaxSeqReader {
  /**
   * Returns the global maximum integer primary key currently persisted on Primary across
   * ALL PAs for `entityType` (or `0` when empty).
   */
  maxSeq(entityType: MonotonicSequenceEntityType): Promise<number>;
}

export type MaxSeqProvider = MaxSeqReader | (() => MaxSeqReader);

/**
 * Allocates strictly increasing positive integer IDs globally per `entityType` across ALL PAs,
 * serialized via a per-`entityType` in-process async queue.
 *
 * Lazily seeds once on first call from `primaryReader.maxSeq(entityType)` (scanning all PAs on
 * SQLite v2 or the full table on unified SQLite v1) so two PAs on a split v2 Primary never
 * allocate colliding integer PKs when replicated to a unified v1 Peer.
 */
export class MonotonicIdAllocator {
  private readonly counters = new Map<MonotonicSequenceEntityType, number>();
  private readonly queues = new Map<MonotonicSequenceEntityType, Promise<void>>();
  private epoch = 0;

  constructor(private readonly readerProvider: MaxSeqProvider) {}

  private resolveReader(): MaxSeqReader {
    return typeof this.readerProvider === 'function' ? this.readerProvider() : this.readerProvider;
  }

  private runSerialized<T>(
    entityType: MonotonicSequenceEntityType,
    work: () => Promise<T>,
  ): Promise<T> {
    const prev = this.queues.get(entityType) ?? Promise.resolve();
    const run = prev.then(work, work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(entityType, tail);
    void tail.then(() => {
      if (this.queues.get(entityType) === tail) {
        this.queues.delete(entityType);
      }
    });
    return run;
  }

  private async ensureSeeded(entityType: MonotonicSequenceEntityType): Promise<number> {
    while (true) {
      const existing = this.counters.get(entityType);
      if (existing !== undefined) return existing;
      const seedEpoch = this.epoch;
      const max = await this.resolveReader().maxSeq(entityType);
      if (!Number.isSafeInteger(max) || max < 0) {
        throw new RangeError(
          `Invalid maxSeq(${entityType}): expected non-negative safe integer, got ${String(max)}`,
        );
      }
      if (this.epoch === seedEpoch) {
        this.counters.set(entityType, max);
        return max;
      }
    }
  }

  /** Allocates the next globally unique monotonic integer ID for `entityType`. */
  async next(entityType: MonotonicSequenceEntityType): Promise<number> {
    return this.runSerialized(entityType, async () => {
      const current = await this.ensureSeeded(entityType);
      const nextValue = current + 1;
      this.counters.set(entityType, nextValue);
      return nextValue;
    });
  }

  /** Allocates `count` consecutive globally unique monotonic integer IDs in one atomic step. */
  async allocate(entityType: MonotonicSequenceEntityType, count: number): Promise<number[]> {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`Invalid allocation count: ${String(count)}`);
    }
    if (count === 0) return [];
    return this.runSerialized(entityType, async () => {
      const current = await this.ensureSeeded(entityType);
      const result: number[] = [];
      for (let i = 1; i <= count; i++) {
        result.push(current + i);
      }
      this.counters.set(entityType, current + count);
      return result;
    });
  }

  /** Returns the currently cached global high-water mark for `entityType`, or `undefined`. */
  peek(entityType: MonotonicSequenceEntityType): number | undefined {
    return this.counters.get(entityType);
  }

  /** Clears cached counters (MUST be called on `switchPrimary` so the new Primary re-seeds). */
  reset(): void {
    this.epoch += 1;
    this.counters.clear();
  }
}

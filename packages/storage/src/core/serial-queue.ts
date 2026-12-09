/**
 * Single-lane in-memory FIFO async serializer.
 *
 * Guarantees strict call-order execution while isolating task errors: a synchronous throw
 * or rejected promise is propagated to its own caller without stalling subsequent tasks or
 * producing unhandled rejections on the internal chain.
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tail = previous.then(() => gate);
    return previous.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  /** Resolves once all tasks enqueued prior to this call have settled (never rejects). */
  idle(): Promise<void> {
    return this.tail;
  }
}

/**
 * Per-key in-memory FIFO async serializer.
 *
 * Serializes tasks sharing the same key while allowing distinct keys to run concurrently.
 * Automatically removes idle keys from the map to avoid unbounded memory growth.
 */
export class KeyedSerialQueue<K extends string = string> {
  private readonly tails = new Map<K, Promise<void>>();

  async run<T>(key: K, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => gate);
    this.tails.set(key, nextTail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === nextTail) {
        this.tails.delete(key);
      }
    }
  }

  /** Count of keys with active or queued work. */
  get activeCount(): number {
    return this.tails.size;
  }
}

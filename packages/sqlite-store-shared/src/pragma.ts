import type { DatabaseSync } from 'node:sqlite';

export interface SqliteConnectionOptions {
  readonly readOnly?: boolean;
  readonly synchronous?: 'FULL' | 'NORMAL';
  readonly busyTimeoutMs?: number;
}

const DEFAULT_BUSY_TIMEOUT_MS = 5000;
const DEFAULT_JOURNAL_SIZE_LIMIT_BYTES = 67_108_864; // 64 MiB

/**
 * Configures standard PRAGMAs for an opened SQLite connection.
 * Always enables strict foreign-key enforcement (`PRAGMA foreign_keys = ON`, never deferred)
 * and sets `busy_timeout`. For writable connections, sets WAL journal mode, synchronous durability,
 * and a 64 MiB `journal_size_limit` so WAL files shrink back after write bursts.
 */
export function configureSqliteConnection(
  db: DatabaseSync,
  options: SqliteConnectionOptions = {},
): void {
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
    throw new RangeError(`Invalid SQLite busyTimeoutMs: ${String(busyTimeoutMs)}`);
  }

  db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);

  if (!options.readOnly) {
    const synchronous = options.synchronous ?? 'FULL';
    if (synchronous !== 'FULL' && synchronous !== 'NORMAL') {
      throw new RangeError(`Unsupported SQLite synchronous mode: ${String(synchronous)}`);
    }
    db.exec(
      `PRAGMA journal_mode = WAL; PRAGMA synchronous = ${synchronous}; PRAGMA journal_size_limit = ${DEFAULT_JOURNAL_SIZE_LIMIT_BYTES};`,
    );
  }
}

/** Reads SQLite's per-database out-of-process change counter (`PRAGMA data_version`). */
export function readDataVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA data_version').get();
  return Number(row?.['data_version'] ?? 0);
}

/** Runs `PRAGMA quick_check` and returns true only when SQLite reports a single `'ok'` row. */
export function runQuickCheck(db: DatabaseSync): boolean {
  const rows = db.prepare('PRAGMA quick_check').all();
  return rows.length === 1 && String(rows[0]?.['quick_check'] ?? '').toLowerCase() === 'ok';
}

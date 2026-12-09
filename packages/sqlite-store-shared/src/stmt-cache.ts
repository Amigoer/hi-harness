import type { DatabaseSync, StatementSync } from 'node:sqlite';

const DEFAULT_MAX_CACHED_STATEMENTS = 256;

const statementCaches = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

/**
 * Returns a per-connection LRU-cached `StatementSync` for `sql` (bounded to
 * `maxEntries`, default 256 per `DatabaseSync`). Backed by a `WeakMap` so closed
 * connections are garbage-collected automatically with zero leaks.
 */
export function prepareCached(
  db: DatabaseSync,
  sql: string,
  maxEntries = DEFAULT_MAX_CACHED_STATEMENTS,
): StatementSync {
  let cache = statementCaches.get(db);
  if (!cache) {
    cache = new Map<string, StatementSync>();
    statementCaches.set(db, cache);
  }

  const existing = cache.get(sql);
  if (existing !== undefined) {
    cache.delete(sql);
    cache.set(sql, existing);
    return existing;
  }

  const stmt = db.prepare(sql);
  if (maxEntries > 0) {
    while (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
    cache.set(sql, stmt);
  }
  return stmt;
}

/** Clears cached prepared statements for `db` (e.g. after schema changes or in tests). */
export function clearStatementCache(db: DatabaseSync): void {
  statementCaches.delete(db);
}

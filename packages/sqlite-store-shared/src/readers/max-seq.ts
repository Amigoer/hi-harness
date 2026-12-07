import type { DatabaseSync } from 'node:sqlite';
import type { MonotonicSequenceEntityType } from '@hh/storage';

function readSqliteSequenceValue(db: DatabaseSync, tableName: string): number {
  const hasSeqTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
    .get();
  if (!hasSeqTable) return 0;
  const row = db
    .prepare('SELECT COALESCE(seq, 0) AS seq FROM sqlite_sequence WHERE name = ?')
    .get(tableName);
  return Number(row?.['seq'] ?? 0);
}

/**
 * Reads the current maximum integer primary key for one of the 3 cursor-bearing entities
 * (`goal_progress`, `recent_message`, `recent_jsonl_chunk`) from a SQLite database.
 * Returns `MAX(table_max, sqlite_sequence.seq)` (safely ignoring `sqlite_sequence` on older DBs
 * where the internal sequence table does not exist) so deleting the newest rows never causes ID
 * reuse after restart or primary switch.
 * Returns `0` when the table is empty or `db` is `null`.
 */
export function readSqliteMaxSeq(
  db: DatabaseSync | null,
  entityType: MonotonicSequenceEntityType,
): number {
  if (!db) return 0;
  let tableName: string;
  let sql: string;
  switch (entityType) {
    case 'goal_progress':
      tableName = 'progress';
      sql = 'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM progress';
      break;
    case 'recent_message':
      tableName = 'memory_recent_messages';
      sql = 'SELECT COALESCE(MAX(id), 0) AS max_seq FROM memory_recent_messages';
      break;
    case 'recent_jsonl_chunk':
      tableName = 'memory_recent_jsonl_chunks';
      sql = 'SELECT COALESCE(MAX(row_id), 0) AS max_seq FROM memory_recent_jsonl_chunks';
      break;
  }
  const row = db.prepare(sql).get();
  const tableMax = Number(row?.['max_seq'] ?? 0);
  return Math.max(tableMax, readSqliteSequenceValue(db, tableName));
}

import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

export async function openMemorySqlite(options) {
  const storage = await openSqliteStorage(options);
  return {
    ...storage,
    memory: storage.memory.documents,
    recentMemory: storage.memory.recent,
    recentJsonl: storage.memory.recentJsonl,
  };
}

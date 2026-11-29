import type { DatabaseSync } from 'node:sqlite';
import { createLogger } from '@hh/observability';
import { conversationIndexNames, createConversationIndex } from '../conversation-indexes.js';

export const conversationRowsMigration = {
  version: 27,
  name: 'conversation-rows',
  sql: '',
  apply(db: DatabaseSync) {
    // Upgrading an occupied database must not scan records before the desktop is ready.
    if (db.prepare('SELECT 1 FROM records LIMIT 1').get()) {
      createLogger('storage').info('storage.conversation_indexes_deferred', { schemaVersion: 27 });
      return;
    }
    for (const index of conversationIndexNames) createConversationIndex(db, index, 'startup');
  },
} as const;

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { conversationMessageKey, type LegacyConversationState } from '../api.js';

const legacy = 'conversation_state_v1';
const owner = 'tenant=? AND account=? AND agent=?';
const dictionaryCollections = {
  bindings: 'conversation-bindings',
  creations: 'conversation-creations',
  external: 'conversation-external',
  steering: 'conversation-steering',
  deliveries: 'conversation-deliveries',
  runIndex: 'conversation-run-index',
} as const;

/** Both directions run inside the caller's existing SQLite transaction. */
export function materializeConversationState(
  db: DatabaseSync,
  scope: readonly string[],
  state: LegacyConversationState,
) {
  if (state.version !== 3) throw new Error('Expected conversation schema v3');
  const old = db
    .prepare(`SELECT revision FROM records WHERE ${owner} AND collection=? AND id='main'`)
    .get(...scope, legacy);
  const insert = db.prepare(
    'INSERT INTO records (tenant,account,agent,collection,id,revision,value) VALUES (?,?,?,?,?,?,?)',
  );
  const put = (collection: string, id: string, value: unknown, revision = 1) =>
    insert.run(...scope, collection, id, revision, JSON.stringify(value));
  const { streamId, cursor, floor } = state;
  put(
    'conversation-control',
    'main',
    { streamId, cursor, floor },
    Number(old?.['revision'] ?? 0) + 1,
  );
  for (const view of state.conversations) put('conversation-views', view.conversationId, view);
  for (const message of state.messages)
    put(
      'conversation-messages',
      conversationMessageKey(message.conversationId, message.seq),
      message,
    );
  for (const work of state.work) put('conversation-work', work.view.turnId, work);
  for (const [field, collection] of Object.entries(dictionaryCollections))
    for (const [id, value] of Object.entries(
      state[field as keyof typeof dictionaryCollections] ?? {},
    ))
      put(collection, id, value);
  for (const change of state.changes) {
    const offset = change.cursor.slice(streamId.length + 1);
    if (
      !change.cursor.startsWith(streamId + ':') ||
      !/^\d+$/.test(offset) ||
      !Number.isSafeInteger(Number(offset))
    )
      throw new Error('Invalid stored conversation change cursor');
    put('conversation-changes', Number(offset).toString().padStart(16, '0'), change);
  }
  db.prepare(`DELETE FROM records WHERE ${owner} AND collection=? AND id='main'`).run(
    ...scope,
    legacy,
  );
}

export function restoreConversationAggregate(db: DatabaseSync, scope: readonly string[]) {
  const marker = db
    .prepare(
      `SELECT value,revision FROM records WHERE ${owner} AND collection='conversation-control' AND id='main'`,
    )
    .get(...scope);
  const select = db.prepare(
    `SELECT id,value FROM records WHERE ${owner} AND collection=? ORDER BY rowid`,
  );
  const clear = db.prepare(`DELETE FROM records WHERE ${owner} AND collection=?`);
  const values = (collection: string) =>
    Array.from(select.iterate(...scope, collection), (row) => JSON.parse(String(row['value'])));
  const control = (
    marker ? JSON.parse(String(marker['value'])) : { streamId: randomUUID(), cursor: 0, floor: 0 }
  ) as {
    streamId: string;
    cursor: number;
    floor: number;
  };
  const state = {
    version: 3,
    ...control,
    conversations: values('conversation-views'),
    messages: values('conversation-messages'),
    work: values('conversation-work'),
    ...Object.fromEntries(
      Object.entries(dictionaryCollections).map(([field, collection]) => [
        field,
        Object.fromEntries(
          Array.from(select.iterate(...scope, collection), (row) => [
            String(row['id']),
            JSON.parse(String(row['value'])),
          ]),
        ),
      ]),
    ),
    changes: values('conversation-changes'),
  };
  db.prepare(
    'INSERT INTO records (tenant,account,agent,collection,id,revision,value) VALUES (?,?,?,?,?,?,?)',
  ).run(...scope, legacy, 'main', Number(marker?.['revision'] ?? 0) + 1, JSON.stringify(state));
  // Never remove sibling markers such as conversation-control/native-run-bodies or separate Run details.
  for (const collection of [
    'conversation-views',
    'conversation-messages',
    'conversation-work',
    'conversation-changes',
    ...Object.values(dictionaryCollections),
  ])
    clear.run(...scope, collection);
  db.prepare(
    `DELETE FROM records WHERE ${owner} AND collection='conversation-control' AND id='main'`,
  ).run(...scope);
  db.prepare(
    `INSERT INTO records (tenant,account,agent,collection,id,revision,value) VALUES (?,?,?,'conversation-sync-cursor','main',1,?)
    ON CONFLICT(tenant,account,agent,collection,id) DO UPDATE SET revision=records.revision+1, value=excluded.value`,
  ).run(...scope, JSON.stringify(control.streamId + ':' + control.cursor));
}

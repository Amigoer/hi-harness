import { WIKI_INDEX_STATEMENTS } from '../schema.js';

export const wikiManualObservationsMigration = {
  version: 36,
  name: 'wiki-manual-observations',
  sql: WIKI_INDEX_STATEMENTS.join('\n'),
} as const;

import {
  ApplicationError,
  type ConversationChange,
  type ConversationView,
  type MessageView,
} from '@hh/contracts';
import type { StorageTransaction, StoredRecord } from '@hh/storage';
import type { LegacyState } from './legacy-state.js';
import type { Kind, Values, Work, KeyedCollection } from './conversation-rows.js';
import { deleteWorkRequest } from './work-requests.js';

const dictionaryFields = {
  'conversation-bindings': 'bindings',
  'conversation-creations': 'creations',
  'conversation-deliveries': 'deliveries',
  'conversation-external': 'external',
  'conversation-steering': 'steering',
  'conversation-run-index': 'runIndex',
} as const;

function windowOf<T>(values: T[], latest?: boolean, limit?: number) {
  if (limit === undefined) return values;
  return latest && limit > 0 ? values.slice(-limit) : values.slice(0, limit);
}

const nonterminal = (w: Work) => !['succeeded', 'failed', 'cancelled'].includes(w.view.state);

// Synchronous selectors let the existing storage cache keep just the requested part of a ledger.
export function aggregateConversation(state: LegacyState, id: string) {
  const view = state.conversations.find((c) => c.conversationId === id);
  if (!view) throw new ApplicationError('not_found', 'Conversation not found');
  return {
    view,
    main: state.conversations.find((c) => c.purpose !== 'goal' && c.purpose !== 'history'),
  };
}
/** The released storage format keeps one v3 ledger per account/Agent. The turn queue is shared. */
export class ConversationAggregate {
  private readonly original: string | undefined;
  private readonly unsettled: Work[];

  constructor(
    readonly tx: StorageTransaction,
    readonly control: StoredRecord<LegacyState>,
    writable: boolean,
  ) {
    this.original = writable ? JSON.stringify(control.value) : undefined;
    this.unsettled = writable ? control.value.work.filter((w) => w.phase !== 'settled') : [];
  }
  private get state() {
    return this.control.value;
  }
  async createdConversationIds() {
    return new Set(Object.values(this.state.creations));
  }
  async get<C extends keyof Values>(collection: C, id: string): Promise<Values[C] | undefined> {
    let value: Values[keyof Values] | undefined;
    if (collection === 'conversation-views')
      value = this.state.conversations.find((c) => c.conversationId === id);
    else if (collection === 'conversation-work')
      value = this.state.work.find((w) => w.view.turnId === id);
    else if (collection === 'conversation-messages') {
      const [conversationId, seq] = JSON.parse(id) as [string, number];
      value = this.state.messages.find((m) => m.conversationId === conversationId && m.seq === seq);
    } else {
      const values = this.state[dictionaryFields[collection as KeyedCollection]];
      if (values && Object.hasOwn(values, id)) value = values[id];
    }
    return value as Values[C] | undefined;
  }
  async put<C extends KeyedCollection>(collection: C, id: string, value: Values[C]) {
    const field = dictionaryFields[collection];
    const dictionary = this.state[field] ?? (this.state[field] = {});
    Object.defineProperty(dictionary, id, {
      value,
      configurable: true,
      enumerable: true,
      writable: true,
    });
    return value;
  }
  async insert<C extends keyof Values>(collection: C, id: string, value: Values[C]) {
    if ((await this.get(collection, id)) !== undefined)
      throw new ApplicationError('conflict', 'revision_conflict');
    if (collection === 'conversation-views')
      this.state.conversations.push(value as ConversationView);
    else if (collection === 'conversation-messages') this.state.messages.push(value as MessageView);
    else if (collection === 'conversation-work') this.state.work.push(value as Work);
    else await this.put(collection as KeyedCollection, id, value as Values[KeyedCollection]);
    return value;
  }
  async views(q: Kind<'views'> = {}) {
    return windowOf(
      this.state.conversations.filter(
        (c) =>
          (!q.main || (c.purpose !== 'goal' && c.purpose !== 'history')) &&
          (q.goalId === undefined || c.goalId === q.goalId) &&
          (!q.history ||
            (c.purpose === 'history' &&
              c.historySession?.profileId === q.history.profileId &&
              c.historySession.nativeSessionId === q.history.nativeSessionId)),
      ),
      false,
      q.limit,
    );
  }
  async lastMessageSeq(id: string) {
    return this.state.messages.reduce(
      (last, m) => (m.conversationId === id ? Math.max(last, m.seq) : last),
      0,
    );
  }
  async message(conversationId: string, messageId: string) {
    return (await this.messages({ conversationId, messageId, limit: 1 }))[0];
  }
  async messages(q: Kind<'messages'>) {
    const ids = q.messageIds && new Set(q.messageIds);
    const hasRange = q.from !== undefined || q.to !== undefined;
    const from = q.from === undefined ? -Infinity : Date.parse(q.from);
    const to = q.to === undefined ? Infinity : Date.parse(q.to);
    const rows = this.state.messages.filter(
      (m) =>
        (q.messageId === undefined || m.messageId === q.messageId) &&
        (hasRange
          ? ids?.has(m.messageId) ||
            (Date.parse(m.createdAt) >= from && Date.parse(m.createdAt) <= to)
          : !ids || ids.has(m.messageId)) &&
        (q.conversationId === undefined || m.conversationId === q.conversationId) &&
        (q.afterSeq === undefined || m.seq > q.afterSeq) &&
        (q.throughSeq === undefined || m.seq <= q.throughSeq) &&
        ((!q.human && !q.latestHumanAt) || (m.role === 'user' && !m.origin)) &&
        (!q.eventDecision ||
          m.role !== 'system' ||
          m.sourceRef?.startsWith('speak:') ||
          m.sourceRef?.startsWith('goal:')) &&
        (!q.cardResponses || m.cardResponse) &&
        (q.sourceRef === undefined || m.sourceRef === q.sourceRef) &&
        (q.originRunId === undefined || m.originRunId === q.originRunId) &&
        (q.steeringRunId === undefined || m.steering?.runId === q.steeringRunId) &&
        (q.requestRunId === undefined ||
          (m.userInputRequest?.runId === q.requestRunId &&
            (q.requestId === undefined || m.userInputRequest.requestId === q.requestId))) &&
        (q.replyRunId === undefined ||
          (m.userInputReply?.runId === q.replyRunId &&
            (q.requestId === undefined || m.userInputReply.requestId === q.requestId))),
    );
    if (q.latestHumanAt) rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    else if (q.conversationId !== undefined) rows.sort((a, b) => a.seq - b.seq);
    return windowOf(rows, q.latest || q.latestHumanAt, q.latestHumanAt ? 1 : q.limit);
  }
  async work(q: Kind<'work'>) {
    const from = q.from === undefined ? -Infinity : Date.parse(q.from);
    const to = q.to === undefined ? Infinity : Date.parse(q.to);
    const rows = this.state.work.filter(
      (w) => q.conversationId === undefined || w.view.conversationId === q.conversationId,
    );
    const messageIds = q.windowMessageIds ?? q.messageIds;
    const runIds = q.windowMessageIds ?? q.runIds;
    const messages = messageIds && new Set(messageIds);
    const runs = runIds && new Set(runIds);
    const current =
      q.historyExceptionsAfter === undefined
        ? -1
        : rows.findIndex((w) => w.view.turnId === q.historyExceptionsAfter);
    return windowOf(
      rows.filter(
        (w, index) =>
          (q.from === undefined || Date.parse(w.view.updatedAt) >= from) &&
          (q.to === undefined || Date.parse(w.view.updatedAt) <= to) &&
          (!q.unfinished || w.phase !== 'settled') &&
          (!q.nonterminal || nonterminal(w)) &&
          (q.clientMessageId === undefined || w.clientMessageId === q.clientMessageId) &&
          (q.historyExceptionsAfter === undefined ||
            w.background ||
            w.outcomeUnconfirmed ||
            w.phase !== 'settled' ||
            (w.view.state === 'cancelled' && current >= 0 && index > current)) &&
          ((!messages && !runs) ||
            messages?.has(w.view.messageId) ||
            (w.view.runId && runs?.has(w.view.runId)) ||
            (q.windowMessageIds && (nonterminal(w) || index === rows.length - 1))),
      ),
      q.latest,
      q.limit,
    );
  }
  async deliveries(q: Kind<'deliveries'>) {
    const ids = q.messageIds && new Set(q.messageIds);
    const scoped =
      q.conversationId === undefined
        ? undefined
        : new Set(
            this.state.messages
              .filter((m) => m.conversationId === q.conversationId)
              .map((m) => m.messageId),
          );
    return windowOf(
      Object.values(this.state.deliveries ?? {}).filter(
        (d) => (!ids || ids.has(d.messageId)) && (!scoped || scoped.has(d.messageId)),
      ),
      false,
      q.limit,
    );
  }
  async deleteSteering(key: string) {
    if (this.state.steering) delete this.state.steering[key];
  }
  async runIds(conversationId?: string, include?: string[]) {
    const wanted = include && new Set(include);
    const assigned =
      wanted &&
      new Set(
        this.state.work
          .filter((w) => conversationId === undefined || w.view.conversationId === conversationId)
          .map((w) => w.view.runId),
      );
    return Object.entries(this.state.runIndex ?? {})
      .filter(
        ([id, owner]) =>
          (conversationId === undefined || owner === conversationId) &&
          (!wanted || wanted.has(id) || !assigned?.has(id)),
      )
      .map(([id]) => id);
  }
  async changes(after: number, limit: number) {
    return this.state.changes
      .filter((c) => Number(c.cursor.slice(this.state.streamId.length + 1)) > after)
      .slice(0, limit);
  }
  async change(payload: Omit<ConversationChange, 'cursor'>, retention: number) {
    const state = this.state;
    state.changes.push({
      ...payload,
      cursor: state.streamId + ':' + ++state.cursor,
    } as ConversationChange);
    state.floor = Math.max(state.floor, state.cursor - retention);
    while (
      state.changes[0] &&
      Number(state.changes[0].cursor.slice(state.streamId.length + 1)) <= state.floor
    )
      state.changes.shift();
  }
  async flush() {
    const cursor = this.state.streamId + ':' + this.state.cursor;
    const sync = await this.tx.get<string>('conversation-sync-cursor', 'main');
    if (sync?.value !== cursor)
      await this.tx.put('conversation-sync-cursor', {
        id: 'main',
        expectedRevision: sync?.revision ?? null,
        value: cursor,
      });
    if (this.original === undefined || JSON.stringify(this.state) === this.original)
      return this.control.revision;
    for (const w of this.unsettled)
      if (w.phase === 'settled' && w.requestRef) await deleteWorkRequest(this.tx, w.view.turnId);
    const saved = await this.tx.put('conversation_state_v1', {
      id: 'main',
      expectedRevision: this.control.revision,
      value: this.state,
    });
    this.control.revision = saved.revision;
    return saved.revision;
  }
}

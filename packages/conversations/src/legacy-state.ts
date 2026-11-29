import { randomUUID } from 'node:crypto';
import {
  ApplicationError,
  type ChatSnapshot,
  type ConversationBinding,
  type ConversationChange,
  type ConversationRunDetail,
  type ConversationSession,
  type ConversationView,
  type MessageView,
  type RequestContext,
  type RuntimeSession,
} from '@hh/contracts';
import type { StorageTransaction, StoredRecord } from '@hh/storage';
import type { Work, Delivery, Steering } from './conversation-rows.js';
import { putRunDetail } from './run-details.js';
import { putWorkRequest, requestRef } from './work-requests.js';
const now = () => new Date().toISOString();

export interface LegacyState {
  version: 1 | 2 | 3;
  streamId: string;
  cursor: number;
  floor: number;
  conversations: ConversationView[];
  messages: MessageView[];
  work: Work[];
  bindings: Record<string, ConversationBinding>;
  creations: Record<string, string>;
  external: Record<string, { digest: string; messageId: string }>;
  changes: ConversationChange[];
  /** runId -> conversationId for details stored in `conversation-run-details`, in insertion order. */
  runIndex?: Record<string, string>;
  runtimeRuns?: Record<string, ConversationRunDetail>;
  steering?: Record<string, Steering>;
  deliveries?: Record<string, Delivery>;
}

/** Normalize pre-v3 ledgers in their original aggregate before chat or format switching. */
export async function readConversationAggregate(
  tx: StorageTransaction,
  context: RequestContext,
): Promise<StoredRecord<LegacyState>> {
  const stored = await tx.get<LegacyState>('conversation_state_v1', 'main');
  if (stored?.value.version === 3) return stored;
  const state: LegacyState = stored
    ? { ...stored.value }
    : {
        version: 3,
        streamId: randomUUID(),
        cursor: 0,
        floor: 0,
        conversations: [],
        messages: [],
        work: [],
        bindings: {},
        creations: {},
        external: {},
        changes: [],
      };
  if (!stored) {
    // Adopt release histories in the same transaction as the new queue authority.
    const legacy: {
      principalId: string;
      snapshot: ChatSnapshot;
      session: RuntimeSession;
      seq?: number;
    }[] = [];
    let after: string | undefined;
    do {
      const page = await tx.list<(typeof legacy)[number]>('conversations', {
        limit: 200,
        ...(after ? { cursor: after } : {}),
      });
      legacy.push(...page.items.map((row) => row.value));
      after = page.nextCursor;
    } while (after);
    if (
      legacy.some((row) => row.principalId !== context.principalId) ||
      legacy.filter((row) => row.snapshot.purpose !== 'goal').length > 1 ||
      new Set(
        legacy.filter((row) => row.snapshot.purpose === 'goal').map((row) => row.snapshot.goalId),
      ).size !== legacy.filter((row) => row.snapshot.purpose === 'goal').length
    )
      throw new ApplicationError(
        'conflict',
        'Legacy conversations require an explicit owner/Agent mapping',
      );
    for (const row of legacy) {
      const snapshot = row.snapshot;
      state.conversations.push({
        conversationId: snapshot.conversationId,
        accountId: context.scope.accountId,
        agentId: context.scope.agentId,
        title: snapshot.title ?? '主聊',
        purpose: snapshot.purpose ?? 'main',
        ...(snapshot.goalId ? { goalId: snapshot.goalId } : {}),
        runtimeProfileId: snapshot.profileId,
        createdAt: snapshot.messages[0]?.createdAt ?? now(),
      });
      for (const [i, message] of snapshot.messages.entries())
        state.messages.push({
          messageId: message.id,
          conversationId: snapshot.conversationId,
          seq: i + 1,
          role:
            message.origin === 'event' ||
            message.origin === 'session' ||
            message.origin === 'platform'
              ? ('system' as const)
              : message.role,
          text: message.text,
          createdAt: message.createdAt,
          ...(message.runId ? { originRunId: message.runId } : {}),
        });
      const sessions: ConversationSession[] = snapshot.sessions?.length
        ? snapshot.sessions
        : [
            {
              sessionId: row.session.runtimeSessionId,
              nativeSessionId: row.session.nativeSessionId,
              profileId: snapshot.profileId,
              kind: snapshot.kind,
              createdAt: now(),
            },
          ];
      await tx.put('conversation-runtime-sessions', {
        id: snapshot.conversationId,
        expectedRevision: null,
        value: sessions,
      });
      let lastSeq = row.seq ?? 0;
      const summaries = [...(snapshot.runs ?? [])];
      if (snapshot.runId && !summaries.some((run) => run.runId === snapshot.runId))
        throw new ApplicationError(
          'conflict',
          'Legacy current Run record must be mapped before adoption',
        );
      for (const summary of summaries) {
        const record = await tx.get<import('./record.js').RunRecord>(
          'conversation-runs',
          summary.runId,
        );
        if (!record || record.value.principalId !== context.principalId)
          throw new ApplicationError('conflict', 'Legacy Run ownership is inconsistent');
        const run = record.value.run;
        const session = sessions.find((s) => s.sessionId === run.sessionId);
        if (!session) throw new ApplicationError('conflict', 'Legacy Run session is missing');
        const unresolved = !['succeeded', 'failed', 'cancelled'].includes(run.status);
        if (unresolved) run.status = 'unknown_outcome';
        for (const message of run.messages) lastSeq = Math.max(lastSeq, message.seq);
        (state.runIndex ??= {})[run.runId] = snapshot.conversationId;
        await putRunDetail(tx, {
          run,
          session,
          events: snapshot.events.filter((e) => e.runId === run.runId).map((e) => e.event),
        });
        state.work.push({
          view: {
            turnId: 'legacy-' + run.runId,
            conversationId: snapshot.conversationId,
            messageId: run.messages[0]?.id ?? run.runId,
            runId: run.runId,
            state: run.status,
            updatedAt: run.endedAt ?? run.startedAt,
            ...(unresolved
              ? {
                  reason:
                    'Legacy native execution cannot be rehydrated; external reconciliation is required',
                }
              : {}),
          },
          origin: structuredClone(context),
          clientMessageId: 'legacy-' + run.runId,
          phase: unresolved ? 'blocked' : 'settled',
          ...(unresolved ? { legacyUnresolved: true } : {}),
          cancelRequested: false,
          receipts: {},
          outputIds: [],
        });
      }
      await tx.put('conversation-record-sequence', {
        id: snapshot.conversationId,
        expectedRevision: null,
        value: lastSeq,
      });
    }
  }
  if (state.version !== 1 && state.version !== 2 && state.version !== 3)
    throw new ApplicationError('unavailable', 'Unsupported conversation schema');
  if (state.version === 1) {
    // Version 1 kept every run detail inline; move them out before anything reads them.
    // Back up before mutating: state shares nested objects with stored.value.
    if (stored)
      await tx.put('conversation_state_v1_backup', {
        id: 'main',
        expectedRevision: null,
        value: structuredClone(stored.value),
      });
    state.version = 2;
    state.runIndex = {};
    for (const detail of Object.values(state.runtimeRuns ?? {})) {
      state.runIndex[detail.run.runId] = detail.run.conversationId;
      await putRunDetail(tx, detail);
    }
    delete state.runtimeRuns;
    for (const item of state.changes)
      if (item.type === 'run.updated' && 'detail' in item) {
        const { run } = item.detail;
        delete (item as { detail?: unknown }).detail;
        Object.assign(item, { conversationId: run.conversationId, runId: run.runId });
      }
  }
  if (state.version === 2) {
    // Version 2 kept frozen requests inline forever. The version-1 backup above already
    // holds the original record; otherwise keep this one once, never overwriting it.
    if (stored && (stored.value as { version?: number }).version === 2) {
      const backup = await tx.get('conversation_state_v1_backup', 'main-v2');
      if (!backup)
        await tx.put('conversation_state_v1_backup', {
          id: 'main-v2',
          expectedRevision: null,
          value: structuredClone(stored.value),
        });
    }
    state.version = 3;
    const work: Work[] = [];
    for (const item of state.work) {
      const { request, ...rest } = item;
      if (!request) work.push(item);
      // Unsettled requests may still be resubmitted verbatim; settled ones only need a ref.
      else if (item.phase === 'settled') work.push({ ...rest, requestRef: requestRef(request) });
      else work.push({ ...rest, requestRef: await putWorkRequest(tx, item.view.turnId, request) });
    }
    state.work = work;
  }

  return tx.put('conversation_state_v1', {
    id: 'main',
    expectedRevision: stored?.revision ?? null,
    value: state,
  });
}

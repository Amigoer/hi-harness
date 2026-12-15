import {
  ApplicationError,
  type OutputService,
  type RequestContext,
  type RuntimeEvent,
  type VoiceCallRecord,
} from '@hi-harness/contracts';
import type { ChatService, ConversationService } from '@hi-harness/conversations';
import { createScopedSecretStore, type SecretStore } from '@hi-harness/credentials';
import {
  createVoiceCallService,
  type ManagedVoiceCallService,
  type PendingApprovalMatch,
} from '@hi-harness/notifications';
import type { SchedulerService } from '@hi-harness/scheduler';
import type { SqliteStorageHandle } from '@hi-harness/storage';

interface StoredRunDetailLike {
  run?: {
    runId?: string;
    conversationId?: string;
    status?: string;
  };
  events?: RuntimeEvent[];
}

export function createRuntimeVoiceCalls(options: {
  storage: SqliteStorageHandle;
  secrets: SecretStore;
  conversations: Pick<ConversationService, 'snapshot' | 'notifyRunUpdated'>;
  chat?: Pick<ChatService, 'pendingApprovals'>;
  outputs?: () => OutputService | undefined;
  scheduler: () => SchedulerService | undefined;
}): ManagedVoiceCallService {
  async function readRunDetail(
    context: RequestContext,
    runId: string,
  ): Promise<StoredRunDetailLike | null> {
    const raw = await options.storage.readRecordValue(context, 'conversation-run-details', runId);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return raw as StoredRunDetailLike;
  }

  function extractPendingApprovals(
    detail: StoredRunDetailLike,
    runId: string,
  ): PendingApprovalMatch[] {
    if (detail.run?.status !== 'awaiting_approval' || !Array.isArray(detail.events)) return [];
    const pending = new Map<string, PendingApprovalMatch>();
    for (const event of detail.events) {
      if (event.type === 'approval_required') {
        pending.set(event.approvalRef, {
          runId,
          approvalRef: event.approvalRef,
          approvalId: event.request.id,
        });
      } else if (event.type === 'approval_resolved') {
        pending.delete(event.approvalRef);
      }
    }
    return [...pending.values()];
  }

  const fallbackTimers = new Map<string, ReturnType<typeof setTimeout>>();

  return createVoiceCallService({
    storage: options.storage,
    secrets: {
      read: (context, key) =>
        createScopedSecretStore(options.secrets, context, 'notifications', 'voice-call').read(key),
      write: (context, key, value) =>
        createScopedSecretStore(options.secrets, context, 'notifications', 'voice-call').write(
          key,
          value,
        ),
      delete: (context, key) =>
        createScopedSecretStore(options.secrets, context, 'notifications', 'voice-call').delete(
          key,
        ),
    },
    ...(options.outputs
      ? {
          getOutputSettings: async (context) => {
            const outputs = options.outputs?.();
            if (!outputs) {
              return {
                reviewModel: null,
                dailyLimit: 12,
                cooldownMinutes: 5,
                quietEnabled: false,
                quietStart: 22,
                quietStartMinute: 0,
                quietEnd: 8,
                quietEndMinute: 0,
                mutedItems: [],
              };
            }
            return outputs.settings(context);
          },
        }
      : {}),
    schedule(context, key, atIso, callback) {
      const scheduler = options.scheduler();
      if (scheduler) {
        scheduler.clock.schedule(context, key, Date.parse(atIso), async () => {
          await callback();
        });
        return;
      }
      const existing = fallbackTimers.get(key);
      if (existing) clearTimeout(existing);
      const delay = Math.max(0, Date.parse(atIso) - Date.now());
      const timer = setTimeout(() => {
        fallbackTimers.delete(key);
        void callback();
      }, delay);
      timer.unref?.();
      fallbackTimers.set(key, timer);
    },
    cancel(context, key) {
      const scheduler = options.scheduler();
      if (scheduler) {
        scheduler.clock.cancel(context, key);
      }
      const existing = fallbackTimers.get(key);
      if (existing) {
        clearTimeout(existing);
        fallbackTimers.delete(key);
      }
    },
    async resolveRun(context, runId) {
      const detail = await readRunDetail(context, runId);
      const conversationId = detail?.run?.conversationId;
      return typeof conversationId === 'string' && conversationId ? { conversationId } : null;
    },
    async listPendingApprovalsForConversation(context, conversationId) {
      const snapshot = await options.conversations.snapshot(context);
      const matches: PendingApprovalMatch[] = [];
      for (const turn of snapshot.turns) {
        if (
          turn.conversationId !== conversationId ||
          turn.state !== 'awaiting_approval' ||
          !turn.runId
        ) {
          continue;
        }
        const detail = await readRunDetail(context, turn.runId);
        if (!detail) continue;
        matches.push(...extractPendingApprovals(detail, turn.runId));
      }
      return matches;
    },
    async isConditionStillPending(
      context,
      record: VoiceCallRecord & { approvalRef?: string },
    ): Promise<boolean> {
      if (record.category !== 'approval_pending') return true;
      if (!record.runId) return true;
      if (record.conversationId && options.chat?.pendingApprovals) {
        try {
          const pending = await options.chat.pendingApprovals(
            context,
            record.conversationId,
            record.runId,
          );
          if (record.approvalId) {
            return pending.some((item) => item.id === record.approvalId);
          }
          return pending.length > 0;
        } catch (error) {
          if (error instanceof ApplicationError && error.code === 'not_found') return false;
        }
      }
      const detail = await readRunDetail(context, record.runId);
      if (!detail) return false;
      const pending = extractPendingApprovals(detail, record.runId);
      if (record.approvalRef) {
        return pending.some((item) => item.approvalRef === record.approvalRef);
      }
      if (record.approvalId) {
        return pending.some((item) => item.approvalId === record.approvalId);
      }
      return pending.length > 0;
    },
    async onCallOutcome(context, record) {
      if (
        record.conversationId &&
        record.runId &&
        ['placed', 'answered', 'unanswered', 'failed', 'unknown_outcome'].includes(record.state)
      ) {
        await options.conversations
          .notifyRunUpdated(context, record.conversationId, record.runId)
          .catch(() => {});
      }
    },
  });
}

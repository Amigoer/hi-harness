import { z } from 'zod';
import {
  ApplicationError,
  VoiceCallItemRefSchema,
  type JsonValue,
  type ToolDefinition,
  type VoiceCallService,
} from '@hi-harness/contracts';
import type { ToolService } from './api.js';

const watchApprovalInput = z.strictObject({
  delayMinutes: z.number().int().min(1).max(1440),
});

const scheduleUrgentInput = z.strictObject({
  category: z.enum(['urgent_alert', 'task_attention']).default('urgent_alert'),
  delayMinutes: z.number().int().min(0).max(1440).optional(),
  itemRef: VoiceCallItemRefSchema.optional(),
});

const cancelInput = z.strictObject({
  callId: z.string().trim().min(1).max(160).optional(),
  cancelWatch: z.boolean().optional(),
});

const jsonSchema = (schema: z.ZodType) => {
  const { $schema: _schema, ...value } = z.toJSONSchema(schema);
  return value as JsonValue;
};

export const voiceCallToolDefinitions: readonly ToolDefinition[] = [
  {
    name: 'voice_call_watch_approval',
    description:
      "Set a phone-call escalation watch on the current conversation. If a task requires the user's approval and remains unanswered for delayMinutes, hi harness places one brief privacy-safe voice call to the user's verified phone number. The spoken message never includes sensitive task details, and answering a call never approves a task.",
    inputSchema: jsonSchema(watchApprovalInput),
  },
  {
    name: 'voice_call_schedule_urgent',
    description:
      "Schedule a one-time urgent phone call alert to the user's verified phone number for an urgent alert or task needing immediate attention. Only call this when the user explicitly asked to be called for an urgent alert or condition. Phone numbers and spoken text are controlled strictly by the host.",
    inputSchema: jsonSchema(scheduleUrgentInput),
  },
  {
    name: 'voice_call_cancel',
    description:
      'Cancel a pending scheduled phone call by callId, or remove the approval phone-call watch on the current conversation.',
    inputSchema: jsonSchema(cancelInput),
  },
];

export function createVoiceCallToolService(
  service: Pick<
    VoiceCallService,
    'settings' | 'setWatch' | 'cancelWatch' | 'scheduleCall' | 'cancelCall'
  >,
): ToolService {
  return {
    async list(context) {
      const settings = await service.settings(context);
      if (!settings.enabled || !settings.phoneNumberVerified) return [];
      return voiceCallToolDefinitions.filter((tool) => {
        if (tool.name === 'voice_call_watch_approval') return settings.events.approvalPending;
        if (tool.name === 'voice_call_schedule_urgent') {
          return settings.events.urgentAlert || settings.events.taskAttention;
        }
        return true;
      });
    },
    async invoke(context, invocation) {
      const fail = (error: string, message?: string) => ({
        callId: invocation.callId,
        isError: true,
        output: { error, ...(message ? { message } : {}) },
      });
      if (
        !['voice_call_watch_approval', 'voice_call_schedule_urgent', 'voice_call_cancel'].includes(
          invocation.name,
        )
      ) {
        return fail('unknown_tool');
      }
      if (!invocation.origin) return fail('managed_run_required');

      try {
        if (invocation.name === 'voice_call_watch_approval') {
          const parsed = watchApprovalInput.parse(invocation.input);
          const watch = await service.setWatch(context, {
            conversationId: invocation.origin.conversationId,
            category: 'approval_pending',
            delayMinutes: parsed.delayMinutes,
          });
          return {
            callId: invocation.callId,
            isError: false,
            output: watch as unknown as JsonValue,
          };
        }
        if (invocation.name === 'voice_call_schedule_urgent') {
          const parsed = scheduleUrgentInput.parse(invocation.input);
          const record = await service.scheduleCall(context, {
            category: parsed.category,
            ...(parsed.delayMinutes !== undefined ? { delayMinutes: parsed.delayMinutes } : {}),
            ...(parsed.itemRef ? { itemRef: parsed.itemRef } : {}),
            conversationId: invocation.origin.conversationId,
            runId: invocation.origin.runId,
            dedupeKey: parsed.itemRef
              ? `${parsed.category}:${parsed.itemRef.type}:${parsed.itemRef.id}`
              : `agent:${invocation.origin.runId}:${invocation.callId}`,
            triggerSource: 'agent_request',
          });
          return {
            callId: invocation.callId,
            isError: false,
            output: record as unknown as JsonValue,
          };
        }
        const parsed = cancelInput.parse(invocation.input);
        if (!parsed.callId && !parsed.cancelWatch) {
          return fail('invalid_input', 'Provide callId or set cancelWatch to true');
        }
        const result: Record<string, unknown> = {};
        if (parsed.callId) {
          result.call = await service.cancelCall(context, parsed.callId, 'user_cancelled');
        }
        if (parsed.cancelWatch) {
          await service.cancelWatch(context, invocation.origin.conversationId);
          result.watchCancelled = true;
        }
        return {
          callId: invocation.callId,
          isError: false,
          output: result as unknown as JsonValue,
        };
      } catch (error) {
        if (error instanceof z.ZodError) return fail('invalid_input', error.message);
        if (error instanceof ApplicationError) return fail(error.code, error.message);
        throw error;
      }
    },
  };
}

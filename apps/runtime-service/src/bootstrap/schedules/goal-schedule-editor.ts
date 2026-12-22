import {
  ApplicationError,
  ScheduleFieldsSchema,
  type RequestContext,
  type SchedulePatch,
  type JsonValue,
  type Schedule,
} from '@hi-harness/contracts';
import type { ConversationService } from '@hi-harness/conversations';
import type { SqliteStorageHandle } from '@hi-harness/storage';
import { previewSchedule, type SchedulerService } from '@hi-harness/scheduler';
import { notifyGoalEdit } from '@hi-harness/goals';
import { z } from 'zod';

const timingSchema = ScheduleFieldsSchema.pick({ rule: true, timezone: true });
const changeSchema = z.union([
  z.strictObject({
    expectedVersion: z.int().positive(),
    preview: timingSchema,
  }),
  z.strictObject({
    expectedVersion: z.int().positive(),
    patch: ScheduleFieldsSchema.pick({ rule: true, timezone: true, instruction: true })
      .partial()
      .extend({ state: z.enum(['active', 'paused']).optional() }),
  }),
]);
export function goalScheduleEditor(
  storage: SqliteStorageHandle,
  conversations: ConversationService,
  scheduler: SchedulerService,
) {
  return async (context: RequestContext, id: string, raw: unknown) => {
    const parsed = changeSchema.safeParse(raw);
    if (!parsed.success) throw new ApplicationError('invalid_request', 'Invalid schedule edit');
    const { expectedVersion } = parsed.data;
    const current = await scheduler.get(context, id);
    const goal =
      current.source.goalId && (await storage.goals.get(context.scope, current.source.goalId));
    if (
      !goal ||
      goal.ownerPrincipalId !== context.principalId ||
      current.ownerPrincipalId !== context.principalId
    )
      throw new ApplicationError('not_found', 'Schedule not found');
    if (
      current.version !== expectedVersion ||
      (current.state !== 'active' && current.state !== 'paused') ||
      (goal.state !== 'active' && goal.state !== 'paused')
    )
      throw new ApplicationError('conflict', 'Goal or schedule has changed');
    if ('preview' in parsed.data) return previewSchedule(current, parsed.data.preview);
    const { patch } = parsed.data;
    const changes: SchedulePatch = {};
    if (patch.timezone && patch.timezone !== current.timezone) changes.timezone = patch.timezone;
    if (patch.instruction !== undefined && patch.instruction !== current.instruction)
      changes.instruction = patch.instruction;
    if (patch.rule && JSON.stringify(patch.rule) !== JSON.stringify(current.rule))
      changes.rule = patch.rule;
    if (patch.state && patch.state !== current.state) changes.state = patch.state;
    if (!Object.keys(changes).length) return current;
    const saved = await scheduler.update(context, id, expectedVersion, changes);
    const fields = ({
      scheduleId,
      version,
      rule,
      timezone,
      instruction,
      state,
    }: Schedule): JsonValue => ({
      scheduleId,
      version,
      rule:
        rule.kind === 'cron'
          ? {
              kind: rule.kind,
              expression: rule.expression,
              ...(rule.additionalExpressions
                ? { additionalExpressions: rule.additionalExpressions }
                : {}),
            }
          : rule,
      timezone,
      instruction,
      state,
    });
    const receipt = await notifyGoalEdit(
      conversations,
      context,
      goal,
      'schedules_edit',
      fields(current),
      fields(saved),
    );
    return { ...saved, ...receipt };
  };
}

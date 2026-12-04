import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteStorage } from '../../packages/storage/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import { createSchedulerService } from '../../packages/scheduler/dist/index.js';
import { createGoalToolService } from '../../packages/tools/dist/index.js';
import { createPromptService } from '../../packages/prompts/dist/index.js';
import { goalWorkspaceDirectory } from '../../packages/goals/dist/index.js';
import { createGoalDefaultSchedules } from '../../apps/runtime-service/dist/bootstrap/goals/goal-default-schedules.js';
import {
  createDefaultSchedules,
  needsLegacyReviewExcerpts,
} from '../../apps/runtime-service/dist/bootstrap/schedules/default-schedules.js';
import { createScheduledConversationRouting } from '../../apps/runtime-service/dist/bootstrap/events/event-processing.js';

const context = {
  scope: { tenantId: 'goal-defaults', accountId: 'owner', agentId: 'pa' },
  principalId: 'owner',
  requestId: 'fixture',
  traceId: 'fixture',
};
const goalInput = {
  title: 'Track delivery',
  description: 'Review real progress without duplicating work',
  kind: 'outcome',
};

async function fixture(t, hooks = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hh-goal-defaults-'));
  let storage, conversations, scheduler, defaults, tools;
  let clock = Date.now();
  let call = 0;
  const deliveries = [];
  async function open() {
    storage = await openSqliteStorage({ dataRoot: root });
    conversations = createConversationService({
      storage,
      runtimeProfileId: 'test',
      authorizeDispatch: async () => {},
    });
    scheduler = createSchedulerService({
      storage,
      now: () => clock,
      ingest: async () => assert.fail('Goal defaults must never use Event/Decision delivery'),
      ...createScheduledConversationRouting(storage, {
        ...conversations,
        async enqueueBackground(ctx, input) {
          deliveries.push(structuredClone(input));
          return conversations.enqueueBackground(ctx, input);
        },
      }),
    });
    const schedulerPort = hooks.scheduler?.(scheduler) ?? scheduler;
    const storagePort = hooks.storage?.(storage) ?? storage;
    defaults = createGoalDefaultSchedules({
      displayLanguage: hooks.displayLanguage,
      storage: storagePort,
      scheduler: schedulerPort,
      conversations,
      goalsRoot: join(root, 'goals'),
      now: () => clock,
    });
    tools = createGoalToolService(storage, {
      onGoalCreated: (ctx, goalId) => defaults.created(ctx, goalId),
      async onGoalChanged(ctx, goalId) {
        await defaults.changed(ctx, goalId);
        const goal = await storage.goals.get(ctx.scope, goalId);
        await scheduler.resume(ctx, { type: 'goal_session', id: goal.goalSessionId });
      },
    });
  }
  async function close() {
    await defaults.close();
    await scheduler.close();
    await conversations.close();
    await storage.close();
  }
  await open();
  t.after(async () => {
    await close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    deliveries,
    get storage() {
      return storage;
    },
    get scheduler() {
      return scheduler;
    },
    get conversations() {
      return conversations;
    },
    get defaults() {
      return defaults;
    },
    invoke: (name, input, ctx = context) =>
      tools.invoke(ctx, {
        name,
        input,
        runId: 'fixture',
        callId: `call-${++call}`,
      }),
    async create() {
      const main = await conversations.main(context);
      return this.invoke('goals_create', { ...goalInput, homeConversationId: main.conversationId });
    },
    schedules: (goalId) => scheduler.list(context, { goalId, state: 'all', limit: 100 }),
    at: (value) => {
      clock = value;
    },
    async restart() {
      await close();
      await open();
      await defaults.resume(context);
    },
  };
}

test('a new Goal checks in only at 11:30 and 19:30 in its local time zone', async (t) => {
  const f = await fixture(t);
  const year = new Date().getFullYear() + 1;
  const localTime = (day, hour, minute) => new Date(year, 0, day, hour, minute);
  f.at(localTime(15, 0, 0).getTime());
  const goal = (await f.create()).output;
  const plans = (await f.schedules(goal.goalId)).items;
  const checkin = plans.find((p) => p.instruction.startsWith('Goal check-in'));
  assert.equal(plans.length, 3);
  assert.deepEqual(plans.map((p) => p.rule.expression).sort(), [
    '0 20 * * *',
    '30 11,19 * * *',
    '30 18 * * *',
  ]);
  assert.match(checkin.instruction, /since the last completed check-in/);
  assert.equal(checkin.nextFireAt, localTime(15, 11, 30).toISOString());
  for (const hour of [11, 19]) {
    f.at(localTime(15, hour, 30).getTime());
    await f.scheduler.processDue(context);
    const live = await f.scheduler.get(context, checkin.scheduleId);
    assert.equal(live.lastFiredAt, localTime(15, hour, 30).toISOString());
    assert.equal(
      live.nextFireAt,
      (hour === 11 ? localTime(15, 19, 30) : localTime(16, 11, 30)).toISOString(),
    );
  }
  assert.equal(
    f.deliveries.filter((d) => d.clientMessageId.startsWith(`schedule:${checkin.scheduleId}:`))
      .length,
    2,
  );
});

test('five daily Goal check-ins upgrade in place once and preserve user edits and deletions', async (t) => {
  const f = await fixture(t, { displayLanguage: () => 'zh-CN' });
  const oldRule = { kind: 'cron', expression: '0 7,10,13,16,19 * * *' };
  const newRule = { kind: 'cron', expression: '30 11,19 * * *' };
  const customRule = { kind: 'cron', expression: '5 8 * * 1-5' };

  async function installPreviousCheckin(locale, patch = {}) {
    const goal = (await f.create()).output;
    const current = await f.scheduler.findByOperationId(
      context,
      `goal-maintenance:${goal.goalId}:checkin`,
    );
    const old = await createPromptService().render({
      id: locale === 'en' ? 'schedule.goal-checkin.en' : 'schedule.goal-checkin',
      version: '1.0.0',
      variables: {
        goalId: goal.goalId,
        conversationId: current.source.conversationId,
        timezone: 'Asia/Shanghai',
        workspace: goalWorkspaceDirectory(join(f.root, 'goals'), goal.goalId),
      },
    });
    const previous = await f.scheduler.update(context, current.scheduleId, current.version, {
      rule: oldRule,
      instruction: old.text.trim(),
      ...patch,
    });
    const id = JSON.stringify([context.principalId, 'goal-maintenance', goal.goalId]);
    await f.storage.transaction(context, async (tx) => {
      const row = await tx.get('default-schedules', id);
      await tx.put('default-schedules', {
        id,
        expectedRevision: row.revision,
        value: { ...row.value, cadence: 'daytime' },
      });
    });
    return previous;
  }

  const paused = await installPreviousCheckin('en', {
    timezone: 'America/New_York',
    state: 'paused',
  });
  const customTime = await installPreviousCheckin('zh-CN', { rule: customRule });
  const customText = await installPreviousCheckin('en', {
    instruction: 'Check only the release notes',
  });
  const removed = await installPreviousCheckin('en');
  await f.scheduler.delete(context, removed.scheduleId, removed.version);
  await f.restart();

  const live = (plan) => f.scheduler.get(context, plan.scheduleId);
  const migrated = await live(paused);
  assert.deepEqual(migrated.rule, newRule);
  assert.equal(migrated.createdAt, paused.createdAt);
  assert.equal(migrated.state, 'paused');
  assert.equal(migrated.timezone, 'America/New_York');
  assert.match(migrated.instruction, /America\/New_York，检查上次完成巡检以来/);
  assert.deepEqual((await live(customTime)).rule, customRule);
  assert.match((await live(customTime)).instruction, /上次完成巡检以来/);
  assert.deepEqual((await live(customText)).rule, newRule);
  assert.equal((await live(customText)).instruction, customText.instruction);
  assert.equal((await f.schedules(removed.source.goalId)).items.length, 2);
  // After the upgrade, the user may deliberately choose the former five-run cadence.
  const restored = await f.scheduler.update(context, paused.scheduleId, migrated.version, {
    rule: oldRule,
  });
  await f.restart();
  assert.deepEqual(await live(paused), restored);
});

test('restart and ordinary edits neither resurrect deleted plans nor overwrite user instructions', async (t) => {
  const f = await fixture(t);
  const goal = (await f.create()).output;
  const plans = (await f.schedules(goal.goalId)).items;
  await f.scheduler.delete(context, plans[0].scheduleId, plans[0].version);
  const custom = await f.scheduler.update(context, plans[1].scheduleId, plans[1].version, {
    instruction: 'Only review the user-selected source',
    rule: { kind: 'cron', expression: '0 20 * * *' },
    timezone: 'Pacific/Honolulu',
  });
  await f.restart();
  await f.invoke('goals_edit', {
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    patch: { title: 'Changed title' },
  });
  await f.defaults.created(context, goal.goalId);
  assert.equal((await f.schedules(goal.goalId)).items.length, 2);
  assert.deepEqual(await f.scheduler.get(context, custom.scheduleId), custom);
});

test('built-in schedules follow the display language and preserve the live schedule and user edits', async (t) => {
  let locale = 'zh-CN';
  const f = await fixture(t, { displayLanguage: () => locale });
  const initialize = createDefaultSchedules({
    storage: f.storage,
    scheduler: f.scheduler,
    conversations: f.conversations,
  });
  await initialize(context, false, true, locale);
  const goal = (await f.create()).output;
  const goalPlans = (await f.schedules(goal.goalId)).items;
  const checkin = goalPlans.find((plan) => plan.instruction.startsWith('【Goal 事件与待办巡检】'));
  const review = goalPlans.find((plan) => plan.instruction.startsWith('【Goal 每日复盘】'));
  assert.ok(checkin && review);
  const all = (await f.scheduler.list(context, { state: 'all', limit: 100 })).items;
  const chat = all.find((plan) => plan.instruction.startsWith('【每日沟通复盘】'));
  const quality = all.find(
    (plan) => !plan.source.goalId && plan.instruction.startsWith('【Goal 与待办质量巡查】'),
  );
  const edited = await f.scheduler.update(context, review.scheduleId, review.version, {
    instruction: '保留我自己的复盘说明',
    timezone: 'Pacific/Honolulu',
  });
  const moved = await f.scheduler.update(context, chat.scheduleId, chat.version, {
    rule: { kind: 'cron', expression: '0 15 * * *' },
    state: 'paused',
  });
  locale = 'en';
  await initialize(context, false, true, locale);
  await f.defaults.resume(context);
  const live = (plan) => f.scheduler.get(context, plan.scheduleId);
  const localized = await live(chat);
  assert.equal(localized.instruction.split('\n')[0], 'Daily chat review');
  assert.match(localized.instruction, /hh-goal\/playbooks\/main-style-review\.md/);
  assert.equal(localized.state, moved.state);
  assert.deepEqual(localized.rule, moved.rule);
  assert.match((await live(quality)).instruction, /^Goal and task check[\s\S]*Main conversation/);
  assert.match((await live(checkin)).instruction, /^Goal check-in[\s\S]*Workspace:/);
  assert.deepEqual(await live(review), edited);
  assert.equal(
    await needsLegacyReviewExcerpts(
      f.storage,
      context,
      chat.scheduleId,
      localized.instruction,
      chat.source.conversationId,
    ),
    false,
  );
  // A restart and a trip back to the original locale keep the same IDs and user overrides.
  await initialize(context, false, true, locale);
  assert.equal((await live(chat)).version, localized.version);
  locale = 'zh-CN';
  await initialize(context, false, true, locale);
  await f.defaults.resume(context);
  assert.equal((await live(chat)).instruction, chat.instruction);
  assert.equal((await live(checkin)).instruction, checkin.instruction);
  assert.deepEqual(await live(review), edited);
});

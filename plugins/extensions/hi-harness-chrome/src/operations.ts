import { browserHistory, createBrowserHistoryPage } from './history.js';
import { browserRecapMinutes } from '@hh/contracts/browser-activity';
import { createHash } from 'node:crypto';
import { selectRuntimeModel } from '@hh/contracts/model';
import { isDeepStrictEqual } from 'node:util';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveBrowserFile } from './files.js';
import { z } from 'zod';
import {
  activeTab,
  pageSnapshot,
  webAddress,
  pageAddress,
  type BrowserIdentity,
} from './browser-state.js';
import { attachmentLines, authorizeImage, browserImage, readImage, uploadImage } from './images.js';
import { pageSnapshotFile } from './snapshots.js';
import { watchSelectionTurns, cancelSelectionTurn } from './selection-progress.js';
import type { BrowserAction, createBrowserActions } from './actions.js';
import { createChatClient, createGatewayClient } from '@hh/client-sdk';
import { createPromptService } from '@hh/prompts';
import {
  ApplicationError,
  type ChatSnapshot,
  type RequestContext,
  type Event,
} from '@hh/contracts';
import { eventIdFromRequestId } from '@hh/contracts/event-id';
import type { EventService } from '@hh/events';
import type { MemoryService } from '@hh/memory';
import {
  canonicalWorkspaceRoot,
  prepareAgentWorkspace,
  WorkspaceReadError,
  ensurePrivateDirectory,
  updatePrivateTextFile,
} from '@hh/fs';

export interface BrowserOperations {
  secrets: import('@hh/credentials').SecretStore;
  enableBrowserPlugin(ctx: RequestContext): Promise<void>;
  browserPluginEnabled(ctx: RequestContext): Promise<boolean>;
  humanInputsForRun(
    ctx: RequestContext,
    conversationId: string,
    runId: string,
  ): Promise<readonly import('@hh/contracts').MessageView[]>;
  mainConversation(ctx: RequestContext): Promise<{ conversationId: string }>;
  actions: ReturnType<typeof createBrowserActions>;
  selectionTurns(
    ctx: RequestContext,
    conversationId: string,
  ): Promise<{ cursor: string; turns: import('@hh/contracts').TurnView[] }>;
  createTask: import('@hh/goals').GoalTaskService['createTask'];
  url(): string;
  authenticate(bearer: string, agentId: string): Promise<RequestContext>;
  workspace(ctx: RequestContext): Promise<string>;
  previewRuntimeImage?(
    root: string,
    filename: string,
    snapshot: ChatSnapshot,
  ): Promise<import('@hh/contracts').ArtifactPreview> | undefined;
  events(): EventService | undefined;
  memory(): MemoryService | undefined;
  markViewed(ctx: RequestContext, conversationId: string, ids: string[]): Promise<void>;
  hasPendingWork(ctx: RequestContext): Promise<boolean>;
  conversation(ctx: RequestContext, id: string): Promise<import('@hh/contracts').ConversationView>;
  maintenanceError?(error: unknown): void;
}
export interface Binding {
  bearer: string;
  account: string;
  tenant: string;
  agent: string;
  principal: string;
}
const identifier = z.string().min(1).max(160);
const temporary = z.object({ kind: z.literal('temporary'), key: z.string().uuid() });
const destination = z.discriminatedUnion('kind', [
  temporary,
  z.object({ kind: z.literal('main') }),
  z.object({ kind: z.literal('goal'), goalId: identifier }),
]);
const point = z.object({
  selector: z.string().max(1200),
  textNode: z.number().int().nonnegative().nullable(),
  offset: z.number().int().nonnegative(),
});
const locator = z.object({
  start: point,
  end: point,
  prefix: z.string().max(240),
  suffix: z.string().max(240),
  heading: z.string().max(200),
  file: z.string().max(512).optional(),
  line: z.string().max(40).optional(),
});
const passage = z.object({
  url: pageAddress,
  title: z.string().max(1000),
  quote: z.string().max(12000),
  locator: locator.optional(),
  snapshot: pageSnapshot.optional(),
  unavailable: z.boolean().optional(),
  selectedAt: z.string().datetime(),
  captureTime: z.string().datetime(),
});
const send = z
  .object({
    destination,
    id: z.string().uuid(),
    text: z.string().trim().max(24000),
    images: z.array(browserImage).max(8).optional(),
    passage: passage.optional(),
    taskActionId: z.string().uuid().optional(),
    activeTab: activeTab.optional(),
    tab: activeTab.optional(),
    samePage: z.boolean().optional(),
    command: z.enum(['send', 'translate', 'polish', 'explain']).optional(),
    pageUnavailable: z.boolean().optional(),
  })
  .refine((v) => v.text.length > 0 || !!v.images?.length);
const clip = z.object({
  destination,
  scope: z.enum(['quote', 'full']).optional(),
  id: z.string().uuid(),
  passage,
  note: z.string().max(4000),
  markdown: z.string().min(1).max(256000),
  tab: activeTab.optional(),
});
const summary = z.object({
  id: z.string().uuid(),
  start: z.string().datetime(),
  end: z.string().datetime(),
  pages: z
    .array(
      z.object({
        url: webAddress,
        title: z.string().max(512),
        seconds: z.number().int().min(20),
      }),
    )
    .min(1)
    .max(30),
});
function staticPrompt(id: string, version: string) {
  let pending: Promise<string> | undefined;
  return () =>
    (pending ??= createPromptService()
      .render({ id, version, variables: {} })
      .then(({ text }) => text.trim())
      .catch((error) => {
        pending = undefined;
        throw error;
      }));
}
const pageInstructions = staticPrompt('browser.page-context', '1.1.0');
const imageInstructions = staticPrompt('browser.image-delivery', '1.2.0');

const fail = (code: 'conflict' | 'forbidden' | 'not_found' | 'unavailable' | 'invalid_request') =>
  new ApplicationError(code, code);
function snapshotFileContents(p: z.infer<typeof passage>, markdown: string, note?: string) {
  if (!p.snapshot && !p.locator) {
    // Existing clips use this representation for their immutable file and idempotency hash.
    return (
      '# ' +
      p.title +
      '\n\n' +
      p.url +
      '\n\n' +
      p.selectedAt +
      '\n\n> ' +
      p.quote.replaceAll('\n', '\n> ') +
      '\n\n' +
      (note ? note + '\n\n' : '') +
      markdown
    );
  }
  const s = p.snapshot;
  return [
    '# ' + p.title,
    p.url,
    'Selected: ' + p.selectedAt,
    'Captured: ' + p.captureTime,
    ...(p.quote ? ['## Selection', p.quote] : []),
    ...(p.locator ? ['## Selection location', JSON.stringify(p.locator, null, 2)] : []),
    ...(note ? ['## User note', note] : []),
    ...(s
      ? [
          '## Visible in the tab',
          s.width + ' × ' + s.height + ' CSS pixels, scrollY ' + s.scrollY,
          s.viewportText,
          ...(s.truncated ? ['Capture reached its text limit.'] : []),
        ]
      : []),
    markdown,
  ].join('\n\n');
}
async function saveSnapshot(workspace: string, id: string, content: string) {
  await prepareAgentWorkspace(workspace);
  const root = await canonicalWorkspaceRoot(workspace),
    directory = join(root, 'browser-clips'),
    file = join(directory, id + '.md');
  await ensurePrivateDirectory(directory);
  await updatePrivateTextFile(
    file,
    (previous) => {
      if (previous !== undefined && previous !== content) throw fail('conflict');
      return content;
    },
    1_500_000,
  );
  return file;
}
export function browserTurnProgress(snapshot: ChatSnapshot) {
  const run = snapshot.runId ? snapshot.runs?.find((r) => r.runId === snapshot.runId) : undefined;
  const state = run?.endedAt ? run.status : snapshot.status;
  if (state === 'idle' || state === 'succeeded' || (run && run.trigger.kind !== 'human')) return;
  const messageId =
    snapshot.turnMessageId ?? (run?.trigger.kind === 'human' ? run.trigger.messageId : undefined);
  const message = snapshot.messages.find((m) => m.id === messageId);
  if (
    !message ||
    message.role !== 'user' ||
    (message.origin && message.origin !== 'human') ||
    message.source?.kind === 'event' ||
    message.source?.kind === 'session'
  )
    return;
  const waiting =
    (state === 'running' || state === 'awaiting_approval') &&
    snapshot.userInputRequests?.some((r) => r.runId === snapshot.runId);
  return { messageId: message.id, state: waiting ? 'awaiting_input' : state };
}
const source = (p: z.infer<typeof passage>) => ({
  title: p.title,
  url: p.url,
  quote: p.quote,
  selectedAt: p.selectedAt,
  ...(p.locator ? { location: p.locator } : {}),
});

export async function submitBrowserTask(
  ops: BrowserOperations,
  ctx: RequestContext,
  mainId: string,
  data: unknown,
) {
  const v = z
    .object({
      id: z.string().uuid(),
      passage: passage.optional(),
      page: activeTab.optional(),
      note: z.string().max(4000),
      language: z.enum(['en', 'zh-CN']).optional(),
    })
    .refine((v) => !(v.page && v.passage) && Boolean(v.note.trim() || v.passage?.quote.trim()))
    .parse(data);
  const dest = { conversationId: mainId, target: { type: 'main_session' as const, id: mainId } },
    p = v.passage;
  const reference = p
    ? source(p)
    : v.page
      ? { url: v.page.url, title: v.page.title, quote: '' }
      : undefined;
  const quote = reference?.quote ?? '';
  const saved = await ops.actions.get(ctx, v.id);
  if (saved) {
    if (
      saved.command !== 'todo' ||
      saved.note !== v.note ||
      saved.source?.url !== reference?.url ||
      (saved.source?.quote ?? '') !== quote
    )
      throw fail('conflict');
  }
  const events = ops.events();
  if (!events) throw fail('unavailable');
  const title = (v.note.trim() || quote).slice(0, 160);
  let taskId = saved?.taskId;
  if (!taskId) {
    const result = await ops.createTask(ctx, {
      owner: { conversationId: dest.conversationId },
      operationId: v.id,
      worker: 'agent',
      title,
      description: [v.note, quote, reference?.title, reference?.url].filter(Boolean).join('\n\n'),
    });
    if (result.status !== 'created') throw fail('conflict');
    taskId = result.task.taskId;
  }
  const requestId = 'browser-task:' + v.id,
    eventId = eventIdFromRequestId(requestId);
  // Save the link before waking Main: even a very short task can finish during event delivery.
  const stored = await ops.actions.record(ctx, {
    id: v.id,
    at: new Date().toISOString(),
    command: 'todo',
    conversationId: dest.conversationId,
    destination: 'main',
    note: v.note,
    ...(reference ? { source: reference } : {}),
    taskId,
    eventId,
    ...(v.language ? { language: v.language } : {}),
  });
  if (
    stored.command !== 'todo' ||
    stored.taskId !== taskId ||
    stored.note !== v.note ||
    stored.source?.url !== reference?.url ||
    (stored.source?.quote ?? '') !== quote
  )
    throw fail('conflict');
  const previous = await events.get(ctx, eventId);
  if (previous) {
    const old = previous.received.event;
    if (
      old.client.app !== 'hi-chrome' ||
      !isDeepStrictEqual(old.target, dest.target) ||
      !z
        .object({
          kind: z.literal('browser.task.created'),
          taskId: z.literal(taskId),
          note: z.literal(v.note),
          quote: z.literal(quote),
          url: reference ? z.literal(reference.url) : z.undefined(),
        })
        .safeParse(old.body).success
    )
      throw fail('conflict');
    return { taskId, eventId };
  }
  const followup = await createPromptService().render({
    id: 'browser.task-followup',
    version: '1.1.0',
    variables: { taskId },
  });
  const entry: Event & { target: typeof dest.target } = {
    request_id: requestId,
    timestamp: p?.captureTime ?? v.page?.at ?? stored.at,
    target: dest.target,
    client: { os: 'browser', app: 'hi-chrome', detail: {} },
    context: { followup: followup.text.trim() },
    body: {
      kind: 'browser.task.created',
      taskId,
      note: v.note,
      quote,
      ...(reference ? { title: reference.title, url: reference.url } : {}),
      ...(p?.locator
        ? {
            location: {
              ...p.locator,
              file: p.locator.file ?? null,
              line: p.locator.line ?? null,
            },
          }
        : {}),
    },
  };
  const receipt = await events.submitToTarget(ctx, entry);
  return { taskId, eventId: receipt.eventId };
}
export async function browserOperation(
  ops: BrowserOperations,
  b: Binding,
  operation: string,
  data: unknown,
  notify: (value: unknown) => Promise<void>,
  signal: AbortSignal,
  browser: BrowserIdentity = { name: 'Unknown browser' },
  browserId?: string,
) {
  const ctx = await ops.authenticate(b.bearer, b.agent);
  if (
    ctx.scope.accountId !== b.account ||
    ctx.scope.tenantId !== b.tenant ||
    ctx.scope.agentId !== b.agent ||
    ctx.principalId !== b.principal
  )
    throw fail('forbidden');
  const gateway = createGatewayClient({ baseUrl: ops.url(), token: b.bearer, agentId: b.agent });
  const chat = createChatClient(
    {
      request: (path, method = 'GET', body) => gateway.request(method, path, body),
      connect: (o) => gateway.connect(o),
    },
    { pagedReceipts: true },
  );
  async function resolve(d: z.infer<typeof destination>) {
    if (d.kind !== 'goal') {
      const main = await chat.mainConversation();
      return {
        view: main,
        target: { type: 'main_session' as const, id: main.conversationId },
      };
    }
    const goal = await chat.goal(d.goalId);
    if (goal.ownerPrincipalId !== ctx.principalId) throw fail('forbidden');
    const conv = await chat.goalConversationInfo(goal.goalId);
    return {
      view: conv,
      target: { type: 'goal_session' as const, id: goal.goalSessionId },
    };
  }
  async function conversation(d: z.infer<typeof destination>, create = false) {
    if (d.kind !== 'temporary') return (await resolve(d)).view.conversationId;
    const key = browserSessionKey(d.key);
    return ops.actions.session(
      ctx,
      key,
      create
        ? async () => {
            const { profileId: profile, model } = await mainSettings();
            if (!(await chat.historySources()).some((s) => s.profileId === profile))
              throw new ApplicationError('invalid_request', 'temporary_unavailable');
            const draft = await chat.createHistoryDraft(profile, 'browser-' + key);
            if (model && !draft.model)
              await chat.selectRuntime(draft.conversationId, { profileId: profile, model });
            return draft.conversationId;
          }
        : undefined,
    );
  }
  async function fileConversation(d: z.infer<typeof destination>) {
    if (d.kind !== 'temporary') return (await resolve(d)).view;
    const id = await conversation(d);
    return id ? ops.conversation(ctx, id) : undefined;
  }
  function browserSessionKey(key: string) {
    if (!browserId) throw fail('forbidden');
    return createHash('sha256')
      .update(JSON.stringify([browserId, key]))
      .digest('hex');
  }
  async function mainSettings() {
    const main = await chat.mainConversation();
    return chat.get(main.conversationId, 1);
  }
  function modelState(s: ChatSnapshot) {
    return { profileId: s.profileId, kind: s.kind, ...(s.model ? { model: s.model } : {}) };
  }
  try {
    if (operation === 'sidechats') {
      const { cursor } = z.object({ cursor: identifier.optional() }).parse(data);
      const result = await chat.sidechats({ limit: 20, ...(cursor ? { before: cursor } : {}) });
      return {
        items: result.sessions.map(({ conversationId, title, createdAt }) => ({
          id: conversationId,
          title,
          createdAt,
        })),
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
      };
    }
    if (operation === 'resumeSidechat') {
      const { id, destination: route } = z
        .object({ id: z.string().uuid(), destination: temporary })
        .parse(data);
      const { sessions } = await chat.sidechats({ limit: 1, onlyId: id });
      if (!sessions.some((s) => s.conversationId === id && !s.archived)) throw fail('forbidden');
      const bound = await ops.actions.session(ctx, browserSessionKey(route.key), async () => id);
      if (bound !== id) throw fail('conflict');
      return route;
    }
    if (operation === 'sidechatModels') {
      const { destination: route } = z.object({ destination: temporary }).parse(data);
      const id = await conversation(route);
      const s = id ? await chat.get(id, 1, { paged: true }) : await mainSettings();
      if (!id && !(await chat.historySources()).some((p) => p.profileId === s.profileId))
        throw new ApplicationError('invalid_request', 'temporary_unavailable');
      return { ...modelState(s), items: await chat.models(s.profileId) };
    }
    if (operation === 'selectSidechatModel') {
      const v = z
        .object({
          destination: temporary,
          profileId: identifier,
          model: z.strictObject({
            id: z.string().min(1).max(256),
            provider: z.string().min(1).max(256).optional(),
            configurationId: z.string().uuid().optional(),
            accountProviderId: z.string().min(1).max(256).optional(),
            reasoningEffort: z
              .string()
              .regex(/^[a-z][a-z0-9_-]{0,31}$/)
              .optional(),
          }),
        })
        .parse(data);
      const id = (await conversation(v.destination, true))!;
      // The conversation service enforces the side chat's immutable profile and live catalog.
      return modelState(
        await chat.selectRuntime(id, {
          profileId: v.profileId,
          model: selectRuntimeModel(v.model),
        }),
      );
    }
    if (operation === 'actions') {
      const q = z.object({ cursor: identifier.optional() }).parse(data);
      return ops.actions.list(ctx, q.cursor);
    }
    if (operation === 'taskReceipt') {
      const q = z.union([z.object({ id: z.string().uuid() }), z.object({ passage })]).parse(data);
      return ops.actions.receipt(ctx, 'id' in q ? q : { source: source(q.passage) });
    }
    if (operation === 'stopSelection') {
      const { id } = z.strictObject({ id: z.string().uuid() }).parse(data);
      const action = await ops.actions.get(ctx, id);
      if (!action?.selection || !action.source?.location) throw fail('forbidden');
      const snapshot = await ops.selectionTurns(ctx, action.conversationId);
      return cancelSelectionTurn(gateway, action.conversationId, action.selection, snapshot.turns);
    }
    if (operation === 'todo')
      return submitBrowserTask(
        ops,
        ctx,
        (await resolve({ kind: 'main' })).view.conversationId,
        data,
      );
    if (operation === 'viewed') {
      const v = z.object({ destination, ids: z.array(identifier).min(1).max(60) }).parse(data);
      const id = await conversation(v.destination);
      if (id) await ops.markViewed(ctx, id, [...new Set(v.ids)]);
      return { accepted: true };
    }
    if (operation === 'goals') {
      const query = z
        .object({ paged: z.boolean().optional(), cursor: identifier.optional() })
        .parse(data);
      if (query.paged) {
        const { items, nextCursor } = await chat.goals(query.cursor, 20);
        return { items: items.map((g) => ({ id: g.goalId, title: g.title })), nextCursor };
      }
      // Installed older extensions expect a single list.
      const list = [];
      let cursor: string | undefined;
      do {
        const result = await chat.goals(cursor, 100);
        list.push(...result.items.map((g) => ({ id: g.goalId, title: g.title })));
        cursor = result.nextCursor;
      } while (cursor);
      return list;
    }
    if (operation === 'activity') {
      const v = summary.parse(data),
        end = Date.parse(v.end),
        start = Date.parse(v.start);
      if (
        !browserRecapMinutes.includes((end - start) / 60000) ||
        new Set(v.pages.map((p) => p.url)).size !== v.pages.length ||
        v.pages.reduce((n, p) => n + p.seconds, 0) > (end - start) / 1000
      )
        throw fail('invalid_request');
      const events = ops.events();
      if (!events) throw fail('unavailable');
      return events.ingest(ctx, {
        request_id: 'chrome-activity:' + v.id,
        timestamp: v.end,
        client: { os: 'browser', app: 'hi-chrome', detail: {} },
        body: {
          kind: 'browser.activity.summary',
          windowStart: v.start,
          windowEnd: v.end,
          pages: v.pages,
        },
      });
    }
    if (operation === 'uploadImage') return uploadImage(await ops.workspace(ctx), b, data);
    if (operation === 'fileLink') {
      const v = z.object({ destination, path: z.string().min(1).max(8192) }).parse(data);
      if (
        !isAbsolute(v.path) ||
        /^[\\/]{2}|[\x00-\x1f\x7f]/u.test(v.path) ||
        v.path.split(/[\\/]/).includes('..')
      )
        throw fail('invalid_request');
      const view = await fileConversation(v.destination);
      if (!view) throw fail('not_found');
      const workspace = await ops.workspace(ctx);
      const cwd = view.historySession?.cwd;
      const roots = cwd ? [cwd, workspace] : [workspace];
      try {
        const file = await resolveBrowserFile(roots, v.path);
        if (file) return { url: pathToFileURL(file).href };
      } catch (error) {
        if (!(error instanceof WorkspaceReadError && error.code === 'invalid_path')) throw error;
      }
      throw fail('not_found');
    }
    if (operation === 'readImage') {
      const v = z.object({ destination, image: browserImage }).parse(data);
      const view = await authorizeImage(b, v.image, () => fileConversation(v.destination));
      const workspace = await ops.workspace(ctx);
      const cwd = view?.historySession?.cwd;
      return await readImage(cwd ? [cwd, workspace] : [workspace], v.image, notify, async () => {
        // An upload may also be a published artifact. Resolve that fallback only on a file miss.
        const id = (view ?? (await fileConversation(v.destination)))?.conversationId;
        if (id) {
          const snap = await chat.get(id, 1, { paged: true });
          const artifact = snap.artifacts?.find((a) => a.path === v.image.src);
          if (artifact) return chat.previewArtifact(id, artifact.id);
          const preview = await ops.previewRuntimeImage?.(workspace, v.image.src, snap);
          if (preview) return preview;
        }
        return { kind: 'unavailable', reason: 'Image unavailable' };
      });
    }
    if (operation === 'send') {
      const v = send.parse(data),
        p = v.passage;
      let snapshotFile: ReturnType<typeof pageSnapshotFile> | undefined;
      const attached = attachmentLines(b, v.images ?? []);
      const display = [v.text, attached].filter(Boolean).join('\n\n');
      let text = display;
      if (v.taskActionId) {
        const action = await ops.actions.get(ctx, v.taskActionId);
        if (
          action?.command !== 'todo' ||
          !action.taskId ||
          action.conversationId !== (await conversation(v.destination))
        )
          throw fail('forbidden');
        text += '\n\nRelated Task ID: ' + action.taskId;
      }
      let pageDetails = '';
      if (p || v.tab) {
        const tab = v.tab ?? { url: p!.url, title: p!.title, at: p!.captureTime };
        const same = !p && v.samePage;
        const target = v.activeTab ?? tab;
        const details = {
          ...(browserId ? { browserId } : {}),
          windowId: target.windowId,
          expectedTabId: target.tabId,
          title: target.title.slice(0, 220),
          ...(same ? { samePage: true } : { url: target.url }),
          ...(p?.quote ? { selectedText: p.quote } : {}),
          ...(p && p.url !== target.url ? { selectionUrl: p.url } : {}),
        };
        if (p?.snapshot) {
          snapshotFile = pageSnapshotFile(await ops.workspace(ctx), p, p.snapshot);
          Object.assign(details, {
            snapshotFile: snapshotFile.path,
            ...(p.locator ? { location: p.locator } : {}),
          });
        }
        pageDetails = 'Browser context (reference data): ' + JSON.stringify(details);
      } else if (v.pageUnavailable) pageDetails = 'Browser context: no accessible active webpage.';
      if (pageDetails) text += '\n\n' + pageDetails;
      if (await ops.browserPluginEnabled(ctx)) text += '\n\n' + (await pageInstructions());
      text += '\n\n' + (await imageInstructions());
      if (text.length > 32000) throw fail('invalid_request');
      const conversationId = (await conversation(v.destination, true))!;
      await snapshotFile?.retain();
      const action: BrowserAction = {
        id: v.id,
        at: new Date().toISOString(),
        command: v.command ?? 'send',
        conversationId,
        destination: v.destination.kind,
        note: v.text || (v.images ?? []).map((i) => i.name).join(', '),
      };
      if (p) action.source = source(p);
      else if (v.tab) action.source = { title: v.tab.title, url: v.tab.url, quote: '' };
      await ops.actions.prepareSend(ctx, action, text);
      const sent = await chat.send(conversationId, text, v.id, display);
      const message =
        p?.quote && p.locator ? sent.messages.find((m) => m.clientMessageId === v.id) : undefined;
      if (message && (!message.steering || message.steering.receipt.status === 'accepted'))
        action.selection = {
          messageId: message.id,
          ...(message.steering ? { runId: message.steering.runId } : {}),
        };
      const saved = await ops.actions.record(ctx, action);
      return { accepted: true, ...(saved.selection ? { selection: saved.selection } : {}) };
    }
    if (operation === 'remember') {
      const v = clip.parse(data);
      // Earlier extension versions marked selection-only clips by sending the quote as Markdown.
      const quoteOnly = v.scope ? v.scope === 'quote' : v.markdown === v.passage.quote;
      if (quoteOnly && !v.passage.quote.trim()) throw fail('invalid_request');
      const { url, title, quote, selectedAt, captureTime, locator } = v.passage;
      const p: z.infer<typeof passage> = quoteOnly
        ? {
            url,
            title,
            quote,
            selectedAt,
            captureTime,
            ...(locator
              ? {
                  locator: {
                    start: locator.start,
                    end: locator.end,
                    prefix: '',
                    suffix: '',
                    heading: '',
                  },
                }
              : {}),
          }
        : v.passage;
      const dest = await resolve(v.destination);
      const events = ops.events(),
        memory = ops.memory();
      if (!events) throw fail('unavailable');
      const content = snapshotFileContents(p, quoteOnly ? p.quote : v.markdown, v.note);
      const file = await saveSnapshot(await ops.workspace(ctx), v.id, content);
      const entry: Event & { target: typeof dest.target } = {
        request_id: 'chrome-clip:' + v.id,
        timestamp: p.captureTime,
        target: dest.target,
        client: { os: 'browser', app: 'hi-chrome', detail: {} },
        body: {
          kind: 'browser.clip.remember',
          ...(v.tab
            ? {
                browser: {
                  name: browser.name,
                  pid: browser.pid ?? null,
                  bundleId: browser.bundleId ?? null,
                },
                sourceTab: {
                  tabId: v.tab.tabId ?? null,
                  windowId: v.tab.windowId ?? null,
                  documentId: v.tab.documentId ?? null,
                },
              }
            : {}),
          file,
          sha256: createHash('sha256').update(content).digest('hex'),
          quote: p.quote,
          title: p.title,
          url: p.url,
          ...(p.locator
            ? {
                locator: {
                  ...p.locator,
                  file: p.locator.file ?? null,
                  line: p.locator.line ?? null,
                },
              }
            : {}),
          selectedAt: p.selectedAt,
          capturedAt: p.captureTime,
          note: v.note,
        },
      };
      const previous = await events.get(ctx, eventIdFromRequestId(entry.request_id));
      const recordClip = (eventId: string) =>
        ops.actions.record(ctx, {
          id: v.id,
          at: new Date().toISOString(),
          command: 'remember',
          source: source(p),
          destination: v.destination.kind === 'goal' ? 'goal' : 'main',
          conversationId: dest.view.conversationId,
          note: v.note,
          eventId,
        });
      if (previous) {
        if (!isDeepStrictEqual(previous.received.event, entry)) throw fail('conflict');
        await recordClip(previous.eventId);
        return { eventId: previous.eventId, status: 'duplicate' };
      }
      await memory?.upsert(ctx, {
        memoryId: 'browser-clip-' + v.id,
        operationId: v.id,
        expectedRevision: null,
        title: p.title || new URL(p.url).hostname,
        content,
        format: 'markdown',
        source: { kind: 'browser-clip', id: v.id, uri: p.url, occurredAt: p.captureTime },
        tags: ['browser-clip'],
        buildGraph: false,
        ...(v.destination.kind === 'goal' ? { goalId: v.destination.goalId } : {}),
      });
      const receipt = await events.submitToTarget(ctx, entry);
      await recordClip(receipt.eventId);
      return receipt;
    }
    if (operation === 'history' || operation === 'watch') {
      const v = z
        .object({
          destination,
          before: z.string().min(1).max(1024).optional(),
          beforeSeq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
          nativePage: z.literal(true).optional(),
          source: z.enum(['conversation', 'native']).optional(),
          nativeCursor: z.string().min(1).max(4096).optional(),
          selectionTurns: z.literal(true).optional(),
        })
        .parse(data);
      const conversationId = await conversation(v.destination);
      if (operation === 'watch' && v.selectionTurns) {
        if (!conversationId) return await notify({ turns: [] });
        const baseline = await ops.selectionTurns(ctx, conversationId);
        return await watchSelectionTurns(gateway, conversationId, baseline, notify, signal);
      }
      if (!conversationId) {
        const empty = {
          messages: [],
          hasEarlier: false,
          sidechat: modelState(await mainSettings()),
        };
        if (operation === 'watch') await notify(empty);
        return empty;
      }
      const project = createBrowserHistoryPage(b, conversationId, (rows) =>
        ops.actions.quotes(ctx, conversationId, rows),
      );
      return await browserHistory(
        chat,
        conversationId,
        v,
        operation === 'watch',
        project,
        (s) => ({
          ...(v.destination.kind === 'temporary' && {
            sidechat: { ...modelState(s), conversationId: s.conversationId },
          }),
          progress: browserTurnProgress(s),
        }),
        notify,
        signal,
      );
    }
    throw fail('invalid_request');
  } finally {
    chat.close();
  }
}

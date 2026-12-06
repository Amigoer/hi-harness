import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ApplicationError,
  type JsonValue,
  type RequestContext,
  type ToolService,
  type ToolOrigin,
} from '@hh/contracts';
import { activeTab, operationRoute, stateReply, type BrowserIdentity } from './browser-state.js';
import { retainPage } from './snapshots.js';

import { blockId, inputSchema, browserToolDefinition } from './definition.js';
const blockReply = z.object({
  status: z.literal('available'),
  tab: activeTab,
  blocks: z.array(z.object({ id: blockId, text: z.string().max(8000) })).max(20),
  nextOffset: z.number().int().nonnegative().optional(),
});
const previewReply = z.object({
  status: z.literal('previewed'),
  count: z.number().int().positive().max(20),
  tab: activeTab,
});
const restoreReply = z.object({ status: z.literal('restored'), tab: activeTab });
interface Connection {
  scope: string;
  browser: BrowserIdentity;
  ask: (data: unknown) => Promise<void>;
}
interface Pending {
  connection: Connection;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}
export function createLiveBrowserState(
  key: (ctx: RequestContext) => string,
  workspace: (ctx: RequestContext) => Promise<string>,
  paired: (ctx: RequestContext) => boolean,
  allowedConversation: (ctx: RequestContext, conversationId: string) => Promise<boolean>,
  taskFromMessage: (ctx: RequestContext, origin: ToolOrigin) => Promise<JsonValue>,
) {
  const connections = new Map<string, Connection>(),
    pending = new Map<string, Pending>();
  function remove(id: string, connection: Connection) {
    if (connections.get(id) === connection) connections.delete(id);
    for (const call of pending.values())
      if (call.connection === connection) call.reject(new Error('browser_offline'));
  }
  function attach(id: string, connection: Connection, signal: AbortSignal) {
    const prior = connections.get(id);
    if (prior) remove(id, prior);
    connections.set(id, connection);
    return new Promise<void>((done) => {
      const close = () => {
        remove(id, connection);
        done();
      };
      if (signal.aborted) close();
      else signal.addEventListener('abort', close, { once: true });
    });
  }
  async function exchange(connection: Connection, data: object, timeout: number) {
    const requestId = randomUUID();
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        pending.set(requestId, { connection, resolve, reject });
        timer = setTimeout(() => reject(new Error('browser_timeout')), timeout);
        void connection.ask({ requestId, ...data }).catch(reject);
      });
    } finally {
      clearTimeout(timer!);
      pending.delete(requestId);
    }
  }
  const tools: ToolService = {
    list: async (ctx, _runId, catalog) =>
      catalog === 'registered' || paired(ctx) ? [browserToolDefinition] : [],
    async invoke(ctx, call) {
      const result = (output: JsonValue, isError = false) => ({
        callId: call.callId,
        output,
        isError,
      });
      if (!paired(ctx))
        return result(
          {
            error: 'browser_not_connected',
            hint: 'Install hi harness for Chrome and connect it to this agent.',
          },
          true,
        );
      if (
        !call.origin ||
        call.origin.freshBackground ||
        !(await allowedConversation(ctx, call.origin.conversationId))
      )
        return result({ error: 'conversation_required' }, true);
      const args = inputSchema.safeParse(call.input);
      if (!args.success) return result({ error: 'invalid_request' }, true);
      const input = args.data,
        operation = input.operation ?? 'read';
      const pinned = Boolean(
        input.browserId &&
          input.documentId &&
          input.url &&
          input.windowId !== undefined &&
          input.expectedTabId !== undefined,
      );
      if (
        ((operation === 'preview' || operation === 'restore' || input.offset) && !pinned) ||
        (operation === 'preview') !== Boolean(input.edits) ||
        (operation !== 'read_blocks' && input.offset !== undefined) ||
        (operation !== 'read' && input.includeContent !== undefined) ||
        (input.edits &&
          (new Set(input.edits.map((e) => e.id)).size !== input.edits.length ||
            input.edits.reduce((n, e) => n + e.text.length, 0) > 32000))
      )
        return result({ error: 'invalid_request' }, true);
      if (operation === 'create_task') {
        if (Object.keys(input).some((k) => k !== 'operation'))
          return result({ error: 'invalid_request' }, true);
        return result(await taskFromMessage(ctx, call.origin));
      }
      const scope = key(ctx);
      const peers = [...connections].filter(([, peer]) => peer.scope === scope);
      const choice = args.data.browserId
        ? peers.find(([id]) => id === args.data.browserId)
        : peers.length === 1
          ? peers[0]
          : undefined;
      if (!choice) {
        if (!args.data.browserId && peers.length > 1)
          return result({
            status: 'choose_browser',
            browsers: peers.map(([browserId, p]) => ({
              browserId,
              name: p.browser.name,
              pid: p.browser.pid ?? null,
              bundleId: p.browser.bundleId ?? null,
            })),
          });
        return result({
          status: 'browser_offline',
          hint: 'Open the browser with the paired extension or reconnect it.',
        });
      }
      const [browserId, connection] = choice;
      try {
        const response = await exchange(
          connection,
          {
            ...input,
            operation,
            includeContent: !!input.includeContent,
            windowId: args.data.windowId,
            expectedTabId: args.data.expectedTabId,
          },
          12000,
        );
        const base = {
          browserId,
          browser: {
            name: connection.browser.name,
            pid: connection.browser.pid ?? null,
            bundleId: connection.browser.bundleId ?? null,
          },
          operation: operationRoute(connection.browser, call.origin.runtimeKind),
        };
        const unavailable = z
          .object({ status: z.enum(['no_accessible_page', 'page_changed', 'capture_unavailable']) })
          .safeParse(response);
        if (unavailable.success)
          return result({ browserId, browser: base.browser, ...unavailable.data });
        if (operation !== 'read' && operation !== 'read_viewport') {
          const parsed =
            operation === 'read_blocks'
              ? blockReply.parse(response)
              : operation === 'preview'
                ? previewReply.parse(response)
                : restoreReply.parse(response);
          if (
            !parsed.tab.documentId ||
            (input.documentId && input.documentId !== parsed.tab.documentId) ||
            (input.url && input.url !== parsed.tab.url)
          )
            return result({ status: 'page_changed' });
          return result({
            browserId,
            ...parsed,
            tab: {
              title: parsed.tab.title,
              url: parsed.tab.url,
              documentId: parsed.tab.documentId,
              windowId: parsed.tab.windowId ?? null,
              tabId: parsed.tab.tabId ?? null,
            },
            ...('blocks' in parsed ? { nextOffset: parsed.nextOffset ?? null } : {}),
          } as JsonValue);
        }
        const page = stateReply.parse(response);
        const captured =
          operation === 'read_viewport'
            ? page.viewport
            : input.includeContent
              ? page.snapshot
              : undefined;
        if ((operation === 'read_viewport' || input.includeContent) && !captured)
          return result({ browserId, browser: base.browser, status: 'capture_unavailable' });
        const data: Record<string, JsonValue> = {
          ...base,
          status: 'available',
          tab: {
            ...page.tab,
            tabId: page.tab.tabId ?? null,
            windowId: page.tab.windowId ?? null,
            windowFocused: page.tab.windowFocused ?? null,
            documentId: page.tab.documentId ?? null,
          },
        };
        if (input.includeContent && page.snapshot)
          data.snapshotFile = await retainPage(await workspace(ctx), page.tab, page.snapshot);
        if (captured) {
          Object.assign(data, {
            capturedAt: captured.at,
            viewport: captured.viewportText,
            scrollY: captured.scrollY,
            viewportWidth: captured.width,
            viewportHeight: captured.height,
            truncated: captured.truncated,
            ...(page.selection ? { selection: page.selection } : {}),
          });
        }
        return result(data);
      } catch (e) {
        return result(
          {
            error:
              e instanceof Error && ['browser_timeout', 'browser_offline'].includes(e.message)
                ? e.message
                : 'browser_state_unavailable',
          },
          true,
        );
      }
    },
  };
  return {
    definition: browserToolDefinition,
    paired,
    tools,
    attach,
    async taskChanged(
      ctx: RequestContext,
      receipt: { id: string; state: string; source?: { url: string } | undefined },
    ) {
      if (!receipt.source) return [];
      const message = {
        taskChanged: { id: receipt.id, state: receipt.state, url: receipt.source.url },
      };
      const peers = [...connections].filter(([, c]) => c.scope === key(ctx));
      const results = await Promise.allSettled(peers.map(([, c]) => exchange(c, message, 900)));
      return peers.flatMap(([id], i) => {
        const r = results[i];
        return r?.status === 'fulfilled' && r.value === true ? [id] : [];
      });
    },
    reply(scope: string, browserId: string, data: unknown) {
      const v = z.object({ requestId: z.string().uuid(), value: z.unknown() }).parse(data);
      const p = pending.get(v.requestId);
      if (!p || p.connection !== connections.get(browserId) || p.connection.scope !== scope)
        throw new ApplicationError('forbidden', 'Expired or mismatched browser query');
      p.resolve(v.value);
      return { accepted: true };
    },
  };
}

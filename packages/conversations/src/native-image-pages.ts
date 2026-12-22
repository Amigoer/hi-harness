import {
  dataScopeKey,
  type ConversationView,
  type RequestContext,
  type RuntimeHistoryPage,
} from '@hi-harness/contracts';
import type { RuntimeConversationOptions } from './chat-api.js';

// Keep page hints, never message bodies or authorization decisions. A page of
// link-heavy replies costs one slot, just like a page containing a single link.
const maxPages = 128;
const pageSize = 200;
// A miss may cost at most eight provider requests, including a stale hint.
const maxLookupPages = 8;
type PageHint = { scope: string; cursor: string | undefined; limit: number; ids: Set<string> };

export function createNativeImagePages(runtimes: RuntimeConversationOptions['runtimes']) {
  // Older pages in an expanded desktop window can be beyond the bounded
  // recovery scan. Keep their cursors separately from ordinary page churn.
  const recent = new Map<string, PageHint>();
  const deep = new Map<string, PageHint>();
  // A whole conversation can be displaced by other open windows. Retain
  // only its scoped identity for bounded recovery, never a path or text.
  const displaced = new Set<string>();
  const scopeKey = (context: RequestContext, view: ConversationView) =>
    JSON.stringify([
      dataScopeKey(context.scope),
      context.principalId,
      view.conversationId,
      view.historySession?.profileId,
      view.historySession?.nativeSessionId,
      view.historySession?.nativeSessionVersion,
    ]);

  function remember(
    context: RequestContext,
    view: ConversationView,
    page: RuntimeHistoryPage,
    cursor: string | undefined,
    limit: number,
    pageNumber: number,
  ) {
    const ids = new Set<string>();
    for (const message of page.messages) {
      if (message.role === 'assistant' && message.text.includes('[')) ids.add(message.id);
    }
    if (!ids.size) return;
    const scope = scopeKey(context, view);
    const key = JSON.stringify([scope, cursor, limit]);
    // Reserve the last recoverable page too, as new replies can push it out.
    const pages = pageNumber >= maxLookupPages || deep.has(key) ? deep : recent;
    if (pages === deep) recent.delete(key);
    const previous = pages.get(key);
    if (
      previous &&
      previous.ids.size === ids.size &&
      [...ids].every((id) => previous.ids.has(id))
    ) {
      pages.delete(key);
    } else if (previous || pages.size === maxPages) {
      const oldest = previous ? key : pages.keys().next().value!;
      const removed = pages.get(oldest)!;
      pages.delete(oldest);
      displaced.delete(removed.scope);
      if (displaced.size === maxPages) displaced.delete(displaced.keys().next().value!);
      displaced.add(removed.scope);
    }
    pages.set(key, { scope, cursor, limit, ids });
  }

  return {
    remember,
    async read(context: RequestContext, view: ConversationView, id: string) {
      const session = view.historySession;
      if (!session || session.summaryOnly || session.localTranscript) return null;
      const scope = scopeKey(context, view);
      let location: PageHint | undefined;
      for (const pages of [deep, recent]) {
        for (const page of pages.values()) {
          if (page.scope !== scope) continue;
          // A narrow read (e.g. file-roots) must not displace a wider visible page.
          if (page.ids.has(id) && (!location || page.limit >= location.limit)) location = page;
        }
      }
      if (!location && !displaced.has(scope)) return null;
      const kind = runtimes.list(context).find((p) => p.profileId === session.profileId)?.kind;
      if (!kind) return null;

      // Appends can move a reply past the end of the newest page. On eviction
      // restart at the head, but cap recovery work even for a missing message.
      let cursor = location?.cursor;
      let limit = location?.limit ?? pageSize;
      const visited = new Set<string>();
      for (let attempt = 0; attempt < maxLookupPages; attempt++) {
        if (cursor) {
          if (visited.has(cursor)) return null;
          visited.add(cursor);
        }
        const page = await runtimes.readHistorySession(
          context,
          session.profileId,
          session.nativeSessionId,
          cursor,
          limit,
        );
        if (
          page.session.nativeSessionId !== session.nativeSessionId ||
          page.session.nativeSessionVersion !== session.nativeSessionVersion
        )
          return null;
        const message = page.messages.find((item) => item.id === id);
        if (message) {
          if (message.role !== 'assistant' || !message.text.includes('[')) return null;
          if (!location || attempt) remember(context, view, page, cursor, limit, attempt + 1);
          return {
            text: message.text,
            conversation: view,
            session: {
              kind,
              profileId: session.profileId,
              nativeSessionId: session.nativeSessionId,
            },
            ...(page.session.cwd && { root: page.session.cwd }),
          };
        }
        if (!page.nextCursor) return null;
        cursor = page.nextCursor;
        limit = pageSize;
      }
      return null;
    },
  };
}

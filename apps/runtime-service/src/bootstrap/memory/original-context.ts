import {
  dataScopeKey,
  type MemoryRecallItem,
  type RequestContext,
  type JsonValue,
} from '@hh/contracts';
import { tokenizeMemoryText } from '@hh/memory';
import type { PlannedMemoryStore } from '@hh/storage';

const budget = 3000;
const messageLimit = 200;
const length = (s: string) => Array.from(s).length;

// Only split the timestamped speaker headers used by the IM transcript format.
// Arbitrary line breaks (lists, code, quotes) do not define new messages.
function messages(text: string) {
  const offsets = [
    ...text.matchAll(/^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d\d:\d\d\] [^\n]{1,120}：\r?$/gm),
  ].map((m) => m.index);
  offsets[0] = 0;
  return offsets.map((start, i) => ({ start, text: text.slice(start, offsets[i + 1]) }));
}

function preview(item: MemoryRecallItem, terms: Set<string>) {
  const score = (text: string) =>
    tokenizeMemoryText(text).reduce((n, t) => n + (terms.has(t) ? Math.min(8, length(t)) : 0), 0);
  const parts = messages(item.content);
  const part = parts.reduce((best, m) => (score(m.text) > score(best.text) ? m : best));
  const chars = Array.from(part.text);
  let offset = 0,
    best = -1;
  for (let i = 0; i < chars.length; i += 30) {
    const start = Math.min(i, Math.max(0, chars.length - messageLimit));
    const value = score(chars.slice(start, start + messageLimit).join(''));
    if (value > best) {
      best = value;
      offset = start;
    }
    if (start + messageLimit >= chars.length) break;
  }
  const start = item.sourceSpan.start + part.start + chars.slice(0, offset).join('').length;
  const content = chars.slice(offset, offset + messageLimit).join('');
  return {
    ...item,
    content,
    sourceSpan: { start, end: start + content.length },
    truncated: item.truncated || content !== item.content,
  };
}

type Hit = { revision: number; start: number };
export function createOriginalReads() {
  // Never retain user text. Only expand paths returned to this main chat in this run.
  const hits = new Map<string, Hit>();
  const key = (ctx: RequestContext, conversation: string, run: string, id: string) =>
    JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId, conversation, run, id]);

  return {
    search(
      ctx: RequestContext,
      conversation: string,
      run: string,
      query: string,
      visible: readonly MemoryRecallItem[],
      partial: boolean,
      render: (item: MemoryRecallItem) => Record<string, JsonValue>,
    ) {
      const terms = new Set(tokenizeMemoryText(query));
      const items: ReturnType<typeof render>[] = [];
      const seen = new Set<string>();
      for (const item of visible) {
        if (item.source.kind !== 'original' || seen.has(item.memoryId)) continue;
        const hit = preview(item, terms);
        const result = render(hit);
        if (length(JSON.stringify({ partial, items: [...items, result] })) > budget) continue;
        items.push(result);
        seen.add(item.memoryId);
        const k = key(ctx, conversation, run, item.memoryId);
        hits.delete(k);
        hits.set(k, { revision: item.revision, start: hit.sourceSpan.start });
        if (hits.size > 2500) hits.delete(hits.keys().next().value!);
      }
      return items;
    },
    async read(
      ctx: RequestContext,
      conversation: string,
      run: string,
      id: string,
      revision: number,
      text: string,
      neighbors: PlannedMemoryStore['originalNeighbors'] | undefined,
    ) {
      const hit = hits.get(key(ctx, conversation, run, id));
      if (!hit || hit.revision !== revision) return text;
      const parts = messages(text);
      const index = parts.findIndex(
        (m) => m.start <= hit.start && hit.start < m.start + m.text.length,
      );
      if (index < 0) return text;
      const leftParts = parts.slice(Math.max(0, index - 2), index);
      const rightParts = parts.slice(index + 1, index + 3);
      // A missing optional index must not hide the document that was already authorized.
      const adjacent =
        neighbors && (index < 2 || index + 2 >= parts.length)
          ? await neighbors(ctx.scope, id, revision).catch(() => [])
          : [];
      const before = adjacent
        .filter((m) => m.side === 'before')
        .flatMap((m) => messages(m.content).map((p) => p.text));
      const after = adjacent
        .filter((m) => m.side === 'after')
        .flatMap((m) => messages(m.content).map((p) => p.text));
      const left = [...before, ...leftParts.map((m) => m.text)].slice(-2);
      const right = [...rightParts.map((m) => m.text), ...after].slice(0, 2);
      const center = parts[index]!;
      const prefix = left.map((s) => Array.from(s).slice(-messageLimit).join('') + '\n').join('');
      const suffix = right
        .map((s) => '\n' + Array.from(s).slice(0, messageLimit).join(''))
        .join('');
      const remaining = budget - length(prefix) - length(suffix);
      const chars = Array.from(center.text);
      const anchor = length(center.text.slice(0, hit.start - center.start));
      const start = Math.max(
        0,
        Math.min(anchor - Math.floor(remaining / 2), chars.length - remaining),
      );
      return prefix + chars.slice(start, start + remaining).join('') + suffix;
    },
  };
}

import { assertDataScope, type DataScope } from '@hh/contracts';

/**
 * Fixed 14 framework event and cursor collections routed to `pa-events.sqlite`.
 * Every other agent-scoped collection (including extensions and third-party plugins)
 * defaults to `pa-main.sqlite`.
 */
export const EVENT_COLLECTIONS: ReadonlySet<string> = new Set([
  'events',
  'event_batches',
  'event_deliveries',
  'event_delivery_queue',
  'event_inbox',
  'event_legacy_archive',
  'event_queue',
  'event_requests',
  'event_source_progress',
  'event_storage',
  'channel_event_batches',
  'channel_checkpoints',
  'memory-event-admissions',
  'memory-event-queue',
]);

export type AgentStreamDomain = 'main' | 'events' | 'memory';
export type StorageStreamDomain = 'shared' | AgentStreamDomain;
export type RecordStreamDomain = 'shared' | 'main' | 'events';

export type StreamKey = 'shared' | `pa:${string}:${string}:${string}:${AgentStreamDomain}`;

export interface RecordScope {
  readonly tenantId: string;
  readonly accountId: string;
  readonly agentId: string;
}

export type ParsedStreamKey =
  | { readonly domain: 'shared' }
  | { readonly domain: AgentStreamDomain; readonly scope: DataScope };

const SHARED_KEY: StreamKey = 'shared';

function encodeScopePart(part: string): string {
  return encodeURIComponent(part);
}

function decodeScopePart(part: string): string {
  return decodeURIComponent(part);
}

export function sharedStreamKey(): StreamKey {
  return SHARED_KEY;
}

export function agentStreamKey(scope: DataScope, domain: AgentStreamDomain): StreamKey {
  assertDataScope(scope);
  return `pa:${encodeScopePart(scope.tenantId)}:${encodeScopePart(scope.accountId)}:${encodeScopePart(scope.agentId)}:${domain}`;
}

export function resolveRecordStreamDomain(agentId: string, collection: string): RecordStreamDomain {
  if (agentId === '') return 'shared';
  return EVENT_COLLECTIONS.has(collection) ? 'events' : 'main';
}

export function resolveRecordStreamKey(
  scope: { readonly tenantId: string; readonly accountId: string; readonly agentId?: string },
  collection: string,
): StreamKey {
  const agentId = scope.agentId ?? '';
  const domain = resolveRecordStreamDomain(agentId, collection);
  if (domain === 'shared') return SHARED_KEY;
  return agentStreamKey({ tenantId: scope.tenantId, accountId: scope.accountId, agentId }, domain);
}

export function parseStreamKey(streamKey: StreamKey): ParsedStreamKey {
  if (streamKey === SHARED_KEY) return { domain: 'shared' };
  const parts = streamKey.split(':');
  if (parts.length !== 5 || parts[0] !== 'pa') {
    throw new Error(`Invalid streamKey: ${streamKey}`);
  }
  const domain = parts[4];
  if (domain !== 'main' && domain !== 'events' && domain !== 'memory') {
    throw new Error(`Invalid streamKey domain: ${streamKey}`);
  }
  const scope: DataScope = {
    tenantId: decodeScopePart(parts[1]!),
    accountId: decodeScopePart(parts[2]!),
    agentId: decodeScopePart(parts[3]!),
  };
  assertDataScope(scope);
  return { domain, scope };
}

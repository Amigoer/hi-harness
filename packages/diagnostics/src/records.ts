import type {
  ConversationRunDetail,
  ConversationView,
  DiagnosticRange,
  MessageView,
  RunTrigger,
  TurnView,
} from '@hh/contracts';
import type { StorageTransaction } from '@hh/storage';

type Kind = 'decisions' | 'executions';
type Work = { view: TurnView; phase: string; trigger?: RunTrigger };

/** Collect the selected records once, releasing the storage transaction before compression. */
export async function collectRecords(
  tx: StorageTransaction,
  range: DiagnosticRange,
  write: (chunk: string, kind: Kind) => Promise<void>,
  includeBodies: boolean,
) {
  const counts = { decisions: 0, executions: 0 };
  const pending = { decisions: '', executions: '' };
  async function emit(kind: Kind, collection: string, id: string, value: unknown) {
    pending[kind] += JSON.stringify({ collection, id, ...(includeBodies ? { value } : {}) }) + '\n';
    counts[kind]++;
    if (pending[kind].length >= 64 * 1024) {
      await write(pending[kind], kind);
      pending[kind] = '';
    }
  }
  for (const collection of ['events', 'event_batches', 'event_deliveries'] as const) {
    for await (const { id, value } of tx.diagnosticRows(collection, range))
      await emit('decisions', collection, id, value);
  }

  const control = await tx.get('conversation-control', 'main');
  const legacy = control
    ? undefined
    : (
        await tx.get<{ messages: MessageView[]; work: Work[]; conversations: ConversationView[] }>(
          'conversation_state_v1',
          'main',
        )
      )?.value;
  if (control || legacy) {
    const from = Date.parse(range.from),
      to = Date.parse(range.to);
    const within = (time: string) => {
      const at = Date.parse(time);
      return at >= from && at <= to;
    };
    const work = legacy
      ? legacy.work.filter((w) => within(w.view.updatedAt))
      : (await tx.conversationRows<Work>({ kind: 'work', ...range })).map((row) => row.value);
    const messages = legacy
      ? legacy.messages.filter((m) => within(m.createdAt))
      : (await tx.conversationRows<MessageView>({ kind: 'messages', ...range })).map(
          (row) => row.value,
        );
    if (messages.length || work.length) {
      const ids = new Set([
        ...messages.map((m) => m.conversationId),
        ...work.map((w) => w.view.conversationId),
      ]);
      const conversations = legacy
        ? legacy.conversations.filter((c) => ids.has(c.conversationId))
        : (await tx.getMany<ConversationView>('conversation-views', [...ids])).map(
            (row) => row.value,
          );
      await emit('executions', 'conversation_state_v1', 'main', {
        conversations,
        messages,
        work: work.map(({ view, phase, trigger }) => ({ view, phase, trigger })),
      });
    }
  }

  const seen = new Set<string>();
  for (const collection of ['conversation-run-details', 'conversation-runs'] as const) {
    for await (const { id, value } of tx.diagnosticRows<ConversationRunDetail>(collection, range)) {
      if (seen.has(id)) continue;
      seen.add(id);
      // Legacy native rows also contain private request/config fields. Only export public evidence.
      const { run, session, events } = value;
      await emit('executions', 'conversation-run-details', id, { run, session, events });
      const ledger = await tx.get('conversation-executions', id);
      if (ledger) await emit('executions', 'conversation-executions', id, ledger.value);
    }
  }
  for (const kind of ['decisions', 'executions'] as const)
    if (pending[kind]) await write(pending[kind], kind);
  return counts;
}

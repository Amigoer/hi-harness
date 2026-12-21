import { useState } from 'react';
import type { ChatSnapshot, ConversationRunSummary, SidechatSummary } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';

export function ManagedSidechatRunSummary({
  events,
  run,
  runId,
  harnessIcon,
  harnessName,
  onOpenTrace,
}: {
  events: ChatSnapshot['events'] | undefined;
  run?: ConversationRunSummary | undefined;
  runId: string;
  harnessIcon?: string | undefined;
  harnessName?: string | undefined;
  onOpenTrace(): void;
}) {
  const steps: { id: string; name: string; input: string; output: string; isError: boolean }[] = [];
  const byCall = new Map<string, (typeof steps)[number]>();

  for (const row of events ?? []) {
    if (row.runId !== runId) continue;
    const ev = row.event;
    if (ev.type === 'tool_started') {
      const step = {
        id: ev.callId || `step-${steps.length + 1}`,
        name: ev.name,
        input: typeof ev.input === 'string' ? ev.input : '',
        output: '',
        isError: false,
      };
      steps.push(step);
      if (ev.callId) byCall.set(ev.callId, step);
    } else if (ev.type === 'tool_completed') {
      const existing = ev.callId ? byCall.get(ev.callId) : undefined;
      const out = typeof ev.output === 'string' ? ev.output : '';
      if (existing) {
        existing.output = out;
        existing.isError = Boolean(ev.failed);
      } else {
        steps.push({
          id: ev.callId || `step-${steps.length + 1}`,
          name: ev.name,
          input: '',
          output: out,
          isError: Boolean(ev.failed),
        });
      }
    }
  }

  const totalSteps = Math.max(run?.toolCalls ?? 0, steps.length);
  const errorCount = Math.max(run?.failedToolCalls ?? 0, steps.filter((s) => s.isError).length);
  const [expanded, setExpanded] = useState(errorCount > 0 && steps.length > 0);
  const startedMs = run?.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const endedMs = run?.endedAt ? Date.parse(run.endedAt) : Number.NaN;
  const durationSec =
    Number.isFinite(startedMs) && Number.isFinite(endedMs) && endedMs > startedMs
      ? ((endedMs - startedMs) / 1000).toFixed(1)
      : null;

  return (
    <div className="sidechat-t3-worked">
      <button
        type="button"
        className="sidechat-t3-worked-toggle"
        aria-expanded={expanded}
        onClick={() => (steps.length > 0 ? setExpanded((v) => !v) : onOpenTrace())}
      >
        {harnessIcon && (
          <img className="sidechat-t3-worked-icon" src={harnessIcon} alt={harnessName ?? ''} />
        )}
        <span>
          {run?.status === 'succeeded'
            ? t('desktop.task.completed')
            : run?.status === 'failed'
              ? t('desktop.chat.failed')
              : run?.status === 'cancelled'
                ? t('desktop.graph.cancelled')
                : run?.status === 'running'
                  ? t('desktop.chat.running')
                  : t('desktop.sidechats.executionDetails')}
          {durationSec && ` · ${durationSec}s`}
          {totalSteps > 0 && ` · ${t('desktop.sidechats.steps', { count: totalSteps })}`}
          {errorCount > 0 && ` · ${t('desktop.sidechats.errors', { count: errorCount })}`}
        </span>
        <Icon name="chevron" />
      </button>
      {expanded && steps.length > 0 && (
        <div className="sidechat-t3-worked-steps">
          {steps.slice(0, 12).map((step) => (
            <div
              key={step.id}
              className={`sidechat-t3-worked-step${step.isError ? ' is-error' : ''}`}
            >
              <span className="sidechat-t3-worked-step-name">{step.name}</span>
              {step.input && (
                <span className="sidechat-t3-worked-step-arg">
                  {step.input.replace(/\s+/g, ' ').slice(0, 90)}
                </span>
              )}
            </div>
          ))}
          <button type="button" className="sidechat-t3-worked-more" onClick={onOpenTrace}>
            {t('desktop.chat.viewTrace')} ›
          </button>
        </div>
      )}
    </div>
  );
}

export function SidechatDrilldownLinks({
  text,
  sidechats,
  onOpen,
}: {
  text: string;
  sidechats: readonly SidechatSummary[];
  onOpen(conversationId: string): Promise<ChatSnapshot | void>;
}) {
  const [openingId, setOpeningId] = useState<string | null>(null);
  if (!text || !sidechats.length) return null;
  const titleCounts = new Map<string, number>();
  for (const session of sidechats) {
    const title = session.title.trim();
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const matched = sidechats.filter((s) => {
    const title = s.title.trim();
    return (
      text.includes(s.conversationId) ||
      (title.length >= 2 && titleCounts.get(title) === 1 && text.includes(title))
    );
  });
  if (!matched.length) return null;

  return (
    <div className="message-reference-chips">
      {matched.slice(0, 4).map((s) => {
        const harness = s.sourceLabel ?? s.runtimeKind ?? '';
        return (
          <button
            key={s.conversationId}
            type="button"
            className="chat-reference-chip main-sidechat-index-chip"
            disabled={openingId === s.conversationId}
            onClick={async () => {
              setOpeningId(s.conversationId);
              try {
                await onOpen(s.conversationId);
              } finally {
                setOpeningId(null);
              }
            }}
          >
            {s.status === 'running' && (
              <span className="sidechat-status-dot is-running" aria-hidden="true" />
            )}
            <span className="chat-reference-title">{s.title}</span>
            {harness && <span className="chat-reference-source">{harness}</span>}
            {s.autoSettled && (
              <span className="chat-reference-source">{t('desktop.sidechats.settled')}</span>
            )}
            <Icon name="chevron" />
          </button>
        );
      })}
    </div>
  );
}

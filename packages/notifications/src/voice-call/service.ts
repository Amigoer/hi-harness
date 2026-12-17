import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ApplicationError,
  dataScopeKey,
  defaultVoiceCallQuietHours,
  type OutputSettings,
  type Page,
  type RequestContext,
  type RuntimeEvent,
  type VoiceCallEventCategory,
  type VoiceCallListQuery,
  type VoiceCallLocale,
  type VoiceCallProviderSelectionInput,
  type VoiceCallProviderSelectionView,
  type VoiceCallQuietHours,
  type VoiceCallRecord,
  type VoiceCallRecordState,
  type VoiceCallScheduleInput,
  type VoiceCallService,
  type VoiceCallSettings,
  type VoiceCallTriggerSource,
  type VoiceCallVerificationConfirmInput,
  type VoiceCallWatch,
  type VoiceCallWatchInput,
  type VoiceCallWatchScope,
} from '@hi-harness/contracts';
import { createLogger } from '@hi-harness/observability';
import type { StorageService, StorageTransaction } from '@hi-harness/storage';
import {
  createTwilioVoiceCallProvider,
  createVoiceCallProviderRegistry,
  createWebhookVoiceCallProvider,
  providerSecretFields,
  type VoiceCallProvider,
  type VoiceCallProviderRegistry,
} from './providers.js';
import {
  isVoiceCallQuiet,
  maskPhoneNumber,
  renderAlertSpokenText,
  renderTestSpokenText,
  renderVerificationSpokenText,
} from './templates.js';

const SETTINGS_COLLECTION = 'voice-call-settings';
const VERIFICATIONS_COLLECTION = 'voice-call-verifications';
const WATCHES_COLLECTION = 'voice-call-watches';
const REQUESTS_COLLECTION = 'voice-call-requests';
const ACTIVE_INDEX_COLLECTION = 'voice-call-active-index';
const HISTORY_INDEX_COLLECTION = 'voice-call-history-index';

const VERIFICATION_TTL_MS = 10 * 60_000;
const VERIFICATION_SENDING_LEASE_MS = 30_000;
const VERIFICATION_MAX_ATTEMPTS = 5;
const DEFAULT_VERIFICATION_COOLDOWN_MS = 60_000;
const DEFAULT_STATUS_POLL_DELAYS_MS = [15_000, 45_000, 90_000] as const;
const DEFAULT_STATUS_POLL_MAX_AGE_MS = 10 * 60_000;
const MAX_HISTORY_INDEX_IDS = 500;

const log = createLogger('notifications.voice-call');

export interface VoiceCallSecretStore {
  read(context: RequestContext, key: string): Promise<string | null>;
  write(context: RequestContext, key: string, value: string): Promise<void>;
  delete(context: RequestContext, key: string): Promise<void>;
}

export interface PendingApprovalMatch {
  runId: string;
  approvalRef: string;
  approvalId: string;
}

export interface ConditionCheckResult {
  pending: boolean;
  reason?: 'already_handled' | 'unverifiable_condition';
}

export interface VoiceCallServiceDependencies {
  storage: StorageService;
  secrets: VoiceCallSecretStore;
  schedule(
    context: RequestContext,
    key: string,
    atIso: string,
    callback: () => void | Promise<void>,
  ): void;
  cancel(context: RequestContext, key: string): void;
  getOutputSettings?(context: RequestContext): Promise<OutputSettings>;
  resolveRun?(context: RequestContext, runId: string): Promise<{ conversationId: string } | null>;
  listPendingApprovalsForConversation?(
    context: RequestContext,
    conversationId: string,
    runId?: string,
  ): Promise<readonly PendingApprovalMatch[]>;
  isConditionStillPending?(
    context: RequestContext,
    record: VoiceCallRecord & { approvalRef?: string },
  ): Promise<ConditionCheckResult>;
  onCallOutcome?(context: RequestContext, record: VoiceCallRecord): void | Promise<void>;
  registry?: VoiceCallProviderRegistry;
  providers?: readonly VoiceCallProvider[];
  fetch?: typeof fetch;
  now?: () => Date;
  verificationCooldownMs?: number;
  statusPollDelaysMs?: readonly number[];
  statusPollMaxAgeMs?: number;
  onError?: (error: unknown) => void;
}

interface StoredProviderSelection {
  id: string;
  config: Record<string, string>;
  targetFingerprint: string;
}

interface StoredVoiceCallSettings {
  enabled: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  verifiedAt: string | null;
  verifiedTrustKey: string | null;
  locale: VoiceCallLocale;
  provider: StoredProviderSelection | null;
  events: VoiceCallSettings['events'];
  quietHours: VoiceCallQuietHours;
}

interface StoredVerification {
  state: 'sending' | 'pending' | 'failed';
  verificationId: string;
  phoneNumber: string;
  trustKey: string;
  lastAttemptAt: string;
  sendingUntil?: string;
  salt?: string;
  codeHash?: string;
  expiresAt?: string;
  attemptsLeft?: number;
}

interface StoredWatch extends VoiceCallWatch {
  principalId: string;
}

interface StoredCallRecord extends VoiceCallRecord {
  principalId: string;
  approvalRef?: string;
  watchScope?: VoiceCallWatchScope;
}

interface CallIdIndex {
  ids: string[];
}

const defaultStoredSettings: StoredVoiceCallSettings = {
  enabled: false,
  phoneNumber: null,
  phoneNumberVerified: false,
  verifiedAt: null,
  verifiedTrustKey: null,
  locale: 'en',
  provider: null,
  events: {
    approvalPending: true,
    approvalDelayMinutes: 10,
    urgentAlert: true,
    taskAttention: false,
  },
  quietHours: { ...defaultVoiceCallQuietHours },
};

function isActiveState(state: VoiceCallRecordState): boolean {
  return state === 'scheduled' || state === 'dialing' || state === 'placed';
}

function hashCode(salt: string, code: string): string {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

function computeTrustKey(
  phoneNumber: string | null,
  provider: StoredProviderSelection | null,
): string | null {
  if (!phoneNumber || !provider) return null;
  return createHash('sha256')
    .update(JSON.stringify([phoneNumber, provider.id, provider.targetFingerprint]))
    .digest('hex')
    .slice(0, 32);
}

function secretStorageKey(providerId: string, targetFingerprint: string, fieldKey: string): string {
  return `${providerId}:${targetFingerprint}:${fieldKey}`;
}

function deterministicCallId(principalId: string, idempotencyKey: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([principalId, idempotencyKey]))
    .digest('hex')
    .slice(0, 32);
  return `vc_${digest}`;
}

function runWatchStorageId(principalId: string, runId: string): string {
  return `${principalId}:run:${runId}`;
}

function conversationWatchStorageId(principalId: string, conversationId: string): string {
  return `${principalId}:conv:${conversationId}`;
}

function timerKey(context: RequestContext, callId: string): string {
  return `${dataScopeKey(context.scope)}:voice-call:${callId}`;
}

function statusTimerKey(context: RequestContext, callId: string, attempt: number): string {
  return `${dataScopeKey(context.scope)}:voice-call-status:${callId}:${attempt}`;
}

function toPublicRecord(record: StoredCallRecord): VoiceCallRecord {
  const {
    principalId: _principalId,
    approvalRef: _approvalRef,
    watchScope: _watchScope,
    ...view
  } = record;
  return view;
}

function normalizeSettings(stored?: Partial<StoredVoiceCallSettings>): StoredVoiceCallSettings {
  return {
    ...defaultStoredSettings,
    ...stored,
    events: {
      ...defaultStoredSettings.events,
      ...stored?.events,
    },
    quietHours: {
      ...defaultStoredSettings.quietHours,
      ...stored?.quietHours,
    },
  };
}

function isEventEnabled(
  settings: StoredVoiceCallSettings,
  category: VoiceCallEventCategory,
): boolean {
  if (category === 'approval_pending') return settings.events.approvalPending;
  if (category === 'urgent_alert') return settings.events.urgentAlert;
  return settings.events.taskAttention;
}

function validateQuietHours(quiet: VoiceCallQuietHours): void {
  if (
    quiet.mode === 'custom' &&
    quiet.quietStart === quiet.quietEnd &&
    quiet.quietStartMinute === quiet.quietEndMinute
  ) {
    throw new ApplicationError(
      'invalid_request',
      'Custom quiet hours start and end times cannot be identical',
    );
  }
}

function isVerifiedForCurrentBoundary(settings: StoredVoiceCallSettings): boolean {
  if (!settings.phoneNumber || !settings.phoneNumberVerified || !settings.provider) return false;
  const expected = computeTrustKey(settings.phoneNumber, settings.provider);
  return Boolean(expected && settings.verifiedTrustKey === expected);
}

export interface ManagedVoiceCallService extends VoiceCallService {
  readonly registry: VoiceCallProviderRegistry;
  registerProvider(provider: VoiceCallProvider): () => void;
  onRunEvent(context: RequestContext, runId: string, event: RuntimeEvent): Promise<void>;
}

export function createVoiceCallService(
  deps: VoiceCallServiceDependencies,
): ManagedVoiceCallService {
  const now = deps.now ?? (() => new Date());
  const verificationCooldownMs = deps.verificationCooldownMs ?? DEFAULT_VERIFICATION_COOLDOWN_MS;
  const statusPollDelaysMs = deps.statusPollDelaysMs ?? DEFAULT_STATUS_POLL_DELAYS_MS;
  const statusPollMaxAgeMs = deps.statusPollMaxAgeMs ?? DEFAULT_STATUS_POLL_MAX_AGE_MS;
  const onError =
    deps.onError ??
    ((error: unknown) => {
      log.warn('voice_call_background_error', {
        errorType: error instanceof Error ? error.name : 'Unknown',
      });
    });

  const registry =
    deps.registry ??
    createVoiceCallProviderRegistry(
      deps.providers ?? [
        createTwilioVoiceCallProvider(deps.fetch),
        createWebhookVoiceCallProvider(deps.fetch),
      ],
    );

  let closed = false;
  const scheduledTimers = new Map<string, RequestContext>();
  const inFlight = new Map<string, Promise<void>>();
  const controllers = new Set<AbortController>();
  const verificationLocks = new Map<string, Promise<void>>();

  function tx<T>(context: RequestContext, fn: (t: StorageTransaction) => Promise<T>): Promise<T> {
    return deps.storage.transaction(context, fn);
  }

  async function withVerificationLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = verificationLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    verificationLocks.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (verificationLocks.get(key) === tail) {
        verificationLocks.delete(key);
      }
    }
  }

  function trackWork(key: string, work: () => Promise<void>): Promise<void> {
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = work()
      .catch(onError)
      .finally(() => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      });
    inFlight.set(key, promise);
    return promise;
  }

  function scheduleTimer(
    context: RequestContext,
    key: string,
    atIso: string,
    callback: () => Promise<void>,
  ): void {
    if (closed) return;
    deps.cancel(context, key);
    scheduledTimers.set(key, context);
    deps.schedule(context, key, atIso, () => {
      scheduledTimers.delete(key);
      if (closed) return;
      return trackWork(key, callback);
    });
  }

  function cancelTimer(context: RequestContext, key: string): void {
    scheduledTimers.delete(key);
    deps.cancel(context, key);
  }

  function getRegisteredProvider(id: string): VoiceCallProvider | undefined {
    return registry.get(id);
  }

  async function clearProviderSecrets(
    context: RequestContext,
    selection: StoredProviderSelection | null,
  ): Promise<void> {
    if (!selection) return;
    const provider = getRegisteredProvider(selection.id);
    const fields = provider ? providerSecretFields(provider) : ['authToken', 'signingSecret'];
    await Promise.all(
      fields.map((fieldKey) =>
        deps.secrets.delete(
          context,
          secretStorageKey(selection.id, selection.targetFingerprint, fieldKey),
        ),
      ),
    );
  }

  async function writeProviderSecrets(
    context: RequestContext,
    provider: VoiceCallProvider,
    targetFingerprint: string,
    secrets: Record<string, string> | undefined,
  ): Promise<void> {
    if (!secrets) return;
    const allowed = new Set(providerSecretFields(provider));
    for (const [key, value] of Object.entries(secrets)) {
      if (!allowed.has(key)) {
        throw new ApplicationError(
          'invalid_request',
          `Unknown secret field "${key}" for provider "${provider.descriptor.id}"`,
        );
      }
      if (value) {
        await deps.secrets.write(
          context,
          secretStorageKey(provider.descriptor.id, targetFingerprint, key),
          value,
        );
      }
    }
  }

  async function resolveProviderView(
    context: RequestContext,
    selection: StoredProviderSelection | null,
  ): Promise<VoiceCallProviderSelectionView | null> {
    if (!selection) return null;
    const provider = getRegisteredProvider(selection.id);
    if (!provider) {
      return {
        id: selection.id,
        config: { ...selection.config },
        configuredSecrets: {},
        supportsStatusPolling: false,
      };
    }
    const secretKeys = providerSecretFields(provider);
    const entries = await Promise.all(
      secretKeys.map(async (fieldKey) => {
        const value = await deps.secrets.read(
          context,
          secretStorageKey(selection.id, selection.targetFingerprint, fieldKey),
        );
        return [fieldKey, Boolean(value)] as const;
      }),
    );
    return {
      id: selection.id,
      config: { ...selection.config },
      configuredSecrets: Object.fromEntries(entries),
      supportsStatusPolling: provider.supportsStatusPolling
        ? provider.supportsStatusPolling(selection.config)
        : Boolean(provider.fetchStatus),
    };
  }

  async function resolveProviderRuntime(
    context: RequestContext,
    selection: StoredProviderSelection | null,
  ): Promise<{ provider: VoiceCallProvider; resolved: unknown } | null> {
    if (!selection) return null;
    const provider = getRegisteredProvider(selection.id);
    if (!provider) return null;
    const resolved = await provider.resolveCredentials(selection.config, (fieldKey) =>
      deps.secrets.read(
        context,
        secretStorageKey(selection.id, selection.targetFingerprint, fieldKey),
      ),
    );
    if (resolved === null) return null;
    return { provider, resolved };
  }

  async function readStoredSettings(context: RequestContext): Promise<StoredVoiceCallSettings> {
    const row = await tx(context, (t) =>
      t.get<StoredVoiceCallSettings>(SETTINGS_COLLECTION, context.principalId),
    );
    return normalizeSettings(row?.value);
  }

  async function toPublicSettings(
    context: RequestContext,
    stored: StoredVoiceCallSettings,
  ): Promise<VoiceCallSettings> {
    const verified = isVerifiedForCurrentBoundary(stored);
    return {
      enabled: stored.enabled && verified,
      phoneNumber: stored.phoneNumber,
      phoneNumberVerified: verified,
      verifiedAt: verified ? stored.verifiedAt : null,
      locale: stored.locale,
      provider: await resolveProviderView(context, stored.provider),
      events: stored.events,
      quietHours: stored.quietHours,
    };
  }

  async function updateIndexesInTx(
    t: StorageTransaction,
    principalId: string,
    callId: string,
    state: VoiceCallRecordState,
    touchHistory: boolean,
  ): Promise<void> {
    const activeRow = await t.get<CallIdIndex>(ACTIVE_INDEX_COLLECTION, principalId);
    const activeIds = activeRow?.value.ids ?? [];
    const hasActive = activeIds.includes(callId);
    const shouldBeActive = isActiveState(state);
    if (shouldBeActive && !hasActive) {
      await t.put<CallIdIndex>(ACTIVE_INDEX_COLLECTION, {
        id: principalId,
        expectedRevision: activeRow?.revision ?? null,
        value: { ids: [callId, ...activeIds] },
      });
    } else if (!shouldBeActive && hasActive) {
      await t.put<CallIdIndex>(ACTIVE_INDEX_COLLECTION, {
        id: principalId,
        expectedRevision: activeRow?.revision ?? null,
        value: { ids: activeIds.filter((id) => id !== callId) },
      });
    }

    if (touchHistory) {
      const historyRow = await t.get<CallIdIndex>(HISTORY_INDEX_COLLECTION, principalId);
      const historyIds = historyRow?.value.ids ?? [];
      const nextHistory = [callId, ...historyIds.filter((id) => id !== callId)].slice(
        0,
        MAX_HISTORY_INDEX_IDS,
      );
      await t.put<CallIdIndex>(HISTORY_INDEX_COLLECTION, {
        id: principalId,
        expectedRevision: historyRow?.revision ?? null,
        value: { ids: nextHistory },
      });
    }
  }

  async function loadActivePrincipalRecords(context: RequestContext): Promise<StoredCallRecord[]> {
    return tx(context, async (t) => {
      const indexRow = await t.get<CallIdIndex>(ACTIVE_INDEX_COLLECTION, context.principalId);
      if (!indexRow) {
        // Fallback for any records persisted before the active index existed.
        const recovered: StoredCallRecord[] = [];
        let cursor: string | undefined;
        for (;;) {
          const page = await t.list<StoredCallRecord>(REQUESTS_COLLECTION, {
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          for (const item of page.items) {
            if (item.value.principalId === context.principalId && isActiveState(item.value.state)) {
              recovered.push(item.value);
            }
          }
          if (!page.nextCursor) break;
          cursor = page.nextCursor;
        }
        if (recovered.length) {
          await t.put<CallIdIndex>(ACTIVE_INDEX_COLLECTION, {
            id: context.principalId,
            expectedRevision: null,
            value: { ids: recovered.map((r) => r.callId) },
          });
        }
        return recovered;
      }
      if (indexRow.value.ids.length === 0) return [];
      const rows = await t.getMany<StoredCallRecord>(REQUESTS_COLLECTION, indexRow.value.ids);
      return rows
        .map((row) => row.value)
        .filter((record) => record.principalId === context.principalId);
    });
  }

  async function cancelMatchingScheduled(
    context: RequestContext,
    predicate: (record: StoredCallRecord) => boolean,
    reason: string,
  ): Promise<void> {
    const active = await loadActivePrincipalRecords(context);
    const targets = active.filter((item) => item.state === 'scheduled' && predicate(item));
    for (const target of targets) {
      await transitionScheduledToTerminal(context, target.callId, 'cancelled', reason);
    }
  }

  async function rescheduleMatchingApprovalCalls(
    context: RequestContext,
    predicate: (record: StoredCallRecord) => boolean,
    delayMinutes: number,
  ): Promise<void> {
    const active = await loadActivePrincipalRecords(context);
    const targets = active.filter(
      (item) =>
        item.state === 'scheduled' && item.category === 'approval_pending' && predicate(item),
    );
    const currentMs = +now();
    for (const target of targets) {
      const baseMs = Date.parse(target.createdAt);
      const nextScheduledFor = new Date(
        (Number.isFinite(baseMs) ? baseMs : currentMs) + delayMinutes * 60_000,
      ).toISOString();
      const updated = await tx(context, async (t) => {
        const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, target.callId);
        if (
          !row ||
          row.value.principalId !== context.principalId ||
          row.value.state !== 'scheduled'
        ) {
          return null;
        }
        const next: StoredCallRecord = {
          ...row.value,
          scheduledFor: nextScheduledFor,
          updatedAt: now().toISOString(),
        };
        await t.put(REQUESTS_COLLECTION, {
          id: target.callId,
          expectedRevision: row.revision,
          value: next,
        });
        return next;
      });
      if (!updated) continue;
      if (Date.parse(updated.scheduledFor) <= currentMs) {
        cancelTimer(context, timerKey(context, updated.callId));
        await trackWork(timerKey(context, updated.callId), () =>
          executeCall(context, updated.callId),
        );
      } else {
        scheduleTimer(context, timerKey(context, updated.callId), updated.scheduledFor, () =>
          executeCall(context, updated.callId),
        );
      }
    }
  }

  async function transitionScheduledToTerminal(
    context: RequestContext,
    callId: string,
    state: 'cancelled' | 'skipped',
    reason: string,
  ): Promise<VoiceCallRecord | null> {
    cancelTimer(context, timerKey(context, callId));
    const updated = await tx(context, async (t) => {
      const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
      if (!row || row.value.principalId !== context.principalId) return null;
      if (row.value.state !== 'scheduled') return row.value;
      const timestamp = now().toISOString();
      const next: StoredCallRecord = {
        ...row.value,
        state,
        reason,
        updatedAt: timestamp,
        completedAt: timestamp,
      };
      await t.put(REQUESTS_COLLECTION, { id: callId, expectedRevision: row.revision, value: next });
      await updateIndexesInTx(t, context.principalId, callId, state, false);
      return next;
    });
    if (!updated) return null;
    if (updated.state === state && updated.reason === reason) {
      await notifyOutcomeSafely(context, toPublicRecord(updated));
    }
    return toPublicRecord(updated);
  }

  async function notifyOutcomeSafely(
    context: RequestContext,
    record: VoiceCallRecord,
  ): Promise<void> {
    if (!deps.onCallOutcome) return;
    try {
      await deps.onCallOutcome(context, record);
    } catch (error) {
      onError(error);
    }
  }

  function scheduleStatusPoll(
    context: RequestContext,
    callId: string,
    providerId: string,
    providerCallId: string,
    attempt: number,
  ): void {
    if (closed || attempt >= statusPollDelaysMs.length) return;
    const provider = getRegisteredProvider(providerId);
    if (!provider?.fetchStatus) return;
    const delayMs = statusPollDelaysMs[attempt]!;
    const atIso = new Date(+now() + delayMs).toISOString();
    scheduleTimer(context, statusTimerKey(context, callId, attempt), atIso, async () => {
      const settings = await readStoredSettings(context);
      const runtime = await resolveProviderRuntime(context, settings.provider);
      if (
        !runtime ||
        runtime.provider.descriptor.id !== providerId ||
        !runtime.provider.fetchStatus
      ) {
        return;
      }

      const controller = new AbortController();
      controllers.add(controller);
      let statusResult;
      try {
        statusResult = await runtime.provider.fetchStatus(
          runtime.resolved,
          providerCallId,
          controller.signal,
        );
      } finally {
        controllers.delete(controller);
      }
      if (!statusResult || statusResult.state === 'placed') {
        scheduleStatusPoll(context, callId, providerId, providerCallId, attempt + 1);
        return;
      }

      const updated = await tx(context, async (t) => {
        const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
        if (!row || row.value.principalId !== context.principalId) return null;
        if (row.value.state !== 'placed') return null;
        const timestamp = now().toISOString();
        const next: StoredCallRecord = {
          ...row.value,
          state: statusResult.state,
          updatedAt: timestamp,
          completedAt: timestamp,
          ...(statusResult.errorCode ? { errorCode: statusResult.errorCode } : {}),
          ...(statusResult.errorMessage ? { errorMessage: statusResult.errorMessage } : {}),
        };
        await t.put(REQUESTS_COLLECTION, {
          id: callId,
          expectedRevision: row.revision,
          value: next,
        });
        await updateIndexesInTx(t, context.principalId, callId, statusResult.state, false);
        return next;
      });
      if (updated) {
        await notifyOutcomeSafely(context, toPublicRecord(updated));
      }
    });
  }

  async function executeCall(context: RequestContext, callId: string): Promise<void> {
    if (closed) return;
    const settings = await readStoredSettings(context);
    const existingRow = await tx(context, (t) =>
      t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId),
    );
    if (!existingRow || existingRow.value.principalId !== context.principalId) return;
    const current = existingRow.value;
    if (current.state !== 'scheduled') return;

    const isTest = current.triggerSource === 'test';
    const boundaryVerified = isVerifiedForCurrentBoundary(settings);
    if (!isTest) {
      if (!settings.enabled) {
        await transitionScheduledToTerminal(context, callId, 'skipped', 'calls_disabled');
        return;
      }
      if (!boundaryVerified) {
        await transitionScheduledToTerminal(context, callId, 'skipped', 'phone_unverified');
        return;
      }
      if (!isEventEnabled(settings, current.category)) {
        await transitionScheduledToTerminal(context, callId, 'skipped', 'event_disabled');
        return;
      }
      const outputSettings =
        settings.quietHours.mode === 'inherit' && deps.getOutputSettings
          ? await deps.getOutputSettings(context)
          : undefined;
      if (isVoiceCallQuiet(now(), settings.quietHours, outputSettings)) {
        await transitionScheduledToTerminal(context, callId, 'skipped', 'quiet_hours');
        return;
      }
      if (deps.isConditionStillPending) {
        const verdict = await deps.isConditionStillPending(context, current);
        if (!verdict.pending) {
          const reason = verdict.reason ?? 'already_handled';
          await transitionScheduledToTerminal(
            context,
            callId,
            reason === 'unverifiable_condition' ? 'skipped' : 'cancelled',
            reason,
          );
          return;
        }
      }
    } else if (!boundaryVerified) {
      await transitionScheduledToTerminal(context, callId, 'skipped', 'phone_unverified');
      return;
    }

    const runtime = await resolveProviderRuntime(context, settings.provider);
    if (!runtime) {
      const failed = await tx(context, async (t) => {
        const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
        if (!row || row.value.state !== 'scheduled') return null;
        const timestamp = now().toISOString();
        const next: StoredCallRecord = {
          ...row.value,
          state: 'failed',
          reason: 'provider_not_configured',
          errorCode: 'provider_not_configured',
          errorMessage: 'Voice call provider credentials are not configured',
          updatedAt: timestamp,
          completedAt: timestamp,
        };
        await t.put(REQUESTS_COLLECTION, {
          id: callId,
          expectedRevision: row.revision,
          value: next,
        });
        await updateIndexesInTx(t, context.principalId, callId, 'failed', false);
        return next;
      });
      if (failed) await notifyOutcomeSafely(context, toPublicRecord(failed));
      return;
    }

    // Atomic CAS barrier before external HTTP side effect so concurrent workers or restarts never double-dial.
    const claimed = await tx(context, async (t) => {
      const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
      if (
        !row ||
        row.value.principalId !== context.principalId ||
        row.value.state !== 'scheduled'
      ) {
        return null;
      }
      const timestamp = now().toISOString();
      const dialing: StoredCallRecord = {
        ...row.value,
        state: 'dialing',
        providerId: runtime.provider.descriptor.id,
        maskedPhoneNumber: maskPhoneNumber(settings.phoneNumber!),
        attemptedAt: timestamp,
        updatedAt: timestamp,
      };
      await t.put(REQUESTS_COLLECTION, {
        id: callId,
        expectedRevision: row.revision,
        value: dialing,
      });
      await updateIndexesInTx(t, context.principalId, callId, 'dialing', false);
      return dialing;
    });
    if (!claimed) return;

    const spokenText = isTest
      ? renderTestSpokenText(settings.locale)
      : renderAlertSpokenText(claimed.category, settings.locale);

    const controller = new AbortController();
    controllers.add(controller);
    let dispatch;
    try {
      dispatch = await runtime.provider.placeCall(
        runtime.resolved,
        {
          callId: claimed.callId,
          idempotencyKey: claimed.idempotencyKey,
          toPhoneNumber: settings.phoneNumber!,
          kind: isTest ? 'test' : 'alert',
          category: claimed.category,
          locale: settings.locale,
          spokenText,
        },
        controller.signal,
      );
    } catch (error) {
      dispatch = {
        state: 'unknown_outcome' as const,
        errorCode: 'dispatch_exception',
        errorMessage:
          error instanceof Error ? error.message.slice(0, 200) : 'Voice dispatch failed',
      };
    } finally {
      controllers.delete(controller);
    }

    const finalRecord = await tx(context, async (t) => {
      const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
      if (!row || row.value.principalId !== context.principalId) return null;
      const timestamp = now().toISOString();
      const next: StoredCallRecord = {
        ...row.value,
        state: dispatch.state,
        updatedAt: timestamp,
        ...(dispatch.state !== 'placed' ? { completedAt: timestamp } : {}),
        ...(dispatch.providerCallId ? { providerCallId: dispatch.providerCallId } : {}),
        ...(dispatch.errorCode ? { errorCode: dispatch.errorCode } : {}),
        ...(dispatch.errorMessage ? { errorMessage: dispatch.errorMessage } : {}),
        ...(dispatch.state === 'failed' ? { reason: 'provider_error' } : {}),
        ...(dispatch.state === 'unknown_outcome' ? { reason: 'dispatch_unknown' } : {}),
      };
      await t.put(REQUESTS_COLLECTION, { id: callId, expectedRevision: row.revision, value: next });
      await updateIndexesInTx(t, context.principalId, callId, dispatch.state, false);
      return next;
    });

    if (finalRecord) {
      await notifyOutcomeSafely(context, toPublicRecord(finalRecord));
      if (finalRecord.state === 'placed' && finalRecord.providerCallId) {
        const supportsPolling = runtime.provider.supportsStatusPolling
          ? runtime.provider.supportsStatusPolling(settings.provider!.config)
          : Boolean(runtime.provider.fetchStatus);
        if (supportsPolling) {
          scheduleStatusPoll(
            context,
            finalRecord.callId,
            runtime.provider.descriptor.id,
            finalRecord.providerCallId,
            0,
          );
        }
      }
    }
  }

  function buildStoredProviderSelection(
    input: VoiceCallProviderSelectionInput | null,
  ): { provider: VoiceCallProvider; selection: StoredProviderSelection } | null {
    if (!input) return null;
    const provider = getRegisteredProvider(input.id);
    if (!provider) {
      throw new ApplicationError(
        'invalid_request',
        `Unsupported voice call provider "${input.id}"`,
      );
    }
    const config = provider.validateConfig(input.config ?? {});
    const targetFingerprint = provider.targetFingerprint(config);
    return {
      provider,
      selection: {
        id: provider.descriptor.id,
        config,
        targetFingerprint,
      },
    };
  }

  async function scheduleCallInternal(
    context: RequestContext,
    input: VoiceCallScheduleInput & {
      triggerSource?: VoiceCallTriggerSource;
      approvalRef?: string;
      watchScope?: VoiceCallWatchScope;
    },
  ): Promise<VoiceCallRecord> {
    const settings = await readStoredSettings(context);
    const triggerSource = input.triggerSource ?? 'agent_request';
    if (triggerSource !== 'test') {
      if (!settings.enabled) {
        throw new ApplicationError('forbidden', 'Phone call notifications are disabled');
      }
      if (!isVerifiedForCurrentBoundary(settings)) {
        throw new ApplicationError(
          'invalid_request',
          'Verify your phone number before scheduling phone call notifications',
        );
      }
      if (!isEventEnabled(settings, input.category)) {
        throw new ApplicationError(
          'forbidden',
          `Phone calls are not enabled for category "${input.category}"`,
        );
      }
    }

    const delayMinutes =
      input.delayMinutes ??
      (input.category === 'approval_pending' ? settings.events.approvalDelayMinutes : 0);

    const idempotencyKey =
      input.dedupeKey ??
      (input.category === 'approval_pending' &&
      input.conversationId &&
      input.runId &&
      input.approvalId
        ? `approval:${input.conversationId}:${input.runId}:${input.approvalId}`
        : input.itemRef
          ? `${input.category}:${input.itemRef.type}:${input.itemRef.id}`
          : `${input.category}:${input.conversationId ?? 'global'}:${input.runId ?? randomUUID()}`);

    const callId = deterministicCallId(context.principalId, idempotencyKey);
    const createdMs = +now();
    const createdAt = new Date(createdMs).toISOString();
    const scheduledFor = new Date(createdMs + delayMinutes * 60_000).toISOString();

    const { record, shouldArm } = await tx(context, async (t) => {
      const existing = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
      if (existing) {
        // Re-activate a previously cancelled escalation (which was never dialed) or reschedule an active scheduled one.
        if (existing.value.state === 'cancelled') {
          const reopened: StoredCallRecord = {
            callId,
            principalId: context.principalId,
            idempotencyKey,
            category: input.category,
            triggerSource,
            state: 'scheduled',
            ...(input.conversationId ? { conversationId: input.conversationId } : {}),
            ...(input.runId ? { runId: input.runId } : {}),
            ...(input.approvalId ? { approvalId: input.approvalId } : {}),
            ...(input.approvalRef ? { approvalRef: input.approvalRef } : {}),
            ...(input.watchScope ? { watchScope: input.watchScope } : {}),
            ...(input.itemRef ? { itemRef: input.itemRef } : {}),
            scheduledFor,
            createdAt,
            updatedAt: createdAt,
            ...(settings.phoneNumber
              ? { maskedPhoneNumber: maskPhoneNumber(settings.phoneNumber) }
              : {}),
          };
          await t.put(REQUESTS_COLLECTION, {
            id: callId,
            expectedRevision: existing.revision,
            value: reopened,
          });
          await updateIndexesInTx(t, context.principalId, callId, 'scheduled', true);
          return { record: reopened, shouldArm: true };
        }
        if (existing.value.state === 'scheduled' && existing.value.scheduledFor !== scheduledFor) {
          const rescheduled: StoredCallRecord = {
            ...existing.value,
            triggerSource,
            ...(input.watchScope ? { watchScope: input.watchScope } : {}),
            scheduledFor,
            updatedAt: createdAt,
          };
          await t.put(REQUESTS_COLLECTION, {
            id: callId,
            expectedRevision: existing.revision,
            value: rescheduled,
          });
          return { record: rescheduled, shouldArm: true };
        }
        return { record: existing.value, shouldArm: false };
      }

      const value: StoredCallRecord = {
        callId,
        principalId: context.principalId,
        idempotencyKey,
        category: input.category,
        triggerSource,
        state: 'scheduled',
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        ...(input.runId ? { runId: input.runId } : {}),
        ...(input.approvalId ? { approvalId: input.approvalId } : {}),
        ...(input.approvalRef ? { approvalRef: input.approvalRef } : {}),
        ...(input.watchScope ? { watchScope: input.watchScope } : {}),
        ...(input.itemRef ? { itemRef: input.itemRef } : {}),
        scheduledFor,
        createdAt,
        updatedAt: createdAt,
        ...(settings.phoneNumber
          ? { maskedPhoneNumber: maskPhoneNumber(settings.phoneNumber) }
          : {}),
      };
      await t.put(REQUESTS_COLLECTION, { id: callId, expectedRevision: null, value });
      await updateIndexesInTx(t, context.principalId, callId, 'scheduled', true);
      return { record: value, shouldArm: true };
    });

    if (shouldArm) {
      if (Date.parse(record.scheduledFor) <= +now()) {
        cancelTimer(context, timerKey(context, callId));
        await trackWork(timerKey(context, callId), () => executeCall(context, callId));
        const latest = await tx(context, (t) =>
          t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId),
        );
        return toPublicRecord(latest?.value ?? record);
      }
      scheduleTimer(context, timerKey(context, callId), record.scheduledFor, () =>
        executeCall(context, callId),
      );
    }

    return toPublicRecord(record);
  }

  const service: ManagedVoiceCallService = {
    registry,
    registerProvider(provider) {
      return registry.register(provider);
    },
    listProviders() {
      return registry.list();
    },

    async settings(context, update) {
      if (!update) {
        const stored = await readStoredSettings(context);
        return toPublicSettings(context, stored);
      }

      const previous = await readStoredSettings(context);
      let nextProviderSelection = previous.provider;
      let providerChanged = false;
      let validatedProvider: VoiceCallProvider | null = null;

      if (update.provider !== undefined) {
        const built = buildStoredProviderSelection(update.provider);
        nextProviderSelection = built?.selection ?? null;
        validatedProvider = built?.provider ?? null;
        providerChanged =
          previous.provider?.id !== nextProviderSelection?.id ||
          previous.provider?.targetFingerprint !== nextProviderSelection?.targetFingerprint;

        if (providerChanged) {
          await clearProviderSecrets(context, previous.provider);
        }
        if (built && update.provider?.secrets) {
          await writeProviderSecrets(
            context,
            built.provider,
            built.selection.targetFingerprint,
            update.provider.secrets,
          );
        }
      }

      const nextPhone =
        update.phoneNumber !== undefined ? update.phoneNumber : previous.phoneNumber;
      const phoneChanged =
        update.phoneNumber !== undefined && update.phoneNumber !== previous.phoneNumber;
      const previousTrustKey = computeTrustKey(previous.phoneNumber, previous.provider);
      const nextTrustKey = computeTrustKey(nextPhone, nextProviderSelection);
      const trustBoundaryChanged =
        phoneChanged || providerChanged || previousTrustKey !== nextTrustKey;

      const nextVerified =
        !trustBoundaryChanged && Boolean(nextTrustKey) && isVerifiedForCurrentBoundary(previous);
      const nextVerifiedAt = nextVerified ? previous.verifiedAt : null;
      const nextVerifiedTrustKey = nextVerified ? nextTrustKey : null;

      const nextQuietHours: VoiceCallQuietHours = {
        mode: update.quietHours?.mode ?? previous.quietHours.mode,
        quietStart: update.quietHours?.quietStart ?? previous.quietHours.quietStart,
        quietStartMinute:
          update.quietHours?.quietStartMinute ?? previous.quietHours.quietStartMinute,
        quietEnd: update.quietHours?.quietEnd ?? previous.quietHours.quietEnd,
        quietEndMinute: update.quietHours?.quietEndMinute ?? previous.quietHours.quietEndMinute,
      };
      validateQuietHours(nextQuietHours);

      const nextEvents: VoiceCallSettings['events'] = {
        approvalPending: update.events?.approvalPending ?? previous.events.approvalPending,
        approvalDelayMinutes:
          update.events?.approvalDelayMinutes ?? previous.events.approvalDelayMinutes,
        urgentAlert: update.events?.urgentAlert ?? previous.events.urgentAlert,
        taskAttention: update.events?.taskAttention ?? previous.events.taskAttention,
      };

      let nextEnabled = update.enabled !== undefined ? update.enabled : previous.enabled;
      if (!nextPhone || !nextVerified || !nextProviderSelection) {
        if (update.enabled === true) {
          throw new ApplicationError(
            'invalid_request',
            !nextPhone
              ? 'Enter and verify a phone number before enabling phone calls'
              : !nextProviderSelection
                ? 'Configure a voice call provider before enabling phone calls'
                : 'Verify your phone number for the current voice provider before enabling phone calls',
          );
        }
        nextEnabled = false;
      }

      if (nextEnabled) {
        const resolved = await resolveProviderRuntime(context, nextProviderSelection);
        if (!resolved) {
          throw new ApplicationError(
            'invalid_request',
            'Voice call provider credentials are incomplete',
          );
        }
      } else if (validatedProvider && update.provider?.secrets) {
        // Provider secrets already saved under the scoped destination fingerprint above.
      }

      const stored = await tx(context, async (t) => {
        const row = await t.get<StoredVoiceCallSettings>(SETTINGS_COLLECTION, context.principalId);
        const value: StoredVoiceCallSettings = {
          enabled: nextEnabled,
          phoneNumber: nextPhone,
          phoneNumberVerified: nextVerified,
          verifiedAt: nextVerifiedAt,
          verifiedTrustKey: nextVerifiedTrustKey,
          locale: update.locale ?? previous.locale,
          provider: nextProviderSelection,
          events: nextEvents,
          quietHours: nextQuietHours,
        };
        await t.put(SETTINGS_COLLECTION, {
          id: context.principalId,
          expectedRevision: row?.revision ?? null,
          value,
        });
        if (trustBoundaryChanged || !nextPhone) {
          await t.delete(VERIFICATIONS_COLLECTION, context.principalId);
        }
        return value;
      });

      if (!stored.enabled) {
        await cancelMatchingScheduled(context, () => true, 'settings_disabled');
      } else if (
        update.events?.approvalDelayMinutes !== undefined &&
        update.events.approvalDelayMinutes !== previous.events.approvalDelayMinutes
      ) {
        await rescheduleMatchingApprovalCalls(
          context,
          (record) => record.triggerSource === 'policy',
          stored.events.approvalDelayMinutes,
        );
      }

      return toPublicSettings(context, stored);
    },

    async startVerification(context) {
      const lockKey = `${dataScopeKey(context.scope)}:${context.principalId}`;
      return withVerificationLock(lockKey, async () => {
        const settings = await readStoredSettings(context);
        if (!settings.phoneNumber) {
          throw new ApplicationError('invalid_request', 'Save a phone number before verifying it');
        }
        const trustKey = computeTrustKey(settings.phoneNumber, settings.provider);
        const runtime = await resolveProviderRuntime(context, settings.provider);
        if (!runtime || !trustKey) {
          throw new ApplicationError(
            'invalid_request',
            'Configure a voice call provider and credentials before verifying your phone number',
          );
        }

        const currentTime = now();
        const currentIso = currentTime.toISOString();
        const verificationId = `vv_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

        // Atomic CAS reservation BEFORE placing the external HTTP call prevents concurrent rate-limit bypass.
        let reserved;
        try {
          reserved = await tx(context, async (t) => {
            const existing = await t.get<StoredVerification>(
              VERIFICATIONS_COLLECTION,
              context.principalId,
            );
            if (existing) {
              if (
                existing.value.state === 'sending' &&
                existing.value.sendingUntil &&
                Date.parse(existing.value.sendingUntil) > +currentTime
              ) {
                throw new ApplicationError(
                  'rate_limited',
                  'A verification call is already in progress. Please wait before trying again.',
                );
              }
              if (
                +currentTime - Date.parse(existing.value.lastAttemptAt) <
                verificationCooldownMs
              ) {
                throw new ApplicationError(
                  'rate_limited',
                  'Please wait before requesting another verification call',
                );
              }
            }
            const reservation: StoredVerification = {
              state: 'sending',
              verificationId,
              phoneNumber: settings.phoneNumber!,
              trustKey,
              lastAttemptAt: currentIso,
              sendingUntil: new Date(+currentTime + VERIFICATION_SENDING_LEASE_MS).toISOString(),
            };
            return t.put(VERIFICATIONS_COLLECTION, {
              id: context.principalId,
              expectedRevision: existing?.revision ?? null,
              value: reservation,
            });
          });
        } catch (error) {
          if (error instanceof ApplicationError && error.code === 'conflict') {
            throw new ApplicationError(
              'rate_limited',
              'A verification call is already in progress. Please wait before trying again.',
            );
          }
          throw error;
        }

        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const salt = randomBytes(16).toString('hex');
        const spokenText = renderVerificationSpokenText(code, settings.locale);

        const controller = new AbortController();
        controllers.add(controller);
        let dispatch;
        try {
          dispatch = await runtime.provider.placeCall(
            runtime.resolved,
            {
              callId: verificationId,
              idempotencyKey: `verify:${verificationId}`,
              toPhoneNumber: settings.phoneNumber,
              kind: 'verification',
              category: 'verification',
              locale: settings.locale,
              spokenText,
            },
            controller.signal,
          );
        } catch (error) {
          dispatch = {
            state: 'failed' as const,
            errorMessage:
              error instanceof Error ? error.message.slice(0, 200) : 'Verification call failed',
          };
        } finally {
          controllers.delete(controller);
        }

        if (dispatch.state !== 'placed') {
          await tx(context, async (t) => {
            const row = await t.get<StoredVerification>(
              VERIFICATIONS_COLLECTION,
              context.principalId,
            );
            if (!row || row.value.verificationId !== verificationId) return;
            await t.put(VERIFICATIONS_COLLECTION, {
              id: context.principalId,
              expectedRevision: row.revision,
              value: {
                state: 'failed',
                verificationId,
                phoneNumber: settings.phoneNumber!,
                trustKey,
                lastAttemptAt: currentIso,
              },
            });
          });
          throw new ApplicationError(
            'unavailable',
            dispatch.errorMessage ?? 'Unable to place verification call',
          );
        }

        const expiresAt = new Date(+now() + VERIFICATION_TTL_MS).toISOString();
        await tx(context, async (t) => {
          const row = await t.get<StoredVerification>(
            VERIFICATIONS_COLLECTION,
            context.principalId,
          );
          if (!row || row.value.verificationId !== verificationId) return;
          await t.put(VERIFICATIONS_COLLECTION, {
            id: context.principalId,
            expectedRevision: row.revision ?? reserved.revision,
            value: {
              state: 'pending',
              verificationId,
              phoneNumber: settings.phoneNumber!,
              trustKey,
              lastAttemptAt: currentIso,
              salt,
              codeHash: hashCode(salt, code),
              expiresAt,
              attemptsLeft: VERIFICATION_MAX_ATTEMPTS,
            },
          });
        });

        return {
          verificationId,
          expiresAt,
          maskedPhoneNumber: maskPhoneNumber(settings.phoneNumber),
          ...(dispatch.providerCallId ? { providerCallId: dispatch.providerCallId } : {}),
        };
      });
    },

    async confirmVerification(context, input: VoiceCallVerificationConfirmInput) {
      const settings = await readStoredSettings(context);
      const currentTrustKey = computeTrustKey(settings.phoneNumber, settings.provider);
      const verification = await tx(context, (t) =>
        t.get<StoredVerification>(VERIFICATIONS_COLLECTION, context.principalId),
      );
      if (
        !verification ||
        verification.value.state !== 'pending' ||
        !verification.value.codeHash ||
        !verification.value.salt ||
        !verification.value.expiresAt
      ) {
        throw new ApplicationError(
          'invalid_request',
          'No active phone verification found. Request a new verification call.',
        );
      }
      if (!currentTrustKey || verification.value.trustKey !== currentTrustKey) {
        await tx(context, (t) => t.delete(VERIFICATIONS_COLLECTION, context.principalId));
        throw new ApplicationError(
          'invalid_request',
          'Phone number or voice provider changed after verification started. Request a new verification call.',
        );
      }
      if (Date.parse(verification.value.expiresAt) <= +now()) {
        await tx(context, (t) => t.delete(VERIFICATIONS_COLLECTION, context.principalId));
        throw new ApplicationError(
          'invalid_request',
          'Verification code expired. Request a new verification call.',
        );
      }

      const expected = Buffer.from(verification.value.codeHash, 'hex');
      const actual = Buffer.from(hashCode(verification.value.salt, input.code), 'hex');
      const matched = expected.length === actual.length && timingSafeEqual(expected, actual);
      if (!matched) {
        const remaining = (verification.value.attemptsLeft ?? 1) - 1;
        await tx(context, async (t) => {
          if (remaining <= 0) {
            await t.delete(VERIFICATIONS_COLLECTION, context.principalId);
          } else {
            await t.put(VERIFICATIONS_COLLECTION, {
              id: context.principalId,
              expectedRevision: verification.revision,
              value: { ...verification.value, attemptsLeft: remaining },
            });
          }
        });
        throw new ApplicationError(
          'invalid_request',
          remaining <= 0
            ? 'Too many incorrect verification attempts. Request a new verification call.'
            : 'Invalid verification code',
        );
      }

      const verifiedAt = now().toISOString();
      const updated = await tx(context, async (t) => {
        const row = await t.get<StoredVoiceCallSettings>(SETTINGS_COLLECTION, context.principalId);
        const current = normalizeSettings(row?.value);
        if (
          computeTrustKey(current.phoneNumber, current.provider) !== verification.value.trustKey
        ) {
          throw new ApplicationError(
            'invalid_request',
            'Phone number or voice provider changed during verification. Request a new verification call.',
          );
        }
        const next: StoredVoiceCallSettings = {
          ...current,
          phoneNumberVerified: true,
          verifiedAt,
          verifiedTrustKey: verification.value.trustKey,
        };
        await t.put(SETTINGS_COLLECTION, {
          id: context.principalId,
          expectedRevision: row?.revision ?? null,
          value: next,
        });
        await t.delete(VERIFICATIONS_COLLECTION, context.principalId);
        return next;
      });
      return toPublicSettings(context, updated);
    },

    async sendTestCall(context) {
      const settings = await readStoredSettings(context);
      if (!isVerifiedForCurrentBoundary(settings)) {
        throw new ApplicationError(
          'invalid_request',
          'Verify your phone number for the current voice provider before sending a test call',
        );
      }
      const runtime = await resolveProviderRuntime(context, settings.provider);
      if (!runtime) {
        throw new ApplicationError(
          'invalid_request',
          'Configure a voice call provider and credentials before sending a test call',
        );
      }
      return scheduleCallInternal(context, {
        category: 'urgent_alert',
        delayMinutes: 0,
        dedupeKey: `test:${randomUUID()}`,
        triggerSource: 'test',
      });
    },

    async scheduleCall(context, input) {
      return scheduleCallInternal(context, input);
    },

    async setWatch(context, input: VoiceCallWatchInput) {
      const settings = await readStoredSettings(context);
      if (!settings.enabled) {
        throw new ApplicationError('forbidden', 'Phone call notifications are disabled');
      }
      if (!isVerifiedForCurrentBoundary(settings)) {
        throw new ApplicationError(
          'invalid_request',
          'Verify your phone number before setting a phone call escalation rule',
        );
      }
      if (!settings.events.approvalPending) {
        throw new ApplicationError(
          'forbidden',
          'Phone calls for pending approvals are disabled in settings',
        );
      }

      const scope: VoiceCallWatchScope = input.scope ?? 'run';
      if (scope === 'run' && !input.runId) {
        throw new ApplicationError(
          'invalid_request',
          'runId is required for a task/run-scoped approval watch',
        );
      }

      const id =
        scope === 'run'
          ? runWatchStorageId(context.principalId, input.runId!)
          : conversationWatchStorageId(context.principalId, input.conversationId);
      const timestamp = now().toISOString();
      const stored = await tx(context, async (t) => {
        const row = await t.get<StoredWatch>(WATCHES_COLLECTION, id);
        const value: StoredWatch = {
          watchId: row?.value.watchId ?? `vw_${randomUUID().replaceAll('-', '').slice(0, 20)}`,
          principalId: context.principalId,
          conversationId: input.conversationId,
          scope,
          ...(scope === 'run' && input.runId ? { runId: input.runId } : {}),
          category: 'approval_pending',
          delayMinutes: input.delayMinutes,
          createdAt: row?.value.createdAt ?? timestamp,
          updatedAt: timestamp,
        };
        await t.put(WATCHES_COLLECTION, {
          id,
          expectedRevision: row?.revision ?? null,
          value,
        });
        return value;
      });

      // Reschedule any already-scheduled approval escalations covered by this watch.
      await rescheduleMatchingApprovalCalls(
        context,
        (record) =>
          scope === 'run'
            ? record.runId === input.runId
            : record.conversationId === input.conversationId && record.watchScope !== 'run',
        input.delayMinutes,
      );

      // If an approval is already waiting in this conversation/run, schedule (or reopen if cancelled) its escalation.
      if (deps.listPendingApprovalsForConversation) {
        const pending = await deps.listPendingApprovalsForConversation(
          context,
          input.conversationId,
          scope === 'run' ? input.runId : undefined,
        );
        for (const approval of pending) {
          if (scope === 'run' && approval.runId !== input.runId) continue;
          await scheduleCallInternal(context, {
            category: 'approval_pending',
            delayMinutes: input.delayMinutes,
            conversationId: input.conversationId,
            runId: approval.runId,
            approvalId: approval.approvalId,
            approvalRef: approval.approvalRef,
            watchScope: scope,
            dedupeKey: `approval:${input.conversationId}:${approval.runId}:${approval.approvalRef}`,
            triggerSource: 'agent_request',
          });
        }
      }

      const { principalId: _principalId, ...view } = stored;
      return view;
    },

    async cancelWatch(context, conversationId, options) {
      const scope = options?.scope;
      await tx(context, async (t) => {
        if (!scope || scope === 'conversation') {
          await t.delete(
            WATCHES_COLLECTION,
            conversationWatchStorageId(context.principalId, conversationId),
          );
        }
        if ((!scope || scope === 'run') && options?.runId) {
          await t.delete(WATCHES_COLLECTION, runWatchStorageId(context.principalId, options.runId));
        }
      });
      await cancelMatchingScheduled(
        context,
        (record) =>
          record.category === 'approval_pending' &&
          (scope === 'run' && options?.runId
            ? record.runId === options.runId
            : record.conversationId === conversationId),
        'user_cancelled',
      );
    },

    async cancelCall(context, callId, reason = 'user_cancelled') {
      const updated = await transitionScheduledToTerminal(context, callId, 'cancelled', reason);
      if (!updated) throw new ApplicationError('not_found', 'Voice call record not found');
      return updated;
    },

    async listCalls(context, query?: VoiceCallListQuery): Promise<Page<VoiceCallRecord>> {
      const limit = Math.min(Math.max(query?.limit ?? 20, 1), 100);
      const offset = query?.cursor ? Math.max(0, Number.parseInt(query.cursor, 10) || 0) : 0;

      if (query?.state === 'active') {
        const active = (await loadActivePrincipalRecords(context))
          .filter((item) => !query.conversationId || item.conversationId === query.conversationId)
          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
        const slice = active.slice(offset, offset + limit).map(toPublicRecord);
        const nextOffset = offset + slice.length;
        return {
          items: slice,
          ...(nextOffset < active.length ? { nextCursor: String(nextOffset) } : {}),
        };
      }

      const historyIds = await tx(context, async (t) => {
        const indexRow = await t.get<CallIdIndex>(HISTORY_INDEX_COLLECTION, context.principalId);
        return indexRow?.value.ids ?? [];
      });

      if (historyIds.length === 0) {
        return { items: [] };
      }

      if (!query?.state && !query?.conversationId) {
        const pageIds = historyIds.slice(offset, offset + limit);
        const rows = await tx(context, (t) =>
          t.getMany<StoredCallRecord>(REQUESTS_COLLECTION, pageIds),
        );
        const items = rows
          .map((row) => row.value)
          .filter((record) => record.principalId === context.principalId)
          .map(toPublicRecord);
        const nextOffset = offset + pageIds.length;
        return {
          items,
          ...(nextOffset < historyIds.length ? { nextCursor: String(nextOffset) } : {}),
        };
      }

      // Bounded batched scan over newest-first history index for filtered queries.
      const matched: VoiceCallRecord[] = [];
      let idx = offset;
      const batchSize = Math.max(limit * 2, 20);
      while (idx < historyIds.length && matched.length < limit) {
        const batchIds = historyIds.slice(idx, idx + batchSize);
        const rows = await tx(context, (t) =>
          t.getMany<StoredCallRecord>(REQUESTS_COLLECTION, batchIds),
        );
        const byId = new Map(rows.map((row) => [row.value.callId, row.value]));
        for (let i = 0; i < batchIds.length && matched.length < limit; i++) {
          idx++;
          const record = byId.get(batchIds[i]!);
          if (!record || record.principalId !== context.principalId) continue;
          if (query.conversationId && record.conversationId !== query.conversationId) continue;
          if (query.state && record.state !== query.state) continue;
          matched.push(toPublicRecord(record));
        }
      }

      return {
        items: matched,
        ...(idx < historyIds.length ? { nextCursor: String(idx) } : {}),
      };
    },

    async getCall(context, callId) {
      const row = await tx(context, (t) => t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId));
      if (!row || row.value.principalId !== context.principalId) {
        throw new ApplicationError('not_found', 'Voice call record not found');
      }
      return toPublicRecord(row.value);
    },

    async onRunEvent(context, runId, event) {
      if (closed) return;
      if (event.type === 'approval_required') {
        const settings = await readStoredSettings(context);
        if (
          !settings.enabled ||
          !isVerifiedForCurrentBoundary(settings) ||
          !settings.events.approvalPending
        ) {
          return;
        }
        const resolved = deps.resolveRun ? await deps.resolveRun(context, runId) : null;
        if (!resolved) return;

        const [runWatch, convWatch] = await tx(context, (t) =>
          Promise.all([
            t.get<StoredWatch>(WATCHES_COLLECTION, runWatchStorageId(context.principalId, runId)),
            t.get<StoredWatch>(
              WATCHES_COLLECTION,
              conversationWatchStorageId(context.principalId, resolved.conversationId),
            ),
          ]),
        );
        const watch = runWatch?.value ?? convWatch?.value;
        const delayMinutes = watch?.delayMinutes ?? settings.events.approvalDelayMinutes;
        await scheduleCallInternal(context, {
          category: 'approval_pending',
          delayMinutes,
          conversationId: resolved.conversationId,
          runId,
          approvalId: event.request.id,
          approvalRef: event.approvalRef,
          ...(watch ? { watchScope: watch.scope } : {}),
          dedupeKey: `approval:${resolved.conversationId}:${runId}:${event.approvalRef}`,
          triggerSource: watch ? 'agent_request' : 'policy',
        });
        return;
      }

      if (event.type === 'approval_resolved') {
        await cancelMatchingScheduled(
          context,
          (record) =>
            record.runId === runId &&
            (record.approvalRef === event.approvalRef || record.approvalId === event.approvalRef),
          'already_handled',
        );
        return;
      }

      if (event.type === 'terminal') {
        // Expire any run-scoped watch automatically when the task/run finishes.
        await tx(context, (t) =>
          t.delete(WATCHES_COLLECTION, runWatchStorageId(context.principalId, runId)),
        );
        await cancelMatchingScheduled(
          context,
          (record) => record.runId === runId && record.category === 'approval_pending',
          'already_handled',
        );
      }
    },

    async resume(context) {
      if (closed) return;
      const active = await loadActivePrincipalRecords(context);
      const currentTime = +now();
      for (const record of active) {
        if (record.state === 'dialing') {
          // A call in dialing state across a restart has an unknown external outcome; never redial.
          const updated = await tx(context, async (t) => {
            const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, record.callId);
            if (!row || row.value.state !== 'dialing') return null;
            const timestamp = now().toISOString();
            const next: StoredCallRecord = {
              ...row.value,
              state: 'unknown_outcome',
              reason: 'unknown_after_restart',
              updatedAt: timestamp,
              completedAt: timestamp,
            };
            await t.put(REQUESTS_COLLECTION, {
              id: record.callId,
              expectedRevision: row.revision,
              value: next,
            });
            await updateIndexesInTx(
              t,
              context.principalId,
              record.callId,
              'unknown_outcome',
              false,
            );
            return next;
          });
          if (updated) await notifyOutcomeSafely(context, toPublicRecord(updated));
          continue;
        }
        if (record.state === 'scheduled') {
          if (Date.parse(record.scheduledFor) <= currentTime) {
            void trackWork(timerKey(context, record.callId), () =>
              executeCall(context, record.callId),
            );
          } else {
            scheduleTimer(context, timerKey(context, record.callId), record.scheduledFor, () =>
              executeCall(context, record.callId),
            );
          }
          continue;
        }
        if (record.state === 'placed' && record.providerId && record.providerCallId) {
          const placedAt = Date.parse(record.attemptedAt ?? record.updatedAt);
          if (Number.isFinite(placedAt) && currentTime - placedAt <= statusPollMaxAgeMs) {
            scheduleStatusPoll(context, record.callId, record.providerId, record.providerCallId, 0);
          }
        }
      }
    },

    isIdle: () => inFlight.size === 0,

    async close() {
      closed = true;
      for (const [key, context] of scheduledTimers) {
        deps.cancel(context, key);
      }
      scheduledTimers.clear();
      for (const controller of controllers) controller.abort();
      await Promise.allSettled([...inFlight.values()]);
    },
  };

  return service;
}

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
  type VoiceCallProviderInput,
  type VoiceCallProviderKind,
  type VoiceCallProviderView,
  type VoiceCallQuietHours,
  type VoiceCallRecord,
  type VoiceCallScheduleInput,
  type VoiceCallService,
  type VoiceCallSettings,
  type VoiceCallTriggerSource,
  type VoiceCallVerificationConfirmInput,
  type VoiceCallWatch,
  type VoiceCallWatchInput,
} from '@hi-harness/contracts';
import { createLogger } from '@hi-harness/observability';
import type { StorageService, StorageTransaction } from '@hi-harness/storage';
import {
  createTwilioVoiceCallProvider,
  createWebhookVoiceCallProvider,
  type ResolvedVoiceCallProviderConfig,
  type VoiceCallProvider,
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

const SECRET_TWILIO_AUTH_TOKEN = 'twilio_auth_token';
const SECRET_WEBHOOK_AUTH_TOKEN = 'webhook_auth_token';
const SECRET_WEBHOOK_SIGNING_SECRET = 'webhook_signing_secret';

const VERIFICATION_TTL_MS = 10 * 60_000;
const VERIFICATION_MAX_ATTEMPTS = 5;
const DEFAULT_VERIFICATION_COOLDOWN_MS = 60_000;
const DEFAULT_STATUS_POLL_DELAYS_MS = [15_000, 45_000, 90_000] as const;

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
  ): Promise<readonly PendingApprovalMatch[]>;
  isConditionStillPending?(
    context: RequestContext,
    record: VoiceCallRecord & { approvalRef?: string },
  ): Promise<boolean>;
  onCallOutcome?(context: RequestContext, record: VoiceCallRecord): void | Promise<void>;
  providers?: Partial<Record<VoiceCallProviderKind, VoiceCallProvider>>;
  fetch?: typeof fetch;
  now?: () => Date;
  verificationCooldownMs?: number;
  statusPollDelaysMs?: readonly number[];
  onError?: (error: unknown) => void;
}

type StoredProviderConfig =
  | {
      kind: 'twilio';
      accountSid: string;
      fromNumber: string;
      baseUrl?: string;
    }
  | {
      kind: 'webhook';
      endpointUrl: string;
    };

interface StoredVoiceCallSettings {
  enabled: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  verifiedAt: string | null;
  locale: VoiceCallLocale;
  provider: StoredProviderConfig | null;
  events: VoiceCallSettings['events'];
  quietHours: VoiceCallQuietHours;
}

interface StoredVerification {
  verificationId: string;
  phoneNumber: string;
  salt: string;
  codeHash: string;
  createdAt: string;
  expiresAt: string;
  attemptsLeft: number;
}

interface StoredWatch extends VoiceCallWatch {
  principalId: string;
}

interface StoredCallRecord extends VoiceCallRecord {
  principalId: string;
  approvalRef?: string;
}

const defaultStoredSettings: StoredVoiceCallSettings = {
  enabled: false,
  phoneNumber: null,
  phoneNumberVerified: false,
  verifiedAt: null,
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

function hashCode(salt: string, code: string): string {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

function deterministicCallId(principalId: string, idempotencyKey: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([principalId, idempotencyKey]))
    .digest('hex')
    .slice(0, 32);
  return `vc_${digest}`;
}

function watchStorageId(principalId: string, conversationId: string): string {
  return `${principalId}:${conversationId}`;
}

function timerKey(context: RequestContext, callId: string): string {
  return `${dataScopeKey(context.scope)}:voice-call:${callId}`;
}

function statusTimerKey(context: RequestContext, callId: string, attempt: number): string {
  return `${dataScopeKey(context.scope)}:voice-call-status:${callId}:${attempt}`;
}

function toPublicRecord(record: StoredCallRecord): VoiceCallRecord {
  const { principalId: _principalId, approvalRef: _approvalRef, ...view } = record;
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

export interface ManagedVoiceCallService extends VoiceCallService {
  onRunEvent(context: RequestContext, runId: string, event: RuntimeEvent): Promise<void>;
}

export function createVoiceCallService(
  deps: VoiceCallServiceDependencies,
): ManagedVoiceCallService {
  const now = deps.now ?? (() => new Date());
  const verificationCooldownMs = deps.verificationCooldownMs ?? DEFAULT_VERIFICATION_COOLDOWN_MS;
  const statusPollDelaysMs = deps.statusPollDelaysMs ?? DEFAULT_STATUS_POLL_DELAYS_MS;
  const onError =
    deps.onError ??
    ((error: unknown) => {
      log.warn('voice_call_background_error', {
        errorType: error instanceof Error ? error.name : 'Unknown',
      });
    });

  const providers: Record<VoiceCallProviderKind, VoiceCallProvider> = {
    twilio: deps.providers?.twilio ?? createTwilioVoiceCallProvider(deps.fetch),
    webhook: deps.providers?.webhook ?? createWebhookVoiceCallProvider(deps.fetch),
  };

  let closed = false;
  const scheduledTimers = new Map<string, RequestContext>();
  const inFlight = new Map<string, Promise<void>>();
  const controllers = new Set<AbortController>();

  function tx<T>(context: RequestContext, fn: (t: StorageTransaction) => Promise<T>): Promise<T> {
    return deps.storage.transaction(context, fn);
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

  async function resolveProviderView(
    context: RequestContext,
    provider: StoredProviderConfig | null,
  ): Promise<VoiceCallProviderView | null> {
    if (!provider) return null;
    if (provider.kind === 'twilio') {
      const token = await deps.secrets.read(context, SECRET_TWILIO_AUTH_TOKEN);
      return {
        kind: 'twilio',
        accountSid: provider.accountSid,
        fromNumber: provider.fromNumber,
        ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
        hasAuthToken: Boolean(token),
      };
    }
    const [token, signingSecret] = await Promise.all([
      deps.secrets.read(context, SECRET_WEBHOOK_AUTH_TOKEN),
      deps.secrets.read(context, SECRET_WEBHOOK_SIGNING_SECRET),
    ]);
    return {
      kind: 'webhook',
      endpointUrl: provider.endpointUrl,
      hasAuthToken: Boolean(token),
      hasSigningSecret: Boolean(signingSecret),
    };
  }

  async function resolveProviderConfig(
    context: RequestContext,
    provider: StoredProviderConfig | null,
  ): Promise<ResolvedVoiceCallProviderConfig | null> {
    if (!provider) return null;
    if (provider.kind === 'twilio') {
      const authToken = await deps.secrets.read(context, SECRET_TWILIO_AUTH_TOKEN);
      if (!authToken) return null;
      return {
        kind: 'twilio',
        accountSid: provider.accountSid,
        fromNumber: provider.fromNumber,
        ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
        authToken,
      };
    }
    const [authToken, signingSecret] = await Promise.all([
      deps.secrets.read(context, SECRET_WEBHOOK_AUTH_TOKEN),
      deps.secrets.read(context, SECRET_WEBHOOK_SIGNING_SECRET),
    ]);
    return {
      kind: 'webhook',
      endpointUrl: provider.endpointUrl,
      ...(authToken ? { authToken } : {}),
      ...(signingSecret ? { signingSecret } : {}),
    };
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
    return {
      enabled: stored.enabled,
      phoneNumber: stored.phoneNumber,
      phoneNumberVerified: stored.phoneNumberVerified,
      verifiedAt: stored.verifiedAt,
      locale: stored.locale,
      provider: await resolveProviderView(context, stored.provider),
      events: stored.events,
      quietHours: stored.quietHours,
    };
  }

  async function listAllPrincipalRecords(context: RequestContext): Promise<StoredCallRecord[]> {
    const matches: StoredCallRecord[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await tx(context, (t) =>
        t.list<StoredCallRecord>(REQUESTS_COLLECTION, {
          limit: 100,
          ...(cursor ? { cursor } : {}),
        }),
      );
      for (const item of page.items) {
        if (item.value.principalId === context.principalId) {
          matches.push(item.value);
        }
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return matches;
  }

  async function cancelMatchingScheduled(
    context: RequestContext,
    predicate: (record: StoredCallRecord) => boolean,
    reason: string,
  ): Promise<void> {
    const records = await listAllPrincipalRecords(context);
    const targets = records.filter((item) => item.state === 'scheduled' && predicate(item));
    for (const target of targets) {
      await transitionScheduledToTerminal(context, target.callId, 'cancelled', reason);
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
    providerKind: VoiceCallProviderKind,
    providerCallId: string,
    attempt: number,
  ): void {
    if (closed || attempt >= statusPollDelaysMs.length) return;
    const provider = providers[providerKind];
    if (!provider.fetchStatus) return;
    const delayMs = statusPollDelaysMs[attempt]!;
    const atIso = new Date(+now() + delayMs).toISOString();
    scheduleTimer(context, statusTimerKey(context, callId, attempt), atIso, async () => {
      const settings = await readStoredSettings(context);
      const providerConfig = await resolveProviderConfig(context, settings.provider);
      if (!providerConfig || providerConfig.kind !== providerKind) return;

      const controller = new AbortController();
      controllers.add(controller);
      let statusResult;
      try {
        statusResult = await provider.fetchStatus!(
          providerConfig,
          providerCallId,
          controller.signal,
        );
      } finally {
        controllers.delete(controller);
      }
      if (!statusResult || statusResult.state === 'placed') {
        scheduleStatusPoll(context, callId, providerKind, providerCallId, attempt + 1);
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
    if (!isTest) {
      if (!settings.enabled) {
        await transitionScheduledToTerminal(context, callId, 'skipped', 'calls_disabled');
        return;
      }
      if (!settings.phoneNumber || !settings.phoneNumberVerified) {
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
        const stillPending = await deps.isConditionStillPending(context, current);
        if (!stillPending) {
          await transitionScheduledToTerminal(context, callId, 'cancelled', 'already_handled');
          return;
        }
      }
    } else if (!settings.phoneNumber || !settings.phoneNumberVerified) {
      await transitionScheduledToTerminal(context, callId, 'skipped', 'phone_unverified');
      return;
    }

    const providerConfig = await resolveProviderConfig(context, settings.provider);
    if (!providerConfig) {
      await tx(context, async (t) => {
        const row = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
        if (!row || row.value.state !== 'scheduled') return;
        const timestamp = now().toISOString();
        await t.put(REQUESTS_COLLECTION, {
          id: callId,
          expectedRevision: row.revision,
          value: {
            ...row.value,
            state: 'failed',
            reason: 'provider_not_configured',
            errorCode: 'provider_not_configured',
            errorMessage: 'Voice call provider credentials are not configured',
            updatedAt: timestamp,
            completedAt: timestamp,
          },
        });
      });
      const failed = await tx(context, (t) => t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId));
      if (failed) await notifyOutcomeSafely(context, toPublicRecord(failed.value));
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
        providerKind: providerConfig.kind,
        maskedPhoneNumber: maskPhoneNumber(settings.phoneNumber!),
        attemptedAt: timestamp,
        updatedAt: timestamp,
      };
      await t.put(REQUESTS_COLLECTION, {
        id: callId,
        expectedRevision: row.revision,
        value: dialing,
      });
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
      dispatch = await providers[providerConfig.kind].placeCall(
        providerConfig,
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
      return next;
    });

    if (finalRecord) {
      await notifyOutcomeSafely(context, toPublicRecord(finalRecord));
      if (finalRecord.state === 'placed' && finalRecord.providerCallId) {
        scheduleStatusPoll(
          context,
          finalRecord.callId,
          providerConfig.kind,
          finalRecord.providerCallId,
          0,
        );
      }
    }
  }

  async function saveProviderSecrets(
    context: RequestContext,
    provider: VoiceCallProviderInput | null | undefined,
  ): Promise<void> {
    if (provider === undefined) return;
    if (provider === null) {
      await Promise.all([
        deps.secrets.delete(context, SECRET_TWILIO_AUTH_TOKEN),
        deps.secrets.delete(context, SECRET_WEBHOOK_AUTH_TOKEN),
        deps.secrets.delete(context, SECRET_WEBHOOK_SIGNING_SECRET),
      ]);
      return;
    }
    if (provider.kind === 'twilio') {
      if (provider.authToken !== undefined) {
        await deps.secrets.write(context, SECRET_TWILIO_AUTH_TOKEN, provider.authToken);
      }
      return;
    }
    if (provider.authToken !== undefined) {
      await deps.secrets.write(context, SECRET_WEBHOOK_AUTH_TOKEN, provider.authToken);
    }
    if (provider.signingSecret !== undefined) {
      await deps.secrets.write(context, SECRET_WEBHOOK_SIGNING_SECRET, provider.signingSecret);
    }
  }

  function toStoredProvider(provider: VoiceCallProviderInput | null): StoredProviderConfig | null {
    if (!provider) return null;
    if (provider.kind === 'twilio') {
      return {
        kind: 'twilio',
        accountSid: provider.accountSid,
        fromNumber: provider.fromNumber,
        ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      };
    }
    return {
      kind: 'webhook',
      endpointUrl: provider.endpointUrl,
    };
  }

  async function scheduleCallInternal(
    context: RequestContext,
    input: VoiceCallScheduleInput & {
      triggerSource?: VoiceCallTriggerSource;
      approvalRef?: string;
    },
  ): Promise<VoiceCallRecord> {
    const settings = await readStoredSettings(context);
    const triggerSource = input.triggerSource ?? 'agent_request';
    if (triggerSource !== 'test') {
      if (!settings.enabled) {
        throw new ApplicationError('forbidden', 'Phone call notifications are disabled');
      }
      if (!settings.phoneNumber || !settings.phoneNumberVerified) {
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
    const createdAt = now().toISOString();
    const scheduledFor = new Date(+now() + delayMinutes * 60_000).toISOString();

    const { record, inserted } = await tx(context, async (t) => {
      const existing = await t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId);
      if (existing) {
        return { record: existing.value, inserted: false };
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
        ...(input.itemRef ? { itemRef: input.itemRef } : {}),
        scheduledFor,
        createdAt,
        updatedAt: createdAt,
        ...(settings.phoneNumber
          ? { maskedPhoneNumber: maskPhoneNumber(settings.phoneNumber) }
          : {}),
      };
      await t.put(REQUESTS_COLLECTION, { id: callId, expectedRevision: null, value });
      return { record: value, inserted: true };
    });

    if (inserted) {
      if (delayMinutes <= 0) {
        await trackWork(timerKey(context, callId), () => executeCall(context, callId));
        const latest = await tx(context, (t) =>
          t.get<StoredCallRecord>(REQUESTS_COLLECTION, callId),
        );
        return toPublicRecord(latest?.value ?? record);
      }
      scheduleTimer(context, timerKey(context, callId), scheduledFor, () =>
        executeCall(context, callId),
      );
    }

    return toPublicRecord(record);
  }

  const service: ManagedVoiceCallService = {
    async settings(context, update) {
      if (!update) {
        const stored = await readStoredSettings(context);
        return toPublicSettings(context, stored);
      }

      await saveProviderSecrets(context, update.provider);

      const previous = await readStoredSettings(context);
      const phoneChanged =
        update.phoneNumber !== undefined && update.phoneNumber !== previous.phoneNumber;
      const nextPhone =
        update.phoneNumber !== undefined ? update.phoneNumber : previous.phoneNumber;
      const nextProvider =
        update.provider !== undefined ? toStoredProvider(update.provider) : previous.provider;
      const nextVerified = phoneChanged || !nextPhone ? false : previous.phoneNumberVerified;
      const nextVerifiedAt = nextVerified ? previous.verifiedAt : null;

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
      if (!nextPhone || !nextVerified || !nextProvider) {
        if (update.enabled === true) {
          throw new ApplicationError(
            'invalid_request',
            !nextPhone
              ? 'Enter and verify a phone number before enabling phone calls'
              : !nextVerified
                ? 'Verify your phone number before enabling phone calls'
                : 'Configure a voice call provider before enabling phone calls',
          );
        }
        nextEnabled = false;
      }

      if (nextEnabled) {
        const resolved = await resolveProviderConfig(context, nextProvider);
        if (!resolved) {
          throw new ApplicationError(
            'invalid_request',
            'Voice call provider credentials are incomplete',
          );
        }
      }

      const stored = await tx(context, async (t) => {
        const row = await t.get<StoredVoiceCallSettings>(SETTINGS_COLLECTION, context.principalId);
        const value: StoredVoiceCallSettings = {
          enabled: nextEnabled,
          phoneNumber: nextPhone,
          phoneNumberVerified: nextVerified,
          verifiedAt: nextVerifiedAt,
          locale: update.locale ?? previous.locale,
          provider: nextProvider,
          events: nextEvents,
          quietHours: nextQuietHours,
        };
        await t.put(SETTINGS_COLLECTION, {
          id: context.principalId,
          expectedRevision: row?.revision ?? null,
          value,
        });
        if (phoneChanged || !nextPhone) {
          await t.delete(VERIFICATIONS_COLLECTION, context.principalId);
        }
        return value;
      });

      if (!stored.enabled) {
        await cancelMatchingScheduled(context, () => true, 'settings_disabled');
      }

      return toPublicSettings(context, stored);
    },

    async startVerification(context) {
      const settings = await readStoredSettings(context);
      if (!settings.phoneNumber) {
        throw new ApplicationError('invalid_request', 'Save a phone number before verifying it');
      }
      const providerConfig = await resolveProviderConfig(context, settings.provider);
      if (!providerConfig) {
        throw new ApplicationError(
          'invalid_request',
          'Configure a voice call provider and credentials before verifying your phone number',
        );
      }

      const existing = await tx(context, (t) =>
        t.get<StoredVerification>(VERIFICATIONS_COLLECTION, context.principalId),
      );
      const currentTime = now();
      if (
        existing &&
        +currentTime - Date.parse(existing.value.createdAt) < verificationCooldownMs
      ) {
        throw new ApplicationError(
          'rate_limited',
          'Please wait before requesting another verification call',
        );
      }

      const verificationId = `vv_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const salt = randomBytes(16).toString('hex');
      const spokenText = renderVerificationSpokenText(code, settings.locale);

      const controller = new AbortController();
      controllers.add(controller);
      let dispatch;
      try {
        dispatch = await providers[providerConfig.kind].placeCall(
          providerConfig,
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
      } finally {
        controllers.delete(controller);
      }

      if (dispatch.state !== 'placed') {
        throw new ApplicationError(
          'unavailable',
          dispatch.errorMessage ?? 'Unable to place verification call',
        );
      }

      const createdAt = currentTime.toISOString();
      const expiresAt = new Date(+currentTime + VERIFICATION_TTL_MS).toISOString();
      await tx(context, async (t) => {
        const row = await t.get<StoredVerification>(VERIFICATIONS_COLLECTION, context.principalId);
        await t.put(VERIFICATIONS_COLLECTION, {
          id: context.principalId,
          expectedRevision: row?.revision ?? null,
          value: {
            verificationId,
            phoneNumber: settings.phoneNumber!,
            salt,
            codeHash: hashCode(salt, code),
            createdAt,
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
    },

    async confirmVerification(context, input: VoiceCallVerificationConfirmInput) {
      const settings = await readStoredSettings(context);
      const verification = await tx(context, (t) =>
        t.get<StoredVerification>(VERIFICATIONS_COLLECTION, context.principalId),
      );
      if (!verification) {
        throw new ApplicationError(
          'invalid_request',
          'No active phone verification found. Request a new verification call.',
        );
      }
      if (!settings.phoneNumber || verification.value.phoneNumber !== settings.phoneNumber) {
        await tx(context, (t) => t.delete(VERIFICATIONS_COLLECTION, context.principalId));
        throw new ApplicationError(
          'invalid_request',
          'Phone number changed after verification started. Request a new verification call.',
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
        const remaining = verification.value.attemptsLeft - 1;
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
        const next: StoredVoiceCallSettings = {
          ...normalizeSettings(row?.value),
          phoneNumberVerified: true,
          verifiedAt,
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
      if (!settings.phoneNumber || !settings.phoneNumberVerified) {
        throw new ApplicationError(
          'invalid_request',
          'Verify your phone number before sending a test call',
        );
      }
      const providerConfig = await resolveProviderConfig(context, settings.provider);
      if (!providerConfig) {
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
      if (!settings.phoneNumber || !settings.phoneNumberVerified) {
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
      const id = watchStorageId(context.principalId, input.conversationId);
      const timestamp = now().toISOString();
      const stored = await tx(context, async (t) => {
        const row = await t.get<StoredWatch>(WATCHES_COLLECTION, id);
        const value: StoredWatch = {
          watchId: row?.value.watchId ?? `vw_${randomUUID().replaceAll('-', '').slice(0, 20)}`,
          principalId: context.principalId,
          conversationId: input.conversationId,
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

      // If an approval is already waiting in this conversation, schedule its escalation right away.
      if (deps.listPendingApprovalsForConversation) {
        const pending = await deps.listPendingApprovalsForConversation(
          context,
          input.conversationId,
        );
        for (const approval of pending) {
          await scheduleCallInternal(context, {
            category: 'approval_pending',
            delayMinutes: input.delayMinutes,
            conversationId: input.conversationId,
            runId: approval.runId,
            approvalId: approval.approvalId,
            approvalRef: approval.approvalRef,
            dedupeKey: `approval:${input.conversationId}:${approval.runId}:${approval.approvalRef}`,
            triggerSource: 'agent_request',
          });
        }
      }

      const { principalId: _principalId, ...view } = stored;
      return view;
    },

    async cancelWatch(context, conversationId) {
      await tx(context, (t) =>
        t.delete(WATCHES_COLLECTION, watchStorageId(context.principalId, conversationId)),
      );
      await cancelMatchingScheduled(
        context,
        (record) =>
          record.category === 'approval_pending' && record.conversationId === conversationId,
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
      const records = (await listAllPrincipalRecords(context))
        .filter((item) => {
          if (query?.conversationId && item.conversationId !== query.conversationId) return false;
          if (!query?.state) return true;
          if (query.state === 'active') {
            return (
              item.state === 'scheduled' || item.state === 'dialing' || item.state === 'placed'
            );
          }
          return item.state === query.state;
        })
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

      const offset = query?.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0;
      const slice = records.slice(offset, offset + limit).map(toPublicRecord);
      const nextOffset = offset + slice.length;
      return {
        items: slice,
        ...(nextOffset < records.length ? { nextCursor: String(nextOffset) } : {}),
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
          !settings.phoneNumberVerified ||
          !settings.events.approvalPending
        ) {
          return;
        }
        const resolved = deps.resolveRun ? await deps.resolveRun(context, runId) : null;
        if (!resolved) return;
        const watch = await tx(context, (t) =>
          t.get<StoredWatch>(
            WATCHES_COLLECTION,
            watchStorageId(context.principalId, resolved.conversationId),
          ),
        );
        const delayMinutes = watch?.value.delayMinutes ?? settings.events.approvalDelayMinutes;
        await scheduleCallInternal(context, {
          category: 'approval_pending',
          delayMinutes,
          conversationId: resolved.conversationId,
          runId,
          approvalId: event.request.id,
          approvalRef: event.approvalRef,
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
        await cancelMatchingScheduled(
          context,
          (record) => record.runId === runId && record.category === 'approval_pending',
          'already_handled',
        );
      }
    },

    async resume(context) {
      if (closed) return;
      const records = await listAllPrincipalRecords(context);
      const currentTime = +now();
      for (const record of records) {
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

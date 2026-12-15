import { createHmac } from 'node:crypto';
import type {
  VoiceCallEventCategory,
  VoiceCallLocale,
  VoiceCallProviderKind,
} from '@hi-harness/contracts';
import { escapeXmlText, twilioVoiceLanguage } from './templates.js';

export interface VoiceCallDispatchInput {
  callId: string;
  idempotencyKey: string;
  toPhoneNumber: string;
  kind: 'verification' | 'alert' | 'test';
  category: VoiceCallEventCategory | 'verification';
  locale: VoiceCallLocale;
  spokenText: string;
}

export interface VoiceCallDispatchResult {
  state: 'placed' | 'failed' | 'unknown_outcome';
  providerCallId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface VoiceCallStatusResult {
  state: 'placed' | 'answered' | 'unanswered' | 'failed';
  errorCode?: string;
  errorMessage?: string;
}

export type ResolvedVoiceCallProviderConfig =
  | {
      kind: 'twilio';
      accountSid: string;
      fromNumber: string;
      baseUrl?: string;
      authToken: string;
    }
  | {
      kind: 'webhook';
      endpointUrl: string;
      authToken?: string;
      signingSecret?: string;
    };

export interface VoiceCallProvider {
  readonly kind: VoiceCallProviderKind;
  placeCall(
    config: ResolvedVoiceCallProviderConfig,
    input: VoiceCallDispatchInput,
    signal: AbortSignal,
  ): Promise<VoiceCallDispatchResult>;
  fetchStatus?(
    config: ResolvedVoiceCallProviderConfig,
    providerCallId: string,
    signal: AbortSignal,
  ): Promise<VoiceCallStatusResult | null>;
}

const DEFAULT_TWILIO_BASE_URL = 'https://api.twilio.com';
const REQUEST_TIMEOUT_MS = 15_000;

function withTimeout(signal: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.name === 'AbortError') return 'Request timed out or aborted';
  return fallback;
}

function mapTwilioStatus(raw: string): VoiceCallStatusResult['state'] {
  const status = raw.toLowerCase();
  if (status === 'completed' || status === 'in-progress') return 'answered';
  if (status === 'busy' || status === 'no-answer' || status === 'canceled') return 'unanswered';
  if (status === 'failed') return 'failed';
  return 'placed';
}

export function createTwilioVoiceCallProvider(
  fetchImpl: typeof fetch = globalThis.fetch,
): VoiceCallProvider {
  return {
    kind: 'twilio',
    async placeCall(config, input, signal) {
      if (config.kind !== 'twilio') {
        return {
          state: 'failed',
          errorCode: 'provider_mismatch',
          errorMessage: 'Invalid provider',
        };
      }
      const baseUrl = (config.baseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, '');
      const url = `${baseUrl}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Calls.json`;
      const twiml = `<Response><Say language="${twilioVoiceLanguage(input.locale)}">${escapeXmlText(input.spokenText)}</Say></Response>`;
      const form = new URLSearchParams({
        To: input.toPhoneNumber,
        From: config.fromNumber,
        Twiml: twiml,
      });
      const auth = Buffer.from(`${config.accountSid}:${config.authToken}`, 'utf8').toString(
        'base64',
      );
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Idempotency-Key': input.idempotencyKey,
          },
          body: form.toString(),
          signal: withTimeout(signal),
        });
      } catch (error) {
        return {
          state: 'unknown_outcome',
          errorCode: 'network_error',
          errorMessage: safeErrorMessage(error, 'Unable to reach voice call provider'),
        };
      }
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const providerCode =
          typeof payload?.code === 'number' || typeof payload?.code === 'string'
            ? `twilio_${String(payload.code)}`
            : `http_${response.status}`;
        return {
          state: response.status >= 500 ? 'unknown_outcome' : 'failed',
          errorCode: providerCode,
          errorMessage: `Provider rejected call request (HTTP ${response.status})`,
        };
      }
      const sid =
        typeof payload?.sid === 'string' && payload.sid.trim() ? payload.sid.trim() : undefined;
      return {
        state: 'placed',
        ...(sid ? { providerCallId: sid } : {}),
      };
    },
    async fetchStatus(config, providerCallId, signal) {
      if (config.kind !== 'twilio') return null;
      const baseUrl = (config.baseUrl ?? DEFAULT_TWILIO_BASE_URL).replace(/\/+$/, '');
      const url = `${baseUrl}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Calls/${encodeURIComponent(providerCallId)}.json`;
      const auth = Buffer.from(`${config.accountSid}:${config.authToken}`, 'utf8').toString(
        'base64',
      );
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          headers: { Authorization: `Basic ${auth}` },
          signal: withTimeout(signal),
        });
      } catch {
        return null;
      }
      if (!response.ok) return null;
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        return null;
      }
      const status = typeof payload?.status === 'string' ? payload.status : null;
      if (!status) return null;
      const mapped = mapTwilioStatus(status);
      return {
        state: mapped,
        ...(mapped === 'failed' ? { errorCode: `twilio_status_${status.toLowerCase()}` } : {}),
      };
    },
  };
}

export function createWebhookVoiceCallProvider(
  fetchImpl: typeof fetch = globalThis.fetch,
): VoiceCallProvider {
  return {
    kind: 'webhook',
    async placeCall(config, input, signal) {
      if (config.kind !== 'webhook') {
        return {
          state: 'failed',
          errorCode: 'provider_mismatch',
          errorMessage: 'Invalid provider',
        };
      }
      const body = JSON.stringify({
        callId: input.callId,
        idempotencyKey: input.idempotencyKey,
        to: input.toPhoneNumber,
        kind: input.kind,
        category: input.category,
        locale: input.locale,
        message: input.spokenText,
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Idempotency-Key': input.idempotencyKey,
      };
      if (config.authToken) {
        headers.Authorization = `Bearer ${config.authToken}`;
      }
      if (config.signingSecret) {
        const digest = createHmac('sha256', config.signingSecret).update(body).digest('hex');
        headers['X-Hi-Harness-Signature-256'] = `sha256=${digest}`;
      }
      let response: Response;
      try {
        response = await fetchImpl(config.endpointUrl, {
          method: 'POST',
          headers,
          body,
          signal: withTimeout(signal),
        });
      } catch (error) {
        return {
          state: 'unknown_outcome',
          errorCode: 'network_error',
          errorMessage: safeErrorMessage(error, 'Unable to reach voice webhook endpoint'),
        };
      }
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        return {
          state: response.status >= 500 ? 'unknown_outcome' : 'failed',
          errorCode: `http_${response.status}`,
          errorMessage: `Voice webhook rejected call request (HTTP ${response.status})`,
        };
      }
      const providerCallId =
        typeof payload?.providerCallId === 'string' && payload.providerCallId.trim()
          ? payload.providerCallId.trim()
          : typeof payload?.callId === 'string' && payload.callId.trim()
            ? payload.callId.trim()
            : undefined;
      return {
        state: 'placed',
        ...(providerCallId ? { providerCallId } : {}),
      };
    },
  };
}

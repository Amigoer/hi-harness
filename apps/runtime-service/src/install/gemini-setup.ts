import { createHash } from 'node:crypto';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import type { NativeCliActionResult, NativeCliSetupStatus } from '@hi-harness/contracts';
import { ApplicationError } from '@hi-harness/contracts';
import { createRuntimeSecretStore } from '@hi-harness/credentials';
import {
  ensurePrivateDirectory,
  updatePrivateTextFile,
  withPrivateTempDirectory,
} from '@hi-harness/fs';
import { createHarness } from '@hi-harness/harness-adapter';
import { localHarnessEnvironment } from '../launch/environment.js';

type DiscoveredEntry = { command: string; args: string[]; version: string };

const GEMINI_API_KEY_SECRET = 'api-key';

function geminiSecretStore(directory: string) {
  return createRuntimeSecretStore(join(directory, 'auth', 'gemini.json'));
}

function safeUsername(): string {
  try {
    return userInfo().username || process.env.USER || process.env.USERNAME || 'unknown';
  } catch {
    return process.env.USER || process.env.USERNAME || 'unknown';
  }
}

export async function readSavedGeminiApiKey(directory: string): Promise<string | undefined> {
  try {
    const raw = await geminiSecretStore(directory).read(GEMINI_API_KEY_SECRET);
    if (!raw) return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export async function saveGeminiApiKey(directory: string, apiKey?: string): Promise<void> {
  const store = geminiSecretStore(directory);
  const trimmed = apiKey?.trim();
  if (trimmed) {
    await store.write(GEMINI_API_KEY_SECRET, trimmed);
  } else {
    await store.delete(GEMINI_API_KEY_SECRET);
  }
}

/**
 * Applies a managed Gemini API key on top of the child environment so saved keys take
 * precedence over ambient host variables without mutating the user's global CLI config.
 */
export async function applyGeminiAuthEnvironment(
  env: NodeJS.ProcessEnv,
  directory: string,
  savedKey?: string,
): Promise<NodeJS.ProcessEnv> {
  const trimmed = savedKey?.trim();
  if (!trimmed) return env;
  // Gemini CLI consumes the override at startup and reads settings again on session/new.
  // Keep a stable CLI home across restarts, with only the auth method (never the key) on disk.
  const home = join(directory, 'harnesses', 'gemini-home');
  await ensurePrivateDirectory(home);
  await updatePrivateTextFile(join(home, '.gemini', 'settings.json'), (current) => {
    const settings = current ? JSON.parse(current) : {};
    settings.security ??= {};
    settings.security.auth ??= {};
    if (current && settings.security.auth.selectedType === 'gemini-api-key') return current;
    settings.security.auth.selectedType = 'gemini-api-key';
    return JSON.stringify(settings);
  });
  return {
    ...env,
    GEMINI_CLI_HOME: home,
    GEMINI_API_KEY: trimmed,
    GEMINI_CLI_AUTH_OVERRIDE: 'gemini-api-key',
  };
}

function maskApiKey(key: string): string {
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function probeSignature(
  entry: DiscoveredEntry,
  effectiveKey: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  const keyDigest = effectiveKey ? createHash('sha256').update(effectiveKey).digest('hex') : '';
  return JSON.stringify([
    entry.command,
    ...entry.args,
    keyDigest,
    env.GEMINI_API_BASE_URL,
    env.GEMINI_CLI_HOME,
    env.GOOGLE_CLOUD_PROJECT?.trim() ?? '',
    env.GOOGLE_CLOUD_PROJECT_ID?.trim() ?? '',
  ]);
}

async function verifyGeminiCatalog(
  entry: DiscoveredEntry,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  return withPrivateTempDirectory(async (cwd) => {
    const harness = createHarness('gemini', {
      cwd,
      command: entry.command,
      commandArgs: entry.args,
      requireAuthenticatedCatalog: true,
      env,
    });
    try {
      return (await harness.listModels()).length > 0;
    } catch {
      return false;
    } finally {
      await harness.dispose();
    }
  });
}

const DEFAULT_FAILURE_PROBE_TTL_MS = 10_000;

export function createGeminiSetupManager(options: {
  directory: string;
  discover(kind: 'gemini'): Promise<DiscoveredEntry | undefined>;
  localRuntime: boolean;
  invalidate(): Promise<void>;
  failureProbeTtlMs?: number;
  now?: () => number;
}) {
  const failureProbeTtlMs = options.failureProbeTtlMs ?? DEFAULT_FAILURE_PROBE_TTL_MS;
  const now = options.now ?? Date.now;
  let cachedProbe: { signature: string; apiKeyVerified: boolean; expiresAt?: number } | undefined;
  let inFlightProbe: { signature: string; promise: Promise<boolean> } | undefined;

  async function probeOnce(
    signature: string,
    entry: DiscoveredEntry,
    env: NodeJS.ProcessEnv,
  ): Promise<boolean> {
    if (
      cachedProbe?.signature === signature &&
      (cachedProbe.expiresAt === undefined || now() < cachedProbe.expiresAt)
    ) {
      return cachedProbe.apiKeyVerified;
    }
    if (cachedProbe?.expiresAt !== undefined && now() >= cachedProbe.expiresAt) {
      cachedProbe = undefined;
    }
    if (inFlightProbe?.signature === signature) return inFlightProbe.promise;
    const promise = verifyGeminiCatalog(entry, env)
      .then((apiKeyVerified) => {
        cachedProbe = apiKeyVerified
          ? { signature, apiKeyVerified: true }
          : { signature, apiKeyVerified: false, expiresAt: now() + failureProbeTtlMs };
        return apiKeyVerified;
      })
      .finally(() => {
        if (inFlightProbe?.promise === promise) inFlightProbe = undefined;
      });
    inFlightProbe = { signature, promise };
    return promise;
  }

  async function status(kind: 'gemini', canManage: boolean): Promise<NativeCliSetupStatus> {
    if (!canManage) {
      throw new ApplicationError(
        'forbidden',
        'Runtime installation management requires an administrator credential',
      );
    }
    const host = hostname();
    const user = safeUsername();
    const [entry, savedKey, baseEnv] = await Promise.all([
      options.discover(kind),
      readSavedGeminiApiKey(options.directory),
      localHarnessEnvironment(process.env),
    ]);
    const effectiveEnv = await applyGeminiAuthEnvironment(baseEnv, options.directory, savedKey);
    const effectiveKey = savedKey || effectiveEnv.GEMINI_API_KEY?.trim() || undefined;
    // Project IDs and a native login are independent. Do not start interactive OAuth on a status read.
    const apiKeyVerified =
      entry && effectiveKey
        ? await probeOnce(probeSignature(entry, effectiveKey, effectiveEnv), entry, effectiveEnv)
        : false;
    return {
      kind,
      installed: Boolean(entry),
      ...(effectiveKey ? { providerConfigured: true } : {}),
      actionPending: false,
      ...(entry && effectiveKey ? { apiKeyVerified } : {}),
      // Setup does not send an inference request.
      modelReady: false,
      host,
      user,
      configHome: join(effectiveEnv.GEMINI_CLI_HOME || homedir(), '.gemini'),
      ...(savedKey ? { maskedCredential: maskApiKey(savedKey) } : {}),
      commandHint: 'export GEMINI_API_KEY="<your-api-key>"',
      canManage,
      localRuntime: options.localRuntime,
    };
  }

  async function configure(
    input: { apiKey?: string; clear?: boolean },
    canManage: boolean,
  ): Promise<NativeCliActionResult> {
    if (!canManage) {
      throw new ApplicationError(
        'forbidden',
        'Runtime installation management requires an administrator credential',
      );
    }
    if (input.clear) {
      cachedProbe = undefined;
      await saveGeminiApiKey(options.directory, undefined);
      await options.invalidate();
      return { status: 'completed', setup: await status('gemini', canManage) };
    }
    const key = input.apiKey?.trim() ?? '';
    if (!key || /[\r\n\0]/.test(key)) {
      throw new ApplicationError('invalid_request', 'Invalid Gemini API key');
    }
    const entry = await options.discover('gemini');
    if (!entry) throw new ApplicationError('unavailable', 'harness_cli_missing');
    const baseEnv = await localHarnessEnvironment(process.env);
    const probeEnv = await applyGeminiAuthEnvironment(baseEnv, options.directory, key);
    const ready = await verifyGeminiCatalog(entry, probeEnv);
    if (!ready) {
      return { status: 'failed', setup: await status('gemini', canManage) };
    }
    await saveGeminiApiKey(options.directory, key);
    cachedProbe = {
      signature: probeSignature(entry, key, probeEnv),
      apiKeyVerified: true,
    };
    await options.invalidate();
    return { status: 'completed', setup: await status('gemini', canManage) };
  }

  return { status, configure };
}

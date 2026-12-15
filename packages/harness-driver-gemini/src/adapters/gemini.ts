import {
  AcpMcpHttpBridge,
  AcpRpcError,
  AcpSessionDriver,
  AcpTransportError,
  asAcpRecord,
  extractAcpModels,
  type AcpInitializeResult,
  type AcpMcpBridgeOptions,
  type AcpModeInfo,
  type AcpSessionResult,
} from '@hi-harness/harness-adapter/driver-acp';
import type { HarnessModel, RunFailureReason, Snapshot } from '@hi-harness/harness-adapter/driver';
import type { GeminiOptions } from '@hi-harness/harness-driver-gemini/contract';
export type { GeminiOptions } from '@hi-harness/harness-driver-gemini/contract';
import { sanitizeGeminiToolSchema } from './mcp-server.js';

const DEFAULT_GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com';
const MCP_SERVER_NAME = 'hh';

function isChatGeminiModelId(id: string): boolean {
  if (!id.startsWith('gemini-')) return false;
  if (
    /-(?:tts|image|transcribe|robotics|computer-use|embedding|customtools|latest)(?:-|$)/i.test(id)
  )
    return false;
  if (/(?:nano-banana|omni|aqa|bisect)/i.test(id)) return false;
  return true;
}

async function fetchGeminiApiModels(apiKey?: string, baseUrl?: string): Promise<HarnessModel[]> {
  const key = apiKey?.trim();
  if (!key) return [];
  const origin = (baseUrl?.trim() || DEFAULT_GEMINI_API_BASE_URL).replace(/\/+$/, '');
  try {
    const response = await fetch(`${origin}/v1beta/models?pageSize=200`, {
      headers: { 'x-goog-api-key': key },
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return [];
    const payload = (await response.json()) as {
      models?: {
        name?: string;
        displayName?: string;
        description?: string;
        supportedGenerationMethods?: string[];
      }[];
    };
    if (!Array.isArray(payload.models)) return [];
    const discovered: HarnessModel[] = [];
    for (const entry of payload.models) {
      const methods = entry.supportedGenerationMethods;
      if (!Array.isArray(methods) || !methods.includes('generateContent')) continue;
      const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
      const id = rawName.replace(/^models\//, '');
      if (!id || !isChatGeminiModelId(id)) continue;
      const description =
        typeof entry.description === 'string' && entry.description.trim()
          ? entry.description.trim()
          : typeof entry.displayName === 'string' && entry.displayName.trim()
            ? entry.displayName.trim()
            : undefined;
      discovered.push({
        id,
        name: entry.displayName?.trim() || id,
        source: 'native',
        ...(description ? { description } : {}),
      });
    }
    return discovered;
  } catch {
    return [];
  }
}

function mergeDiscoveredModels(
  acpModels: HarnessModel[],
  apiModels: HarnessModel[],
): HarnessModel[] {
  if (!apiModels.length) return acpModels;
  const byId = new Map<string, HarnessModel>();
  for (const model of acpModels) byId.set(model.id, model);
  for (const model of apiModels) {
    if (!byId.has(model.id)) {
      byId.set(model.id, model);
    }
  }
  return Array.from(byId.values());
}

/** External Gemini CLI (`gemini --acp`) over ACP stdio JSON-RPC + loopback HTTP MCP bridge. */
export class GeminiDriver extends AcpSessionDriver {
  static readonly customModelProtocols = [] as const;

  private readonly requireAuthenticatedCatalog: boolean;

  constructor(options: GeminiOptions) {
    super('gemini', options, 'gemini', 'Gemini');
    this.requireAuthenticatedCatalog = options.requireAuthenticatedCatalog === true;
  }

  protected override buildStartArgs(context: { hasTools: boolean; modelId?: string }): string[] {
    const extra = this.options.commandArgs ?? [];
    const hasAcpFlag = extra.includes('--acp') || extra.includes('--experimental-acp');
    const args = hasAcpFlag ? [...extra] : ['--acp', ...extra];
    if (
      context.modelId &&
      !args.some((arg) => arg === '--model' || arg === '-m' || arg.startsWith('--model='))
    ) {
      args.push('--model', context.modelId);
    }
    return args;
  }

  protected override mcpBridgeOptions(): AcpMcpBridgeOptions {
    return {
      serverName: 'hi-harness-gemini',
      callIdPrefix: 'gemini-mcp-',
      transformInputSchema: sanitizeGeminiToolSchema,
    };
  }

  protected override isHostMcpToolCall(
    update: Record<string, unknown>,
    tools: Snapshot['tools'],
  ): boolean {
    // Structured identity takes precedence over legacy display names.
    const meta = asAcpRecord(asAcpRecord(update._meta)?.['gemini-cli']);
    if (meta && 'mcp' in meta) {
      const mcp = asAcpRecord(meta.mcp);
      return (
        mcp?.server_name === MCP_SERVER_NAME && tools.some((tool) => tool.name === mcp.tool_name)
      );
    }
    if (update.name === 'call_mcp_tool') {
      const args = asAcpRecord(update.args) ?? asAcpRecord(update.rawInput);
      return (
        args?.ServerName === MCP_SERVER_NAME && tools.some((tool) => tool.name === args.ToolName)
      );
    }
    return tools.some(
      (tool) =>
        update.name === `mcp__${MCP_SERVER_NAME}__${tool.name}` ||
        update.name === `${MCP_SERVER_NAME}__${tool.name}`,
    );
  }

  protected override mapPermissionMode(
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
  ): string {
    const ids = new Set((availableModes ?? []).map((mode) => mode.id));
    if (permission === 'full') {
      if (ids.has('yolo')) return 'yolo';
      if (ids.has('auto')) return 'auto';
      return ids.size ? 'default' : 'yolo';
    }
    if (permission === 'auto') {
      if (ids.has('autoEdit')) return 'autoEdit';
      if (ids.has('auto_edit')) return 'auto_edit';
      if (ids.has('auto')) return 'auto';
      return 'default';
    }
    return 'default';
  }

  protected override mapFailureReason(error: unknown): RunFailureReason {
    if (error instanceof AcpTransportError) return error.reason;
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AcpRpcError ? error.code : undefined;
    if (code === 401 || code === 403 || /unauth|forbidden|login|api key/i.test(message))
      return 'model_authorization_failed';
    if (/quota|exhausted|billing|credit|limit:\s*0\b/i.test(message))
      return 'model_quota_exhausted';
    if (code === 429 || /rate.?limit|too many requests/i.test(message)) return 'model_rate_limited';
    if (code === 503 || /high demand|service unavailable|overloaded/i.test(message))
      return 'model_service_unavailable';
    if (code === 404 || /no longer available|unsupported model/i.test(message))
      return 'model_request_rejected';
    if (
      /ref loops|invalid[_ ]json[_ ]schema|invalid[_ ]function[_ ]parameters|parametersjsonschema/i.test(
        message,
      )
    ) {
      return 'model_tool_schema_invalid';
    }
    if (/context|token.?limit|too long/i.test(message)) return 'model_context_exceeded';
    if (/timeout|timed out/i.test(message)) return 'runtime_timeout';
    return 'runtime_failed';
  }

  protected override supportsNativeSystemPromptAppend(
    capabilities: AcpInitializeResult['agentCapabilities'],
  ): boolean {
    return Boolean(asAcpRecord(asAcpRecord(capabilities?._meta?.gemini)?.systemPrompt)?.append);
  }

  protected override selectResumeMethod(
    capabilities: AcpInitializeResult['agentCapabilities'],
  ): 'session/resume' | 'session/load' {
    return capabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
  }

  protected override allowPromptFallbackOnMissingResume(): boolean {
    return true;
  }

  protected override async resolveDiscoveredModels(
    created: AcpSessionResult,
    env: NodeJS.ProcessEnv,
  ): Promise<{ models: HarnessModel[]; cacheable: boolean }> {
    const apiModels = await fetchGeminiApiModels(env.GEMINI_API_KEY, env.GEMINI_API_BASE_URL);
    if (this.requireAuthenticatedCatalog && !apiModels.length) {
      return { models: [], cacheable: false };
    }
    const models = mergeDiscoveredModels(extractAcpModels(created), apiModels);
    return {
      models,
      cacheable: models.length > 0 && (!env.GEMINI_API_KEY?.trim() || apiModels.length > 0),
    };
  }

  protected override isExpectedAuthDiscoveryError(error: AcpRpcError): boolean {
    return (
      this.mapFailureReason(error) === 'model_authorization_failed' ||
      /code assist|google_cloud_project|authentication/i.test(error.message)
    );
  }
}

export { AcpMcpHttpBridge };

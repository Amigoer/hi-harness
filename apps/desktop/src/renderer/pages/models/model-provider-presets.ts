import type { RuntimeModelProtocol } from '@hh/contracts';
import type { MessageKey } from '../../i18n/locale-messages.js';

export interface ModelProviderEndpoint {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly baseUrl: string;
  readonly apiKeyUrl?: string;
  readonly workspaceUrlTemplate?: string;
}

export interface ModelProviderPreset {
  readonly id: string;
  readonly label: string;
  readonly labelKey?: MessageKey;
  readonly protocols: readonly RuntimeModelProtocol[];
  readonly baseUrl?: string;
  readonly endpoints?: readonly ModelProviderEndpoint[];
  readonly apiKeyUrl?: string;
}

const alibabaInternationalApiKeyUrl =
  'https://modelstudio.console.alibabacloud.com/model/settings/api-key';

export const MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    protocols: ['responses'],
    baseUrl: 'https://api.openai.com/v1',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'xai',
    label: 'xAI',
    protocols: ['responses'],
    baseUrl: 'https://api.x.ai/v1',
    apiKeyUrl: 'https://console.x.ai/',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocols: ['chat-completions'],
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    protocols: ['chat-completions'],
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    protocols: ['chat-completions'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'moonshot',
    label: 'Moonshot AI (Kimi)',
    protocols: ['chat-completions'],
    apiKeyUrl: 'https://platform.kimi.com/console/api-keys',
    endpoints: [
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointGlobal',
        baseUrl: 'https://api.moonshot.ai/v1',
      },
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointChina',
        baseUrl: 'https://api.moonshot.cn/v1',
      },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'alibaba-model-studio',
    label: 'Alibaba Cloud Model Studio (Qwen)',
    labelKey: 'settings.modelSettings.providerAlibabaModelStudio',
    protocols: ['chat-completions'],
    endpoints: [
      {
        id: 'beijing',
        labelKey: 'settings.modelSettings.endpointBeijing',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKeyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
        workspaceUrlTemplate: 'https://{workspace}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      },
      {
        id: 'singapore',
        labelKey: 'settings.modelSettings.endpointSingapore',
        baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        apiKeyUrl: alibabaInternationalApiKeyUrl,
        workspaceUrlTemplate:
          'https://{workspace}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
      },
      {
        id: 'us-virginia',
        labelKey: 'settings.modelSettings.endpointUsVirginia',
        baseUrl: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
        apiKeyUrl: alibabaInternationalApiKeyUrl,
        workspaceUrlTemplate: 'https://{workspace}.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
      },
    ],
  },
];

export function presetsForProtocols(protocols: readonly RuntimeModelProtocol[]) {
  return MODEL_PROVIDER_PRESETS.filter((preset) => defaultProtocolForPreset(preset, protocols));
}

export function defaultProtocolForPreset(
  preset: ModelProviderPreset,
  protocols: readonly RuntimeModelProtocol[],
) {
  return preset.protocols.find((protocol) => protocols.includes(protocol));
}

function presetEndpoint(preset: ModelProviderPreset, endpointId?: string) {
  return endpointId === undefined
    ? preset.endpoints?.[0]
    : preset.endpoints?.find((endpoint) => endpoint.id === endpointId);
}

export function isValidWorkspaceId(workspaceId: string) {
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(workspaceId);
}

export function resolvePresetBaseUrl(
  preset: ModelProviderPreset,
  endpointId?: string,
  workspaceId = '',
) {
  const endpoint = presetEndpoint(preset, endpointId);
  if (endpoint?.workspaceUrlTemplate && workspaceId) {
    return isValidWorkspaceId(workspaceId)
      ? endpoint.workspaceUrlTemplate.replace('{workspace}', workspaceId)
      : undefined;
  }
  return endpoint?.baseUrl ?? preset.baseUrl;
}

export function resolvePresetApiKeyUrl(preset: ModelProviderPreset, endpointId?: string) {
  return presetEndpoint(preset, endpointId)?.apiKeyUrl ?? preset.apiKeyUrl;
}

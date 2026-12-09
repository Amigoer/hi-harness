import type { RuntimeModelProtocol } from '@hh/contracts';
import type { MessageKey } from '../../i18n/locale-messages.js';

export interface ModelProviderEndpoint {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly baseUrl: string;
  readonly apiKeyUrl?: string;
  readonly workspaceUrlTemplate?: string;
}

export type ModelProviderGroup = 'global' | 'china' | 'coding-plan' | 'gateway';

export interface ModelProviderPreset {
  readonly id: string;
  readonly group: ModelProviderGroup;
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
    group: 'global',
    label: 'OpenAI',
    protocols: ['responses'],
    baseUrl: 'https://api.openai.com/v1',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'xai',
    group: 'global',
    label: 'xAI',
    protocols: ['responses'],
    baseUrl: 'https://api.x.ai/v1',
    apiKeyUrl: 'https://console.x.ai/',
  },
  {
    id: 'gemini',
    group: 'global',
    label: 'Google Gemini',
    protocols: ['chat-completions'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'mistral',
    group: 'global',
    label: 'Mistral AI',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyUrl: 'https://console.mistral.ai/api-keys',
  },
  {
    id: 'groq',
    group: 'global',
    label: 'Groq',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'together',
    group: 'global',
    label: 'Together AI',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://api.together.ai/v1',
    apiKeyUrl: 'https://api.together.ai/settings/api-keys',
  },
  {
    id: 'fireworks',
    group: 'global',
    label: 'Fireworks AI',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    apiKeyUrl: 'https://fireworks.ai/account/api-keys',
  },
  {
    id: 'cerebras',
    group: 'global',
    label: 'Cerebras',
    protocols: ['chat-completions'],
    baseUrl: 'https://api.cerebras.ai/v1',
    apiKeyUrl: 'https://cloud.cerebras.ai/',
  },
  {
    id: 'deepinfra',
    group: 'global',
    label: 'DeepInfra',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    apiKeyUrl: 'https://deepinfra.com/dash/api_keys',
  },
  {
    id: 'nvidia-nim',
    group: 'global',
    label: 'NVIDIA NIM',
    protocols: ['chat-completions'],
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKeyUrl: 'https://build.nvidia.com/settings/api-keys',
  },
  {
    id: 'ollama-cloud',
    group: 'global',
    label: 'Ollama Cloud',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://ollama.com/v1',
    apiKeyUrl: 'https://ollama.com/settings/keys',
  },
  {
    id: 'deepseek',
    group: 'china',
    label: 'DeepSeek',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://api.deepseek.com',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'zhipu-glm',
    group: 'china',
    label: 'Zhipu GLM / Z.AI',
    labelKey: 'settings.modelSettings.providerZhipuGlm',
    protocols: ['chat-completions'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointZhipuChina',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        apiKeyUrl: 'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointZaiGlobal',
        baseUrl: 'https://api.z.ai/api/paas/v4',
        apiKeyUrl: 'https://z.ai/manage-apikey/apikey-list',
      },
    ],
  },
  {
    id: 'minimax',
    group: 'china',
    label: 'MiniMax',
    protocols: ['chat-completions', 'responses'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointMinimaxChina',
        baseUrl: 'https://api.minimax.cn/v1',
        apiKeyUrl: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointMinimaxGlobal',
        baseUrl: 'https://api.minimax.io/v1',
        apiKeyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
      },
    ],
  },
  {
    id: 'moonshot',
    group: 'china',
    label: 'Moonshot AI (Kimi)',
    protocols: ['chat-completions', 'responses'],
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
    id: 'alibaba-model-studio',
    group: 'china',
    label: 'Alibaba Cloud Model Studio (Qwen)',
    labelKey: 'settings.modelSettings.providerAlibabaModelStudio',
    protocols: ['chat-completions', 'responses'],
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
  {
    id: 'volcengine-ark',
    group: 'china',
    label: 'Volcengine Ark / BytePlus',
    labelKey: 'settings.modelSettings.providerVolcengineArk',
    protocols: ['chat-completions', 'responses'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointVolcengineChina',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        apiKeyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointByteplusGlobal',
        baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3',
        apiKeyUrl: 'https://console.byteplus.com/ark/region:ark+ap-southeast-1/apiKey',
      },
    ],
  },
  {
    id: 'stepfun',
    group: 'china',
    label: 'StepFun',
    labelKey: 'settings.modelSettings.providerStepfun',
    protocols: ['chat-completions', 'responses'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointStepfunChina',
        baseUrl: 'https://api.stepfun.com/v1',
        apiKeyUrl: 'https://platform.stepfun.com/interface-key',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointStepfunGlobal',
        baseUrl: 'https://api.stepfun.ai/v1',
        apiKeyUrl: 'https://platform.stepfun.ai/interface-key',
      },
    ],
  },
  {
    id: 'xiaomi-mimo',
    group: 'china',
    label: 'Xiaomi MiMo',
    labelKey: 'settings.modelSettings.providerXiaomiMimo',
    protocols: ['chat-completions'],
    baseUrl: 'https://api.xiaomimimo.com/v1',
    apiKeyUrl: 'https://platform.xiaomimimo.com/#/console/api-keys',
  },
  {
    id: 'tencent-hunyuan',
    group: 'china',
    label: 'Tencent Hunyuan',
    labelKey: 'settings.modelSettings.providerTencentHunyuan',
    protocols: ['chat-completions'],
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    apiKeyUrl: 'https://console.cloud.tencent.com/hunyuan/api-key',
  },
  {
    id: 'siliconflow',
    group: 'china',
    label: 'SiliconFlow',
    protocols: ['chat-completions'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointSiliconFlowChina',
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointSiliconFlowGlobal',
        baseUrl: 'https://api.siliconflow.com/v1',
        apiKeyUrl: 'https://cloud.siliconflow.com/account/ak',
      },
    ],
  },
  {
    id: 'glm-coding-plan',
    group: 'coding-plan',
    label: 'GLM / Z.AI Coding Plan',
    labelKey: 'settings.modelSettings.providerGlmCodingPlan',
    protocols: ['chat-completions'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointZhipuChina',
        baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
        apiKeyUrl: 'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointZaiGlobal',
        baseUrl: 'https://api.z.ai/api/coding/paas/v4',
        apiKeyUrl: 'https://z.ai/manage-apikey/apikey-list',
      },
    ],
  },
  {
    id: 'alibaba-coding-plan',
    group: 'coding-plan',
    label: 'Alibaba Cloud Coding Plan',
    labelKey: 'settings.modelSettings.providerAlibabaCodingPlan',
    protocols: ['chat-completions'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointAlibabaCodingChina',
        baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
        apiKeyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointAlibabaCodingGlobal',
        baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1',
        apiKeyUrl: alibabaInternationalApiKeyUrl,
      },
    ],
  },
  {
    id: 'volcengine-coding-plan',
    group: 'coding-plan',
    label: 'Volcengine Ark Coding Plan',
    labelKey: 'settings.modelSettings.providerVolcengineCodingPlan',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    apiKeyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
  },
  {
    id: 'stepfun-step-plan',
    group: 'coding-plan',
    label: 'StepFun Step Plan',
    labelKey: 'settings.modelSettings.providerStepfunPlan',
    protocols: ['chat-completions'],
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointStepfunChina',
        baseUrl: 'https://api.stepfun.com/step_plan/v1',
        apiKeyUrl: 'https://platform.stepfun.com/interface-key',
      },
      {
        id: 'global',
        labelKey: 'settings.modelSettings.endpointStepfunGlobal',
        baseUrl: 'https://api.stepfun.ai/step_plan/v1',
        apiKeyUrl: 'https://platform.stepfun.ai/interface-key',
      },
    ],
  },
  {
    id: 'xiaomi-token-plan',
    group: 'coding-plan',
    label: 'Xiaomi Token Plan',
    labelKey: 'settings.modelSettings.providerXiaomiTokenPlan',
    protocols: ['chat-completions'],
    apiKeyUrl: 'https://platform.xiaomimimo.com/#/console/api-keys',
    endpoints: [
      {
        id: 'china',
        labelKey: 'settings.modelSettings.endpointChinaRegion',
        baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
      },
      {
        id: 'singapore',
        labelKey: 'settings.modelSettings.endpointSingapore',
        baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
      },
      {
        id: 'europe',
        labelKey: 'settings.modelSettings.endpointEuropeRegion',
        baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
      },
    ],
  },
  {
    id: 'openrouter',
    group: 'gateway',
    label: 'OpenRouter',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'vercel-ai-gateway',
    group: 'gateway',
    label: 'Vercel AI Gateway',
    protocols: ['chat-completions'],
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    apiKeyUrl: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys',
  },
  {
    id: 'huggingface',
    group: 'gateway',
    label: 'Hugging Face',
    protocols: ['chat-completions', 'responses'],
    baseUrl: 'https://router.huggingface.co/v1',
    apiKeyUrl: 'https://huggingface.co/settings/tokens',
  },
];

const providerGroupLabels = {
  global: 'settings.modelSettings.providerGroupGlobal',
  china: 'settings.modelSettings.providerGroupChina',
  'coding-plan': 'settings.modelSettings.providerGroupCodingPlan',
  gateway: 'settings.modelSettings.providerGroupGateway',
} as const satisfies Record<ModelProviderGroup, MessageKey>;

export function providerGroupLabelKey(group: ModelProviderGroup) {
  return providerGroupLabels[group];
}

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

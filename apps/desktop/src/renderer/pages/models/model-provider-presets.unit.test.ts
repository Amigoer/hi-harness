import assert from 'node:assert/strict';
import test from 'node:test';
import { en, zhCN } from '../../i18n/locale-messages.js';
import {
  defaultProtocolForPreset,
  isValidWorkspaceId,
  MODEL_PROVIDER_PRESETS,
  presetsForProtocols,
  providerGroupLabelKey,
  type ModelProviderGroup,
  resolvePresetApiKeyUrl,
  resolvePresetBaseUrl,
} from './model-provider-presets.js';

function provider(id: string) {
  const preset = MODEL_PROVIDER_PRESETS.find((preset) => preset.id === id);
  assert.ok(preset);
  return preset;
}

const providerGroups = {
  global: [
    'openai',
    'xai',
    'gemini',
    'mistral',
    'groq',
    'together',
    'fireworks',
    'cerebras',
    'deepinfra',
    'nvidia-nim',
    'ollama-cloud',
  ],
  china: [
    'deepseek',
    'zhipu-glm',
    'minimax',
    'moonshot',
    'alibaba-model-studio',
    'volcengine-ark',
    'stepfun',
    'xiaomi-mimo',
    'tencent-hunyuan',
    'siliconflow',
  ],
  'coding-plan': [
    'glm-coding-plan',
    'alibaba-coding-plan',
    'volcengine-coding-plan',
    'stepfun-step-plan',
    'xiaomi-token-plan',
  ],
  gateway: ['openrouter', 'vercel-ai-gateway', 'huggingface'],
} satisfies Record<ModelProviderGroup, string[]>;

test('the catalog contains 29 provider presets in group and display order', () => {
  assert.equal(MODEL_PROVIDER_PRESETS.length, 29);
  assert.deepEqual(
    MODEL_PROVIDER_PRESETS.map(({ group, id }) => [group, id]),
    Object.entries(providerGroups).flatMap(([group, ids]) => ids.map((id) => [group, id])),
  );
});

test('provider groups have localized titles in both languages', () => {
  const labels = [
    ['global', '国际主流', 'Global providers'],
    ['china', '国内主流', 'China providers'],
    ['coding-plan', '编码订阅套餐', 'Coding & Token plans'],
    ['gateway', '聚合网关', 'Routers & gateways'],
  ] as const;
  for (const [group, chinese, english] of labels) {
    const key = providerGroupLabelKey(group);
    assert.equal(zhCN[key], chinese);
    assert.equal(en[key], english);
  }
});

test('provider presets are ordered and limited to the protocols supported by the runtime', () => {
  assert.deepEqual(
    presetsForProtocols(['responses']).map(({ id }) => id),
    [
      'openai',
      'xai',
      'mistral',
      'groq',
      'together',
      'fireworks',
      'deepinfra',
      'ollama-cloud',
      'deepseek',
      'minimax',
      'moonshot',
      'alibaba-model-studio',
      'volcengine-ark',
      'stepfun',
      'volcengine-coding-plan',
      'openrouter',
      'huggingface',
    ],
  );
  const piProtocols = ['responses', 'chat-completions'] as const;
  const piPresets = presetsForProtocols(piProtocols);
  assert.deepEqual(
    piPresets.map(({ id }) => id),
    Object.values(providerGroups).flat(),
  );
  for (const preset of piPresets) {
    const expected =
      preset.id === 'openai' || preset.id === 'xai' ? 'responses' : 'chat-completions';
    assert.equal(defaultProtocolForPreset(preset, piProtocols), expected, preset.id);
  }
  const openRouter = provider('openrouter');
  assert.equal(defaultProtocolForPreset(openRouter, ['responses']), 'responses');
  assert.equal(
    defaultProtocolForPreset(openRouter, ['responses', 'chat-completions']),
    'chat-completions',
  );
  assert.equal(defaultProtocolForPreset(provider('gemini'), ['responses']), undefined);
});

test('catalog URLs resolve for a single endpoint and both Moonshot sites', () => {
  assert.equal(
    resolvePresetBaseUrl(provider('gemini')),
    'https://generativelanguage.googleapis.com/v1beta/openai',
  );
  assert.equal(resolvePresetBaseUrl(provider('deepseek')), 'https://api.deepseek.com');
  const moonshot = provider('moonshot');
  assert.equal(resolvePresetBaseUrl(moonshot), 'https://api.moonshot.ai/v1');
  assert.equal(resolvePresetBaseUrl(moonshot, 'global'), 'https://api.moonshot.ai/v1');
  assert.equal(resolvePresetBaseUrl(moonshot, 'china'), 'https://api.moonshot.cn/v1');
  assert.equal(resolvePresetBaseUrl(moonshot, 'unknown'), undefined);
});

test('Alibaba Cloud URLs resolve for every region and validate workspace host labels', () => {
  const alibaba = provider('alibaba-model-studio');
  for (const [endpoint, sharedHost, workspaceRegion] of [
    ['beijing', 'dashscope.aliyuncs.com', 'cn-beijing'],
    ['singapore', 'dashscope-intl.aliyuncs.com', 'ap-southeast-1'],
    ['us-virginia', 'dashscope-us.aliyuncs.com', 'us-east-1'],
  ] as const) {
    assert.equal(
      resolvePresetBaseUrl(alibaba, endpoint, ''),
      `https://${sharedHost}/compatible-mode/v1`,
    );
    assert.equal(
      resolvePresetBaseUrl(alibaba, endpoint, 'llm-123'),
      `https://llm-123.${workspaceRegion}.maas.aliyuncs.com/compatible-mode/v1`,
    );
  }
  assert.equal(resolvePresetBaseUrl(alibaba), 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.ok(isValidWorkspaceId('a'));
  assert.ok(isValidWorkspaceId('1'));
  for (const invalid of [
    '-llm',
    'llm-',
    'LLM',
    'llm_123',
    'llm/123',
    'llm.example',
    ' llm',
    'llm\n',
  ]) {
    assert.equal(isValidWorkspaceId(invalid), false);
    assert.equal(resolvePresetBaseUrl(alibaba, 'beijing', invalid), undefined);
  }
});

test('API key links resolve for all providers and their sites or regions', () => {
  const singleEndpointLinks = {
    openai: 'https://platform.openai.com/api-keys',
    xai: 'https://console.x.ai/',
    deepseek: 'https://platform.deepseek.com/api_keys',
    mistral: 'https://console.mistral.ai/api-keys',
    groq: 'https://console.groq.com/keys',
    together: 'https://api.together.ai/settings/api-keys',
    fireworks: 'https://fireworks.ai/account/api-keys',
    cerebras: 'https://cloud.cerebras.ai/',
    deepinfra: 'https://deepinfra.com/dash/api_keys',
    'nvidia-nim': 'https://build.nvidia.com/settings/api-keys',
    'ollama-cloud': 'https://ollama.com/settings/keys',
    'xiaomi-mimo': 'https://platform.xiaomimimo.com/#/console/api-keys',
    'tencent-hunyuan': 'https://console.cloud.tencent.com/hunyuan/api-key',
    'volcengine-coding-plan': 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    'vercel-ai-gateway': 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys',
    huggingface: 'https://huggingface.co/settings/tokens',
    siliconflow: 'https://cloud.siliconflow.cn/account/ak',
    gemini: 'https://aistudio.google.com/apikey',
    openrouter: 'https://openrouter.ai/keys',
  };
  for (const [id, link] of Object.entries(singleEndpointLinks)) {
    assert.equal(resolvePresetApiKeyUrl(provider(id)), link);
  }
  for (const site of ['global', 'china']) {
    assert.equal(
      resolvePresetApiKeyUrl(provider('moonshot'), site),
      'https://platform.kimi.com/console/api-keys',
    );
  }
  const alibaba = provider('alibaba-model-studio');
  assert.equal(
    resolvePresetApiKeyUrl(alibaba, 'beijing'),
    'https://bailian.console.aliyun.com/?tab=model#/api-key',
  );
  for (const region of ['singapore', 'us-virginia']) {
    assert.equal(
      resolvePresetApiKeyUrl(alibaba, region),
      'https://modelstudio.console.alibabacloud.com/model/settings/api-key',
    );
  }
});

test('multi-site providers resolve the default site and each endpoint and key link', () => {
  const endpoints = {
    'zhipu-glm': [
      [
        'china',
        'https://open.bigmodel.cn/api/paas/v4',
        'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys',
      ],
      ['global', 'https://api.z.ai/api/paas/v4', 'https://z.ai/manage-apikey/apikey-list'],
    ],
    minimax: [
      [
        'china',
        'https://api.minimax.cn/v1',
        'https://platform.minimax.cn/user-center/basic-information/interface-key',
      ],
      [
        'global',
        'https://api.minimax.io/v1',
        'https://platform.minimax.io/user-center/basic-information/interface-key',
      ],
    ],
    'volcengine-ark': [
      [
        'china',
        'https://ark.cn-beijing.volces.com/api/v3',
        'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
      ],
      [
        'global',
        'https://ark.ap-southeast.bytepluses.com/api/v3',
        'https://console.byteplus.com/ark/region:ark+ap-southeast-1/apiKey',
      ],
    ],
    stepfun: [
      ['china', 'https://api.stepfun.com/v1', 'https://platform.stepfun.com/interface-key'],
      ['global', 'https://api.stepfun.ai/v1', 'https://platform.stepfun.ai/interface-key'],
    ],
    siliconflow: [
      ['china', 'https://api.siliconflow.cn/v1', 'https://cloud.siliconflow.cn/account/ak'],
      ['global', 'https://api.siliconflow.com/v1', 'https://cloud.siliconflow.com/account/ak'],
    ],
    'glm-coding-plan': [
      [
        'china',
        'https://open.bigmodel.cn/api/coding/paas/v4',
        'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys',
      ],
      ['global', 'https://api.z.ai/api/coding/paas/v4', 'https://z.ai/manage-apikey/apikey-list'],
    ],
    'alibaba-coding-plan': [
      [
        'china',
        'https://coding.dashscope.aliyuncs.com/v1',
        'https://bailian.console.aliyun.com/?tab=model#/api-key',
      ],
      [
        'global',
        'https://coding-intl.dashscope.aliyuncs.com/v1',
        'https://modelstudio.console.alibabacloud.com/model/settings/api-key',
      ],
    ],
    'stepfun-step-plan': [
      [
        'china',
        'https://api.stepfun.com/step_plan/v1',
        'https://platform.stepfun.com/interface-key',
      ],
      [
        'global',
        'https://api.stepfun.ai/step_plan/v1',
        'https://platform.stepfun.ai/interface-key',
      ],
    ],
    'xiaomi-token-plan': [
      [
        'china',
        'https://token-plan-cn.xiaomimimo.com/v1',
        'https://platform.xiaomimimo.com/#/console/api-keys',
      ],
      [
        'singapore',
        'https://token-plan-sgp.xiaomimimo.com/v1',
        'https://platform.xiaomimimo.com/#/console/api-keys',
      ],
      [
        'europe',
        'https://token-plan-ams.xiaomimimo.com/v1',
        'https://platform.xiaomimimo.com/#/console/api-keys',
      ],
    ],
  } as const;
  for (const [id, sites] of Object.entries(endpoints)) {
    const preset = provider(id);
    assert.deepEqual(
      preset.endpoints?.map((site) => site.id),
      sites.map(([site]) => site),
      id,
    );
    assert.equal(resolvePresetBaseUrl(preset), sites[0][1], id);
    assert.equal(resolvePresetApiKeyUrl(preset), sites[0][2], id);
    for (const [site, url, link] of sites) {
      assert.equal(resolvePresetBaseUrl(preset, site), url, `${id} / ${site}`);
      assert.equal(resolvePresetApiKeyUrl(preset, site), link, `${id} / ${site}`);
    }
  }
});

test('provider IDs and base URLs are unique and base URLs have no trailing slash', () => {
  const ids = new Set<string>();
  const urls = new Set<string>();
  for (const preset of MODEL_PROVIDER_PRESETS) {
    assert.equal(ids.has(preset.id), false, preset.id);
    ids.add(preset.id);
    const baseUrls = preset.endpoints?.map((endpoint) => endpoint.baseUrl) ?? [preset.baseUrl];
    for (const url of baseUrls) {
      assert.ok(url, preset.id);
      assert.equal(url.endsWith('/'), false, url);
      assert.equal(urls.has(url), false, url);
      urls.add(url);
    }
  }
});

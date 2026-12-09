import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultProtocolForPreset,
  isValidWorkspaceId,
  MODEL_PROVIDER_PRESETS,
  presetsForProtocols,
  resolvePresetApiKeyUrl,
  resolvePresetBaseUrl,
} from './model-provider-presets.js';

function provider(id: string) {
  const preset = MODEL_PROVIDER_PRESETS.find((preset) => preset.id === id);
  assert.ok(preset);
  return preset;
}

test('provider presets are ordered and limited to the protocols supported by the runtime', () => {
  assert.deepEqual(
    presetsForProtocols(['responses']).map(({ id }) => id),
    ['openai', 'xai', 'openrouter'],
  );
  assert.deepEqual(
    presetsForProtocols(['responses', 'chat-completions']).map(({ id }) => id),
    [
      'openai',
      'xai',
      'deepseek',
      'siliconflow',
      'gemini',
      'moonshot',
      'openrouter',
      'alibaba-model-studio',
    ],
  );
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

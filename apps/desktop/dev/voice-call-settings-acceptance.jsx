import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { client } from '../src/renderer/host/chat-client.js';
import { initializeLanguage, t } from '../src/renderer/i18n/locale.js';
import { VoiceCallSettings } from '../src/renderer/pages/settings/voice-call-settings.js';
import { DesktopToastLayer } from '../src/renderer/ui/result-toast.js';

const providerCatalog = [
  {
    id: 'twilio',
    name: 'Twilio',
    fields: [
      { key: 'accountSid', label: 'Account SID', kind: 'text', required: true },
      { key: 'fromNumber', label: 'From Number', kind: 'tel', required: true },
      { key: 'authToken', label: 'Auth Token', kind: 'secret', required: true },
    ],
  },
  {
    id: 'webhook',
    name: 'HTTP Webhook',
    localization: { 'zh-CN': { name: 'HTTP Webhook' } },
    fields: [
      {
        key: 'url',
        label: 'Webhook URL',
        kind: 'url',
        required: true,
        localization: { 'zh-CN': { label: 'Webhook URL' } },
      },
      {
        key: 'signingSecret',
        label: 'Signing Secret',
        kind: 'secret',
        required: false,
        localization: { 'zh-CN': { label: '签名密钥' } },
      },
    ],
  },
];

function setNativeInputValue(input, value) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor.set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function findRow(labelText) {
  const row = [...document.querySelectorAll('.settings-form-row')].find(
    (item) => item.querySelector('h3')?.textContent === labelText,
  );
  if (!row) throw new Error('Missing row: ' + labelText);
  return row;
}

async function selectChoice(rowLabel, value) {
  const row = findRow(rowLabel);
  const select = row.querySelector('select');
  if (!select) throw new Error('Missing select in row: ' + rowLabel);
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function findFieldInput(labelText) {
  const label = [...document.querySelectorAll('.voice-call-field')].find((el) =>
    el.textContent?.includes(labelText),
  );
  const input = label?.querySelector('input');
  if (!input) throw new Error('Missing field input: ' + labelText);
  return input;
}

function findButton(text) {
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent === text);
  if (!button) throw new Error('Missing button: ' + text);
  return button;
}

async function verify(language) {
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();

  let savedSettings = {
    enabled: false,
    phoneNumber: '+14155550199',
    phoneNumberVerified: true,
    locale: 'en',
    provider: {
      id: 'twilio',
      config: { accountSid: 'AC11111111111111111111111111111111', fromNumber: '+15550001111' },
      configuredSecrets: { authToken: true },
    },
    events: {
      approvalPending: true,
      approvalDelayMinutes: 10,
      urgentAlert: true,
      taskAttention: false,
    },
    quietHours: {
      mode: 'inherit',
      quietStart: 22,
      quietStartMinute: 0,
      quietEnd: 8,
      quietEndMinute: 0,
    },
  };

  const writes = [];
  client.voiceCallProviders = async () => providerCatalog;
  client.voiceCallSettings = async () => structuredClone(savedSettings);
  client.voiceCallRecords = async () => ({ items: [] });
  client.saveVoiceCallSettings = async (update) => {
    writes.push(structuredClone(update));
    if ('locale' in update && update.locale) {
      savedSettings = { ...savedSettings, locale: update.locale };
    }
    if ('phoneNumber' in update) {
      savedSettings = {
        ...savedSettings,
        phoneNumber: update.phoneNumber ?? null,
        phoneNumberVerified: false,
      };
    }
    if ('provider' in update && update.provider) {
      const configuredSecrets = {};
      for (const [k, v] of Object.entries(update.provider.secrets ?? {})) {
        if (v) configuredSecrets[k] = true;
      }
      savedSettings = {
        ...savedSettings,
        phoneNumberVerified: false,
        provider: {
          id: update.provider.id,
          config: { ...(update.provider.config ?? {}) },
          configuredSecrets,
        },
      };
    }
    return structuredClone(savedSettings);
  };

  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () => {
      root.render(
        <>
          <VoiceCallSettings />
          <DesktopToastLayer />
        </>,
      );
    });

    // 1. Select a new provider (webhook) and enter unsaved config + secret drafts.
    await selectChoice(t('settings.voiceCall.provider'), 'webhook');

    const urlLabel = 'Webhook URL';
    const secretLabel = language === 'zh-CN' ? '签名密钥' : 'Signing Secret';
    await act(async () => {
      setNativeInputValue(findFieldInput(urlLabel), 'https://voice.example.test/call');
      setNativeInputValue(findFieldInput(secretLabel), 'draft-secret-123');
    });

    // 2. Save a separate setting (call language) BEFORE clicking Save provider.
    await selectChoice(t('settings.voiceCall.locale'), 'zh-CN');

    const providerSelect = findRow(t('settings.voiceCall.provider')).querySelector('select');
    const localeSelect = findRow(t('settings.voiceCall.locale')).querySelector('select');
    if (localeSelect.value !== 'zh-CN') {
      throw new Error('Expected saved locale to update to zh-CN, got ' + localeSelect.value);
    }
    if (providerSelect.value !== 'webhook') {
      throw new Error(
        'Saving locale reset selected provider from webhook to ' + providerSelect.value,
      );
    }
    if (findFieldInput(urlLabel).value !== 'https://voice.example.test/call') {
      throw new Error('Saving locale cleared unsaved provider URL draft');
    }
    if (findFieldInput(secretLabel).value !== 'draft-secret-123') {
      throw new Error('Saving locale cleared unsaved provider secret draft');
    }

    // 3. Edit phone draft without saving it, then click Save provider:
    //    provider secret draft clears, but unsaved phone draft stays intact.
    const phoneInput = document.querySelector(
      `input[aria-label="${t('settings.voiceCall.phoneNumber')}"]`,
    );
    if (!phoneInput) throw new Error('Missing phone input');
    await act(async () => {
      setNativeInputValue(phoneInput, '+14155550999');
    });
    await act(async () => {
      findButton(t('settings.voiceCall.saveProvider')).click();
    });

    if (phoneInput.value !== '+14155550999') {
      throw new Error('Saving provider reset unsaved phone draft: ' + phoneInput.value);
    }
    if (findFieldInput(urlLabel).value !== 'https://voice.example.test/call') {
      throw new Error('Saved provider URL should remain in field');
    }
    if (findFieldInput(secretLabel).value !== '') {
      throw new Error('Saved provider secret draft should clear after saving provider');
    }

    // 4. Switch to twilio, type an unsaved config draft, and click Save phone:
    //    phone saves while unsaved twilio draft stays intact.
    await selectChoice(t('settings.voiceCall.provider'), 'twilio');
    await act(async () => {
      setNativeInputValue(findFieldInput('Account SID'), 'AC99999999999999999999999999999999');
    });
    await act(async () => {
      findButton(t('settings.voiceCall.save')).click();
    });

    if (
      findRow(t('settings.voiceCall.provider')).querySelector('select').value !== 'twilio' ||
      findFieldInput('Account SID').value !== 'AC99999999999999999999999999999999'
    ) {
      throw new Error('Saving phone number reset unsaved provider selection or config draft');
    }

    if (writes.length !== 3) {
      throw new Error('Expected 3 settings saves, got ' + writes.length);
    }
  } finally {
    await act(async () => root.unmount());
  }
}

window.IS_REACT_ACT_ENVIRONMENT = true;
for (const language of ['en', 'zh-CN']) await verify(language);
document.documentElement.dataset.verification = 'passed';

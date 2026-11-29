import { z } from 'zod';
import { decisionHttpFields, type DecisionProviderPlugin } from '@hh/plugin-sdk';
import {
  createJevDecisionProvider,
  createJevChatCompletionsDecisionProvider,
} from '@hh/jev-client';

const schema = z.strictObject({
  ...decisionHttpFields,
  model: z
    .string()
    .refine((value) => value.trim().length > 0)
    .optional(),
});
function parseConfig(value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new Error(
      'Invalid decision configuration fields: ' +
        [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'root')))].join(
          ', ',
        ),
    );
  return parsed.data;
}

export const decisionPlugins: readonly DecisionProviderPlugin[] = [
  {
    manifest: {
      id: 'jev',
      name: 'JEV 判断服务',
      description: '接入 JEV System One 服务，判断通知、邮件等事件应立即处理、继续等待或仅记录。',
      kind: 'decision',
      localization: {
        defaultLocale: 'zh-CN',
        translations: {
          en: {
            name: 'JEV decision service',
            description:
              'Use JEV System One to decide whether to act on notifications and email now, wait, or keep a record.',
          },
        },
      },
      version: '0.0.0',
      contractVersion: 1,
      implementation: 'implemented',
    },
    parseConfig,
    desktop: {
      label: 'JEV System One',
      description: '接入支持 JEV System One 协议的服务。',
      authentication: 'token',
      defaultModel: 'jev-latest',
      modelOptional: true,
    },
    create: (config) => createJevDecisionProvider(schema.parse(config)),
  },
  {
    manifest: {
      id: 'jev-chat-completions',
      name: 'JEV Chat Completions 判断服务',
      description:
        '通过 Chat Completions 接口接入 JEV，判断通知、邮件等事件应立即处理、继续等待或仅记录。',
      kind: 'decision',
      localization: {
        defaultLocale: 'zh-CN',
        translations: {
          en: {
            name: 'JEV Chat Completions decision service',
            description:
              'Use JEV through Chat Completions to decide whether to act on notifications and email now, wait, or keep a record.',
          },
        },
      },
      version: '0.0.0',
      contractVersion: 1,
      implementation: 'implemented',
    },
    parseConfig,
    desktop: {
      label: 'JEV Chat Completions',
      description: '接入支持 JEV questions 扩展的 Chat Completions 服务。',
      authentication: 'token',
      defaultModel: 'jev',
      modelOptional: true,
    },
    create: (config) => createJevChatCompletionsDecisionProvider(schema.parse(config)),
  },
];

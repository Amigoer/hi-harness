import {
  ApplicationError,
  type JsonValue,
  type RequestContext,
  type ToolInvocation,
} from '@hh/contracts';
import type { PluginDefinition, PluginHostContext } from '@hh/plugin-sdk';
import { browserToolDefinition } from './definition.js';
export { browserToolDefinition };
// The local distribution binds the installed manifest to the companion for its own service instance.
interface BrowserToolConnection {
  paired(context: RequestContext): boolean;
  invoke(context: RequestContext, call: ToolInvocation): Promise<JsonValue>;
}
export const hiHarnessChromePlugin = {
  manifest: {
    id: 'hi-harness-chrome',
    kind: 'extension',
    name: 'hi harness for Chrome',
    version: '1.0.0',
    description: 'Use your paired browser extension to read pages and preview text.',
    localization: {
      defaultLocale: 'en',
      translations: {
        'zh-CN': {
          name: '小嗨浏览器助手',
          description: '连接已安装的浏览器扩展，读取页面并原位预览文字。',
        },
      },
    },
    contractVersion: 1,
    implementation: 'implemented',
    capabilities: ['tools:register'],
  },
  tools: [browserToolDefinition],
  async create(api: PluginHostContext, current?: () => BrowserToolConnection | undefined) {
    api.tools.register(
      browserToolDefinition,
      (call) => {
        const connection = current?.();
        if (!connection) throw new ApplicationError('forbidden', 'Pairing required');
        return connection.invoke(api.request, call);
      },
      async () => current?.()?.paired(api.request) ?? false,
    );
  },
} satisfies PluginDefinition;

import { ApplicationError, pluginInstallCommand, type RequestContext } from '@hh/contracts';
import type { ConversationService } from '@hh/conversations';
import type { PluginHost } from '@hh/plugin-sdk';

export async function installFromChat(
  context: RequestContext,
  input: { conversationId: string; clientMessageId: string; text: string },
  conversations: ConversationService,
  plugins: PluginHost,
  language: 'en' | 'zh-CN',
) {
  const spec = pluginInstallCommand(input.text);
  if (!spec || (await conversations.main(context)).conversationId !== input.conversationId)
    throw new ApplicationError(
      'invalid_request',
      'Expected a plugin installation command in main chat',
    );
  // Record the command with the ordinary client id, without starting or steering a model turn.
  const receipt = await conversations.deliver(context, { ...input, wake: 'next', steer: false });
  if (receipt.duplicate) return;
  const zh = language === 'zh-CN';
  let text;
  try {
    const installed = await plugins.install(context, spec);
    const label = installed.name + '@' + installed.version + ' (' + installed.pluginId + ')';
    text = zh
      ? '已安装并启用 ' + label + '，现在就可以使用。'
      : 'Installed and enabled ' + label + '. It is ready to use.';
  } catch (error) {
    const code = error instanceof ApplicationError ? error.code : 'unavailable';
    text = zh
      ? '插件 ' + spec + ' 安装失败（' + code + '）。'
      : 'Could not install ' + spec + ' (' + code + ').';
  }
  await conversations.appendExternalMessage(context, {
    conversationId: input.conversationId,
    messageKey: 'install-' + receipt.message.messageId,
    text,
    sourceRef: 'plugin-install:' + receipt.message.messageId,
  });
}

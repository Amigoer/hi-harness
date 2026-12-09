import { createPromptService } from '@hh/prompts';
import type { RuntimeConversationOptions } from './chat-api.js';
import type { ConversationDependencies } from './ports.js';

function excerpt(text: string) {
  return text.length <= 2400 ? text : text.slice(0, 1200) + '\n…\n' + text.slice(-1200);
}

export function sidechatTitleGenerator(
  options: Pick<
    RuntimeConversationOptions,
    'runtimes' | 'completeConfiguredTitleModel' | 'modelUsage'
  >,
): NonNullable<ConversationDependencies['generateSidechatTitle']> {
  return async (context, exchange, signal) => {
    let model = exchange.model;
    if (!model) {
      // The turn used its native default. Keep the exchange with that profile.
      const available = (
        await options.runtimes.nativeInferenceModels(context, exchange.profileId)
      ).filter((item) => item.source === 'native' && item.available !== false);
      model = available.find((item) => item.isDefault) ?? available[0];
    }
    if (!model || signal.aborted) return;
    const { text: prompt } = await createPromptService().render({
      id: 'conversation.sidechat-title',
      version: '1.0.0',
      variables: {
        exchange: JSON.stringify({
          user: excerpt(exchange.user),
          assistant: excerpt(exchange.assistant),
        }),
      },
    });
    const request = {
      model: model.id,
      prompt,
      signal,
      maxOutputTokens: 80,
      namespace: 'sidechat-title',
    };
    const complete = async () => {
      signal.throwIfAborted();
      if (model.configurationId || model.accountProviderId)
        return options.completeConfiguredTitleModel?.(context, {
          ...request,
          ...(model.configurationId && { configurationId: model.configurationId }),
          ...(model.accountProviderId && { accountProviderId: model.accountProviderId }),
        });
      return options.runtimes.complete(context, exchange.profileId, {
        ...request,
        ...(model.provider && { provider: model.provider }),
      });
    };
    return options.modelUsage
      ? options.modelUsage.observe(
          context,
          {
            id: 'sidechat-title:' + exchange.conversationId,
            scenario: 'side_chat',
            source: 'background',
            sessionId: exchange.conversationId,
            title: 'Side chat title',
          },
          complete,
        )
      : complete();
  };
}

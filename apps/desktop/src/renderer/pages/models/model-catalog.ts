import { t } from '../../i18n/locale.js';
import type { RuntimeModel } from '@hh/contracts';
export { runtimeModelKey as modelKey } from '@hh/contracts/model';
import type { MessageKey } from '../../i18n/locale-messages.js';

const levels: Record<string, MessageKey> = {
  default: 'desktop.modelPicker.defaultEffort',
  minimal: 'desktop.modelPicker.minimal',
  low: 'desktop.modelPicker.low',
  medium: 'desktop.modelPicker.medium',
  high: 'desktop.modelPicker.high',
  xhigh: 'desktop.modelPicker.xhigh',
  max: 'desktop.modelPicker.max',
  ultra: 'desktop.modelPicker.ultra',
  none: 'desktop.modelPicker.none',
};
export const reasoningLabel = (level: string) => (levels[level] ? t(levels[level]) : level);

export function modelSourceLabel(model: RuntimeModel) {
  if (model.source === 'native' && model.sourceName) return model.sourceName;
  if (model.source === 'native') return t('desktop.chat.nativeRuntimeModel');
  if (model.configurationId && !model.accountProviderId) return t('desktop.chat.customService');
  return model.sourceName ?? t('desktop.chat.customService');
}

export interface ModelCatalog {
  profileId: string;
  items: RuntimeModel[];
  error?: string;
}

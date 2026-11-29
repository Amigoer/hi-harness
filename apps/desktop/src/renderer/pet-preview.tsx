import { t } from './locale.js';
import { useState } from 'react';
import { petActions, type PetAction, type PetCatalogItem } from '@hh/contracts';
import { PetSprite } from './pet-sprite.js';
import { UiSelect } from './ui-select.js';

const actionLabels: Record<PetAction, string> = {
  idle: t('settings.petPreview.idle'),
  working: t('settings.petPreview.working'),
  waiting: t('settings.petPreview.waiting'),
  failed: t('settings.petPreview.failed'),
  review: t('settings.petPreview.reviewResult'),
  greet: t('settings.petPreview.wave'),
  dragLeft: t('settings.petPreview.dragLeft'),
  dragRight: t('settings.petPreview.dragRight'),
  sleeping: t('settings.petPreview.sleeping'),
};
export function PetPreview({
  item,
  source,
  onError,
}: {
  item: PetCatalogItem;
  source?: string | ((path: string) => string);
  onError(): void;
}) {
  const definition = item.definition!;
  const [eventKey, setEventKey] = useState(0);
  const [action, setAction] = useState<PetAction>('idle');
  const [direction, setDirection] = useState<number>();
  return (
    <>
      <div className="pet-preview-stage">
        <PetSprite
          item={item}
          {...(source ? { source } : {})}
          action={action}
          eventKey={eventKey}
          {...(direction === undefined ? {} : { direction })}
          onError={onError}
        />
      </div>
      <div
        className="pet-action-buttons"
        role="group"
        aria-label={t('settings.petPreview.previewActions')}
      >
        {petActions.map((value) => (
          <button
            type="button"
            key={value}
            aria-pressed={action === value}
            onClick={() => {
              setDirection(undefined);
              setAction(value);
              setEventKey((n) => n + 1);
            }}
          >
            {actionLabels[value]}
          </button>
        ))}
      </div>
      {definition.lookDirections && (
        <div className="pet-look">
          <UiSelect
            label={t('settings.petPreview.gazeDirection')}
            accessibleLabel={t('settings.petPreview.previewGazeDirection')}
            value={direction === undefined ? 'action' : String(direction)}
            onChange={(value) => setDirection(value === 'action' ? undefined : Number(value))}
            options={[
              { value: 'action', label: t('settings.petPreview.playAction') },
              ...definition.lookDirections.map((_, index) => ({
                value: String(index),
                label:
                  index === 0
                    ? t('settings.petPreview.straightUp')
                    : t('settings.petPreview.clockwise', { degrees: index * 22.5 }),
              })),
            ]}
          />
        </div>
      )}
      <p className="pet-hint">{t('settings.petPreview.previewAnimationsIndependentlyOfCurrent')}</p>
    </>
  );
}

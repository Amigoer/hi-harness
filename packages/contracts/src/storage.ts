import { z } from 'zod';
import type { JsonValue } from './common.js';

const identifierSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);

export const storageInstanceTypeSchema = z.enum(['standard', 'auxiliary']);

export type StorageInstanceType = z.infer<typeof storageInstanceTypeSchema>;

export const storageInstanceFormatSchema = z.strictObject({
  format: z
    .string()
    .max(64)
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
  formatVersion: z.number().int().positive(),
});

export type StorageInstanceFormat = z.infer<typeof storageInstanceFormatSchema>;

export function formatStorageInstanceName(
  type: StorageInstanceType,
  format: string,
  formatVersion: number,
  sequence: number,
): string {
  const padded = String(Math.max(1, Math.trunc(sequence))).padStart(3, '0');
  return `${type}-${format}-v${formatVersion}-${padded}`;
}

export function parseStorageInstanceSequence(
  value: string,
  type: StorageInstanceType,
  format: string,
  formatVersion: number,
): number | null {
  const prefix = `${type}-${format}-v${formatVersion}-`;
  if (!value.startsWith(prefix)) return null;
  const suffix = value.slice(prefix.length);
  if (!/^\d{3,}$/.test(suffix)) return null;
  const parsed = Number(suffix);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

export const defaultStorageRetirementSchedule = { delayHours: 24, retainHours: 72 } as const;

export const storageRetirementScheduleSchema = z
  .strictObject({
    delayHours: z.number().int().nonnegative(),
    retainHours: z.number().int().min(1).optional(),
    retainPermanently: z.boolean().optional(),
  })
  .refine(
    (value) => value.retainPermanently === true || value.retainHours !== undefined,
    'Either retainHours or retainPermanently=true must be provided',
  )
  .refine(
    (value) => !(value.retainPermanently === true && value.retainHours !== undefined),
    'Cannot specify both retainPermanently=true and retainHours',
  );

export type StorageRetirementSchedule = z.infer<typeof storageRetirementScheduleSchema>;

const expectedMutationFields = {
  operationId: identifierSchema,
  expectedRevision: z.number().int().nonnegative(),
};

export const storageInstancesCommandSchema = z.union([
  z.strictObject({
    action: z.literal('list'),
  }),
  z.strictObject({
    ...expectedMutationFields,
    action: z.literal('create'),
    format: storageInstanceFormatSchema,
    type: storageInstanceTypeSchema.optional(),
    config: z.record(z.string(), z.json()),
    makePrimary: z.boolean().optional(),
  }),
  z.strictObject({
    ...expectedMutationFields,
    action: z.literal('requestPrimary'),
    targetId: identifierSchema,
    online: z.boolean().optional(),
  }),
  z.strictObject({
    ...expectedMutationFields,
    action: z.literal('retire'),
    targetId: identifierSchema,
    delayed: z.boolean().optional(),
    schedule: storageRetirementScheduleSchema.optional(),
  }),
  z
    .strictObject({
      ...expectedMutationFields,
      action: z.literal('updateSchedule'),
      targetId: identifierSchema,
      delayHours: z.number().int().nonnegative().optional(),
      retainHours: z.number().int().min(1).optional(),
      retainPermanently: z.boolean().optional(),
    })
    .refine(
      (value) =>
        value.delayHours !== undefined ||
        value.retainHours !== undefined ||
        value.retainPermanently !== undefined,
      'At least one of delayHours, retainHours, or retainPermanently must be provided',
    )
    .refine(
      (value) => !(value.retainPermanently === true && value.retainHours !== undefined),
      'Cannot specify both retainPermanently=true and retainHours',
    )
    .refine(
      (value) => !(value.retainPermanently === false && value.retainHours === undefined),
      'retainHours must be provided when disabling permanent retention',
    ),
  z.strictObject({
    ...expectedMutationFields,
    action: z.enum(['cleanup', 'dismissCleaned', 'retryCreate']),
    targetId: identifierSchema,
  }),
]);

export type StorageInstancesCommand = z.infer<typeof storageInstancesCommandSchema>;

export type StorageInstanceAction = Extract<
  StorageInstancesCommand,
  { targetId: string }
>['action'];

export type StorageInstanceLifecycleState =
  | 'provisioning'
  | 'syncing'
  | 'active'
  | 'needs_rebuild'
  | 'retiring'
  | 'retired'
  | 'cleaned';

export type StorageInstancePeerStatus = 'caught_up' | 'catching_up' | 'failed';

export interface StorageFormatView extends StorageInstanceFormat {
  readonly type?: StorageInstanceType;
  readonly displayName: string;
  readonly creatable?: boolean;
}

export interface StorageInstanceStats {
  readonly databaseCount: number;
  readonly tableCount: number;
  readonly totalBytes: number;
}

export interface StorageInstanceCleanupProof {
  readonly kind?: 'directory' | 'file';
  readonly targetPath: string;
  readonly fileKey: string;
  readonly capturedAt: string;
}

export interface StorageInstanceView extends StorageInstanceFormat {
  readonly id: string;
  readonly name: string;
  readonly type: StorageInstanceType;
  readonly state: StorageInstanceLifecycleState;
  readonly isPrimary: boolean;
  readonly isRemote: boolean;
  readonly peerStatus?: StorageInstancePeerStatus;
  readonly peerLag?: number;
  readonly actions: readonly StorageInstanceAction[];
  readonly onlinePrimaryAvailable?: boolean;
  readonly retireAt?: number;
  readonly cleanupAt?: number;
  readonly retainHours?: number;
  readonly retainPermanently?: boolean;
  readonly cleanupBlockedReason?: string;
  readonly directoryPath?: string;
  readonly stats?: StorageInstanceStats;
  readonly config?: Readonly<Record<string, JsonValue>>;
  readonly error?: string;
  readonly updatedAt: string;
}

export interface StorageInstancesSnapshot {
  readonly configRevision: number;
  readonly primaryStorageId: string;
  readonly pendingPrimaryStorageId?: string;
  readonly formats: readonly StorageFormatView[];
  readonly instances: readonly StorageInstanceView[];
}

export interface StorageInstancesResult {
  readonly snapshot: StorageInstancesSnapshot;
  readonly restartRequired?: true;
  readonly storageStartupOperationId?: string;
}

export interface StorageInstancesController {
  execute(command: StorageInstancesCommand): Promise<StorageInstancesResult>;
}

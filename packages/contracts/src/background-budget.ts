import type { RequestContext } from './common.js';
import type { ModelUsageSource } from './model-usage.js';

export const backgroundBudgetLimits = [
  10_000_000, 30_000_000, 60_000_000, 100_000_000, 200_000_000, 500_000_000, 1_000_000_000,
] as const;
/** null means unlimited; only automatic usage consumes this budget. */
export type BackgroundBudgetLimit = (typeof backgroundBudgetLimits)[number] | null;
export type BackgroundBudgetMergeLevel = 'normal' | 'restrained' | 'conservative';
export type BackgroundBudgetReminderStage = 'abundant' | 'restrained' | 'near_limit' | 'exhausted';
export interface BackgroundBudgetUsage {
  calls: number;
  usageCalls: number;
  /** null when no observation reported usage; coverage distinguishes empty from missing. */
  totalTokens: number | null;
}
export interface BackgroundBudgetUpdate {
  limit?: BackgroundBudgetLimit;
  /** IANA zone. Takes effect at the current cycle's end. */
  timezone?: string;
  remindersEnabled?: boolean;
  /** Local HH:mm, default 08:00. Editing does not clear existing spend. */
  resetTime?: string;
}
export interface BackgroundBudgetSnapshot {
  limit: BackgroundBudgetLimit;
  timezone: string;
  pendingTimezone: string | null;
  cycleStart: string;
  cycleEnd: string;
  remindersEnabled: boolean;
  resetTime: string;
  observedAt: string;
  /** Account-wide totals; the historical report's Agent/date filters do not apply. */
  usage: Record<ModelUsageSource, BackgroundBudgetUsage>;
  usedTokens: number | null;
  remainingTokens: number | null;
  usedRatio: number | null;
  /** Weighted elapsed cycle fraction: 08–20 weight 1, other hours weight 0.25. */
  timeProgress: number;
  aheadPercentagePoints: number | null;
  allowed: boolean;
  /** A real background admission was denied in this cycle. */
  pausedThisCycle?: boolean;
  mergeLevel: BackgroundBudgetMergeLevel;
  mergeWindowMs: number;
  reminderStage: BackgroundBudgetReminderStage;
  reason: 'unlimited' | 'within_budget' | 'ahead_of_time' | 'recovery_hold' | 'exhausted';
}
export interface BackgroundBudgetService {
  canStart(context: RequestContext): Promise<boolean>;
  /** Atomically claim the one system-notification attempt for the account cycle. */
  claimPauseNotification(context: RequestContext, cycleStart: string): Promise<boolean>;
  snapshot(context: RequestContext): Promise<BackgroundBudgetSnapshot>;
  update(context: RequestContext, input: BackgroundBudgetUpdate): Promise<BackgroundBudgetSnapshot>;
}

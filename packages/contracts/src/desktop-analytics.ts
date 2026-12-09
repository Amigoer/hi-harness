// Only semantic screen names cross this boundary. View keys and user content stay in the UI.
export interface DesktopAnalytics {
  onAppOpened(): void | Promise<void>;
  onScreenViewed(page: string): void | Promise<void>;
  onQuerySent(query: {
    page: 'chat' | 'goal_chat' | 'side_chat' | 'activity';
    type: 'message' | 'follow_up' | 'goal_attention';
  }): void | Promise<void>;
}

export interface DesktopAnalyticsContext {
  platform: 'desktop' | 'web';
  sessionId: string;
}

export type DesktopAnalyticsFactory = (
  context: DesktopAnalyticsContext,
) => Promise<DesktopAnalytics>;

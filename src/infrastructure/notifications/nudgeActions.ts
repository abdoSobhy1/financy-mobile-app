/**
 * Leaf module for Smart Nudge action identifiers.
 * Kept dependency-free so nudgeBackgroundTask (loaded at index.ts global
 * scope for headless execution) does not circularly import
 * notificationService, which imports the background-task registrar.
 */
export const NUDGE_ACTION_QUICK_REPLY = "NUDGE_QUICK_REPLY";
export const NUDGE_ACTION_QUICK_CASH = "NUDGE_QUICK_CASH";
export const NUDGE_ACTION_VOICE = "NUDGE_VOICE";
export const NUDGE_ACTION_CLEAN_DAY = "NUDGE_CLEAN_DAY";
export const NUDGE_ACTION_SNOOZE = "NUDGE_SNOOZE";
/** Dismissal identifiers delivered when customDismissAction is enabled. */
export const NUDGE_DISMISS_ACTION_IDS = new Set([
  "com.apple.UNNotificationDismissActionIdentifier",
  "expo.modules.notifications.actions.DISMISS",
]);

import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NotificationService, {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_ACTION_QUICK_REPLY,
  NUDGE_ACTION_SNOOZE,
  NUDGE_DISMISS_ACTION_IDS,
} from "./notificationService";

export const SMART_NUDGE_BACKGROUND_TASK = "FINANCY_SMART_NUDGE_BG_RESPONSE";
const HANDLED_RESPONSES_KEY = "@financy_handled_notif_responses_v1";

/**
 * Persistently deduplicates notification responses across background execution and
 * foreground cold-start replay so yesterday's tap never replays today.
 */
export async function claimNotificationResponseKey(responseKey: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(HANDLED_RESPONSES_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (list.includes(responseKey)) {
      return false;
    }
    const next = [...list.slice(-79), responseKey];
    await AsyncStorage.setItem(HANDLED_RESPONSES_KEY, JSON.stringify(next));
    return true;
  } catch {
    return true;
  }
}

/**
 * Defines the background notification response handler so "No Spend Today" and
 * "Snooze 2h" work reliably even when the app process is killed.
 */
if (typeof TaskManager.defineTask === "function") {
  try {
    TaskManager.defineTask(SMART_NUDGE_BACKGROUND_TASK, async ({ data, error }) => {
      if (error || !data) return;
      const response = (data as any).actionIdentifier
        ? (data as Notifications.NotificationResponse)
        : (data as any).notificationResponse;
      if (!response?.notification?.request) return;

      const actionId = String(response.actionIdentifier || "");
      const payload = (response.notification.request.content?.data || {}) as Record<string, any>;
      if (payload?.type !== "smart_nudge") return;

      // Only background-safe non-UI actions execute while app is killed.
      // Direct text replies ("Quick Log"), "No Spend Today", "Snooze 2h",
      // and dismissals all run cleanly without opening the app.
      if (
        actionId !== NUDGE_ACTION_QUICK_REPLY &&
        actionId !== NUDGE_ACTION_CLEAN_DAY &&
        actionId !== NUDGE_ACTION_SNOOZE &&
        !NUDGE_DISMISS_ACTION_IDS.has(actionId)
      ) {
        return;
      }

      const responseKey = `${response.notification.request.identifier}::${actionId}`;
      const claimed = await claimNotificationResponseKey(responseKey);
      if (!claimed) return;

      const userText =
        typeof (response as any).userText === "string"
          ? (response as any).userText
          : undefined;
      await NotificationService.getInstance().handleNudgeResponse(
        actionId,
        payload,
        new Date(),
        userText,
      );
      await Notifications.dismissNotificationAsync?.(
        response.notification.request.identifier,
      ).catch(() => {});
    });
  } catch {
    // Non-fatal in test/unsupported environments
  }
}

export async function registerNudgeBackgroundTask(): Promise<void> {
  try {
    if (typeof Notifications.registerTaskAsync === "function") {
      const already =
        typeof TaskManager.isTaskRegisteredAsync === "function"
          ? await TaskManager.isTaskRegisteredAsync(SMART_NUDGE_BACKGROUND_TASK).catch(() => false)
          : false;
      if (!already) {
        await Notifications.registerTaskAsync(SMART_NUDGE_BACKGROUND_TASK);
      }
    }
  } catch (err) {
    console.warn("[NudgeBackgroundTask] Could not register background task:", err);
  }
}

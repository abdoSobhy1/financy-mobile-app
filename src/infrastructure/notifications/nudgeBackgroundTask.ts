import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_ACTION_QUICK_REPLY,
  NUDGE_ACTION_SNOOZE,
  NUDGE_DISMISS_ACTION_IDS,
} from "./nudgeActions";

export const SMART_NUDGE_BACKGROUND_TASK = "FINANCY_SMART_NUDGE_BG_RESPONSE";
const HANDLED_RESPONSES_KEY = "@financy_handled_notif_responses_v1";
// In-flight guard serializes concurrent claims within one JS runtime (e.g.
// native headless task + bootstrap drain) without caching across AsyncStorage.clear().
const inFlightClaimKeys = new Set<string>();

/**
 * Returns true only when `responseKey` was persistently recorded as completed
 * (never true for an in-flight call killed mid-handle).
 */
export async function isNotificationResponseCompleted(responseKey: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(HANDLED_RESPONSES_KEY);
    if (!raw) return false;
    const list: string[] = JSON.parse(raw);
    return Array.isArray(list) && list.includes(responseKey);
  } catch {
    return false;
  }
}

/**
 * Phase 1 of two-phase notification action claim: checks in-memory in-flight
 * guard and persisted completed keys WITHOUT persisting to AsyncStorage yet.
 * If the process is killed or times out mid-handle, the durable native queue
 * retains the action and retries it cleanly on next launch.
 */
export async function tryBeginNotificationResponseKey(responseKey: string): Promise<boolean> {
  if (inFlightClaimKeys.has(responseKey)) {
    return false;
  }
  inFlightClaimKeys.add(responseKey);
  try {
    const raw = await AsyncStorage.getItem(HANDLED_RESPONSES_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list) && list.includes(responseKey)) {
      inFlightClaimKeys.delete(responseKey);
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Phase 2 of two-phase claim: persists the completed key to AsyncStorage ONLY
 * after the handler succeeded, then releases the in-flight memory lock.
 */
export async function completeNotificationResponseKey(responseKey: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(HANDLED_RESPONSES_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list) || !list.includes(responseKey)) {
      const safeList = Array.isArray(list) ? list : [];
      const next = [...safeList.slice(-79), responseKey];
      await AsyncStorage.setItem(HANDLED_RESPONSES_KEY, JSON.stringify(next));
    }
  } catch {
    // Non-fatal: native ack or next dedupe check handles fallback
  } finally {
    inFlightClaimKeys.delete(responseKey);
  }
}

/**
 * Persistently deduplicates notification responses across native headless
 * execution, JS background task, and foreground cold-start replay so
 * yesterday's tap never replays today and concurrent handlers never duplicate.
 */
export async function claimNotificationResponseKey(responseKey: string): Promise<boolean> {
  const began = await tryBeginNotificationResponseKey(responseKey);
  if (!began) return false;
  await completeNotificationResponseKey(responseKey);
  return true;
}

export async function releaseNotificationResponseKey(responseKey: string): Promise<void> {
  inFlightClaimKeys.delete(responseKey);
  try {
    const raw = await AsyncStorage.getItem(HANDLED_RESPONSES_KEY);
    if (!raw) return;
    const list: string[] = JSON.parse(raw);
    if (!Array.isArray(list) || !list.includes(responseKey)) return;
    const next = list.filter((k) => k !== responseKey);
    await AsyncStorage.setItem(HANDLED_RESPONSES_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal
  }
}

/**
 * Defines the background notification response handler so Quick Log direct
 * replies, "No Spend Today" and "Snooze 2h" work even when the app process
 * is killed. Registration happens at module scope below: previously it only
 * happened inside deferred NotificationService.initialize(), guarded by
 * isTaskRegisteredAsync — if that had not run, failed, or the native
 * registry disagreed, no background handler existed and Android showed the
 * RemoteInput spinner until the app was opened and bootstrap replay ran.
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

      const notificationId = response.notification.request.identifier;
      // Dismiss FIRST: Android keeps the RemoteInput spinner until the
      // notification is dismissed/updated. handleNudgeResponse schedules a
      // confirmation notification with the result, so a later stall must
      // not leave a spinner behind.
      await Notifications.dismissNotificationAsync?.(notificationId).catch(() => {});

      const responseKey = `${notificationId}::${actionId}`;
      const began = await tryBeginNotificationResponseKey(responseKey);
      if (!began) return;

      const userText =
        typeof (response as any).userText === "string"
          ? (response as any).userText
          : undefined;
      // Lazy require: notificationService imports the registrar from this
      // module; a top-level import here would be circular headless.
      const NotificationService = require("./notificationService").default;
      try {
        await NotificationService.getInstance().handleNudgeResponse(
          actionId,
          { ...payload, responseKey },
          new Date(),
          userText,
        );
        await completeNotificationResponseKey(responseKey);
      } catch (err) {
        await releaseNotificationResponseKey(responseKey);
        throw err;
      }
    });
  } catch {
    // Non-fatal in test/unsupported environments
  }
}

export async function registerNudgeBackgroundTask(): Promise<void> {
  try {
    if (typeof Notifications.registerTaskAsync === "function") {
      // Unconditional: registerTaskAsync is idempotent, while
      // isTaskRegisteredAsync can report a stale defined-only state.
      await Notifications.registerTaskAsync(SMART_NUDGE_BACKGROUND_TASK);
    }
  } catch (err) {
    console.warn("[NudgeBackgroundTask] Could not register background task:", err);
  }
}

// Register at module scope immediately after defineTask, as Expo requires.
// index.ts imports this module before registerRootComponent.
void registerNudgeBackgroundTask();

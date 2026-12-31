import { NativeModules, Platform } from "react-native";
import {
  completeNotificationResponseKey,
  isNotificationResponseCompleted,
  releaseNotificationResponseKey,
  tryBeginNotificationResponseKey,
} from "./nudgeBackgroundTask";

export interface NativeNudgeActionPayload {
  responseKey?: string;
  nudgeId?: string;
  actionIdentifier?: string;
  userText?: string;
  templateId?: string;
  intent?: string;
  tone?: string;
  trigger?: string;
  scheduledAtMs?: number;
  receivedAtMs?: number;
}

export interface NativeNudgeBridgeLike {
  getPendingActions?: () => Promise<string>;
  acknowledgePendingAction?: (responseKey: string) => Promise<boolean>;
  clearAllState?: () => Promise<boolean>;
}

/**
 * Processes a single Smart Nudge action dispatched natively by
 * FinancyNudgeActionReceiver (Quick Log RemoteInput reply, No Spend Today,
 * Snooze 2h, or Dismiss).
 *
 * Shares `claimNotificationResponseKey` with `nudgeBackgroundTask.ts` and
 * `useAppBootstrap.ts` so native headless execution, JS background task, and
 * cold-start bootstrap replay can never double-handle the same action.
 */
export async function processNativeNudgeAction(
  taskData: NativeNudgeActionPayload,
  bridgeOverride?: NativeNudgeBridgeLike,
): Promise<{
  handled: boolean;
  deduped?: boolean;
  pendingAdded?: number;
  snoozed?: boolean;
  cleanDay?: boolean;
}> {
  const actionIdentifier = String(taskData?.actionIdentifier || "").trim();
  const nudgeId = String(taskData?.nudgeId || "").trim();
  if (!actionIdentifier || !nudgeId) {
    return { handled: false };
  }

  const responseKey =
    (typeof taskData?.responseKey === "string" && taskData.responseKey.trim()) ||
    `${nudgeId}::${actionIdentifier}`;

  const bridge: NativeNudgeBridgeLike | undefined =
    bridgeOverride ??
    (Platform.OS === "android"
      ? (NativeModules?.SmartNudgeNativeModule as NativeNudgeBridgeLike | undefined)
      : undefined);

  const began = await tryBeginNotificationResponseKey(responseKey);
  if (!began) {
    // Only ack when already completed persistently; concurrent in-flight calls
    // must NOT ack before the winning handler finishes and persists completion.
    if (await isNotificationResponseCompleted(responseKey)) {
      await bridge?.acknowledgePendingAction?.(responseKey).catch(() => {});
    }
    return { handled: false, deduped: true };
  }

  const NotificationService = require("./notificationService").default;
  const now =
    typeof taskData.receivedAtMs === "number" && Number.isFinite(taskData.receivedAtMs) && taskData.receivedAtMs > 0
      ? new Date(taskData.receivedAtMs)
      : new Date();

  const data: Record<string, any> = {
    type: "smart_nudge",
    responseKey,
    nudgeId,
    templateId: taskData.templateId || "unknown",
    intent: taskData.intent || "cash_capture",
    tone: taskData.tone || undefined,
    trigger: taskData.trigger || null,
    scheduledAtMs:
      typeof taskData.scheduledAtMs === "number" && Number.isFinite(taskData.scheduledAtMs)
        ? taskData.scheduledAtMs
        : now.getTime(),
  };

  const userText = typeof taskData.userText === "string" ? taskData.userText : undefined;

  let result: any;
  try {
    result = await NotificationService.getInstance().handleNudgeResponse(
      actionIdentifier,
      data,
      now,
      userText,
    );
  } catch (err) {
    // Release claim on failure so the durable native pending queue retries
    // instead of silently dropping the user's Quick Log or nudge action.
    await releaseNotificationResponseKey(responseKey);
    throw err;
  }

  // Persist handled key and acknowledge native queue ONLY after handling succeeds.
  await completeNotificationResponseKey(responseKey);
  await bridge?.acknowledgePendingAction?.(responseKey).catch(() => {});

  if (result?.pendingAdded && result.pendingAdded > 0) {
    try {
      const { store } = require("../../app/store");
      const { invalidateTransactions } = require("../../features/transactions/store/transactionsSlice");
      store.dispatch(invalidateTransactions());
    } catch {
      // Safe no-op in headless/test environments
    }
  }

  return {
    handled: true,
    pendingAdded: result?.pendingAdded,
    snoozed: result?.snoozed,
    cleanDay: result?.cleanDay,
  };
}

/**
 * Drains any durable native Smart Nudge actions queued by
 * FinancyNudgeActionReceiver if the OS killed the headless task before JS
 * finished. Already-handled actions collapse cleanly via shared dedupe claim.
 */
export async function drainPendingNativeNudgeActions(
  bridgeOverride?: NativeNudgeBridgeLike,
): Promise<{ processed: number; deduped: number }> {
  const bridge: NativeNudgeBridgeLike | undefined =
    bridgeOverride ??
    (Platform.OS === "android"
      ? (NativeModules?.SmartNudgeNativeModule as NativeNudgeBridgeLike | undefined)
      : undefined);

  if (!bridge?.getPendingActions) {
    return { processed: 0, deduped: 0 };
  }

  let raw: string | null = null;
  try {
    raw = await bridge.getPendingActions();
  } catch {
    return { processed: 0, deduped: 0 };
  }

  if (!raw || raw === "[]") {
    return { processed: 0, deduped: 0 };
  }

  let entries: NativeNudgeActionPayload[] = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    return { processed: 0, deduped: 0 };
  }

  let processed = 0;
  let deduped = 0;
  for (const entry of entries) {
    try {
      const res = await processNativeNudgeAction(entry, bridge);
      if (res.handled) processed += 1;
      else if (res.deduped) deduped += 1;
    } catch (err) {
      console.warn("[NudgeActionHeadlessTask] Failed draining native action:", err);
    }
  }

  return { processed, deduped };
}

export async function clearNativeNudgeState(): Promise<void> {
  if (Platform.OS !== "android") return;
  try {
    await NativeModules?.SmartNudgeNativeModule?.clearAllState?.();
  } catch {
    // Non-fatal
  }
}

export default async (taskData: NativeNudgeActionPayload) => {
  try {
    await processNativeNudgeAction(taskData);
  } catch (error) {
    console.error("[NudgeActionHeadlessTask] Error:", error);
  }
};

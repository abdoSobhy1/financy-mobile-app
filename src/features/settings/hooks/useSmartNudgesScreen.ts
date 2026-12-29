import { useCallback, useEffect, useState } from "react";
import NotificationService from "../../../infrastructure/notifications/notificationService";
import {
  computeMaxSchedulableNudges,
  DEFAULT_SMART_NUDGE_SETTINGS,
  DEFAULT_NUDGE_STATE,
  NudgeRuntimeState,
  SmartNudgeSettings,
} from "../../../infrastructure/notifications/nudgeEngine";
import { LockScreenDetailLevel, NudgeTone } from "../../../infrastructure/notifications/nudgeMessages";
import { useToast } from "../../../shared/ui";
import {
  confirmPermissionPriming,
  NOTIFICATION_PERMISSION_PRIMING,
} from "../../../shared/services/permissionPriming";

/** Controller hook for SmartNudgesScreen — owns all notification service calls. */
export function useSmartNudgesScreen() {
  const { showSuccess, showError } = useToast();
  const [settings, setSettings] = useState<SmartNudgeSettings>(DEFAULT_SMART_NUDGE_SETTINGS);
  const [runtimeState, setRuntimeState] = useState<NudgeRuntimeState>(DEFAULT_NUDGE_STATE);
  const [testing, setTesting] = useState(false);

  const refresh = useCallback(async () => {
    const svc = NotificationService.getInstance();
    const [s, st] = await Promise.all([svc.getSmartSettings(), svc.getRuntimeState()]);
    setSettings(s);
    setRuntimeState(st);
  }, []);

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  const update = useCallback(
    async (patch: Partial<SmartNudgeSettings>, toastMsg?: string) => {
      try {
        const svc = NotificationService.getInstance();
        if (patch.enabled === true) {
          let granted = await svc.hasNotificationPermission();
          if (!granted) {
            const proceed = await confirmPermissionPriming(NOTIFICATION_PERMISSION_PRIMING);
            granted = proceed ? await svc.requestPermissions() : false;
          }
          if (!granted) {
            showError("Please allow notifications in your device settings first");
            return;
          }
        }
        const next = await svc.saveSmartSettings(patch);
        setSettings(next);
        if (toastMsg) showSuccess(toastMsg);
      } catch {
        showError("Could not save notification settings");
      }
    },
    [showError, showSuccess],
  );

  const handleToggleEnabled = (enabled: boolean) =>
    update({ enabled }, enabled ? "Smart Nudges enabled" : "Smart Nudges paused");

  const handleToggleAiMessages = (aiMessagesEnabled: boolean) =>
    update(
      { aiMessagesEnabled },
      aiMessagesEnabled ? "AI Arabic messages enabled" : "AI Arabic messages paused",
    );

  const handleSetMaxPerDay = (maxPerDay: number) =>
    update({ maxPerDay }, `Daily cap set to ${maxPerDay}`);

  const handleSetTone = (tone: NudgeTone) =>
    update({ tone }, "Message tone updated");

  const handleSetLockScreenDetail = (lockScreenDetail: LockScreenDetailLevel) =>
    update({ lockScreenDetail }, "Lock screen privacy updated");

  const handleShiftQuietHour = (which: "start" | "end", delta: number) => {
    const current = which === "start" ? settings.quietStartHour : settings.quietEndHour;
    const nextHour = (current + delta + 24) % 24;
    update(which === "start" ? { quietStartHour: nextHour } : { quietEndHour: nextHour });
  };

  const handleSendTestNudge = useCallback(async () => {
    try {
      setTesting(true);
      const svc = NotificationService.getInstance();
      const granted = await svc.requestPermissions();
      if (!granted) {
        showError("Please enable notification permissions first");
        return;
      }
      const sent = await svc.sendImmediateTestNudge();
      if (sent) {
        // Ensure automatic nudges are scheduled right away if permission was
        // just granted via Test Nudge.
        await svc.replanSmartNudges(new Date(), { force: true }).catch(() => {});
        await refresh();
        showSuccess("Test nudge sent with your live numbers");
      } else {
        showError("Could not send test nudge");
      }
    } finally {
      setTesting(false);
    }
  }, [refresh, showError, showSuccess]);

  const handleReduceFrequencyPrompt = async (reduce: boolean) => {
    const svc = NotificationService.getInstance();
    if (reduce) {
      await svc.saveSmartSettings({ maxPerDay: Math.max(1, settings.maxPerDay - 1) });
    }
    await svc.dismissFewerPrompt();
    await refresh();
    showSuccess(reduce ? "Daily nudge frequency reduced" : "Keeping your current nudge cap");
  };

  const maxFitByQuietHours = computeMaxSchedulableNudges(
    settings.quietStartHour,
    settings.quietEndHour,
  );

  return {
    settings,
    maxFitByQuietHours,
    stats: runtimeState.stats,
    shouldAskFewerInApp: runtimeState.shouldAskFewerInApp,
    testing,
    handleToggleEnabled,
    handleToggleAiMessages,
    handleSetMaxPerDay,
    handleSetTone,
    handleSetLockScreenDetail,
    handleShiftQuietHour,
    handleSendTestNudge,
    handleReduceFrequencyPrompt,
  };
}

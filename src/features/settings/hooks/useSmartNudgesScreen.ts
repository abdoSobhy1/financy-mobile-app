import { useCallback, useEffect, useState } from "react";
import NotificationService from "../../../infrastructure/notifications/notificationService";
import {
  DEFAULT_SMART_NUDGE_SETTINGS,
  DEFAULT_NUDGE_STATE,
  NudgeRuntimeState,
  SmartNudgeSettings,
} from "../../../infrastructure/notifications/nudgeEngine";
import { LockScreenDetailLevel, NudgeTone } from "../../../infrastructure/notifications/nudgeMessages";
import { useToast } from "../../../shared/ui";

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
          const granted = await svc.requestPermissions();
          if (!granted) {
            showError("يرجى السماح بالإشعارات من إعدادات الهاتف أولاً");
            return;
          }
        }
        const next = await svc.saveSmartSettings(patch);
        setSettings(next);
        if (toastMsg) showSuccess(toastMsg);
      } catch {
        showError("تعذر حفظ إعدادات التنبيهات");
      }
    },
    [showError, showSuccess],
  );

  const handleToggleEnabled = (enabled: boolean) =>
    update({ enabled }, enabled ? "تم تفعيل التنبيهات الذكية العشوائية" : "تم إيقاف التنبيهات");

  const handleSetMaxPerDay = (maxPerDay: number) =>
    update({ maxPerDay }, `الحد الأقصى اليومي: ${maxPerDay}`);

  const handleSetTone = (tone: NudgeTone) =>
    update({ tone }, "تم تحديث أسلوب الرسائل");

  const handleSetLockScreenDetail = (lockScreenDetail: LockScreenDetailLevel) =>
    update({ lockScreenDetail }, "تم تحديث خصوصية شاشة القفل");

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
        showError("يرجى السماح بالإشعارات أولاً");
        return;
      }
      const sent = await svc.sendImmediateTestNudge();
      if (sent) {
        await refresh();
        showSuccess("تم إرسال إشعار تجريبي بأرقامك الحقيقية");
      } else {
        showError("تعذر إرسال الإشعار التجريبي");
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
    showSuccess(reduce ? "تمام، قلّلنا عدد التنبيهات اليومية" : "تمام، هنكمّل بنفس العدد");
  };

  return {
    settings,
    stats: runtimeState.stats,
    shouldAskFewerInApp: runtimeState.shouldAskFewerInApp,
    testing,
    handleToggleEnabled,
    handleSetMaxPerDay,
    handleSetTone,
    handleSetLockScreenDetail,
    handleShiftQuietHour,
    handleSendTestNudge,
    handleReduceFrequencyPrompt,
  };
}

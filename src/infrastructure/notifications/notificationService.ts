import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { addDays, endOfDay, startOfDay, subDays } from "date-fns";
import {
  applyCleanDay,
  applyDismissal,
  applyNudgeAction,
  applyTransactionLoggedFeedback,
  computeSnoozeSchedule,
  DEFAULT_SMART_NUDGE_SETTINGS,
  getLocalDateKey,
  loadNudgeRuntimeState,
  loadSmartNudgeSettings,
  NudgeContextSignals,
  NudgeRuntimeState,
  PlannedNudge,
  planNudgesForDay,
  saveNudgeRuntimeState,
  saveSmartNudgeSettings,
  selectTemplateWithoutRepeat,
  SmartNudgeSettings,
} from "./nudgeEngine";
import { renderNudgeTemplate } from "./nudgeMessages";
import { DatabaseManager } from "../database";
import {
  calculateSafeToSpend,
  formatCompactNumber,
  getDateRangeForBillingPeriod,
  normalizeMoney,
  sumMoney,
} from "../../shared/utils";

export const SMART_NUDGE_CATEGORY_ID = "financy_smart_nudge";
export const NUDGE_ACTION_QUICK_CASH = "NUDGE_QUICK_CASH";
export const NUDGE_ACTION_VOICE = "NUDGE_VOICE";
export const NUDGE_ACTION_CLEAN_DAY = "NUDGE_CLEAN_DAY";
export const NUDGE_ACTION_SNOOZE = "NUDGE_SNOOZE";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

export interface NotificationSettings {
  transactionReminders: boolean;
  maxPerDay?: number;
  quietStartHour?: number;
  quietEndHour?: number;
  tone?: SmartNudgeSettings["tone"];
  lockScreenDetail?: SmartNudgeSettings["lockScreenDetail"];
}

class NotificationService {
  private static instance: NotificationService;
  private smartSettings: SmartNudgeSettings = { ...DEFAULT_SMART_NUDGE_SETTINGS };
  private initialized: boolean = false;
  private activeBudgetNotificationIds: Map<string, string> = new Map();
  private sentBudgetAlertsDate: string | null = null;
  private sentBudgetAlertKeysToday: Set<string> = new Set();
  private replanTimer: ReturnType<typeof setTimeout> | null = null;

  public static getInstance(): NotificationService {
    if (!NotificationService.instance) {
      NotificationService.instance = new NotificationService();
    }
    return NotificationService.instance;
  }

  private constructor() {}

  async initialize(): Promise<boolean> {
    if (this.initialized) {
      return true;
    }

    try {
      this.smartSettings = await loadSmartNudgeSettings();
      await this.registerNudgeActionCategory();

      // Never prompt for OS permissions during app bootstrap; check existing status only.
      const { status } = await Notifications.getPermissionsAsync();
      this.initialized = true;

      try {
        const { registerTransactionWriteListener } = require("../../features/transactions/repositories/transactionsRepository");
        registerTransactionWriteListener((event: { action: string }) => {
          if (event.action === "create") {
            this.recordTransactionLogged().catch(() => {});
          }
        });
      } catch {
        // Non-fatal in lightweight test environments
      }

      if (status !== "granted") {
        return false;
      }

      // Record app-open timestamp for 28-day active window learning
      const state = await loadNudgeRuntimeState();
      const nowMs = Date.now();
      const cutoff = nowMs - 28 * 24 * 60 * 60 * 1000;
      state.activityTimestampsMs = [
        ...state.activityTimestampsMs.filter((t) => t >= cutoff),
        nowMs,
      ].slice(-400);
      await saveNudgeRuntimeState(state);

      await this.replanSmartNudges();
      return true;
    } catch (error) {
      console.warn("[NotificationService] Initialization warning:", error);
      this.initialized = true;
      return false;
    }
  }

  private async registerNudgeActionCategory(): Promise<void> {
    try {
      if (typeof Notifications.setNotificationCategoryAsync === "function") {
        await Notifications.setNotificationCategoryAsync(SMART_NUDGE_CATEGORY_ID, [
          {
            identifier: NUDGE_ACTION_QUICK_CASH,
            buttonTitle: "سجّل كاش",
            options: { opensAppToForeground: true },
          },
          {
            identifier: NUDGE_ACTION_VOICE,
            buttonTitle: "صوت",
            options: { opensAppToForeground: true },
          },
          {
            identifier: NUDGE_ACTION_CLEAN_DAY,
            buttonTitle: "ما صرفتش النهاردة",
            options: { opensAppToForeground: false },
          },
          {
            identifier: NUDGE_ACTION_SNOOZE,
            buttonTitle: "فكّرني بعدين",
            options: { opensAppToForeground: false },
          },
        ]);
      }
    } catch (err) {
      console.warn("[NotificationService] Could not register action category:", err);
    }
  }

  async getSmartSettings(): Promise<SmartNudgeSettings> {
    this.smartSettings = await loadSmartNudgeSettings();
    return { ...this.smartSettings };
  }

  async saveSmartSettings(
    updates: Partial<SmartNudgeSettings>,
  ): Promise<SmartNudgeSettings> {
    this.smartSettings = await saveSmartNudgeSettings(updates);
    await this.replanSmartNudges();
    return { ...this.smartSettings };
  }

  async getRuntimeState(): Promise<NudgeRuntimeState> {
    return loadNudgeRuntimeState();
  }

  async dismissFewerPrompt(): Promise<void> {
    const state = await loadNudgeRuntimeState();
    state.shouldAskFewerInApp = false;
    await saveNudgeRuntimeState(state);
  }

  // Legacy-compatible settings accessors used by SettingsScreen
  async saveSettings(newSettings: Partial<NotificationSettings>): Promise<void> {
    const updates: Partial<SmartNudgeSettings> = {};
    if (typeof newSettings.transactionReminders === "boolean") {
      updates.enabled = newSettings.transactionReminders;
    }
    if (typeof newSettings.maxPerDay === "number") updates.maxPerDay = newSettings.maxPerDay;
    if (typeof newSettings.quietStartHour === "number") updates.quietStartHour = newSettings.quietStartHour;
    if (typeof newSettings.quietEndHour === "number") updates.quietEndHour = newSettings.quietEndHour;
    if (newSettings.tone) updates.tone = newSettings.tone;
    if (newSettings.lockScreenDetail) updates.lockScreenDetail = newSettings.lockScreenDetail;
    await this.saveSmartSettings(updates);
  }

  getSettings(): NotificationSettings {
    return {
      transactionReminders: this.smartSettings.enabled,
      maxPerDay: this.smartSettings.maxPerDay,
      quietStartHour: this.smartSettings.quietStartHour,
      quietEndHour: this.smartSettings.quietEndHour,
      tone: this.smartSettings.tone,
      lockScreenDetail: this.smartSettings.lockScreenDetail,
    };
  }

  async getNotificationSettings(): Promise<NotificationSettings & { enabled: boolean }> {
    const current = await this.getSmartSettings();
    return {
      transactionReminders: current.enabled,
      maxPerDay: current.maxPerDay,
      quietStartHour: current.quietStartHour,
      quietEndHour: current.quietEndHour,
      tone: current.tone,
      lockScreenDetail: current.lockScreenDetail,
      enabled: current.enabled,
    };
  }

  async requestPermissions(): Promise<boolean> {
    try {
      const { status } = await Notifications.requestPermissionsAsync();
      return status === "granted";
    } catch {
      return false;
    }
  }

  /**
   * Builds real data-backed signals from local SQLite (secret & archived wallets strictly excluded).
   * Uses the exact same aggregates & safe-to-spend math as Dashboard and Widget.
   */
  async buildLiveNudgeSignals(now: Date = new Date()): Promise<NudgeContextSignals> {
    try {
      await DatabaseManager.getInstance().init();
      const database = DatabaseManager.getInstance().getDatabase();
      const { db } = require("../database/repositories");
      const { computeCashEnvelopeStatus } = require("../../features/transactions/services/learningRulesService");
      const { findPrimaryCashWallet } = require("../../features/wallets/services/widgetDataService");
      const [settings, wallets, budgets, categories, cashEnv] = await Promise.all([
        db.settings.getSettings().catch(() => null),
        db.wallets.getAllWallets(),
        db.budgets.getAllBudgets(),
        db.categories.getAllCategories(),
        computeCashEnvelopeStatus(now).catch(() => null),
      ]);

      const billingStartDay = settings?.billingPeriodStartDay ?? 1;
      const range = getDateRangeForBillingPeriod(billingStartDay, now);
      const prevRange = getDateRangeForBillingPeriod(billingStartDay, subDays(range.start, 1));
      const activeBudgets = budgets.filter((b: any) => b && !b.deleted);

      const agg = await db.transactions.getDashboardAggregates({
        startIso: range.start.toISOString(),
        endIso: range.end.toISOString(),
        prevStartIso: prevRange.start.toISOString(),
        prevEndIso: prevRange.end.toISOString(),
        todayStartIso: startOfDay(now).toISOString(),
        todayEndIso: endOfDay(now).toISOString(),
        wallets,
        budgets: activeBudgets.map((b: any) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
      });

      const daysLeft = Math.max(
        1,
        Math.ceil((range.end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)),
      );
      const totalBudget = sumMoney(activeBudgets, (b: any) => b.amount);
      const safe = calculateSafeToSpend({
        totalBudget,
        budgetedExpenses: agg.budgetedExpenses,
        netBalance: agg.balance,
        daysLeftInPeriod: daysLeft,
      });

      const cashWallet = findPrimaryCashWallet(wallets);
      const cashBalance = cashWallet
        ? normalizeMoney(agg.walletBalances[cashWallet.id] ?? cashWallet.initialBalance ?? 0)
        : 0;

      // Count today's non-secret logs & days since last log
      const todayRow = (await database.getFirstAsync(
        `SELECT COUNT(*) AS cnt
         FROM transactions t
         WHERE COALESCE(t.deleted, 0) = 0
           AND t.date >= ? AND t.date <= ?
           AND NOT EXISTS (
             SELECT 1 FROM wallets w
             WHERE w.id = COALESCE(NULLIF(t.account_id, ''), 'default_cash')
               AND (w.is_secret = 1 OR w.archived = 1 OR w.deleted = 1)
           )`,
        [startOfDay(now).toISOString(), endOfDay(now).toISOString()],
      )) as { cnt?: number } | null;
      const logsToday = Number(todayRow?.cnt ?? 0);

      const lastTx = await db.transactions.getLastTransaction().catch(() => null);
      const daysSinceLastLog = lastTx?.date
        ? Math.max(0, Math.floor((now.getTime() - new Date(lastTx.date).getTime()) / 86_400_000))
        : 0;

      // Check upcoming debt/installment within 48h
      const horizonIso = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
      const dueRow = (await database.getFirstAsync(
        `SELECT id FROM debts
         WHERE COALESCE(deleted, 0) = 0
           AND COALESCE(debt_type, 'i_owe') = 'i_owe'
           AND current_balance > 0
           AND due_date IS NOT NULL AND due_date != ''
           AND due_date >= ? AND due_date <= ?
         LIMIT 1`,
        [startOfDay(now).toISOString(), horizonIso],
      )) as { id?: string } | null;

      // Top category name in this period
      const topCatId = agg.topCategoryIds[0]?.categoryId;
      const topCatName =
        (topCatId ? categories.find((c: any) => c.id === topCatId)?.name : undefined) || "أكل";

      const diffPct = Math.abs(Math.round(agg.balanceChangePct || 0));

      return {
        now,
        logsToday,
        daysSinceLastLog,
        hasRecentAtmCashGap: Boolean(cashEnv?.hasGap),
        isPaydayWindow: daysLeft <= 2 || now.getDate() === billingStartDay,
        hasUpcomingObligation48h: Boolean(dueRow?.id),
        isHighSpendDay: safe.dailySafeToSpend > 0 && agg.todayExpenses > safe.dailySafeToSpend,
        isWeeklyReviewDay: now.getDay() === this.smartSettings.weeklyReviewWeekday,
        params: {
          today: formatCompactNumber(agg.todayExpenses),
          safe: formatCompactNumber(safe.dailySafeToSpend),
          cash: formatCompactNumber(cashBalance),
          days: String(daysSinceLastLog >= 2 ? daysSinceLastLog : daysLeft),
          diff: String(diffPct > 0 ? diffPct : 10),
          cycle: formatCompactNumber(agg.totalExpenses),
          top: topCatName,
        },
      };
    } catch {
      return {
        now,
        logsToday: 0,
        daysSinceLastLog: 0,
        hasRecentAtmCashGap: false,
        isPaydayWindow: false,
        hasUpcomingObligation48h: false,
        isHighSpendDay: false,
        isWeeklyReviewDay: now.getDay() === this.smartSettings.weeklyReviewWeekday,
        params: {
          today: "0",
          safe: "0",
          cash: "0",
          days: "1",
          diff: "10",
          cycle: "0",
          top: "أكل",
        },
      };
    }
  }

  private async cancelScheduledSmartNudges(): Promise<void> {
    try {
      if (typeof Notifications.getAllScheduledNotificationsAsync === "function") {
        const all = await Notifications.getAllScheduledNotificationsAsync();
        for (const item of all) {
          if (
            item.identifier?.startsWith("smart-nudge-") ||
            item.identifier?.startsWith("transaction-reminder-")
          ) {
            await Notifications.cancelScheduledNotificationAsync?.(item.identifier).catch(() => {});
          }
        }
      }
    } catch {
      // Non-fatal in test/mock environments
    }
  }

  private async schedulePlannedNudge(nudge: PlannedNudge): Promise<void> {
    await Notifications.scheduleNotificationAsync({
      identifier: nudge.identifier,
      content: {
        title: nudge.title,
        body: nudge.body,
        sound: "default",
        categoryIdentifier: SMART_NUDGE_CATEGORY_ID,
        data: {
          type: "smart_nudge",
          nudgeId: nudge.identifier,
          templateId: nudge.templateId,
          intent: nudge.intent,
          tone: nudge.tone,
          trigger: nudge.trigger || null,
          scheduledAtMs: nudge.scheduledAt.getTime(),
        },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes?.DATE ?? ("date" as any),
        date: nudge.scheduledAt,
      } as any,
    });
  }

  /**
   * Replans local randomized smart nudges for remaining slots today + tomorrow.
   * Local inexact scheduling only (no exact-alarm permission, no push server).
   */
  async replanSmartNudges(now: Date = new Date()): Promise<PlannedNudge[]> {
    try {
      const permissions = await Notifications.getPermissionsAsync();
      if (permissions.status !== "granted" && !(permissions as any).granted) {
        return [];
      }

      await this.cancelScheduledSmartNudges();
      this.smartSettings = await loadSmartNudgeSettings();
      if (!this.smartSettings.enabled || this.smartSettings.maxPerDay <= 0) {
        return [];
      }

      const [state, signals] = await Promise.all([
        loadNudgeRuntimeState(),
        this.buildLiveNudgeSignals(now),
      ]);

      const todayPlan = planNudgesForDay({
        targetDay: now,
        settings: this.smartSettings,
        state,
        signals,
      });

      const tomorrow = addDays(now, 1);
      const tomorrowState: NudgeRuntimeState = {
        ...state,
        lastScheduledMinutes:
          todayPlan.planned.length > 0
            ? todayPlan.planned.map((p) => p.minuteOfDay)
            : state.lastScheduledMinutes,
      };
      const tomorrowPlan = planNudgesForDay({
        targetDay: tomorrow,
        settings: this.smartSettings,
        state: tomorrowState,
        signals: {
          ...signals,
          logsToday: 0,
          isWeeklyReviewDay: tomorrow.getDay() === this.smartSettings.weeklyReviewWeekday,
        },
      });

      const allPlanned = [...todayPlan.planned, ...tomorrowPlan.planned];
      for (const nudge of allPlanned) {
        await this.schedulePlannedNudge(nudge);
        state.templateLastUsedMs[nudge.templateId] = nudge.scheduledAt.getTime();
        if (nudge.trigger) {
          state.triggerCooldownMs[nudge.trigger] = nudge.scheduledAt.getTime();
        }
      }
      if (todayPlan.planned.length > 0) {
        state.lastScheduledMinutes = todayPlan.planned.map((p) => p.minuteOfDay);
      }
      await saveNudgeRuntimeState(state);
      return allPlanned;
    } catch (error) {
      console.warn("[NotificationService] Smart nudge replan warning:", error);
      return [];
    }
  }

  /**
   * Sends an immediate real-data Arabic nudge ("جرّب إشعار دلوقتي") with all 4 action buttons.
   */
  async sendImmediateTestNudge(now: Date = new Date()): Promise<PlannedNudge | null> {
    try {
      await this.registerNudgeActionCategory();
      this.smartSettings = await loadSmartNudgeSettings();
      const [state, signals] = await Promise.all([
        loadNudgeRuntimeState(),
        this.buildLiveNudgeSignals(now),
      ]);

      const template = selectTemplateWithoutRepeat(
        "cash_capture",
        this.smartSettings.tone,
        state.templateLastUsedMs,
        now.getTime(),
        Math.random,
      );
      const rendered = renderNudgeTemplate(
        template,
        signals.params,
        this.smartSettings.lockScreenDetail,
      );
      const entryId = `smart-nudge-test-${now.getTime()}`;

      await Notifications.scheduleNotificationAsync({
        identifier: entryId,
        content: {
          title: rendered.title,
          body: rendered.body,
          sound: "default",
          categoryIdentifier: SMART_NUDGE_CATEGORY_ID,
          data: {
            type: "smart_nudge",
            nudgeId: entryId,
            templateId: template.id,
            intent: template.intent,
            tone: template.tone,
            scheduledAtMs: now.getTime(),
          },
        },
        trigger: null,
      });

      state.stats.sent += 1;
      state.templateLastUsedMs[template.id] = now.getTime();
      state.history = [
        ...state.history.slice(-119),
        {
          id: entryId,
          templateId: template.id,
          intent: template.intent,
          tone: template.tone,
          shownAtMs: now.getTime(),
          hourBucket: now.getHours(),
        },
      ];
      await saveNudgeRuntimeState(state);

      return {
        identifier: entryId,
        scheduledAt: now,
        minuteOfDay: now.getHours() * 60 + now.getMinutes(),
        intent: template.intent,
        templateId: template.id,
        tone: template.tone,
        title: rendered.title,
        body: rendered.body,
      };
    } catch (error) {
      console.warn("[NotificationService] Failed to send test nudge:", error);
      return null;
    }
  }

  /**
   * Handles action button taps & body taps on Smart Nudge notifications.
   * Returns target route ("quick_add" | "voice_capture" | null) — NEVER "dashboard".
   */
  async handleNudgeResponse(
    actionIdentifier: string,
    data: Record<string, any> = {},
    now: Date = new Date(),
  ): Promise<{ route: "quick_add" | "voice_capture" | null; snoozed?: boolean; cleanDay?: boolean }> {
    const nudgeId = typeof data.nudgeId === "string" ? data.nudgeId : undefined;
    let state = await loadNudgeRuntimeState();

    // Ensure history entry exists for feedback loop
    if (nudgeId && !state.history.some((h) => h.id === nudgeId)) {
      state.stats.sent += 1;
      state.history = [
        ...state.history.slice(-119),
        {
          id: nudgeId,
          templateId: String(data.templateId || "unknown"),
          intent: (data.intent || "cash_capture") as any,
          tone: (data.tone || this.smartSettings.tone) as any,
          shownAtMs: Number(data.scheduledAtMs || now.getTime()),
          hourBucket: now.getHours(),
        },
      ];
    }

    if (actionIdentifier === NUDGE_ACTION_CLEAN_DAY) {
      state = applyCleanDay(state, now, nudgeId);
      await saveNudgeRuntimeState(state);
      await this.replanSmartNudges(now);
      return { route: null, cleanDay: true };
    }

    if (actionIdentifier === NUDGE_ACTION_SNOOZE) {
      const settings = await loadSmartNudgeSettings();
      const snooze = computeSnoozeSchedule(now, settings, state);
      state = applyNudgeAction(state, "snooze", now, nudgeId);
      await saveNudgeRuntimeState(state);
      if (snooze.allowed && snooze.scheduledAt) {
        const signals = await this.buildLiveNudgeSignals(now);
        const template = selectTemplateWithoutRepeat(
          (data.intent || "cash_capture") as any,
          settings.tone,
          state.templateLastUsedMs,
          now.getTime(),
          Math.random,
        );
        const rendered = renderNudgeTemplate(template, signals.params, settings.lockScreenDetail);
        await this.schedulePlannedNudge({
          identifier: `smart-nudge-snooze-${getLocalDateKey(now)}`,
          scheduledAt: snooze.scheduledAt,
          minuteOfDay: snooze.scheduledAt.getHours() * 60 + snooze.scheduledAt.getMinutes(),
          intent: template.intent,
          templateId: template.id,
          tone: settings.tone,
          title: rendered.title,
          body: rendered.body,
        });
        return { route: null, snoozed: true };
      }
      return { route: null, snoozed: false };
    }

    if (actionIdentifier === NUDGE_ACTION_VOICE) {
      state = applyNudgeAction(state, "voice", now, nudgeId);
      await saveNudgeRuntimeState(state);
      return { route: "voice_capture" };
    }

    if (actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER || actionIdentifier === NUDGE_ACTION_QUICK_CASH) {
      state = applyNudgeAction(
        state,
        actionIdentifier === NUDGE_ACTION_QUICK_CASH ? "quick_cash" : "opened",
        now,
        nudgeId,
      );
      await saveNudgeRuntimeState(state);
      return { route: "quick_add" };
    }

    // Dismissed
    state = applyDismissal(state, now.getTime(), nudgeId);
    await saveNudgeRuntimeState(state);
    await this.replanSmartNudges(now);
    return { route: null };
  }

  async recordTransactionLogged(nowMs: number = Date.now()): Promise<void> {
    try {
      const state = await loadNudgeRuntimeState();
      const updated = applyTransactionLoggedFeedback(state, nowMs);
      await saveNudgeRuntimeState(updated);
      if (this.replanTimer) clearTimeout(this.replanTimer);
      this.replanTimer = setTimeout(() => {
        this.replanTimer = null;
        this.replanSmartNudges().catch(() => {});
      }, 500);
      (this.replanTimer as any)?.unref?.();
    } catch {
      // Non-fatal
    }
  }

  async checkAndRescheduleIfNeeded(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
      return;
    }
    await this.replanSmartNudges();
  }

  async scheduleAllNotifications(): Promise<void> {
    await this.replanSmartNudges();
  }

  async cancelAllNotifications(): Promise<void> {
    await this.cancelScheduledSmartNudges();
  }

  // ── Budget Alerts (Once-Per-Day Gate, Preserved) ──────────────────────

  private async hasSentBudgetAlertToday(budgetKey: string, today: string): Promise<boolean> {
    if (this.sentBudgetAlertsDate === today && this.sentBudgetAlertKeysToday.has(budgetKey)) {
      return true;
    }
    try {
      const stored = await AsyncStorage.getItem("budgetAlertNotificationsSentByDay");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.date === today && Array.isArray(parsed.ids)) {
          this.sentBudgetAlertsDate = today;
          this.sentBudgetAlertKeysToday = new Set(parsed.ids);
          return this.sentBudgetAlertKeysToday.has(budgetKey);
        }
      }
    } catch {}
    if (this.sentBudgetAlertsDate !== today) {
      this.sentBudgetAlertsDate = today;
      this.sentBudgetAlertKeysToday = new Set();
    }
    return false;
  }

  private async markBudgetAlertSentToday(budgetKey: string, today: string): Promise<void> {
    if (this.sentBudgetAlertsDate !== today) {
      this.sentBudgetAlertsDate = today;
      this.sentBudgetAlertKeysToday = new Set();
    }
    this.sentBudgetAlertKeysToday.add(budgetKey);
    try {
      await AsyncStorage.setItem(
        "budgetAlertNotificationsSentByDay",
        JSON.stringify({
          date: today,
          ids: Array.from(this.sentBudgetAlertKeysToday),
        }),
      );
    } catch {}
  }

  async sendBudgetAlertNotification(
    budgetName: string,
    spentFormatted: string,
    limitFormatted: string,
    percentageUsed: number,
    budgetId?: string,
  ): Promise<boolean> {
    try {
      const budgetKey = (budgetId || budgetName).replace(/[^a-zA-Z0-9_-]/g, "_");
      const today = getLocalDateKey(new Date());

      if (await this.hasSentBudgetAlertToday(budgetKey, today)) {
        return false;
      }
      await this.markBudgetAlertSentToday(budgetKey, today);

      if (!this.initialized) {
        await this.initialize();
      }
      const identifier = `budget-alert-${budgetKey}`;
      const prevNotifId = this.activeBudgetNotificationIds.get(budgetKey) || identifier;
      try {
        await Notifications.dismissNotificationAsync?.(prevNotifId);
      } catch {}

      const isOver = percentageUsed >= 100;
      const title = isOver
        ? `تنبيه ميزانية: ${budgetName}`
        : `قربت من حد ${budgetName}`;
      const body = isOver
        ? `وصلت ${spentFormatted} (${Math.round(percentageUsed)}% من حد ${limitFormatted}).`
        : `وصلت ${Math.round(percentageUsed)}% من ميزانية ${budgetName} (${spentFormatted} / ${limitFormatted}).`;

      const scheduledId = await Notifications.scheduleNotificationAsync({
        identifier,
        content: {
          title,
          body,
          sound: true,
          badge: 1,
          data: {
            type: "budget_alert",
            budgetId: budgetId || budgetName,
            budgetName,
          },
        },
        trigger: null,
      });
      if (scheduledId) {
        this.activeBudgetNotificationIds.set(budgetKey, scheduledId);
      }
      return true;
    } catch (error) {
      console.error("Failed to send budget alert notification:", error);
      return false;
    }
  }

  async showSyncNotification(message: string = "Syncing data..."): Promise<string | null> {
    try {
      if (!this.initialized) await this.initialize();
      return await Notifications.scheduleNotificationAsync({
        content: {
          title: "Sync in Progress",
          body: message,
          data: { type: "sync", persistent: true },
          sound: false,
        },
        trigger: null,
      });
    } catch {
      return null;
    }
  }

  async dismissSyncNotification(notificationId: string | null): Promise<void> {
    if (!notificationId) return;
    try {
      await Notifications.dismissNotificationAsync?.(notificationId);
    } catch {}
  }
}

export default NotificationService;

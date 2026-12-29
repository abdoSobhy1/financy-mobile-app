import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { addDays, endOfDay, startOfDay, subDays } from "date-fns";
import {
  applyCleanDay,
  applyDismissal,
  buildTomorrowNudgeParams,
  applyNudgeAction,
  applyTransactionLoggedFeedback,
  computeMaxSchedulableNudges,
  computeSnoozeSchedule,
  DEFAULT_SMART_NUDGE_SETTINGS,
  getLocalDateKey,
  loadNudgeRuntimeState,
  loadSmartNudgeSettings,
  NudgeContextSignals,
  NudgeRuntimeState,
  PlannedNudge,
  planNudgesForDay,
  recordShownNudgeForDay,
  saveNudgeRuntimeState,
  saveSmartNudgeSettings,
  selectTemplateWithoutRepeat,
  shouldReplanToday,
  SmartNudgeSettings,
} from "./nudgeEngine";
import { NudgeIntent, renderNudgeTemplate } from "./nudgeMessages";
import { registerNudgeBackgroundTask } from "./nudgeBackgroundTask";
import {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_ACTION_QUICK_CASH,
  NUDGE_ACTION_QUICK_REPLY,
  NUDGE_ACTION_SNOOZE,
  NUDGE_ACTION_VOICE,
  NUDGE_DISMISS_ACTION_IDS,
} from "./nudgeActions";

export {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_ACTION_QUICK_CASH,
  NUDGE_ACTION_QUICK_REPLY,
  NUDGE_ACTION_SNOOZE,
  NUDGE_ACTION_VOICE,
  NUDGE_DISMISS_ACTION_IDS,
};
import { DatabaseManager } from "../database";
import {
  calculateSafeToSpend,
  formatCompactNumber,
  getDateRangeForBillingPeriod,
  normalizeMoney,
  sumMoney,
} from "../../shared/utils";

export const SMART_NUDGE_CATEGORY_ID = "financy_smart_nudge";
export const SMART_NUDGE_CHANNEL_ID = "financy_smart_nudges";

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
  private replanInFlight: Promise<PlannedNudge[]> | null = null;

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
      await this.ensureNudgeChannel();
      await this.registerNudgeActionCategory();
      await registerNudgeBackgroundTask();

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
      // Do not latch initialized=true on failure: a failed first attempt
      // (e.g. background-task registration) must retry on next initialize(),
      // otherwise Quick Log replies have no background handler all process.
      this.initialized = false;
      return false;
    }
  }

  private async ensureNudgeChannel(): Promise<void> {
    try {
      if (typeof Notifications.setNotificationChannelAsync === "function") {
        const isMinimal = this.smartSettings.lockScreenDetail === "minimal";
        await Notifications.setNotificationChannelAsync(SMART_NUDGE_CHANNEL_ID, {
          name: "Smart Reminders",
          importance: Notifications.AndroidImportance?.DEFAULT ?? 3,
          lockscreenVisibility: isMinimal
            ? Notifications.AndroidNotificationVisibility?.PRIVATE ?? 2
            : Notifications.AndroidNotificationVisibility?.PUBLIC ?? 1,
          sound: "default",
        });
      }
    } catch {
      // Non-fatal on iOS or mock environments
    }
  }

  private async registerNudgeActionCategory(): Promise<void> {
    try {
      if (typeof Notifications.setNotificationCategoryAsync === "function") {
        // Android NotificationCompat displays at most 3 action buttons.
        // Default 3-button set restores Snooze alongside primary Log Cash & No Spend Today;
        // Voice stays accessible via quick-action preference or widget/shortcut.
        const primaryQuick =
          this.smartSettings.primaryQuickAction === "voice"
            ? {
                identifier: NUDGE_ACTION_VOICE,
                buttonTitle: "Voice",
                options: { opensAppToForeground: true },
              }
            : {
                identifier: NUDGE_ACTION_QUICK_REPLY,
                buttonTitle: "Quick Log",
                textInput: {
                  submitButtonTitle: "Add",
                  placeholder: "e.g. Transport 70",
                },
                options: { opensAppToForeground: false },
              };
        await Notifications.setNotificationCategoryAsync(SMART_NUDGE_CATEGORY_ID, [
          primaryQuick,
          {
            identifier: NUDGE_ACTION_CLEAN_DAY,
            buttonTitle: "No Spend Today",
            options: { opensAppToForeground: false },
          },
          {
            identifier: NUDGE_ACTION_SNOOZE,
            buttonTitle: "Snooze 2h",
            options: { opensAppToForeground: false },
          },
        ], { customDismissAction: true });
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
    if (updates.primaryQuickAction !== undefined) {
      await this.registerNudgeActionCategory();
    }
    if (updates.lockScreenDetail !== undefined) {
      await this.ensureNudgeChannel();
    }
    await this.replanSmartNudges(new Date(), { force: true });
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

  async hasNotificationPermission(): Promise<boolean> {
    try {
      const { status, granted } = (await Notifications.getPermissionsAsync()) as any;
      return status === "granted" || Boolean(granted);
    } catch {
      return false;
    }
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
   * Builds real data-backed signals from local SQLite (secret wallets strictly excluded).
   * Uses the exact same aggregates & safe-to-spend math as Dashboard and Widget.
   * On DB error, returns null so callers skip scheduling instead of inventing numbers.
   */
  async buildLiveNudgeSignals(now: Date = new Date()): Promise<NudgeContextSignals | null> {
    try {
      await DatabaseManager.getInstance().init();
      const database = DatabaseManager.getInstance().getDatabase();
      const { db } = require("../database/repositories");
      const { computeCashEnvelopeStatus } = require("../../features/transactions/services/learningRulesService");
      const { findPrimaryCashWallet } = require("../../features/wallets/services/widgetDataService");
      const [settings, wallets, budgets, categories, cashEnv] = await Promise.all([
        db.settings.getSettings().catch(() => null),
        db.wallets.getAllWallets({ includeArchived: true }),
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
             WHERE w.id = COALESCE(NULLIF(TRIM(t.account_id), ''), 'default_cash')
               AND (w.is_secret = 1 OR LOWER(COALESCE(w.type, '')) = 'secret')
           )`,
        [startOfDay(now).toISOString(), endOfDay(now).toISOString()],
      )) as { cnt?: number } | null;
      const logsToday = Number(todayRow?.cnt ?? 0);

      const lastTx = await db.transactions.getLastTransaction().catch(() => null);
      const daysSinceLastLog = lastTx?.date
        ? Math.max(0, Math.floor((now.getTime() - new Date(lastTx.date).getTime()) / 86_400_000))
        : 0;

      // Check upcoming debt/installment within 48h using local YYYY-MM-DD bounds
      const todayKey = getLocalDateKey(now);
      const horizonKey = getLocalDateKey(addDays(now, 2));
      const dueRow = (await database.getFirstAsync(
        `SELECT id FROM debts
         WHERE COALESCE(deleted, 0) = 0
           AND COALESCE(debt_type, 'i_owe') = 'i_owe'
           AND current_balance > 0
           AND due_date IS NOT NULL AND due_date != ''
           AND substr(due_date, 1, 10) >= ? AND substr(due_date, 1, 10) <= ?
         LIMIT 1`,
        [todayKey, horizonKey],
      )) as { id?: string } | null;

      // Real top category name (never fabricate "Food" when absent)
      const topCatId = agg.topCategoryIds[0]?.categoryId;
      const topCatName =
        (topCatId ? categories.find((c: any) => c.id === topCatId)?.name : undefined) || "";
      const currencyCode = (settings?.currency || "EGP").toUpperCase();

      // Honest cycle comparison (only populate diff when prior cycle had real activity and spend improved)
      const diffPct =
        agg.prevExpenses > 0 && agg.totalExpenses < agg.prevExpenses
          ? Math.round(((agg.prevExpenses - agg.totalExpenses) / agg.prevExpenses) * 100)
          : 0;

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
          days: String(daysLeft),
          daysLeft: String(daysLeft),
          silentDays: String(Math.max(1, daysSinceLastLog)),
          diff: diffPct > 0 ? String(diffPct) : "",
          cycle: formatCompactNumber(agg.totalExpenses),
          top: topCatName,
          currency: currencyCode,
        },
      };
    } catch (err) {
      console.warn("[NotificationService] Skipping nudge signals due to DB query error:", err);
      return null;
    }
  }

  private async cancelScheduledSmartNudges(options?: { includeSnooze?: boolean }): Promise<void> {
    const includeSnooze = Boolean(options?.includeSnooze);
    try {
      if (typeof Notifications.getAllScheduledNotificationsAsync === "function") {
        const all = await Notifications.getAllScheduledNotificationsAsync();
        for (const item of all) {
          const id = item.identifier || "";
          if (!includeSnooze && id.startsWith("smart-nudge-snooze-")) {
            continue;
          }
          if (
            id.startsWith("smart-nudge-") ||
            id.startsWith("transaction-reminder-")
          ) {
            await Notifications.cancelScheduledNotificationAsync?.(id).catch(() => {});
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
        channelId: SMART_NUDGE_CHANNEL_ID,
      } as any,
    });
  }

  /**
   * Replans local randomized smart nudges for remaining slots today + tomorrow.
   * Serialized via an in-flight mutex so concurrent calls never interleave, and only
   * records template/cooldown usage once a previously scheduled nudge has actually fired
   * (so reopening the app never burns 14-day templates or 2-20 day trigger cooldowns).
   */
  async replanSmartNudges(
    now: Date = new Date(),
    options?: { force?: boolean },
  ): Promise<PlannedNudge[]> {
    if (this.replanInFlight) {
      return this.replanInFlight;
    }
    this.replanInFlight = this._replanSmartNudgesInternal(
      now,
      Boolean(options?.force),
    ).finally(() => {
      this.replanInFlight = null;
    });
    return this.replanInFlight;
  }

  private async _replanSmartNudgesInternal(
    now: Date,
    force: boolean,
  ): Promise<PlannedNudge[]> {
    try {
      const permissions = await Notifications.getPermissionsAsync();
      if (permissions.status !== "granted" && !(permissions as any).granted) {
        return [];
      }

      this.smartSettings = await loadSmartNudgeSettings();
      if (!this.smartSettings.enabled || this.smartSettings.maxPerDay <= 0) {
        await this.cancelScheduledSmartNudges({ includeSnooze: true });
        return [];
      }

      // Guard quiet hours BEFORE cancelling existing nudges so empty waking windows never throw
      if (
        computeMaxSchedulableNudges(
          this.smartSettings.quietStartHour,
          this.smartSettings.quietEndHour,
        ) <= 0
      ) {
        return [];
      }

      // Once-per-day discipline: foreground resumes and widget refreshes
      // (non-forced) do not churn the schedule. Forced replans come from
      // transaction logging, settings changes, clean day/dismissal, boot.
      if (!force) {
        const gateState = await loadNudgeRuntimeState();
        if (!shouldReplanToday(gateState, now, false)) {
          return [];
        }
      }

      const [loadedState, signals] = await Promise.all([
        loadNudgeRuntimeState(),
        this.buildLiveNudgeSignals(now),
      ]);

      // Skip scheduling completely on DB error rather than fabricating numbers
      if (!signals) {
        return [];
      }

      let state = loadedState;
      const nowMs = now.getTime();
      const todayKey = getLocalDateKey(now);

      // Reconcile previously scheduled nudges:
      // 1) Any nudge whose scheduledAtMs <= nowMs already fired -> record in shownTodayByDate + cooldowns
      // 2) Any pending snooze still in the future today -> preserve it and count toward today's cap
      let pendingSnoozeCount = 0;
      try {
        if (typeof Notifications.getAllScheduledNotificationsAsync === "function") {
          const scheduledNow = await Notifications.getAllScheduledNotificationsAsync();
          for (const item of scheduledNow) {
            const id = item.identifier || "";
            if (id === `smart-nudge-snooze-${todayKey}`) {
              pendingSnoozeCount += 1;
            }
          }
        }
      } catch {
        // Non-fatal in mock environments
      }

      const pendingMetaRaw = await AsyncStorage.getItem("@financy_pending_nudge_meta_v1").catch(() => null);
      if (pendingMetaRaw) {
        try {
          const prevScheduled = JSON.parse(pendingMetaRaw) as Array<{
            identifier?: string;
            templateId: string;
            intent?: NudgeIntent;
            trigger?: string;
            scheduledAtMs: number;
          }>;
          for (const item of prevScheduled) {
            if (item && typeof item.scheduledAtMs === "number" && item.scheduledAtMs <= nowMs) {
              state.templateLastUsedMs[item.templateId] = item.scheduledAtMs;
              if (item.trigger) {
                (state.triggerCooldownMs as Record<string, number>)[item.trigger] = item.scheduledAtMs;
              }
              if (item.identifier && item.intent) {
                state = recordShownNudgeForDay(state, {
                  identifier: item.identifier,
                  templateId: item.templateId,
                  intent: item.intent,
                  scheduledAtMs: item.scheduledAtMs,
                });
              }
            }
          }
        } catch {
          // Ignore malformed meta
        }
      }

      // Preserve any active 2-hour snooze when rescheduling normal slots
      await this.cancelScheduledSmartNudges({ includeSnooze: false });

      const todayPlan = planNudgesForDay({
        targetDay: now,
        settings: this.smartSettings,
        state,
        signals,
        pendingSnoozeCount,
      });

      // Overlay cached/once-daily Arabic AI messages onto generic today slots
      // (trigger nudges, daily cap, quiet hours, and lock-screen privacy are preserved).
      let todayPlannedNudges = todayPlan.planned;
      if (this.smartSettings.aiMessagesEnabled !== false && todayPlannedNudges.length > 0) {
        try {
          const {
            getOrGenerateDailyAiMessages,
            applyAiMessagesToPlannedNudges,
          } = require("../../features/analysis/services/aiDailyMessagesService");
          const aiBundle = await getOrGenerateDailyAiMessages(now);
          todayPlannedNudges = applyAiMessagesToPlannedNudges(
            todayPlannedNudges,
            aiBundle,
            this.smartSettings.lockScreenDetail,
          );
        } catch {
          // Non-fatal: fall back seamlessly to local templates
        }
      }

      const tomorrow = addDays(now, 1);
      const tomorrowState: NudgeRuntimeState = {
        ...state,
        templateLastUsedMs: {
          ...state.templateLastUsedMs,
          ...Object.fromEntries(
            todayPlannedNudges.map((p) => [p.templateId, p.scheduledAt.getTime()]),
          ),
        },
        lastScheduledMinutes:
          todayPlannedNudges.length > 0
            ? todayPlannedNudges.map((p) => p.minuteOfDay)
            : state.lastScheduledMinutes,
      };
      const tomorrowPlan = planNudgesForDay({
        targetDay: tomorrow,
        settings: this.smartSettings,
        state: tomorrowState,
        signals: {
          ...signals,
          logsToday: 0,
          daysSinceLastLog: signals.daysSinceLastLog + 1,
          isHighSpendDay: false,
          isWeeklyReviewDay: tomorrow.getDay() === this.smartSettings.weeklyReviewWeekday,
          // No stale numbers tomorrow: amounts blanked, day counts recomputed.
          params: buildTomorrowNudgeParams(signals.params),
        },
        detailLevelOverride: "minimal",
      });

      const allPlanned = [...todayPlannedNudges, ...tomorrowPlan.planned];
      for (const nudge of allPlanned) {
        await this.schedulePlannedNudge(nudge);
      }

      // Preserve a still-pending snooze in the meta so it counts as shown
      // on its scheduled date when it fires.
      const preservedSnoozeMeta = (() => {
        try {
          const prev = pendingMetaRaw ? JSON.parse(pendingMetaRaw) : [];
          return (Array.isArray(prev) ? prev : []).filter(
            (item: any) =>
              item &&
              typeof item.identifier === "string" &&
              item.identifier.startsWith("smart-nudge-snooze-") &&
              typeof item.scheduledAtMs === "number" &&
              item.scheduledAtMs > nowMs,
          );
        } catch {
          return [];
        }
      })();
      await AsyncStorage.setItem(
        "@financy_pending_nudge_meta_v1",
        JSON.stringify([
          ...allPlanned.map((p) => ({
            identifier: p.identifier,
            templateId: p.templateId,
            intent: p.intent,
            trigger: p.trigger,
            scheduledAtMs: p.scheduledAt.getTime(),
          })),
          ...preservedSnoozeMeta,
        ]),
      ).catch(() => {});

      if (todayPlan.planned.length > 0) {
        state.lastScheduledMinutes = todayPlan.planned.map((p) => p.minuteOfDay);
      }
      state.lastReplanDateKey = todayKey;
      state.lastTimezoneOffsetMinutes = now.getTimezoneOffset();
      await saveNudgeRuntimeState(state);
      return allPlanned;
    } catch (error) {
      console.warn("[NotificationService] Smart nudge replan warning:", error);
      return [];
    }
  }

  /**
   * Sends an immediate real-data English nudge ("Send Test Nudge Now") with action buttons.
   * Never consumes the user's daily reminder cap (`shownTodayByDate`).
   */
  async sendImmediateTestNudge(now: Date = new Date()): Promise<PlannedNudge | null> {
    try {
      await this.ensureNudgeChannel();
      await this.registerNudgeActionCategory();
      await registerNudgeBackgroundTask();
      this.smartSettings = await loadSmartNudgeSettings();
      const [state, signals] = await Promise.all([
        loadNudgeRuntimeState(),
        this.buildLiveNudgeSignals(now),
      ]);
      if (!signals) {
        return null;
      }

      const template = selectTemplateWithoutRepeat(
        "cash_capture",
        this.smartSettings.tone,
        state.templateLastUsedMs,
        now.getTime(),
        Math.random,
        new Set(),
        undefined,
        signals.params,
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
            isTestNudge: true,
          },
        },
        trigger: null,
      });

      // Intentionally do NOT add test nudge to `shownTodayByDate` so it never consumes the daily cap.
      state.stats.sent += 1;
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
    userText?: string,
  ): Promise<{
    route: "quick_add" | "voice_capture" | "pending_review" | null;
    snoozed?: boolean;
    cleanDay?: boolean;
    pendingAdded?: number;
  }> {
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

    if (actionIdentifier === NUDGE_ACTION_QUICK_REPLY) {
      const replyText = (userText || "").trim();
      if (!replyText) {
        return { route: "quick_add" };
      }
      state = applyNudgeAction(state, "quick_cash", now, nudgeId);
      await saveNudgeRuntimeState(state);

      try {
        const {
          enqueueNotificationQuickReplyToPending,
        } = require("../../features/transactions/services/pendingCaptureService");
        const result = await enqueueNotificationQuickReplyToPending(replyText, now);
        if (result.ok && result.created.length > 0) {
          const first = result.created[0];
          const count = result.created.length;
          const [settings, hideBalancesRaw] = await Promise.all([
            loadSmartNudgeSettings(),
            AsyncStorage.getItem("dashboardHideBalances").catch(() => null),
          ]);
          const hideDetails =
            settings.lockScreenDetail === "minimal" || hideBalancesRaw === "true";
          const summaryBody = hideDetails
            ? count === 1
              ? "1 entry saved to Pending. Tap to review."
              : `${count} entries saved to Pending. Tap to review.`
            : count === 1
              ? `${first.amount} ${first.currency} (${first.description}) saved to Pending. Tap to review.`
              : `${count} entries saved to Pending. Tap to review and confirm.`;
          await Notifications.scheduleNotificationAsync({
            content: {
              title: "Added to Pending Review",
              body: summaryBody,
              data: {
                type: "pending-review",
                proposalId: first.id,
              },
              sound: false,
            },
            trigger: null,
          }).catch(() => {});
          return { route: null, pendingAdded: count };
        }
        await Notifications.scheduleNotificationAsync({
          content: {
            title: "Could not detect an amount",
            body: "Include a number like \"Transport 70\" or tap to enter manually.",
            data: { type: "smart_nudge" },
            sound: false,
          },
          trigger: null,
        }).catch(() => {});
      } catch (err) {
        console.warn("[NotificationService] Quick reply capture failed:", err);
      }
      return { route: null, pendingAdded: 0 };
    }

    if (actionIdentifier === NUDGE_ACTION_CLEAN_DAY) {
      state = applyCleanDay(state, now, nudgeId);
      await saveNudgeRuntimeState(state);
      await this.cancelScheduledSmartNudges({ includeSnooze: true });
      await this.replanSmartNudges(now, { force: true });
      return { route: null, cleanDay: true };
    }

    if (actionIdentifier === NUDGE_ACTION_SNOOZE) {
      const settings = await loadSmartNudgeSettings();
      // Count pending nudges scheduled on the snooze's target date so the
      // snooze cannot push the day over maxPerDay.
      const targetKey = getLocalDateKey(new Date(now.getTime() + 2 * 60 * 60 * 1000));
      let pendingOnScheduledDay = 0;
      try {
        if (typeof Notifications.getAllScheduledNotificationsAsync === "function") {
          const scheduled = await Notifications.getAllScheduledNotificationsAsync();
          for (const item of scheduled) {
            const id = item.identifier || "";
            if (!id.startsWith("smart-nudge-") || id.startsWith("smart-nudge-test-")) continue;
            const trigger: any = (item as any).trigger;
            const triggerMs =
              typeof trigger?.date === "number"
                ? trigger.date
                : trigger?.date instanceof Date
                  ? trigger.date.getTime()
                  : typeof trigger?.value === "number"
                    ? trigger.value
                    : NaN;
            const scheduledKey = Number.isFinite(triggerMs)
              ? getLocalDateKey(new Date(triggerMs))
              : id.startsWith(`smart-nudge-${targetKey}-`) ||
                  id === `smart-nudge-snooze-${targetKey}`
                ? targetKey
                : null;
            if (scheduledKey === targetKey) pendingOnScheduledDay += 1;
          }
        }
      } catch {
        // Non-fatal in mock environments; shown-count cap still applies.
      }
      const snooze = computeSnoozeSchedule(now, settings, state, {
        pendingOnScheduledDay,
      });
      state = applyNudgeAction(
        state,
        "snooze",
        now,
        nudgeId,
        snooze.allowed ? snooze.scheduledAt : null,
      );
      await saveNudgeRuntimeState(state);
      if (snooze.allowed && snooze.scheduledAt) {
        const signals = await this.buildLiveNudgeSignals(now);
        if (!signals) {
          return { route: null, snoozed: false };
        }
        const template = selectTemplateWithoutRepeat(
          (data.intent || "cash_capture") as any,
          settings.tone,
          state.templateLastUsedMs,
          now.getTime(),
          Math.random,
          new Set(),
          undefined,
          signals.params,
        );
        const rendered = renderNudgeTemplate(template, signals.params, settings.lockScreenDetail);
        const snoozeIdentifier = `smart-nudge-snooze-${getLocalDateKey(snooze.scheduledAt)}`;
        await this.schedulePlannedNudge({
          identifier: snoozeIdentifier,
          scheduledAt: snooze.scheduledAt,
          minuteOfDay: snooze.scheduledAt.getHours() * 60 + snooze.scheduledAt.getMinutes(),
          intent: template.intent,
          templateId: template.id,
          tone: settings.tone,
          title: rendered.title,
          body: rendered.body,
        });
        // Record in pending meta so the snooze counts as shown on its
        // scheduled date when a later replan reconciles fired nudges.
        try {
          const raw = await AsyncStorage.getItem("@financy_pending_nudge_meta_v1");
          const prev = raw ? JSON.parse(raw) : [];
          const next = (Array.isArray(prev) ? prev : []).filter(
            (item: any) => item?.identifier !== snoozeIdentifier,
          );
          next.push({
            identifier: snoozeIdentifier,
            templateId: template.id,
            intent: template.intent,
            scheduledAtMs: snooze.scheduledAt.getTime(),
          });
          await AsyncStorage.setItem("@financy_pending_nudge_meta_v1", JSON.stringify(next));
        } catch {
          // Non-fatal
        }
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

    // Dismissed (customDismissAction identifier, or any unknown action:
    // the dismissal signal feeding the 3-dismissal pause is never dropped)
    state = applyDismissal(state, now.getTime(), nudgeId);
    await saveNudgeRuntimeState(state);
    await this.replanSmartNudges(now, { force: true });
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
        this.replanSmartNudges(new Date(), { force: true }).catch(() => {});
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
        ? `Budget Exceeded: ${budgetName}`
        : `Approaching ${budgetName} Limit`;
      const body = isOver
        ? `Spent ${spentFormatted} (${Math.round(percentageUsed)}% of ${limitFormatted} limit).`
        : `You've used ${Math.round(percentageUsed)}% of your ${budgetName} budget (${spentFormatted} / ${limitFormatted}).`;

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

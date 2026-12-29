import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { NativeModules } from "react-native";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Notifications: any = require("expo-notifications");
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import {
  NUDGE_TEMPLATES,
  parseRenderedNudgeNumber,
  validateBudgetAlertClaim,
  validateNudgeTemplateClaim,
} from "../../src/infrastructure/notifications/nudgeMessages";
import {
  DEFAULT_NUDGE_STATE,
  DEFAULT_SMART_NUDGE_SETTINGS,
  getLocalDateKey,
  loadNudgeRuntimeState,
  planNudgesForDay,
  revalidatePlannedNudgeForSend,
  saveSmartNudgeSettings,
  selectTemplateWithoutRepeat,
  type NudgeContextSignals,
  type NudgeRuntimeState,
  type PlannedNudge,
} from "../../src/infrastructure/notifications/nudgeEngine";
import NotificationService, {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_ACTION_QUICK_REPLY,
  NUDGE_ACTION_SNOOZE,
} from "../../src/infrastructure/notifications/notificationService";
import {
  drainPendingNativeNudgeActions,
  processNativeNudgeAction,
} from "../../src/infrastructure/notifications/nudgeActionBackground";
import { claimNotificationResponseKey } from "../../src/infrastructure/notifications/nudgeBackgroundTask";
import { parseAndValidateFinancyDeepLink } from "../../src/app/bootstrap/deepLinkValidator";

function wrapNodeSqlite(raw: DatabaseSync): SqliteLikeDatabase {
  const flatten = (params: any[]) =>
    params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async getFirstAsync<T = any>(sql: string, ...params: any[]): Promise<T | null> {
      return (raw.prepare(sql).get(...flatten(params)) as T) ?? null;
    },
    async getAllAsync<T = any>(sql: string, ...params: any[]): Promise<T[]> {
      return raw.prepare(sql).all(...flatten(params)) as T[];
    },
    async runAsync(sql: string, ...params: any[]) {
      return raw.prepare(sql).run(...flatten(params));
    },
  };
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export async function runNativeNudgeAndClaimValidationTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

  // ═══════════════════════════════════════════════════════════════════════
  // PART 1: BUG 2 — Nudge trigger & claim revalidation
  // ═══════════════════════════════════════════════════════════════════════

  assert.equal(parseRenderedNudgeNumber("58"), 58);
  assert.equal(parseRenderedNudgeNumber("191.13"), 191.13);
  assert.equal(parseRenderedNudgeNumber("1,250.5 EGP"), 1250.5);
  assert.equal(parseRenderedNudgeNumber("1.5K"), 1500);
  assert.equal(parseRenderedNudgeNumber("٥٨"), 58);

  const highSpendPlayful = NUDGE_TEMPLATES.find((t) => t.id === "pu_playful_3")!;
  assert.ok(highSpendPlayful, "high_spend_day playful template exists");

  // Exact reproduced Samsung A55 bug: today=58, safe=191.13 must NEVER fire "above your pace"
  const reproducedParams = {
    today: "58",
    safe: "191.13",
    cash: "600",
    days: "12",
    daysLeft: "12",
    silentDays: "",
    diff: "",
    cycle: "1,200",
    top: "Food",
    currency: "EGP",
  };
  assert.equal(
    validateNudgeTemplateClaim(
      highSpendPlayful,
      reproducedParams,
      { isHighSpendDay: true }, // Even with a stale true signal, rendered 58 <= 191.13 rejects it!
      "full",
    ).valid,
    false,
    "today=58 vs safe=191.13 must fail high_spend_day claim validation even if signal is stale",
  );

  // Equal rounded display (191 vs 191) must also fail "above your pace"
  assert.equal(
    validateNudgeTemplateClaim(
      highSpendPlayful,
      { ...reproducedParams, today: "191", safe: "191" },
      { isHighSpendDay: true },
      "full",
    ).valid,
    false,
    "today=191 vs safe=191 must not claim 'above your pace'",
  );

  // True high spend day: today=240 > safe=191.13 MUST pass
  const trueHighSpendParams = { ...reproducedParams, today: "240", safe: "191.13" };
  assert.equal(
    validateNudgeTemplateClaim(
      highSpendPlayful,
      trueHighSpendParams,
      { isHighSpendDay: true },
      "full",
    ).valid,
    true,
    "today=240 > safe=191.13 must pass high_spend_day claim validation",
  );

  // Planner with exact reproduced numbers (today=58, safe=191.13) + stale isHighSpendDay=true
  // AND exhausted 14-day everyday templates must NEVER emit "above your ... pace" or Busy spending day!
  const testDay = new Date(2026, 11, 29, 8, 30, 0, 0);
  const exhaustedState: NudgeRuntimeState = {
    ...DEFAULT_NUDGE_STATE,
    templateLastUsedMs: Object.fromEntries(
      NUDGE_TEMPLATES.filter((t) => !t.triggerTag).map((t) => [t.id, testDay.getTime() - 3600_000]),
    ),
  };
  const staleHighSpendSignals: NudgeContextSignals = {
    now: testDay,
    logsToday: 1,
    daysSinceLastLog: 0,
    hasRecentAtmCashGap: false,
    isPaydayWindow: false,
    hasUpcomingObligation48h: false,
    isHighSpendDay: true, // Stale flag contradicting rendered 58 vs 191.13
    isWeeklyReviewDay: false,
    params: reproducedParams,
  };
  const plannedStale = planNudgesForDay({
    targetDay: testDay,
    settings: { ...DEFAULT_SMART_NUDGE_SETTINGS, lockScreenDetail: "full", tone: "playful" },
    state: exhaustedState,
    signals: staleHighSpendSignals,
    rng: makeSeededRng(77),
  });
  assert.equal(plannedStale.planned.length, 5, "Planner still fills 5 valid neutral slots");
  for (const p of plannedStale.planned) {
    assert.notEqual(p.trigger, "high_spend_day", "high_spend_day trigger must not fire when today=58 <= safe=191.13");
    assert.ok(
      !/above your|busy spending day|higher spend today|high spend day/i.test(`${p.title} ${p.body}`),
      `Contradictory high-spend copy leaked: "${p.title} — ${p.body}"`,
    );
  }

  // Planner with today=240 > safe=191.13 DOES emit high_spend_day
  const realHighSpendPlan = planNudgesForDay({
    targetDay: testDay,
    settings: { ...DEFAULT_SMART_NUDGE_SETTINGS, lockScreenDetail: "full", tone: "playful" },
    state: { ...DEFAULT_NUDGE_STATE },
    signals: {
      ...staleHighSpendSignals,
      isHighSpendDay: true,
      params: trueHighSpendParams,
    },
    rng: makeSeededRng(77),
  });
  const highSpendPlanned = realHighSpendPlan.planned.find((p) => p.trigger === "high_spend_day");
  assert.ok(highSpendPlanned, "today=240 > safe=191.13 must fire high_spend_day nudge");
  assert.ok(
    highSpendPlanned.body.includes("240") && highSpendPlanned.body.includes("191.13"),
    `high_spend_day nudge must render accurate numbers: ${highSpendPlanned.body}`,
  );

  // Send-time revalidation: a previously planned high_spend_day nudge revalidated against
  // fresh today=58, safe=191.13 swaps to a neutral template and clears the trigger.
  const stalePlannedNudge: PlannedNudge = {
    identifier: "smart-nudge-2026-12-29-0",
    scheduledAt: new Date(testDay.getTime() + 3600_000),
    minuteOfDay: 600,
    intent: "payday_or_upcoming",
    trigger: "high_spend_day",
    templateId: "pu_playful_3",
    tone: "playful",
    title: "Busy spending day!",
    body: "Today's logged spend hit 58 EGP (above your 191.13 EGP/day pace). Worth a quick glance!",
  };
  const revalidated = revalidatePlannedNudgeForSend(
    stalePlannedNudge,
    { ...staleHighSpendSignals, isHighSpendDay: false },
    "full",
  );
  assert.ok(revalidated, "Revalidation falls back cleanly to a neutral template");
  assert.equal(revalidated.trigger, undefined, "False trigger is stripped on fallback");
  assert.notEqual(revalidated.templateId, "pu_playful_3");
  assert.ok(
    !/above your|busy spending day/i.test(`${revalidated.title} ${revalidated.body}`),
    "Revalidated message must not contain contradicted pace claim",
  );

  // Audit ALL other trigger & claim templates:
  // 1) Payday with daysLeft=18 -> rejected; daysLeft=2 -> valid
  const paydayTpl = NUDGE_TEMPLATES.find((t) => t.id === "pu_playful_1")!;
  assert.equal(
    validateNudgeTemplateClaim(paydayTpl, { ...reproducedParams, daysLeft: "18" }, { isPaydayWindow: true }, "full").valid,
    false,
    "Payday claim must reject daysLeft=18",
  );
  assert.equal(
    validateNudgeTemplateClaim(paydayTpl, { ...reproducedParams, daysLeft: "2" }, { isPaydayWindow: true }, "full").valid,
    true,
    "Payday claim must accept daysLeft=2",
  );

  // 2) Upcoming payment with hasUpcomingObligation48h=false -> rejected
  const upcomingTpl = NUDGE_TEMPLATES.find((t) => t.id === "pu_playful_2")!;
  assert.equal(
    validateNudgeTemplateClaim(upcomingTpl, reproducedParams, { hasUpcomingObligation48h: false }, "full").valid,
    false,
    "Upcoming claim must reject when hasUpcomingObligation48h=false",
  );

  // 3) Cash gap with cash=0 -> rejected; cash=400 -> valid
  const cashGapTpl = NUDGE_TEMPLATES.find((t) => t.id === "cgs_playful_1")!;
  assert.equal(
    validateNudgeTemplateClaim(cashGapTpl, { ...reproducedParams, cash: "0" }, { hasRecentAtmCashGap: true }, "full").valid,
    false,
    "Cash gap claim must reject cash=0",
  );
  assert.equal(
    validateNudgeTemplateClaim(cashGapTpl, { ...reproducedParams, cash: "400" }, { hasRecentAtmCashGap: true }, "full").valid,
    true,
  );

  // 4) Silence with logsToday=1 or silentDays=1 -> rejected; silentDays=3 & logsToday=0 -> valid
  const silenceTpl = NUDGE_TEMPLATES.find((t) => t.id === "cgs_direct_2")!;
  assert.equal(
    validateNudgeTemplateClaim(silenceTpl, { ...reproducedParams, silentDays: "1" }, { daysSinceLastLog: 1, logsToday: 0 }, "full").valid,
    false,
    "Silence claim must reject 1 day",
  );
  assert.equal(
    validateNudgeTemplateClaim(silenceTpl, { ...reproducedParams, silentDays: "3" }, { daysSinceLastLog: 3, logsToday: 1 }, "full").valid,
    false,
    "Silence claim must reject when user already logged today",
  );
  assert.equal(
    validateNudgeTemplateClaim(silenceTpl, { ...reproducedParams, silentDays: "3" }, { daysSinceLastLog: 3, logsToday: 0 }, "full").valid,
    true,
  );

  // 5) Positive reinforcement & safe room claims:
  // "Only {today} logged today" rejected when today > safe; "safely spend {safe}" rejected when safe=0
  const lowTodayTpl = NUDGE_TEMPLATES.find((t) => t.id === "pr_playful_3")!;
  assert.equal(
    validateNudgeTemplateClaim(lowTodayTpl, { ...reproducedParams, today: "300", safe: "100" }, undefined, "full").valid,
    false,
    "pr_playful_3 ('Only X logged today') must reject when today > safe",
  );
  const safeRoomTpl = NUDGE_TEMPLATES.find((t) => t.id === "sts_playful_1")!;
  assert.equal(
    validateNudgeTemplateClaim(safeRoomTpl, { ...reproducedParams, safe: "0" }, undefined, "full").valid,
    false,
    "Safe room template must reject safe=0",
  );

  // 6) Budget alert claim validation
  assert.equal(
    validateBudgetAlertClaim({ spentFormatted: "58 EGP", limitFormatted: "191.13 EGP", percentageUsed: 110 }).valid,
    false,
    "Budget Exceeded alert must reject contradictory spent < limit",
  );
  assert.equal(
    validateBudgetAlertClaim({ spentFormatted: "240 EGP", limitFormatted: "200 EGP", percentageUsed: 120 }).valid,
    true,
    "Valid Budget Exceeded alert passes",
  );

  // 7) 10-day rotation across all 3 tones with zero active triggers: NO trigger template ever leaks
  for (const tone of ["playful", "calm", "direct"] as const) {
    let state: NudgeRuntimeState = { ...DEFAULT_NUDGE_STATE, templateLastUsedMs: {}, lastScheduledMinutes: [] };
    const rng = makeSeededRng(100 + tone.length);
    for (let d = 0; d < 10; d++) {
      const day = new Date(2026, 6, 1 + d, 7, 30, 0, 0);
      const res = planNudgesForDay({
        targetDay: day,
        settings: { ...DEFAULT_SMART_NUDGE_SETTINGS, tone, lockScreenDetail: "full" },
        state,
        signals: {
          now: day,
          logsToday: 0,
          daysSinceLastLog: 0,
          hasRecentAtmCashGap: false,
          isPaydayWindow: false,
          hasUpcomingObligation48h: false,
          isHighSpendDay: false,
          isWeeklyReviewDay: false,
          params: reproducedParams,
        },
        rng,
      });
      assert.equal(res.planned.length, 5, `${tone} day ${d}: expected 5 nudges`);
      for (const p of res.planned) {
        const tpl = NUDGE_TEMPLATES.find((t) => t.id === p.templateId)!;
        assert.equal(tpl.triggerTag, undefined, `${tone} day ${d}: trigger template ${tpl.id} leaked into generic slot`);
        assert.notEqual(tpl.intent, "weekly_review", `${tone} day ${d}: weekly_review leaked on non-review day`);
      }
      state = {
        ...state,
        lastScheduledMinutes: res.planned.map((p) => p.minuteOfDay),
        templateLastUsedMs: {
          ...state.templateLastUsedMs,
          ...Object.fromEntries(res.planned.map((p) => [p.templateId, p.scheduledAt.getTime()])),
        },
      };
    }
  }

  // Fallback check directly on selectTemplateWithoutRepeat when trigger claim fails
  const fallbackSelected = selectTemplateWithoutRepeat(
    "payday_or_upcoming",
    "playful",
    {},
    testDay.getTime(),
    makeSeededRng(1),
    new Set(),
    "high_spend_day",
    reproducedParams,
    staleHighSpendSignals,
    "full",
  );
  assert.equal(fallbackSelected.triggerTag, undefined, "Failed trigger falls back strictly to neutral template");

  // ═══════════════════════════════════════════════════════════════════════
  // PART 2: BUG 1 — Native Smart Nudge Actions, Dedupe, Pending-Only, Parity
  // ═══════════════════════════════════════════════════════════════════════

  // Native Kotlin & Expo plugin parity checks
  const nativeKt = read("android/app/src/main/java/com/sobhy/financy/SmartNudgeNativeModule.kt");
  const pluginKt = read("plugins/native/android/java/com/sobhy/financy/SmartNudgeNativeModule.kt");
  assert.equal(nativeKt, pluginKt, "SmartNudgeNativeModule.kt must be byte-for-byte identical in android/ and plugins/");
  assert.equal(
    read("android/app/src/main/java/com/sobhy/financy/FinancyCashWidgetProvider.kt"),
    read("plugins/native/android/java/com/sobhy/financy/FinancyCashWidgetProvider.kt"),
    "FinancyCashWidgetProvider.kt must stay identical in android/ and plugins/",
  );
  assert.ok(nativeKt.includes('"No Spend Yet"'), "Native action label must be 'No Spend Yet'");
  assert.ok(!nativeKt.includes('"No Spend Today"'), "Old 'No Spend Today' label must be removed");
  assert.ok(nativeKt.includes("class FinancyNudgeActionReceiver : BroadcastReceiver()"));
  assert.ok(nativeKt.includes("class FinancyNudgeAlarmReceiver : BroadcastReceiver()"));
  assert.ok(nativeKt.includes("RemoteInput.Builder(KEY_QUICK_REPLY_TEXT)"));
  assert.ok(nativeKt.includes("PendingIntent.FLAG_MUTABLE"), "Android 12+ RemoteInput PendingIntent must be mutable");
  assert.ok(nativeKt.includes("setAndAllowWhileIdle"), "AlarmManager must use setAndAllowWhileIdle (no SCHEDULE_EXACT_ALARM crash)");
  // Spinner-clear invariant: native receiver cancels notification BEFORE dispatching HeadlessJS
  const receiverStart = nativeKt.indexOf("class FinancyNudgeActionReceiver");
  const cancelIdx = nativeKt.indexOf(".cancel(SmartNudgeStore.NOTIFICATION_TAG", receiverStart);
  const dispatchIdx = nativeKt.indexOf("dispatchActionHeadlessTask(", receiverStart);
  assert.ok(cancelIdx > receiverStart && dispatchIdx > cancelIdx, "Native receiver must cancel notification before starting HeadlessJS");

  // Manifest + MainApplication + withFinancyNative + index.ts wiring
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  const pluginJs = read("plugins/withFinancyNative.js");
  const mainApp = read("android/app/src/main/java/com/sobhy/financy/MainApplication.kt");
  assert.ok(manifest.includes('android:name=".FinancyNudgeAlarmReceiver"') && manifest.includes('android:name=".FinancyNudgeActionReceiver"'));
  assert.ok(pluginJs.includes(".FinancyNudgeAlarmReceiver") && pluginJs.includes(".FinancyNudgeActionReceiver"));
  assert.ok(mainApp.includes("SmartNudgeNativePackage()") && pluginJs.includes("SmartNudgeNativePackage()"));
  assert.ok(read("index.ts").includes('AppRegistry.registerHeadlessTask("NudgeActionHeadlessTask"'));
  assert.deepEqual(parseAndValidateFinancyDeepLink("financy://pending-review"), { route: "pending-review" });

  // Behavioral tests for killed-app native action headless handler, dedupe, Snooze, Clean Day, pending-only
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance() as any;
  const prevDb = { db: dbManager.db, init: dbManager.isInitialized, promise: dbManager.initPromise };
  const origNativeMod = (NativeModules as any).SmartNudgeNativeModule;
  const origSchedule = Notifications.scheduleNotificationAsync;

  const nativeScheduled: any[] = [];
  const nativeShownNow: any[] = [];
  const nativeResultNotifs: any[] = [];
  const nativeDismissedIds: string[] = [];
  const nativeCancelledCalls: boolean[] = [];
  const ackedKeys: string[] = [];
  let pendingQueue: any[] = [];

  const mockBridge = {
    scheduleNudge: async (json: string) => {
      nativeScheduled.push(JSON.parse(json));
      return true;
    },
    showNudgeNow: async (json: string) => {
      nativeShownNow.push(JSON.parse(json));
      return true;
    },
    cancelScheduledNudges: async (includeSnooze: boolean) => {
      nativeCancelledCalls.push(includeSnooze);
      return true;
    },
    getScheduledNudges: async () => JSON.stringify(nativeScheduled),
    showResultNotification: async (
      identifier: string,
      title: string,
      body: string,
      deepLinkUrl: string,
      isMinimal: boolean,
    ) => {
      nativeResultNotifs.push({ identifier, title, body, deepLinkUrl, isMinimal });
      return true;
    },
    dismissNudgeNotification: async (identifier: string) => {
      nativeDismissedIds.push(identifier);
      return true;
    },
    getPendingActions: async () => JSON.stringify(pendingQueue),
    acknowledgePendingAction: async (responseKey: string) => {
      ackedKeys.push(responseKey);
      pendingQueue = pendingQueue.filter((item) => item.responseKey !== responseKey);
      return true;
    },
  };

  try {
    await AsyncStorage.clear();
    await runDatabaseMigrations(wrapped);
    dbManager.db = wrapped;
    dbManager.isInitialized = true;
    dbManager.initPromise = Promise.resolve();
    (NativeModules as any).SmartNudgeNativeModule = mockBridge;
    Notifications.scheduleNotificationAsync = async () => "expo_fallback_id";

    const nowMs = new Date(2026, 11, 29, 13, 0, 0, 0).getTime();
    rawDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0, ${nowMs}, ${nowMs}, 0, 'synced');
      INSERT INTO categories (id, name, type, entry_count) VALUES
        ('cat_food', 'Food', 'expense', 0),
        ('cat_transport', 'Transport', 'expense', 0);
    `);
    await saveSmartNudgeSettings({
      ...DEFAULT_SMART_NUDGE_SETTINGS,
      lockScreenDetail: "minimal",
    });

    // 1. Killed-app Arabic direct reply: "فطار ٢٠ جنيه"
    const replyPayload = {
      responseKey: "smart-nudge-2026-12-29-0::NUDGE_QUICK_REPLY",
      nudgeId: "smart-nudge-2026-12-29-0",
      actionIdentifier: NUDGE_ACTION_QUICK_REPLY,
      userText: "فطار ٢٠ جنيه",
      templateId: "cc_playful_1",
      intent: "cash_capture",
      tone: "playful",
      scheduledAtMs: nowMs - 60_000,
      receivedAtMs: nowMs,
    };
    pendingQueue = [replyPayload];

    // Concurrent race (e.g. headless + bootstrap firing simultaneously) must run ONCE
    const [r1, r2] = await Promise.all([
      processNativeNudgeAction(replyPayload, mockBridge),
      processNativeNudgeAction(replyPayload, mockBridge),
    ]);
    assert.equal(Number(r1.handled) + Number(r2.handled), 1, "Concurrent duplicate delivery must execute exactly once");
    assert.equal(Number(r1.deduped || false) + Number(r2.deduped || false), 1, "Second concurrent caller must be deduped");

    // Pending-only rule: 1 pending_proposals row, ZERO transactions rows!
    const pendingRows = rawDb.prepare("SELECT * FROM pending_proposals WHERE source = 'notification_reply'").all() as any[];
    const txCount = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
    assert.equal(pendingRows.length, 1, "Direct reply must enqueue 1 pending proposal without opening app");
    assert.equal(pendingRows[0].amount, 20, "Arabic-Indic '٢٠' must parse to 20");
    assert.equal(pendingRows[0].category_id, "cat_food", "'فطار' must resolve to Food category");
    assert.equal(txCount, 0, "Owner hard rule: direct reply must NEVER auto-save to transactions");

    // On successful Quick Log: notification is dismissed cleanly and NO lingering
    // follow-up notification stays in the tray.
    assert.equal(nativeResultNotifs.length, 0, "Successful Quick Log must not leave a lingering follow-up notification");
    assert.ok(nativeDismissedIds.includes(replyPayload.nudgeId), "Original nudge notification is dismissed cleanly");
    assert.ok(ackedKeys.includes(replyPayload.responseKey), "Native pending action acknowledged after handling");

    // Opening app afterwards (bootstrap drain + expo replay) must NOT duplicate!
    pendingQueue = [replyPayload]; // Even if queue still had the item, shared dedupe stops it
    const drainAfter = await drainPendingNativeNudgeActions(mockBridge);
    assert.equal(drainAfter.processed, 0);
    assert.equal(drainAfter.deduped, 1);
    assert.equal(await claimNotificationResponseKey(replyPayload.responseKey), false, "Shared dedupe blocks expo/bootstrap replay");
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) AS c FROM pending_proposals WHERE source = 'notification_reply'").get() as any).c,
      1,
      "Opening app must not duplicate the pending proposal",
    );

    // 2. Snooze 2h via native headless handler
    nativeScheduled.length = 0;
    const snoozePayload = {
      responseKey: "smart-nudge-2026-12-29-1::NUDGE_SNOOZE",
      nudgeId: "smart-nudge-2026-12-29-1",
      actionIdentifier: NUDGE_ACTION_SNOOZE,
      templateId: "cc_playful_2",
      intent: "cash_capture",
      tone: "playful",
      scheduledAtMs: nowMs,
      receivedAtMs: nowMs,
    };
    const snoozeRes = await processNativeNudgeAction(snoozePayload, mockBridge);
    assert.equal(snoozeRes.handled, true);
    assert.equal(snoozeRes.snoozed, true, "Snooze 2h must schedule natively");
    assert.equal(nativeScheduled.length, 1);
    assert.equal(nativeScheduled[0].identifier, `smart-nudge-snooze-${getLocalDateKey(new Date(nowMs))}`);
    const snoozeReplay = await processNativeNudgeAction(snoozePayload, mockBridge);
    assert.equal(snoozeReplay.deduped, true, "Snooze replay must be deduped");
    assert.equal(nativeScheduled.length, 1, "Snooze replay must not schedule a second alarm");

    // 3. "No Spend Yet" via native headless handler: records check-in WITHOUT cancelling rest-of-day nudges
    nativeCancelledCalls.length = 0;
    const cleanPayload = {
      responseKey: "smart-nudge-2026-12-29-2::NUDGE_CLEAN_DAY",
      nudgeId: "smart-nudge-2026-12-29-2",
      actionIdentifier: NUDGE_ACTION_CLEAN_DAY,
      templateId: "cc_playful_3",
      intent: "cash_capture",
      tone: "playful",
      scheduledAtMs: nowMs,
      receivedAtMs: nowMs,
    };
    const cleanRes = await processNativeNudgeAction(cleanPayload, mockBridge);
    assert.equal(cleanRes.handled, true);
    assert.equal(cleanRes.cleanDay, true, "No Spend Yet must apply cleanly");
    assert.equal(nativeCancelledCalls.length, 0, "No Spend Yet must NOT cancel remaining native nudges for today");
    const runtimeAfterClean = await loadNudgeRuntimeState();
    assert.equal(runtimeAfterClean.cleanDayDateKey, getLocalDateKey(new Date(nowMs)));

    // 4. Test nudge routes through native showNudgeNow on Android
    nativeShownNow.length = 0;
    const testNudge = await NotificationService.getInstance().sendImmediateTestNudge(new Date(nowMs));
    assert.ok(testNudge, "Test nudge created");
    assert.equal(nativeShownNow.length, 1, "Test nudge displayed via SmartNudgeNativeModule.showNudgeNow");
    assert.equal(nativeShownNow[0].primaryQuickAction, "quick_cash");

    // 5. Budget alert contradiction guard on NotificationService
    const rejectedAlert = await NotificationService.getInstance().sendBudgetAlertNotification(
      "Food",
      "58 EGP",
      "191.13 EGP",
      110,
      "b_contradict",
    );
    assert.equal(rejectedAlert, false, "Contradictory 'Budget Exceeded' (58 < 191.13) must not fire");

    console.log("PASS: native Smart Nudge actions (Quick Log / Snooze / No Spend + dedupe) and trigger-claim revalidation tests passed");
  } finally {
    Notifications.scheduleNotificationAsync = origSchedule;
    (NativeModules as any).SmartNudgeNativeModule = origNativeMod;
    dbManager.db = prevDb.db;
    dbManager.isInitialized = prevDb.init;
    dbManager.initPromise = prevDb.promise;
    rawDb.close();
  }
}

if (require.main === module) {
  runNativeNudgeAndClaimValidationTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

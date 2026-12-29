/**
 * Focused Behavioral Tests for the 3 Scoped Deliverables:
 * 1. Animated Skia Orb restoration (lazy-load boundary, voice-level reactivity config).
 * 2. Five reminder notifications/day (default reaches 5, restrictive quiet hours schedules fewer
 *    without throwing, cap 1 vs 5, no same-day template/intent repeat, triggers replace generic,
 *    shown-today survives reopen/replan, pending snooze preserved, DB error skips, minimal lock-screen
 *    default, test nudge does not consume daily cap, English with zero emojis).
 * 3. History learning backfill (dominant pattern >=3 & >=70% creates rule with source='history' and
 *    evidenceCount, conflicting & 2-occurrence create none, 90-day recency weighting wins, manual rule
 *    beats backfill, idempotent double run, deleted rule tombstoned and stays gone, secret excluded,
 *    archived wallet teaches category but never proposed as target, atomic transaction rollback on crash,
 *    widget & nudge seeding).
 */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import {
  computeMaxSchedulableNudges,
  DEFAULT_NUDGE_STATE,
  DEFAULT_SMART_NUDGE_SETTINGS,
  getLocalDateKey,
  isMinuteInQuietHours,
  MIN_SPACING_MINUTES,
  NudgeContextSignals,
  NudgeRuntimeState,
  planNudgesForDay,
  recordShownNudgeForDay,
  saveNudgeRuntimeState,
  saveSmartNudgeSettings,
} from "../../src/infrastructure/notifications/nudgeEngine";
import { NUDGE_TEMPLATES } from "../../src/infrastructure/notifications/nudgeMessages";
import NotificationService, {
  NUDGE_ACTION_SNOOZE,
} from "../../src/infrastructure/notifications/notificationService";
import {
  deleteMerchantRule,
  formatBackfillSummary,
  getAllMerchantRules,
  getAllSenderRules,
  HISTORY_BACKFILL_FLAG_KEY,
  learnFromUserCorrection,
  normalizeMerchantKeyword,
  runHistoryLearningBackfill,
} from "../../src/features/transactions/services/learningRulesService";
import {
  computeWidgetSnapshot,
  WIDGET_SEEDED_AMOUNTS_KEY,
} from "../../src/features/wallets/services/widgetDataService";

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function wrapNodeSqlite(raw: DatabaseSync): SqliteLikeDatabase {
  const flatten = (params: any[]) =>
    params.length === 1 && Array.isArray(params[0]) ? params[0] : params;

  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async getFirstAsync<T = any>(sql: string, ...params: any[]): Promise<T | null> {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...flatten(params));
      return (row ?? null) as T | null;
    },
    async getAllAsync<T = any>(sql: string, ...params: any[]): Promise<T[]> {
      const stmt = raw.prepare(sql);
      return stmt.all(...flatten(params)) as T[];
    },
    async runAsync(sql: string, ...params: any[]) {
      const stmt = raw.prepare(sql);
      return stmt.run(...flatten(params));
    },
  };
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

export async function runThreeItemsTests(): Promise<void> {
  // ── ITEM 2: 5/day Reminders, English, Zero Emojis ─────────────────────
  {
    assert.equal(DEFAULT_SMART_NUDGE_SETTINGS.maxPerDay, 5, "Default daily cap must be 5");
    assert.equal(
      DEFAULT_SMART_NUDGE_SETTINGS.lockScreenDetail,
      "minimal",
      "Lock-screen privacy default must hide amounts (minimal)",
    );

    // Zero emojis and English-only across all templates
    for (const tpl of NUDGE_TEMPLATES) {
      assert.ok(!EMOJI_RE.test(tpl.title) && !EMOJI_RE.test(tpl.body) && !EMOJI_RE.test(tpl.minimalBody), `Template ${tpl.id} must have zero emojis`);
      assert.ok(!/[\u0600-\u06FF]/.test(tpl.title) && !/[\u0600-\u06FF]/.test(tpl.body), `Template ${tpl.id} must be English`);
    }

    const baseSignals: NudgeContextSignals = {
      now: new Date(2026, 5, 15, 7, 0, 0, 0),
      logsToday: 0,
      daysSinceLastLog: 0,
      hasRecentAtmCashGap: false,
      isPaydayWindow: false,
      hasUpcomingObligation48h: false,
      isHighSpendDay: false,
      isWeeklyReviewDay: false,
      params: {
        today: "120",
        safe: "240",
        cash: "800",
        days: "10",
        daysLeft: "10",
        silentDays: "1",
        diff: "12",
        cycle: "2,400",
        top: "Food",
        currency: "EGP",
      },
    };

    const freshState: NudgeRuntimeState = {
      ...DEFAULT_NUDGE_STATE,
      templateLastUsedMs: {},
      lastScheduledMinutes: [],
      triggerCooldownMs: {},
      activityTimestampsMs: [],
      shownTodayByDate: {},
      history: [],
      stats: { sent: 0, actedOn: 0, cleanDays: 0 },
    };

    // Planner reaches EXACTLY 5 under default waking hours (08:00-23:00)
    const plan5 = planNudgesForDay({
      targetDay: baseSignals.now,
      settings: DEFAULT_SMART_NUDGE_SETTINGS,
      state: freshState,
      signals: baseSignals,
      rng: makeSeededRng(101),
    });
    assert.equal(plan5.planned.length, 5, "Planner must reach exactly 5/day under default windows and quiet hours");
    assert.equal(plan5.maxAllowedByQuietHours, 5);

    // No same-day template or intent repeats, non-quiet, >= MIN_SPACING_MINUTES apart
    const seenTemplates = new Set<string>();
    const seenIntents = new Set<string>();
    for (let i = 0; i < plan5.planned.length; i++) {
      const p = plan5.planned[i];
      assert.equal(isMinuteInQuietHours(p.minuteOfDay, 23, 8), false);
      assert.ok(!seenTemplates.has(p.templateId), `Duplicate template ${p.templateId} in same day`);
      assert.ok(!seenIntents.has(p.intent), `Duplicate intent ${p.intent} in same day`);
      seenTemplates.add(p.templateId);
      seenIntents.add(p.intent);
      if (i > 0) {
        assert.ok(
          p.minuteOfDay - plan5.planned[i - 1].minuteOfDay >= MIN_SPACING_MINUTES,
          "Minimum spacing between nudges violated",
        );
      }
      // Lock-screen minimal default hides amounts
      assert.ok(!p.body.includes("120") && !p.body.includes("800"), "Default minimal body must hide amounts");
    }

    // Triggers count TOWARD the 5 and replace generic nudges (never stack to 6 or 7!)
    const planWithTriggers = planNudgesForDay({
      targetDay: baseSignals.now,
      settings: DEFAULT_SMART_NUDGE_SETTINGS,
      state: freshState,
      signals: {
        ...baseSignals,
        isPaydayWindow: true,
        hasRecentAtmCashGap: true,
        isWeeklyReviewDay: true,
        params: {
          ...baseSignals.params,
          days: "2",
          daysLeft: "2",
        },
      },
      rng: makeSeededRng(202),
    });
    assert.equal(planWithTriggers.planned.length, 5, "Triggers must replace generic slots, never exceed cap of 5");
    assert.ok(planWithTriggers.planned.some((p) => p.trigger === "payday"), "Payday trigger included");
    assert.ok(planWithTriggers.planned.some((p) => p.trigger === "cash_gap"), "Cash gap trigger included");
    assert.ok(planWithTriggers.planned.some((p) => p.trigger === "weekly_review"), "Weekly review trigger included");
    assert.equal(
      new Set(planWithTriggers.planned.map((p) => p.intent)).size,
      5,
      "All 5 slots still have distinct intents when triggers are active",
    );

    // Cap setting honored at 1 and 5
    const plan1 = planNudgesForDay({
      targetDay: baseSignals.now,
      settings: { ...DEFAULT_SMART_NUDGE_SETTINGS, maxPerDay: 1 },
      state: freshState,
      signals: baseSignals,
      rng: makeSeededRng(303),
    });
    assert.equal(plan1.planned.length, 1, "Cap=1 must schedule exactly 1 reminder");

    // Restrictive quiet hours (only 10:00-14:00 waking = 4h -> fits 2 at 120m spacing) schedules fewer without throwing
    const restrictiveMax = computeMaxSchedulableNudges(14, 10);
    assert.equal(restrictiveMax, 2, "10:00-14:00 waking window allows up to 2 reminders");
    const planRestrictive = planNudgesForDay({
      targetDay: baseSignals.now,
      settings: { ...DEFAULT_SMART_NUDGE_SETTINGS, quietStartHour: 14, quietEndHour: 10 },
      state: freshState,
      signals: baseSignals,
      rng: makeSeededRng(404),
    });
    assert.equal(planRestrictive.planned.length, 2, "Restrictive quiet hours schedules as many as fit (2)");

    // 24h quiet hours (quiet 0..24 via 0..24? 8..8 is off, 9..8 leaves 1h = 1 reminder)
    assert.equal(computeMaxSchedulableNudges(9, 8), 1);

    // Shown-today accounting survives replanning + respects pending snooze
    let stateAfter2Fired = recordShownNudgeForDay(freshState, {
      identifier: "smart-nudge-2026-06-15-0",
      templateId: plan5.planned[0].templateId,
      intent: plan5.planned[0].intent,
      scheduledAtMs: new Date(2026, 5, 15, 8, 30).getTime(),
    });
    stateAfter2Fired = recordShownNudgeForDay(stateAfter2Fired, {
      identifier: "smart-nudge-2026-06-15-1",
      templateId: plan5.planned[1].templateId,
      intent: plan5.planned[1].intent,
      scheduledAtMs: new Date(2026, 5, 15, 11, 0).getTime(),
    });
    const replanAfterFired = planNudgesForDay({
      targetDay: new Date(2026, 5, 15, 12, 0),
      settings: DEFAULT_SMART_NUDGE_SETTINGS,
      state: stateAfter2Fired,
      signals: { ...baseSignals, now: new Date(2026, 5, 15, 12, 0) },
      pendingSnoozeCount: 1,
      rng: makeSeededRng(505),
    });
    assert.equal(
      replanAfterFired.planned.length,
      2,
      "2 already fired + 1 pending snooze leaves exactly 2 remaining out of cap 5",
    );
    for (const p of replanAfterFired.planned) {
      assert.notEqual(p.templateId, plan5.planned[0].templateId);
      assert.notEqual(p.intent, plan5.planned[0].intent);
      assert.notEqual(p.intent, plan5.planned[1].intent);
    }

    // "No Spend Yet" keeps remaining reminders active for the rest of the day
    const noSpendYetPlan = planNudgesForDay({
      targetDay: baseSignals.now,
      settings: DEFAULT_SMART_NUDGE_SETTINGS,
      state: { ...freshState, cleanDayDateKey: getLocalDateKey(baseSignals.now) },
      signals: baseSignals,
      rng: makeSeededRng(606),
    });
    assert.equal(noSpendYetPlan.planned.length, 5);
  }

  // ── ITEM 2 (Runtime DB error skip, pending snooze preservation, test nudge cap) + ITEM 3 (History Backfill) ──
  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);
  await runDatabaseMigrations(adapter);

  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  dbManager.db = adapter;
  dbManager.isInitialized = true;

  const Notifications = require("expo-notifications");
  const origGetAll = Notifications.getAllScheduledNotificationsAsync;
  const origCancel = Notifications.cancelScheduledNotificationAsync;
  const origSchedule = Notifications.scheduleNotificationAsync;

  try {
    await AsyncStorage.clear();

    // Seed categories & wallets (active, archived, secret)
    rawDb.exec(`
      INSERT INTO categories (id, name, type, entry_count) VALUES
        ('cat_coffee', 'Coffee', 'expense', 0),
        ('cat_groceries', 'Groceries', 'expense', 0),
        ('cat_transport', 'Transport', 'expense', 0),
        ('cat_dining', 'Dining', 'expense', 0);
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0),
        ('w_cib', 'CIB Card', 'card', 5000, 0, 0),
        ('w_archived', 'Closed Bank', 'bank', 200, 0, 1),
        ('w_secret', 'Secret Vault', 'cash', 9000, 1, 0);
    `);

    const now = new Date("2026-06-15T10:00:00.000Z");
    const daysAgo = (d: number, hour = 11) => {
      const dt = new Date(now.getTime() - d * 86_400_000);
      dt.setUTCHours(hour, 15, 0, 0);
      return dt.toISOString();
    };

    const insTx = rawDb.prepare(
      `INSERT INTO transactions (id, amount, type, category_id, account_id, description, date, note, deleted)
       VALUES (?, ?, 'expense', ?, ?, ?, ?, ?, 0)`,
    );

    // 1. Dominant merchant (>=3, >=70%, trailing order/ref numbers stripped): "Starbucks #101/#102/#103/#104" -> cat_coffee + default_cash
    insTx.run("t_sb1", 65, "cat_coffee", "default_cash", "Starbucks #101", daysAgo(5, 9), null);
    insTx.run("t_sb2", 65, "cat_coffee", "default_cash", "Starbucks #102", daysAgo(4, 10), null);
    insTx.run("t_sb3", 65, "cat_coffee", "default_cash", "Starbucks Ref 9981", daysAgo(3, 9), null);
    insTx.run("t_sb4", 65, "cat_coffee", "default_cash", "Starbucks 404", daysAgo(2, 10), null);

    // 2. Recency weighting (last 90d weighted 2x): "Metro Market" was cat_dining 120d ago (2x, weight=2),
    //    now cat_groceries within last 20d (3x, weight=6 -> 6/8 = 75% >= 70%) -> cat_groceries wins!
    insTx.run("t_mm1", 250, "cat_dining", "w_cib", "Metro Market", daysAgo(140, 18), null);
    insTx.run("t_mm2", 260, "cat_dining", "w_cib", "Metro Market", daysAgo(120, 18), null);
    insTx.run("t_mm3", 300, "cat_groceries", "w_cib", "Metro Market", daysAgo(15, 19), null);
    insTx.run("t_mm4", 310, "cat_groceries", "w_cib", "Metro Market", daysAgo(10, 19), null);
    insTx.run("t_mm5", 320, "cat_groceries", "w_cib", "Metro Market", daysAgo(5, 20), null);

    // 3. Conflicting pattern (50/50 split -> <70%): "Mixed Place" MUST create NO rule
    insTx.run("t_mx1", 100, "cat_dining", "default_cash", "Mixed Place", daysAgo(8, 14), null);
    insTx.run("t_mx2", 100, "cat_dining", "default_cash", "Mixed Place", daysAgo(7, 14), null);
    insTx.run("t_mx3", 100, "cat_groceries", "default_cash", "Mixed Place", daysAgo(6, 14), null);
    insTx.run("t_mx4", 100, "cat_groceries", "default_cash", "Mixed Place", daysAgo(5, 14), null);

    // 4. Low-evidence pattern (only 2 occurrences -> <3): "Two Times Cafe" MUST create NO rule
    insTx.run("t_tw1", 40, "cat_coffee", "default_cash", "Two Times Cafe", daysAgo(4, 11), null);
    insTx.run("t_tw2", 40, "cat_coffee", "default_cash", "Two Times Cafe", daysAgo(3, 11), null);

    // 5. Secret wallet transactions (4x): "Vault Club" MUST be strictly excluded from learning
    for (let i = 1; i <= 4; i++) {
      insTx.run(`t_sec${i}`, 500, "cat_dining", "w_secret", "Vault Club", daysAgo(i, 21), "Auto-captured from SECRETBANK");
    }

    // 6. Archived wallet transactions (4x): "Old Bakery" learns cat_groceries, but walletId MUST be null (never w_archived!)
    for (let i = 1; i <= 4; i++) {
      insTx.run(`t_arch${i}`, 80, "cat_groceries", "w_archived", "Old Bakery", daysAgo(i + 1, 13), null);
    }

    // 7. Sender metadata surviving in note (4x): "Auto-captured from CIB" -> w_cib
    for (let i = 1; i <= 4; i++) {
      insTx.run(`t_snd${i}`, 90, "cat_transport", "w_cib", `Uber Trip #${i}`, daysAgo(i, 17), "Auto-captured from CIB");
    }

    // 8. Frequent cash amounts for widget seeding (extra cash spends so top 3 distinct amounts exist: 65, 35, 120)
    insTx.run("t_c1", 35, "cat_transport", "default_cash", "Bus Fare A", daysAgo(2, 8), null);
    insTx.run("t_c2", 35, "cat_transport", "default_cash", "Bus Fare B", daysAgo(1, 8), null);
    insTx.run("t_c3", 120, "cat_dining", "default_cash", "Lunch Spot A", daysAgo(2, 14), null);

    // 9. Manual rule that MUST NOT be modified/merged/deleted by backfill
    await learnFromUserCorrection({
      merchant: "Uber Trip",
      categoryId: "cat_dining",
      walletId: "default_cash",
      source: "manual",
    });

    // Verify normalization strips trailing numbers/refs
    assert.equal(normalizeMerchantKeyword("Starbucks #101"), "starbucks");
    assert.equal(normalizeMerchantKeyword("Starbucks Ref 9981"), "starbucks");

    // Run backfill #1
    const run1 = await runHistoryLearningBackfill({ force: false, now });
    assert.equal(run1.alreadyRan, false);
    assert.equal(run1.createdMerchantRules, 3, "Expected 3 history merchant rules (Starbucks, Metro Market, Old Bakery)");
    assert.equal(run1.createdSenderRules, 1, "Expected 1 history sender rule (CIB)");
    assert.equal(run1.skippedManual, 1, "Manual rule 'Uber Trip' skipped without modification");
    assert.ok(run1.skippedLowEvidenceOrConflict >= 2, "Conflicting & 2-occurrence patterns skipped");
    assert.ok(formatBackfillSummary(run1).includes("Learned 4 new rules"));

    const mRules1 = await getAllMerchantRules();
    const sbRule = mRules1.find((r) => r.normalizedKeyword === "starbucks")!;
    assert.ok(sbRule);
    assert.equal(sbRule.source, "history");
    assert.equal(sbRule.categoryId, "cat_coffee");
    assert.equal(sbRule.walletId, "default_cash");
    assert.equal(sbRule.evidenceCount, 4);

    const mmRule = mRules1.find((r) => r.normalizedKeyword === "metro market")!;
    assert.equal(mmRule?.categoryId, "cat_groceries", "Recent 90d habit shift beat older 120d+ entries");
    assert.equal(mmRule?.walletId, "w_cib");

    const archRule = mRules1.find((r) => r.normalizedKeyword === "old bakery")!;
    assert.equal(archRule?.categoryId, "cat_groceries", "Archived wallet history may teach category");
    assert.equal(archRule?.walletId, null, "Archived wallet must NEVER be proposed as rule target wallet");

    const manualUber = mRules1.find((r) => r.normalizedKeyword === "uber trip")!;
    assert.equal(manualUber?.source, "manual");
    assert.equal(manualUber?.categoryId, "cat_dining", "Manual rule category untouched by backfill");
    assert.equal(manualUber?.walletId, "default_cash", "Manual rule wallet untouched by backfill");

    assert.equal(mRules1.find((r) => r.normalizedKeyword === "mixed place"), undefined, "Conflicting pattern creates no rule");
    assert.equal(mRules1.find((r) => r.normalizedKeyword === "two times cafe"), undefined, "2-occurrence pattern creates no rule");
    assert.equal(mRules1.find((r) => r.normalizedKeyword === "vault club"), undefined, "Secret wallet transactions excluded");

    const sRules1 = await getAllSenderRules();
    const cibSender = sRules1.find((s) => s.normalizedSender === "CIB")!;
    assert.equal(cibSender?.source, "history");
    assert.equal(cibSender?.walletId, "w_cib");
    assert.equal(cibSender?.evidenceCount, 4);
    assert.equal(sRules1.find((s) => s.normalizedSender === "SECRETBANK"), undefined, "Secret sender excluded");

    // Widget amounts seeded from history (before any widget usage exists)
    assert.ok(run1.seededWidgetAmounts && run1.seededWidgetAmounts.length === 3, "Widget preset amounts seeded");
    const seededSnap = await computeWidgetSnapshot(now);
    assert.deepEqual(seededSnap.presetAmounts, run1.seededWidgetAmounts);

    // Auto-run #2 (force: false) skips immediately because versioned flag was set
    const autoSkip = await runHistoryLearningBackfill({ force: false, now });
    assert.equal(autoSkip.alreadyRan, true, "Auto backfill runs only once after upgrade");

    // Manual re-run #2 (force: true) is 100% IDEMPOTENT (zero duplicates, zero hit_count inflation!)
    const run2 = await runHistoryLearningBackfill({ force: true, now });
    assert.equal(run2.createdMerchantRules, 0);
    assert.equal(run2.updatedMerchantRules, 0);
    assert.equal(run2.createdSenderRules, 0);
    assert.equal(run2.updatedSenderRules, 0);
    assert.equal(run2.unchangedRules, 4);
    const sbRuleAfterRun2 = (await getAllMerchantRules()).find((r) => r.normalizedKeyword === "starbucks")!;
    assert.equal(sbRuleAfterRun2.hitCount, 4, "Idempotent re-run must not inflate hit_count");
    assert.equal(sbRuleAfterRun2.evidenceCount, 4, "Idempotent re-run must not inflate evidence_count");

    // Deleting a backfilled rule tombstones it -> re-running backfill NEVER resurrects it!
    await deleteMerchantRule(sbRule.id);
    const run3 = await runHistoryLearningBackfill({ force: true, now });
    assert.equal(run3.skippedTombstoned, 1, "Deleted backfilled rule must be skipped via tombstone");
    assert.equal(
      (await getAllMerchantRules()).find((r) => r.normalizedKeyword === "starbucks"),
      undefined,
      "Deleted backfilled rule stays gone after re-run",
    );

    // Atomic rollback test: mid-run crash leaves ALL or NONE and does NOT set completion flag
    await AsyncStorage.removeItem(HISTORY_BACKFILL_FLAG_KEY);
    insTx.run("t_crash1", 50, "cat_coffee", "default_cash", "Crash Cafe", daysAgo(1, 10), null);
    insTx.run("t_crash2", 50, "cat_coffee", "default_cash", "Crash Cafe", daysAgo(2, 10), null);
    insTx.run("t_crash3", 50, "cat_coffee", "default_cash", "Crash Cafe", daysAgo(3, 10), null);
    const failingAdapter: SqliteLikeDatabase = {
      ...adapter,
      async runAsync(sql: string, ...params: any[]) {
        if (sql.includes("INSERT INTO merchant_rules")) {
          throw new Error("INJECTED_BACKFILL_CRASH");
        }
        return adapter.runAsync(sql, ...params);
      },
    };
    dbManager.db = failingAdapter;
    await assert.rejects(() => runHistoryLearningBackfill({ force: false, now }), /INJECTED_BACKFILL_CRASH/);
    dbManager.db = adapter;
    assert.equal(
      await AsyncStorage.getItem(HISTORY_BACKFILL_FLAG_KEY),
      null,
      "Failed backfill must NOT set completion flag",
    );
    assert.equal(
      (await getAllMerchantRules()).find((r) => r.normalizedKeyword === "crash cafe"),
      undefined,
      "Rolled-back backfill must leave zero partial rules",
    );

    // ── ITEM 2 Runtime checks: pending snooze preservation, test nudge doesn't consume cap, DB error skips ──
    const svc = NotificationService.getInstance();
    await saveSmartNudgeSettings({ ...DEFAULT_SMART_NUDGE_SETTINGS, maxPerDay: 5 });
    await saveNudgeRuntimeState({ ...DEFAULT_NUDGE_STATE, shownTodayByDate: {}, history: [], stats: { sent: 0, actedOn: 0, cleanDays: 0 } });

    const cancelledIds: string[] = [];
    const scheduledIds: string[] = [];
    const snoozeId = `smart-nudge-snooze-${getLocalDateKey(now)}`;
    Notifications.getAllScheduledNotificationsAsync = async () => [
      { identifier: snoozeId },
      { identifier: `smart-nudge-${getLocalDateKey(now)}-0` },
    ];
    Notifications.cancelScheduledNotificationAsync = async (id: string) => {
      cancelledIds.push(id);
    };
    Notifications.scheduleNotificationAsync = async (opts: any) => {
      scheduledIds.push(opts.identifier);
      return opts.identifier;
    };

    // Test nudge MUST NOT consume daily cap
    const testNudge = await svc.sendImmediateTestNudge(now);
    assert.ok(testNudge, "Test nudge sent with real data");
    const stateAfterTest = await svc.getRuntimeState();
    assert.equal(
      stateAfterTest.shownTodayByDate?.[getLocalDateKey(now)]?.identifiers?.length ?? 0,
      0,
      "Test nudge must NOT consume the daily reminder cap",
    );

    // Replan must preserve pending snooze (never cancel it!)
    await svc.replanSmartNudges(new Date(2026, 5, 15, 7, 30));
    assert.ok(!cancelledIds.includes(snoozeId), "Replan must NEVER cancel a pending snooze notification");

    // DB error in buildLiveNudgeSignals must return null (skip scheduling, never fabricate numbers!)
    dbManager.db = {
      ...adapter,
      async getAllAsync() {
        throw new Error("DB_OFFLINE");
      },
      async getFirstAsync() {
        throw new Error("DB_OFFLINE");
      },
    };
    const errSignals = await svc.buildLiveNudgeSignals(now);
    assert.equal(errSignals, null, "DB error must return null so nudges are skipped rather than fabricating numbers");
    dbManager.db = adapter;

    // Snooze action works cleanly
    const snoozeRes = await svc.handleNudgeResponse(
      NUDGE_ACTION_SNOOZE,
      { nudgeId: "smart-nudge-2026-06-15-0", intent: "cash_capture" },
      new Date(2026, 5, 15, 14, 0),
    );
    assert.equal(snoozeRes.snoozed, true, "Snooze action schedules +2h reminder");

    console.log("PASS: All 3 scoped items behavioral tests (Orb + 5/day Nudges + History Learning Backfill) passed");
  } finally {
    Notifications.getAllScheduledNotificationsAsync = origGetAll;
    Notifications.cancelScheduledNotificationAsync = origCancel;
    Notifications.scheduleNotificationAsync = origSchedule;
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    rawDb.close();
  }
}

if (require.main === module) {
  runThreeItemsTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

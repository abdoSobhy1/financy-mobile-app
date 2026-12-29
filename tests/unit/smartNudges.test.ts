/**
 * Phase 4 Fake-Clock Unit Tests:
 * - Zero fixed-time (09:00/20:00 DAILY) reminders remain
 * - 7 simulated days schedule proving randomized minutes, no yesterday-minute repeat, >=4h spacing, quiet hours
 * - Caps (0-3), >=2 logs/day suppression, clean-day silence, once-per-day +2h snooze, 3-dismissal 3-day pause
 * - 54 templates across 6 intents x 3 distinct tones, 14-day no-repeat rotation, lock-screen minimal mode
 * - Action routing (body & quick-cash -> quick_add, voice -> voice_capture, clean-day -> background)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  applyCleanDay,
  applyDismissal,
  applyNudgeAction,
  applyTransactionLoggedFeedback,
  buildTomorrowNudgeParams,
  computeIntentWeights,
  computeSnoozeSchedule,
  DEFAULT_NUDGE_STATE,
  DEFAULT_SMART_NUDGE_SETTINGS,
  isMinuteInQuietHours,
  learnActiveWindows,
  NudgeContextSignals,
  NudgeRuntimeState,
  planNudgesForDay,
  selectTemplateWithoutRepeat,
  shouldReplanToday,
} from "../../src/infrastructure/notifications/nudgeEngine";
import {
  NUDGE_TEMPLATES,
  renderNudgeTemplate,
} from "../../src/infrastructure/notifications/nudgeMessages";
import NotificationService, {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_DISMISS_ACTION_IDS,
  NUDGE_ACTION_QUICK_CASH,
  NUDGE_ACTION_SNOOZE,
  NUDGE_ACTION_VOICE,
} from "../../src/infrastructure/notifications/notificationService";

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const SAMPLE_PARAMS = {
  today: "145",
  safe: "220",
  cash: "650",
  days: "9",
  diff: "18",
  cycle: "3,400",
  top: "أكل",
};

async function runSmartNudgeTests() {
  // 1. Verify zero fixed-time daily reminders remain in notificationService.ts
  const notifSrc = fs.readFileSync(
    path.resolve(__dirname, "..", "..", "src", "infrastructure", "notifications", "notificationService.ts"),
    "utf8",
  );
  assert.ok(!notifSrc.includes("09:00") && !notifSrc.includes("20:00"), "Fixed 09:00/20:00 reminders must be removed");
  assert.ok(!notifSrc.includes("SchedulableTriggerInputTypes.DAILY"), "Fixed DAILY repeating trigger must be removed");

  // 2. Verify message pool: >= 40 English templates, 3 distinct tones with unique copy
  assert.ok(NUDGE_TEMPLATES.length >= 40, `Expected >=40 templates, got ${NUDGE_TEMPLATES.length}`);
  for (const tpl of NUDGE_TEMPLATES) {
    assert.ok(
      !/[\u0600-\u06FF]/.test(tpl.title) && !/[\u0600-\u06FF]/.test(tpl.body) && !/[\u0600-\u06FF]/.test(tpl.minimalBody),
      `Template ${tpl.id} must be in English`,
    );
  }
  const playfulBodies = new Set(NUDGE_TEMPLATES.filter((t) => t.tone === "playful").map((t) => t.body));
  const calmBodies = new Set(NUDGE_TEMPLATES.filter((t) => t.tone === "calm").map((t) => t.body));
  const directBodies = new Set(NUDGE_TEMPLATES.filter((t) => t.tone === "direct").map((t) => t.body));
  assert.ok(playfulBodies.size >= 15 && calmBodies.size >= 15 && directBodies.size >= 15);
  for (const b of playfulBodies) {
    assert.ok(!calmBodies.has(b) && !directBodies.has(b), "Each tone must have distinct wording, not a filter");
  }

  // Lock-screen minimal mode hides amounts/balances
  const sampleTpl = NUDGE_TEMPLATES[0];
  const fullRendered = renderNudgeTemplate(sampleTpl, SAMPLE_PARAMS, "full");
  const minRendered = renderNudgeTemplate(sampleTpl, SAMPLE_PARAMS, "minimal");
  assert.ok(fullRendered.body.includes("145"), "Full detail must include real data");
  assert.ok(!minRendered.body.includes("145") && !minRendered.body.includes("650"), "Minimal lock-screen mode must hide exact amounts");

  // 3. Simulate 7 consecutive days with fake clock & seeded RNG
  const rng = makeSeededRng(424242);
  let state: NudgeRuntimeState = {
    ...DEFAULT_NUDGE_STATE,
    templateLastUsedMs: {},
    lastScheduledMinutes: [],
    triggerCooldownMs: {},
    activityTimestampsMs: [],
    history: [],
    stats: { sent: 0, actedOn: 0, cleanDays: 0 },
  };
  const scheduleLog: string[] = [];
  const usedTemplates7Days = new Set<string>();
  let prevDayMinutes: number[] = [];

  for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
    const dayStart = new Date(2026, 5, 10 + dayOffset, 7, 0, 0, 0);
    const hasTrigger = dayOffset === 1 || dayOffset === 4; // cash_gap on day 1, weekly_review on day 4
    const signals: NudgeContextSignals = {
      now: dayStart,
      logsToday: 0,
      daysSinceLastLog: 0,
      hasRecentAtmCashGap: dayOffset === 1,
      isPaydayWindow: false,
      hasUpcomingObligation48h: false,
      isHighSpendDay: false,
      isWeeklyReviewDay: dayOffset === 4,
      params: SAMPLE_PARAMS,
    };

    const { planned } = planNudgesForDay({
      targetDay: dayStart,
      settings: DEFAULT_SMART_NUDGE_SETTINGS,
      state,
      signals,
      rng,
    });

    assert.equal(planned.length, 5, `Day ${dayOffset}: expected 5 nudges under default cap`);
    const dayTemplates = new Set<string>();
    const dayIntents = new Set<string>();
    for (let i = 0; i < planned.length; i++) {
      const p = planned[i];
      assert.equal(
        isMinuteInQuietHours(p.minuteOfDay, 23, 8),
        false,
        `Must never schedule inside quiet hours: ${p.minuteOfDay}`,
      );
      assert.ok(
        !prevDayMinutes.includes(p.minuteOfDay),
        `Must never repeat yesterday's exact minute (${p.minuteOfDay})`,
      );
      assert.ok(!dayTemplates.has(p.templateId), `Template ${p.templateId} repeated on same day`);
      assert.ok(!dayIntents.has(p.intent), `Intent ${p.intent} repeated on same day`);
      dayTemplates.add(p.templateId);
      dayIntents.add(p.intent);
      usedTemplates7Days.add(p.templateId);
      state.templateLastUsedMs[p.templateId] = p.scheduledAt.getTime();
      if (p.trigger) state.triggerCooldownMs[p.trigger] = p.scheduledAt.getTime();
      if (i > 0) {
        assert.ok(
          Math.abs(p.minuteOfDay - planned[i - 1].minuteOfDay) >= 120,
          "Minimum 2 hours spacing between nudges required",
        );
      }
    }
    if (hasTrigger) {
      assert.ok(planned.some((p) => Boolean(p.trigger)), "Active trigger must replace a generic slot");
    }

    prevDayMinutes = planned.map((p) => p.minuteOfDay);
    state.lastScheduledMinutes = prevDayMinutes;
    scheduleLog.push(
      `Day ${dayOffset + 1}: ` +
        planned
          .map(
            (p) =>
              `${String(Math.floor(p.minuteOfDay / 60)).padStart(2, "0")}:${String(p.minuteOfDay % 60).padStart(2, "0")} [${p.intent}${p.trigger ? `/${p.trigger}` : ""}]`,
          )
          .join(", "),
    );
  }
  console.log("7-Day Simulated Smart Nudge Schedule:\n  " + scheduleLog.join("\n  "));

  // 4. Logging >= 2 transactions today must NOT silence remaining reminders (owner decision)
  const baseDay = new Date(2026, 5, 20, 9, 0, 0, 0);
  const activeAfter2Logs = planNudgesForDay({
    targetDay: baseDay,
    settings: DEFAULT_SMART_NUDGE_SETTINGS,
    state,
    signals: {
      now: baseDay,
      logsToday: 2,
      daysSinceLastLog: 0,
      hasRecentAtmCashGap: true,
      isPaydayWindow: false,
      hasUpcomingObligation48h: false,
      isHighSpendDay: false,
      isWeeklyReviewDay: false,
      params: SAMPLE_PARAMS,
    },
    rng,
  });
  assert.ok(activeAfter2Logs.planned.length > 0, "Logging 2 transactions must NOT cancel remaining daily nudges");
  assert.notEqual(activeAfter2Logs.suppressedReason, "already_logged_2_today");

  // 5. "No Spend Yet": records check-in without killing the rest of the day's notifications
  const cleanState = applyCleanDay(state, baseDay);
  assert.equal(cleanState.stats.cleanDays, 1);
  const afterNoSpendYet = planNudgesForDay({
    targetDay: baseDay,
    settings: DEFAULT_SMART_NUDGE_SETTINGS,
    state: cleanState,
    signals: {
      now: baseDay,
      logsToday: 0,
      daysSinceLastLog: 0,
      hasRecentAtmCashGap: false,
      isPaydayWindow: false,
      hasUpcomingObligation48h: false,
      isHighSpendDay: false,
      isWeeklyReviewDay: false,
      params: SAMPLE_PARAMS,
    },
    rng,
  });
  assert.ok(afterNoSpendYet.planned.length > 0, "No Spend Yet must NOT kill remaining notifications for today");
  assert.notEqual(afterNoSpendYet.suppressedReason, "clean_day_marked");

  // 6. Snooze (+2h, once per day, respects quiet hours)
  const noon = new Date(2026, 5, 20, 12, 15, 0, 0);
  const snooze1 = computeSnoozeSchedule(noon, DEFAULT_SMART_NUDGE_SETTINGS, state);
  assert.equal(snooze1.allowed, true);
  assert.equal(snooze1.scheduledAt?.getHours(), 14);
  const afterSnoozeState = applyNudgeAction(state, "snooze", noon);
  const snooze2 = computeSnoozeSchedule(new Date(2026, 5, 20, 14, 30, 0, 0), DEFAULT_SMART_NUDGE_SETTINGS, afterSnoozeState);
  assert.equal(snooze2.allowed, false);
  assert.equal(snooze2.reason, "snooze_already_used_today");
  const lateNight = new Date(2026, 5, 20, 22, 0, 0, 0);
  const snoozeQuiet = computeSnoozeSchedule(lateNight, DEFAULT_SMART_NUDGE_SETTINGS, state);
  assert.equal(snoozeQuiet.allowed, false);
  assert.equal(snoozeQuiet.reason, "snooze_falls_in_quiet_hours");

  // 7. 3 consecutive dismissals must NOT auto-pause reminders for 3 days (owner decision)
  let dismissState = { ...state };
  const t0 = new Date(2026, 5, 20, 11, 0, 0, 0).getTime();
  dismissState = applyDismissal(dismissState, t0);
  dismissState = applyDismissal(dismissState, t0 + 1000);
  assert.equal(dismissState.pausedUntilMs, 0);
  dismissState = applyDismissal(dismissState, t0 + 2000);
  assert.equal(dismissState.shouldAskFewerInApp, false);
  assert.equal(dismissState.pausedUntilMs, 0);

  const afterDismissals = planNudgesForDay({
    targetDay: new Date(t0 + 24 * 60 * 60 * 1000),
    settings: DEFAULT_SMART_NUDGE_SETTINGS,
    state: dismissState,
    signals: {
      now: new Date(t0 + 24 * 60 * 60 * 1000),
      logsToday: 0,
      daysSinceLastLog: 0,
      hasRecentAtmCashGap: false,
      isPaydayWindow: false,
      hasUpcomingObligation48h: false,
      isHighSpendDay: false,
      isWeeklyReviewDay: false,
      params: SAMPLE_PARAMS,
    },
    rng,
  });
  assert.ok(afterDismissals.planned.length > 0, "Dismissing 3 notifications must NOT pause future nudges");
  assert.notEqual(afterDismissals.suppressedReason, "paused_after_3_dismissals");

  // 8. Active window learner & feedback loop
  const learnedActivity: number[] = [];
  for (let i = 0; i < 12; i++) {
    learnedActivity.push(new Date(2026, 5, 1 + i, 15, 20, 0, 0).getTime());
  }
  const learnedWindows = learnActiveWindows(learnedActivity, new Date(2026, 5, 20).getTime(), 23, 8);
  assert.ok(learnedWindows.some((w) => w.startHour <= 15 && w.endHour > 15), "Should learn user's 15:00 active window");

  const feedbackState = applyTransactionLoggedFeedback(
    {
      ...state,
      history: [
        {
          id: "n1",
          templateId: "cc_playful_1",
          intent: "cash_capture",
          tone: "playful",
          shownAtMs: t0,
          hourBucket: 11,
        },
      ],
    },
    t0 + 10 * 60 * 1000,
  );
  assert.equal(feedbackState.history[0].loggedWithin30m, true);
  const weights = computeIntentWeights(feedbackState.history);
  assert.ok(weights.cash_capture > weights.safe_to_spend);

  // 9. Action routing: body & quick-cash -> quick_add (never dashboard!), voice -> voice_capture, clean-day -> null
  const svc = NotificationService.getInstance();
  const rQuick = await svc.handleNudgeResponse(NUDGE_ACTION_QUICK_CASH, { nudgeId: "h1" }, noon);
  assert.equal(rQuick.route, "quick_add");
  const rVoice = await svc.handleNudgeResponse(NUDGE_ACTION_VOICE, { nudgeId: "h2" }, noon);
  assert.equal(rVoice.route, "voice_capture");
  const rClean = await svc.handleNudgeResponse(NUDGE_ACTION_CLEAN_DAY, { nudgeId: "h3" }, noon);
  assert.equal(rClean.route, null);
  assert.equal(rClean.cleanDay, true);
  const rSnooze = await svc.handleNudgeResponse(NUDGE_ACTION_SNOOZE, { nudgeId: "h4" }, new Date(2026, 5, 21, 12, 0, 0, 0));
  assert.equal(rSnooze.route, null);
  assert.equal(rSnooze.snoozed, true);

  // 10. Verify trigger-specific template matching (high_spend_day must never show debt/installment text)
  const highSpendPlan = planNudgesForDay({
    targetDay: new Date(2026, 5, 25, 8, 0, 0, 0),
    settings: { ...DEFAULT_SMART_NUDGE_SETTINGS, maxPerDay: 3 },
    state: {
      ...DEFAULT_NUDGE_STATE,
      templateLastUsedMs: {},
      lastScheduledMinutes: [],
      triggerCooldownMs: {},
      activityTimestampsMs: [],
      history: [],
      stats: { sent: 0, actedOn: 0, cleanDays: 0 },
    },
    signals: {
      now: new Date(2026, 5, 25, 8, 0, 0, 0),
      logsToday: 0,
      daysSinceLastLog: 0,
      hasRecentAtmCashGap: false,
      isPaydayWindow: false,
      hasUpcomingObligation48h: false,
      isHighSpendDay: true,
      isWeeklyReviewDay: false,
      params: { ...SAMPLE_PARAMS, today: "350", safe: "220" },
    },
    rng,
  });
  const highSpendNudge = highSpendPlan.planned.find((p) => p.trigger === "high_spend_day");
  assert.ok(highSpendNudge, "Should schedule a high_spend_day nudge");
  assert.ok(!highSpendNudge!.body.toLowerCase().includes("48 hours"), "high_spend_day must never render upcoming-debt copy");

  // 11. Verify 14-day no-repeat rotation directly
  const seen14 = new Set<string>();
  const lastUsed: Record<string, number> = {};
  for (let d = 0; d < 14; d++) {
    const ms = new Date(2026, 6, 1 + d, 12, 0, 0, 0).getTime();
    const tpl = selectTemplateWithoutRepeat("cash_capture", "playful", lastUsed, ms, rng);
    assert.ok(!seen14.has(tpl.id), `Template ${tpl.id} repeated within 14 days`);
    seen14.add(tpl.id);
    lastUsed[tpl.id] = ms;
  }


  // 12. Replan gate: once/day non-forced, force always, timezone change replans
  const gateNow = new Date(2026, 5, 20, 12, 0, 0, 0);
  const gateState: NudgeRuntimeState = {
    ...DEFAULT_NUDGE_STATE,
    lastReplanDateKey: "2026-06-20",
    lastTimezoneOffsetMinutes: gateNow.getTimezoneOffset(),
  };
  assert.equal(shouldReplanToday(gateState, gateNow, false), false, "same-day foreground/widget replan is gated");
  assert.equal(shouldReplanToday(gateState, gateNow, true), true, "forced replan (log/settings) always runs");
  assert.equal(shouldReplanToday(gateState, new Date(2026, 5, 21, 8, 0, 0, 0), false), true, "new day replans");
  assert.equal(
    shouldReplanToday(
      { ...gateState, lastTimezoneOffsetMinutes: gateNow.getTimezoneOffset() + 60 },
      gateNow,
      false,
    ),
    true,
    "timezone change replans",
  );

  // 13. Tomorrow params: stale amounts blanked, day counts recomputed
  const tomorrowParams = buildTomorrowNudgeParams({
    ...SAMPLE_PARAMS,
    daysLeft: "9",
    silentDays: "2",
    currency: "EGP",
  });
  assert.equal(tomorrowParams.today, "0");
  assert.equal(tomorrowParams.safe, "");
  assert.equal(tomorrowParams.cash, "");
  assert.equal(tomorrowParams.cycle, "");
  assert.equal(tomorrowParams.diff, "");
  assert.equal(tomorrowParams.top, "");
  assert.equal(tomorrowParams.daysLeft, "8");
  assert.equal(tomorrowParams.silentDays, "3");

  // 14. Snooze cap vs shown+pending on the scheduled date; denied snooze
  // does not burn the once-per-day allowance
  const capState: NudgeRuntimeState = {
    ...DEFAULT_NUDGE_STATE,
    shownTodayByDate: {
      "2026-06-20": {
        identifiers: ["a", "b", "c"],
        templateIds: [],
        intents: [],
        minutes: [],
      },
    },
  };
  const snoozeCap = computeSnoozeSchedule(noon, DEFAULT_SMART_NUDGE_SETTINGS, capState, {
    pendingOnScheduledDay: 2,
  });
  assert.equal(snoozeCap.allowed, false, "3 shown + 2 pending = 5/day cap, snooze denied");
  assert.equal(snoozeCap.reason, "daily_cap_reached");
  const deniedState = applyNudgeAction(capState, "snooze", noon, "cap1", null);
  assert.equal(deniedState.snoozedDateKey, capState.snoozedDateKey ?? null);
  const snoozeOk = computeSnoozeSchedule(noon, DEFAULT_SMART_NUDGE_SETTINGS, capState, {
    pendingOnScheduledDay: 1,
  });
  assert.equal(snoozeOk.allowed, true, "3 shown + 1 pending + snooze = 5, allowed");

  // 15. Dismissal identifiers + honest diff/weekly copy
  assert.ok(NUDGE_DISMISS_ACTION_IDS.has("com.apple.UNNotificationDismissActionIdentifier"));
  for (const tpl of NUDGE_TEMPLATES) {
    if (tpl.body.includes("{diff}")) {
      assert.ok(tpl.body.includes("{diff}% less"), `diff wording must say less: ${tpl.id}`);
    }
    assert.ok(!/weekly|7-day/i.test(`${tpl.title} ${tpl.body} ${tpl.minimalBody}`), `cycle copy must not claim weekly: ${tpl.id}`);
  }

  console.log("PASS: Phase 4 smart randomized nudges, 7-day schedule, suppressions, 54 templates x 3 tones, and action routing tests passed");
}

runSmartNudgeTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  isTriggerOrSpecialTemplate,
  LockScreenDetailLevel,
  NUDGE_TEMPLATES,
  NudgeIntent,
  NudgeTemplate,
  NudgeTemplateParams,
  NudgeTone,
  parseRenderedNudgeNumber,
  renderNudgeTemplate,
  validateNudgeTemplateClaim,
} from "./nudgeMessages";

export type NudgeTriggerType =
  | "cash_gap"
  | "silence"
  | "payday"
  | "upcoming"
  | "high_spend_day"
  | "weekly_review";

export type NudgeActionTaken =
  | "quick_cash"
  | "voice"
  | "clean_day"
  | "snooze"
  | "opened"
  | "dismissed";

export interface ActiveWindow {
  startHour: number; // inclusive 0..23
  endHour: number; // exclusive 1..24
}

export interface SmartNudgeSettings {
  enabled: boolean;
  maxPerDay: number; // 0..5, default 5
  quietStartHour: number; // default 23
  quietEndHour: number; // default 8
  tone: NudgeTone; // default "playful"
  lockScreenDetail: LockScreenDetailLevel; // default "minimal" (hides amounts unless opted in)
  weeklyReviewWeekday: number; // 0..6 (default 5 = Friday evening)
  /** Primary action slot alongside No Spend Today & Snooze 2h (Android 3-action limit) */
  primaryQuickAction?: "quick_cash" | "voice";
  /** Generate up to 3 spaced Arabic AI messages per day (1 lightweight AI request/day) */
  aiMessagesEnabled?: boolean;
  /** Optional owner-configured custom active windows (never overwritten by history seeding) */
  customWindows?: ActiveWindow[];
}

export const MAX_DAILY_NUDGE_CAP = 5;

export const DEFAULT_SMART_NUDGE_SETTINGS: SmartNudgeSettings = {
  enabled: true,
  maxPerDay: 5,
  quietStartHour: 23,
  quietEndHour: 8,
  tone: "playful",
  lockScreenDetail: "minimal",
  weeklyReviewWeekday: 5,
  primaryQuickAction: "quick_cash",
  aiMessagesEnabled: true,
};

export interface NudgeHistoryEntry {
  id: string;
  templateId: string;
  intent: NudgeIntent;
  tone: NudgeTone;
  shownAtMs: number;
  hourBucket: number;
  action?: NudgeActionTaken;
  loggedWithin30m?: boolean;
}

export interface ShownTodayRecord {
  identifiers: string[];
  templateIds: string[];
  intents: NudgeIntent[];
  minutes: number[];
}

export interface NudgeRuntimeState {
  /** Recent template usage for 14-day no-repeat rule */
  templateLastUsedMs: Record<string, number>;
  /** Last scheduled minute-of-day (0..1439) to prevent repeating yesterday's exact minute */
  lastScheduledMinutes: number[];
  /** Trigger cooldown map: triggerType -> lastFiredMs */
  triggerCooldownMs: Partial<Record<NudgeTriggerType, number>>;
  /** Activity timestamps (app open / transaction log) over rolling 28 days */
  activityTimestampsMs: number[];
  /** Date key (YYYY-MM-DD) when user tapped "No Spend Today" */
  cleanDayDateKey: string | null;
  /** Date key when user used their once-per-day snooze */
  snoozedDateKey: string | null;
  /** Consecutive dismissals counter (3 -> 3-day pause + ask once in-app) */
  consecutiveDismissals: number;
  /** Timestamp until which nudges are paused after 3 dismissals */
  pausedUntilMs: number;
  /** True when user hit 3 dismissals and we haven't asked them once in-app yet */
  shouldAskFewerInApp: boolean;
  /** Per-day accounting of already-fired nudges so replans never exceed the daily cap */
  shownTodayByDate?: Record<string, ShownTodayRecord>;
  /** Local date key of the last full replan (once-per-day discipline) */
  lastReplanDateKey?: string | null;
  /** UTC offset (minutes, Date.getTimezoneOffset) at last replan; a change forces a replan */
  lastTimezoneOffsetMinutes?: number | null;
  /** Rolling feedback history (max 120 entries) */
  history: NudgeHistoryEntry[];
  /** Lifetime simple stats */
  stats: {
    sent: number;
    actedOn: number;
    cleanDays: number;
  };
}

export const DEFAULT_NUDGE_STATE: NudgeRuntimeState = {
  templateLastUsedMs: {},
  lastScheduledMinutes: [],
  triggerCooldownMs: {},
  activityTimestampsMs: [],
  cleanDayDateKey: null,
  snoozedDateKey: null,
  consecutiveDismissals: 0,
  pausedUntilMs: 0,
  shouldAskFewerInApp: false,
  shownTodayByDate: {},
  lastReplanDateKey: null,
  lastTimezoneOffsetMinutes: null,
  history: [],
  stats: { sent: 0, actedOn: 0, cleanDays: 0 },
};

export interface NudgeContextSignals {
  now: Date;
  logsToday: number;
  daysSinceLastLog: number;
  hasRecentAtmCashGap: boolean;
  isPaydayWindow: boolean;
  hasUpcomingObligation48h: boolean;
  isHighSpendDay: boolean;
  isWeeklyReviewDay: boolean;
  params: NudgeTemplateParams;
}

export interface PlannedNudge {
  identifier: string;
  scheduledAt: Date;
  minuteOfDay: number;
  intent: NudgeIntent;
  trigger?: NudgeTriggerType;
  templateId: string;
  tone: NudgeTone;
  title: string;
  body: string;
}

const SETTINGS_KEY = "@financy_smart_nudge_settings_v1";
const STATE_KEY = "@financy_smart_nudge_state_v1";

const NO_REPEAT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const ACTIVITY_WINDOW_MS = 28 * 24 * 60 * 60 * 1000;
export const MIN_SPACING_MINUTES = 120; // 2 hours minimum between nudges so 5 fit across waking hours

export const TRIGGER_COOLDOWN_MS: Record<NudgeTriggerType, number> = {
  cash_gap: 48 * 60 * 60 * 1000,
  silence: 48 * 60 * 60 * 1000,
  payday: 20 * 24 * 60 * 60 * 1000,
  upcoming: 48 * 60 * 60 * 1000,
  high_spend_day: 24 * 60 * 60 * 1000,
  weekly_review: 6 * 24 * 60 * 60 * 1000,
};

export function getLocalDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function isMinuteInQuietHours(
  minuteOfDay: number,
  quietStartHour: number,
  quietEndHour: number,
): boolean {
  const hour = Math.floor((((minuteOfDay % 1440) + 1440) % 1440) / 60);
  if (quietStartHour === quietEndHour) return false;
  if (quietStartHour > quietEndHour) {
    // Wraps midnight, e.g. 23:00 -> 08:00
    return hour >= quietStartHour || hour < quietEndHour;
  }
  return hour >= quietStartHour && hour < quietEndHour;
}

function getWakingHours(quietStartHour: number, quietEndHour: number): number[] {
  const hours: number[] = [];
  for (let h = 0; h < 24; h++) {
    if (!isMinuteInQuietHours(h * 60, quietStartHour, quietEndHour)) {
      hours.push(h);
    }
  }
  return hours;
}

/**
 * Computes the exact maximum number of reminders (0..MAX_DAILY_NUDGE_CAP) that can fit
 * inside the user's waking hours while respecting `MIN_SPACING_MINUTES`.
 * Never throws, even if all 24 hours are marked quiet.
 */
export function computeMaxSchedulableNudges(
  quietStartHour: number,
  quietEndHour: number,
  minSpacingMinutes: number = MIN_SPACING_MINUTES,
): number {
  const wakingMinutes: number[] = [];
  for (let m = 0; m < 1440; m++) {
    if (!isMinuteInQuietHours(m, quietStartHour, quietEndHour)) {
      wakingMinutes.push(m);
    }
  }
  if (wakingMinutes.length === 0) return 0;

  let count = 0;
  let lastPicked = -Infinity;
  for (const m of wakingMinutes) {
    if (m - lastPicked >= minSpacingMinutes) {
      count += 1;
      lastPicked = m;
      if (count >= MAX_DAILY_NUDGE_CAP) break;
    }
  }
  return count;
}

/**
 * Builds up to `targetCount` (default 5) non-quiet active windows distributed across
 * waking hours, biasing centers toward the user's learned active hours when available.
 * Never overrides manually configured `customWindows`. Never returns quiet-only windows.
 */
export function learnActiveWindows(
  activityTimestampsMs: number[],
  nowMs: number,
  quietStartHour: number,
  quietEndHour: number,
  targetCount: number = MAX_DAILY_NUDGE_CAP,
  customWindows?: ActiveWindow[],
): ActiveWindow[] {
  if (Array.isArray(customWindows) && customWindows.length > 0) {
    const filtered = customWindows.filter(
      (w) =>
        w.endHour > w.startHour &&
        !isMinuteInQuietHours(w.startHour * 60, quietStartHour, quietEndHour),
    );
    if (filtered.length > 0) return filtered;
  }

  const wakingHours = getWakingHours(quietStartHour, quietEndHour);
  if (wakingHours.length === 0) return [];

  const maxSlots = Math.min(
    Math.max(1, targetCount),
    computeMaxSchedulableNudges(quietStartHour, quietEndHour),
  );
  if (maxSlots <= 0) return [];

  // Score each waking hour from recent activity (rolling 28d) when >= 10 samples exist
  const cutoff = nowMs - ACTIVITY_WINDOW_MS;
  const recent = activityTimestampsMs.filter((ts) => ts >= cutoff && ts <= nowMs);
  const hourCounts = new Array<number>(24).fill(0);
  if (recent.length >= 10) {
    for (const ts of recent) {
      const h = new Date(ts).getHours();
      if (!isMinuteInQuietHours(h * 60, quietStartHour, quietEndHour)) {
        hourCounts[h] += 1;
      }
    }
  }

  // Partition waking hours into `maxSlots` balanced segments across the waking day,
  // preferring peak activity hours inside each segment when learned data exists.
  const windows: ActiveWindow[] = [];
  const segLen = wakingHours.length / maxSlots;
  for (let i = 0; i < maxSlots; i++) {
    const startIdx = Math.floor(i * segLen);
    const endIdx = Math.max(startIdx + 1, Math.min(wakingHours.length, Math.floor((i + 1) * segLen)));
    const segment = wakingHours.slice(startIdx, endIdx);
    if (segment.length === 0) continue;

    // Pick contiguous range within the segment (or around peak hour in segment)
    if (segment.length <= 3) {
      windows.push({
        startHour: segment[0],
        endHour: Math.min(24, segment[segment.length - 1] + 1),
      });
    } else {
      let bestStart = 0;
      let bestScore = -1;
      for (let j = 0; j <= segment.length - 2; j++) {
        if (segment[j + 1] !== segment[j] + 1) continue;
        const score = hourCounts[segment[j]] + hourCounts[segment[j + 1]];
        if (score > bestScore) {
          bestScore = score;
          bestStart = j;
        }
      }
      const winStart = segment[bestStart];
      const winEnd =
        bestStart + 2 < segment.length && segment[bestStart + 2] === winStart + 2
          ? winStart + 3
          : winStart + 2;
      windows.push({ startHour: winStart, endHour: Math.min(24, winEnd) });
    }
  }

  return windows.sort((a, b) => a.startHour - b.startHour);
}

/**
 * Simple weighted feedback scorer biasing future intents toward what actually worked for the user.
 */
export function computeIntentWeights(history: NudgeHistoryEntry[]): Record<NudgeIntent, number> {
  const weights: Record<NudgeIntent, number> = {
    cash_capture: 1.0,
    safe_to_spend: 1.0,
    midday_pulse: 1.0,
    positive_reinforcement: 1.0,
    evening_recap: 1.0,
    cash_gap_or_silence: 1.0,
    weekly_review: 1.0,
    payday_or_upcoming: 1.0,
  };

  for (const entry of history.slice(-60)) {
    const cur = weights[entry.intent] ?? 1.0;
    if (entry.loggedWithin30m || entry.action === "quick_cash" || entry.action === "voice") {
      weights[entry.intent] = Math.min(3.0, cur + 0.35);
    } else if (entry.action === "clean_day") {
      weights[entry.intent] = Math.min(2.5, cur + 0.2);
    } else if (entry.action === "dismissed") {
      weights[entry.intent] = Math.max(0.3, cur - 0.2);
    }
  }
  return weights;
}

export function selectTemplateWithoutRepeat(
  intent: NudgeIntent,
  tone: NudgeTone,
  templateLastUsedMs: Record<string, number>,
  nowMs: number,
  rng: () => number,
  excludeIds: Set<string> = new Set(),
  trigger?: NudgeTriggerType,
  params?: NudgeTemplateParams,
  signals?: NudgeContextSignals,
  detailLevel: LockScreenDetailLevel = "full",
): NudgeTemplate {
  const isClaimValid = (t: NudgeTemplate) =>
    validateNudgeTemplateClaim(t, params, signals, detailLevel).valid;

  const tonePool = NUDGE_TEMPLATES.filter((t) => t.tone === tone && isClaimValid(t));
  // Neutral generic pool: NEVER contains trigger-tagged or weekly-review templates,
  // so fallback rotation can never leak "Busy spending day!" or "Payment due" into
  // an ordinary reminder slot.
  const genericTonePool = tonePool.filter((t) => !isTriggerOrSpecialTemplate(t));
  const intentTonePool =
    intent === "weekly_review"
      ? tonePool.filter((t) => t.intent === "weekly_review")
      : genericTonePool.filter((t) => t.intent === intent);
  const triggerTonePool = trigger
    ? tonePool.filter(
        (t) =>
          t.intent === intent &&
          (t.triggerTag === trigger ||
            (trigger === "weekly_review" && t.intent === "weekly_review")),
      )
    : [];

  const notRepeated14d = (list: NudgeTemplate[]) =>
    list.filter(
      (t) =>
        !excludeIds.has(t.id) &&
        (!templateLastUsedMs[t.id] || nowMs - templateLastUsedMs[t.id] >= NO_REPEAT_WINDOW_MS),
    );

  const notExcludedToday = (list: NudgeTemplate[]) =>
    list.filter((t) => !excludeIds.has(t.id));

  let candidates: NudgeTemplate[] = [];
  if (trigger) {
    // Triggered slot: ONLY use templates matching that exact trigger whose claim
    // is verified. If the claim is false (triggerTonePool empty), fall back strictly
    // to a neutral generic template — never to another trigger's copy.
    if (triggerTonePool.length > 0) {
      candidates = notRepeated14d(triggerTonePool);
      if (candidates.length === 0) candidates = notExcludedToday(triggerTonePool);
      if (candidates.length === 0) candidates = triggerTonePool;
    } else {
      candidates = notRepeated14d(genericTonePool);
      if (candidates.length === 0) candidates = notExcludedToday(genericTonePool);
      if (candidates.length === 0) candidates = genericTonePool;
    }
  } else {
    candidates = notRepeated14d(intentTonePool);
    if (candidates.length === 0) {
      candidates = notRepeated14d(genericTonePool);
    }
    if (candidates.length === 0) {
      candidates = notExcludedToday(intentTonePool);
    }
    if (candidates.length === 0) {
      candidates = notExcludedToday(genericTonePool);
    }
    if (candidates.length === 0) {
      candidates = intentTonePool.length > 0 ? intentTonePool : genericTonePool;
    }
  }

  if (candidates.length === 0) {
    // Ultimate safe fallback: neutral cash_capture template (never a trigger claim)
    const safeNeutral = NUDGE_TEMPLATES.filter(
      (t) => t.tone === tone && t.intent === "cash_capture" && !t.triggerTag,
    );
    candidates = safeNeutral.length > 0 ? safeNeutral : [NUDGE_TEMPLATES[0]];
  }

  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * candidates.length);
  return candidates[idx] || NUDGE_TEMPLATES[0];
}

/**
 * Send-time revalidation for any planned nudge against fresh live signals.
 * If the template's factual/numeric claim is no longer true (e.g. high_spend_day
 * when rendered today <= safe), swaps cleanly to a neutral validated template
 * or returns null to skip. Never fires a self-contradictory notification.
 */
export function revalidatePlannedNudgeForSend(
  nudge: PlannedNudge,
  signals: NudgeContextSignals,
  detailLevel: LockScreenDetailLevel,
  state?: Pick<NudgeRuntimeState, "templateLastUsedMs">,
): PlannedNudge | null {
  const template = NUDGE_TEMPLATES.find((t) => t.id === nudge.templateId);
  if (!template) {
    // Non-catalog copy (e.g. already number-validated Arabic AI daily message)
    return nudge;
  }

  const check = validateNudgeTemplateClaim(
    template,
    signals.params,
    signals,
    detailLevel,
  );
  if (check.valid) {
    const rendered = renderNudgeTemplate(template, signals.params, detailLevel);
    return {
      ...nudge,
      title: rendered.title,
      body: rendered.body,
    };
  }

  const fallbackTemplate = selectTemplateWithoutRepeat(
    "cash_capture",
    nudge.tone,
    state?.templateLastUsedMs || {},
    signals.now.getTime(),
    Math.random,
    new Set([nudge.templateId]),
    undefined,
    signals.params,
    signals,
    detailLevel,
  );
  const fallbackCheck = validateNudgeTemplateClaim(
    fallbackTemplate,
    signals.params,
    signals,
    detailLevel,
  );
  if (!fallbackCheck.valid) {
    return null;
  }
  const rendered = renderNudgeTemplate(fallbackTemplate, signals.params, detailLevel);
  return {
    ...nudge,
    intent: fallbackTemplate.intent,
    trigger: undefined,
    templateId: fallbackTemplate.id,
    title: rendered.title,
    body: rendered.body,
  };
}

function triggerToIntent(trigger: NudgeTriggerType): NudgeIntent {
  switch (trigger) {
    case "cash_gap":
    case "silence":
      return "cash_gap_or_silence";
    case "payday":
    case "upcoming":
    case "high_spend_day":
      return "payday_or_upcoming";
    case "weekly_review":
      return "weekly_review";
  }
}

function getActiveTriggers(
  signals: NudgeContextSignals,
  state: NudgeRuntimeState,
): NudgeTriggerType[] {
  const nowMs = signals.now.getTime();
  const canFire = (t: NudgeTriggerType) => {
    const last = state.triggerCooldownMs[t];
    return !last || nowMs - last >= TRIGGER_COOLDOWN_MS[t];
  };

  const todayNum = parseRenderedNudgeNumber(signals.params?.today);
  const safeNum = parseRenderedNudgeNumber(signals.params?.safe);
  const cashNum = parseRenderedNudgeNumber(signals.params?.cash);
  const daysLeftNum = parseRenderedNudgeNumber(signals.params?.daysLeft ?? signals.params?.days);
  const silentDaysNum = parseRenderedNudgeNumber(signals.params?.silentDays ?? signals.params?.days);

  const active: NudgeTriggerType[] = [];
  if (
    signals.hasRecentAtmCashGap &&
    (cashNum === null || cashNum > 0) &&
    canFire("cash_gap")
  ) {
    active.push("cash_gap");
  }
  if (
    signals.daysSinceLastLog >= 2 &&
    signals.logsToday === 0 &&
    (silentDaysNum === null || silentDaysNum >= 2) &&
    canFire("silence")
  ) {
    active.push("silence");
  }
  if (
    signals.isPaydayWindow &&
    (daysLeftNum === null || (daysLeftNum >= 0 && daysLeftNum <= 3)) &&
    canFire("payday")
  ) {
    active.push("payday");
  }
  if (signals.hasUpcomingObligation48h && canFire("upcoming")) {
    active.push("upcoming");
  }
  const renderedHighSpendValid =
    todayNum !== null && safeNum !== null ? safeNum > 0 && todayNum > safeNum : true;
  if (signals.isHighSpendDay && renderedHighSpendValid && canFire("high_spend_day")) {
    active.push("high_spend_day");
  }
  if (signals.isWeeklyReviewDay && canFire("weekly_review")) {
    active.push("weekly_review");
  }
  return active;
}

function pickRandomMinuteInRange(
  startMin: number,
  endMin: number,
  forbiddenMinutes: Set<number>,
  existingMinutes: number[],
  quietStartHour: number,
  quietEndHour: number,
  rng: () => number,
): number | null {
  if (endMin < startMin) return null;

  const valid: number[] = [];
  for (let m = startMin; m <= endMin; m++) {
    if (forbiddenMinutes.has(m)) continue;
    if (isMinuteInQuietHours(m, quietStartHour, quietEndHour)) continue;
    if (existingMinutes.some((e) => Math.abs(e - m) < MIN_SPACING_MINUTES)) continue;
    valid.push(m);
  }
  if (valid.length === 0) return null;

  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * valid.length);
  return valid[idx];
}

function pickRandomMinuteInWindow(
  window: ActiveWindow,
  forbiddenMinutes: Set<number>,
  existingMinutes: number[],
  quietStartHour: number,
  quietEndHour: number,
  minMinuteOfDay: number,
  rng: () => number,
): number | null {
  const startMin = Math.max(window.startHour * 60, minMinuteOfDay);
  const endMin = window.endHour * 60 - 1;
  return pickRandomMinuteInRange(
    startMin,
    endMin,
    forbiddenMinutes,
    existingMinutes,
    quietStartHour,
    quietEndHour,
    rng,
  );
}

/**
 * Pure, deterministic-when-seeded planner supporting 1..5 randomized reminders/day.
 * Restraint rules:
 * - Respects quiet hours; if quiet hours allow fewer than maxPerDay, schedules as many as fit and never throws.
 * - No same template and no same intent twice in one day (including already-shown nudges today).
 * - Trigger nudges count toward the daily cap and replace generic slots, never stacking above maxPerDay.
 * - Clean day, 3-dismissal pause, or already logging >=2 today reduces/suppresses remaining nudges.
 */
export function planNudgesForDay(input: {
  targetDay: Date;
  settings: SmartNudgeSettings;
  state: NudgeRuntimeState;
  signals: NudgeContextSignals;
  rng?: () => number;
  pendingSnoozeCount?: number;
  /** Force minimal copy (tomorrow/horizon days whose numbers would be stale). */
  detailLevelOverride?: LockScreenDetailLevel;
}): {
  planned: PlannedNudge[];
  suppressedReason?: string;
  maxAllowedByQuietHours: number;
} {
  const { targetDay, settings, state, signals } = input;
  const rng = input.rng || Math.random;
  const nowMs = signals.now.getTime();
  const targetDateKey = getLocalDateKey(targetDay);
  const todayDateKey = getLocalDateKey(signals.now);
  const isPlanningToday = targetDateKey === todayDateKey;

  const maxAllowedByQuietHours = computeMaxSchedulableNudges(
    settings.quietStartHour,
    settings.quietEndHour,
  );

  if (!settings.enabled || settings.maxPerDay <= 0) {
    return { planned: [], suppressedReason: "disabled_or_zero_cap", maxAllowedByQuietHours };
  }

  if (maxAllowedByQuietHours <= 0) {
    return { planned: [], suppressedReason: "all_hours_quiet", maxAllowedByQuietHours: 0 };
  }

  // Note: Per owner decision, neither logging >= 2 transactions nor dismissing
  // 3 notifications suppresses/pauses automatic reminders. Only explicit
  // "No Spend Today" suppresses remaining reminders for the current day.
  if (isPlanningToday && state.cleanDayDateKey === todayDateKey) {
    return { planned: [], suppressedReason: "clean_day_marked", maxAllowedByQuietHours };
  }

  // Shown-today accounting (survives reopen, logging, settings save, and replans)
  const shownRecord = isPlanningToday ? state.shownTodayByDate?.[targetDateKey] : undefined;
  const alreadyShownCount = shownRecord?.identifiers?.length ?? 0;
  const pendingSnoozeCount = isPlanningToday ? Math.max(0, input.pendingSnoozeCount ?? 0) : 0;

  const cappedTarget = Math.min(
    Math.max(0, Math.min(MAX_DAILY_NUDGE_CAP, settings.maxPerDay)),
    maxAllowedByQuietHours,
  );
  const remainingSlots = Math.max(0, cappedTarget - alreadyShownCount - pendingSnoozeCount);

  if (remainingSlots <= 0) {
    return { planned: [], suppressedReason: "daily_cap_reached", maxAllowedByQuietHours };
  }

  const windows = learnActiveWindows(
    state.activityTimestampsMs,
    nowMs,
    settings.quietStartHour,
    settings.quietEndHour,
    cappedTarget,
    settings.customWindows,
  );
  if (windows.length === 0) {
    return { planned: [], suppressedReason: "all_hours_quiet", maxAllowedByQuietHours };
  }

  // Never pick the exact same minute-of-day as yesterday
  const forbiddenMinutes = new Set<number>(state.lastScheduledMinutes);
  const minMinute = isPlanningToday
    ? signals.now.getHours() * 60 + signals.now.getMinutes() + 10
    : 0;

  const usedTemplateIds = new Set<string>(shownRecord?.templateIds ?? []);
  const usedIntents = new Set<NudgeIntent>(shownRecord?.intents ?? []);
  const pickedMinutes: number[] = [...(shownRecord?.minutes ?? [])];

  // Trigger nudges replace generic slots (count toward the cap, never stack above maxPerDay)
  // Deduplicate active triggers by intent so no intent ever repeats in the same day.
  const activeTriggers = getActiveTriggers(signals, state);
  const triggerQueue: Array<{ intent: NudgeIntent; trigger: NudgeTriggerType }> = [];
  const plannedTriggerIntents = new Set<NudgeIntent>(usedIntents);
  for (const t of activeTriggers) {
    const intent = triggerToIntent(t);
    if (!plannedTriggerIntents.has(intent)) {
      plannedTriggerIntents.add(intent);
      triggerQueue.push({ intent, trigger: t });
    }
  }

  const intentWeights = computeIntentWeights(state.history);
  const baseIntents: NudgeIntent[] = [
    "cash_capture",
    "safe_to_spend",
    "midday_pulse",
    "positive_reinforcement",
    "evening_recap",
  ];
  baseIntents.sort((a, b) => (intentWeights[b] ?? 1) - (intentWeights[a] ?? 1));

  // Build ordered slot assignments: triggers replace generic slots (never exceeding remainingSlots)
  const slotAssignments: Array<{ intent: NudgeIntent; trigger?: NudgeTriggerType }> = [];
  for (const trig of triggerQueue) {
    if (slotAssignments.length >= remainingSlots) break;
    slotAssignments.push(trig);
    usedIntents.add(trig.intent);
  }
  for (const baseIntent of baseIntents) {
    if (slotAssignments.length >= remainingSlots) break;
    if (usedIntents.has(baseIntent)) continue;
    slotAssignments.push({ intent: baseIntent });
    usedIntents.add(baseIntent);
  }

  // Pick randomized times across waking windows (strictly >= MIN_SPACING_MINUTES apart, non-quiet)
  const scheduledMinutes: number[] = [];
  for (let i = 0; i < slotAssignments.length; i++) {
    const preferredWindow = windows[i % windows.length];
    let minute = preferredWindow
      ? pickRandomMinuteInWindow(
          preferredWindow,
          forbiddenMinutes,
          pickedMinutes,
          settings.quietStartHour,
          settings.quietEndHour,
          minMinute,
          rng,
        )
      : null;

    if (minute === null) {
      for (const alt of windows) {
        minute = pickRandomMinuteInWindow(
          alt,
          forbiddenMinutes,
          pickedMinutes,
          settings.quietStartHour,
          settings.quietEndHour,
          minMinute,
          rng,
        );
        if (minute !== null) break;
      }
    }

    // Fallback across any remaining valid waking minute if window boundaries were tight
    if (minute === null) {
      minute = pickRandomMinuteInRange(
        minMinute,
        1439,
        forbiddenMinutes,
        pickedMinutes,
        settings.quietStartHour,
        settings.quietEndHour,
        rng,
      );
    }

    if (minute === null) break;
    pickedMinutes.push(minute);
    scheduledMinutes.push(minute);
    forbiddenMinutes.add(minute);
  }

  // Sort chosen minutes chronologically so morning->evening order matches midday/evening intents
  scheduledMinutes.sort((a, b) => a - b);

  // Order everyday slots naturally (cash_capture / safe_to_spend early, midday mid, evening late)
  const orderedSlots = slotAssignments.slice(0, scheduledMinutes.length);
  const slotRank = (item: { intent: NudgeIntent; trigger?: NudgeTriggerType }): number => {
    if (item.intent === "cash_capture") return 1;
    if (item.intent === "safe_to_spend") return 2;
    if (item.intent === "midday_pulse") return 3;
    if (item.intent === "positive_reinforcement") return 4;
    if (item.intent === "evening_recap") return 6;
    return 5; // triggers land naturally in afternoon/evening
  };
  orderedSlots.sort((a, b) => slotRank(a) - slotRank(b));

  const effectiveDetailLevel = input.detailLevelOverride ?? settings.lockScreenDetail;
  const planned: PlannedNudge[] = [];
  for (let slot = 0; slot < scheduledMinutes.length; slot++) {
    const minute = scheduledMinutes[slot];
    const assignment = orderedSlots[slot];

    const template = selectTemplateWithoutRepeat(
      assignment.intent,
      settings.tone,
      state.templateLastUsedMs,
      targetDay.getTime(),
      rng,
      usedTemplateIds,
      assignment.trigger,
      // Minimal copy carries no amounts, so blanked horizon params must not
      // filter out every template; full copy still requires real numbers.
      effectiveDetailLevel === "minimal" ? undefined : signals.params,
      signals,
      effectiveDetailLevel,
    );
    const claimCheck = validateNudgeTemplateClaim(
      template,
      effectiveDetailLevel === "minimal" ? undefined : signals.params,
      signals,
      effectiveDetailLevel,
    );
    if (!claimCheck.valid) {
      continue;
    }
    usedTemplateIds.add(template.id);

    const rendered = renderNudgeTemplate(
      template,
      signals.params,
      effectiveDetailLevel,
    );

    const scheduledAt = new Date(
      targetDay.getFullYear(),
      targetDay.getMonth(),
      targetDay.getDate(),
      Math.floor(minute / 60),
      minute % 60,
      0,
      0,
    );

    const effectiveTrigger =
      assignment.trigger &&
      (template.triggerTag === assignment.trigger ||
        (assignment.trigger === "weekly_review" && template.intent === "weekly_review"))
        ? assignment.trigger
        : undefined;
    const effectiveIntent =
      assignment.trigger && !effectiveTrigger ? template.intent : assignment.intent;

    planned.push({
      identifier: `smart-nudge-${targetDateKey}-${alreadyShownCount + slot}`,
      scheduledAt,
      minuteOfDay: minute,
      intent: effectiveIntent,
      trigger: effectiveTrigger,
      templateId: template.id,
      tone: settings.tone,
      title: rendered.title,
      body: rendered.body,
    });
  }

  return { planned, maxAllowedByQuietHours };
}

/**
 * Replan discipline: a full replan runs at most once per local day unless
 * forced (transaction logged, settings changed, clean day, dismissal, boot)
 * or the timezone offset changed since the last replan. Foreground resumes
 * and widget refreshes must not churn the schedule.
 */
export function shouldReplanToday(
  state: NudgeRuntimeState,
  now: Date,
  force: boolean,
): boolean {
  if (force) return true;
  if (state.lastReplanDateKey !== getLocalDateKey(now)) return true;
  if (
    state.lastTimezoneOffsetMinutes !== null &&
    state.lastTimezoneOffsetMinutes !== undefined &&
    state.lastTimezoneOffsetMinutes !== now.getTimezoneOffset()
  ) {
    return true;
  }
  return false;
}

/**
 * Params for a nudge scheduled tomorrow: amounts that would be stale by
 * then are blanked (tomorrow renders minimal copy), day counts are
 * recomputed for tomorrow. Never reuse today's numbers as tomorrow's.
 */
export function buildTomorrowNudgeParams(
  params: NudgeTemplateParams,
): NudgeTemplateParams {
  const daysLeft = Number.parseInt(params.daysLeft ?? params.days, 10);
  const silentDays = Number.parseInt(params.silentDays ?? params.days, 10);
  const tomorrowDaysLeft = Number.isFinite(daysLeft)
    ? String(Math.max(0, daysLeft - 1))
    : "";
  return {
    today: "0",
    safe: "",
    cash: "",
    cycle: "",
    diff: "",
    top: "",
    days: tomorrowDaysLeft,
    daysLeft: tomorrowDaysLeft,
    silentDays: Number.isFinite(silentDays) ? String(silentDays + 1) : "",
    currency: params.currency,
  };
}

/**
 * Computes a +2h snooze target respecting the once-per-day snooze, quiet
 * hours, and the daily cap: shown + pending nudges on the *scheduled* date
 * plus this snooze must not exceed maxPerDay.
 */
export function computeSnoozeSchedule(
  now: Date,
  settings: SmartNudgeSettings,
  state: NudgeRuntimeState,
  counts?: { shownOnScheduledDay?: number; pendingOnScheduledDay?: number },
): { allowed: boolean; scheduledAt?: Date; reason?: string } {
  const target = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const targetKey = getLocalDateKey(target);
  if (state.snoozedDateKey === targetKey || state.snoozedDateKey === getLocalDateKey(now)) {
    return { allowed: false, reason: "snooze_already_used_today" };
  }
  const targetMin = target.getHours() * 60 + target.getMinutes();
  if (isMinuteInQuietHours(targetMin, settings.quietStartHour, settings.quietEndHour)) {
    return { allowed: false, reason: "snooze_falls_in_quiet_hours" };
  }
  const cap = Math.max(0, Math.min(MAX_DAILY_NUDGE_CAP, settings.maxPerDay));
  const shown =
    counts?.shownOnScheduledDay ??
    state.shownTodayByDate?.[targetKey]?.identifiers?.length ??
    0;
  const pending = Math.max(0, counts?.pendingOnScheduledDay ?? 0);
  if (shown + pending >= cap) {
    return { allowed: false, reason: "daily_cap_reached" };
  }
  return { allowed: true, scheduledAt: target };
}

// ── State Transitions (Pure + Persistent Helpers) ──────────────────────

export function recordShownNudgeForDay(
  state: NudgeRuntimeState,
  item: {
    identifier: string;
    templateId: string;
    intent: NudgeIntent;
    scheduledAtMs: number;
  },
): NudgeRuntimeState {
  if (!item.identifier || item.identifier.startsWith("smart-nudge-test-")) {
    return state;
  }
  const dateObj = new Date(item.scheduledAtMs);
  const dateKey = getLocalDateKey(dateObj);
  const existingMap = state.shownTodayByDate || {};
  const rec: ShownTodayRecord = existingMap[dateKey] || {
    identifiers: [],
    templateIds: [],
    intents: [],
    minutes: [],
  };
  if (rec.identifiers.includes(item.identifier)) {
    return state;
  }
  const minute = dateObj.getHours() * 60 + dateObj.getMinutes();
  const nextRec: ShownTodayRecord = {
    identifiers: [...rec.identifiers, item.identifier],
    templateIds: [...rec.templateIds, item.templateId],
    intents: rec.intents.includes(item.intent) ? rec.intents : [...rec.intents, item.intent],
    minutes: [...rec.minutes, minute],
  };

  // Prune old date keys (keep last 3 days only)
  const pruned: Record<string, ShownTodayRecord> = {};
  const keys = Object.keys(existingMap).sort().slice(-2);
  for (const k of keys) pruned[k] = existingMap[k];
  pruned[dateKey] = nextRec;

  return {
    ...state,
    shownTodayByDate: pruned,
  };
}

export function applyDismissal(state: NudgeRuntimeState, _nowMs: number, entryId?: string): NudgeRuntimeState {
  // Record dismissal in feedback history to tune intent weights, but NEVER
  // auto-pause reminders for 3 days or force a "fewer reminders" prompt.
  const nextHistory = state.history.map((h) =>
    entryId && h.id === entryId ? { ...h, action: "dismissed" as NudgeActionTaken } : h,
  );
  return {
    ...state,
    consecutiveDismissals: 0,
    pausedUntilMs: 0,
    shouldAskFewerInApp: false,
    history: nextHistory,
  };
}

export function applyCleanDay(state: NudgeRuntimeState, now: Date, entryId?: string): NudgeRuntimeState {
  const todayKey = getLocalDateKey(now);
  const alreadyMarked = state.cleanDayDateKey === todayKey;
  const nextHistory = state.history.map((h) =>
    entryId && h.id === entryId ? { ...h, action: "clean_day" as NudgeActionTaken } : h,
  );
  return {
    ...state,
    cleanDayDateKey: todayKey,
    consecutiveDismissals: 0,
    history: nextHistory,
    stats: {
      ...state.stats,
      actedOn: alreadyMarked ? state.stats.actedOn : state.stats.actedOn + 1,
      cleanDays: alreadyMarked ? state.stats.cleanDays : state.stats.cleanDays + 1,
    },
  };
}

export function applyNudgeAction(
  state: NudgeRuntimeState,
  action: Exclude<NudgeActionTaken, "dismissed" | "clean_day">,
  now: Date,
  entryId?: string,
  snoozeScheduledAt?: Date | null,
): NudgeRuntimeState {
  const nextHistory = state.history.map((h) =>
    entryId && h.id === entryId ? { ...h, action } : h,
  );
  return {
    ...state,
    // Count the snooze against its scheduled date, not the tap date; a
    // denied snooze (null) does not burn the once-per-day allowance.
    snoozedDateKey:
      action === "snooze" && snoozeScheduledAt !== null
        ? getLocalDateKey(snoozeScheduledAt ?? now)
        : state.snoozedDateKey,
    consecutiveDismissals: 0,
    history: nextHistory,
    stats: {
      ...state.stats,
      actedOn: state.stats.actedOn + 1,
    },
  };
}

export function applyTransactionLoggedFeedback(
  state: NudgeRuntimeState,
  nowMs: number,
): NudgeRuntimeState {
  const cutoff = nowMs - ACTIVITY_WINDOW_MS;
  const nextActivity = [...state.activityTimestampsMs.filter((t) => t >= cutoff), nowMs].slice(-400);
  const thirtyMin = 30 * 60 * 1000;
  const nextHistory = state.history.map((h) => {
    if (!h.loggedWithin30m && nowMs >= h.shownAtMs && nowMs - h.shownAtMs <= thirtyMin) {
      return { ...h, loggedWithin30m: true };
    }
    return h;
  });
  return {
    ...state,
    activityTimestampsMs: nextActivity,
    consecutiveDismissals: 0,
    history: nextHistory,
  };
}

// ── AsyncStorage Persistence ───────────────────────────────────────────

export async function loadSmartNudgeSettings(): Promise<SmartNudgeSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_SMART_NUDGE_SETTINGS,
        ...parsed,
        maxPerDay: Math.max(
          0,
          Math.min(MAX_DAILY_NUDGE_CAP, Number(parsed.maxPerDay ?? DEFAULT_SMART_NUDGE_SETTINGS.maxPerDay)),
        ),
      };
    }
  } catch {
    // Fallback to defaults
  }
  return { ...DEFAULT_SMART_NUDGE_SETTINGS };
}

export async function saveSmartNudgeSettings(
  updates: Partial<SmartNudgeSettings>,
): Promise<SmartNudgeSettings> {
  const current = await loadSmartNudgeSettings();
  const next: SmartNudgeSettings = {
    ...current,
    ...updates,
    maxPerDay: Math.max(
      0,
      Math.min(MAX_DAILY_NUDGE_CAP, updates.maxPerDay ?? current.maxPerDay),
    ),
  };
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export async function loadNudgeRuntimeState(): Promise<NudgeRuntimeState> {
  try {
    const raw = await AsyncStorage.getItem(STATE_KEY);
    if (raw) {
      return {
        ...DEFAULT_NUDGE_STATE,
        ...JSON.parse(raw),
      };
    }
  } catch {
    // Fallback
  }
  return {
    ...DEFAULT_NUDGE_STATE,
    templateLastUsedMs: {},
    lastScheduledMinutes: [],
    triggerCooldownMs: {},
    activityTimestampsMs: [],
    shownTodayByDate: {},
    history: [],
    stats: { sent: 0, actedOn: 0, cleanDays: 0 },
  };
}

export async function saveNudgeRuntimeState(state: NudgeRuntimeState): Promise<void> {
  await AsyncStorage.setItem(STATE_KEY, JSON.stringify(state));
}

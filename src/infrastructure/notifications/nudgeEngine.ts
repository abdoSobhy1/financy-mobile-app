import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  LockScreenDetailLevel,
  NUDGE_TEMPLATES,
  NudgeIntent,
  NudgeTemplate,
  NudgeTemplateParams,
  NudgeTone,
  renderNudgeTemplate,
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
  maxPerDay: number; // 0..3, default 2
  quietStartHour: number; // default 23
  quietEndHour: number; // default 8
  tone: NudgeTone; // default "playful"
  lockScreenDetail: LockScreenDetailLevel; // default "full"
  weeklyReviewWeekday: number; // 0..6 (default 5 = Friday evening)
  /** Primary action slot alongside No Spend Today & Snooze 2h (Android 3-action limit) */
  primaryQuickAction?: "quick_cash" | "voice";
}

export const DEFAULT_SMART_NUDGE_SETTINGS: SmartNudgeSettings = {
  enabled: true,
  maxPerDay: 2,
  quietStartHour: 23,
  quietEndHour: 8,
  tone: "playful",
  lockScreenDetail: "full",
  weeklyReviewWeekday: 5,
  primaryQuickAction: "quick_cash",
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

export interface NudgeRuntimeState {
  /** Recent template usage for 14-day no-repeat rule */
  templateLastUsedMs: Record<string, number>;
  /** Last scheduled minute-of-day (0..1439) to prevent repeating yesterday's exact minute */
  lastScheduledMinutes: number[];
  /** Trigger cooldown map: triggerType -> lastFiredMs */
  triggerCooldownMs: Partial<Record<NudgeTriggerType, number>>;
  /** Activity timestamps (app open / transaction log) over rolling 28 days */
  activityTimestampsMs: number[];
  /** Date key (YYYY-MM-DD) when user tapped "ما صرفتش النهاردة" */
  cleanDayDateKey: string | null;
  /** Date key when user used their once-per-day snooze */
  snoozedDateKey: string | null;
  /** Consecutive dismissals counter (3 -> 3-day pause + ask once in-app) */
  consecutiveDismissals: number;
  /** Timestamp until which nudges are paused after 3 dismissals */
  pausedUntilMs: number;
  /** True when user hit 3 dismissals and we haven't asked them once in-app yet */
  shouldAskFewerInApp: boolean;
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

const DEFAULT_WINDOWS: ActiveWindow[] = [
  { startHour: 10, endHour: 13 },
  { startHour: 18, endHour: 22 },
];

const NO_REPEAT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const ACTIVITY_WINDOW_MS = 28 * 24 * 60 * 60 * 1000;
const MIN_SPACING_MINUTES = 240; // 4 hours minimum between nudges
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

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
  const hour = Math.floor(((minuteOfDay % 1440) + 1440) % 1440 / 60);
  if (quietStartHour === quietEndHour) return false;
  if (quietStartHour > quietEndHour) {
    // Wraps midnight, e.g. 23:00 -> 08:00
    return hour >= quietStartHour || hour < quietEndHour;
  }
  return hour >= quietStartHour && hour < quietEndHour;
}

/**
 * Learns up to 2 preferred active windows from rolling 28-day app-open & transaction-log timestamps.
 * Falls back to 10:00-13:00 and 18:00-22:00 until at least 10 activity points exist.
 */
export function learnActiveWindows(
  activityTimestampsMs: number[],
  nowMs: number,
  quietStartHour: number,
  quietEndHour: number,
): ActiveWindow[] {
  const cutoff = nowMs - ACTIVITY_WINDOW_MS;
  const recent = activityTimestampsMs.filter((ts) => ts >= cutoff && ts <= nowMs);
  if (recent.length < 10) {
    return DEFAULT_WINDOWS.filter(
      (w) => !isMinuteInQuietHours(w.startHour * 60, quietStartHour, quietEndHour),
    );
  }

  const hourCounts = new Array<number>(24).fill(0);
  for (const ts of recent) {
    const h = new Date(ts).getHours();
    if (!isMinuteInQuietHours(h * 60, quietStartHour, quietEndHour)) {
      hourCounts[h] += 1;
    }
  }

  // Score every 3-hour sliding window and pick top 2 separated by >= 5 hours
  const candidates: Array<{ startHour: number; endHour: number; score: number }> = [];
  for (let start = 0; start <= 21; start++) {
    const hours = [start, start + 1, start + 2];
    if (hours.some((h) => isMinuteInQuietHours(h * 60, quietStartHour, quietEndHour))) {
      continue;
    }
    const score = hours.reduce((acc, h) => acc + hourCounts[h], 0);
    if (score > 0) {
      candidates.push({ startHour: start, endHour: start + 3, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const picked: ActiveWindow[] = [];
  for (const cand of candidates) {
    if (picked.length >= 2) break;
    const tooClose = picked.some((p) => Math.abs(p.startHour - cand.startHour) < 5);
    if (!tooClose) {
      picked.push({ startHour: cand.startHour, endHour: cand.endHour });
    }
  }

  if (picked.length === 0) {
    return DEFAULT_WINDOWS;
  }
  return picked.sort((a, b) => a.startHour - b.startHour);
}

/**
 * Simple weighted feedback scorer biasing future intents toward what actually worked for the user.
 */
export function computeIntentWeights(history: NudgeHistoryEntry[]): Record<NudgeIntent, number> {
  const weights: Record<NudgeIntent, number> = {
    cash_capture: 1.0,
    safe_to_spend: 1.0,
    cash_gap_or_silence: 1.0,
    positive_reinforcement: 1.0,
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
): NudgeTemplate {
  const tonePool = NUDGE_TEMPLATES.filter((t) => t.tone === tone);
  const intentTonePool = tonePool.filter((t) => t.intent === intent);
  const triggerTonePool = trigger
    ? intentTonePool.filter((t) => t.triggerTag === trigger)
    : [];

  const notRepeated = (list: NudgeTemplate[]) =>
    list.filter(
      (t) =>
        !excludeIds.has(t.id) &&
        (!templateLastUsedMs[t.id] || nowMs - templateLastUsedMs[t.id] >= NO_REPEAT_WINDOW_MS),
    );

  let candidates = triggerTonePool.length > 0 ? notRepeated(triggerTonePool) : [];
  if (candidates.length === 0 && triggerTonePool.length > 0) {
    candidates = triggerTonePool;
  }
  if (candidates.length === 0) {
    candidates = notRepeated(intentTonePool);
  }
  if (candidates.length === 0) {
    candidates = notRepeated(tonePool);
  }
  if (candidates.length === 0) {
    candidates = intentTonePool.length > 0 ? intentTonePool : tonePool;
  }

  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * candidates.length);
  return candidates[idx] || NUDGE_TEMPLATES[0];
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

  const active: NudgeTriggerType[] = [];
  if (signals.hasRecentAtmCashGap && canFire("cash_gap")) active.push("cash_gap");
  if (signals.daysSinceLastLog >= 2 && canFire("silence")) active.push("silence");
  if (signals.isPaydayWindow && canFire("payday")) active.push("payday");
  if (signals.hasUpcomingObligation48h && canFire("upcoming")) active.push("upcoming");
  if (signals.isHighSpendDay && canFire("high_spend_day")) active.push("high_spend_day");
  if (signals.isWeeklyReviewDay && canFire("weekly_review")) active.push("weekly_review");
  return active;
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

/**
 * Pure, deterministic-when-seeded planner implementing the exact Phase 4 scheduling algorithm.
 * Works with fake clocks & injected RNG in unit tests and real clocks in production.
 */
export function planNudgesForDay(input: {
  targetDay: Date;
  settings: SmartNudgeSettings;
  state: NudgeRuntimeState;
  signals: NudgeContextSignals;
  rng?: () => number;
}): {
  planned: PlannedNudge[];
  suppressedReason?: string;
} {
  const { targetDay, settings, state, signals } = input;
  const rng = input.rng || Math.random;
  const nowMs = signals.now.getTime();
  const targetDateKey = getLocalDateKey(targetDay);
  const todayDateKey = getLocalDateKey(signals.now);
  const isPlanningToday = targetDateKey === todayDateKey;

  if (!settings.enabled || settings.maxPerDay <= 0) {
    return { planned: [], suppressedReason: "disabled_or_zero_cap" };
  }

  // 3-dismissal pause (3 days)
  if (state.pausedUntilMs > targetDay.getTime()) {
    return { planned: [], suppressedReason: "paused_after_3_dismissals" };
  }

  // Same-day suppressions: clean day or already logged >= 2 transactions today
  if (isPlanningToday) {
    if (state.cleanDayDateKey === todayDateKey) {
      return { planned: [], suppressedReason: "clean_day_marked" };
    }
    if (signals.logsToday >= 2) {
      return { planned: [], suppressedReason: "already_logged_2_today" };
    }
  }

  const activeTriggers = getActiveTriggers(signals, state);
  // Default: 1 nudge; 2 if a trigger is active; up to 3 when user selects maxPerDay=3 and >=2 triggers are active
  const triggerDesired =
    activeTriggers.length >= 2 ? 3 : activeTriggers.length === 1 ? 2 : 1;
  const desiredCount = Math.min(
    Math.max(0, Math.min(3, settings.maxPerDay)),
    triggerDesired,
  );

  if (desiredCount <= 0) {
    return { planned: [], suppressedReason: "zero_desired" };
  }

  const windows = learnActiveWindows(
    state.activityTimestampsMs,
    nowMs,
    settings.quietStartHour,
    settings.quietEndHour,
  );

  // Never pick the exact same minute-of-day as yesterday
  const forbiddenMinutes = new Set<number>(state.lastScheduledMinutes);
  const minMinute = isPlanningToday
    ? signals.now.getHours() * 60 + signals.now.getMinutes() + 10
    : 0;

  const intentWeights = computeIntentWeights(state.history);
  const baseIntents: NudgeIntent[] = ["cash_capture", "safe_to_spend", "positive_reinforcement"];
  baseIntents.sort((a, b) => (intentWeights[b] ?? 1) - (intentWeights[a] ?? 1));

  const planned: PlannedNudge[] = [];
  const usedTemplateIds = new Set<string>();
  const pickedMinutes: number[] = [];

  for (let slot = 0; slot < desiredCount; slot++) {
    const window = windows[slot % windows.length] || windows[0];
    let minute = pickRandomMinuteInWindow(
      window,
      forbiddenMinutes,
      pickedMinutes,
      settings.quietStartHour,
      settings.quietEndHour,
      minMinute,
      rng,
    );

    // Try alternate window if first window is already past or too close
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

    if (minute === null) continue;

    pickedMinutes.push(minute);
    forbiddenMinutes.add(minute);

    const trigger =
      slot >= 1 && activeTriggers.length >= slot
        ? activeTriggers[slot - 1]
        : slot === 0 && activeTriggers.length > 0 && desiredCount === 1
          ? activeTriggers[0]
          : undefined;

    const intent: NudgeIntent = trigger
      ? triggerToIntent(trigger)
      : baseIntents[slot % baseIntents.length];

    const template = selectTemplateWithoutRepeat(
      intent,
      settings.tone,
      state.templateLastUsedMs,
      targetDay.getTime(),
      rng,
      usedTemplateIds,
      trigger,
    );
    usedTemplateIds.add(template.id);

    const rendered = renderNudgeTemplate(
      template,
      signals.params,
      settings.lockScreenDetail,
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

    planned.push({
      identifier: `smart-nudge-${targetDateKey}-${slot}`,
      scheduledAt,
      minuteOfDay: minute,
      intent,
      trigger,
      templateId: template.id,
      tone: settings.tone,
      title: rendered.title,
      body: rendered.body,
    });
  }

  return { planned };
}

/**
 * Computes a +2h snooze target respecting once-per-day cap and quiet hours.
 */
export function computeSnoozeSchedule(
  now: Date,
  settings: SmartNudgeSettings,
  state: NudgeRuntimeState,
): { allowed: boolean; scheduledAt?: Date; reason?: string } {
  const todayKey = getLocalDateKey(now);
  if (state.snoozedDateKey === todayKey) {
    return { allowed: false, reason: "snooze_already_used_today" };
  }
  const target = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const targetMin = target.getHours() * 60 + target.getMinutes();
  if (isMinuteInQuietHours(targetMin, settings.quietStartHour, settings.quietEndHour)) {
    return { allowed: false, reason: "snooze_falls_in_quiet_hours" };
  }
  return { allowed: true, scheduledAt: target };
}

// ── State Transitions (Pure + Persistent Helpers) ──────────────────────

export function applyDismissal(state: NudgeRuntimeState, nowMs: number, entryId?: string): NudgeRuntimeState {
  const nextDismissals = state.consecutiveDismissals + 1;
  const hitPause = nextDismissals >= 3;
  const nextHistory = state.history.map((h) =>
    entryId && h.id === entryId ? { ...h, action: "dismissed" as NudgeActionTaken } : h,
  );
  return {
    ...state,
    consecutiveDismissals: hitPause ? 0 : nextDismissals,
    pausedUntilMs: hitPause ? nowMs + THREE_DAYS_MS : state.pausedUntilMs,
    shouldAskFewerInApp: hitPause ? true : state.shouldAskFewerInApp,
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
): NudgeRuntimeState {
  const nextHistory = state.history.map((h) =>
    entryId && h.id === entryId ? { ...h, action } : h,
  );
  return {
    ...state,
    snoozedDateKey: action === "snooze" ? getLocalDateKey(now) : state.snoozedDateKey,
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
      return { ...DEFAULT_SMART_NUDGE_SETTINGS, ...JSON.parse(raw) };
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
    maxPerDay: Math.max(0, Math.min(3, updates.maxPerDay ?? current.maxPerDay)),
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
    history: [],
    stats: { sent: 0, actedOn: 0, cleanDays: 0 },
  };
}

export async function saveNudgeRuntimeState(state: NudgeRuntimeState): Promise<void> {
  await AsyncStorage.setItem(STATE_KEY, JSON.stringify(state));
}

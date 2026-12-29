import AsyncStorage from "@react-native-async-storage/async-storage";
import { addDays, endOfDay, startOfDay, subDays } from "date-fns";
import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import {
  generateStructuredAIResponse,
  isOnline,
} from "../../../infrastructure/ai/aiService";
import { getAIConfigStatus } from "../../../infrastructure/ai/aiConfigService";
import { HIGH_QUOTA_BACKGROUND_MODELS } from "../../../infrastructure/ai/geminiQuotaService";
import {
  loadSmartNudgeSettings,
  type PlannedNudge,
} from "../../../infrastructure/notifications/nudgeEngine";
import type { LockScreenDetailLevel } from "../../../infrastructure/notifications/nudgeMessages";
import {
  calculateSafeToSpend,
  getDateRangeForBillingPeriod,
  normalizeMoney,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import { findPrimaryCashWallet } from "../../wallets/services/widgetDataService";
import {
  getDismissedInsightTypes,
  type ProactiveInsight,
} from "./proactiveInsightService";

export type AiDailyMessageSlot = "morning" | "afternoon" | "evening";

export interface AiDailyMessage {
  slot: AiDailyMessageSlot;
  title: string;
  body: string;
  minimalBody: string;
  sourceLabel: string;
}

export interface DailyAiMessageBundle {
  dateKey: string;
  generatedAt: number;
  messages: Record<AiDailyMessageSlot, AiDailyMessage>;
}

export const AI_DAILY_MESSAGES_CACHE_KEY = "@financy_ai_daily_messages_v1";
export const AI_DAILY_DISMISSED_SLOTS_KEY = "@financy_ai_daily_dismissed_slots_v1";
const AI_DAILY_FAILURE_COOLDOWN_KEY = "@financy_ai_daily_messages_fail_ts_v1";
const FAILURE_COOLDOWN_MS = 30 * 60 * 1000;

const DIGIT_REGEX = /[0-9\u0660-\u0669\u06F0-\u06F9]/;

const SAFE_MINIMAL_FALLBACKS: Record<AiDailyMessageSlot, string> = {
  morning: "صباح الخير، ملخص مصاريفك وميزانيتك اليومية جاهز في Financy.",
  afternoon: "متابعة سريعة لمصاريفك النهاردة جاهزة في Financy وقت ما تحب.",
  evening: "ملخص يومك المالي جاهز في Financy لو حابب تراجع قبل النوم.",
};

const AI_DAILY_SYSTEM_PROMPT = `You are Financy's personal finance companion for an Egyptian user.
You receive a pre-computed, 100% accurate JSON summary from local SQLite (secret wallets are already excluded).

Generate exactly 3 short, warm, helpful, varied messages in natural Egyptian Arabic (العامية المصرية الطبيعية، زي صاحبك المستشار المالي، بدون أي لوم أو تأنيب) spaced across the day:
- "morning": encouraging start-of-day pacing or upcoming payment awareness.
- "afternoon": midday pulse or spending habit observation tied to today's/cycle data.
- "evening": calm end-of-day recap, cash check-in, or smart tip for tomorrow.

STRICT RULES:
1. NEVER invent, guess, or calculate numbers not present in the JSON snapshot. Cite ONLY numbers directly in the snapshot.
2. Write currency in Arabic as "جنيه" when currency is EGP (never "£" or "GBP").
3. NO emojis anywhere in title, body, minimalBody, or sourceLabel.
4. Keep "title" concise (3-6 Arabic words, max 48 chars).
5. Keep "body" crisp and practical (1-2 short Arabic sentences, max 160 chars).
6. "minimalBody" MUST be a privacy-safe Arabic version for the lock screen with ZERO numbers, ZERO digits (no 0-9 or ٠-٩), and ZERO amounts (max 135 chars).
7. "sourceLabel" is a short factual Arabic note (e.g. "بناءً على بياناتك المحلية اليوم").
8. Respond ONLY with valid raw JSON (no markdown fences) matching this exact schema:
{
  "messages": [
    {
      "slot": "morning",
      "title": "...",
      "body": "...",
      "minimalBody": "...",
      "sourceLabel": "..."
    },
    {
      "slot": "afternoon",
      "title": "...",
      "body": "...",
      "minimalBody": "...",
      "sourceLabel": "..."
    },
    {
      "slot": "evening",
      "title": "...",
      "body": "...",
      "minimalBody": "...",
      "sourceLabel": "..."
    }
  ]
}`;

function getLocalDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function getCurrentAiMessageSlot(now: Date = new Date()): AiDailyMessageSlot {
  const hour = now.getHours();
  if (hour < 13) return "morning";
  if (hour < 19) return "afternoon";
  return "evening";
}

function stripEmojisAndTrim(raw: unknown, maxLen: number): string {
  const text = String(raw ?? "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\uFE0F/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, maxLen).trim();
}

function ensurePrivacySafeMinimalBody(raw: unknown, slot: AiDailyMessageSlot): string {
  const cleaned = stripEmojisAndTrim(raw, 135);
  if (!cleaned || DIGIT_REGEX.test(cleaned)) {
    return SAFE_MINIMAL_FALLBACKS[slot];
  }
  return cleaned;
}

export async function dismissAiSlotForToday(
  slot: AiDailyMessageSlot,
  now: Date = new Date(),
): Promise<void> {
  const dateKey = getLocalDateKey(now);
  try {
    const raw = await AsyncStorage.getItem(AI_DAILY_DISMISSED_SLOTS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const existing: string[] =
      parsed?.dateKey === dateKey && Array.isArray(parsed?.slots)
        ? parsed.slots
        : [];
    const next = Array.from(new Set([...existing, slot]));
    await AsyncStorage.setItem(
      AI_DAILY_DISMISSED_SLOTS_KEY,
      JSON.stringify({ dateKey, slots: next }),
    );
  } catch {
    // Non-fatal
  }
}

export async function isAiSlotDismissedToday(
  slot: AiDailyMessageSlot,
  now: Date = new Date(),
): Promise<boolean> {
  const dateKey = getLocalDateKey(now);
  try {
    const raw = await AsyncStorage.getItem(AI_DAILY_DISMISSED_SLOTS_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return (
      parsed?.dateKey === dateKey &&
      Array.isArray(parsed?.slots) &&
      parsed.slots.includes(slot)
    );
  } catch {
    return false;
  }
}

export async function clearDismissedAiSlots(): Promise<void> {
  await AsyncStorage.removeItem(AI_DAILY_DISMISSED_SLOTS_KEY).catch(() => {});
}

export async function clearCachedDailyAiMessages(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(AI_DAILY_MESSAGES_CACHE_KEY).catch(() => {}),
    AsyncStorage.removeItem(AI_DAILY_DISMISSED_SLOTS_KEY).catch(() => {}),
    AsyncStorage.removeItem(AI_DAILY_FAILURE_COOLDOWN_KEY).catch(() => {}),
  ]);
}

async function buildDailyAiSnapshot(now: Date): Promise<Record<string, any> | null> {
  try {
    await DatabaseManager.getInstance().init();
    const database = DatabaseManager.getInstance().getDatabase();
    const [settings, wallets, budgets, categories] = await Promise.all([
      db.settings.getSettings().catch(() => null),
      db.wallets.getAllWallets({ includeArchived: true }),
      db.budgets.getAllBudgets(),
      db.categories.getAllCategories(),
    ]);

    const currency = (settings?.currency || "EGP").toUpperCase();
    const billingStartDay = settings?.billingPeriodStartDay ?? 1;
    const range = getDateRangeForBillingPeriod(billingStartDay, now);
    const prevRange = getDateRangeForBillingPeriod(billingStartDay, subDays(range.start, 1));
    const activeBudgets = budgets.filter((b) => b && !b.deleted);

    const agg = await db.transactions.getDashboardAggregates({
      startIso: range.start.toISOString(),
      endIso: range.end.toISOString(),
      prevStartIso: prevRange.start.toISOString(),
      prevEndIso: prevRange.end.toISOString(),
      todayStartIso: startOfDay(now).toISOString(),
      todayEndIso: endOfDay(now).toISOString(),
      wallets,
      budgets: activeBudgets.map((b) => ({
        id: b.id,
        categoryId: b.categoryId,
        deleted: b.deleted,
      })),
    });

    const daysElapsed = Math.max(
      1,
      Math.ceil((now.getTime() - range.start.getTime()) / 86_400_000),
    );
    const daysLeft = Math.max(
      1,
      Math.ceil((range.end.getTime() - now.getTime()) / 86_400_000),
    );
    const totalBudget = sumMoney(activeBudgets, (b) => b.amount);
    const safe = calculateSafeToSpend({
      totalBudget,
      budgetedExpenses: agg.budgetedExpenses,
      netBalance: agg.balance,
      daysLeftInPeriod: daysLeft,
    });

    const cashWallet = findPrimaryCashWallet(wallets);
    const cashBalance = cashWallet
      ? normalizeMoney(agg.walletBalances[cashWallet.id] ?? 0)
      : 0;

    const topCatEntry = agg.topCategoryIds[0];
    const topCategoryName = topCatEntry
      ? categories.find((c) => c.id === topCatEntry.categoryId)?.name || null
      : null;

    const budgetsNearLimit = activeBudgets
      .filter((b) => b.amount > 0)
      .map((b) => {
        const spent = normalizeMoney(agg.budgetSpentById[b.id] || 0);
        const pctUsed = Math.round((spent / b.amount) * 100);
        return {
          name: b.name,
          spent,
          limit: normalizeMoney(b.amount),
          remaining: Math.max(0, subtractMoney(b.amount, spent)),
          pctUsed,
        };
      })
      .filter((b) => b.pctUsed >= 70)
      .sort((a, b) => b.pctUsed - a.pctUsed)
      .slice(0, 2);

    const todayKey = getLocalDateKey(now);
    const horizonKey = getLocalDateKey(addDays(now, 3));
    const dueRow = (await database.getFirstAsync(
      `SELECT name, current_balance, minimum_payment, due_date
       FROM debts
       WHERE COALESCE(deleted, 0) = 0
         AND COALESCE(debt_type, 'i_owe') = 'i_owe'
         AND current_balance > 0
         AND due_date IS NOT NULL AND due_date != ''
         AND substr(due_date, 1, 10) >= ? AND substr(due_date, 1, 10) <= ?
       ORDER BY due_date ASC
       LIMIT 1`,
      [todayKey, horizonKey],
    )) as {
      name: string;
      current_balance: number;
      minimum_payment: number | null;
      due_date: string;
    } | null;

    return {
      date: todayKey,
      currency,
      todayExpenses: Math.round(agg.todayExpenses),
      cycleExpenses: Math.round(agg.totalExpenses),
      previousCycleExpenses: Math.round(agg.prevExpenses),
      cycleIncome: Math.round(agg.totalIncome),
      netBalance: Math.round(agg.balance),
      cashWalletBalance: Math.round(cashBalance),
      totalBudget: Math.round(totalBudget),
      remainingBudget: Math.round(safe.remainingBudget),
      dailySafeToSpend: Math.round(safe.dailySafeToSpend),
      daysElapsedInCycle: daysElapsed,
      daysLeftInCycle: daysLeft,
      topCategoryName,
      budgetsNearLimit,
      upcomingPayment: dueRow
        ? {
            name: dueRow.name,
            amount: Math.round(normalizeMoney(dueRow.minimum_payment || dueRow.current_balance)),
            dueDate: String(dueRow.due_date).slice(0, 10),
          }
        : null,
    };
  } catch {
    return null;
  }
}

function parseAiDailyBundle(rawJson: string, dateKey: string, nowMs: number): DailyAiMessageBundle | null {
  try {
    const parsed = JSON.parse(rawJson);
    const list = Array.isArray(parsed?.messages) ? parsed.messages : [];
    const bySlot: Partial<Record<AiDailyMessageSlot, AiDailyMessage>> = {};

    for (const item of list) {
      const slot = item?.slot as AiDailyMessageSlot;
      if (slot !== "morning" && slot !== "afternoon" && slot !== "evening") {
        continue;
      }
      const title = stripEmojisAndTrim(item?.title, 48);
      const body = stripEmojisAndTrim(item?.body, 160);
      if (!title || !body) continue;
      bySlot[slot] = {
        slot,
        title,
        body,
        minimalBody: ensurePrivacySafeMinimalBody(item?.minimalBody, slot),
        sourceLabel:
          stripEmojisAndTrim(item?.sourceLabel, 80) ||
          "بناءً على بياناتك المحلية اليوم",
      };
    }

    if (!bySlot.morning || !bySlot.afternoon || !bySlot.evening) {
      return null;
    }

    return {
      dateKey,
      generatedAt: nowMs,
      messages: {
        morning: bySlot.morning,
        afternoon: bySlot.afternoon,
        evening: bySlot.evening,
      },
    };
  } catch {
    return null;
  }
}

let inFlightGeneration: Promise<DailyAiMessageBundle | null> | null = null;

/**
 * Generates (at most once per day) and caches 3 spaced Egyptian Arabic AI messages
 * backed strictly by local SQLite aggregates (secret wallets excluded).
 * Never throws; returns null when disabled, offline, unconfigured, or rate-limited.
 */
export async function getOrGenerateDailyAiMessages(
  now: Date = new Date(),
  options?: {
    force?: boolean;
    generator?: (systemPrompt: string, userPrompt: string) => Promise<string>;
  },
): Promise<DailyAiMessageBundle | null> {
  const settings = await loadSmartNudgeSettings().catch(() => null);
  if (settings && settings.aiMessagesEnabled === false) {
    return null;
  }

  const dateKey = getLocalDateKey(now);
  const nowMs = now.getTime();

  if (!options?.force) {
    try {
      const cachedRaw = await AsyncStorage.getItem(AI_DAILY_MESSAGES_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as DailyAiMessageBundle;
        if (
          cached?.dateKey === dateKey &&
          cached?.messages?.morning &&
          cached?.messages?.afternoon &&
          cached?.messages?.evening
        ) {
          return cached;
        }
      }
    } catch {
      // Ignore malformed cache
    }

    if (!options?.generator) {
      const failTsRaw = await AsyncStorage.getItem(AI_DAILY_FAILURE_COOLDOWN_KEY).catch(() => null);
      const failTs = failTsRaw ? Number(failTsRaw) : 0;
      if (failTs > 0 && nowMs - failTs < FAILURE_COOLDOWN_MS) {
        return null;
      }
    }
  }

  if (inFlightGeneration && !options?.generator) {
    return inFlightGeneration;
  }

  const run = async (): Promise<DailyAiMessageBundle | null> => {
    try {
      if (!options?.generator) {
        const [online, aiStatus] = await Promise.all([
          isOnline().catch(() => false),
          getAIConfigStatus().catch(() => ({ hasCustomKey: false, hasHostedKey: false })),
        ]);
        if (!online || (!aiStatus.hasCustomKey && !aiStatus.hasHostedKey)) {
          return null;
        }
      }

      const snapshot = await buildDailyAiSnapshot(now);
      if (!snapshot) return null;

      const userPrompt = `Local SQLite financial summary (secret wallets excluded):\n${JSON.stringify(snapshot)}`;
      const rawResponse = options?.generator
        ? await options.generator(AI_DAILY_SYSTEM_PROMPT, userPrompt)
        : await generateStructuredAIResponse(AI_DAILY_SYSTEM_PROMPT, userPrompt, {
            preferredModels: [...HIGH_QUOTA_BACKGROUND_MODELS],
          });

      const bundle = parseAiDailyBundle(rawResponse, dateKey, nowMs);
      if (!bundle) {
        if (!options?.generator) {
          await AsyncStorage.setItem(AI_DAILY_FAILURE_COOLDOWN_KEY, String(nowMs)).catch(() => {});
        }
        return null;
      }

      await AsyncStorage.setItem(AI_DAILY_MESSAGES_CACHE_KEY, JSON.stringify(bundle)).catch(() => {});
      await AsyncStorage.removeItem(AI_DAILY_FAILURE_COOLDOWN_KEY).catch(() => {});
      return bundle;
    } catch {
      if (!options?.generator) {
        await AsyncStorage.setItem(AI_DAILY_FAILURE_COOLDOWN_KEY, String(nowMs)).catch(() => {});
      }
      return null;
    }
  };

  if (options?.generator) {
    return run();
  }

  inFlightGeneration = run().finally(() => {
    inFlightGeneration = null;
  });
  return inFlightGeneration;
}

/**
 * Returns the Arabic AI insight for the current time-of-day slot on the Home screen,
 * respecting permanent `ai_daily_brief` dismissal and per-slot today dismissal.
 */
export async function getHomeAiInsightForNow(
  now: Date = new Date(),
  options?: {
    force?: boolean;
    generator?: (systemPrompt: string, userPrompt: string) => Promise<string>;
  },
): Promise<ProactiveInsight | null> {
  const slot = getCurrentAiMessageSlot(now);
  const [dismissed, slotDismissed] = await Promise.all([
    getDismissedInsightTypes().catch(() => new Set<string>()),
    isAiSlotDismissedToday(slot, now),
  ]);
  if (dismissed.has("ai_daily_brief") || slotDismissed) {
    return null;
  }

  const bundle = await getOrGenerateDailyAiMessages(now, options);
  const msg = bundle?.messages?.[slot];
  if (!msg) return null;

  return {
    type: "ai_daily_brief",
    slot,
    isAiGenerated: true,
    titleAr: msg.title,
    messageAr: msg.body,
    metricValue: 0,
    sourceLabelAr: msg.sourceLabel,
    dateKey: bundle.dateKey,
  };
}

/**
 * Overlays cached Arabic AI daily messages onto generic (non-trigger) today nudges,
 * strictly preserving the daily cap, quiet hours, trigger priority, and lock-screen privacy.
 * Each AI slot (morning / afternoon / evening) is used at most once per day.
 */
export function applyAiMessagesToPlannedNudges(
  planned: PlannedNudge[],
  bundle: DailyAiMessageBundle | null,
  lockScreenDetail: LockScreenDetailLevel,
): PlannedNudge[] {
  if (!bundle || planned.length === 0) return planned;

  const usedSlots = new Set<AiDailyMessageSlot>();
  return planned.map((nudge) => {
    // Trigger nudges (payday, upcoming, cash_gap, silence, high_spend_day, weekly_review)
    // always keep their dedicated data-backed trigger copy.
    if (nudge.trigger) {
      return nudge;
    }

    const slot = getCurrentAiMessageSlot(nudge.scheduledAt);
    if (usedSlots.has(slot)) {
      return nudge;
    }

    const aiMsg = bundle.messages[slot];
    if (!aiMsg) return nudge;

    usedSlots.add(slot);
    return {
      ...nudge,
      templateId: `ai_daily_${slot}_${bundle.dateKey}`,
      title: aiMsg.title,
      body: lockScreenDetail === "minimal" ? aiMsg.minimalBody : aiMsg.body,
    };
  });
}

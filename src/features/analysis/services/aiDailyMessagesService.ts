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
import {
  canUseAiAsync,
  isGuestOrUnauthenticatedUser,
} from "./aiAccessPolicy";
import { authService } from "../../auth/services/authService";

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
  /**
   * Slot whose fresh snapshot produced this bundle. A bundle is only reused
   * (Home card / notification overlay) inside that same slot, so afternoon
   * and evening messages never cite frozen morning numbers. Bundles cached
   * by older builds lack this field and are therefore never shown: they were
   * generated before number validation existed.
   */
  generatedForSlot: AiDailyMessageSlot;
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
1. NEVER invent, guess, or calculate numbers not present in the JSON snapshot. Cite ONLY numbers directly in the snapshot. Always write numbers as digits (Western 0-9 or Arabic-Indic ٠-٩), never spelled out as words.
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

// ── Number validation ────────────────────────────────────────────────────────
// The prompt forbids invented numbers, but a prompt is not a guarantee: every
// digit token in a generated message is checked against the exact snapshot
// that was sent to the AI before the bundle may be cached, shown, or notified.
// Allowed: snapshot values, numbers inside snapshot strings (dates, category /
// budget / payment names), explicit derived differences, percentages derivable
// from snapshot money fields, near dates, and reasonable rounding. Anything
// else marks the slot invalid (regenerate once, then deterministic fallback).

interface ExtractedNumber {
  raw: string;
  value: number;
  decimals: number;
  isPercent: boolean;
}

function normalizeDigitChars(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/\u066B/g, ".") // Arabic decimal separator ٫
    .replace(/\u066C/g, ",") // Arabic thousands separator ٬
    .replace(/\u066A/g, "%"); // Arabic percent sign ٪
}

const NUMBER_TOKEN_REGEX =
  /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?|-?\.\d+/g;
const PERCENT_WORDS_AFTER = /^\s*(?:في\s*المية|في\s*المئة|بالمية|بالمئة)/;
const MULTIPLIER_AFTER = /^\s*(ألف|الف|آلاف|مليون|ملايين)(?![\u0600-\u06FF])/;
// Spelled-out amounts ("خمسة آلاف جنيه", "خمسين في المية") cannot be checked
// against the snapshot, and the prompt requires digits, so treat them as
// unvalidated rather than letting an invented amount through in words.
const SPELLED_AMOUNT_REGEX =
  /(?:واحد|اتنين|اثنين|تلاتة|ثلاثة|أربعة|اربعة|خمسة|ستة|سبعة|ثمانية|تمانية|تسعة|عشرة|عشرين|تلاتين|ثلاثين|أربعين|اربعين|خمسين|ستين|سبعين|ثمانين|تمانين|تسعين|مية|مائة|مئتين|ألف|الف|ألفين|الفين|آلاف|مليون|ملايين)(?:\s+[\u0600-\u06FF]+){0,2}?\s+(?:جنيه|جنيها|جنيهًا|في\s*المية|في\s*المئة|بالمية|بالمئة)/g;

function extractNumbers(text: string): ExtractedNumber[] {
  const normalized = normalizeDigitChars(text);
  const found: ExtractedNumber[] = [];
  for (const match of normalized.matchAll(NUMBER_TOKEN_REGEX)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const after = normalized.slice(start + raw.length);
    let value = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const multiplier = after.match(MULTIPLIER_AFTER);
    if (multiplier) {
      value *= multiplier[1].startsWith("ملي") || multiplier[1] === "ملايين" ? 1_000_000 : 1_000;
    }
    const dotIndex = raw.indexOf(".");
    found.push({
      raw,
      value,
      decimals: dotIndex >= 0 ? raw.length - dotIndex - 1 : 0,
      isPercent:
        after.startsWith("%") ||
        normalized[start - 1] === "%" ||
        PERCENT_WORDS_AFTER.test(after),
    });
  }
  return found;
}

interface AllowedNumbers {
  values: number[];
  percents: number[];
}

function collectAllowedNumbers(snapshot: Record<string, any>): AllowedNumbers {
  const values: number[] = [];
  const percents: number[] = [];

  const walk = (node: unknown, key?: string): void => {
    if (typeof node === "number" && Number.isFinite(node)) {
      values.push(node);
      if (key === "pctUsed") percents.push(node);
    } else if (typeof node === "string") {
      // Dates and names in the snapshot (e.g. "2026-12-10", a budget named
      // "فاتورة 3") may legitimately be quoted back.
      for (const n of extractNumbers(node)) values.push(n.value);
    } else if (Array.isArray(node)) {
      node.forEach((item) => walk(item));
    } else if (node && typeof node === "object") {
      Object.entries(node).forEach(([k, v]) => walk(v, k));
    }
  };
  walk(snapshot);

  const num = (key: string): number | null =>
    typeof snapshot[key] === "number" && Number.isFinite(snapshot[key])
      ? snapshot[key]
      : null;

  // Explicit, semantically meaningful derived differences (e.g. "زاد X عن
  // الدورة اللي فاتت"), not arbitrary pairwise arithmetic.
  const differencePairs: Array<[string, string]> = [
    ["cycleExpenses", "previousCycleExpenses"],
    ["totalBudget", "cycleExpenses"],
    ["cycleIncome", "cycleExpenses"],
    ["netBalance", "cashWalletBalance"],
    ["todayExpenses", "dailySafeToSpend"],
    ["remainingBudget", "todayExpenses"],
  ];
  for (const [aKey, bKey] of differencePairs) {
    const a = num(aKey);
    const b = num(bKey);
    if (a !== null && b !== null) values.push(a - b, Math.abs(a - b));
  }

  // Percentages derivable from snapshot money fields (plus complements).
  const moneyKeys = [
    "todayExpenses",
    "cycleExpenses",
    "previousCycleExpenses",
    "cycleIncome",
    "netBalance",
    "cashWalletBalance",
    "totalBudget",
    "remainingBudget",
    "dailySafeToSpend",
  ];
  const money = moneyKeys
    .map(num)
    .filter((v): v is number => v !== null && v >= 0);
  for (const a of money) {
    for (const b of money) {
      if (b <= 0 || a === b) continue;
      const ratio = (a / b) * 100;
      if (ratio <= 1000) percents.push(ratio);
      if (ratio >= 0 && ratio <= 100) percents.push(100 - ratio);
    }
  }
  if (Array.isArray(snapshot.budgetsNearLimit)) {
    for (const budget of snapshot.budgetsNearLimit) {
      if (budget?.limit > 0) {
        percents.push((budget.spent / budget.limit) * 100);
        percents.push((budget.remaining / budget.limit) * 100);
      }
    }
  }

  // Cycle length and day-of-cycle share.
  const elapsed = num("daysElapsedInCycle");
  const left = num("daysLeftInCycle");
  if (elapsed !== null && left !== null) {
    values.push(elapsed + left);
    if (elapsed + left > 0) {
      percents.push((elapsed / (elapsed + left)) * 100);
      percents.push((left / (elapsed + left)) * 100);
    }
  }

  // Near dates ("بكرة 11 ديسمبر") and days until the upcoming payment.
  const parseDateKey = (raw: unknown): Date | null => {
    if (typeof raw !== "string") return null;
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  const baseDate = parseDateKey(snapshot.date);
  if (baseDate) {
    for (let offset = 0; offset <= 3; offset += 1) {
      const d = addDays(baseDate, offset);
      values.push(d.getDate(), d.getMonth() + 1, d.getFullYear());
    }
    const dueDate = parseDateKey(snapshot.upcomingPayment?.dueDate);
    if (dueDate) {
      values.push(
        Math.round((dueDate.getTime() - baseDate.getTime()) / 86_400_000),
      );
    }
  }

  return { values, percents };
}

function matchesAllowedNumber(
  token: ExtractedNumber,
  allowed: number[],
): boolean {
  const value = Math.abs(token.value);
  // Exact, or the allowed value rounded to the token's decimal places
  // (e.g. derived 89.6% written as 90%, 2700.4 written as 2700).
  const decimalTolerance = 0.5 * 10 ** -token.decimals + 1e-9;
  for (const candidate of allowed) {
    const target = Math.abs(candidate);
    const diff = Math.abs(value - target);
    if (diff <= decimalTolerance) return true;
    // Percentages are commonly rounded to the nearest whole point or so.
    if (token.isPercent && diff <= 1) return true;
    // Coarse "حوالي" rounding of a round number within 5% (2743 -> 2700,
    // 1050 -> 1000). Precise-looking invented values do not qualify.
    if (
      Number.isInteger(value) &&
      value !== 0 &&
      value % 50 === 0 &&
      target > 0 &&
      diff <= 0.05 * target
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the raw number tokens in `text` that cannot be traced to the
 * snapshot sent to the AI. Empty array means every number is validated.
 */
export function findUnvalidatedAiNumbers(
  text: string,
  snapshot: Record<string, any>,
): string[] {
  const allowed = collectAllowedNumbers(snapshot);
  const invalid: string[] = [];
  for (const token of extractNumbers(text)) {
    const pool = token.isPercent ? allowed.percents : allowed.values;
    if (!matchesAllowedNumber(token, pool)) invalid.push(token.raw);
  }
  for (const spelled of text.matchAll(SPELLED_AMOUNT_REGEX)) {
    // "2.7 ألف جنيه" is a digit amount with a multiplier, already validated
    // above; only purely spelled-out amounts are unvalidated.
    const before = text.slice(0, spelled.index).trimEnd();
    if (/[0-9\u0660-\u0669\u06F0-\u06F9]$/.test(before)) continue;
    invalid.push(spelled[0]);
  }
  return invalid;
}

function findInvalidSlots(
  bundle: DailyAiMessageBundle,
  snapshot: Record<string, any>,
): Partial<Record<AiDailyMessageSlot, string[]>> {
  const invalid: Partial<Record<AiDailyMessageSlot, string[]>> = {};
  (Object.keys(bundle.messages) as AiDailyMessageSlot[]).forEach((slot) => {
    const msg = bundle.messages[slot];
    // minimalBody is already forced digit-free by the sanitizer.
    const bad = findUnvalidatedAiNumbers(
      `${msg.title} ${msg.body} ${msg.sourceLabel}`,
      snapshot,
    );
    if (bad.length > 0) invalid[slot] = bad;
  });
  return invalid;
}

/**
 * Deterministic per-slot fallback built only from snapshot numbers, used when
 * the AI still states unvalidated numbers after one regeneration. The user
 * always gets a message whose numbers are real.
 */
function buildFallbackMessage(
  slot: AiDailyMessageSlot,
  snapshot: Record<string, any>,
): AiDailyMessage {
  const currencyLabel =
    String(snapshot.currency || "EGP").toUpperCase() === "EGP"
      ? "جنيه"
      : String(snapshot.currency);
  const amount = (key: string): number =>
    Math.round(typeof snapshot[key] === "number" ? snapshot[key] : 0);
  const daysLeft = amount("daysLeftInCycle");
  const daysLeftText =
    daysLeft === 1 ? "يوم واحد" : `${daysLeft} يوم`;

  const bodies: Record<AiDailyMessageSlot, string> = {
    morning:
      amount("dailySafeToSpend") > 0
        ? `تقدر تصرف لحد ${amount("dailySafeToSpend")} ${currencyLabel} النهاردة بأمان، وفاضل ${daysLeftText} في الدورة الحالية.`
        : `مصاريف الدورة الحالية وصلت ${amount("cycleExpenses")} ${currencyLabel}، وفاضل ${daysLeftText} فيها.`,
    afternoon: `مصاريفك النهاردة ${amount("todayExpenses")} ${currencyLabel}، وإجمالي مصاريف الدورة ${amount("cycleExpenses")} ${currencyLabel} لحد دلوقتي.`,
    evening: `مصاريفك النهاردة ${amount("todayExpenses")} ${currencyLabel}، ورصيد الكاش الحالي ${amount("cashWalletBalance")} ${currencyLabel}.`,
  };
  const titles: Record<AiDailyMessageSlot, string> = {
    morning: "صباح الخير على ميزانيتك",
    afternoon: "نظرة سريعة على اليوم",
    evening: "ملخص آخر اليوم",
  };

  return {
    slot,
    title: titles[slot],
    body: bodies[slot].slice(0, 160),
    minimalBody: SAFE_MINIMAL_FALLBACKS[slot],
    sourceLabel: "بناءً على بياناتك المحلية اليوم",
  };
}

function replaceInvalidSlotsWithFallback(
  bundle: DailyAiMessageBundle,
  snapshot: Record<string, any>,
): DailyAiMessageBundle {
  const invalid = findInvalidSlots(bundle, snapshot);
  const messages = { ...bundle.messages };
  (Object.keys(invalid) as AiDailyMessageSlot[]).forEach((slot) => {
    messages[slot] = buildFallbackMessage(slot, snapshot);
  });
  return { ...bundle, messages };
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

function parseAiDailyBundle(
  rawJson: string,
  dateKey: string,
  nowMs: number,
  generatedForSlot: AiDailyMessageSlot,
): DailyAiMessageBundle | null {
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
      generatedForSlot,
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
 * Generates and caches 3 spaced Egyptian Arabic AI messages backed strictly
 * by local SQLite aggregates (secret wallets excluded). The cache is fresh
 * only for the slot it was generated in: entering a new slot regenerates
 * from a fresh snapshot instead of showing numbers frozen earlier today.
 * Every number is validated against that snapshot before caching; slots the
 * AI still gets wrong after one regeneration are replaced with a
 * deterministic template using real numbers, so an unvalidated number is
 * never cached, shown, or notified.
 * Never throws; returns null when disabled, offline, unconfigured, or rate-limited.
 */
export async function getOrGenerateDailyAiMessages(
  now: Date = new Date(),
  options?: {
    force?: boolean;
    generator?: (systemPrompt: string, userPrompt: string) => Promise<string>;
  },
): Promise<DailyAiMessageBundle | null> {
  // Single AI access gate: guests must never generate or receive AI daily messages.
  const currentUser = await authService.getCurrentAuthenticatedUser().catch(() => null);
  if (currentUser && isGuestOrUnauthenticatedUser(currentUser)) {
    return null;
  }
  if (!options?.generator) {
    const allowed = await canUseAiAsync().catch(() => false);
    if (!allowed) {
      return null;
    }
  }

  const settings = await loadSmartNudgeSettings().catch(() => null);
  if (settings && settings.aiMessagesEnabled === false) {
    return null;
  }

  const dateKey = getLocalDateKey(now);
  const nowMs = now.getTime();
  const currentSlot = getCurrentAiMessageSlot(now);

  if (!options?.force) {
    try {
      const cachedRaw = await AsyncStorage.getItem(AI_DAILY_MESSAGES_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as DailyAiMessageBundle;
        if (
          cached?.dateKey === dateKey &&
          // Same slot only: a bundle generated this morning must not serve
          // afternoon/evening with stale numbers. Pre-validation caches
          // have no generatedForSlot and are likewise never shown.
          cached?.generatedForSlot === currentSlot &&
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
      const generate = (prompt: string): Promise<string> =>
        options?.generator
          ? options.generator(AI_DAILY_SYSTEM_PROMPT, prompt)
          : generateStructuredAIResponse(AI_DAILY_SYSTEM_PROMPT, prompt, {
              preferredModels: [...HIGH_QUOTA_BACKGROUND_MODELS],
            });

      const firstBundle = parseAiDailyBundle(
        await generate(userPrompt),
        dateKey,
        nowMs,
        currentSlot,
      );
      if (!firstBundle) {
        if (!options?.generator) {
          await AsyncStorage.setItem(AI_DAILY_FAILURE_COOLDOWN_KEY, String(nowMs)).catch(() => {});
        }
        return null;
      }

      let bundle = firstBundle;
      const invalidSlots = findInvalidSlots(firstBundle, snapshot);
      if (Object.keys(invalidSlots).length > 0) {
        // One regeneration naming the offending numbers; whatever is still
        // unvalidated afterwards is replaced per-slot with the deterministic
        // fallback. Only the resulting validated bundle is cached/shown.
        const correction =
          `\n\nYour previous reply stated numbers that are NOT in the snapshot: ` +
          Object.entries(invalidSlots)
            .map(([slot, bad]) => `${slot}: ${(bad ?? []).join(", ")}`)
            .join("; ") +
          `. Regenerate all 3 messages citing ONLY numbers present in the snapshot above, ` +
          `or no numbers at all. Never spell amounts out as words.`;
        try {
          const retryBundle = parseAiDailyBundle(
            await generate(userPrompt + correction),
            dateKey,
            nowMs,
            currentSlot,
          );
          if (retryBundle) bundle = retryBundle;
        } catch {
          // Keep the first bundle; its invalid slots fall back below.
        }
        bundle = replaceInvalidSlotsWithFallback(bundle, snapshot);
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
  const currentUser = await authService.getCurrentAuthenticatedUser().catch(() => null);
  if (currentUser && isGuestOrUnauthenticatedUser(currentUser)) {
    return null;
  }
  if (!options?.generator) {
    const allowed = await canUseAiAsync().catch(() => false);
    if (!allowed) {
      return null;
    }
  }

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
 * Only the slot the bundle was generated for is overlaid: scheduling an
 * evening notification in the morning with morning numbers would notify
 * stale amounts, so later slots keep their generic copy until planning runs
 * again in that slot with a fresh bundle.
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
    if (slot !== bundle.generatedForSlot || usedSlots.has(slot)) {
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

/**
 * SMS Parser Service — Android Bank Transaction Auto-Detection
 *
 * Parses Egyptian bank SMS strings (CIB, NBE, Banque Misr, QNB, etc.)
 * into structured ParsedTransaction objects.
 *
 * Patterns handled (from real bank messages):
 *  EXPENSE — card debit:    تم خصم X EGP من بطاقة... عند MERCHANT يوم...
 *  EXPENSE — prepaid debit: تم خصم X EGP من بطاقة المدفوعة مقدما... عند MERCHANT
 *  EXPENSE — instant pay:   تم خصم مبلغ X جم لحظيا... من حسابكم... عند MERCHANT
 *  EXPENSE — outgoing xfer: تم تنفيذ تحويل لحظي من حسابكم/بطاقتكم... بمبلغ X جم إلى NAME
 *  INCOME  — incoming xfer: تم إضافة تحويل لحظي لحسابكم... بمبلغ X جم من NAME
 */

import { ParsedTransaction, TransactionType, Budget, WalletAccount } from "../../../shared/types";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { getActiveCurrency, parseLocaleMoneyNumber } from "../../../shared/utils";
import {
  SmsDetectorConfig,
  getCachedConfig,
  DEFAULT_SMS_CONFIG,
} from "./smsConfigService";

export const KNOWN_BANK_SENDERS = DEFAULT_SMS_CONFIG.bankSenders;

export function isBankSender(sender: string, config?: SmsDetectorConfig): boolean {
  if (!sender) return false;
  const activeConfig = config || getCachedConfig();
  const cleanSender = sender.replace(/[^A-Za-z0-9]/g, "").toUpperCase();

  return activeConfig.bankSenders.some((bank) => {
    const cleanBank = bank.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (!cleanBank) return false;
    return (
      cleanSender.includes(cleanBank) ||
      (cleanSender.length >= 3 && cleanBank.includes(cleanSender))
    );
  });
}

/**
 * Checks if an SMS contains ATM cash withdrawal indicators regardless of ignoreAtmWithdrawals policy.
 */
export function hasAtmWithdrawalKeywords(text: string, config?: SmsDetectorConfig): boolean {
  if (!text) return false;
  const activeConfig = config || getCachedConfig();

  const lowerText = text.toLowerCase();
  for (const kw of activeConfig.atmKeywords) {
    if (!kw) continue;
    const cleanKw = kw.trim();
    if (!cleanKw) continue;
    // Special handling for "ATM" so it matches "ATM", "ATM186", "ATM-123" but not "ATMOSPHERE"
    if (cleanKw.toUpperCase() === "ATM") {
      if (/(?:^|[^a-zA-Z])ATM(?:\d+|\b|[-_\s])/i.test(text)) {
        return true;
      }
      continue;
    }
    if (lowerText.includes(cleanKw.toLowerCase())) {
      return true;
    }
  }

  return false;
}

/**
 * Detects if the SMS text represents an ATM cash withdrawal that should be ignored
 * under the legacy ignoreAtmWithdrawals setting.
 */
export function isAtmWithdrawal(text: string, config?: SmsDetectorConfig): boolean {
  if (!text) return false;
  const activeConfig = config || getCachedConfig();

  if (!activeConfig.ignoreAtmWithdrawals) {
    return false;
  }

  return hasAtmWithdrawalKeywords(text, activeConfig);
}

/**
 * Rejects non-transaction bank alerts: OTP codes, declined/failed attempts,
 * marketing promos, and login alerts so Financy never fires bogus notifications.
 */
export function detectNonTransactionReason(text: string): string | null {
  if (!text || !text.trim()) return "Empty message";
  const normalized = text.toLowerCase();

  // 1. OTP / verification / 3DS authentication codes
  if (
    /\b(?:otp|one[\s-]?time[\s-]?pass(?:word|code)?|3d[\s-]?secure|verification\s*code|passcode|pin\s*code)\b/i.test(
      normalized,
    ) ||
    /(?:كود\s*(?:التحقق|التفعيل|الأمان|الامان|سري)|رمز\s*(?:التحقق|التفعيل|الأمان|الامان|سري)|الرقم\s*السري\s*المتغير|لا\s*تشارك(?:ه)?\s*(?:مع|هذا)|do\s*not\s*share)/i.test(
      text,
    )
  ) {
    return "OTP / verification code";
  }

  // 2. Declined / failed / insufficient balance notifications
  if (
    /\b(?:declined|rejected|failed|unsuccessful|insufficient\s*(?:funds|balance)|cannot\s*be\s*completed)\b/i.test(
      normalized,
    ) ||
    /(?:تم\s*رفض|عملية\s*مرفوضة|فشلت\s*العملية|تعذر\s*إتمام|تعذر\s*اتمام|رصيد(?:ك|كم)?\s*غير\s*كاف|عدم\s*كفاية\s*الرصيد|البطاقة\s*موقوفة)/i.test(
      text,
    )
  ) {
    return "Declined or failed transaction";
  }

  // 3. Pending payment / collect requests (e.g. InstaPay Request-to-Pay before user pays!)
  if (
    /\b(?:payment\s*request|collect\s*request|requested\s+(?:egp|\d)|request\s*to\s*pay|pending\s*approval)\b/i.test(
      normalized,
    ) ||
    /(?:طلب\s*(?:دفع|تحويل|سداد)|بانتظار\s*الموافقة|في\s*انتظار\s*الموافقة|يرجى\s*الموافقة)/i.test(
      text,
    )
  ) {
    return "Pending payment request (not yet paid)";
  }

  // 4. Balance-only / pending money-request notices (no money moved yet)
  if (
    /\b(?:available\s+balance\s+is|balance\s+is|pending\s+money\s+request|money\s+request\s+of)\b/i.test(
      normalized,
    ) &&
    !/(?:تم\s*(?:خصم|إضافة|اضافة|إيداع|ايداع|استلام|دفع)|debited|credited|deposited|received|paid\s+\d|purchase\s+of)/i.test(
      text,
    )
  ) {
    return "Balance-only or pending request notice";
  }

  // 5. Promotional / marketing offers (no actual debit/credit occurred)
  const hasCompletedAction =
    /(?:تم\s*(?:خصم|إضافة|اضافة|تنفيذ|سحب|إيداع|ايداع|دفع|شراء|تحويل|استلام)|debited|credited|withdrawn|purchased|received|sent\s+\d|paid\s+\d)/i.test(
      text,
    );
  if (
    !hasCompletedAction &&
    /(?:كاش\s*باك|cashback|احصل\s*على|عرض\s*خاص|خصم\s*يصل|خصم\s*\d+\s*%|\d+\s*%\s*(?:خصم|off)|قسط\s*مشترياتك|استمتع\s*ب|special\s*offer|promo\s*code|apply\s*now|installment\s*plan)/i.test(
      text,
    )
  ) {
    return "Promotional / marketing message";
  }

  return null;
}

function cleanWhitespace(str: string): string {
  return str.replace(/\s+/g, " ").trim();
}

function normalizeDigits(str: string): string {
  return str
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/[٬،]/g, ",");
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extracts explicit bank/InstaPay reference number for deterministic deduplication.
 */
export function extractSmsReference(text: string): string | undefined {
  if (!text) return undefined;
  const normalized = normalizeDigits(text);
  const match = normalized.match(
    /(?:رقم\s*(?:مرجعي|المرجع|العملية|التفويض)|ref(?:erence)?(?:\s*no\.?|\s*#)?|rrn|auth(?:\s*code)?)\s*[:\-]?\s*([A-Za-z0-9\-]{4,24})/i,
  );
  return match?.[1]?.trim();
}

/**
 * Detects the currency code of the transaction amount in an SMS (ignoring balance suffix).
 */
export function extractSmsCurrency(text: string): string {
  if (!text) return "EGP";
  const normalized = normalizeDigits(text).replace(
    /(?:المتاح|الرصيد\s*المتاح|avail(?:able)?\s*bal(?:ance)?)\s*[:\-]?\s*[\d,.\s]+(?:EGP|LE|USD|EUR|GBP|SAR|AED|ج\.?م\.?|جنيه)?/gi,
    "",
  );
  if (/\bUSD\b|\$|دولار/i.test(normalized)) return "USD";
  if (/\bEUR\b|€|يورو/i.test(normalized)) return "EUR";
  if (/\bGBP\b|£|إسترليني|استرليني/i.test(normalized)) return "GBP";
  if (/\bSAR\b|ريال\s*سعودي|ريال/i.test(normalized)) return "SAR";
  if (/\bAED\b|درهم/i.test(normalized)) return "AED";
  return "EGP";
}

// ── Amount extraction ──────────────────────────────────────────────────
function extractSmsAmount(text: string, config?: SmsDetectorConfig): number | undefined {
  const activeConfig = config || getCachedConfig();
  const normalizedText = normalizeDigits(text);
  const currencyPattern =
    activeConfig.currencyKeywords.length > 0
      ? activeConfig.currencyKeywords.map(escapeRegex).join("|")
      : "EGP|LE|جم|جنيه|USD|EUR|GBP|SAR|AED";

  // Strip the available-balance suffix (المتاح...) before parsing
  // so we never accidentally grab the post-transaction balance (supports both
  // suffix currency `14,500 EGP` and prefix currency `Avail Bal: EGP 14,500.00`).
  const balanceRegex = new RegExp(
    `(?:المتاح|الرصيد\\s*المتاح|avail(?:able)?\\s*bal(?:ance)?)\\s*[:\\-]?\\s*(?:(?:${currencyPattern}|ج\\.?م\\.?|\\$|€|£)\\s*)?[\\d,.]+\\s*(?:${currencyPattern}|ج\\.?م\\.?)?`,
    "gi",
  );
  const stripped = normalizedText.replace(balanceRegex, "");

  const numCapture = "([\\d.,]+)";
  const amountPatterns = [
    // "بمبلغ 7400.00 جم" or "بمبلغ 12,50 EGP" — most explicit, try first
    new RegExp(`بمبلغ\\s*${numCapture}\\s*(?:${currencyPattern}|ج\\.?م\\.?)?`, "i"),
    // "تم خصم 4000 EGP" or "تم خصم مبلغ 468,30 جم" or "تم إضافة مبلغ 1500 جم"
    new RegExp(`(?:تم\\s+خصم|خصم|تم\\s+إضافة|تم\\s+اضافة|تم\\s+إيداع|تم\\s+ايداع|تم\\s+استلام|تم\\s+تحويل|تم\\s+دفع|إيداع|ايداع)\\s+(?:مبلغ\\s+)?${numCapture}\\s*(?:${currencyPattern}|ج\\.?م\\.?)?`, "i"),
    // English: "Purchase of EGP 450.00" / "Amount: 450,50 EGP"
    new RegExp(`(?:Purchase|Withdrawal|Payment|Transfer|Deposit|Credited|Debited|Received|Sent|Paid|Amount|${currencyPattern})\\s*(?:of|is|was|:)?\\s*(?:${currencyPattern}|\\$|€|£)?\\s*${numCapture}`, "i"),
    // Currency prefix: "EGP 450.50" / "$12,50"
    new RegExp(`(?:${currencyPattern}|\\$|€|£)\\s*${numCapture}`, "i"),
    // Currency suffix: "450,50 EGP" / "450 ج.م"
    new RegExp(`${numCapture}\\s*(?:${currencyPattern}|ج\\.?م\\.?)`, "i"),
  ];

  for (const regex of amountPatterns) {
    const match = stripped.match(regex);
    if (match && match[1]) {
      const num = parseLocaleMoneyNumber(match[1]);
      if (num !== undefined && num > 0) return num;
    }
  }
  return undefined;
}

function containsKeyword(lowerText: string, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return false;
  // Short single-word keywords (like "وارد") should match on word/whitespace boundaries
  // so they don't falsely match substrings like "موارد"
  if (!kw.includes(" ") && kw.length <= 4) {
    const escaped = escapeRegex(kw);
    const boundaryRegex = new RegExp(`(?:^|[\\s.,:;()\\-/])${escaped}(?:$|[\\s.,:;()\\-/])`, "i");
    return boundaryRegex.test(lowerText);
  }
  return lowerText.includes(kw);
}

// ── Transaction Type extraction ─────────────────────────────────────────
function extractSmsType(text: string, config?: SmsDetectorConfig): TransactionType {
  const activeConfig = config || getCachedConfig();
  const lowerText = text.toLowerCase();

  // Check multi-word configured phrases first (more specific), then single-word configured keywords
  const incomePhrases = activeConfig.incomeKeywords.filter((k) => k.trim().includes(" "));
  const expensePhrases = activeConfig.expenseKeywords.filter((k) => k.trim().includes(" "));
  const incomeWords = activeConfig.incomeKeywords.filter((k) => !k.trim().includes(" "));
  const expenseWords = activeConfig.expenseKeywords.filter((k) => !k.trim().includes(" "));

  for (const kw of incomePhrases) {
    if (containsKeyword(lowerText, kw)) return "income";
  }
  for (const kw of expensePhrases) {
    if (containsKeyword(lowerText, kw)) return "expense";
  }
  for (const kw of incomeWords) {
    if (containsKeyword(lowerText, kw)) return "income";
  }
  for (const kw of expenseWords) {
    if (containsKeyword(lowerText, kw)) return "expense";
  }

  return "expense";
}

// ── Time & Date extraction ──────────────────────────────────────────────
function extractSmsTime(text: string): { hours: number; minutes: number; seconds: number } | null {
  const normalizedText = normalizeDigits(text);
  const timeMatch = normalizedText.match(
    /(?:الساعة|at|time)?\s*([0-2]?\d):([0-5]\d)(?::([0-5]\d))?\s*(am|pm|صباحا|مساء|ص|م)?/i
  );
  if (timeMatch) {
    let hours = parseInt(timeMatch[1], 10);
    const minutes = parseInt(timeMatch[2], 10);
    const seconds = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0;
    const period = timeMatch[4]?.toLowerCase();
    if ((period === "pm" || period === "م" || period === "مساء") && hours < 12) hours += 12;
    if ((period === "am" || period === "ص" || period === "صباحا") && hours === 12) hours = 0;
    if (hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60) {
      return { hours, minutes, seconds };
    }
  }
  return null;
}

function extractSmsDate(text: string, referenceDate: Date = new Date()): Date {
  const normalizedText = normalizeDigits(text);
  const time = extractSmsTime(text);
  const applyTime = (d: Date): Date => {
    if (time) {
      d.setHours(time.hours, time.minutes, time.seconds, 0);
    } else {
      d.setHours(
        referenceDate.getHours(),
        referenceDate.getMinutes(),
        referenceDate.getSeconds(),
        referenceDate.getMilliseconds()
      );
    }
    return d;
  };

  // 3-part full date: "يوم 03/09/26" (DD/MM/YY) or "بتاريخ 07/08/2026"
  // Handles with or without space: "يوم 03/09/26" or "يوم03/09/26"
  const fullDateMatch = normalizedText.match(
    /(?:يوم|في|بتاريخ|on|date)\s*([0-3]?\d)[/\-]([0-1]?\d)[/\-](\d{2,4})/i
  );
  if (fullDateMatch) {
    const day = parseInt(fullDateMatch[1], 10);
    const month = parseInt(fullDateMatch[2], 10) - 1;
    let year = parseInt(fullDateMatch[3], 10);
    if (year < 100) year += 2000;
    const d = new Date(year, month, day);
    if (!isNaN(d.getTime())) return applyTime(d);
  }

  // 2-part short date without year: "يوم 09-03" (MM-DD) or "يوم 25/06" (DD/MM)
  const shortDateMatch = normalizedText.match(
    /(?:يوم|في|بتاريخ|on|date)\s*([0-3]?\d)[/\-]([0-3]?\d)(?!\d)/i
  );
  if (shortDateMatch) {
    const first = parseInt(shortDateMatch[1], 10);
    const second = parseInt(shortDateMatch[2], 10);
    // If first > 12 it is unambiguously DD/MM; otherwise keep NBE MM-DD default when second > 12 or hyphenated
    let month: number;
    let day: number;
    if (first > 12 && second <= 12) {
      day = first;
      month = second - 1;
    } else if (second > 12 && first <= 12) {
      month = first - 1;
      day = second;
    } else if (shortDateMatch[0].includes("/")) {
      day = first;
      month = second - 1;
    } else {
      month = first - 1;
      day = second;
    }
    const year = referenceDate.getFullYear();
    const d = new Date(year, month, day);
    if (!isNaN(d.getTime()) && d.getMonth() === month && d.getDate() === day) {
      return applyTime(d);
    }
  }

  return applyTime(new Date(referenceDate.getTime()));
}

// ── Merchant / Description extraction ───────────────────────────────────
function extractSmsMerchant(text: string, type: TransactionType): string {
  // For INCOME — extract sender name after "من"
  // Pattern: "بمبلغ X جم من NAME رقم مرجعي" OR InstaPay "تم استلام X جم من NAME"
  if (type === "income") {
    const incomeMatch = text.match(
      /(?:(?:بمبلغ|مبلغ)?\s*[\d.,]+\s*(?:جم|جنيه|EGP|LE)?\s+(?:عبر\s+إنستاباي\s+|عبر\s+انستاباي\s+)?)من\s+([^\d\n]+?)(?:\s+رقم\s+مرجعي|\s+يوم|\s+عبر|$)/i
    );
    if (incomeMatch && incomeMatch[1]) {
      const name = cleanWhitespace(incomeMatch[1]);
      if (name && !name.includes("حساب") && !name.includes("بطاق")) {
        return `من: ${name}`;
      }
    }
    const enIncomeMatch = text.match(
      /\bfrom\s+([A-Za-z0-9@._\-\s]+?)(?:\s+(?:via|on|in|date|ref|avail|\d{2}[/-])|\.|$)/i
    );
    if (enIncomeMatch && enIncomeMatch[1]) {
      const name = cleanWhitespace(enIncomeMatch[1]);
      if (name.length > 1 && !name.toLowerCase().includes("account")) {
        return `من: ${name}`;
      }
    }
  }

  // For EXPENSE outgoing transfer — extract recipient after "إلى" or "الى"
  // Pattern: "بمبلغ X جم إلى NAME رقم مرجعي"
  const toMatch = text.match(
    /(?:إلى|الى)\s+([^\d\n]+?)(?:\s+رقم\s+مرجعي|\s+يوم|\s+عبر|$)/i
  );
  if (toMatch && toMatch[1]) {
    const name = cleanWhitespace(toMatch[1].replace(/\*+/g, ""));
    if (name && name.length > 1) return `تحويل إلى: ${name}`;
  }

  // English outgoing InstaPay transfer ("You sent 850 EGP to AHMED ALI via InstaPay")
  const enToMatch = text.match(
    /\b(?:sent|transferred|transfer\s+of)\s+[\d.,]+\s*(?:EGP|LE|USD)?\s+to\s+([A-Za-z0-9@._\-\s]+?)(?:\s+(?:via|on|in|was|ref|date|\d{2}[/-])|\.|$)/i
  );
  if (enToMatch && enToMatch[1]) {
    const name = cleanWhitespace(enToMatch[1]);
    if (name.length > 1 && !name.toLowerCase().includes("account")) {
      return `تحويل إلى: ${name}`;
    }
  }

  // For card purchases / instant pay — extract merchant after "عند"
  // Pattern: "عند MERCHANT يوم" or "عندMERCHANT يوم03/09/26"
  const atMatch = text.match(/عند\s*([^\n]+?)(?:\s+يوم|\s*يوم\d|\s+الساعه|\s+الساعة|\s*$)/i);
  if (atMatch && atMatch[1]) {
    const merchant = cleanWhitespace(atMatch[1]);
    // Skip if it's just whitespace or a bank account reference
    if (merchant && !merchant.includes("حساب") && merchant.length > 1) {
      return merchant;
    }
  }

  // English merchant
  const englishMatch = text.match(
    /(?:at|from|to)\s+([A-Z0-9\s.&_-]+?)(?:\s+(?:on|in|date|avail|\d{2}[/-])|\.|$)/i
  );
  if (englishMatch && englishMatch[1]) {
    const m = cleanWhitespace(englishMatch[1]);
    if (m.length > 1 && !m.toLowerCase().includes("account")) return m;
  }

  // Fallback by keyword
  if (/سحب|withdrawal|atm/i.test(text)) return "ATM Withdrawal";
  if (/شراء|purchase/i.test(text)) return "Card Purchase";
  if (/تحويل|transfer/i.test(text)) return "Bank Transfer";
  if (/انترنت|internet/i.test(text)) return "Internet Bill";

  return "Bank SMS Transaction";
}

// ── Category Matching ───────────────────────────────────────────────────
function matchSmsCategory(
  text: string,
  categories: { id: string; name: string }[] = [],
  defaultCategoryId?: string
): { categoryId: string | undefined; categoryHint: string | undefined } {
  const normalized = text.toLowerCase();

  for (const cat of categories) {
    if (normalized.includes(cat.name.toLowerCase())) {
      return { categoryId: cat.id, categoryHint: cat.name };
    }
  }

  const candidates: { id: string; word: string; name: string }[] = [];
  for (const cat of categories) {
    const words = cat.name.split(/\s+/).filter((w) => w.length > 2);
    for (const w of words) {
      candidates.push({ id: cat.id, word: w.toLowerCase(), name: cat.name });
    }
  }
  candidates.sort((a, b) => b.word.length - a.word.length);

  for (const item of candidates) {
    if (normalized.includes(item.word)) {
      return { categoryId: item.id, categoryHint: item.name };
    }
  }

  return { categoryId: defaultCategoryId, categoryHint: undefined };
}

// ── Offline Entity & Wallet Hint Resolvers ──────────────────────────────

const OFFLINE_ENTITY_MAP: Array<{ pattern: RegExp; entity: string; service: string }> = [
  { pattern: /carrefour|كارفور/i, entity: "كارفور", service: "سوبر ماركت" },
  { pattern: /hyper\s*one|هايبر\s*وان/i, entity: "هايبر وان", service: "سوبر ماركت" },
  { pattern: /kazyon|كازيون/i, entity: "كازيون", service: "سوبر ماركت" },
  { pattern: /spinneys|سبينيس/i, entity: "سبينيس", service: "سوبر ماركت" },
  { pattern: /seoudi|سعودي/i, entity: "سعودي ماركت", service: "سوبر ماركت" },
  { pattern: /\bbim\b|بيم/i, entity: "بيم", service: "سوبر ماركت" },
  { pattern: /talabat|طلبات/i, entity: "طلبات", service: "توصيل أكل" },
  { pattern: /elmenus|المنيوز/i, entity: "المنيوز", service: "توصيل أكل" },
  { pattern: /breadfast|بريدفاست/i, entity: "بريدفاست", service: "بقالة وتوصيل" },
  { pattern: /uber|أوبر|اوبر/i, entity: "أوبر", service: "مواصلات" },
  { pattern: /careem|كريم/i, entity: "كريم", service: "مواصلات" },
  { pattern: /indrive|إن\s*درايف/i, entity: "إن درايف", service: "مواصلات" },
  { pattern: /swvl|سويفل/i, entity: "سويفل", service: "مواصلات" },
  { pattern: /orange|أورنج|اورنج/i, entity: "أورنج", service: "اتصالات وفواتير" },
  { pattern: /vodafone|فودافون/i, entity: "فودافون", service: "اتصالات وفواتير" },
  { pattern: /etisalat|اتصالات|e&/i, entity: "اتصالات", service: "اتصالات وفواتير" },
  { pattern: /\bwe\b|telecom\s*egypt|المصرية\s*للاتصالات/i, entity: "WE المصرية للاتصالات", service: "إنترنت وفواتير" },
  { pattern: /el\s*ezaby|العزبي/i, entity: "صيدلية العزبي", service: "صيدلية وصحة" },
  { pattern: /seif\s*pharm|صيدلية\s*سيف/i, entity: "صيدلية سيف", service: "صيدلية وصحة" },
  { pattern: /vezeeta|فيزيتا/i, entity: "فيزيتا", service: "صحة وكشف طبي" },
  { pattern: /amazon|أمازون|امازون/i, entity: "أمازون", service: "تسوق أونلاين" },
  { pattern: /\bnoon\b|نون/i, entity: "نون", service: "تسوق أونلاين" },
  { pattern: /\bshell\b|شل|\btotal\s*(?:energies|egypt|station|oil)\b|توتال|chillout|تشيل\s*اوت|wataniya|وطنية|\bmobil\b|موبيل/i, entity: "محطة بنزين", service: "بنزين وسيارة" },
  { pattern: /electricity|كهرباء/i, entity: "فاتورة كهرباء", service: "مرافق وفواتير" },
  { pattern: /petrotrade|natgas|غاز/i, entity: "فاتورة غاز", service: "مرافق وفواتير" },
  { pattern: /water|مياه/i, entity: "فاتورة مياه", service: "مرافق وفواتير" },
  { pattern: /fawry|فوري/i, entity: "فوري", service: "دفع فواتير وخدمات" },
  { pattern: /instapay|إنستاباي|انستاباي/i, entity: "إنستاباي", service: "تحويل لحظي" },
  { pattern: /starbucks|ستاربكس|costa|كوستا|cilantro|سيلانترو|dunkin|دانكن|tbs|coffee|كافيه|قهوة/i, entity: "كافيه وقهوة", service: "قهوة ومشروبات" },
  { pattern: /mcdonald|ماكدونالدز|kfc|كنتاكي|pizza|بيتزا|bazooka|بازوكا|buffalo|بافلو|koshary|كشري|gad|جاد|restaurant|مطعم|cafe/i, entity: "مطعم", service: "أكل ومطاعم" },
  { pattern: /metro\s*market|مترو\s*ماركت|fathalla|فتح\s*الله|oscar|أوسكار|ragab|أولاد\s*رجب|gourmet|جورميه|fresh\s*food/i, entity: "سوبر ماركت", service: "سوبر ماركت" },
  { pattern: /didi|ديدي|bolt|بولت|go\s*bus|جو\s*باص|egyptair|مصر\s*للطيران/i, entity: "مواصلات", service: "مواصلات" },
  { pattern: /netflix|نتفليكس|spotify|سبوتيفاي|shahid|شاهد|anghami|أنغامي|apple\.com|google\s*\*|playstation|steam/i, entity: "اشتراك رقمي", service: "ترفيه واشتراكات" },
  { pattern: /zara|زارا|h&m|lc\s*waikiki|defacto|nike|adidas|ikea|إيكيا|b\.?tech|بي\s*تك|2b|رنين|raneen/i, entity: "تسوق", service: "تسوق ومشتريات" },
  { pattern: /hospital|مستشفى|clinic|عيادة|lab|مختبر|البرج|المختبر|al\s*mokhtabar|al\s*borg|pharm|صيدلية/i, entity: "صحة وعلاج", service: "صحة وصيدلية" },
  { pattern: /salary|مرتب|راتب|payroll/i, entity: "مرتب", service: "مرتب ودخل" },
];

export function recognizeOfflineEntity(text: string): { entityName?: string; serviceType?: string } {
  if (!text) return {};
  for (const item of OFFLINE_ENTITY_MAP) {
    if (item.pattern.test(text)) {
      return { entityName: item.entity, serviceType: item.service };
    }
  }
  return {};
}

export function resolveSmsWallets(
  sender: string,
  text: string,
  wallets: WalletAccount[] = [],
): { sourceWalletId?: string; cashWalletId?: string } {
  const activeWallets = wallets.filter((w) => w && !w.deleted && !w.archived && !w.isSecret);
  if (activeWallets.length === 0) return {};

  const cashWallet =
    activeWallets.find((w) => w.type === "cash") ||
    activeWallets.find((w) => w.id === "default_cash");

  const combined = `${sender} ${text}`.toLowerCase();

  // Prefer explicit card / wallet name hints in SMS
  const findByTokens = (tokens: string[]) =>
    activeWallets.find((w) => {
      const name = w.name.toLowerCase();
      return tokens.some((tok) => name.includes(tok));
    });

  let sourceWallet: WalletAccount | undefined;

  if (/مدفوعة\s*مقدما|prepaid|مسبق/i.test(combined)) {
    sourceWallet = findByTokens(["prepaid", "مسبق", "مقدم"]);
  }
  if (!sourceWallet && (/خصم\s*مباشر|debit/i.test(combined))) {
    sourceWallet = findByTokens(["debit", "خصم"]);
  }
  if (!sourceWallet && (/ميزة|meza|meeza/i.test(combined))) {
    sourceWallet = findByTokens(["meza", "meeza", "ميزة"]);
  }
  if (!sourceWallet && (/vodafone|فودافون\s*كاش|etisalat\s*cash|orange\s*cash|instapay/i.test(combined))) {
    sourceWallet =
      findByTokens(["vodafone", "فودافون", "wallet", "محفظة", "instapay"]) ||
      activeWallets.find((w) => w.type === "wallet");
  }
  if (!sourceWallet && (/credit|ائتمان|ماستر|mastercard|visa|فيزا|بطاق/i.test(combined))) {
    sourceWallet = activeWallets.find((w) => w.type === "card") || activeWallets.find((w) => w.type === "bank");
  }
  if (!sourceWallet) {
    sourceWallet =
      activeWallets.find((w) => w.type === "bank") ||
      activeWallets.find((w) => w.type === "card") ||
      activeWallets.find((w) => w.id !== cashWallet?.id);
  }

  return {
    sourceWalletId: sourceWallet?.id,
    cashWalletId: cashWallet?.id,
  };
}

/**
 * Builds a proposed Bank/Card -> Cash wallet transfer from an ATM cash withdrawal SMS.
 */
export function parseAtmTransferSms(
  sender: string,
  smsText: string,
  wallets: WalletAccount[] = [],
  config?: SmsDetectorConfig,
  referenceDate?: Date,
): ParsedTransaction | null {
  if (!smsText || !smsText.trim()) return null;
  if (detectNonTransactionReason(smsText)) return null;

  const activeConfig = config || getCachedConfig();
  if (!hasAtmWithdrawalKeywords(smsText, activeConfig)) return null;

  const amount = extractSmsAmount(smsText, activeConfig);
  if (amount === undefined || isNaN(amount) || amount <= 0) return null;

  const { sourceWalletId, cashWalletId } = resolveSmsWallets(sender, smsText, wallets);
  const fromWallet = wallets.find((w) => w.id === sourceWalletId);
  const toWallet = wallets.find((w) => w.id === cashWalletId);

  const description =
    fromWallet && toWallet
      ? `سحب ATM: ${fromWallet.name} → ${toWallet.name}`
      : "سحب ATM → كاش";

  return {
    amount,
    type: "transfer",
    description,
    entityName: sender ? `سحب ATM (${sender})` : "سحب ATM",
    serviceType: "سحب نقدي من ماكينة ATM",
    accountId: sourceWalletId,
    toAccountId: cashWalletId || "default_cash",
    isAtmWithdrawal: true,
    note: `اقتراح تحويل من إشعار سحب ATM (${sender || "Bank"})`,
    date: extractSmsDate(smsText, referenceDate || new Date()),
    confidence: 0.92,
    rawText: smsText.trim(),
  };
}

// ── Main SMS Parser ─────────────────────────────────────────────────────
export function parseSmsTransaction(
  smsText: string,
  categories: { id: string; name: string }[] = [],
  budgets?: Record<string, Budget> | Budget[] | null,
  defaultCategoryId?: string,
  config?: SmsDetectorConfig,
  referenceDate?: Date
): ParsedTransaction | null {
  if (!smsText || !smsText.trim()) return null;

  // Reject OTPs, declined alerts, and promotional messages before parsing
  if (detectNonTransactionReason(smsText)) {
    return null;
  }

  const activeConfig = config || getCachedConfig();

  // Ignore ATM cash withdrawals if enabled
  if (isAtmWithdrawal(smsText, activeConfig)) {
    return null;
  }

  const amount = extractSmsAmount(smsText, activeConfig);
  if (amount === undefined || isNaN(amount) || amount <= 0) return null;

  const detectedCurrency = extractSmsCurrency(smsText);
  const baseCurrency = (getActiveCurrency() || "EGP").toUpperCase();
  const isForeignCurrency =
    detectedCurrency !== "EGP" && detectedCurrency !== baseCurrency;
  const reference = extractSmsReference(smsText);

  const type = extractSmsType(smsText, activeConfig);
  const description = extractSmsMerchant(smsText, type);
  const entityInfo = recognizeOfflineEntity(`${description} ${smsText}`);

  const { categoryId, categoryHint } = matchSmsCategory(
    `${description} ${entityInfo.entityName || ""} ${entityInfo.serviceType || ""} ${smsText}`,
    categories,
    defaultCategoryId
  );

  let budgetId: string | undefined = undefined;
  if (categoryId && budgets) {
    const matched = findMatchingBudgetForCategory(budgets, categoryId);
    if (matched) budgetId = matched.id;
  }

  return {
    amount,
    type,
    description,
    entityName: entityInfo.entityName,
    serviceType: entityInfo.serviceType,
    date: extractSmsDate(smsText, referenceDate || new Date()),
    categoryId,
    budgetId,
    categoryHint,
    currency: detectedCurrency,
    isForeignCurrency,
    reference,
    note: isForeignCurrency
      ? `عملة أجنبية (${detectedCurrency}) — يرجى مراجعة سعر الصرف قبل الحفظ`
      : undefined,
    confidence: isForeignCurrency ? 0.55 : 0.9,
    rawText: smsText.trim(),
  };
}

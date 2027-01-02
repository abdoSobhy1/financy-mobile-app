/**
 * Voice Parser Service — Offline Transaction Extraction (Multi-Transaction)
 *
 * Parses spoken text (Arabic primary, English fallback) into one OR MORE
 * transaction objects using regex patterns and keyword matching.
 * Supports separators like "و" (and), commas, "also", "then".
 *
 * Arabic Sentence Patterns Handled:
 *   "انا اشتريت بطاطس ب20 جنيه"   → expense, "بطاطس", 20
 *   "دفعت 50 جنيه كهربا"           → expense, "كهربا", 50
 *   "صرفت 100 على الأكل"           → expense, "الأكل", 100
 *   "استلمت 5000 مرتب"             → income,  "مرتب", 5000
 *   "كسبت 200 من المشروع"          → income,  "المشروع", 200
 */

import { ParsedTransaction, TransactionType } from "../../../shared/types";
import { guessCategoryId } from "../../categories/utils/categoryDictionary";
import { getActiveCurrency, isActiveCurrencyConfigured, parseLocaleMoneyNumber } from "../../../shared/utils";

// ── Arabic-Eastern ↔ Western digit conversion ───────────────────────────

const EASTERN_DIGITS: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
};

function easternToWestern(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => EASTERN_DIGITS[d] ?? d)
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".");
}

// ── Keyword dictionaries ────────────────────────────────────────────────

const EXPENSE_KEYWORDS_AR = [
  "صرفت",
  "دفعت",
  "اشتريت",
  "حسابي",
  "ثمن",
  "فاتورة",
  "مصاريف",
  "شراء",
  "سعر",
  "تكلفة",
  "اشتري",
  "ادفع",
  "صرف",
  "جيبت",
  "خدت",
  "اخدت",
  "شريت",
  "اخذت",
  "حاسبت",
  "دافع",
];

const INCOME_KEYWORDS_AR = [
  "كسبت",
  "استلمت",
  "قبضت",
  "راتب",
  "دخل",
  "ربحت",
  "مكسب",
  "استلام",
  "قبض",
  "مرتب",
  "حصلت",
  "جالي",
  "وصلني",
  "استلم",
  "اخدت فلوس",
  "أخدت فلوس",
  "تحويل وارد",
  "جالي تحويل",
  "وصلني تحويل",
];

const EXPENSE_KEYWORDS_EN = [
  "spent",
  "paid",
  "bought",
  "cost",
  "expense",
  "bill",
  "purchase",
  "pay",
  "charged",
];

const INCOME_KEYWORDS_EN = [
  "earned",
  "received",
  "got paid",
  "income",
  "salary",
  "wage",
  "profit",
  "revenue",
  "collected",
];

const TODAY_KEYWORDS = ["النهارده", "اليوم", "today", "النهاردة"];
const YESTERDAY_KEYWORDS = ["امبارح", "أمس", "yesterday", "إمبارح", "البارحة"];

// Arabic filler / stop words that should be stripped from descriptions
const AR_STOP_WORDS = [
  "انا",
  "أنا",
  "احنا",
  "إحنا",
  "هو",
  "هي",
  "في",
  "من",
  "على",
  "عن",
  "الى",
  "إلى",
  "لل",
  "ب",
  "بس",
  "كده",
  "كدا",
  "يعني",
  "النهارده",
  "النهاردة",
  "اليوم",
  "امبارح",
  "أمس",
  "إمبارح",
  "البارحة",
  "فلوس",
  "حق",
  "تمن",
  "جنيه",
  "جنية",
  "دولار",
  "ريال",
  "دينار",
  "درهم",
];

// Currency words to strip
const CURRENCY_WORDS = [
  "جنيه",
  "جنية",
  "دولار",
  "ريال",
  "دينار",
  "درهم",
  "USD",
  "EUR",
  "GBP",
  "EGP",
];

// Separators for splitting multi-transaction recordings.
// Avoids splitting compound spoken numbers ("مية وخمسين", "ألف ونص", "خمسة وعشرين") or decimal commas ("12,50").
const SEPARATORS =
  /\s*(?:(?<!\d),(?!\d{1,2}(?:\s|$))|(?<!\d)،(?!\d{1,2}(?:\s|$))|[.]\s|(?<=^|\s)و\s*(?:كمان|بعدين)?(?!(?:نص|نصف|ربع|تلت|ثلث|عشرين|تلاتين|ثلاثين|أربعين|اربعين|خمسين|ستين|سبعين|تمانين|ثمانين|تسعين|مية|ميه|مائة|ميتين|تلتمية|ربعمية|خمسمية|ستمية|سبعمية|تمنمية|تسعمية|ألف|الف|ألفين|الفين))|and\s|also\s|then\s|plus\s|كمان\s|بعدين\s)\s*/i;

// ── Egyptian Arabic Spoken Numbers Normalization ────────────────────────
function normalizeArabicTextualNumbers(text: string): string {
  let normalized = text;

  const compoundPhrases: Array<[RegExp, string]> = [
    [/(?:^|\s)ب?(?:ألفين|الفين)\s*و\s*(?:نص|نصف)(?=\s|$)/g, " 2500 "],
    [/(?:^|\s)ب?(?:ألف|الف)\s*و\s*(?:نص|نصف)(?=\s|$)/g, " 1500 "],
    [/(?:^|\s)ب?(?:ألف|الف)\s*و\s*(?:ربع)(?=\s|$)/g, " 1250 "],
    [/(?:^|\s)ب?(?:ألف|الف)\s*و\s*(?:خمسمية|خمسميه|خمسمائة)(?=\s|$)/g, " 1500 "],
    [/(?:^|\s)ب?(?:ألف|الف)\s*و\s*(?:ميتين)(?=\s|$)/g, " 1200 "],
    [/(?:^|\s)ب?(?:ألف|الف)\s*و\s*(?:مية|ميه|مائة)(?=\s|$)/g, " 1100 "],
    [/(?:^|\s)ب?(?:مية|ميه|مائة)\s*و\s*(?:خمسين)(?=\s|$)/g, " 150 "],
    [/(?:^|\s)ب?(?:مية|ميه|مائة)\s*و\s*(?:عشرين)(?=\s|$)/g, " 120 "],
    [/(?:^|\s)ب?(?:مية|ميه|مائة)\s*و\s*(?:تلاتين|ثلاثين)(?=\s|$)/g, " 130 "],
    [/(?:^|\s)ب?(?:مية|ميه|مائة)\s*و\s*(?:أربعين|اربعين)(?=\s|$)/g, " 140 "],
    [/(?:^|\s)ب?(?:ميتين)\s*و\s*(?:خمسين)(?=\s|$)/g, " 250 "],
    [/(?:^|\s)ب?(?:تلتمية|ثلثمائة|تلتمائة)\s*و\s*(?:خمسين)(?=\s|$)/g, " 350 "],
    [/(?:^|\s)ب?(?:خمسمية|خمسميه|خمسمائة)\s*و\s*(?:خمسين)(?=\s|$)/g, " 550 "],
    [/(?:^|\s)ب?(?:خمسة|خمسه)\s*و\s*(?:عشرين)(?=\s|$)/g, " 25 "],
    [/(?:^|\s)ب?(?:خمسة|خمسه)\s*و\s*(?:تلاتين|ثلاثين)(?=\s|$)/g, " 35 "],
    [/(?:^|\s)ب?(?:خمسة|خمسه)\s*و\s*(?:أربعين|اربعين)(?=\s|$)/g, " 45 "],
    [/(?:^|\s)ب?(?:خمسة|خمسه)\s*و\s*(?:خمسين)(?=\s|$)/g, " 55 "],
    [/(?:^|\s)ب?(?:خمسة|خمسه)\s*و\s*(?:سبعين)(?=\s|$)/g, " 75 "],
    [/(?:^|\s)ب?(?:تلات|ثلاث|تلاتة|ثلاثة)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 3000 "],
    [/(?:^|\s)ب?(?:أربع|اربع|أربعة|اربعة)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 4000 "],
    [/(?:^|\s)ب?(?:خمس|خمسة|خمسه)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 5000 "],
    [/(?:^|\s)ب?(?:ست|ستة|سته)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 6000 "],
    [/(?:^|\s)ب?(?:سبع|سبعة|سبعه)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 7000 "],
    [/(?:^|\s)ب?(?:تمن|ثمن|تمنية|ثمانية|تمان|ثمان|تمانية)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 8000 "],
    [/(?:^|\s)ب?(?:تسع|تسعة|تسعه)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 9000 "],
    [/(?:^|\s)ب?(?:عشر|عشرة)\s*(?:آلاف|الاف|تلاف)(?=\s|$)/g, " 10000 "],
    [/(?:^|\s)ب?(?:نص|نصف)\s*(?:ألف|الف)(?=\s|$)/g, " 500 "],
    [/(?:^|\s)ب?(?:ربع)\s*(?:ألف|الف)(?=\s|$)/g, " 250 "],
    [/(?:^|\s)ب?(?:نص|نصف)\s*(?:جنيه|جنية)(?=\s|$)/g, " 0.5 "],
    [/(?:^|\s)ب?(?:ربع)\s*(?:جنيه|جنية)(?=\s|$)/g, " 0.25 "],
  ];
  for (const [rx, rep] of compoundPhrases) {
    normalized = normalized.replace(rx, rep);
  }

  const standaloneWords: Array<[string, string]> = [
    ["ألفين", "2000"],
    ["الفين", "2000"],
    ["تسعمية", "900"],
    ["تسعميه", "900"],
    ["تمنمية", "800"],
    ["تمنميه", "800"],
    ["سبعمية", "700"],
    ["سبعميه", "700"],
    ["ستمية", "600"],
    ["ستميه", "600"],
    ["خمسمية", "500"],
    ["خمسميه", "500"],
    ["خمسمائة", "500"],
    ["ربعمية", "400"],
    ["ربعميه", "400"],
    ["تلتمية", "300"],
    ["تلتميه", "300"],
    ["ميتين", "200"],
    ["متين", "200"],
    ["مية", "100"],
    ["ميه", "100"],
    ["مائة", "100"],
    ["خمسيناية", "50"],
    ["خمسينيه", "50"],
    ["عشريناية", "20"],
    ["عشرينيه", "20"],
    ["عشراية", "10"],
    ["تسعين", "90"],
    ["تمانين", "80"],
    ["ثمانين", "80"],
    ["سبعين", "70"],
    ["ستين", "60"],
    ["خمسين", "50"],
    ["أربعين", "40"],
    ["اربعين", "40"],
    ["تلاتين", "30"],
    ["ثلاثين", "30"],
    ["عشرين", "20"],
    ["تسعتاشر", "19"],
    ["تمنتاشر", "18"],
    ["سبعتاشر", "17"],
    ["ستاشر", "16"],
    ["خمستاشر", "15"],
    ["اربعتاشر", "14"],
    ["أربعتاشر", "14"],
    ["تلتاشر", "13"],
    ["اتناشر", "12"],
    ["اثناشر", "12"],
    ["حداشر", "11"],
    ["عشرة", "10"],
    ["عشره", "10"],
    ["تسعة", "9"],
    ["تسعه", "9"],
    ["تمانية", "8"],
    ["ثمانية", "8"],
    ["تمنية", "8"],
    ["سبعة", "7"],
    ["سبعه", "7"],
    ["ستة", "6"],
    ["سته", "6"],
    ["خمسة", "5"],
    ["خمسه", "5"],
    ["أربعة", "4"],
    ["اربعة", "4"],
    ["تلاتة", "3"],
    ["ثلاثة", "3"],
    ["اتنين", "2"],
    ["اثنين", "2"],
    ["واحد", "1"],
  ];

  // Compound tens in Egyptian Arabic: "<unit> و <tens>" (e.g. "تلاتة وعشرين" -> 23)
  const unitsMap: Record<string, number> = {
    واحد: 1, اتنين: 2, اثنين: 2, تلاتة: 3, ثلاثة: 3,
    أربعة: 4, اربعة: 4, خمسة: 5, خمسه: 5, ستة: 6, سته: 6,
    سبعة: 7, سبعه: 7, تمانية: 8, ثمانية: 8, تمنية: 8, تسعة: 9, تسعه: 9,
  };
  const tensMap: Record<string, number> = {
    عشرين: 20, تلاتين: 30, ثلاثين: 30, أربعين: 40, اربعين: 40,
    خمسين: 50, ستين: 60, سبعين: 70, تمانين: 80, ثمانين: 80, تسعين: 90,
  };
  const compoundUnitTenRx = new RegExp(
    `(^|\\s)ب?(${Object.keys(unitsMap).join("|")})\\s*و\\s*(${Object.keys(tensMap).join("|")})(?=$|\\s)`,
    "g",
  );
  normalized = normalized.replace(compoundUnitTenRx, (_, pre, u, t) => {
    const sum = (unitsMap[u] || 0) + (tensMap[t] || 0);
    return `${pre}${sum}`;
  });

  for (const [word, val] of standaloneWords) {
    const rx = new RegExp(`(^|\\s)(ب)?${word}(?=$|\\s)`, "g");
    normalized = normalized.replace(rx, (_, pre, ba) => `${pre}${ba ? "ب " : ""}${val}`);
  }

  // Handle "digits + ونص / وربع" AFTER standalone Arabic words ("عشرة ونص" -> "10 ونص" -> "10.5")
  normalized = normalized.replace(/(\d+)\s*و\s*(?:نص|نصف)(?=\s|$)/g, (_, n) => `${Number(n) + 0.5}`);
  normalized = normalized.replace(/(\d+)\s*و\s*ربع(?=\s|$)/g, (_, n) => `${Number(n) + 0.25}`);

  const multipliers: Record<string, number> = {
    ألف: 1000,
    الف: 1000,
    آلاف: 1000,
    الاف: 1000,
    تلاف: 1000,
    مليون: 1000000,
    ملايين: 1000000,
    مليار: 1000000000,
    مليارات: 1000000000,
  };

  const numberWordRegex =
    /(\d+(?:[.,]\d+)?)\s*(ألف|الف|آلاف|الاف|تلاف|مليون|ملايين|مليار|مليارات)/g;

  normalized = normalized.replace(
    numberWordRegex,
    (match, numberPart, word) => {
      const value = parseLocaleMoneyNumber(numberPart);
      const multiplier = multipliers[word];
      if (value !== undefined && multiplier) {
        return (value * multiplier).toString();
      }
      return match;
    },
  );

  Object.keys(multipliers).forEach((word) => {
    const regex = new RegExp(`(^|\\s)(ب)?${word}(?=$|\\s)`, "g");
    normalized = normalized.replace(regex, (_, prefix, ba) => {
      return `${prefix}${ba ? "ب " : ""}${multipliers[word]}`;
    });
  });

  return normalized.replace(/\s+/g, " ").trim();
}

function detectVoiceCurrency(text: string): { currency: string; isForeign: boolean } {
  const base = (
    isActiveCurrencyConfigured() ? getActiveCurrency() : "EGP"
  ).toUpperCase();
  let currency = base;
  if (/\bUSD\b|\$|دولار/i.test(text)) currency = "USD";
  else if (/\bEUR\b|€|يورو/i.test(text)) currency = "EUR";
  else if (/\bGBP\b|£|إسترليني|استرليني/i.test(text)) currency = "GBP";
  else if (/\bSAR\b|ريال/i.test(text)) currency = "SAR";
  else if (/\bAED\b|درهم/i.test(text)) currency = "AED";
  else if (/\bEGP\b|جنيه|جنية|ج\.?م\.?/i.test(text)) currency = "EGP";
  const isLegacyEgpAlias = currency === "EGP" && base === "GBP";
  return {
    currency,
    isForeign: currency !== base && !isLegacyEgpAlias,
  };
}

// ── Amount extraction (handles ب prefix) ────────────────────────────────

function extractAmount(text: string): {
  amount: number | undefined;
  remaining: string;
} {
  // First, convert Eastern numerals to Western
  let normalized = easternToWestern(text);

  // Then, normalize textual Arabic numbers (e.g., "ألف", "13 ألف") to digits
  normalized = normalizeArabicTextualNumbers(normalized);

  // Patterns ordered from most specific to least specific
  const patterns: { regex: RegExp; groupIndex: number }[] = [
    // Currency symbol then number: $50, €12,50
    { regex: /(?:\$|USD|€|EUR|£|GBP)\s*(\d+(?:[.,]\d{1,3})*(?:[.,]\d{1,2})?)/, groupIndex: 1 },
    // Number then currency word: 50 جنيه, 12,50 جنيه, 100 دولار
    {
      regex:
        /(\d+(?:[.,]\d{1,3})*(?:[.,]\d{1,2})?)\s*(?:جنيه|جنية|ج\.?م\.?|دولار|ريال|دينار|درهم|يورو|\$|USD|€|EUR|£|GBP|EGP|SAR|AED)/i,
      groupIndex: 1,
    },
    // Arabic "ب" prefix: ب20, ب٥٠, ب12,50
    { regex: /ب\s*(\d+(?:[.,]\d{1,3})*(?:[.,]\d{1,2})?)/, groupIndex: 1 },
    // Standalone number (fallback)
    { regex: /(\d+(?:[.,]\d{1,3})*(?:[.,]\d{1,2})?)/, groupIndex: 1 },
  ];

  for (const { regex, groupIndex } of patterns) {
    const match = normalized.match(regex);
    if (match?.[groupIndex]) {
      const amount = parseLocaleMoneyNumber(match[groupIndex]);
      if (amount !== undefined && amount > 0) {
        // Remove the entire matched portion from the original text
        // We need to find the same match in the original text
        // For the ب prefix pattern, also remove the ب
        let textToRemove = match[0];
        let remaining = normalized.replace(textToRemove, " ").trim();

        // Since we modified 'normalized' heavily (textual numbers), mapping back to 'text' (original)
        // by strict string replacement is risky if we don't know exactly what 'normalized' corresponds to.
        // However, the requirement is just to return remaining text.
        // If we found the amount in the normalized text, we should try to remove the *original* representation of that amount from the original text.

        // HEURISTIC: precise reconstruction is hard.
        // We will return the *normalized* text as the remaining text, minus the amount.
        // This is actually better because it leaves "clean" text for description extraction.
        // The only downside is if we wanted to preserve exact original wording for description,
        // but 'normalizeArabicTextualNumbers' only touches numbers, which we want to remove anyway.

        // Remove the matched amount pattern
        // remaining is already set above from 'normalized'

        // Also cleanup double spaces
        remaining = remaining.replace(/\s+/g, " ").trim();

        return { amount, remaining };
      }
    }
  }

  return { amount: undefined, remaining: text }; // Return original text if no amount found
}

// ── Type extraction ────────────────────────────────────────────────────

function matchesArabicKeyword(text: string, kw: string): boolean {
  if (!kw) return false;
  // Multi-word phrases match as substring directly
  if (kw.includes(" ")) {
    return text.includes(kw);
  }
  // Single-word Arabic stems (e.g. "صرف") must not match inside an unrelated prefix word (e.g. "مصرف" = bank)
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\u0600-\\u06FF])${escaped}`).test(text);
}

function extractType(text: string): TransactionType | undefined {
  const lower = text.toLowerCase();

  // Check multi-word income phrases BEFORE single-word expense verbs so
  // "اخدت فلوس" / "تحويل وارد" aren't shadowed by "اخدت" / "تحويل".
  for (const kw of INCOME_KEYWORDS_AR) {
    if (kw.includes(" ") && text.includes(kw)) return "income";
  }
  for (const kw of EXPENSE_KEYWORDS_AR) {
    if (kw.includes(" ") && text.includes(kw)) return "expense";
  }
  for (const kw of EXPENSE_KEYWORDS_AR) {
    if (!kw.includes(" ") && matchesArabicKeyword(text, kw)) return "expense";
  }
  for (const kw of INCOME_KEYWORDS_AR) {
    if (!kw.includes(" ") && matchesArabicKeyword(text, kw)) return "income";
  }
  for (const kw of EXPENSE_KEYWORDS_EN) {
    if (lower.includes(kw)) return "expense";
  }
  for (const kw of INCOME_KEYWORDS_EN) {
    if (lower.includes(kw)) return "income";
  }

  return undefined;
}

// ── Date extraction ────────────────────────────────────────────────────

function extractDate(text: string): Date | undefined {
  const lower = text.toLowerCase();

  for (const kw of TODAY_KEYWORDS) {
    if (lower.includes(kw) || text.includes(kw)) return new Date();
  }

  for (const kw of YESTERDAY_KEYWORDS) {
    if (lower.includes(kw) || text.includes(kw)) {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return d;
    }
  }

  const normalized = easternToWestern(text);
  const isoMatch = normalized.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10) - 1;
    const day = parseInt(isoMatch[3], 10);
    const now = new Date();
    const parsed = new Date(year, month, day, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
    if (!isNaN(parsed.getTime()) && parsed.getMonth() === month && parsed.getDate() === day) {
      return parsed;
    }
  }
  const dmyMatch = normalized.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    const now = new Date();
    const parsed = new Date(year, month, day, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
    if (!isNaN(parsed.getTime()) && parsed.getMonth() === month && parsed.getDate() === day) {
      return parsed;
    }
  }

  return undefined;
}

// ── Description extraction (Arabic-aware) ─────────────────────────────

function extractDescription(remaining: string, originalText: string): string {
  // Strategy: strip all known keywords, stop words, numbers, currency,
  // and prepositions, then take what's left as the description.

  let desc = remaining;

  // Remove all transaction type keywords
  const allTypeKeywords = [
    ...EXPENSE_KEYWORDS_AR,
    ...INCOME_KEYWORDS_AR,
    ...EXPENSE_KEYWORDS_EN,
    ...INCOME_KEYWORDS_EN,
  ];

  for (const kw of allTypeKeywords) {
    const regex = /^[a-zA-Z]/.test(kw)
      ? new RegExp(`\\b${kw}\\b`, "gi")
      : new RegExp(kw, "g");
    desc = desc.replace(regex, "");
  }

  // Remove Arabic stop words (pronouns, prepositions, fillers)
  for (const sw of AR_STOP_WORDS) {
    // Word boundary approach: match the stop word when surrounded by spaces or at start/end
    const regex = new RegExp(`(?:^|\\s)${sw}(?:\\s|$)`, "g");
    desc = desc.replace(regex, " ");
  }

  // Remove currency words
  for (const cw of CURRENCY_WORDS) {
    desc = desc.replace(new RegExp(cw, "gi"), "");
  }

  // Remove remaining numbers, currency symbols, prepositions
  desc = desc
    .replace(/[\$€£]/g, "")
    .replace(/\d+(?:[.,]\d{1,2})?/g, "")
    .replace(/\bب\b/g, "") // standalone ب
    .replace(/\b(on|from|for)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  // If description still has leading/trailing Arabic prepositions, clean them
  desc = desc
    .replace(/^(في|من|على|عن|لل?|ب)\s+/g, "")
    .replace(/\s+(في|من|على|عن)$/g, "")
    .trim();

  return desc;
}

// ── Parse a single segment ─────────────────────────────────────────────

// ── Category matching ──────────────────────────────────────────────────

export function findCategory(
  text: string,
  categories: { id: string; name: string }[] | Record<string, any>,
  transactions: any[] = [],
  defaultCategoryId?: string,
): { id: string | undefined; matchedText: string | undefined } {
  const normalizedText = text.toLowerCase();

  const categoryList: { id: string; name: string }[] = (
    Array.isArray(categories) ? categories : Object.values(categories)
  )
    .filter((c: any) => c && !c.deleted && c.id && c.name)
    .map((c: any) => ({ id: c.id, name: c.name }));
  const validCategoryIds = new Set(categoryList.map((c) => c.id));

  // First pass: try full category name match
  for (const category of categoryList) {
    if (!category?.name) continue;
    const catName = category.name.toLowerCase();
    if (normalizedText.includes(catName)) {
      return { id: category.id, matchedText: category.name };
    }
  }

  // Second pass: ML History matching
  if (transactions && transactions.length > 0) {
    const categoryScores: Record<string, number> = {};
    const inputWords = normalizedText.split(/\s+/).filter((w) => w.length > 2);
    let hasHistoryMatch = false;

    for (const tx of transactions) {
      if (!tx.description || !tx.categoryId || !validCategoryIds.has(tx.categoryId)) continue;
      const txDesc = tx.description.toLowerCase();

      let matchCount = 0;
      for (const word of inputWords) {
        if (txDesc.includes(word)) {
          matchCount++;
        }
      }

      if (matchCount > 0) {
        categoryScores[tx.categoryId] = (categoryScores[tx.categoryId] || 0) + matchCount;
        hasHistoryMatch = true;
      }
    }

    if (hasHistoryMatch) {
      let maxScore = 0;
      let bestCatId: string | undefined;
      for (const [catId, score] of Object.entries(categoryScores)) {
        if (score > maxScore) {
          maxScore = score;
          bestCatId = catId;
        }
      }

      if (bestCatId) {
        return { id: bestCatId, matchedText: undefined };
      }
    }
  }

  // Third pass: try partial match (any single word from category name)
  // Sort by word length descending so longer/more specific words match first
  const candidates: { id: string; word: string; catName: string }[] = [];
  for (const category of categoryList) {
    if (!category?.name) continue;
    const words = category.name.split(/\s+/).filter((w) => w.length > 1);
    for (const word of words) {
      candidates.push({ id: category.id, word, catName: category.name });
    }
  }
  candidates.sort((a, b) => b.word.length - a.word.length);

  for (const { id, word, catName } of candidates) {
    if (normalizedText.includes(word.toLowerCase())) {
      return { id, matchedText: word };
    }
  }

  // Fourth pass: Dictionary fallback matching
  try {
    const categoriesMap = Array.isArray(categories)
      ? categories.reduce((acc, c: any) => ({ ...acc, [c.id]: c }), {})
      : categories;
    const dictGuess = guessCategoryId(text, categoriesMap);
    if (dictGuess) {
      return { id: dictGuess, matchedText: undefined };
    }
  } catch (e) {}

  return { id: defaultCategoryId, matchedText: undefined };
}

export function detectCategory(
  text: string,
  categories: { id: string; name: string }[] | Record<string, any>,
  transactions: any[] = [],
  defaultCategoryId?: string,
): string | undefined {
  return findCategory(text, categories, transactions, defaultCategoryId).id;
}

function parseSingleTransaction(
  text: string,
  categories: { id: string; name: string }[] = [],
  defaultCategoryId?: string,
  budgets: { id: string; categoryId?: string | null }[] = [],
  transactions: any[] = [],
): ParsedTransaction {
  const trimmed = text.trim();
  if (!trimmed) {
    return { confidence: 0, rawText: trimmed };
  }

  const type = extractType(trimmed);
  const { amount, remaining } = extractAmount(trimmed);
  const date = extractDate(trimmed);

  // Find category based on raw text
  const { id: categoryId, matchedText } = findCategory(
    trimmed,
    categories,
    transactions,
    defaultCategoryId,
  );

  // Strip matched category text from the remaining text before extracting description
  let descInput = remaining;
  if (matchedText) {
    // Remove the matched category word/phrase from the description input
    const regex = new RegExp(
      matchedText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "gi",
    );
    descInput = descInput.replace(regex, " ").replace(/\s+/g, " ").trim();
  }

  const description = extractDescription(descInput, trimmed) || matchedText || "";
  const categoryHint = categoryId ? undefined : description || undefined;

  const { currency, isForeign } = detectVoiceCurrency(trimmed);

  // Calibrated confidence for the verify screen prefill only. Owner hard
  // rule: nothing auto-saves without explicit confirm, so confidence never
  // gates a save — speech recognition can mishear amount or merchant, and
  // amount+category tops out at 0.85.
  let confidence = 0;
  if (amount !== undefined && amount > 0) {
    if (categoryId && (description.length > 0 || Boolean(matchedText))) {
      confidence = 0.85;
    } else if (description.length > 0 || type !== undefined) {
      confidence = 0.72;
    } else {
      confidence = 0.5;
    }
  } else if (description.length > 0 || type !== undefined) {
    confidence = 0.33;
  }

  if (isForeign) {
    confidence = Math.min(confidence, 0.55);
  }

  // Find matching budget if available (ML History Scoring, active budgets & expenses only)
  const resolvedType = type ?? "expense";
  let budgetId: string | undefined;
  const activeBudgets = budgets.filter((b: any) => b && !b.deleted && b.id);
  const activeBudgetIds = new Set(activeBudgets.map((b) => b.id));
  if (resolvedType === "expense" && categoryId && activeBudgets.length > 0) {
    // 1. Direct link check
    const directBudget = activeBudgets.find((b) => b.categoryId === categoryId);
    if (directBudget) {
      budgetId = directBudget.id;
    } else {
      // 2. ML History check: what budget is most often used with this category?
      const budgetScores: Record<string, number> = {};
      for (const tx of transactions) {
        if (tx.categoryId === categoryId && tx.budgetId && activeBudgetIds.has(tx.budgetId)) {
          budgetScores[tx.budgetId] = (budgetScores[tx.budgetId] || 0) + 1;
        }
      }
      
      let maxScore = 0;
      for (const [bId, score] of Object.entries(budgetScores)) {
        if (score > maxScore) {
          maxScore = score;
          budgetId = bId;
        }
      }
    }
  }

  return {
    amount,
    type: type ?? "expense",
    description: description || undefined,
    date: date ?? new Date(),
    categoryHint,
    categoryId,
    budgetId,
    currency,
    isForeignCurrency: isForeign,
    note: isForeign
      ? `عملة أجنبية (${currency}) — يرجى مراجعة سعر الصرف قبل الحفظ`
      : undefined,
    confidence,
    rawText: trimmed,
  };
}

// ── Main parser (multi-transaction) ────────────────────────────────────

/**
 * Parse a voice transcript into one or more transactions.
 * Splits on natural separators ("و", "and", commas, etc.)
 * and parses each segment independently.
 */
export function parseVoiceInput(
  transcript: string,
  categories: { id: string; name: string }[] = [],
  defaultCategoryId?: string,
  budgets: { id: string; categoryId?: string | null }[] = [],
  transactions: any[] = [],
): ParsedTransaction[] {
  const text = transcript.trim();
  if (!text) return [];

  // Split on separators, but re-join noun pairs like "فول وطعمية 25" where a leading segment has no amount
  const rawSegments = text.split(SEPARATORS).filter((s) => s.trim().length > 0);
  const segments: string[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    const hasAmt = extractAmount(seg).amount !== undefined;
    if (!hasAmt && i + 1 < rawSegments.length) {
      rawSegments[i + 1] = `${seg} و${rawSegments[i + 1]}`;
    } else {
      segments.push(seg);
    }
  }

  // If only one segment, check if it has multiple amounts (fallback heuristic)
  if (segments.length === 1) {
    const normalized = easternToWestern(text);
    const amounts = normalized.match(/\d+(?:[.,]\d{1,2})?/g);
    if (amounts && amounts.length > 1 && text.length > 20) {
      const parts: string[] = [];
      let remaining = text;
      for (let i = 0; i < amounts.length; i++) {
        const idx = easternToWestern(remaining).indexOf(amounts[i]);
        if (idx > 0 && i > 0) {
          parts.push(remaining.substring(0, idx).trim());
          remaining = remaining.substring(idx);
        }
      }
      if (remaining.trim()) parts.push(remaining.trim());
      if (parts.length > 1) {
        const transactionsList: ParsedTransaction[] = [];
        for (const part of parts) {
          const tx = parseSingleTransaction(part, categories, defaultCategoryId, budgets, transactions);
          if (tx.confidence > 0) {
            transactionsList.push(tx);
          }
        }
        return transactionsList;
      }
    }
  }

  const transactionsList = segments
    .map((s) => parseSingleTransaction(s, categories, defaultCategoryId, budgets, transactions))
    .filter((tx) => tx.confidence > 0);

  return transactionsList.length > 0 ? transactionsList : [parseSingleTransaction(text, categories, defaultCategoryId, budgets, transactions)];
}

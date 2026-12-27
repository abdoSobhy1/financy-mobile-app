/**
 * Strict financial privacy redactor & prompt-injection delimiter utility.
 *
 * Guardrail #3:
 * - Raw SMS / notification text never leaves the device by default.
 * - On explicit opt-in cloud AI analysis, balances, card fragments, IBANs, IPA handles,
 *   emails, tokens, reference numbers, and sensitive digit sequences of length >= 4
 *   are redacted before transmission while preserving explicit currency transaction amounts.
 * - Untrusted text (SMS, OCR, memos, user inputs) is escaped and delimited
 *   so tool/input data can never be interpreted as instructions.
 */

const CURRENCY_SUFFIX =
  "(?:EGP|LE|USD|EUR|GBP|SAR|AED|ج\\.?م\\.?|جنيه|جنية)";

export function redactFinancialText(raw: string): string {
  if (!raw || typeof raw !== "string") return "";

  let text = raw;

  // 1. Redact post-transaction / available balances (Arabic & English, with or without colon)
  text = text.replace(
    new RegExp(
      `(?:الرصيد\\s*(?:المتاح|الحالي)?|المتاح|رصيدك(?:\\s*الحالي)?|رصيد\\s*الحساب|available\\s*balance|avail\\.?\\s*bal\\.?|remaining\\s*balance|current\\s*balance|bal(?:ance)?)\\s*[:\\-]?\\s*[\\d٠-٩.,٫٬،]+\\s*${CURRENCY_SUFFIX}?`,
      "gi",
    ),
    "[REDACTED_BALANCE]",
  );

  // 2. Redact spaced or compact IBANs (e.g., EG38 0019 0005 ...)
  text = text.replace(
    /\b[A-Z]{2}\d{2}(?:[\s\-]?[A-Z0-9]{2,4}){3,7}\b/g,
    "[REDACTED_IBAN]",
  );

  // 3. Redact bank reference / authorization / approval / account numbers
  text = text.replace(
    /(?:رقم\s*(?:مرجعي|المرجع|العملية|التفويض|الحساب)|مرجع|ref(?:erence)?(?:\s*no\.?|\s*#)?|auth(?:\s*code)?|rrn|iban|account\s*(?:no\.?|#)?)\s*[:\-]?\s*[A-Za-z0-9٠-٩\-_*]{3,}/gi,
    "[REDACTED_REF]",
  );

  // 4. Redact card fragments & masked card numbers (****1234, xx1234, ending in 1234, تنتهي بـ 1234)
  text = text.replace(
    /(?:[*xX•]{2,}\s*[\d٠-٩]{2,6}|(?:card|بطاقة|بطاقتك|كارت)[^\n]{0,30}?(?:ending\s*(?:in|with)?|تنتهي\s*بـ?|رقم)\s*[\d٠-٩*xX]{2,})/gi,
    "[REDACTED_CARD]",
  );

  // 5. Redact emails, InstaPay IPA handles, and JWT / bearer tokens
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\b/g, "[REDACTED_HANDLE]");
  text = text.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?\b/g, "[REDACTED_TOKEN]");

  // 6. Redact remaining digit sequences of length >= 4 (Western or Arabic-Indic)
  //    EXCEPT legitimate transaction amounts explicitly paired with a currency marker
  //    (e.g., "1500.00 EGP", "بمبلغ 2500 جم") so opt-in SMS/OCR parsing still sees >= 1000 amounts.
  const amountWithCurrency = new RegExp(
    `([\\d٠-٩۰-۹]{4,}(?:[.,][\\d٠-٩۰-۹]{1,2})?)(\\s*${CURRENCY_SUFFIX}\\b|\\s*(?:جم|جنيه|جنية))`,
    "gi",
  );
  const preservedAmounts: string[] = [];
  text = text.replace(amountWithCurrency, (_full, num, cur) => {
    const idx = preservedAmounts.length;
    preservedAmounts.push(`${num}${cur}`);
    return `__FINANCY_AMT_${idx}__`;
  });

  text = text.replace(/[\d٠-٩۰-۹]{4,}/g, "[REDACTED_NUM]");

  for (let i = 0; i < preservedAmounts.length; i++) {
    text = text.replace(`__FINANCY_AMT_${i}__`, preservedAmounts[i]);
  }

  return text.replace(/\s+/g, " ").trim();
}

/**
 * Wraps untrusted user/external text (SMS, OCR, memos, chat inputs, imported descriptions) in
 * explicit XML-like data delimiters and strips any embedded fake delimiter tags or protocol tokens.
 */
export function wrapUntrustedData(sourceLabel: string, raw: string, maxLength = 1000): string {
  const safeLabel = sourceLabel.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "input";
  const cleaned = String(raw || "")
    .replace(/<\/?untrusted_(?:data|user_input)[^>]*>/gi, "")
    .replace(/@@(?:QUERY|PROPOSE|META|TRANSCRIPT|MEMORY)/gi, "")
    .slice(0, maxLength)
    .trim();
  return `<untrusted_data source="${safeLabel}">${cleaned}</untrusted_data>`;
}

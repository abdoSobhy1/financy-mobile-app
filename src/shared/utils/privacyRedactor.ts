/**
 * Strict financial privacy redactor & prompt-injection delimiter utility.
 *
 * Guardrail #3:
 * - Raw SMS / notification text never leaves the device by default.
 * - On explicit opt-in cloud AI analysis, balances, card fragments, reference numbers,
 *   and all digit sequences of length >= 4 are redacted before transmission.
 * - Untrusted text (SMS, OCR, memos, imported descriptions) is escaped and delimited
 *   so tool/input data can never be interpreted as instructions.
 */

export function redactFinancialText(raw: string): string {
  if (!raw || typeof raw !== "string") return "";

  let text = raw;

  // 1. Redact post-transaction / available balances
  text = text.replace(
    /(?:الرصيد\s*المتاح|المتاح|رصيدك(?:\s*الحالي)?|available\s*balance|avail\.?\s*bal\.?|remaining\s*balance|current\s*balance|balance)\s*[:\-]?\s*[\d٠-٩.,٫٬،]+\s*(?:EGP|LE|USD|EUR|GBP|SAR|AED|ج\.?م\.?|جنيه)?/gi,
    "[REDACTED_BALANCE]",
  );

  // 2. Redact bank reference / authorization / approval codes
  text = text.replace(
    /(?:رقم\s*(?:مرجعي|المرجع|العملية|التفويض|الحساب)|مرجع|ref(?:erence)?(?:\s*no\.?|\s*#)?|auth(?:\s*code)?|rrn|iban|account\s*(?:no\.?|#)?)\s*[:\-]?\s*[A-Za-z0-9٠-٩\-_*]{3,}/gi,
    "[REDACTED_REF]",
  );

  // 3. Redact card fragments & masked card numbers (****1234, xx1234, ending in 1234, تنتهي بـ 1234)
  text = text.replace(
    /(?:[*xX•]{2,}\s*[\d٠-٩]{2,6}|(?:card|بطاقة|بطاقتك|كارت)[^\n]{0,30}?(?:ending\s*(?:in|with)?|تنتهي\s*بـ?|رقم)\s*[\d٠-٩*xX]{2,})/gi,
    "[REDACTED_CARD]",
  );

  // 4. Redact any remaining digit sequence of length >= 4 (Western or Arabic-Indic)
  text = text.replace(/[\d٠-٩۰-۹]{4,}/g, "[REDACTED_NUM]");

  return text.replace(/\s+/g, " ").trim();
}

/**
 * Wraps untrusted user/external text (SMS, OCR, memos, imported descriptions) in
 * explicit XML-like data delimiters and strips any embedded fake delimiter tags.
 */
export function wrapUntrustedData(sourceLabel: string, raw: string, maxLength = 1000): string {
  const safeLabel = sourceLabel.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "input";
  const cleaned = String(raw || "")
    .replace(/<\/?untrusted_data[^>]*>/gi, "")
    .replace(/@@(?:QUERY|PROPOSE|META|TRANSCRIPT|MEMORY)/gi, "")
    .slice(0, maxLength)
    .trim();
  return `<untrusted_data source="${safeLabel}">${cleaned}</untrusted_data>`;
}

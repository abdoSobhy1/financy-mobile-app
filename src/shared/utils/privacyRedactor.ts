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

  // 1. Redact post-transaction / available balances (Arabic & English, with optional
  //    colon and either prefix or suffix currency, e.g. "Avail Bal: EGP 14,500.00")
  text = text.replace(
    new RegExp(
      `(?:الرصيد\\s*(?:المتاح|الحالي)?|المتاح|رصيدك(?:\\s*الحالي)?|رصيد\\s*الحساب|رصيد|available\\s*balance|avail\\.?\\s*bal\\.?|remaining\\s*balance|current\\s*balance|bal(?:ance)?)\\s*[:\\-]?\\s*(?:${CURRENCY_SUFFIX}\\s*)?[\\d٠-٩.,٫٬،]+\\s*${CURRENCY_SUFFIX}?`,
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
  //    EXCEPT plausible transaction amounts, which the AI parser needs:
  //    - amounts explicitly paired with a currency marker ("1500.00 EGP")
  //    - amounts next to a transaction verb/marker with no currency word
  //      ("دفعت 1500", "paid 2500 for rent", "بمبلغ 1750") — voice transcripts
  //      rarely include the currency, and stripping these lost the amount.
  //    Card fragments, balances, references, IBANs, and OTPs were already
  //    redacted above; bare digit runs with no transaction context (codes,
  //    account fragments) still redact, as do runs of 8+ digits anywhere.
  const preservedAmounts: string[] = [];
  const preserve = (value: string) => {
    const idx = preservedAmounts.length;
    preservedAmounts.push(value);
    return `__FINANCY_AMT_${idx}__`;
  };

  const amountWithCurrency = new RegExp(
    `(?<![\\d٠-٩۰-۹])([\\d٠-٩۰-۹]{4,7}(?:[.,][\\d٠-٩۰-۹]{1,2})?)(?![\\d٠-٩۰-۹])(\\s*${CURRENCY_SUFFIX}\\b|\\s*(?:جم|جنيه|جنية))`,
    "gi",
  );
  text = text.replace(amountWithCurrency, (_full, num, cur) =>
    preserve(`${num}${cur}`),
  );

  // Currency-prefixed amounts: "EGP 1500.00", "USD 2,500", "LE 4579"
  const currencyBeforeAmount = new RegExp(
    `(${CURRENCY_SUFFIX}\\s*)([\\d٠-٩۰-۹]{4,7}(?:[.,][\\d٠-٩۰-۹]{1,2})?)(?![\\d٠-٩۰-۹])`,
    "gi",
  );
  text = text.replace(currencyBeforeAmount, (_full, cur, num) =>
    preserve(`${cur}${num}`),
  );

  // Preserve 4-digit years inside explicit calendar dates (e.g. 2026-04-12 or 12/04/2026)
  text = text.replace(
    /\b((?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2})\b/g,
    (dateStr) => preserve(dateStr),
  );

  const TX_VERB =
    "(?:دفعت|دفع|صرفت|اشتريت|خصم|تم\\s+خصم|حولت|تحويل|استلمت|قبضت|سحبت|سحب|أودعت|اودعت|إيداع|ايداع|بمبلغ|مبلغ|قيمة|الإجمالي|الاجمالي|إجمالي|اجمالي|صافي(?:\\s+الفاتورة)?|المجموع|السعر|الخصم|الضريبة|paid|pay|spent|spend|bought|charged|debited|credited|received|withdrew|withdrawal|sent|transferred|amount|grand\\s+total|sub\\s*total|subtotal|total|net|price|tax|vat|discount)";
  const amountAfterVerb = new RegExp(
    `(${TX_VERB}\\s*[:\\-]?\\s+(?:مبلغ\\s+)?)([\\d٠-٩۰-۹]{4,7}(?:[.,][\\d٠-٩۰-۹]{1,2})?)(?![\\d٠-٩۰-۹])`,
    "gi",
  );
  text = text.replace(amountAfterVerb, (_full, verb, num) =>
    `${verb}${preserve(num)}`,
  );

  // Amount directly before a merchant preposition: "1500 عند كارفور", "2500 at Carrefour"
  const amountBeforeMerchant = new RegExp(
    `(?<![\\d٠-٩۰-۹])([\\d٠-٩۰-۹]{4,7}(?:[.,][\\d٠-٩۰-۹]{1,2})?)(\\s+(?:عند|في|لدى|at|to|for)\\s+)`,
    "gi",
  );
  text = text.replace(amountBeforeMerchant, (_full, num, prep) =>
    `${preserve(num)}${prep}`,
  );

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

/**
 * AI-Powered SMS / Bank Notification Analyzer
 *
 * Uses ultra-high-quota background models (Gemma 4 31B / 26B -> Gemini 3.5/3.1 Flash Lite)
 * so analyzing bank SMS notifications never eats into the user's 20-RPD flagship chat quota.
 *
 * Capabilities:
 * 1. Filters out non-transaction noise (OTPs, declined/failed alerts, marketing promos, login alerts).
 * 2. Detects ATM cash withdrawals and proposes a Wallet Transfer (Bank/Card -> Cash).
 * 3. Recognizes merchants, institutions, services, and transfer recipients from cryptic POS/bank strings.
 * 4. Matches the user's real Categories, Budgets, and Wallets.
 * 5. Falls back seamlessly to upgraded offline regex parsing if offline or timed out.
 */

import { Budget, ParsedTransaction, TransactionType, WalletAccount } from "../../../shared/types";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { generateStructuredAIResponse, isOnline } from "../../../infrastructure/ai/aiService";
import { HIGH_QUOTA_BACKGROUND_MODELS } from "../../../infrastructure/ai/geminiQuotaService";
import { redactFinancialText, wrapUntrustedData } from "../../../shared/utils";
import { resolveWithLearnedRules } from "../../transactions/services/learningRulesService";
import { SmsDetectorConfig, getCachedConfig } from "./smsConfigService";
import {
  detectNonTransactionReason,
  hasAtmWithdrawalKeywords,
  parseAtmTransferSms,
  parseSmsTransaction,
  resolveSmsWallets,
} from "./smsParser";

export interface AiSmsAnalysisInput {
  sender: string;
  body: string;
  timestamp?: number;
  categories?: { id: string; name: string; type?: string }[];
  budgets?: Record<string, Budget> | Budget[] | null;
  wallets?: WalletAccount[];
  config?: SmsDetectorConfig;
  timeoutMs?: number;
}

export interface AiSmsAnalysisResult {
  transaction: ParsedTransaction | null;
  analyzedByAI: boolean;
  isAtm: boolean;
  rejectedReason?: string;
}

interface RawAiSmsJson {
  isFinancialTransaction?: boolean;
  rejectionReason?: string | null;
  kind?: "expense" | "income" | "atm_withdrawal" | "transfer";
  amount?: number | string | null;
  currency?: string | null;
  entityName?: string | null;
  serviceType?: string | null;
  description?: string | null;
  note?: string | null;
  categoryId?: string | null;
  categoryHint?: string | null;
  sourceWalletId?: string | null;
  destinationWalletId?: string | null;
  confidence?: number;
}

const AI_SMS_SYSTEM_PROMPT = `You are an expert Egyptian banking, InstaPay, & e-wallet SMS and App Notification analyzer for a personal finance app (Financy).
Your job is to accurately classify incoming bank/InstaPay/wallet SMS & push notifications in Arabic or English and return STRICT JSON ONLY (no markdown fences, no commentary).

CRITICAL RULES:
1. REJECT NON-TRANSACTIONS ("isFinancialTransaction": false):
   - OTP / verification / 3DS / activation codes (even if they mention an amount!).
   - Declined, failed, reversed, or insufficient-balance attempts.
   - InstaPay payment requests / collect requests ("طلب دفع", "طلب تحويل", "Payment request", "requested ... from you") that have NOT been paid yet!
   - Promotional offers, cashback ads, installment offers, loyalty points, password/login alerts, or balance-only inquiries.
2. INSTAPAY NOTIFICATIONS:
   - Outgoing transfer ("تم تحويل ...", "You sent ...", "Transfer to ... successful") -> kind: "expense", entityName: recipient name or IPA handle (e.g. "أحمد علي"), serviceType: "تحويل إنستاباي".
   - Incoming transfer ("تم استلام ...", "You received ...", "Money received from ...") -> kind: "income", entityName: sender name or IPA handle, serviceType: "تحويل وارد إنستاباي".
   - InstaPay bill payment ("تم دفع فاتورة ...", "Bill payment ...") -> kind: "expense", entityName: exact biller/utility name (e.g. "أورنج", "كهرباء جنوب القاهرة", "WE إنترنت"), serviceType: "دفع فواتير إنستاباي".
3. ATM CASH WITHDRAWALS ("kind": "atm_withdrawal"):
   - Any cash withdrawal from an ATM / ماكينة الصراف الآلي / سحب نقدي / سحب كاش.
   - This is moving money from the user's Bank/Card wallet into their Cash wallet (NOT an expense!).
   - Set "sourceWalletId" to the best matching Bank/Card wallet from the provided Wallets list, and "destinationWalletId" to the user's Cash wallet.
   - Set "entityName" to a clean label like "سحب ATM (البنك الأهلي)" and "serviceType" to "سحب نقدي من ATM".
3. ENTITY / MERCHANT / SERVICE RECOGNITION:
   - Decode cryptic POS, payment gateway, or bank codes into clean human-readable Arabic entity & service names!
   - Examples:
     * "FAWRY*ORANGE EGYPT" -> entityName: "أورنج", serviceType: "شحن وفواتير اتصالات", description: "أورنج - فاتورة/شحن"
     * "PAYMOB*TALABAT" -> entityName: "طلبات", serviceType: "توصيل أكل", description: "طلبات - أكل"
     * "CARREFOUR EGYPT" -> entityName: "كارفور", serviceType: "سوبر ماركت", description: "كارفور"
     * "UBER *TRIP" -> entityName: "أوبر", serviceType: "مواصلات", description: "أوبر - مشوار"
     * "INSTAPAY TO AHMED MOHAMED" -> entityName: "أحمد محمد", serviceType: "تحويل إنستاباي", description: "تحويل إلى أحمد محمد"
     * Government / utilities (كهرباء، غاز، مياه، مرور، مصر الرقمية، فوري) -> identify the exact authority/service clearly!
4. AMOUNT ACCURACY:
   - Extract ONLY the transaction amount — NEVER grab the remaining/available balance ("المتاح" / "الرصيد المتاح" / "Avail Bal")!
5. WALLET & CATEGORY MATCHING:
   - Pick "categoryId" ONLY from the provided Categories list (matching expense vs income type), or null if unsure.
   - Pick "sourceWalletId" ONLY from the provided Wallets list using card/bank hints (e.g. "مدفوعة مقدما"/Prepaid -> Prepaid wallet, "خصم مباشر"/Debit -> Debit wallet, "ميزة" -> Meza wallet, "فودافون كاش" -> Mobile Wallet).

RETURN STRICT JSON ONLY:
{
  "isFinancialTransaction": true,
  "rejectionReason": null,
  "kind": "expense" | "income" | "atm_withdrawal" | "transfer",
  "amount": 450.5,
  "currency": "EGP",
  "entityName": "كارفور",
  "serviceType": "سوبر ماركت",
  "description": "كارفور - سوبر ماركت",
  "note": "بطاقة ميزة الخصم المباشر",
  "categoryId": "exact_id_or_null",
  "categoryHint": "سوبر ماركت",
  "sourceWalletId": "exact_wallet_id_or_null",
  "destinationWalletId": "exact_wallet_id_or_null",
  "confidence": 0.95
}`;

function extractFirstJsonObject(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return cleaned.slice(start, end + 1);
  }
  return cleaned;
}

function parseNumericAmount(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
  if (typeof val === "string") {
    const western = val
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .trim();
    // Preserve decimal comma ("12,50" -> "12.50") while stripping thousands commas ("1,250.00")
    const normalized = /^\d+,\d{1,2}$/.test(western)
      ? western.replace(",", ".")
      : western.replace(/,/g, "");
    const num = parseFloat(normalized);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return undefined;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("AI SMS analysis timed out")), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function isSecretWalletAccount(w: WalletAccount | undefined | null): boolean {
  if (!w) return false;
  return Boolean(w.isSecret) || String(w.type || "").trim().toLowerCase() === "secret";
}

function isAmountGroundedInSmsBody(amount: number, body: string): boolean {
  if (!Number.isFinite(amount) || amount <= 0 || amount > 50_000_000) {
    return false;
  }
  const normalizedBody = body
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٬/g, ",")
    .replace(/٫/g, ".");
  const matches = normalizedBody.match(/\d[\d,.]*/g);
  // If the SMS body contains numeric tokens, the AI-extracted amount must match one of them
  // (preventing hallucinated amounts). If the body has no digits (e.g. Arabic number words),
  // accept the bounded positive AI amount.
  if (!matches || matches.length === 0) return true;
  for (const token of matches) {
    // Try both standard thousands+dot (1,250.50) and European/Arabic comma decimal (468,30)
    const variants: number[] = [];
    const standard = Number(token.replace(/,/g, ""));
    if (Number.isFinite(standard) && standard > 0) variants.push(standard);
    if (/^\d+,\d{1,2}$/.test(token)) {
      const commaDec = Number(token.replace(",", "."));
      if (Number.isFinite(commaDec) && commaDec > 0) variants.push(commaDec);
    }
    if (variants.some((v) => Math.abs(v - amount) <= 0.015)) {
      return true;
    }
  }
  return false;
}

/**
 * Pure normalizer turning parsed AI JSON + user catalogs into a validated ParsedTransaction.
 * Exported for deterministic unit testing.
 */
export function normalizeAiSmsOutput(
  extracted: RawAiSmsJson,
  input: {
    sender: string;
    body: string;
    referenceDate: Date;
    categories: { id: string; name: string; type?: string }[];
    budgets?: Record<string, Budget> | Budget[] | null;
    wallets: WalletAccount[];
    config: SmsDetectorConfig;
  },
): AiSmsAnalysisResult {
  const proposeAtmTransfers = input.config.proposeAtmTransfers ?? true;

  if (extracted.isFinancialTransaction === false) {
    return {
      transaction: null,
      analyzedByAI: true,
      isAtm: false,
      rejectedReason:
        (typeof extracted.rejectionReason === "string" && extracted.rejectionReason.trim()) ||
        "Non-financial bank alert ignored by AI",
    };
  }

  const amount = parseNumericAmount(extracted.amount);
  if (!amount || !isAmountGroundedInSmsBody(amount, input.body)) {
    return {
      transaction: null,
      analyzedByAI: true,
      isAtm: extracted.kind === "atm_withdrawal",
      rejectedReason: !amount
        ? "No valid transaction amount found"
        : "AI-extracted amount did not match any figure in the SMS body",
    };
  }

  const isAtm =
    extracted.kind === "atm_withdrawal" ||
    hasAtmWithdrawalKeywords(input.body, input.config);

  if (isAtm && !proposeAtmTransfers && input.config.ignoreAtmWithdrawals) {
    return {
      transaction: null,
      analyzedByAI: true,
      isAtm: true,
      rejectedReason: "ATM cash withdrawal ignored by policy",
    };
  }

  const validWalletIds = new Set(
    input.wallets
      .filter((w) => w && !w.deleted && !w.archived && !isSecretWalletAccount(w))
      .map((w) => w.id),
  );
  const walletHints = resolveSmsWallets(input.sender, input.body, input.wallets);

  let sourceWalletId =
    typeof extracted.sourceWalletId === "string" && validWalletIds.has(extracted.sourceWalletId)
      ? extracted.sourceWalletId
      : walletHints.sourceWalletId;

  let destinationWalletId =
    typeof extracted.destinationWalletId === "string" &&
    validWalletIds.has(extracted.destinationWalletId)
      ? extracted.destinationWalletId
      : undefined;

  let txType: TransactionType;
  if (isAtm && proposeAtmTransfers) {
    txType = "transfer";
    destinationWalletId = destinationWalletId || walletHints.cashWalletId || "default_cash";
    if (sourceWalletId && sourceWalletId === destinationWalletId) {
      const altSource = input.wallets.find(
        (w) => !w.deleted && !w.archived && !isSecretWalletAccount(w) && w.id !== destinationWalletId,
      );
      sourceWalletId = altSource?.id;
    }
  } else if (extracted.kind === "transfer" && destinationWalletId && destinationWalletId !== sourceWalletId) {
    txType = "transfer";
  } else if (extracted.kind === "income") {
    txType = "income";
  } else {
    txType = "expense";
  }

  const entityName =
    typeof extracted.entityName === "string" && extracted.entityName.trim()
      ? extracted.entityName.trim()
      : undefined;
  const serviceType =
    typeof extracted.serviceType === "string" && extracted.serviceType.trim()
      ? extracted.serviceType.trim()
      : undefined;

  let description =
    typeof extracted.description === "string" && extracted.description.trim()
      ? extracted.description.trim()
      : entityName || (isAtm ? "سحب ATM → كاش" : "Bank SMS Transaction");

  if (txType === "transfer" && isAtm) {
    const fromWallet = input.wallets.find((w) => w.id === sourceWalletId);
    const toWallet = input.wallets.find((w) => w.id === destinationWalletId);
    if (fromWallet && toWallet && !description.includes("→")) {
      description = `سحب ATM: ${fromWallet.name} → ${toWallet.name}`;
    }
  }

  const validCategoryIds = new Set(input.categories.map((c) => c.id));
  let categoryId: string | undefined;
  let categoryHint =
    typeof extracted.categoryHint === "string" && extracted.categoryHint.trim()
      ? extracted.categoryHint.trim()
      : serviceType;

  if (txType !== "transfer") {
    if (typeof extracted.categoryId === "string" && validCategoryIds.has(extracted.categoryId)) {
      categoryId = extracted.categoryId;
    } else if (categoryHint) {
      const lowerHint = categoryHint.toLowerCase();
      const matchedCat = input.categories.find(
        (c) =>
          c.name.toLowerCase() === lowerHint ||
          c.name.toLowerCase().includes(lowerHint) ||
          lowerHint.includes(c.name.toLowerCase()),
      );
      if (matchedCat) categoryId = matchedCat.id;
    }
  }

  let budgetId: string | undefined;
  if (categoryId && txType === "expense" && input.budgets) {
    const matchedBudget = findMatchingBudgetForCategory(input.budgets, categoryId);
    if (matchedBudget) budgetId = matchedBudget.id;
  }

  const noteParts: string[] = [];
  if (typeof extracted.note === "string" && extracted.note.trim()) {
    noteParts.push(extracted.note.trim());
  }
  if (serviceType && !description.includes(serviceType)) {
    noteParts.push(serviceType);
  }

  const confidence =
    typeof extracted.confidence === "number" &&
    Number.isFinite(extracted.confidence) &&
    extracted.confidence > 0
      ? Math.min(1, Math.max(0.5, extracted.confidence))
      : 0.94;

  return {
    transaction: {
      amount,
      type: txType,
      description,
      entityName,
      serviceType,
      note: noteParts.length > 0 ? noteParts.join(" • ") : undefined,
      categoryId,
      budgetId,
      categoryHint,
      accountId: sourceWalletId,
      toAccountId: txType === "transfer" ? destinationWalletId : undefined,
      sender: input.sender,
      isAtmWithdrawal: isAtm,
      parsedByAI: true,
      date: input.referenceDate,
      confidence,
      rawText: input.body.trim(),
    },
    analyzedByAI: true,
    isAtm,
  };
}

function runOfflineFallback(
  input: AiSmsAnalysisInput,
  config: SmsDetectorConfig,
  referenceDate: Date,
): AiSmsAnalysisResult {
  const categories = input.categories || [];
  const wallets = input.wallets || [];
  const nonTxReason = detectNonTransactionReason(input.body);
  if (nonTxReason) {
    return {
      transaction: null,
      analyzedByAI: false,
      isAtm: false,
      rejectedReason: nonTxReason,
    };
  }

  const isAtm = hasAtmWithdrawalKeywords(input.body, config);
  const proposeAtmTransfers = config.proposeAtmTransfers ?? true;

  if (isAtm && proposeAtmTransfers) {
    const atmTransfer = parseAtmTransferSms(
      input.sender,
      input.body,
      wallets,
      config,
      referenceDate,
    );
    if (atmTransfer) {
      atmTransfer.sender = input.sender;
    }
    return {
      transaction: atmTransfer,
      analyzedByAI: false,
      isAtm: true,
      rejectedReason: atmTransfer ? undefined : "Could not extract ATM withdrawal amount",
    };
  }

  const parsed = parseSmsTransaction(
    input.body,
    categories,
    input.budgets,
    undefined,
    config,
    referenceDate,
  );

  if (parsed) {
    parsed.sender = input.sender;
  }

  if (parsed && wallets.length > 0) {
    const walletHints = resolveSmsWallets(input.sender, input.body, wallets);
    if (walletHints.sourceWalletId) {
      parsed.accountId = walletHints.sourceWalletId;
    }
  }

  return {
    transaction: parsed,
    analyzedByAI: false,
    isAtm,
    rejectedReason: parsed
      ? undefined
      : isAtm
        ? "ATM cash withdrawal ignored by policy"
        : "Could not parse transaction from SMS",
  };
}

/**
 * Builds the strictly redacted, secret-excluded, prompt-injection-delimited payload
 * sent to cloud AI ONLY when the user explicitly opted into Cloud SMS Analysis.
 */
export function buildRedactedSmsAiPrompt(input: {
  sender: string;
  body: string;
  wallets: WalletAccount[];
  categories: { id: string; name: string; type?: string }[];
}): string {
  const visibleWallets = input.wallets
    .filter((w) => w && !w.deleted && !w.archived && !isSecretWalletAccount(w))
    .slice(0, 12)
    .map((w) => ({ id: w.id, name: w.name, type: w.type }));

  const compactCategories = input.categories
    .slice(0, 35)
    .map((c) => ({ id: c.id, name: c.name, ...(c.type ? { type: c.type } : {}) }));

  const redactedBody = redactFinancialText(input.body);
  return JSON.stringify({
    sender: input.sender.slice(0, 40),
    smsText: wrapUntrustedData("sms_body", redactedBody, 500),
    wallets: visibleWallets,
    categories: compactCategories,
  });
}

/**
 * Main entry point for analyzing an incoming bank SMS notification.
 * Local-first ALWAYS: deterministic local parsing runs first; cloud AI runs ONLY on
 * explicit user opt-in (`aiAnalysisEnabled === true`) with strict PII/digit redaction
 * when local parsing is ambiguous.
 */
export async function analyzeSmsMessage(
  input: AiSmsAnalysisInput,
): Promise<AiSmsAnalysisResult> {
  const config = input.config || getCachedConfig();
  const referenceDate = input.timestamp ? new Date(input.timestamp) : new Date();
  const categories = input.categories || [];
  const wallets = input.wallets || [];

  // Fast local rejection of obvious OTP / declined / promo alerts (saves API calls + instant response)
  const localReject = detectNonTransactionReason(input.body);
  if (localReject) {
    return {
      transaction: null,
      analyzedByAI: false,
      isAtm: false,
      rejectedReason: localReject,
    };
  }

  // Always run local deterministic parser first
  const localResult = runOfflineFallback(input, config, referenceDate);

  // Apply on-device learned merchant & sender rules BEFORE any cloud AI call!
  // If learned rules already resolve the category (and wallet), cloud AI must NOT fire.
  const applyLearnedRules = async (
    tx: ParsedTransaction,
    fromAiOnly: boolean,
  ): Promise<void> => {
    try {
      const entity = tx.entityName?.trim();
      const merchantLookup =
        entity && !/^(?:إنستاباي|انستاباي|instapay)$/i.test(entity)
          ? entity
          : tx.description || entity;
      const ruleDecision = await resolveWithLearnedRules({
        description: merchantLookup,
        sender: input.sender,
        isForeignCurrency: tx.isForeignCurrency,
        parsedCategoryId: tx.categoryId,
        parsedWalletId: tx.accountId,
        fromAiOnly,
      });
      if (ruleDecision.categoryId) {
        tx.categoryId = ruleDecision.categoryId;
        if (tx.type === "expense" && input.budgets && !tx.budgetId) {
          const matchedBudget = findMatchingBudgetForCategory(input.budgets, ruleDecision.categoryId);
          if (matchedBudget) tx.budgetId = matchedBudget.id;
        }
      }
      if (ruleDecision.walletId) {
        tx.accountId = ruleDecision.walletId;
      }
      if (!fromAiOnly) {
        tx.confidence = Math.max(tx.confidence || 0, ruleDecision.confidence);
      }
    } catch {
      // Non-fatal in minimal test environments where SQLite tables are not initialized
    }
  };

  if (localResult.transaction) {
    await applyLearnedRules(localResult.transaction, false);
  }

  // Cloud AI is opt-in ONLY (default false)
  const aiEnabled = config.aiAnalysisEnabled === true;
  if (!aiEnabled) {
    return localResult;
  }

  // If local parser + learned rules already achieved category resolution (or ATM transfer), skip cloud AI
  if (
    localResult.transaction &&
    !localResult.transaction.isForeignCurrency &&
    (localResult.isAtm || Boolean(localResult.transaction.categoryId))
  ) {
    return localResult;
  }

  // Only attempt cloud AI fallback when online
  let online = false;
  try {
    online = await isOnline();
  } catch {
    online = false;
  }

  if (!online) {
    return localResult;
  }

  try {
    const userPrompt = buildRedactedSmsAiPrompt({
      sender: input.sender,
      body: input.body,
      wallets,
      categories,
    });

    const rawResponse = await withTimeout(
      generateStructuredAIResponse(AI_SMS_SYSTEM_PROMPT, userPrompt, {
        preferredModels: [...HIGH_QUOTA_BACKGROUND_MODELS],
      }),
      input.timeoutMs ?? 9000,
    );

    const parsedJson = JSON.parse(extractFirstJsonObject(rawResponse)) as RawAiSmsJson;
    const aiResult = normalizeAiSmsOutput(parsedJson, {
      sender: input.sender,
      body: input.body,
      referenceDate,
      categories,
      budgets: input.budgets,
      wallets,
      config,
    });
    // C1: sender/merchant rules are consulted even when the local parse was
    // null (the common AI path) and merged into the AI result — a learned
    // sender wallet/category beats the AI guess. Tier stays AI-only low.
    if (aiResult.transaction) {
      // AI normalization drops reference/currency the local parser found;
      // losing them breaks reference dedupe and foreign-currency review.
      if (localResult.transaction) {
        aiResult.transaction.reference =
          aiResult.transaction.reference || localResult.transaction.reference;
        aiResult.transaction.currency =
          aiResult.transaction.currency || localResult.transaction.currency;
        aiResult.transaction.isForeignCurrency =
          aiResult.transaction.isForeignCurrency ||
          localResult.transaction.isForeignCurrency;
      }
      await applyLearnedRules(aiResult.transaction, true);
      return aiResult;
    }
    // AI rejection (isFinancialTransaction:false / no amount) must not
    // discard a valid deterministic local parse: everything routes to
    // Pending Review, so a rescued capture costs one dismiss, while a
    // discarded one is unrecoverable.
    if (localResult.transaction) {
      return localResult;
    }
    return aiResult;
  } catch (err) {
    console.warn("[AiSmsAnalyzer] AI analysis unavailable, using offline fallback:", err);
    return localResult;
  }
}

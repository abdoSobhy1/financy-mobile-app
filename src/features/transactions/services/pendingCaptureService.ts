import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import type { Budget, Category, ParsedTransaction } from "../../../shared/types";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { detectCategory, parseVoiceInput } from "../../voice/services/voiceParser";
import { findPrimaryCashWallet } from "../../wallets/services/widgetDataService";
import {
  enqueuePendingProposal,
  enqueuePendingProposalIdempotent,
  resolveWithLearnedRules,
  type PendingProposal,
} from "./learningRulesService";

export interface NotificationQuickReplyResult {
  ok: boolean;
  created: PendingProposal[];
  reason?: "EMPTY_TEXT" | "NO_AMOUNT_FOUND";
}

const BILINGUAL_CATEGORY_GROUPS: ReadonlyArray<{
  inputTokens: string[];
  categoryTokens: string[];
}> = [
  {
    inputTokens: ["مواصلات", "اوبر", "أوبر", "ان درايف", "اندرايف", "كريم", "تاكسي", "مترو", "بنزين", "ميكروباص", "اتوبيس", "أتوبيس", "transport", "uber", "careem", "taxi", "fuel", "metro", "bus", "commute"],
    categoryTokens: ["transport", "transportation", "commute", "travel", "مواصلات", "نقل", "تنقل"],
  },
  {
    inputTokens: ["أكل", "اكل", "غداء", "غدا", "فطار", "عشاء", "عشا", "مطعم", "سندوتش", "شاورما", "كشري", "بيتزا", "برجر", "food", "lunch", "dinner", "breakfast", "dining", "restaurant"],
    categoryTokens: ["food", "dining", "restaurant", "meals", "أكل", "اكل", "طعام", "مطاعم", "فطار", "غداء"],
  },
  {
    inputTokens: ["قهوة", "قهوه", "كافيه", "شاي", "نسكافيه", "عصير", "مشروبات", "coffee", "cafe", "tea", "drinks", "starbucks"],
    categoryTokens: ["coffee", "cafe", "drinks", "beverage", "قهوة", "قهوه", "كافيه", "مشروبات"],
  },
  {
    inputTokens: ["سوبر ماركت", "بقالة", "مشتريات", "كارفور", "لبس", "هدوم", "ملابس", "shopping", "grocery", "groceries", "market", "supermarket", "carrefour"],
    categoryTokens: ["shopping", "groceries", "market", "مشتريات", "تسوق", "سوبر ماركت", "بقالة"],
  },
  {
    inputTokens: ["فاتورة", "فواتير", "كهرباء", "كهربا", "غاز", "مياه", "مية", "انترنت", "نت", "شحن", "باقة", "ايجار", "إيجار", "bill", "bills", "rent", "internet", "electricity", "utilities"],
    categoryTokens: ["bills", "utilities", "rent", "subscriptions", "فواتير", "إيجار", "ايجار", "اشتراكات"],
  },
  {
    inputTokens: ["دواء", "دوا", "صيدلية", "دكتور", "كشف", "علاج", "تحليل", "pharmacy", "medicine", "doctor", "health", "medical"],
    categoryTokens: ["health", "medical", "pharmacy", "صحة", "علاج", "دواء", "صيدلية"],
  },
];

export function matchCategoryBilingual(
  text: string,
  categories: Array<{ id: string; name: string; type?: string; deleted?: boolean }>,
  txType: "income" | "expense",
): string | undefined {
  const norm = (text || "").toLowerCase().trim();
  if (!norm) return undefined;
  const eligible = categories.filter(
    (c) => c && !c.deleted && (!c.type || c.type === txType),
  );
  for (const group of BILINGUAL_CATEGORY_GROUPS) {
    if (group.inputTokens.some((tok) => norm.includes(tok))) {
      const hit = eligible.find((c) => {
        const cname = c.name.toLowerCase();
        return group.categoryTokens.some((ct) => cname.includes(ct));
      });
      if (hit) return hit.id;
    }
  }
  return undefined;
}

function formatPendingSourceNote(source: string, sender?: string | null): string {
  switch (source) {
    case "notification_reply":
      return "Quick log from notification";
    case "sms":
      return sender ? `From SMS (${sender})` : "From bank SMS";
    case "app_notification":
      return sender ? `From notification (${sender})` : "From bank notification";
    case "widget":
      return "Quick log from widget";
    case "share":
      return "From shared text";
    default:
      return sender ? `Detected from ${sender}` : "Pending review";
  }
}

/**
 * Parses a natural Arabic/English notification direct-reply string (e.g. "مواصلات 70",
 * "70 coffee", "غداء 120 و قهوة 45"), enriches every entry with learned rules +
 * category + matching budget + default cash wallet, and stores them strictly in
 * pending_proposals (never auto-saving directly to transactions).
 */
export async function enqueueNotificationQuickReplyToPending(
  rawText: string,
  now: Date = new Date(),
  responseKey?: string,
): Promise<NotificationQuickReplyResult> {
  const cleaned = (rawText || "").trim();
  if (!cleaned) {
    return { ok: false, created: [], reason: "EMPTY_TEXT" };
  }

  await DatabaseManager.getInstance().init();
  const [allCategories, allBudgets, allWallets, recentTransactions, settings] =
    await Promise.all([
      db.categories.getAllCategories().catch(() => [] as Category[]),
      db.budgets.getAllBudgets().catch(() => [] as Budget[]),
      db.wallets.getAllWallets().catch(() => []),
      db.transactions.getRecentTransactions(50, false).catch(() => []),
      db.settings.getSettings().catch(() => null),
    ]);

  const activeCategories = allCategories.filter((c) => c && !c.deleted);
  const categoriesMap: Record<string, Category> = {};
  for (const c of activeCategories) {
    categoriesMap[c.id] = c;
  }
  const activeBudgets = allBudgets.filter((b) => b && !b.deleted);
  const cashWallet = findPrimaryCashWallet(allWallets);
  const defaultWalletId = cashWallet?.id || "default_cash";
  const currency = (settings?.currency || "EGP").toUpperCase();

  const parsedEntries = parseVoiceInput(
    cleaned,
    activeCategories,
    undefined,
    activeBudgets.map((b) => ({ id: b.id, categoryId: b.categoryId })),
    recentTransactions,
  ).filter((entry) => Number.isFinite(entry.amount) && (entry.amount || 0) > 0);

  if (parsedEntries.length === 0) {
    return { ok: false, created: [], reason: "NO_AMOUNT_FOUND" };
  }

  const created: PendingProposal[] = [];
  const nowMs = now.getTime();

  for (let idx = 0; idx < parsedEntries.length; idx += 1) {
    const entry = parsedEntries[idx];
    const txType: "income" | "expense" = entry.type === "income" ? "income" : "expense";
    const lookupText = entry.entityName || entry.description || cleaned;
    let categoryId =
      entry.categoryId ||
      detectCategory(lookupText, categoriesMap, recentTransactions) ||
      matchCategoryBilingual(lookupText, activeCategories, txType);
    let walletId = entry.accountId || defaultWalletId;
    let confidence = entry.confidence ?? 0.65;

    try {
      const decision = await resolveWithLearnedRules({
        description: entry.entityName || entry.description,
        parsedCategoryId: categoryId,
        parsedWalletId: walletId,
        type: entry.type || "expense",
      });
      if (decision.categoryId) categoryId = decision.categoryId;
      if (decision.walletId) walletId = decision.walletId;
      confidence = decision.confidence;
    } catch {
      // Non-fatal in mock/lightweight environments
    }

    const matchedBudget =
      txType === "expense" && categoryId
        ? findMatchingBudgetForCategory(activeBudgets, categoryId)
        : undefined;

    const enriched: ParsedTransaction = {
      ...entry,
      type: txType,
      categoryId,
      budgetId: entry.budgetId || matchedBudget?.id,
      accountId: walletId,
      currency: entry.currency || currency,
      confidence,
      date: now,
      rawText: "",
    };

    const proposal = responseKey
      ? (
          await enqueuePendingProposalIdempotent({
            source: "notification_reply",
            parsed: enriched,
            possibleDuplicate: false,
            now: nowMs,
            dedupeFingerprint: `notif_reply::${responseKey}::${idx}`,
          })
        ).proposal
      : await enqueuePendingProposal({
          source: "notification_reply",
          parsed: enriched,
          possibleDuplicate: false,
          now: nowMs,
        });
    created.push(proposal);
  }

  return { ok: true, created };
}

/**
 * Maps stored pending_proposals into VoiceVerify-compatible ParsedTransaction entries
 * with pre-filled category, budget (auto-matched if missing), wallet, and proposalId.
 */
export function mapPendingProposalsToVerifyEntries(
  proposals: PendingProposal[],
  budgets: Budget[] = [],
): Array<Omit<ParsedTransaction, "date"> & { date?: string }> {
  const activeBudgets = budgets.filter((b) => b && !b.deleted);
  return proposals.map((p) => {
    const matchedBudget =
      p.type === "expense" && !p.budgetId && p.categoryId
        ? findMatchingBudgetForCategory(activeBudgets, p.categoryId)
        : undefined;
    return {
      amount: p.amount,
      type: p.type,
      description: p.description,
      categoryId: p.categoryId || undefined,
      budgetId: p.budgetId || matchedBudget?.id || undefined,
      accountId: p.walletId || "default_cash",
      toAccountId: p.toAccountId || undefined,
      currency: p.currency,
      isForeignCurrency: Boolean(p.foreignCurrency),
      possibleDuplicate: p.possibleDuplicate,
      sender: p.sender || undefined,
      reference: p.reference || undefined,
      proposalId: p.id,
      date: p.date,
      confidence: p.confidence,
      note: formatPendingSourceNote(p.source, p.sender),
      rawText: "",
    };
  });
}

export interface PendingConfirmPayload {
  amount: string;
  type: "income" | "expense" | "transfer";
  description: string;
  date: Date;
  categoryId?: string;
  budgetId?: string;
  note: string;
  merchant?: string;
  sender?: string;
  accountId?: string;
  toAccountId?: string;
  proposalId?: string;
  reference?: string;
}

/**
 * Builds the exact confirm payload for a pending/verified entry, preserving
 * transfer semantics (source wallet debited, destination wallet credited,
 * no category or budget so transfers never count in expenses/budgets).
 */
export function buildPendingConfirmPayload(params: {
  entry: ParsedTransaction;
  resolvedCategoryId?: string;
  resolvedBudgetId?: string;
  resolvedDescription: string;
  safeDate: Date;
  fallbackNote?: string;
  formatAmount: (value?: number) => string;
  validWalletIds?: Set<string>;
}): { ok: true; payload: PendingConfirmPayload } | { ok: false; error: string } {
  const { entry, resolvedDescription, safeDate, fallbackNote = "", formatAmount, validWalletIds } = params;
  const txType: "income" | "expense" | "transfer" =
    entry.type === "transfer"
      ? "transfer"
      : entry.type === "income"
        ? "income"
        : "expense";

  if (txType === "transfer") {
    const srcWallet = (entry.accountId || "").trim();
    const dstWallet = (entry.toAccountId || "").trim();
    if (!srcWallet || !dstWallet) {
      return {
        ok: false,
        error: "Select both source and destination wallets for this transfer.",
      };
    }
    if (srcWallet === dstWallet) {
      return {
        ok: false,
        error: "Source and destination wallets must be different. Tap Edit to pick wallets.",
      };
    }
    if (
      validWalletIds &&
      validWalletIds.size > 0 &&
      (!validWalletIds.has(srcWallet) || !validWalletIds.has(dstWallet))
    ) {
      return {
        ok: false,
        error: "Selected wallet is missing or unavailable. Tap Edit to pick valid wallets.",
      };
    }
    return {
      ok: true,
      payload: {
        amount: formatAmount(entry.amount),
        type: "transfer",
        description: resolvedDescription || "Transfer",
        date: safeDate,
        categoryId: undefined,
        budgetId: undefined,
        note: entry.note || fallbackNote,
        merchant: entry.entityName || entry.description,
        sender: entry.sender,
        accountId: srcWallet,
        toAccountId: dstWallet,
        proposalId: entry.proposalId,
        reference: entry.reference,
      },
    };
  }

  if (!params.resolvedCategoryId) {
    return {
      ok: false,
      error: "Please select or create a category before saving.",
    };
  }

  return {
    ok: true,
    payload: {
      amount: formatAmount(entry.amount),
      type: txType,
      description:
        resolvedDescription || (txType === "income" ? "Income" : "Expense"),
      date: safeDate,
      categoryId: params.resolvedCategoryId,
      budgetId: txType === "expense" ? params.resolvedBudgetId : undefined,
      note: entry.note || fallbackNote,
      merchant: entry.entityName || entry.description,
      sender: entry.sender,
      accountId: entry.accountId,
      proposalId: entry.proposalId,
      reference: entry.reference,
    },
  };
}

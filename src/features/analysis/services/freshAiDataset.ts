import { db } from "../../../infrastructure/database/repositories";
import type { FinancialQueryDataset } from "../model/financialQueryEngine";

/**
 * Loads the AI dataset fresh from SQLite at send/connect time.
 *
 * The chat, analysis, and live-voice hooks keep transactions in state that
 * starts as [] and fills asynchronously; on the first session after launch
 * (especially the lazily mounted live-voice host) a send/connect could race
 * that load and build context from an empty dataset, so the AI answered as
 * if the user had no transactions. Callers must await this instead of
 * trusting possibly-empty in-memory state. Each piece falls back to the
 * caller's current value if its query fails, so a DB hiccup degrades to the
 * old behaviour rather than blocking the send.
 */
export async function loadFreshAiDataset(
  fallback: FinancialQueryDataset,
): Promise<FinancialQueryDataset> {
  const [transactions, categories, budgets, debts, debtPayments, wallets, settings] =
    await Promise.all([
      db.transactions.getAllTransactions().catch(() => fallback.transactions),
      db.categories.getAllCategories().catch(() => fallback.categories),
      db.budgets.getAllBudgets().catch(() => fallback.budgets),
      db.debts.getAllDebts().catch(() => fallback.debts),
      db.debts.getPaymentHistory().catch(() => fallback.debtPayments),
      db.wallets
        .getAllWallets({ includeArchived: true, includeDeleted: true })
        .catch(() => fallback.wallets),
      db.settings.getSettings().catch(() => null),
    ]);
  return {
    ...fallback,
    transactions,
    categories,
    budgets,
    debts,
    debtPayments,
    wallets,
    currency: settings?.currency || fallback.currency,
    billingPeriodStartDay:
      typeof settings?.billingPeriodStartDay === "number"
        ? settings.billingPeriodStartDay
        : fallback.billingPeriodStartDay,
  };
}

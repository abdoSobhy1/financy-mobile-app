import { NativeModules, Platform } from "react-native";
import { endOfDay, startOfDay, subDays } from "date-fns";
import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import { registerTransactionWriteListener } from "../../transactions/repositories/transactionsRepository";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { Category, WalletAccount } from "../../../shared/types";
import {
  calculateSafeToSpend,
  formatCompactNumber,
  fromMinorUnits,
  getCurrencySymbol,
  getDateRangeForBillingPeriod,
  normalizeMoney,
  sumMoney,
  toMinorUnits,
} from "../../../shared/utils";

export interface WidgetCategoryChip {
  id: string;
  name: string;
  icon: string;
  typicalAmount?: number;
}

export interface WidgetSnapshot {
  todaySpent: number;
  todaySpentFormatted: string;
  safeToSpend: number;
  safeToSpendFormatted: string;
  remainingBudget: number;
  daysLeftInPeriod: number;
  cashBalance: number;
  cashBalanceFormatted: string;
  hasCashWallet: boolean;
  cashWalletId: string | null;
  cashWalletName: string;
  currencyCode: string;
  currencyShortLabel: string;
  useArabicIndic: boolean;
  presetAmounts: number[];
  topCategories: WidgetCategoryChip[];
  updatedAt: number;
  dateKey: string;
}

export interface WidgetQuickLogInput {
  amount: number | string;
  categoryId?: string;
  categoryName?: string;
  now?: Date;
}

export interface WidgetQuickLogResult {
  ok: boolean;
  debounced?: boolean;
  error?: "NO_CASH_WALLET" | "INVALID_AMOUNT" | "PERSIST_FAILED";
  transactionId?: string;
  amount?: number;
  amountFormatted?: string;
  categoryName?: string;
  snapshot?: WidgetSnapshot;
}

export const DEFAULT_CASH_WIDGET_CATEGORIES: ReadonlyArray<{
  fallbackId: string;
  name: string;
  icon: string;
  matchTokens: string[];
}> = [
  { fallbackId: "widget_default_food", name: "Food", icon: "fast-food", matchTokens: ["food", "dining", "restaurant", "أكل", "اكل", "طعام", "مطعم", "غداء", "فطار"] },
  { fallbackId: "widget_default_transport", name: "Transport", icon: "car", matchTokens: ["transport", "uber", "taxi", "fuel", "مواصلات", "نقل", "أوبر", "بنزين", "تاكسي"] },
  { fallbackId: "widget_default_coffee", name: "Coffee", icon: "cafe", matchTokens: ["coffee", "cafe", "drinks", "قهوة", "قهوه", "كافيه", "مشروبات", "شاي"] },
  { fallbackId: "widget_default_shopping", name: "Shopping", icon: "cart", matchTokens: ["shopping", "groceries", "market", "مشتريات", "تسوق", "سوبر ماركت", "بقالة"] },
];

export const DEFAULT_WIDGET_AMOUNTS = [20, 50, 100];

const DOUBLE_TAP_DEBOUNCE_MS = 1500;
let lastQuickLogGuard: { key: string; timestamp: number; transactionId: string } | null = null;
let pendingWidgetRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let suppressWriteListenerRefreshCount = 0;

export function resetWidgetDebounceForTests(): void {
  lastQuickLogGuard = null;
}

function getLocalDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getShortCurrencyLabel(currencyCode: string): string {
  const upper = (currencyCode || "EGP").toUpperCase();
  if (upper === "EGP" || upper === "SAR" || upper === "AED") return upper;
  return getCurrencySymbol(upper).trim();
}

export function findPrimaryCashWallet(wallets: WalletAccount[]): WalletAccount | null {
  const eligible = wallets.filter((w) => w && !w.deleted && !w.archived && !w.isSecret);
  return (
    eligible.find((w) => w.type === "cash" && w.id === "default_cash") ||
    eligible.find((w) => w.type === "cash") ||
    eligible.find((w) => w.id === "default_cash") ||
    null
  );
}

function resolveTopCategoriesForWidget(
  topCashRows: Array<{ categoryId: string; count: number; avgAmount: number }>,
  allCategories: Category[],
): WidgetCategoryChip[] {
  const expenseCategories = allCategories.filter((c) => c && !c.deleted && c.type === "expense");
  const byId = new Map(expenseCategories.map((c) => [c.id, c]));
  const picked: WidgetCategoryChip[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();

  for (const row of topCashRows) {
    if (picked.length >= 4) break;
    const cat = byId.get(row.categoryId);
    if (cat && !usedIds.has(cat.id)) {
      picked.push({
        id: cat.id,
        name: cat.name,
        icon: cat.icon || "pricetag",
        typicalAmount: row.avgAmount > 0 ? row.avgAmount : undefined,
      });
      usedIds.add(cat.id);
      usedNames.add(cat.name.trim().toLowerCase());
    }
  }

  for (const def of DEFAULT_CASH_WIDGET_CATEGORIES) {
    if (picked.length >= 4) break;
    const matched = expenseCategories.find((c) => {
      if (usedIds.has(c.id)) return false;
      const lower = c.name.toLowerCase();
      return def.matchTokens.some((tok) => lower.includes(tok.toLowerCase()));
    });
    if (matched) {
      picked.push({
        id: matched.id,
        name: matched.name,
        icon: matched.icon || def.icon,
      });
      usedIds.add(matched.id);
      usedNames.add(matched.name.trim().toLowerCase());
    } else if (!usedNames.has(def.name.toLowerCase())) {
      picked.push({
        id: def.fallbackId,
        name: def.name,
        icon: def.icon,
      });
      usedNames.add(def.name.toLowerCase());
    }
  }

  return picked.slice(0, 4);
}

/**
 * Computes the exact Android Widget snapshot using the same SQL aggregates,
 * billing cycle, safe-to-spend math, and secret/archived wallet exclusions as Dashboard.
 */
export async function computeWidgetSnapshot(now: Date = new Date()): Promise<WidgetSnapshot> {
  await DatabaseManager.getInstance().init();

  const [settings, allWallets, allBudgets, allCategories] = await Promise.all([
    db.settings.getSettings().catch(() => null),
    db.wallets.getAllWallets(),
    db.budgets.getAllBudgets(),
    db.categories.getAllCategories(),
  ]);

  const billingStartDay = settings?.billingPeriodStartDay ?? 1;
  const currencyCode = (settings?.currency || "EGP").toUpperCase();
  const useArabicIndic = Boolean((settings as any)?.language === "ar" && (settings as any)?.useArabicIndicDigits);
  const currentRange = getDateRangeForBillingPeriod(billingStartDay, now);
  const prevRange = getDateRangeForBillingPeriod(billingStartDay, subDays(currentRange.start, 1));

  const activeBudgets = allBudgets.filter((b) => b && !b.deleted);
  const aggregates = await db.transactions.getDashboardAggregates({
    startIso: currentRange.start.toISOString(),
    endIso: currentRange.end.toISOString(),
    prevStartIso: prevRange.start.toISOString(),
    prevEndIso: prevRange.end.toISOString(),
    todayStartIso: startOfDay(now).toISOString(),
    todayEndIso: endOfDay(now).toISOString(),
    wallets: allWallets,
    budgets: activeBudgets.map((b) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
  });

  const cashWallet = findPrimaryCashWallet(allWallets);
  const cashBalance = cashWallet
    ? normalizeMoney(aggregates.walletBalances[cashWallet.id] ?? cashWallet.initialBalance ?? 0)
    : 0;

  const daysLeftInPeriod = Math.max(
    1,
    Math.ceil((currentRange.end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)),
  );
  const totalBudget = sumMoney(activeBudgets, (b) => b.amount);
  const safe = calculateSafeToSpend({
    totalBudget,
    budgetedExpenses: aggregates.budgetedExpenses,
    netBalance: aggregates.balance,
    daysLeftInPeriod,
  });

  const topCashRows = cashWallet
    ? await db.transactions.getTopCashCategoryIds(cashWallet.id, 4)
    : [];
  const topCategories = resolveTopCategoriesForWidget(topCashRows, allCategories);

  const todaySpent = normalizeMoney(aggregates.todayExpenses);

  return {
    todaySpent,
    todaySpentFormatted: formatCompactNumber(todaySpent, { useArabicIndic, maxCompact: true }),
    safeToSpend: safe.dailySafeToSpend,
    safeToSpendFormatted: formatCompactNumber(safe.dailySafeToSpend, { useArabicIndic, maxCompact: true }),
    remainingBudget: safe.remainingBudget,
    daysLeftInPeriod,
    cashBalance,
    cashBalanceFormatted: formatCompactNumber(cashBalance, { useArabicIndic, maxCompact: true }),
    hasCashWallet: Boolean(cashWallet),
    cashWalletId: cashWallet?.id ?? null,
    cashWalletName: cashWallet?.name ?? "Cash",
    currencyCode,
    currencyShortLabel: getShortCurrencyLabel(currencyCode),
    useArabicIndic,
    presetAmounts: [...DEFAULT_WIDGET_AMOUNTS],
    topCategories,
    updatedAt: now.getTime(),
    dateKey: getLocalDateKey(now),
  };
}

/**
 * Computes and pushes the latest snapshot to the native Android AppWidget bridge.
 */
export async function syncWidgetSnapshot(now: Date = new Date()): Promise<WidgetSnapshot> {
  const snapshot = await computeWidgetSnapshot(now);
  try {
    if (Platform.OS === "android") {
      await NativeModules.WidgetBridgeModule?.updateWidgetSnapshot?.(JSON.stringify(snapshot));
    }
  } catch (err) {
    console.warn("[WidgetDataService] Native widget update skipped:", err);
  }
  return snapshot;
}

/**
 * Atomic 2-tap cash expense write executed directly from the Android Home Widget
 * (via HeadlessJS — app never opens). Enforces double-tap debounce, cash wallet check,
 * SQLite + sync_log outbox persistence, and immediate widget update with 10s Undo banner.
 */
export async function handleWidgetQuickLog(
  input: WidgetQuickLogInput,
): Promise<WidgetQuickLogResult> {
  const now = input.now || new Date();
  const amountMinor = toMinorUnits(input.amount);
  if (amountMinor <= 0) {
    return { ok: false, error: "INVALID_AMOUNT" };
  }
  const amount = fromMinorUnits(amountMinor);

  const guardKey = `${amountMinor}::${(input.categoryId || input.categoryName || "").trim().toLowerCase()}`;
  const nowMs = now.getTime();
  if (
    lastQuickLogGuard &&
    lastQuickLogGuard.key === guardKey &&
    nowMs - lastQuickLogGuard.timestamp <= DOUBLE_TAP_DEBOUNCE_MS
  ) {
    const snapshot = await computeWidgetSnapshot(now);
    return {
      ok: true,
      debounced: true,
      transactionId: lastQuickLogGuard.transactionId,
      amount,
      amountFormatted: formatCompactNumber(amount, { useArabicIndic: snapshot.useArabicIndic }),
      categoryName: input.categoryName,
      snapshot,
    };
  }

  await DatabaseManager.getInstance().init();
  const [allWallets, allCategories, allBudgets] = await Promise.all([
    db.wallets.getAllWallets(),
    db.categories.getAllCategories(),
    db.budgets.getAllBudgets(),
  ]);

  const cashWallet = findPrimaryCashWallet(allWallets);
  if (!cashWallet) {
    const snapshot = await syncWidgetSnapshot(now);
    return { ok: false, error: "NO_CASH_WALLET", snapshot };
  }

  // Resolve category (match by ID, by name, or create fallback Arabic cash category cleanly)
  const activeExpenseCats = allCategories.filter((c) => c && !c.deleted && c.type === "expense");
  let resolvedCategory =
    (input.categoryId ? activeExpenseCats.find((c) => c.id === input.categoryId) : undefined) ||
    (input.categoryName
      ? activeExpenseCats.find(
          (c) => c.name.trim().toLowerCase() === input.categoryName!.trim().toLowerCase(),
        )
      : undefined);

  if (!resolvedCategory) {
    const fallbackName = (input.categoryName || "Shopping").trim();
    const fallbackDef = DEFAULT_CASH_WIDGET_CATEGORIES.find(
      (d) =>
        d.fallbackId === input.categoryId ||
        d.name.toLowerCase() === fallbackName.toLowerCase(),
    );
    resolvedCategory = await db.categories.createCategory({
      name: fallbackName,
      type: "expense",
      color: "teal",
      icon: fallbackDef?.icon || "pricetag",
      entryCount: 0,
      updatedAt: nowMs,
    });
  }

  const activeBudgets = allBudgets.filter((b) => b && !b.deleted);
  const matchedBudget = findMatchingBudgetForCategory(activeBudgets, resolvedCategory.id);

  // Reserve debounce key before async write so concurrent rapid taps are also caught
  const tempTxGuard = { key: guardKey, timestamp: nowMs, transactionId: "pending" };
  lastQuickLogGuard = tempTxGuard;

  suppressWriteListenerRefreshCount += 1;
  try {
    const created = await db.transactions.createTransaction({
      amount,
      type: "expense",
      categoryId: resolvedCategory.id,
      budgetId: matchedBudget?.id,
      accountId: cashWallet.id,
      description: resolvedCategory.name,
      note: "Quick log from widget",
      date: now.toISOString(),
      updatedAt: nowMs,
    });

    lastQuickLogGuard = { key: guardKey, timestamp: nowMs, transactionId: created.id };
    try {
      const { store } = require("../../../app/store");
      const { invalidateTransactions } = require("../../transactions/store/transactionsSlice");
      store.dispatch(invalidateTransactions());
    } catch {
      // Safe no-op in isolated headless/unit test environments
    }

    const snapshot = await computeWidgetSnapshot(now);
    const amountFormatted = formatCompactNumber(amount, {
      useArabicIndic: snapshot.useArabicIndic,
    });

    try {
      if (Platform.OS === "android") {
        await NativeModules.WidgetBridgeModule?.showWidgetConfirmation?.(
          created.id,
          `${amountFormatted} ${snapshot.currencyShortLabel}`,
          resolvedCategory.name,
          JSON.stringify(snapshot),
        );
      }
    } catch {
      // Non-fatal in headless / test environments
    }

    return {
      ok: true,
      transactionId: created.id,
      amount,
      amountFormatted,
      categoryName: resolvedCategory.name,
      snapshot,
    };
  } catch (err) {
    if (lastQuickLogGuard === tempTxGuard) {
      lastQuickLogGuard = null;
    }
    console.error("[WidgetDataService] Failed to persist widget cash log:", err);
    return { ok: false, error: "PERSIST_FAILED" };
  } finally {
    suppressWriteListenerRefreshCount = Math.max(0, suppressWriteListenerRefreshCount - 1);
  }
}

/**
 * Deletes the transaction just logged via the widget and restores widget numbers.
 */
export async function handleWidgetUndo(
  transactionId: string,
  now: Date = new Date(),
): Promise<{ ok: boolean; snapshot: WidgetSnapshot }> {
  await DatabaseManager.getInstance().init();
  let deleted = false;
  suppressWriteListenerRefreshCount += 1;
  try {
    if (transactionId) {
      try {
        await db.transactions.deleteTransaction(transactionId);
        deleted = true;
        if (lastQuickLogGuard?.transactionId === transactionId) {
          lastQuickLogGuard = null;
        }
        try {
          const { store } = require("../../../app/store");
          const { invalidateTransactions } = require("../../transactions/store/transactionsSlice");
          store.dispatch(invalidateTransactions());
        } catch {
          // Safe no-op in isolated headless/unit test environments
        }
      } catch (err) {
        console.warn("[WidgetDataService] Undo target already removed:", err);
      }
    }

    const snapshot = await computeWidgetSnapshot(now);
    try {
      if (Platform.OS === "android") {
        await NativeModules.WidgetBridgeModule?.clearWidgetConfirmation?.(
          JSON.stringify(snapshot),
        );
      }
    } catch {
      // Non-fatal
    }
    return { ok: deleted, snapshot };
  } finally {
    suppressWriteListenerRefreshCount = Math.max(0, suppressWriteListenerRefreshCount - 1);
  }
}

/**
 * Schedules a debounced widget refresh whenever any transaction is written anywhere
 * in the app (in-app, SMS, import, voice, or widget).
 */
export function scheduleWidgetSnapshotRefresh(): void {
  if (Platform.OS !== "android") return;
  if (suppressWriteListenerRefreshCount > 0) return;
  if (pendingWidgetRefreshTimer) {
    clearTimeout(pendingWidgetRefreshTimer);
  }
  pendingWidgetRefreshTimer = setTimeout(() => {
    pendingWidgetRefreshTimer = null;
    syncWidgetSnapshot().catch(() => {});
  }, 150);
  (pendingWidgetRefreshTimer as any)?.unref?.();
}

registerTransactionWriteListener(() => {
  scheduleWidgetSnapshotRefresh();
});

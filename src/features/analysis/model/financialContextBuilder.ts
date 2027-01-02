import {
  differenceInCalendarDays,
  endOfMonth,
  format,
  isValid,
  parseISO,
  startOfDay,
  startOfMonth,
  subDays,
  subMonths,
} from "date-fns";
import type {
  Budget,
  Category,
  Debt,
  DebtPayment,
  Transaction,
  WalletAccount,
} from "../../../shared/types";
import {
  addMoney,
  getActiveCurrency,
  getDateRangeForBillingPeriod,
  isWalletRelatedTransaction,
  normalizeMoney,
  roundToTwo,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import {
  isSecretTransaction,
  isSecretWallet,
} from "../../wallets/model/walletVisibility";
import { walletService } from "../../wallets/services/walletService";

export type AnalysisPeriodFilter = "This Month" | "Last Month" | "3 Months";

export interface BuildFinancialContextInput {
  periodLabel: AnalysisPeriodFilter;
  startDate: Date;
  endDate: Date;
  transactions: Transaction[];
  categories: Category[];
  budgets: Budget[];
  debts: Debt[];
  debtPayments: DebtPayment[];
  wallets: WalletAccount[];
  currency?: string;
  billingPeriodStartDay?: number;
  includeSecretVaults?: boolean;
  referenceDate?: Date;
}

export interface CategorySnapshot {
  name: string;
  type: "income" | "expense";
  amount: number;
  count: number;
  percentage: number;
  previousPeriodAmount: number;
  changePercent: number | null;
}

export interface BudgetSnapshot {
  name: string;
  limit: number;
  used: number;
  remaining: number;
  percentage: number;
  status: "under" | "near_limit" | "over";
}

export interface DebtSnapshotItem {
  name: string;
  direction: "i_owe" | "owed_to_me";
  totalAmount: number;
  totalPaid: number;
  remaining: number;
  minimumPayment?: number;
  dueDate?: string;
}

export interface WalletSnapshotItem {
  name: string;
  type: string;
  balance: number;
  isSecret: boolean;
  archived?: boolean;
}

export interface NotableTransactionSnapshot {
  description: string;
  amount: number;
  date: string;
  category: string;
  isAnomaly?: boolean;
}

export interface RecentTransactionSnapshot {
  date: string;
  time?: string;
  type: "income" | "expense";
  amount: number;
  description: string;
  category: string;
  wallet?: string;
  budget?: string;
}

export interface FinancialContextSnapshot {
  generatedForDate: string;
  currency: string;
  todaySummary: {
    date: string;
    expenseTotal: number;
    incomeTotal: number;
    transactionCount: number;
  };
  yesterdaySummary: {
    date: string;
    expenseTotal: number;
    incomeTotal: number;
    transactionCount: number;
  };
  recentTransactions: RecentTransactionSnapshot[];
  period: {
    label: AnalysisPeriodFilter;
    startDate: string;
    endDate: string;
    totalDays: number;
    daysElapsed: number;
    daysRemaining: number;
    billingPeriodStartDay: number;
    currentPaydayCycleEnd: string;
    daysUntilPayday: number;
  };
  privacy: {
    includeSecretVaults: boolean;
    excludedSecretWalletCount: number;
  };
  summary: {
    totalIncome: number;
    totalExpenses: number;
    netCashFlow: number;
    savingsRatePercent: number | null;
    transactionCount: number;
    previousPeriodIncome: number;
    previousPeriodExpenses: number;
    expenseChangePercent: number | null;
    incomeChangePercent: number | null;
  };
  forecast: {
    dailyAverageSpend: number;
    projectedPeriodExpenses: number;
    projectedNetCashFlow: number;
    safeDailySpendRemaining: number | null;
  };
  wallets: {
    totalLiquidBalance: number;
    items: WalletSnapshotItem[];
  };
  topExpenseCategories: CategorySnapshot[];
  topIncomeCategories: CategorySnapshot[];
  monthlyTrends: {
    month: string;
    income: number;
    expenses: number;
    net: number;
  }[];
  budgets: BudgetSnapshot[];
  debts: {
    totalIOweRemaining: number;
    totalOwedToMeRemaining: number;
    monthlyMinimumObligations: number;
    items: DebtSnapshotItem[];
  };
  notableExpenses: NotableTransactionSnapshot[];
  detectedAnomalies: NotableTransactionSnapshot[];
  dataFingerprint: string;
}

function safeParseDate(value: string): Date | null {
  try {
    const parsed = parseISO(value);
    if (isValid(parsed)) return parsed;
    const fallback = new Date(value);
    return isValid(fallback) ? fallback : null;
  } catch {
    return null;
  }
}

function calcPercentChange(current: number, previous: number): number | null {
  if (previous <= 0) return current > 0 ? 100 : null;
  return roundToTwo(((current - previous) / previous) * 100);
}

export function getBillingCycleRangeForFilter(
  periodLabel: AnalysisPeriodFilter,
  billingPeriodStartDay = 1,
  referenceDate: Date = new Date(),
): { startDate: Date; endDate: Date } {
  const safeStartDay = Math.min(31, Math.max(1, Math.floor(billingPeriodStartDay || 1)));
  if (safeStartDay === 1) {
    if (periodLabel === "Last Month") {
      const prev = subMonths(referenceDate, 1);
      return { startDate: startOfMonth(prev), endDate: endOfMonth(prev) };
    }
    if (periodLabel === "3 Months") {
      return {
        startDate: startOfMonth(subMonths(referenceDate, 2)),
        endDate: endOfMonth(referenceDate),
      };
    }
    return {
      startDate: startOfMonth(referenceDate),
      endDate: endOfMonth(referenceDate),
    };
  }

  const currentCycle = getDateRangeForBillingPeriod(safeStartDay, referenceDate);
  if (periodLabel === "This Month") {
    return { startDate: currentCycle.start, endDate: currentCycle.end };
  }
  const previousCycle = getDateRangeForBillingPeriod(
    safeStartDay,
    subDays(currentCycle.start, 1),
  );
  if (periodLabel === "Last Month") {
    return { startDate: previousCycle.start, endDate: previousCycle.end };
  }
  const twoCyclesAgo = getDateRangeForBillingPeriod(
    safeStartDay,
    subDays(previousCycle.start, 1),
  );
  return { startDate: twoCyclesAgo.start, endDate: currentCycle.end };
}

function getPreviousWindow(
  periodLabel: AnalysisPeriodFilter,
  startDate: Date,
  endDate: Date,
  billingPeriodStartDay: number,
): { start: Date; end: Date } {
  if (periodLabel === "This Month" || periodLabel === "Last Month") {
    const safeStartDay = Math.min(31, Math.max(1, Math.floor(billingPeriodStartDay || 1)));
    if (safeStartDay !== 1) {
      const candidate = getDateRangeForBillingPeriod(safeStartDay, subDays(startDate, 1));
      if (candidate.end < startDate) {
        return candidate;
      }
    }
    const prevMonth = subMonths(startDate, 1);
    return { start: startOfMonth(prevMonth), end: endOfMonth(prevMonth) };
  }
  const spanDays = Math.max(1, differenceInCalendarDays(endDate, startDate) + 1);
  const prevEnd = subDays(startDate, 1);
  const prevStart = subDays(prevEnd, spanDays - 1);
  return { start: startOfDay(prevStart), end: prevEnd };
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function isIncludedInAnalytics(
  transaction: Transaction,
  secretWalletIds: Set<string>,
  includeSecretVaults: boolean,
): boolean {
  if (transaction.deleted) return false;
  if (isWalletRelatedTransaction(transaction)) return false;
  if (
    !includeSecretVaults &&
    isSecretTransaction(transaction, secretWalletIds)
  ) {
    return false;
  }
  return true;
}

export function buildFinancialContext(
  input: BuildFinancialContextInput,
): FinancialContextSnapshot {
  const {
    periodLabel,
    startDate,
    endDate,
    transactions,
    categories,
    budgets,
    debts,
    debtPayments,
    wallets,
    currency = getActiveCurrency(),
    billingPeriodStartDay = 1,
    includeSecretVaults = false,
    referenceDate = new Date(),
  } = input;

  const nonDeletedWallets = wallets.filter((w) => !w.deleted);
  // Secret wallet set includes ALL secret wallets (including deleted/archived) so their
  // historical transactions can NEVER leak into public analytics.
  const secretWalletIds = new Set(
    wallets.filter((w) => isSecretWallet(w)).map((w) => w.id),
  );
  const categoryMap = new Map(
    categories.filter((c) => !c.deleted).map((c) => [c.id, c]),
  );

  // Filter eligible transactions (respecting secret vaults & excluding transfers/adjustments)
  const eligibleTransactions = transactions.filter((tx) =>
    isIncludedInAnalytics(tx, secretWalletIds, includeSecretVaults),
  );

  const periodTransactions = eligibleTransactions.filter((tx) => {
    const d = safeParseDate(tx.date);
    return d !== null && d >= startDate && d <= endDate;
  });

  const prevWindow = getPreviousWindow(
    periodLabel,
    startDate,
    endDate,
    billingPeriodStartDay,
  );
  const prevPeriodTransactions = eligibleTransactions.filter((tx) => {
    const d = safeParseDate(tx.date);
    return d !== null && d >= prevWindow.start && d <= prevWindow.end;
  });

  // Core summary totals
  const totalIncome = sumMoney(
    periodTransactions.filter((t) => t.type === "income"),
    (t) => t.amount,
  );
  const totalExpenses = sumMoney(
    periodTransactions.filter((t) => t.type === "expense"),
    (t) => t.amount,
  );
  const netCashFlow = subtractMoney(totalIncome, totalExpenses);
  const savingsRatePercent =
    totalIncome > 0 ? roundToTwo((netCashFlow / totalIncome) * 100) : null;

  const previousPeriodIncome = sumMoney(
    prevPeriodTransactions.filter((t) => t.type === "income"),
    (t) => t.amount,
  );
  const previousPeriodExpenses = sumMoney(
    prevPeriodTransactions.filter((t) => t.type === "expense"),
    (t) => t.amount,
  );

  // Period timing & burn-rate forecast
  const totalDays = Math.max(1, differenceInCalendarDays(endDate, startDate) + 1);
  const todayStart = startOfDay(referenceDate);
  const effectiveCurrent =
    todayStart < startOfDay(startDate)
      ? startOfDay(startDate)
      : todayStart > startOfDay(endDate)
        ? startOfDay(endDate)
        : todayStart;
  const daysElapsed = Math.max(
    1,
    Math.min(totalDays, differenceInCalendarDays(effectiveCurrent, startOfDay(startDate)) + 1),
  );
  const daysRemaining = Math.max(0, totalDays - daysElapsed);

  const dailyAverageSpend = normalizeMoney(totalExpenses / daysElapsed);
  const projectedPeriodExpenses =
    daysRemaining > 0
      ? normalizeMoney(dailyAverageSpend * totalDays)
      : totalExpenses;
  const projectedNetCashFlow = subtractMoney(totalIncome, projectedPeriodExpenses);

  const paydayRange = getDateRangeForBillingPeriod(
    billingPeriodStartDay,
    referenceDate,
  );
  const daysUntilPayday = Math.max(
    0,
    differenceInCalendarDays(startOfDay(paydayRange.end), todayStart) + 1,
  );

  // Wallet balances — B1: archived wallets stay in totals (matching the
  // dashboard's net worth); archiving hides a wallet from pickers, it does
  // not remove its money or history from aggregates.
  const allActiveTransactions = transactions.filter((tx) => !tx.deleted);
  const walletBalanceMap = walletService.calculateWalletBalances(
    nonDeletedWallets,
    allActiveTransactions,
  );
  const visibleWallets = nonDeletedWallets.filter(
    (w) => includeSecretVaults || !isSecretWallet(w),
  );
  const walletItems: WalletSnapshotItem[] = visibleWallets
    .map((w) => ({
      name: w.name,
      type: w.type,
      balance: normalizeMoney(walletBalanceMap[w.id] ?? 0),
      isSecret: isSecretWallet(w),
      archived: Boolean(w.archived),
    }))
    .sort((a, b) => b.balance - a.balance);

  const totalLiquidBalance = sumMoney(walletItems, (w) => w.balance);
  const safeDailySpendRemaining =
    daysRemaining > 0 && totalLiquidBalance > 0
      ? normalizeMoney(totalLiquidBalance / daysRemaining)
      : null;

  // Category breakdown + delta vs previous period
  const prevCategoryTotals = new Map<string, number>();
  for (const tx of prevPeriodTransactions) {
    if (!tx.categoryId) continue;
    prevCategoryTotals.set(
      tx.categoryId,
      addMoney(prevCategoryTotals.get(tx.categoryId) ?? 0, tx.amount),
    );
  }

  const currentCategoryAgg = new Map<
    string,
    { amount: number; count: number; type: "income" | "expense"; name: string }
  >();
  for (const tx of periodTransactions) {
    const cat = tx.categoryId ? categoryMap.get(tx.categoryId) : undefined;
    const key = cat?.id ?? `uncategorized_${tx.type}`;
    const name = cat?.name ?? "Uncategorized";
    const type: "income" | "expense" =
      tx.type === "income" ? "income" : "expense";
    const existing = currentCategoryAgg.get(key) ?? {
      amount: 0,
      count: 0,
      type,
      name,
    };
    currentCategoryAgg.set(key, {
      ...existing,
      amount: addMoney(existing.amount, tx.amount),
      count: existing.count + 1,
    });
  }

  const allCategorySnapshots: CategorySnapshot[] = Array.from(
    currentCategoryAgg.entries(),
  ).map(([catId, agg]) => {
    const denom = agg.type === "income" ? totalIncome : totalExpenses;
    const prevAmount = normalizeMoney(prevCategoryTotals.get(catId) ?? 0);
    return {
      name: agg.name,
      type: agg.type,
      amount: agg.amount,
      count: agg.count,
      percentage: denom > 0 ? roundToTwo((agg.amount / denom) * 100) : 0,
      previousPeriodAmount: prevAmount,
      changePercent: calcPercentChange(agg.amount, prevAmount),
    };
  });

  const topExpenseCategories = allCategorySnapshots
    .filter((c) => c.type === "expense")
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 8);

  const topIncomeCategories = allCategorySnapshots
    .filter((c) => c.type === "income")
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  // 6-cycle / 6-month trend (aligned with billingPeriodStartDay)
  const monthlyTrends: FinancialContextSnapshot["monthlyTrends"] = [];
  const safeBillingDay = Math.min(31, Math.max(1, Math.floor(billingPeriodStartDay || 1)));
  if (safeBillingDay !== 1) {
    const cycles: Array<{ start: Date; end: Date }> = [];
    let cursor = getDateRangeForBillingPeriod(safeBillingDay, referenceDate);
    for (let i = 0; i < 6; i += 1) {
      cycles.unshift(cursor);
      cursor = getDateRangeForBillingPeriod(safeBillingDay, subDays(cursor.start, 1));
    }
    for (const cycle of cycles) {
      const cycleTxs = eligibleTransactions.filter((tx) => {
        const d = safeParseDate(tx.date);
        return d !== null && d >= cycle.start && d <= cycle.end;
      });
      const mIncome = sumMoney(
        cycleTxs.filter((t) => t.type === "income"),
        (t) => t.amount,
      );
      const mExpenses = sumMoney(
        cycleTxs.filter((t) => t.type === "expense"),
        (t) => t.amount,
      );
      monthlyTrends.push({
        month: `${format(cycle.start, "MMM d")}–${format(cycle.end, "MMM d")}`,
        income: mIncome,
        expenses: mExpenses,
        net: subtractMoney(mIncome, mExpenses),
      });
    }
  } else {
    for (let i = 5; i >= 0; i -= 1) {
      const mStart = startOfMonth(subMonths(referenceDate, i));
      const mEnd = endOfMonth(mStart);
      const monthTxs = eligibleTransactions.filter((tx) => {
        const d = safeParseDate(tx.date);
        return d !== null && d >= mStart && d <= mEnd;
      });
      const mIncome = sumMoney(
        monthTxs.filter((t) => t.type === "income"),
        (t) => t.amount,
      );
      const mExpenses = sumMoney(
        monthTxs.filter((t) => t.type === "expense"),
        (t) => t.amount,
      );
      monthlyTrends.push({
        month: format(mStart, "MMM yyyy"),
        income: mIncome,
        expenses: mExpenses,
        net: subtractMoney(mIncome, mExpenses),
      });
    }
  }

  // Budgets: evaluate each budget against its OWN period (weekly or single month/cycle)
  // rather than comparing 3-month cumulative expenses against a 1-month budget limit.
  const activeBudgets = budgets.filter((b) => !b.deleted);
  const periodDurationDays = Math.max(
    1,
    Math.round((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000)) + 1,
  );
  const singleMonthWindow =
    safeBillingDay > 1
      ? getDateRangeForBillingPeriod(safeBillingDay, endDate)
      : { start: startOfMonth(endDate), end: endOfMonth(endDate) };
  const singleWeekStart = new Date(endDate);
  singleWeekStart.setDate(singleWeekStart.getDate() - 6);
  singleWeekStart.setHours(0, 0, 0, 0);

  const budgetSnapshots: BudgetSnapshot[] = activeBudgets
    .map((budget) => {
      const budgetPeriod = budget.period || "monthly";
      let candidateTxs = periodTransactions;
      if (budgetPeriod === "weekly" && periodDurationDays > 8) {
        candidateTxs = eligibleTransactions.filter((tx) => {
          const d = safeParseDate(tx.date);
          return d !== null && d >= singleWeekStart && d <= endDate;
        });
      } else if (budgetPeriod === "monthly" && periodDurationDays > 35) {
        candidateTxs = eligibleTransactions.filter((tx) => {
          const d = safeParseDate(tx.date);
          return (
            d !== null &&
            d >= singleMonthWindow.start &&
            d <= singleMonthWindow.end
          );
        });
      }
      const budgetTxs = candidateTxs.filter(
        (tx) => tx.budgetId === budget.id && tx.type === "expense",
      );
      const used = sumMoney(budgetTxs, (tx) => tx.amount);
      const limit = normalizeMoney(budget.amount);
      const remaining = subtractMoney(limit, used);
      const percentage = limit > 0 ? roundToTwo((used / limit) * 100) : 0;
      const status: BudgetSnapshot["status"] =
        percentage > 100
          ? "over"
          : percentage >= 80
            ? "near_limit"
            : "under";
      return {
        name: budget.name,
        limit,
        used,
        remaining,
        percentage,
        status,
      };
    })
    .sort((a, b) => b.percentage - a.percentage);

  // Debts & Installments
  const activeDebts = debts.filter((d) => !d.deleted);
  const activeDebtPayments = debtPayments.filter((p) => !p.deleted);
  const debtItems: DebtSnapshotItem[] = activeDebts
    .map((debt): DebtSnapshotItem => {
      const paid = sumMoney(
        activeDebtPayments.filter((p) => p.debtId === debt.id),
        (p) => p.amount,
      );
      const total = normalizeMoney(debt.totalAmount || 0);
      const remaining = Math.max(0, subtractMoney(total, paid));
      const direction: DebtSnapshotItem["direction"] =
        debt.type === "owed_to_me" ? "owed_to_me" : "i_owe";
      return {
        name: debt.name,
        direction,
        totalAmount: total,
        totalPaid: paid,
        remaining,
        minimumPayment: debt.minimumPayment
          ? normalizeMoney(debt.minimumPayment)
          : undefined,
        dueDate: debt.dueDate ? debt.dueDate.slice(0, 10) : undefined,
      };
    })
    .filter((d) => d.remaining > 0)
    .sort((a, b) => b.remaining - a.remaining);

  const totalIOweRemaining = sumMoney(
    debtItems.filter((d) => d.direction === "i_owe"),
    (d) => d.remaining,
  );
  const totalOwedToMeRemaining = sumMoney(
    debtItems.filter((d) => d.direction === "owed_to_me"),
    (d) => d.remaining,
  );
  const monthlyMinimumObligations = sumMoney(
    debtItems.filter((d) => d.direction === "i_owe" && d.minimumPayment),
    (d) => d.minimumPayment || 0,
  );

  // Notable expenses & statistical anomaly detection (> 2.5x median & >= 15% of total expenses)
  const expenseTransactions = periodTransactions
    .filter((t) => t.type === "expense")
    .sort((a, b) => b.amount - a.amount);
  const medianExpense = computeMedian(expenseTransactions.map((t) => t.amount));
  const anomalyThreshold =
    expenseTransactions.length >= 4 && medianExpense > 0
      ? Math.max(medianExpense * 2.5, totalExpenses * 0.15)
      : Number.POSITIVE_INFINITY;

  const formatLocalDate = (raw: string): string => {
    const parsed = safeParseDate(raw);
    return parsed ? format(parsed, "yyyy-MM-dd") : raw.slice(0, 10);
  };
  const formatLocalTime = (raw: string): string | undefined => {
    const parsed = safeParseDate(raw);
    return parsed ? format(parsed, "HH:mm") : undefined;
  };

  const todayKey = format(referenceDate, "yyyy-MM-dd");
  const yesterdayKey = format(subDays(referenceDate, 1), "yyyy-MM-dd");

  const todayTransactions = eligibleTransactions.filter(
    (tx) => formatLocalDate(tx.date) === todayKey,
  );
  const todayExpenseTotal = sumMoney(
    todayTransactions.filter((t) => t.type === "expense"),
    (t) => t.amount,
  );
  const todayIncomeTotal = sumMoney(
    todayTransactions.filter((t) => t.type === "income"),
    (t) => t.amount,
  );

  const yesterdayTransactions = eligibleTransactions.filter(
    (tx) => formatLocalDate(tx.date) === yesterdayKey,
  );
  const yesterdayExpenseTotal = sumMoney(
    yesterdayTransactions.filter((t) => t.type === "expense"),
    (t) => t.amount,
  );
  const yesterdayIncomeTotal = sumMoney(
    yesterdayTransactions.filter((t) => t.type === "income"),
    (t) => t.amount,
  );

  const walletNameMap = new Map(
    visibleWallets.map((w) => [w.id, w.name]),
  );
  const budgetNameMap = new Map(
    activeBudgets.map((b) => [b.id, b.name]),
  );

  // Build recent transactions list: ALWAYS include all today + yesterday transactions
  // plus newest overall transactions up to 25 items so small recent edits are never invisible.
  const sortedByDateDesc = [...eligibleTransactions].sort((a, b) => {
    const da = safeParseDate(a.date)?.getTime() ?? 0;
    const dbTime = safeParseDate(b.date)?.getTime() ?? 0;
    return dbTime - da;
  });
  const recentPicked: Transaction[] = [];
  const recentPickedIds = new Set<string>();
  for (const tx of sortedByDateDesc) {
    const key = formatLocalDate(tx.date);
    if (key === todayKey || key === yesterdayKey) {
      recentPicked.push(tx);
      recentPickedIds.add(tx.id);
    }
  }
  for (const tx of sortedByDateDesc) {
    if (recentPicked.length >= 25) break;
    if (!recentPickedIds.has(tx.id)) {
      recentPicked.push(tx);
      recentPickedIds.add(tx.id);
    }
  }
  const recentTransactions: RecentTransactionSnapshot[] = recentPicked
    .sort((a, b) => {
      const da = safeParseDate(a.date)?.getTime() ?? 0;
      const dbTime = safeParseDate(b.date)?.getTime() ?? 0;
      return dbTime - da;
    })
    .slice(0, 25)
    .map((tx) => {
      const localTime = formatLocalTime(tx.date);
      const walletName = tx.accountId ? walletNameMap.get(tx.accountId) : undefined;
      const budgetName = tx.budgetId ? budgetNameMap.get(tx.budgetId) : undefined;
      return {
        date: formatLocalDate(tx.date),
        ...(localTime ? { time: localTime } : {}),
        type: tx.type === "income" ? "income" : "expense",
        amount: normalizeMoney(tx.amount),
        description: (tx.description || (tx.type === "income" ? "Income" : "Expense"))
          .trim()
          .slice(0, 60),
        category:
          (tx.categoryId ? categoryMap.get(tx.categoryId)?.name : undefined) ??
          "Uncategorized",
        ...(walletName ? { wallet: walletName } : {}),
        ...(budgetName ? { budget: budgetName } : {}),
      };
    });

  const toNotable = (tx: Transaction): NotableTransactionSnapshot => ({
    description: (tx.description || "Expense").trim().slice(0, 60),
    amount: normalizeMoney(tx.amount),
    date: formatLocalDate(tx.date),
    category:
      (tx.categoryId ? categoryMap.get(tx.categoryId)?.name : undefined) ??
      "Uncategorized",
    isAnomaly: tx.amount >= anomalyThreshold,
  });

  const notableExpenses = expenseTransactions.slice(0, 5).map(toNotable);
  const detectedAnomalies = expenseTransactions
    .filter((tx) => tx.amount >= anomalyThreshold)
    .slice(0, 4)
    .map(toNotable);

  const dataFingerprint = [
    periodLabel,
    format(startDate, "yyyy-MM-dd"),
    format(endDate, "yyyy-MM-dd"),
    currency,
    includeSecretVaults ? "sec1" : "sec0",
    periodTransactions.length,
    totalIncome,
    totalExpenses,
    budgetSnapshots.length,
    totalIOweRemaining,
    totalLiquidBalance,
  ].join("|");

  return {
    generatedForDate: format(referenceDate, "yyyy-MM-dd"),
    currency,
    todaySummary: {
      date: todayKey,
      expenseTotal: todayExpenseTotal,
      incomeTotal: todayIncomeTotal,
      transactionCount: todayTransactions.length,
    },
    yesterdaySummary: {
      date: yesterdayKey,
      expenseTotal: yesterdayExpenseTotal,
      incomeTotal: yesterdayIncomeTotal,
      transactionCount: yesterdayTransactions.length,
    },
    recentTransactions,
    period: {
      label: periodLabel,
      startDate: format(startDate, "yyyy-MM-dd"),
      endDate: format(endDate, "yyyy-MM-dd"),
      totalDays,
      daysElapsed,
      daysRemaining,
      billingPeriodStartDay,
      currentPaydayCycleEnd: format(paydayRange.end, "yyyy-MM-dd"),
      daysUntilPayday,
    },
    privacy: {
      includeSecretVaults,
      excludedSecretWalletCount: includeSecretVaults ? 0 : secretWalletIds.size,
    },
    summary: {
      totalIncome,
      totalExpenses,
      netCashFlow,
      savingsRatePercent,
      transactionCount: periodTransactions.length,
      previousPeriodIncome,
      previousPeriodExpenses,
      expenseChangePercent: calcPercentChange(
        totalExpenses,
        previousPeriodExpenses,
      ),
      incomeChangePercent: calcPercentChange(totalIncome, previousPeriodIncome),
    },
    forecast: {
      dailyAverageSpend,
      projectedPeriodExpenses,
      projectedNetCashFlow,
      safeDailySpendRemaining,
    },
    wallets: {
      totalLiquidBalance,
      items: walletItems,
    },
    topExpenseCategories,
    topIncomeCategories,
    monthlyTrends,
    budgets: budgetSnapshots,
    debts: {
      totalIOweRemaining,
      totalOwedToMeRemaining,
      monthlyMinimumObligations,
      items: debtItems.slice(0, 8),
    },
    notableExpenses,
    detectedAnomalies,
    dataFingerprint,
  };
}

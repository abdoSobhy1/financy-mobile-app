import {
  endOfDay,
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
import { evaluateMathExpression } from "./aiMathAndVerification";

export interface FinancialQueryDataset {
  transactions: Transaction[];
  categories: Category[];
  budgets: Budget[];
  debts: Debt[];
  debtPayments: DebtPayment[];
  wallets: WalletAccount[];
  currency: string;
  billingPeriodStartDay?: number;
  includeSecretVaults: boolean;
  referenceDate?: Date;
}

export type FinancialQueryToolName =
  | "searchTransactions"
  | "getCategoryBreakdown"
  | "comparePeriods"
  | "getMonthlyTrend"
  | "getBudgetAndDebtDetails"
  | "runAnalyticsSql"
  | "calculate";

export interface FinancialQueryRequest {
  tool: FinancialQueryToolName;
  args?: Record<string, unknown>;
}

export interface FinancialQueryExecutionResult {
  tool: FinancialQueryToolName;
  data: Record<string, unknown>;
}

function safeParseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = parseISO(value.trim());
    if (isValid(parsed)) return parsed;
    const fallback = new Date(value.trim());
    return isValid(fallback) ? fallback : null;
  } catch {
    return null;
  }
}

function formatLocalDateKey(value: string): string {
  const parsed = safeParseDate(value);
  return parsed ? format(parsed, "yyyy-MM-dd") : value.slice(0, 10);
}

function formatLocalTimeKey(value: string): string | undefined {
  const parsed = safeParseDate(value);
  return parsed ? format(parsed, "HH:mm") : undefined;
}

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");
}

function getEligibleTransactions(
  dataset: FinancialQueryDataset,
  includeTransfers = false,
): Transaction[] {
  // Include ALL secret wallets (even archived/deleted) so secret rows never leak.
  const secretWalletIds = new Set(
    dataset.wallets.filter((w) => isSecretWallet(w)).map((w) => w.id),
  );

  return dataset.transactions.filter((tx) => {
    if (tx.deleted) return false;
    if (!includeTransfers && isWalletRelatedTransaction(tx)) return false;
    if (includeTransfers && tx.type !== "transfer" && isWalletRelatedTransaction(tx)) {
      return false;
    }
    if (
      !dataset.includeSecretVaults &&
      isSecretTransaction(tx, secretWalletIds)
    ) {
      return false;
    }
    return true;
  });
}

function resolvePeriodShorthand(
  period: unknown,
  refDate: Date,
  billingPeriodStartDay = 1,
): { fromDate?: string; toDate?: string } {
  const p = typeof period === "string" ? period.toLowerCase().trim() : "";
  if (!p || p === "all_time" || p === "all") return {};
  const todayStr = format(refDate, "yyyy-MM-dd");
  if (p === "today") {
    return { fromDate: todayStr, toDate: todayStr };
  }
  if (p === "yesterday") {
    const yStr = format(subDays(refDate, 1), "yyyy-MM-dd");
    return { fromDate: yStr, toDate: yStr };
  }
  if (p === "last_7_days" || p === "this_week") {
    return { fromDate: format(subDays(refDate, 6), "yyyy-MM-dd"), toDate: todayStr };
  }
  if (p === "last_30_days") {
    return { fromDate: format(subDays(refDate, 29), "yyyy-MM-dd"), toDate: todayStr };
  }
  if (p === "this_month" || p === "current_month") {
    if (billingPeriodStartDay > 1) {
      const cycle = getDateRangeForBillingPeriod(billingPeriodStartDay, refDate);
      return {
        fromDate: format(cycle.start, "yyyy-MM-dd"),
        toDate: format(cycle.end, "yyyy-MM-dd"),
      };
    }
    return {
      fromDate: format(startOfMonth(refDate), "yyyy-MM-dd"),
      toDate: format(endOfMonth(refDate), "yyyy-MM-dd"),
    };
  }
  if (p === "last_month" || p === "previous_month") {
    if (billingPeriodStartDay > 1) {
      const current = getDateRangeForBillingPeriod(billingPeriodStartDay, refDate);
      const prev = getDateRangeForBillingPeriod(billingPeriodStartDay, subDays(current.start, 1));
      return {
        fromDate: format(prev.start, "yyyy-MM-dd"),
        toDate: format(prev.end, "yyyy-MM-dd"),
      };
    }
    const prevMonth = subMonths(refDate, 1);
    return {
      fromDate: format(startOfMonth(prevMonth), "yyyy-MM-dd"),
      toDate: format(endOfMonth(prevMonth), "yyyy-MM-dd"),
    };
  }
  if (p === "last_3_months") {
    return {
      fromDate: format(startOfMonth(subMonths(refDate, 2)), "yyyy-MM-dd"),
      toDate: todayStr,
    };
  }
  return {};
}

function getCategoryMap(categories: Category[]): Map<string, Category> {
  return new Map(categories.filter((c) => !c.deleted).map((c) => [c.id, c]));
}

function matchesCategoryName(
  tx: Transaction,
  categoryMap: Map<string, Category>,
  categoryName?: string,
): boolean {
  if (!categoryName || !categoryName.trim()) return true;
  const target = normalizeSearchText(categoryName);
  const cat = tx.categoryId ? categoryMap.get(tx.categoryId) : undefined;
  if (!cat) return false;
  return normalizeSearchText(cat.name).includes(target);
}

function filterByDateBounds(
  transactions: Transaction[],
  fromDate?: string,
  toDate?: string,
): Transaction[] {
  const start = safeParseDate(fromDate);
  const end = safeParseDate(toDate);
  const startBound = start ? startOfDay(start) : null;
  const endBound = end ? endOfDay(end) : null;

  return transactions.filter((tx) => {
    const d = safeParseDate(tx.date);
    if (!d) return false;
    if (startBound && d < startBound) return false;
    if (endBound && d > endBound) return false;
    return true;
  });
}

export function executeFinancialQuery(
  dataset: FinancialQueryDataset,
  request: FinancialQueryRequest,
): FinancialQueryExecutionResult {
  const args = request.args || {};
  const categoryMap = getCategoryMap(dataset.categories);
  const budgetMap = new Map(
    dataset.budgets.filter((b) => !b.deleted).map((b) => [b.id, b]),
  );
  const walletMap = new Map(
    dataset.wallets.filter((w) => !w.deleted).map((w) => [w.id, w]),
  );
  const eligible = getEligibleTransactions(dataset, false);
  const eligibleWithTransfers = getEligibleTransactions(dataset, true);
  const refDate = dataset.referenceDate || new Date();

  switch (request.tool) {
    case "searchTransactions": {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const categoryName =
        typeof args.categoryName === "string"
          ? args.categoryName.trim()
          : typeof args.category === "string"
            ? args.category.trim()
            : "";
      const walletFilter =
        typeof args.walletName === "string"
          ? args.walletName.trim()
          : typeof args.wallet === "string"
            ? args.wallet.trim()
            : "";
      const typeFilter =
        args.type === "income" || args.type === "expense" || args.type === "transfer"
          ? args.type
          : "all";
      const periodBounds = resolvePeriodShorthand(
        args.period,
        refDate,
        dataset.billingPeriodStartDay || 1,
      );
      const fromDate =
        typeof args.fromDate === "string" && args.fromDate.trim()
          ? args.fromDate.trim()
          : typeof args.startDate === "string" && args.startDate.trim()
            ? args.startDate.trim()
            : periodBounds.fromDate;
      const toDate =
        typeof args.toDate === "string" && args.toDate.trim()
          ? args.toDate.trim()
          : typeof args.endDate === "string" && args.endDate.trim()
            ? args.endDate.trim()
            : periodBounds.toDate;
      const includeTransfers =
        Boolean(args.includeTransfers) || typeFilter === "transfer";
      const limit = Math.min(
        60,
        Math.max(1, Number(args.limit) || 25),
      );
      const sortBy = args.sortBy === "amount" ? "amount" : "date";

      const pool = includeTransfers ? eligibleWithTransfers : eligible;
      let matches = filterByDateBounds(pool, fromDate, toDate);

      if (typeFilter !== "all") {
        matches = matches.filter((tx) => tx.type === typeFilter);
      }
      if (categoryName) {
        matches = matches.filter((tx) =>
          matchesCategoryName(tx, categoryMap, categoryName),
        );
      }
      if (walletFilter) {
        const wNeedle = normalizeSearchText(walletFilter);
        matches = matches.filter((tx) => {
          const srcName = normalizeSearchText(
            (tx.accountId ? walletMap.get(tx.accountId)?.name : "") || "",
          );
          const dstName = normalizeSearchText(
            (tx.toAccountId ? walletMap.get(tx.toAccountId)?.name : "") || "",
          );
          return srcName.includes(wNeedle) || dstName.includes(wNeedle);
        });
      }
      if (query) {
        const needle = normalizeSearchText(query);
        matches = matches.filter((tx) => {
          const desc = normalizeSearchText(tx.description || "");
          const note = normalizeSearchText(tx.note || "");
          const catName = tx.categoryId
            ? normalizeSearchText(categoryMap.get(tx.categoryId)?.name || "")
            : "";
          const wName = tx.accountId
            ? normalizeSearchText(walletMap.get(tx.accountId)?.name || "")
            : "";
          return (
            desc.includes(needle) ||
            note.includes(needle) ||
            catName.includes(needle) ||
            wName.includes(needle)
          );
        });
      }

      const sorted = [...matches].sort((a, b) =>
        sortBy === "amount"
          ? b.amount - a.amount
          : b.date.localeCompare(a.date),
      );

      const totalAmount = sumMoney(matches, (tx) => tx.amount);
      const amounts = matches.map((tx) => tx.amount);
      const avgAmount =
        matches.length > 0 ? normalizeMoney(totalAmount / matches.length) : 0;

      return {
        tool: "searchTransactions",
        data: {
          currency: dataset.currency,
          sortedOrder: sortBy === "amount" ? "largest_first" : "newest_first",
          totalTransactionsInDatabase: pool.length,
          matchCount: matches.length,
          returnedCount: Math.min(limit, sorted.length),
          hasMore: sorted.length > limit,
          totalAmount,
          averageAmount: avgAmount,
          maxAmount: amounts.length > 0 ? normalizeMoney(Math.max(...amounts)) : 0,
          minAmount: amounts.length > 0 ? normalizeMoney(Math.min(...amounts)) : 0,
          transactions: sorted.slice(0, limit).map((tx) => {
            const localTime = formatLocalTimeKey(tx.date);
            const walletName = tx.accountId ? walletMap.get(tx.accountId)?.name : undefined;
            const toWalletName = tx.toAccountId ? walletMap.get(tx.toAccountId)?.name : undefined;
            return {
              id: tx.id,
              date: formatLocalDateKey(tx.date),
              ...(localTime ? { time: localTime } : {}),
              type: tx.type,
              amount: normalizeMoney(tx.amount),
              description: (tx.description || "").slice(0, 70),
              category:
                (tx.categoryId ? categoryMap.get(tx.categoryId)?.name : undefined) ??
                (tx.type === "transfer" ? "Transfer" : "Uncategorized"),
              ...(walletName ? { wallet: walletName } : {}),
              ...(toWalletName ? { toWallet: toWalletName } : {}),
              ...(tx.note ? { note: tx.note.slice(0, 60) } : {}),
              ...(tx.budgetId && budgetMap.get(tx.budgetId)?.name
                ? { budget: budgetMap.get(tx.budgetId)!.name }
                : {}),
            };
          }),
        },
      };
    }

    case "getCategoryBreakdown": {
      const periodBounds = resolvePeriodShorthand(
        args.period,
        refDate,
        dataset.billingPeriodStartDay || 1,
      );
      const fromDate =
        typeof args.fromDate === "string" && args.fromDate.trim()
          ? args.fromDate.trim()
          : typeof args.startDate === "string" && args.startDate.trim()
            ? args.startDate.trim()
            : periodBounds.fromDate;
      const toDate =
        typeof args.toDate === "string" && args.toDate.trim()
          ? args.toDate.trim()
          : typeof args.endDate === "string" && args.endDate.trim()
            ? args.endDate.trim()
            : periodBounds.toDate;
      const typeFilter = args.type === "income" ? "income" : "expense";

      const matches = filterByDateBounds(eligible, fromDate, toDate).filter(
        (tx) => tx.type === typeFilter,
      );
      const total = sumMoney(matches, (tx) => tx.amount);
      const grouped = new Map<string, { name: string; amount: number; count: number }>();

      for (const tx of matches) {
        const cat = tx.categoryId ? categoryMap.get(tx.categoryId) : undefined;
        const key = cat?.id ?? "uncategorized";
        const prev = grouped.get(key) ?? {
          name: cat?.name ?? "Uncategorized",
          amount: 0,
          count: 0,
        };
        grouped.set(key, {
          name: prev.name,
          amount: addMoney(prev.amount, tx.amount),
          count: prev.count + 1,
        });
      }

      const categories = Array.from(grouped.values())
        .sort((a, b) => b.amount - a.amount)
        .map((c) => ({
          ...c,
          percentage: total > 0 ? roundToTwo((c.amount / total) * 100) : 0,
        }));

      return {
        tool: "getCategoryBreakdown",
        data: {
          currency: dataset.currency,
          type: typeFilter,
          fromDate: fromDate || "all",
          toDate: toDate || "all",
          totalAmount: total,
          transactionCount: matches.length,
          categories: categories.slice(0, 12),
        },
      };
    }

    case "comparePeriods": {
      const periodAStart =
        typeof args.periodAStart === "string" ? args.periodAStart : undefined;
      const periodAEnd =
        typeof args.periodAEnd === "string" ? args.periodAEnd : undefined;
      const periodBStart =
        typeof args.periodBStart === "string" ? args.periodBStart : undefined;
      const periodBEnd =
        typeof args.periodBEnd === "string" ? args.periodBEnd : undefined;
      const categoryName =
        typeof args.categoryName === "string" ? args.categoryName.trim() : "";

      const base = categoryName
        ? eligible.filter((tx) =>
            matchesCategoryName(tx, categoryMap, categoryName),
          )
        : eligible;

      const txsA = filterByDateBounds(base, periodAStart, periodAEnd);
      const txsB = filterByDateBounds(base, periodBStart, periodBEnd);

      const summarize = (list: Transaction[]) => {
        const income = sumMoney(
          list.filter((t) => t.type === "income"),
          (t) => t.amount,
        );
        const expenses = sumMoney(
          list.filter((t) => t.type === "expense"),
          (t) => t.amount,
        );
        return {
          income,
          expenses,
          net: subtractMoney(income, expenses),
          count: list.length,
        };
      };

      const a = summarize(txsA);
      const b = summarize(txsB);
      const expenseDiff = subtractMoney(a.expenses, b.expenses);
      const expenseChangePercent =
        b.expenses > 0 ? roundToTwo((expenseDiff / b.expenses) * 100) : null;

      return {
        tool: "comparePeriods",
        data: {
          currency: dataset.currency,
          categoryFilter: categoryName || "all",
          periodA: { from: periodAStart, to: periodAEnd, ...a },
          periodB: { from: periodBStart, to: periodBEnd, ...b },
          expenseDifference: expenseDiff,
          expenseChangePercent,
        },
      };
    }

    case "getMonthlyTrend": {
      const months = Math.min(12, Math.max(1, Number(args.months) || 6));
      const categoryName =
        typeof args.categoryName === "string" ? args.categoryName.trim() : "";
      const base = categoryName
        ? eligible.filter((tx) =>
            matchesCategoryName(tx, categoryMap, categoryName),
          )
        : eligible;

      const series: Array<{
        month: string;
        income: number;
        expenses: number;
        net: number;
        count: number;
      }> = [];

      const safeBillingDay = Math.min(31, Math.max(1, Math.floor(dataset.billingPeriodStartDay || 1)));
      if (safeBillingDay !== 1) {
        const cycles: Array<{ start: Date; end: Date }> = [];
        let cursor = getDateRangeForBillingPeriod(safeBillingDay, refDate);
        for (let i = 0; i < months; i += 1) {
          cycles.unshift(cursor);
          cursor = getDateRangeForBillingPeriod(safeBillingDay, subDays(cursor.start, 1));
        }
        for (const cycle of cycles) {
          const mTxs = base.filter((tx) => {
            const d = safeParseDate(tx.date);
            return d !== null && d >= cycle.start && d <= cycle.end;
          });
          const income = sumMoney(
            mTxs.filter((t) => t.type === "income"),
            (t) => t.amount,
          );
          const expenses = sumMoney(
            mTxs.filter((t) => t.type === "expense"),
            (t) => t.amount,
          );
          series.push({
            month: `${format(cycle.start, "MMM d")}–${format(cycle.end, "MMM d")}`,
            income,
            expenses,
            net: subtractMoney(income, expenses),
            count: mTxs.length,
          });
        }
      } else {
        for (let i = months - 1; i >= 0; i -= 1) {
          const mStart = startOfMonth(subMonths(refDate, i));
          const mEnd = endOfMonth(mStart);
          const mTxs = base.filter((tx) => {
            const d = safeParseDate(tx.date);
            return d !== null && d >= mStart && d <= mEnd;
          });
          const income = sumMoney(
            mTxs.filter((t) => t.type === "income"),
            (t) => t.amount,
          );
          const expenses = sumMoney(
            mTxs.filter((t) => t.type === "expense"),
            (t) => t.amount,
          );
          series.push({
            month: format(mStart, "MMM yyyy"),
            income,
            expenses,
            net: subtractMoney(income, expenses),
            count: mTxs.length,
          });
        }
      }

      return {
        tool: "getMonthlyTrend",
        data: {
          currency: dataset.currency,
          categoryFilter: categoryName || "all",
          months,
          series,
        },
      };
    }

    case "getBudgetAndDebtDetails": {
      // B1: archived wallets stay in balance totals, matching dashboard
      // net worth (period totals above already include their history).
      const nonDeletedWallets = dataset.wallets.filter((w) => !w.deleted);
      const balances = walletService.calculateWalletBalances(
        nonDeletedWallets,
        dataset.transactions.filter((tx) => !tx.deleted),
      );
      const visibleWallets = nonDeletedWallets
        .filter((w) => dataset.includeSecretVaults || !isSecretWallet(w))
        .map((w) => ({
          name: w.name,
          type: w.type,
          balance: normalizeMoney(balances[w.id] ?? 0),
          isSecret: isSecretWallet(w),
          archived: Boolean(w.archived),
        }));

      const safeBillingDay = Math.min(31, Math.max(1, Math.floor(dataset.billingPeriodStartDay || 1)));
      const cycleRange =
        safeBillingDay !== 1
          ? getDateRangeForBillingPeriod(safeBillingDay, refDate)
          : { start: startOfMonth(refDate), end: endOfMonth(refDate) };
      const monthExpenses = eligible.filter((tx) => {
        const d = safeParseDate(tx.date);
        return tx.type === "expense" && d !== null && d >= cycleRange.start && d <= cycleRange.end;
      });

      const budgets = dataset.budgets
        .filter((b) => !b.deleted)
        .map((b) => {
          const used = sumMoney(
            monthExpenses.filter((tx) => tx.budgetId === b.id),
            (tx) => tx.amount,
          );
          const limit = normalizeMoney(b.amount);
          return {
            name: b.name,
            limit,
            used,
            remaining: subtractMoney(limit, used),
            percentage: limit > 0 ? roundToTwo((used / limit) * 100) : 0,
            resetDay: b.resetDay,
          };
        });

      const activePayments = dataset.debtPayments.filter((p) => !p.deleted);
      const debts = dataset.debts
        .filter((d) => !d.deleted)
        .map((d) => {
          const paid = sumMoney(
            activePayments.filter((p) => p.debtId === d.id),
            (p) => p.amount,
          );
          const total = normalizeMoney(d.totalAmount || 0);
          return {
            name: d.name,
            direction: d.type === "owed_to_me" ? "owed_to_me" : "i_owe",
            totalAmount: total,
            paid,
            remaining: Math.max(0, subtractMoney(total, paid)),
            minimumPayment: d.minimumPayment ? normalizeMoney(d.minimumPayment) : undefined,
            dueDate: d.dueDate ? d.dueDate.slice(0, 10) : undefined,
            paymentCount: activePayments.filter((p) => p.debtId === d.id).length,
          };
        });

      return {
        tool: "getBudgetAndDebtDetails",
        data: {
          currency: dataset.currency,
          wallets: visibleWallets,
          totalLiquidBalance: sumMoney(visibleWallets, (w) => w.balance),
          budgets,
          debts,
        },
      };
    }

    case "calculate": {
      if (Array.isArray(args.expressions) && args.expressions.length > 0) {
        const items = args.expressions.slice(0, 12).map((entry: any) => {
          const expr =
            typeof entry === "string"
              ? entry
              : typeof entry?.expression === "string"
                ? entry.expression
                : "";
          const label =
            typeof entry === "object" && typeof entry?.label === "string"
              ? entry.label.trim()
              : undefined;
          const res = evaluateMathExpression(expr);
          return res.ok
            ? {
                ...(label ? { label } : {}),
                expression: expr,
                result: res.value,
                formatted: res.formatted,
              }
            : {
                ...(label ? { label } : {}),
                expression: expr,
                error: res.error,
              };
        });
        return {
          tool: "calculate",
          data: { results: items },
        };
      }

      const expression = typeof args.expression === "string" ? args.expression : "";
      const label = typeof args.label === "string" ? args.label.trim() : undefined;
      const res = evaluateMathExpression(expression);
      return {
        tool: "calculate",
        data: res.ok
          ? {
              ...(label ? { label } : {}),
              expression,
              result: res.value,
              formatted: res.formatted,
            }
          : {
              ...(label ? { label } : {}),
              expression,
              error: res.error,
            },
      };
    }

    case "runAnalyticsSql": {
      return {
        tool: "runAnalyticsSql",
        data: {
          error: "runAnalyticsSql must be executed asynchronously via executeSafeAnalyticsSql.",
        },
      };
    }
  }
}

export function isValidQueryToolName(value: unknown): value is FinancialQueryToolName {
  return (
    value === "searchTransactions" ||
    value === "getCategoryBreakdown" ||
    value === "comparePeriods" ||
    value === "getMonthlyTrend" ||
    value === "getBudgetAndDebtDetails" ||
    value === "runAnalyticsSql" ||
    value === "calculate"
  );
}

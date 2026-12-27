import { useMemo, useState, useEffect } from "react";
import { useSelector } from "react-redux";
import { createSelector } from "@reduxjs/toolkit";
import { RootState } from "../../../app/store";
import { format, subMonths, startOfMonth, endOfMonth } from "date-fns";
import { Category, Budget, Debt, DebtPayment } from "../../../shared/types";
import { subtractMoney, sumMoney } from "../../../shared/utils";
import { db } from "../../../infrastructure/database/repositories";
import type { AnalysisSqlAggregates } from "../../transactions/repositories/transactionsRepository";

const EMPTY_RECORD: Record<string, never> = {};

const selectCategoriesArray = createSelector(
  [(state: RootState) => state.categories?.items || EMPTY_RECORD],
  (items): Category[] => Object.values(items || {}),
);

const selectBudgetsArray = createSelector(
  [(state: RootState) => state.budgets?.items || EMPTY_RECORD],
  (items): Budget[] => Object.values(items || {}),
);

const selectDebtsArray = createSelector(
  [(state: RootState) => state.debts?.items || EMPTY_RECORD],
  (items): Debt[] => Object.values(items || {}),
);

const selectDebtPaymentsArray = createSelector(
  [(state: RootState) => state.debts?.payments || EMPTY_RECORD],
  (payments): DebtPayment[] => Object.values(payments || {}),
);

const selectLoadingState = createSelector(
  [
    (state: RootState) => (state.categories ? state.categories.loading : false),
    (state: RootState) => (state.budgets ? state.budgets.loading : false),
    (state: RootState) => (state.debts ? state.debts.loading : false),
  ],
  (categoriesLoading, budgetsLoading, debtsLoading) =>
    categoriesLoading || budgetsLoading || debtsLoading,
);

export interface AnalyticsData {
  summary: {
    totalIncome: number;
    totalExpenses: number;
    balance: number;
    transactionCount: number;
  };
  categoryBreakdown: {
    category: Category;
    amount: number;
    count: number;
    percentage: number;
  }[];
  monthlyTrends: {
    month: string;
    income: number;
    expenses: number;
    balance: number;
  }[];
  budgetUsage: {
    budget: Budget;
    used: number;
    percentage: number;
    status: "under" | "over" | "exact";
  }[];
  debtOverview: {
    totalDebt: number;
    totalPaid: number;
    remainingDebt: number;
    debts: {
      debt: Debt;
      totalPaid: number;
      remainingAmount: number;
    }[];
  };
  topCategories: {
    income: { category: Category; amount: number }[];
    expense: { category: Category; amount: number }[];
  };
}

export interface UseAnalysisDataOptions {
  startDate?: Date;
  endDate?: Date;
  categoryIds?: string[];
  walletIds?: string[];
  transactionType?: "income" | "expense" | "both";
}

export const useAnalysisData = (
  options: UseAnalysisDataOptions = {},
): {
  data: AnalyticsData;
  isLoading: boolean;
  isEmpty: boolean;
} => {
  const categories = useSelector(selectCategoriesArray);
  const budgets = useSelector(selectBudgetsArray);
  const debts = useSelector(selectDebtsArray);
  const debtPayments = useSelector(selectDebtPaymentsArray);
  const dataVersion = useSelector(
    (state: RootState) => state.transactions?.dataVersion ?? 0,
  );
  const storeLoading = useSelector(selectLoadingState);

  const [sqlAgg, setSqlAgg] = useState<AnalysisSqlAggregates | null>(null);
  const [aggLoading, setAggLoading] = useState<boolean>(true);

  const startMs = options.startDate ? options.startDate.getTime() : null;
  const endMs = options.endDate ? options.endDate.getTime() : null;
  const categoryKey = options.categoryIds ? options.categoryIds.join(",") : "";
  const walletKey = options.walletIds ? options.walletIds.join(",") : "";
  const txType = options.transactionType ?? "both";

  useEffect(() => {
    let active = true;
    setAggLoading(true);

    const now = new Date();
    const startDate = startMs !== null ? new Date(startMs) : subMonths(now, 12);
    const endDate = endMs !== null ? new Date(endMs) : now;
    const trendStart = startOfMonth(subMonths(now, 5));
    const trendEnd = endOfMonth(now);

    db.transactions
      .getAnalysisAggregates({
        startIso: startDate.toISOString(),
        endIso: endDate.toISOString(),
        trendStartIso: trendStart.toISOString(),
        trendEndIso: trendEnd.toISOString(),
        categoryIds: categoryKey ? categoryKey.split(",") : undefined,
        walletIds: walletKey ? walletKey.split(",") : undefined,
        transactionType: txType,
      })
      .then((res) => {
        if (active) {
          setSqlAgg(res);
          setAggLoading(false);
        }
      })
      .catch((err) => {
        console.warn("[useAnalysisData] SQL aggregation failed:", err);
        if (active) setAggLoading(false);
      });

    return () => {
      active = false;
    };
  }, [startMs, endMs, categoryKey, walletKey, txType, dataVersion]);

  const data = useMemo<AnalyticsData>(() => {
    const categoryMap = new Map(categories.map((cat) => [cat.id, cat]));

    const summary = {
      totalIncome: sqlAgg?.totalIncome ?? 0,
      totalExpenses: sqlAgg?.totalExpenses ?? 0,
      balance: sqlAgg?.balance ?? 0,
      transactionCount: sqlAgg?.transactionCount ?? 0,
    };

    const categoryBreakdownArray = (sqlAgg?.categoryTotals || [])
      .map((row) => {
        const category = categoryMap.get(row.categoryId);
        if (!category) return null;
        const totalForType =
          category.type === "income" ? summary.totalIncome : summary.totalExpenses;
        return {
          category,
          amount: row.amount,
          count: row.count,
          percentage: totalForType > 0 ? (row.amount / totalForType) * 100 : 0,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.amount - a.amount);

    const trendByYm = new Map(
      (sqlAgg?.monthlyTrends || []).map((m) => [m.ym, m]),
    );
    const monthlyTrends: AnalyticsData["monthlyTrends"] = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const monthStart = startOfMonth(subMonths(now, i));
      const ym = format(monthStart, "yyyy-MM");
      const hit = trendByYm.get(ym);
      monthlyTrends.push({
        month: format(monthStart, "MMM yyyy"),
        income: hit?.income ?? 0,
        expenses: hit?.expenses ?? 0,
        balance: hit?.balance ?? 0,
      });
    }

    const budgetSpentMap = sqlAgg?.budgetSpent || {};
    const budgetUsage = budgets
      .filter((b) => !b.deleted)
      .map((budget) => {
        const used = budgetSpentMap[budget.id] || 0;
        const pct = budget.amount > 0 ? (used / budget.amount) * 100 : 0;
        let status: "under" | "over" | "exact" = "under";
        if (pct > 100) status = "over";
        else if (pct === 100) status = "exact";
        return { budget, used, percentage: pct, status };
      })
      .sort((a, b) => b.percentage - a.percentage);

    const debtItems = debts.map((debt) => {
      const payments = debtPayments.filter((payment) => payment.debtId === debt.id);
      const totalPaid = sumMoney(payments, (payment) => payment.amount);
      const remainingAmount = Math.max(0, subtractMoney(debt.totalAmount || 0, totalPaid));
      return { debt, totalPaid, remainingAmount };
    });

    const debtOverview = {
      totalDebt: sumMoney(debts, (debt) => debt.totalAmount || 0),
      totalPaid: sumMoney(debtItems, (item) => item.totalPaid),
      remainingDebt: sumMoney(debtItems, (item) => item.remainingAmount),
      debts: debtItems,
    };

    const topCategories = {
      income: categoryBreakdownArray
        .filter((item) => item.category.type === "income")
        .slice(0, 5)
        .map((item) => ({ category: item.category, amount: item.amount })),
      expense: categoryBreakdownArray
        .filter((item) => item.category.type === "expense")
        .slice(0, 5)
        .map((item) => ({ category: item.category, amount: item.amount })),
    };

    return {
      summary,
      categoryBreakdown: categoryBreakdownArray,
      monthlyTrends,
      budgetUsage,
      debtOverview,
      topCategories,
    };
  }, [sqlAgg, categories, budgets, debts, debtPayments]);

  const isEmpty = data.summary.transactionCount === 0;

  return {
    data,
    isLoading: storeLoading || aggLoading,
    isEmpty,
  };
};

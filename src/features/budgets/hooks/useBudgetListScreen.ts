import { useEffect, useState, useCallback } from "react";

import { useDispatch, useSelector } from "react-redux";
import { useNavigation } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { RootState, AppDispatch } from "../../../app/store";
import { fetchBudgets } from "../store/budgetsSlice";
import { fetchCategories } from "../../categories/store/categoriesSlice";
import { getCurrentBillingPeriod } from "../utils/billingPeriod";
import {
  getDateRangeForBillingPeriod,
  percentage,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import { startOfWeek, endOfWeek } from "date-fns";
import { BudgetStackParamList } from "../../../shared/types";
import { db } from "../../../infrastructure/database/repositories";

type BudgetListNavigationProp = StackNavigationProp<
  BudgetStackParamList,
  "BudgetList"
>;

export function useBudgetListScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigation = useNavigation<BudgetListNavigationProp>();

  const [refreshing, setRefreshing] = useState(false);
  const [progressLoaded, setProgressLoaded] = useState(false);
  const [budgetProgressMap, setBudgetProgressMap] = useState<
    Record<string, { spent: number; remaining: number; percentageUsed: number }>
  >({});

  const { items: budgets, ids, loading: budgetsLoading } = useSelector(
    (state: RootState) => state.budgets,
  );
  const dataVersion = useSelector(
    (state: RootState) => state.transactions.dataVersion,
  );
  const { items: categoriesMap } = useSelector(
    (state: RootState) => state.categories,
  );
  const settingsData = useSelector((state: RootState) => state.settings.data);

  const loadData = useCallback(
    async (force = false) => {
      try {
        await dispatch(fetchBudgets({ force }));
        await dispatch(fetchCategories({ force }));

        // Only show skeletons on the initial load; keep existing progress visible
        // during background refreshes to avoid flashing & layout thrash.
        setProgressLoaded((prev) => prev);
        let start: Date;
        let end: Date;

        if (settingsData && typeof settingsData.billingPeriodStartDay === "number") {
          const range = getDateRangeForBillingPeriod(settingsData.billingPeriodStartDay);
          start = range.start;
          end = range.end;
        } else {
          const range = await getCurrentBillingPeriod();
          start = range.start;
          end = range.end;
        }

        const fetchedBudgets = await db.budgets.getAllBudgets();

        const promises = (fetchedBudgets || []).map(async (b: any) => {
          try {
            const isWeekly = b.period === "weekly";
            const bStart = isWeekly ? startOfWeek(new Date(), { weekStartsOn: 1 }) : start;
            const bEnd = isWeekly ? endOfWeek(new Date(), { weekStartsOn: 1 }) : end;
            const progress = await db.budgets.getBudgetProgressForPeriod(
              b.id,
              bStart.toISOString(),
              bEnd.toISOString(),
            );
            return { id: b.id, progress };
          } catch {
            return { id: b.id, progress: null };
          }
        });

        const results = await Promise.all(promises);
        const map: Record<
          string,
          { spent: number; remaining: number; percentageUsed: number }
        > = {};
        results.forEach((r: any) => {
          if (r.progress) {
            map[r.id] = {
              spent: r.progress.spent,
              remaining: r.progress.remaining,
              percentageUsed: r.progress.percentageUsed,
            };
          }
        });
        setBudgetProgressMap(map);
        setProgressLoaded(true);
      } catch (error) {
        console.error("Failed to load budget data", error);
        setProgressLoaded(true);
      }
    },
    [dispatch, settingsData],
  );

  useEffect(() => {
    loadData(false);
  }, [loadData, ids.length, dataVersion]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(true);
    setRefreshing(false);
  };

  const totalBudget = sumMoney(ids, (id) => budgets[id]?.amount || 0);
  const totalSpent = progressLoaded
    ? sumMoney(ids, (id) => budgetProgressMap[id]?.spent || 0)
    : 0;

  const totalRemaining = subtractMoney(totalBudget, totalSpent);
  const totalProgressPercentage = totalBudget > 0 ? percentage(totalSpent, totalBudget) : 0;
  const isTotalOver = totalSpent > totalBudget;

  return {
    navigation,
    refreshing,
    progressLoaded,
    budgetProgressMap,
    budgets,
    ids,
    budgetsLoading,
    categoriesMap,
    handleRefresh,
    totalBudget,
    totalSpent,
    totalRemaining,
    totalProgressPercentage,
    isTotalOver,
  };
}

export type BudgetListScreenController = ReturnType<typeof useBudgetListScreen>;

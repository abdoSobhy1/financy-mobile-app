import { Alert } from "react-native";
import { deleteBudget } from "../store/budgetsSlice";
import {
  percentage,
  getDateRangeForBillingPeriod,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import { useEffect, useMemo, useState } from "react";

import { useDispatch, useSelector } from "react-redux";
import { useNavigation, useRoute, RouteProp } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { RootState, AppDispatch } from "../../../app/store";
import { startOfWeek, endOfWeek } from "date-fns";
import { BudgetStackParamList, Transaction } from "../../../shared/types";
import { db } from "../../../infrastructure/database/repositories";

export function useBudgetDetailsScreen() {
  const route = useRoute<RouteProp<BudgetStackParamList, "BudgetDetails">>();
  const navigation = useNavigation<StackNavigationProp<BudgetStackParamList, "BudgetDetails">>();
  const dispatch = useDispatch<AppDispatch>();

  const { budgetId } = route.params;
  const budget = useSelector((state: RootState) => state.budgets.items[budgetId]);
  const dataVersion = useSelector((state: RootState) => state.transactions.dataVersion);
  const categoriesMap = useSelector((state: RootState) => state.categories.items);
  const settingsData = useSelector((state: RootState) => state.settings.data);

  const [budgetTransactions, setBudgetTransactions] = useState<Transaction[]>([]);
  const [sqlSpent, setSqlSpent] = useState<number>(0);

  const periodRange = useMemo(() => {
    if (budget?.period === "weekly") {
      return {
        start: startOfWeek(new Date(), { weekStartsOn: 1 }),
        end: endOfWeek(new Date(), { weekStartsOn: 1 }),
      };
    }
    const startDay = settingsData?.billingPeriodStartDay ?? 1;
    return getDateRangeForBillingPeriod(startDay);
  }, [budget?.period, settingsData?.billingPeriodStartDay]);

  useEffect(() => {
    let active = true;
    if (!budget) {
      setBudgetTransactions([]);
      setSqlSpent(0);
      return;
    }
    const startIso = periodRange.start.toISOString();
    const endIso = periodRange.end.toISOString();
    Promise.all([
      db.budgets.getBudgetProgressForPeriod(budgetId, startIso, endIso),
      db.transactions.getTransactionsForBudgetPeriod(
        budgetId,
        budget.categoryId,
        startIso,
        endIso,
      ),
    ])
      .then(([progress, rows]) => {
        if (!active) return;
        setBudgetTransactions(rows);
        setSqlSpent(progress?.spent ?? sumMoney(rows, (tx) => tx.amount));
      })
      .catch(() => {
        if (!active) return;
        setBudgetTransactions([]);
        setSqlSpent(0);
      });
    return () => {
      active = false;
    };
  }, [budget, budgetId, periodRange, dataVersion]);

  // Exact SQL aggregate across ALL matching expenses in the period (never capped at 200 rows)
  const spent = sqlSpent;
  const remaining = subtractMoney(budget?.amount ?? 0, spent);
  const progressPercentage = percentage(spent, budget?.amount ?? 0);
  const isOver = spent > (budget?.amount ?? 0);
  const daysLeft = Math.max(
    1,
    Math.ceil((periodRange.end.getTime() - Date.now()) / (1000 * 60 * 60 * 24)),
  );
  const safeDaily = Math.max(0, remaining / daysLeft);
  const category = budget?.categoryId ? categoriesMap[budget.categoryId] : null;

  const handleDelete = () => {
    if (!budget) return;
    Alert.alert(
      "Delete Budget",
      `Are you sure you want to delete "${budget.name}"?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            await dispatch(deleteBudget(budget.id));
            navigation.goBack();
          },
        },
      ],
    );
  };

  return {
    navigation,
    budgetId,
    budget,
    categoriesMap,
    periodRange,
    budgetTransactions,
    spent,
    remaining,
    progressPercentage,
    isOver,
    daysLeft,
    safeDaily,
    category,
    handleDelete,
  };
}

export type BudgetDetailsScreenController = ReturnType<typeof useBudgetDetailsScreen>;

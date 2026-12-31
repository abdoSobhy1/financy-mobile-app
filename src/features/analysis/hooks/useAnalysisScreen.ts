import { useNavigation } from "@react-navigation/native";
import { useCallback, useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import type { AppDispatch, RootState } from "../../../app/store";
import { invalidateTransactions } from "../../transactions/store/transactionsSlice";
import { fetchBudgets } from "../../budgets/store/budgetsSlice";
import { fetchCategories } from "../../categories/store/categoriesSlice";

import { getBillingCycleRangeForFilter } from "../model/financialContextBuilder";
import { useAnalysisData } from "./useAnalysisData";
import { useAiAnalysis } from "./useAiAnalysis";

export function useAnalysisScreen() {

  const dispatch = useDispatch<AppDispatch>();
  const navigation = useNavigation<any>();
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<"This Month" | "Last Month" | "3 Months">("This Month");
  const [selectedSliceIndex, setSelectedSliceIndex] = useState<number | null>(null);
  const billingPeriodStartDay = useSelector(
    (state: RootState) => state.settings?.data?.billingPeriodStartDay ?? 1,
  );

  const dateRange = useMemo(
    () => getBillingCycleRangeForFilter(filter, billingPeriodStartDay),
    [filter, billingPeriodStartDay],
  );

  const { data: analyticsData } = useAnalysisData(dateRange);
  const aiAnalysis = useAiAnalysis({
    filter,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate,
  });

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      dispatch(invalidateTransactions());
      await Promise.all([
        dispatch(fetchCategories({ force: true })),
        dispatch(fetchBudgets({ force: true })),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [dispatch]);

  const handleOpenAiChat = useCallback(() => {
    if (!aiAnalysis.isAvailable) return;
    navigation.navigate("AiChat", { initialPeriod: filter });
  }, [navigation, filter, aiAnalysis.isAvailable]);

  const { summary, categoryBreakdown, monthlyTrends, budgetUsage } = analyticsData;
  return {
    navigation,
    refreshing,
    filter,
    setFilter,
    selectedSliceIndex,
    setSelectedSliceIndex,
    onRefresh,
    handleOpenAiChat,
    summary,
    categoryBreakdown,
    monthlyTrends,
    budgetUsage,
    aiAnalysis,
  };
}

export type AnalysisScreenController = ReturnType<typeof useAnalysisScreen>;

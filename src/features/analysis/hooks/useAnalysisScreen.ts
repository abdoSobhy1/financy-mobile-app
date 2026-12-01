import { useNavigation } from "@react-navigation/native";
import { endOfMonth, startOfMonth, subMonths } from "date-fns";
import { useCallback, useMemo, useState } from "react";

import { useAnalysisData } from "./useAnalysisData";
import { useAiAnalysis } from "./useAiAnalysis";

export function useAnalysisScreen() {

  const navigation = useNavigation<any>();
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<"This Month" | "Last Month" | "3 Months">("This Month");
  const [selectedSliceIndex, setSelectedSliceIndex] = useState<number | null>(null);

  const dateRange = useMemo(() => {
    const now = new Date();
    if (filter === "This Month") {
      return { startDate: startOfMonth(now), endDate: endOfMonth(now) };
    }
    if (filter === "Last Month") {
      const lastMonth = subMonths(now, 1);
      return { startDate: startOfMonth(lastMonth), endDate: endOfMonth(lastMonth) };
    }
    return { startDate: startOfMonth(subMonths(now, 2)), endDate: endOfMonth(now) };
  }, [filter]);

  const { data: analyticsData } = useAnalysisData(dateRange);
  const aiAnalysis = useAiAnalysis({
    filter,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate,
  });

  const onRefresh = () => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 600);
  };

  const handleOpenAiChat = useCallback(() => {
    navigation.navigate("AiChat", { initialPeriod: filter });
  }, [navigation, filter]);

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

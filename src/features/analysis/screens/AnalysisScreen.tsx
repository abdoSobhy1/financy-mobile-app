import { AiInsightsCard } from "../components/AiInsightsCard";
import { SpendingBreakdown } from "../components/SpendingBreakdown";
import { CashFlowTrend } from "../components/CashFlowTrend";
import { BudgetHealth } from "../components/BudgetHealth";
import { useAnalysisScreen } from "../hooks/useAnalysisScreen";

import React from "react";
import { RefreshControl, ScrollView, StatusBar, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { FilterChips, useTabBarHeight } from "../../../shared/ui";
import { AppHeader } from "../../../shared/ui/AppHeader";

export const AnalysisScreen: React.FC = () => {
  const { navigation, refreshing, filter, setFilter, selectedSliceIndex, setSelectedSliceIndex, onRefresh, handleOpenAiChat, summary, categoryBreakdown, monthlyTrends, budgetUsage, aiAnalysis } = useAnalysisScreen();
  const insets = useSafeAreaInsets();
  const {
    colors,
    spacing,
    isDark,
  } = useAppTheme();
  const tabBarHeight = useTabBarHeight();

  return (
    <View
      style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />
      <AppHeader
        title="Analytics"
        rightAction={
          aiAnalysis.isAvailable ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <TouchableOpacity
                onPress={handleOpenAiChat}
                activeOpacity={0.75}
                accessibilityLabel="Open Financy AI Chat"
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 19,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.primaryContainer,
                }}
              >
                <Ionicons
                  name="sparkles"
                  size={18}
                  color={colors.onPrimaryContainer}
                />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => navigation.navigate("Settings")}
                activeOpacity={0.7}
                accessibilityLabel="Open Settings"
                style={{
                  width: 42,
                  height: 42,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Ionicons
                  name="settings-outline"
                  size={24}
                  color={colors.onBackground}
                />
              </TouchableOpacity>
            </View>
          ) : undefined
        }
      />
      <FilterChips
        options={["This Month", "Last Month", "3 Months"]}
        selected={filter}
        onSelect={(f) => {
          setSelectedSliceIndex(null);
          setFilter(f as any);
        }}
        style={{
          marginBottom: spacing.md,
        }}
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
        }}
      />

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
          />
        }
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingBottom: tabBarHeight,
        }}
        showsVerticalScrollIndicator={false}>
        <AiInsightsCard aiAnalysis={aiAnalysis} onOpenChat={handleOpenAiChat} />
        <SpendingBreakdown
          categoryBreakdown={categoryBreakdown}
          summary={summary}
          selectedSliceIndex={selectedSliceIndex}
          setSelectedSliceIndex={setSelectedSliceIndex}
        />
        <CashFlowTrend monthlyTrends={monthlyTrends} summary={summary} />
        <BudgetHealth navigation={navigation} budgetUsage={budgetUsage} />
      </ScrollView>
    </View>
  );
};

export default AnalysisScreen;

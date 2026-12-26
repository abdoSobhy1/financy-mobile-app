import { AiInsightsCard } from "../components/AiInsightsCard";
import { SpendingBreakdown } from "../components/SpendingBreakdown";
import { CashFlowTrend } from "../components/CashFlowTrend";
import { BudgetHealth } from "../components/BudgetHealth";
import { useAnalysisScreen } from "../hooks/useAnalysisScreen";

import React from "react";
import { RefreshControl, ScrollView, StatusBar, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import {
  AmbientGlowBackground,
  FilterChips,
  IconChip,
  useTabBarHeight,
} from "../../../shared/ui";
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
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="subtle" />
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />

      <View style={{ flex: 1, paddingTop: insets.top }}>
        <AppHeader
        title="Analytics"
        rightAction={
          aiAnalysis.isAvailable ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <IconChip
                variant="glass"
                shape="circle"
                size={40}
                iconName="chatbubble-ellipses-outline"
                iconSize={19}
                accessibilityLabel="Open AI assistant chat"
                haptic="key"
                onPress={handleOpenAiChat}
              />
              <IconChip
                variant="glass"
                shape="circle"
                size={40}
                iconName="settings-outline"
                iconSize={19}
                accessibilityLabel="Open settings"
                onPress={() => navigation.navigate("Settings")}
              />
            </View>
          ) : undefined
        }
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
          paddingTop: spacing.xs,
          paddingHorizontal: spacing.lg,
          paddingBottom: tabBarHeight + 12,
        }}
        showsVerticalScrollIndicator={false}>
        <FilterChips
          variant="segmented"
          options={["This Month", "Last Month", "3 Months"]}
          selected={filter}
          onSelect={(f) => {
            setSelectedSliceIndex(null);
            setFilter(f as any);
          }}
          style={{
            marginBottom: spacing.md,
          }}
        />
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
    </View>
  );
};

export default AnalysisScreen;

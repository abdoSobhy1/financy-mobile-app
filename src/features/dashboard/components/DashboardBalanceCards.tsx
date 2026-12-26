import React, { useEffect } from "react";
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { subtractMoney } from "../../../shared/utils";
import { Card } from "../../../shared/ui";
import type { DashboardScreenController } from "../hooks/useDashboardScreen";

const HIT_SLOP = { top: 10, bottom: 10, left: 10, right: 10 };

interface DashboardBalanceCardsProps {
  SCREEN_WIDTH: number;
  activeCardIndex: DashboardScreenController["activeCardIndex"];
  setActiveCardIndex: DashboardScreenController["setActiveCardIndex"];
  balanceHistory: DashboardScreenController["balanceHistory"];
  toggleHideBalances: DashboardScreenController["toggleHideBalances"];
  hideBalances: DashboardScreenController["hideBalances"];
  maskCurrency: DashboardScreenController["maskCurrency"];
  balance: DashboardScreenController["balance"];
  balanceChangePct: DashboardScreenController["balanceChangePct"];
  totalIncome: DashboardScreenController["totalIncome"];
  totalExpenses: DashboardScreenController["totalExpenses"];
  budgetedExpenses: DashboardScreenController["budgetedExpenses"];
  totalBudget: DashboardScreenController["totalBudget"];
  daysLeftInPeriod: DashboardScreenController["daysLeftInPeriod"];
  navigation: DashboardScreenController["navigation"];
}

interface InlineStatPillProps {
  tone: "positive" | "negative" | "accent";
  iconName: keyof typeof Ionicons.glyphMap;
  label: string;
  valueText: string;
  onPress?: () => void;
}

function InlineStatPill({ tone, iconName, label, valueText, onPress }: InlineStatPillProps) {
  const { glass, glow, colors, fonts } = useAppTheme();
  const accentBg =
    tone === "positive"
      ? glass.positiveBg
      : tone === "negative"
        ? glass.negativeBg
        : glow.accentGlowSoft;
  const accentFg =
    tone === "positive"
      ? glass.positiveText
      : tone === "negative"
        ? glass.negativeText
        : glow.accentVibrant;

  return (
    <Card
      variant="pill"
      padding="none"
      onPress={onPress}
      style={localStyles.statChipOuter}
      contentStyle={localStyles.statChipInner}>
      <View style={[localStyles.statDotIcon, { backgroundColor: accentBg }]}>
        <Ionicons name={iconName} size={12} color={accentFg} />
      </View>
      <Text
        style={[
          localStyles.statLabel,
          { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
        ]}
        numberOfLines={1}>
        {label}
      </Text>
      <Text
        style={[
          localStyles.statValue,
          {
            color: tone === "accent" ? colors.onBackground : accentFg,
            fontFamily: fonts.bold,
          },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit>
        {valueText}
      </Text>
    </Card>
  );
}

export function DashboardBalanceCards({
  SCREEN_WIDTH,
  activeCardIndex,
  setActiveCardIndex,
  toggleHideBalances,
  hideBalances,
  maskCurrency,
  balance,
  balanceChangePct,
  totalIncome,
  totalExpenses,
  budgetedExpenses,
  totalBudget,
  daysLeftInPeriod,
  navigation,
}: DashboardBalanceCardsProps) {
  const { spacing, colors, glass, typography, fonts, radius } = useAppTheme();
  const pageWidth = SCREEN_WIDTH;

  const budgetPercentUsed =
    totalBudget > 0
      ? Math.min(100, Math.round((budgetedExpenses / totalBudget) * 100))
      : 0;
  const isOverBudget = totalBudget > 0 && budgetedExpenses > totalBudget;
  const remainingBudget = Math.max(0, subtractMoney(totalBudget, budgetedExpenses));
  const dailySafeToSpend = remainingBudget / Math.max(1, daysLeftInPeriod);

  const isPositiveChange = balanceChangePct >= 0;
  const pctSign = balanceChangePct > 0 ? "+" : "";
  const pctArrow = isPositiveChange ? "↑" : "↓";

  const amountOpacity = useSharedValue(1);
  const amountScale = useSharedValue(1);

  useEffect(() => {
    amountOpacity.value = withSequence(
      withTiming(0.35, { duration: 85 }),
      withTiming(1, { duration: 180 }),
    );
    amountScale.value = withSequence(
      withTiming(0.96, { duration: 85 }),
      withTiming(1, { duration: 180 }),
    );
  }, [hideBalances, amountOpacity, amountScale]);

  const balanceAnimStyle = useAnimatedStyle(() => ({
    opacity: amountOpacity.value,
    transform: [{ scale: amountScale.value }],
  }));

  return (
    <ScrollView
      horizontal
      pagingEnabled
      showsHorizontalScrollIndicator={false}
      decelerationRate="fast"
      onScroll={(e) => {
        const index = Math.round(e.nativeEvent.contentOffset.x / pageWidth);
        const clamped = Math.max(0, Math.min(1, index));
        if (clamped !== activeCardIndex) {
          setActiveCardIndex(clamped);
        }
      }}
      scrollEventThrottle={16}
      contentContainerStyle={{
        paddingBottom: spacing.sm,
      }}>
      {/* 1. Hero Net Balance Slide */}
      <View style={[localStyles.heroSlide, { width: pageWidth, paddingHorizontal: spacing.lg }]}>
        <View style={localStyles.labelRow}>
          <Text
            style={[
              typography.bodyMedium,
              { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
            ]}>
            Net balance
          </Text>
          <View
            style={[
              localStyles.periodPill,
              {
                backgroundColor: glass.surfaceElevated,
                borderColor: glass.border,
                borderRadius: radius.pill,
              },
            ]}>
            <Text
              style={{
                fontSize: 11,
                fontFamily: fonts.semibold,
                color: colors.onBackground,
              }}>
              This period
            </Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={hideBalances ? "Show balances" : "Hide balances"}
            onPress={toggleHideBalances}
            hitSlop={HIT_SLOP}
            style={{ padding: 2 }}>
            <Ionicons
              name={hideBalances ? "eye-off-outline" : "eye-outline"}
              size={17}
              color={colors.onSurfaceVariant}
            />
          </TouchableOpacity>
        </View>

        <Animated.Text
          style={[
            localStyles.heroAmount,
            {
              color: colors.onBackground,
              fontFamily: fonts.bold,
            },
            balanceAnimStyle,
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit>
          {maskCurrency(balance)}
        </Animated.Text>

        <View style={[localStyles.trendRow, { marginBottom: spacing.md }]}>
          <View
            style={[
              localStyles.trendPill,
              {
                backgroundColor: isPositiveChange
                  ? glass.positiveBg
                  : glass.negativeBg,
                borderRadius: radius.pill,
              },
            ]}>
            <Text
              style={{
                fontSize: 12,
                fontFamily: fonts.bold,
                color: isPositiveChange ? glass.positiveText : glass.negativeText,
              }}>
              {pctArrow} {pctSign}
              {balanceChangePct.toFixed(1)}%
            </Text>
          </View>
          <Text
            style={{
              fontSize: 12,
              fontFamily: fonts.medium,
              color: colors.onSurfaceVariant,
            }}>
            vs last period
          </Text>
        </View>

        <View style={localStyles.inlineStatsRow}>
          <InlineStatPill
            tone="positive"
            iconName="arrow-down"
            label="Income"
            valueText={maskCurrency(totalIncome, "+")}
          />
          <InlineStatPill
            tone="negative"
            iconName="arrow-up"
            label="Expenses"
            valueText={maskCurrency(totalExpenses, "-")}
          />
        </View>
      </View>

      {/* 2. Hero Budgeted Spend Slide (100% symmetrical structure & visual language) */}
      <View style={[localStyles.heroSlide, { width: pageWidth, paddingHorizontal: spacing.lg }]}>
        <View style={localStyles.labelRow}>
          <Text
            style={[
              typography.bodyMedium,
              { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
            ]}>
            Budgeted spend
          </Text>
          <View
            style={[
              localStyles.periodPill,
              {
                backgroundColor: glass.surfaceElevated,
                borderColor: glass.border,
                borderRadius: radius.pill,
              },
            ]}>
            <Text
              style={{
                fontSize: 11,
                fontFamily: fonts.semibold,
                color: colors.onBackground,
              }}>
              {totalBudget > 0 ? `${daysLeftInPeriod}d left` : "No budgets"}
            </Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Manage budgets"
            onPress={() => (navigation as any).navigate("Budgets")}
            hitSlop={HIT_SLOP}
            style={{ padding: 2 }}>
            <Ionicons
              name="pie-chart-outline"
              size={16}
              color={colors.onSurfaceVariant}
            />
          </TouchableOpacity>
        </View>

        <Animated.Text
          style={[
            localStyles.heroAmount,
            {
              color: colors.onBackground,
              fontFamily: fonts.bold,
            },
            balanceAnimStyle,
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit>
          {maskCurrency(budgetedExpenses)}
        </Animated.Text>

        <View style={[localStyles.trendRow, { marginBottom: spacing.md }]}>
          <View
            style={[
              localStyles.trendPill,
              {
                backgroundColor: isOverBudget
                  ? glass.negativeBg
                  : totalBudget > 0
                    ? glass.positiveBg
                    : glass.surfaceElevated,
                borderRadius: radius.pill,
              },
            ]}>
            <Text
              style={{
                fontSize: 12,
                fontFamily: fonts.bold,
                color: isOverBudget
                  ? glass.negativeText
                  : totalBudget > 0
                    ? glass.positiveText
                    : colors.onSurfaceVariant,
              }}>
              {totalBudget > 0 ? `${budgetPercentUsed}% used` : "Not configured"}
            </Text>
          </View>
          <Text
            style={{
              fontSize: 12,
              fontFamily: fonts.medium,
              color: colors.onSurfaceVariant,
            }}
            numberOfLines={1}>
            {totalBudget > 0
              ? `${maskCurrency(remainingBudget)} remaining`
              : "Set a monthly spending limit"}
          </Text>
        </View>

        {totalBudget > 0 ? (
          <View style={localStyles.inlineStatsRow}>
            <InlineStatPill
              tone="accent"
              iconName="wallet-outline"
              label="Budget"
              valueText={maskCurrency(totalBudget)}
              onPress={() => (navigation as any).navigate("Budgets")}
            />
            <InlineStatPill
              tone={isOverBudget ? "negative" : "positive"}
              iconName="shield-checkmark-outline"
              label="Safe/d"
              valueText={maskCurrency(dailySafeToSpend)}
              onPress={() => (navigation as any).navigate("Budgets")}
            />
          </View>
        ) : (
          <View style={localStyles.inlineStatsRow}>
            <InlineStatPill
              tone="accent"
              iconName="add"
              label="Set budget"
              valueText="Configure"
              onPress={() => (navigation as any).navigate("Budgets")}
            />
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const localStyles = StyleSheet.create({
  heroSlide: {
    paddingTop: 6,
    paddingBottom: 6,
    justifyContent: "center",
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  periodPill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderWidth: 1,
  },
  heroAmount: {
    fontSize: 38,
    lineHeight: 46,
    letterSpacing: -0.8,
    fontVariant: ["tabular-nums"],
    marginBottom: 8,
  },
  trendRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  trendPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  inlineStatsRow: {
    flexDirection: "row",
    gap: 10,
  },
  statChipOuter: {
    flex: 1,
  },
  statChipInner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  statDotIcon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  statLabel: {
    fontSize: 11,
  },
  statValue: {
    fontSize: 12,
    flexShrink: 1,
    fontVariant: ["tabular-nums"],
  },
});

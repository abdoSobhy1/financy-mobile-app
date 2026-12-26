import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AnimatedPressable } from "../../../shared/ui";
import { formatCurrency } from "../../../shared/utils";

type FilterType = "all" | "income" | "expense";

interface TransactionStats {
  totalIncome: number;
  totalExpenses: number;
  balance: number;
}

interface TransactionStatsHeaderProps {
  stats: TransactionStats;
  filterType: FilterType;
  onFilterTypeChange: (type: FilterType) => void;
  onAddTransaction: () => void;
}

export const TransactionStatsHeader: React.FC<TransactionStatsHeaderProps> = ({
  stats,
  filterType,
  onFilterTypeChange,
  onAddTransaction,
}) => {
  const { colors, typography, spacing, radius, isDark } = useAppTheme();

  return (
    <View>
      <View
        style={[
          styles.heroCard,
          {
            backgroundColor: colors.primaryContainer,
            borderRadius: radius.lg,
            padding: spacing.lg,
          },
        ]}>
        <Text
          style={[
            typography.label,
            styles.accountLabel,
            { color: colors.onPrimaryContainer },
          ]}>
          Total balance
        </Text>
        <Text
          style={[
            typography.h1,
            styles.balanceAmount,
            { color: colors.onPrimaryContainer, marginBottom: spacing.md },
          ]}>
          {formatCurrency(stats.balance)}
        </Text>

        <View
          style={[
            styles.miniStatsRow,
            {
              backgroundColor: isDark
                ? "rgba(0,0,0,0.18)"
                : "rgba(255,255,255,0.72)",
              borderRadius: radius.md,
            },
          ]}>
          <View style={styles.miniStat}>
            <Ionicons
              name="arrow-down-outline"
              size={14}
              color={colors.onPrimaryContainer}
            />
            <Text
              style={[
                typography.bodySmall,
                styles.miniLabel,
                { color: colors.onPrimaryContainer },
              ]}>
              Income
            </Text>
            <Text
              style={[
                typography.label,
                styles.miniValue,
                { color: colors.onPrimaryContainer },
              ]}>
              {formatCurrency(stats.totalIncome)}
            </Text>
          </View>
          <View
            style={[
              styles.miniStatDivider,
              { backgroundColor: colors.outlineVariant },
            ]}
          />
          <View style={styles.miniStat}>
            <Ionicons
              name="arrow-up-outline"
              size={14}
              color={colors.onPrimaryContainer}
            />
            <Text
              style={[
                typography.bodySmall,
                styles.miniLabel,
                { color: colors.onPrimaryContainer },
              ]}>
              Expenses
            </Text>
            <Text
              style={[
                typography.label,
                styles.miniValue,
                { color: colors.onPrimaryContainer },
              ]}>
              {formatCurrency(stats.totalExpenses)}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.actionRow}>
        <AnimatedPressable
          scaleTo={0.96}
          haptic="key"
          accessibilityRole="button"
          accessibilityLabel="Add transaction"
          style={[
            styles.actionPill,
            {
              backgroundColor: colors.primary,
              borderColor: colors.primary,
            },
          ]}
          onPress={onAddTransaction}>
          <Ionicons name="add" size={18} color={colors.onPrimary} />
          <Text style={[typography.label, { color: colors.onPrimary }]}>
            Add
          </Text>
        </AnimatedPressable>

        <AnimatedPressable
          scaleTo={0.96}
          haptic="tick"
          accessibilityRole="button"
          accessibilityLabel="Filter expenses"
          accessibilityState={{ selected: filterType === "expense" }}
          style={[
            styles.actionPill,
            {
              backgroundColor:
                filterType === "expense"
                  ? colors.errorContainer
                  : colors.surface,
              borderColor:
                filterType === "expense"
                  ? colors.error
                  : colors.outlineVariant,
            },
          ]}
          onPress={() =>
            onFilterTypeChange(filterType === "expense" ? "all" : "expense")
          }>
          <Ionicons
            name="arrow-up-outline"
            size={16}
            color={
              filterType === "expense"
                ? colors.onErrorContainer
                : colors.onSurfaceVariant
            }
          />
          <Text
            style={[
              typography.label,
              {
                color:
                  filterType === "expense"
                    ? colors.onErrorContainer
                    : colors.onSurface,
              },
            ]}>
            Expenses
          </Text>
        </AnimatedPressable>

        <AnimatedPressable
          scaleTo={0.96}
          haptic="tick"
          accessibilityRole="button"
          accessibilityLabel="Filter income"
          accessibilityState={{ selected: filterType === "income" }}
          style={[
            styles.actionPill,
            {
              backgroundColor:
                filterType === "income"
                  ? colors.primaryContainer
                  : colors.surface,
              borderColor:
                filterType === "income"
                  ? colors.primary
                  : colors.outlineVariant,
            },
          ]}
          onPress={() =>
            onFilterTypeChange(filterType === "income" ? "all" : "income")
          }>
          <Ionicons
            name="arrow-down-outline"
            size={16}
            color={
              filterType === "income"
                ? colors.onPrimaryContainer
                : colors.onSurfaceVariant
            }
          />
          <Text
            style={[
              typography.label,
              {
                color:
                  filterType === "income"
                    ? colors.onPrimaryContainer
                    : colors.onSurface,
              },
            ]}>
            Income
          </Text>
        </AnimatedPressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  heroCard: {
    paddingBottom: 20,
    overflow: "hidden",
  },
  accountLabel: {
    opacity: 0.8,
    marginBottom: 4,
  },
  balanceAmount: {
    fontSize: 34,
    lineHeight: 40,
  },
  miniStatsRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  miniStat: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  miniLabel: {
    opacity: 0.8,
  },
  miniValue: {
    marginLeft: "auto",
  },
  miniStatDivider: {
    width: 1,
    height: 24,
    marginHorizontal: 12,
    opacity: 0.5,
  },
  actionRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
    marginTop: 14,
  },
  actionPill: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    borderRadius: 24,
    paddingVertical: 10,
    paddingHorizontal: 16,
    gap: 6,
    borderWidth: 1,
  },
});

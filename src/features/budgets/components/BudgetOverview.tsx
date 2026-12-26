import { styles } from "./BudgetScreens.styles";
import type { BudgetListScreenController } from "../hooks/useBudgetListScreen";

import React, { useEffect } from "react";
import { View, Text, TouchableOpacity } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { useAppTheme, type AppTheme } from "../../../shared/theme/ThemeProvider";
import { Ionicons } from "@expo/vector-icons";
import { Card, Shimmer } from "../../../shared/ui";
import { formatCurrency } from "../../../shared/utils";

interface BudgetOverviewProps {
  progressLoaded: BudgetListScreenController["progressLoaded"];
  spacing: AppTheme["spacing"];
  colors: AppTheme["colors"];
  typography: AppTheme["typography"];
  totalBudget: BudgetListScreenController["totalBudget"];
  isTotalOver: BudgetListScreenController["isTotalOver"];
  totalRemaining: BudgetListScreenController["totalRemaining"];
  totalProgressPercentage: BudgetListScreenController["totalProgressPercentage"];
  totalSpent: BudgetListScreenController["totalSpent"];
  ids: BudgetListScreenController["ids"];
  navigation: BudgetListScreenController["navigation"];
}
export function BudgetOverview({ progressLoaded, spacing, colors, typography, totalBudget, isTotalOver, totalRemaining, totalProgressPercentage, totalSpent, ids, navigation }: BudgetOverviewProps) {
  const { glass, glow } = useAppTheme();
  const clampedTotal = Math.min(100, Math.max(0, totalProgressPercentage));
  const animatedTotal = useSharedValue(progressLoaded ? clampedTotal : 0);

  useEffect(() => {
    if (!progressLoaded) return;
    animatedTotal.value = withTiming(clampedTotal, {
      duration: 420,
      easing: Easing.out(Easing.cubic),
    });
  }, [clampedTotal, progressLoaded, animatedTotal]);

  const totalBarStyle = useAnimatedStyle(() => ({
    width: `${animatedTotal.value}%`,
  }));

  if (!progressLoaded) {
    return (
      <View style={{ marginBottom: spacing.lg }}>
        <Card variant="glass" padding="large" borderRadius={24}>
          <View style={styles.heroRow}>
            <View>
              <Text
                style={[
                  typography.label,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Total monthly budget
              </Text>
              <View style={{ marginTop: 8 }}>
                <Shimmer width={150} height={32} borderRadius={6} />
              </View>
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Text
                style={[
                  typography.label,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Remaining
              </Text>
              <View style={{ marginTop: 8 }}>
                <Shimmer width={100} height={24} borderRadius={6} />
              </View>
            </View>
          </View>

          {/* Total Progress Bar Shimmer */}
          <View style={{ marginVertical: 18 }}>
            <Shimmer height={8} borderRadius={4} width="100%" />
          </View>

          <View style={styles.heroRow}>
            <Shimmer width={90} height={14} borderRadius={4} />
            <Shimmer width={60} height={14} borderRadius={4} />
          </View>
        </Card>
      </View>
    );
  }

  return (
    <View style={{ marginBottom: spacing.lg }}>
      <Card variant="glass" padding="large" borderRadius={24}>
        <View style={styles.heroRow}>
          <View>
            <Text
              style={[
                typography.label,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Total monthly budget
            </Text>
            <Text
              style={[
                typography.h1,
                { color: colors.onSurface, fontSize: 32, marginTop: 4 },
              ]}
            >
              {formatCurrency(totalBudget)}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text
              style={[
                typography.label,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Remaining
            </Text>
            <Text
              style={[
                typography.h2,
                {
                  color: isTotalOver ? glass.negativeText : glass.positiveText,
                  fontSize: 20,
                  marginTop: 4,
                },
              ]}
            >
              {formatCurrency(totalRemaining)}
            </Text>
          </View>
        </View>

        {/* Total Progress Bar */}
        <View
          style={[
            styles.progressBarContainer,
            { backgroundColor: glass.inset, marginVertical: 16 },
          ]}
        >
          <Animated.View
            style={[
              styles.progressBarFill,
              {
                backgroundColor: isTotalOver ? glass.negativeText : glow.accentVibrant,
              },
              totalBarStyle,
            ]}
          />
        </View>

        <View style={styles.heroRow}>
          <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
            {formatCurrency(totalSpent)} spent
          </Text>
          <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
            {totalProgressPercentage.toFixed(0)}% used
          </Text>
        </View>
      </Card>

      {/* Section header for category budgets with in-flow Add Button */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginTop: spacing.md,
          marginBottom: spacing.xs,
          paddingHorizontal: 4,
        }}>
        <Text style={[typography.h3, { color: colors.onBackground }]}>
          Budgets ({ids.length})
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Add budget"
          hitSlop={{ top: 9, bottom: 9, left: 4, right: 4 }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            backgroundColor: glow.accentVibrant,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 999,
          }}
          onPress={() => navigation.navigate("BudgetForm", {})}>
          <Ionicons name="add" size={18} color={glow.onAccentVibrant} />
          <Text
            style={{
              fontSize: 13,
              fontWeight: "600",
              color: glow.onAccentVibrant,
            }}>
            Add budget
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );

}

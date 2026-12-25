import React, { useEffect } from "react";
import { Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import type { AnalysisScreenController } from "../hooks/useAnalysisScreen";
import { styles } from "./AnalysisSection.styles";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { formatCurrency } from "../../../shared/utils";

interface AnimatedBarProps {
  targetHeight: number;
  color: string;
  opacity?: number;
  delay: number;
}

const AnimatedBar: React.FC<AnimatedBarProps> = ({
  targetHeight,
  color,
  opacity = 1,
  delay,
}) => {
  const heightVal = useSharedValue(6);

  useEffect(() => {
    heightVal.value = withDelay(
      delay,
      withTiming(Math.max(targetHeight, 6), {
        duration: 380,
        easing: Easing.out(Easing.cubic),
      }),
    );
  }, [targetHeight, delay, heightVal]);

  const barStyle = useAnimatedStyle(() => ({
    height: heightVal.value,
  }));

  return (
    <Animated.View
      style={[
        {
          width: 14,
          backgroundColor: color,
          opacity,
          borderRadius: 6,
        },
        barStyle,
      ]}
    />
  );
};

interface CashFlowTrendProps {
  monthlyTrends: AnalysisScreenController["monthlyTrends"];
  summary: AnalysisScreenController["summary"];
}

export function CashFlowTrend({ monthlyTrends, summary }: CashFlowTrendProps) {
  const { colors, typography } = useAppTheme();

  const data = monthlyTrends.slice(-4);
  const maxVal = Math.max(
    ...data.map((d) => Math.max(d.income, d.expenses)),
    1,
  );

  return (
    <Animated.View
      entering={FadeIn.delay(60).duration(220)}
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: colors.outlineVariant,
          borderWidth: 1,
        },
      ]}>
      <View style={styles.cardHeader}>
        <Text style={[typography.h3, { color: colors.onBackground }]}>
          Cash Flow Trend
        </Text>
        <Ionicons
          name="stats-chart"
          size={20}
          color={colors.onSurfaceVariant}
        />
      </View>

      <Text
        style={[
          typography.bodyMedium,
          {
            color: summary.balance >= 0 ? colors.primary : colors.error,
            marginTop: 4,
            marginBottom: 28,
          },
        ]}>
        {summary.balance >= 0 ? "+" : ""}
        {formatCurrency(summary.balance)} Net Cash Flow
      </Text>

      {/* Animated Bar Chart Area */}
      <View
        style={{
          height: 150,
          flexDirection: "row",
          alignItems: "flex-end",
          justifyContent: "space-around",
        }}>
        {data.map((d, i) => {
          const incomeHeight = (d.income / maxVal) * 130;
          const expenseHeight = (d.expenses / maxVal) * 130;

          return (
            <View key={i} style={{ alignItems: "center", width: 58 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-end",
                  gap: 6,
                }}>
                <AnimatedBar
                  targetHeight={incomeHeight}
                  color={colors.primary}
                  delay={i * 65}
                />
                <AnimatedBar
                  targetHeight={expenseHeight}
                  color={colors.error}
                  opacity={0.75}
                  delay={i * 65 + 40}
                />
              </View>
              <Text
                style={[
                  typography.label,
                  {
                    color: colors.onSurfaceVariant,
                    marginTop: 10,
                    fontSize: 11,
                  },
                ]}>
                {d.month.split(" ")[0]}
              </Text>
            </View>
          );
        })}
      </View>

      <View
        style={{
          flexDirection: "row",
          justifyContent: "center",
          marginTop: 22,
          gap: 24,
        }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View style={[styles.dot, { backgroundColor: colors.primary }]} />
          <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
            Income ({formatCurrency(summary.totalIncome)})
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <View
            style={[
              styles.dot,
              { backgroundColor: colors.error, opacity: 0.75 },
            ]}
          />
          <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
            Expense ({formatCurrency(Math.abs(summary.totalExpenses))})
          </Text>
        </View>
      </View>
    </Animated.View>
  );
}

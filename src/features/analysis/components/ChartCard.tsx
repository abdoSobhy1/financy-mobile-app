import { PieChartPlot } from "./PieChartPlot";
import { LineChartPlot } from "./LineChartPlot";
import { BarChartPlot } from "./BarChartPlot";
import { ChartLegend } from "./ChartLegend";

import { styles } from "./ChartCard.styles";
import React from "react";
import { View, Text, TouchableOpacity } from "react-native";

import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";

/* ════════════════════════════════════════════
   ChartCard
   ════════════════════════════════════════════ */

export interface ChartCardProps {
  title: string;
  data: any[] | any;
  type: "pie" | "line" | "bar";
  height?: number;
  showLegend?: boolean;
  onPress?: () => void;
  onCompare?: () => void;
  loading?: boolean;
  error?: string;
  emptyMessage?: string;
  isMultiCategory?: boolean;
}

export const ChartCard: React.FC<ChartCardProps> = ({
  title,
  data,
  type,
  height = 220,
  showLegend = true,
  onPress,
  onCompare,
  loading = false,
  error,
  emptyMessage = "No data available",
  isMultiCategory = false,
}) => {
  const { colors, glow } = useAppTheme();

  /* ──── render switch ──── */
  const renderChart = () => {
    if (loading) {
      return (
        <View style={[styles.centerContainer, { height }]}>
          <Ionicons name="reload" size={24} color={colors.onSurfaceVariant} />
          <Text style={[styles.centerText, { color: colors.onSurfaceVariant }]}>Loading...</Text>
        </View>
      );
    }

    if (error) {
      return (
        <View style={[styles.centerContainer, { height }]}>
          <Ionicons name="warning" size={24} color={colors.error} />
          <Text style={[styles.centerText, { color: colors.error }]}>
            {error}
          </Text>
        </View>
      );
    }

    if (!data || data.length === 0) {
      return (
        <View style={[styles.centerContainer, { height }]}>
          <Ionicons
            name="bar-chart-outline"
            size={24}
            color={colors.onSurfaceVariant}
          />
          <Text style={[styles.centerText, { color: colors.onSurfaceVariant }]}>{emptyMessage}</Text>
        </View>
      );
    }

    switch (type) {
      case "pie":
        return <PieChartPlot data={data} />;
      case "line":
        return <LineChartPlot data={data} isMultiCategory={isMultiCategory} />;
      case "bar":
        return <BarChartPlot data={data} isMultiCategory={isMultiCategory} />;
      default:
        return (
          <View style={[styles.centerContainer, { height }]}>
            <Text style={[styles.centerText, { color: colors.onSurfaceVariant }]}>Chart type not supported</Text>
          </View>
        );
    }
  };

  /* ──── card shell ──── */
  const innerContent = (
    <View style={styles.cardContent}>
      {/* header */}
      {title ? (
        <View style={styles.header}>
          <Text style={[styles.titleText, { color: colors.onBackground }]}>{title}</Text>
          <View style={styles.headerActions}>
            {onCompare && (
              <TouchableOpacity
                onPress={onCompare}
                style={[styles.compareButton, { backgroundColor: glow.accentGlowSoft }]}>
                <Ionicons
                  name="bar-chart"
                  size={16}
                  color={glow.accentVibrant}
                />
              </TouchableOpacity>
            )}
            {onPress && (
              <Ionicons
                name="chevron-forward"
                size={18}
                color={colors.onSurfaceVariant}
              />
            )}
          </View>
        </View>
      ) : null}

      {/* chart */}
      <View style={styles.chartContainer}>{renderChart()}</View>

      {/* legend */}
      {showLegend && <ChartLegend data={data} type={type} isMultiCategory={isMultiCategory} />}
    </View>
  );

  if (!title && !onPress && !onCompare) {
    return innerContent;
  }

  return (
    <Card
      variant="glass"
      padding="none"
      borderRadius={20}
      style={{ marginHorizontal: 16, marginBottom: 16 }}>
      {onPress ? (
        <TouchableOpacity activeOpacity={0.75} onPress={onPress}>
          {innerContent}
        </TouchableOpacity>
      ) : (
        innerContent
      )}
    </Card>
  );
};

export { PieChartSection } from "./PieChartSection";
export type { PieChartSectionProps } from "./PieChartSection";

export { LineChartSection } from "./LineChartSection";
export type { LineChartSectionProps } from "./LineChartSection";

export { BarChartSection } from "./BarChartSection";
export type { BarChartSectionProps } from "./BarChartSection";

export { CustomChartCard } from "./CustomChartCard";
export type { CustomChartCardProps } from "./CustomChartCard";

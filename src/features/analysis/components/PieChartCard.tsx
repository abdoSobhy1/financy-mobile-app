import React from "react";
import { View, Text } from "react-native";
import { Card } from "../../../shared/ui";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { SvgPieChart } from "./SvgCharts";

export interface PieChartCardProps {
  title: string;
  data: { name: string; amount: number; color: string }[];
  emptyMessage?: string;
}

export const PieChartCard: React.FC<PieChartCardProps> = ({
  title,
  data,
  emptyMessage = "No spending data available",
}) => {
  const { colors, typography, spacing } = useAppTheme();

  if (!data || data.length === 0) {
    return (
      <Card variant="outlined" style={{ marginBottom: spacing.md, padding: spacing.md }}>
        <Text style={{ color: colors.onSurface, ...typography.h3 }}>{title}</Text>
        <Text style={{ color: colors.onSurfaceVariant, marginTop: spacing.md }}>
          {emptyMessage}
        </Text>
      </Card>
    );
  }

  const slices = data.slice(0, 6).map((item) => {
    let name = item.name;
    if (typeof name === "string" && name.length > 15) {
      name = name.substring(0, 15) + "...";
    }
    return {
      name: String(name),
      value: Math.abs(item.amount || 0),
      color: item.color || colors.primary,
    };
  });

  return (
    <Card variant="outlined" style={{ marginBottom: spacing.md, padding: spacing.md }}>
      <Text style={{ color: colors.onSurface, ...typography.h3, marginBottom: spacing.md }}>
        {title}
      </Text>
      <View style={{ alignItems: "center", width: "100%" }}>
        <SvgPieChart
          slices={slices}
          size={150}
          showLegend={true}
          labelColor={colors.onSurfaceVariant}
        />
      </View>
    </Card>
  );
};

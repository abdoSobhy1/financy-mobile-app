import React from "react";
import { View, Text, Dimensions } from "react-native";
import { Card } from "../../../shared/ui";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { SvgLineChart } from "./SvgCharts";

const { width } = Dimensions.get("window");

export interface LineChartCardProps {
  title: string;
  data: any[];
  emptyMessage?: string;
}

export const LineChartCard: React.FC<LineChartCardProps> = ({
  title,
  data,
  emptyMessage = "No trend data available",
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

  const labels = data.map((item) => {
    const label = item.month || item.name || "";
    return label.substring(0, 3);
  });
  const values = data.map((item) =>
    Math.abs(item.balance || item.value || item.amount || 0),
  );

  return (
    <Card variant="outlined" style={{ marginBottom: spacing.md, padding: spacing.md }}>
      <Text style={{ color: colors.onSurface, ...typography.h3, marginBottom: spacing.md }}>
        {title}
      </Text>
      <View style={{ alignItems: "center" }}>
        <SvgLineChart
          labels={labels}
          datasets={[{ data: values, color: colors.primary, strokeWidth: 2 }]}
          width={width - 64}
          height={220}
          labelColor={colors.onSurfaceVariant}
          gridColor={colors.outlineVariant}
          primaryColor={colors.primary}
        />
      </View>
    </Card>
  );
};

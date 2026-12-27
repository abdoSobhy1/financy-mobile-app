import { PeriodComparisonPlot } from "./PeriodComparisonPlot";
import { width, GLASS } from "./chartTokens";
import { styles } from "./ChartCard.styles";
import { SvgBarChart } from "./SvgCharts";

import { View } from "react-native";
import { UI } from "../../../shared/constants";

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

interface BarChartPlotProps {
  data: any;
  isMultiCategory: boolean;
}

export function BarChartPlot({ data, isMultiCategory }: BarChartPlotProps) {
  if (!data) return null;

  if (isMultiCategory && data.labels && data.datasets && data.legend) {
    return <PeriodComparisonPlot data={data} isMultiCategory={isMultiCategory} />;
  }

  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }

  const sliced = data.slice(0, 8);
  const labels = sliced.map((item) => {
    const label = item.month || item.name || item.label || item.category?.name || "";
    return label.length > 8 ? label.substring(0, 8) + "..." : label;
  });
  const values = sliced.map((item) =>
    Math.abs(item.balance || item.value || item.amount || 0),
  );

  return (
    <View style={styles.barContainer}>
      <SvgBarChart
        labels={labels}
        values={values}
        width={width - 56}
        height={220}
        barColor={UI.COLORS.PRIMARY}
        labelColor={GLASS.labelColor}
      />
    </View>
  );
}

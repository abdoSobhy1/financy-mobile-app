import { GLASS } from "./chartTokens";
import { styles } from "./ChartCard.styles";
import { SvgPieChart } from "./SvgCharts";

import { View } from "react-native";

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

interface PieChartPlotProps {
  data: any;
}

export function PieChartPlot({ data }: PieChartPlotProps) {
  if (!data || data.length === 0) return null;

  const slices = data.slice(0, 6).map((item: any, index: number) => {
    let name = item.name || item.label || item.category?.name || `Item ${index + 1}`;
    if (typeof name === "string" && name.length > 15) {
      name = name.substring(0, 15) + "...";
    }
    return {
      name: String(name),
      value: Math.abs(item.amount || 0),
      color: item.color || `hsl(${index * 60}, 70%, 60%)`,
    };
  });

  return (
    <View style={styles.pieContainer}>
      <SvgPieChart
        slices={slices}
        size={156}
        showLegend={false}
        labelColor={GLASS.labelColor}
      />
    </View>
  );
}

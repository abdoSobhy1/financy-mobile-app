import { styles } from "./ChartCard.styles";
import React from "react";
import { View, Text, TouchableOpacity } from "react-native";

import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
import { ChartCard } from "./ChartCard";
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
export interface CustomChartCardProps {
  chart: {
    id: string;
    title: string;
    chartType: "pie" | "line" | "bar";
    dataSource: string;
    filters: any;
    colorTheme: string;
  };
  data: any[];
  onPress?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
}
export const CustomChartCard: React.FC<CustomChartCardProps> = ({
  chart,
  data,
  onPress,
  onEdit,
  onDelete,
  onDuplicate,
}) => {
  const { colors, glass, glow } = useAppTheme();

  return (
    <Card
      variant="glass"
      padding="none"
      borderRadius={20}
      style={{ marginHorizontal: 16, marginBottom: 16 }}>
      <TouchableOpacity activeOpacity={onPress ? 0.75 : 1} onPress={onPress}>
        <View style={styles.cardContent}>
          {/* header */}
          <View style={styles.customHeader}>
            <View style={styles.chartInfo}>
              <Text style={[styles.titleText, { color: colors.onBackground }]}>{chart.title}</Text>
              <Text style={[styles.chartMeta, { color: glow.accentVibrant }]}>
                {chart.chartType} • {chart.dataSource}
              </Text>
            </View>
            <View style={styles.customActions}>
              {onDuplicate && (
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: glass.surfaceElevated, borderWidth: 1, borderColor: glass.border }]}
                  onPress={onDuplicate}>
                  <Ionicons name="copy-outline" size={14} color={colors.onSurfaceVariant} />
                </TouchableOpacity>
              )}
              {onEdit && (
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: glow.accentGlowSoft }]}
                  onPress={onEdit}>
                  <Ionicons name="pencil" size={14} color={glow.accentVibrant} />
                </TouchableOpacity>
              )}
              {onDelete && (
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: glass.negativeBg }]}
                  onPress={onDelete}>
                  <Ionicons name="trash-outline" size={14} color={glass.negativeText} />
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* embedded chart */}
          <View style={styles.chartContainer}>
            <ChartCard
              title=""
              data={data}
              type={chart.chartType}
              showLegend={false}
              height={180}
              emptyMessage="No data for this chart"
            />
          </View>
        </View>
      </TouchableOpacity>
    </Card>
  );
};

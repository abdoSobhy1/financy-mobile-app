import React from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
import type { Category } from "../../../shared/types";
import type { DashboardScreenController } from "../hooks/useDashboardScreen";

interface DashboardCaptureInboxSectionProps {
  pendingProposals: DashboardScreenController["pendingProposals"];
  dailyInsight: DashboardScreenController["dailyInsight"];
  categoriesMap: Record<string, Category>;
  onOpenPendingReview: DashboardScreenController["handleOpenPendingReview"];
  onDismissInsightForToday: DashboardScreenController["handleDismissDailyInsightForToday"];
  onDismissInsight: DashboardScreenController["handleDismissDailyInsight"];
}

export const DashboardCaptureInboxSection: React.FC<DashboardCaptureInboxSectionProps> = ({
  pendingProposals,
  dailyInsight,
  onOpenPendingReview,
  onDismissInsightForToday,
  onDismissInsight,
}) => {
  const { colors, spacing, radius, typography } = useAppTheme();

  if (!dailyInsight && pendingProposals.length === 0) {
    return null;
  }

  return (
    <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm, marginBottom: spacing.md }}>
      {pendingProposals.length > 0 && (
        <TouchableOpacity
          activeOpacity={0.82}
          accessibilityRole="button"
          accessibilityLabel={`Review ${pendingProposals.length} pending transaction${pendingProposals.length === 1 ? "" : "s"}`}
          onPress={onOpenPendingReview}
          style={[
            styles.pendingBtn,
            {
              backgroundColor: colors.primaryContainer,
              borderColor: colors.primary,
              borderRadius: radius.lg,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.md,
            },
          ]}
        >
          <View style={styles.pendingLeft}>
            <View
              style={[
                styles.pendingIconWrap,
                { backgroundColor: colors.primary, borderRadius: radius.pill },
              ]}
            >
              <Ionicons name="time-outline" size={18} color={colors.onPrimary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  typography.bodyLarge,
                  { color: colors.onPrimaryContainer, fontWeight: "700" },
                ]}
                numberOfLines={1}
              >
                Pending Transactions ({pendingProposals.length})
              </Text>
              <Text
                style={[
                  typography.caption,
                  { color: colors.onPrimaryContainer, opacity: 0.85, marginTop: 2 },
                ]}
                numberOfLines={1}
              >
                Tap to review, confirm, or discard
              </Text>
            </View>
          </View>
          <Ionicons
            name="chevron-forward"
            size={20}
            color={colors.onPrimaryContainer}
          />
        </TouchableOpacity>
      )}

      {dailyInsight && (
        <Card variant="default" padding="medium">
          {(() => {
            const isArabicInsight = /[\u0600-\u06FF]/.test(
              `${dailyInsight.titleAr} ${dailyInsight.messageAr}`,
            );
            const insightTextDir = isArabicInsight
              ? ({ textAlign: "right", writingDirection: "rtl" } as const)
              : undefined;
            return (
              <>
                <View style={styles.rowBetween}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    <Ionicons name="sparkles-outline" size={18} color={colors.primary} />
                    <Text
                      style={[typography.label, { color: colors.onSurface, flex: 1 }, insightTextDir]}
                      numberOfLines={1}
                    >
                      {dailyInsight.titleAr}
                    </Text>
                  </View>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss today's insight"
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    onPress={onDismissInsightForToday}
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: radius.pill,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Ionicons name="close" size={18} color={colors.onSurfaceVariant} />
                  </TouchableOpacity>
                </View>
                <Text
                  style={[typography.bodyMedium, { color: colors.onSurface, marginTop: 6 }, insightTextDir]}
                >
                  {dailyInsight.messageAr}
                </Text>
                <View style={[styles.rowBetween, { marginTop: 8, gap: 8 }]}>
                  {dailyInsight.sourceLabelAr ? (
                    <Text
                      style={[typography.caption, { color: colors.onSurfaceVariant, flex: 1 }, insightTextDir]}
                    >
                      {dailyInsight.sourceLabelAr}
                    </Text>
                  ) : (
                    <View style={{ flex: 1 }} />
                  )}
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Hide this insight type permanently"
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    onPress={() => onDismissInsight(dailyInsight.type)}
                    style={{ paddingVertical: 4 }}
                  >
                    <Text style={[typography.caption, { color: colors.onSurfaceVariant, fontWeight: "600" }]}>
                      Don't show again
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            );
          })()}
        </Card>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  pendingBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    minHeight: 58,
    overflow: "hidden",
  },
  pendingLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
    marginRight: 8,
  },
  pendingIconWrap: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
});

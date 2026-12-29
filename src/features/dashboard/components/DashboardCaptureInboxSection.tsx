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
  onDismissInsight: DashboardScreenController["handleDismissDailyInsight"];
}

export const DashboardCaptureInboxSection: React.FC<DashboardCaptureInboxSectionProps> = ({
  pendingProposals,
  dailyInsight,
  onOpenPendingReview,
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
          <View style={styles.rowBetween}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <Ionicons name="sparkles-outline" size={18} color={colors.primary} />
              <Text style={[typography.label, { color: colors.onSurface, flex: 1 }]} numberOfLines={1}>
                {dailyInsight.titleAr}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Dismiss daily insight permanently"
              onPress={() => onDismissInsight(dailyInsight.type)}
              style={{ paddingHorizontal: 8, paddingVertical: 4 }}
            >
              <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>
                Don't show again
              </Text>
            </TouchableOpacity>
          </View>
          <Text style={[typography.bodyMedium, { color: colors.onSurface, marginTop: 6 }]}>
            {dailyInsight.messageAr}
          </Text>
          {dailyInsight.sourceLabelAr ? (
            <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 4 }]}>
              {dailyInsight.sourceLabelAr}
            </Text>
          ) : null}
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

import React from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
import { formatCurrency } from "../../../shared/utils";
import type { Category } from "../../../shared/types";
import type { DashboardScreenController } from "../hooks/useDashboardScreen";

interface DashboardCaptureInboxSectionProps {
  pendingProposals: DashboardScreenController["pendingProposals"];
  dailyInsight: DashboardScreenController["dailyInsight"];
  categoriesMap: Record<string, Category>;
  onApproveProposal: DashboardScreenController["handleApproveProposal"];
  onReviewProposal: DashboardScreenController["handleReviewProposal"];
  onDismissProposal: DashboardScreenController["handleDismissProposal"];
  onDismissInsight: DashboardScreenController["handleDismissDailyInsight"];
}

export const DashboardCaptureInboxSection: React.FC<DashboardCaptureInboxSectionProps> = ({
  pendingProposals,
  dailyInsight,
  categoriesMap,
  onApproveProposal,
  onReviewProposal,
  onDismissProposal,
  onDismissInsight,
}) => {
  const { colors, glass, spacing, radius, typography } = useAppTheme();

  if (!dailyInsight && pendingProposals.length === 0) {
    return null;
  }

  return (
    <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm, marginBottom: spacing.md }}>
      {dailyInsight && (
        <Card variant="default" style={{ padding: spacing.md }}>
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

      {pendingProposals.length > 0 && (
        <Card variant="default" style={{ padding: spacing.md }}>
          <View style={[styles.rowBetween, { marginBottom: spacing.sm }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Ionicons name="mail-unread-outline" size={18} color={colors.primary} />
              <Text style={[typography.label, { color: colors.onSurface }]}>
                Review Inbox ({pendingProposals.length})
              </Text>
            </View>
            <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>
              Detected transactions
            </Text>
          </View>

          <View style={{ gap: spacing.sm }}>
            {pendingProposals.slice(0, 5).map((proposal) => {
              const catName = proposal.categoryId
                ? categoriesMap[proposal.categoryId]?.name || "Uncategorized"
                : "Needs category";
              return (
                <View
                  key={proposal.id}
                  style={{
                    padding: spacing.sm,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: glass.border,
                    backgroundColor: glass.surfaceElevated,
                  }}
                >
                  <View style={styles.rowBetween}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <Text
                        style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}
                        numberOfLines={1}
                      >
                        {proposal.description}
                      </Text>
                      <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
                        {catName}
                        {proposal.possibleDuplicate ? " · Possible duplicate" : ""}
                        {proposal.foreignCurrency ? ` · ${proposal.foreignCurrency}` : ""}
                      </Text>
                    </View>
                    <Text
                      style={[
                        typography.bodyLarge,
                        {
                          fontWeight: "700",
                          color: proposal.type === "income" ? colors.primary : colors.onSurface,
                        },
                      ]}
                    >
                      {proposal.type === "income" ? "+" : "-"}
                      {formatCurrency(proposal.amount)}
                    </Text>
                  </View>

                  <View style={{ flexDirection: "row", gap: 8, marginTop: spacing.sm }}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Approve ${proposal.description}`}
                      onPress={() => onApproveProposal(proposal)}
                      style={[
                        styles.actionBtn,
                        { backgroundColor: colors.primaryContainer, borderColor: colors.primary },
                      ]}
                    >
                      <Text style={{ color: colors.onPrimaryContainer, fontWeight: "700", fontSize: 12 }}>
                        Approve
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${proposal.description}`}
                      onPress={() => onReviewProposal(proposal)}
                      style={[
                        styles.actionBtn,
                        { backgroundColor: glass.surface, borderColor: glass.border },
                      ]}
                    >
                      <Text style={{ color: colors.onSurface, fontWeight: "600", fontSize: 12 }}>
                        Edit
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Dismiss ${proposal.description}`}
                      onPress={() => onDismissProposal(proposal.id)}
                      style={[
                        styles.actionBtn,
                        { backgroundColor: glass.surface, borderColor: glass.border },
                      ]}
                    >
                      <Text style={{ color: colors.error, fontWeight: "600", fontSize: 12 }}>
                        Dismiss
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </View>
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
  actionBtn: {
    flex: 1,
    minHeight: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});

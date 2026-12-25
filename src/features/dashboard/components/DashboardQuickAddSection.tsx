import React from "react";
import { View, Text, ScrollView, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import type { DashboardScreenController } from "../hooks/useDashboardScreen";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { IconChip } from "../../../shared/ui/IconChip";
import { AnimatedPressable } from "../../../shared/ui/AnimatedPressable";

interface DashboardQuickAddSectionProps {
  quickAddSlots: DashboardScreenController["quickAddSlots"];
  handleQuickAddPress: DashboardScreenController["handleQuickAddPress"];
  navigation: DashboardScreenController["navigation"];
  setShowScanModal: DashboardScreenController["setShowScanModal"];
}

export function DashboardQuickAddSection({
  quickAddSlots,
  handleQuickAddPress,
  navigation,
  setShowScanModal,
}: DashboardQuickAddSectionProps) {
  const { spacing, typography, colors, resolveCategoryColor, resolveFontFamily, fonts } =
    useAppTheme();
  const scanColor = resolveCategoryColor("blue");
  const voiceColor = resolveCategoryColor("purple");

  return (
    <View style={{ marginBottom: spacing.xl }}>
      {/* Header with always-visible Scan & Voice pills */}
      <View style={[localStyles.headerRow, { paddingHorizontal: spacing.lg }]}>
        <Text
          style={[
            typography.h3,
            {
              color: colors.onBackground,
              fontSize: 15,
              textTransform: "uppercase",
              letterSpacing: 0.4,
            },
          ]}>
          Quick Add
        </Text>

        <View style={localStyles.pillsRow}>
          <AnimatedPressable
            scaleTo={0.92}
            haptic="key"
            onPress={() => setShowScanModal(true)}
            style={[localStyles.actionPill, { backgroundColor: scanColor.bgColor }]}>
            <Ionicons name="scan-outline" size={14} color={scanColor.iconColor} />
            <Text
              style={{
                fontSize: 12,
                fontFamily: fonts.bold,
                color: scanColor.iconColor,
              }}>
              Scan
            </Text>
          </AnimatedPressable>

          <AnimatedPressable
            scaleTo={0.92}
            haptic="key"
            onPress={() => navigation.navigate("VoiceInput")}
            style={[localStyles.actionPill, { backgroundColor: voiceColor.bgColor }]}>
            <Ionicons name="mic-outline" size={14} color={voiceColor.iconColor} />
            <Text
              style={{
                fontSize: 12,
                fontFamily: fonts.bold,
                color: voiceColor.iconColor,
              }}>
              Voice
            </Text>
          </AnimatedPressable>
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          gap: 12,
        }}>
        {quickAddSlots.map((slot) => (
          <AnimatedPressable
            key={slot.id}
            scaleTo={0.91}
            haptic="key"
            style={localStyles.quickActionItem}
            onPress={() => handleQuickAddPress(slot)}>
            <IconChip
              iconName={slot.iconName as any}
              colorName={(slot.colorName as any) || "bluegrey"}
              shape="rounded-square"
              size={52}
            />
            <Text
              style={[
                typography.bodySmall,
                localStyles.quickActionLabel,
                {
                  fontFamily: resolveFontFamily(slot.name, "medium"),
                  color: colors.onSurfaceVariant,
                },
              ]}
              numberOfLines={1}>
              {slot.name}
            </Text>
          </AnimatedPressable>
        ))}

        {/* Quick Create Category */}
        <AnimatedPressable
          scaleTo={0.91}
          haptic="tick"
          style={localStyles.quickActionItem}
          onPress={() =>
            navigation.navigate("AddTransaction", {
              openCreateCategory: true,
            })
          }>
          <View
            style={[
              localStyles.newCategoryChip,
              {
                backgroundColor: colors.surface,
                borderColor: colors.outline,
              },
            ]}>
            <Ionicons name="add" size={22} color={colors.onSurfaceVariant} />
          </View>
          <Text
            style={[
              typography.bodySmall,
              localStyles.quickActionLabel,
              { fontFamily: fonts.medium, color: colors.onSurfaceVariant },
            ]}
            numberOfLines={1}>
            New
          </Text>
        </AnimatedPressable>
      </ScrollView>
    </View>
  );
}

const localStyles = StyleSheet.create({
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  pillsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  actionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  quickActionItem: {
    alignItems: "center",
    width: 62,
  },
  newCategoryChip: {
    width: 52,
    height: 52,
    borderRadius: 16,
    borderWidth: 1.5,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  quickActionLabel: {
    marginTop: 6,
    textAlign: "center",
  },
});

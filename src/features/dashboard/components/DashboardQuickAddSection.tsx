import React from "react";
import { View, Text, ScrollView, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import type { DashboardScreenController } from "../hooks/useDashboardScreen";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
import { IconChip } from "../../../shared/ui/IconChip";
import { AnimatedPressable } from "../../../shared/ui/AnimatedPressable";

interface DashboardQuickAddSectionProps {
  quickAddSlots: DashboardScreenController["quickAddSlots"];
  handleQuickAddPress: DashboardScreenController["handleQuickAddPress"];
  showAiChat: DashboardScreenController["showAiChat"];
  handleOpenAiChat: DashboardScreenController["handleOpenAiChat"];
  handleOpenLiveVoice: DashboardScreenController["handleOpenLiveVoice"];
  isLiveVoiceActive: DashboardScreenController["isLiveVoiceActive"];
  navigation: DashboardScreenController["navigation"];
  setShowScanModal: DashboardScreenController["setShowScanModal"];
}

export function DashboardQuickAddSection({
  quickAddSlots,
  handleQuickAddPress,
  showAiChat,
  handleOpenAiChat,
  handleOpenLiveVoice,
  isLiveVoiceActive,
  navigation,
  setShowScanModal,
}: DashboardQuickAddSectionProps) {
  const { spacing, typography, colors, glass, glow, resolveFontFamily, fonts } =
    useAppTheme();

  const primaryActions: {
    key: string;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    iconColor?: string;
    accessibilityLabel: string;
    onPress: () => void;
  }[] = [
    ...(showAiChat
      ? [
          {
            key: "ai-chat",
            label: "AI Chat",
            icon: "chatbubble-ellipses-outline" as keyof typeof Ionicons.glyphMap,
            accessibilityLabel: "Open AI assistant chat",
            onPress: handleOpenAiChat,
          },
          {
            key: "live-ai",
            label: isLiveVoiceActive ? "Live On" : "Live AI",
            icon: (isLiveVoiceActive ? "radio" : "radio-outline") as keyof typeof Ionicons.glyphMap,
            iconColor: isLiveVoiceActive ? glow.accentVibrant : undefined,
            accessibilityLabel: "Open AI Voice Live Chat",
            onPress: handleOpenLiveVoice,
          },
        ]
      : []),
    {
      key: "scan",
      label: "Scan",
      icon: "scan-outline",
      accessibilityLabel: "Scan receipt",
      onPress: () => setShowScanModal(true),
    },
    {
      key: "voice",
      label: "Voice",
      icon: "mic-outline",
      accessibilityLabel: "Add by voice",
      onPress: () => navigation.navigate("VoiceInput"),
    },
  ];

  return (
    <View style={{ marginBottom: spacing.xl }}>
      {/* 4 Signature Frosted Glass Action Tiles */}
      <View
        style={[
          localStyles.tilesGrid,
          { paddingHorizontal: spacing.lg, marginBottom: quickAddSlots.length > 0 ? spacing.lg : 0 },
        ]}>
        {primaryActions.map((action) => (
          <View key={action.key} style={localStyles.tileColumn}>
            <Card
              variant="tile"
              padding="none"
              borderRadius={18}
              accessibilityLabel={action.accessibilityLabel}
              onPress={action.onPress}
              style={[
                localStyles.tileCard,
                action.key === "live-ai" && isLiveVoiceActive
                  ? { borderColor: glow.accentVibrant }
                  : undefined,
              ]}
              contentStyle={localStyles.tileInner}>
              <Ionicons
                name={action.icon}
                size={23}
                color={action.iconColor || colors.onBackground}
              />
            </Card>
            <Text
              style={[
                typography.bodySmall,
                localStyles.tileLabel,
                {
                  color:
                    action.key === "live-ai" && isLiveVoiceActive
                      ? glow.accentVibrant
                      : colors.onSurfaceVariant,
                  fontFamily: fonts.medium,
                },
              ]}
              numberOfLines={1}>
              {action.label}
            </Text>
          </View>
        ))}
      </View>

      {/* Quick Category Shortcuts */}
      {quickAddSlots.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: spacing.lg,
            gap: 10,
          }}>
          {quickAddSlots.map((slot) => (
            <AnimatedPressable
              key={slot.id}
              scaleTo={0.96}
              haptic="key"
              accessibilityRole="button"
              accessibilityLabel={`Quick add ${slot.name}`}
              style={[
                localStyles.categoryPill,
                {
                  backgroundColor: glass.surface,
                  borderColor: glass.border,
                },
              ]}
              onPress={() => handleQuickAddPress(slot)}>
              <IconChip
                iconName={slot.iconName as any}
                colorName={(slot.colorName as any) || "bluegrey"}
                shape="circle"
                size={26}
              />
              <Text
                style={[
                  typography.bodySmall,
                  {
                    fontFamily: resolveFontFamily(slot.name, "medium"),
                    color: colors.onSurface,
                  },
                ]}
                numberOfLines={1}>
                {slot.name}
              </Text>
            </AnimatedPressable>
          ))}

          <AnimatedPressable
            scaleTo={0.96}
            haptic="tick"
            accessibilityRole="button"
            accessibilityLabel="Create new category"
            style={[
              localStyles.categoryPill,
              {
                backgroundColor: glass.surface,
                borderColor: glass.border,
                borderStyle: "dashed",
              },
            ]}
            onPress={() =>
              navigation.navigate("AddTransaction", {
                openCreateCategory: true,
              })
            }>
            <Ionicons name="add" size={16} color={colors.onSurfaceVariant} />
            <Text
              style={[
                typography.bodySmall,
                { fontFamily: fonts.medium, color: colors.onSurfaceVariant },
              ]}
              numberOfLines={1}>
              New
            </Text>
          </AnimatedPressable>
        </ScrollView>
      )}
    </View>
  );
}

const localStyles = StyleSheet.create({
  tilesGrid: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
  },
  tileColumn: {
    flex: 1,
    alignItems: "center",
  },
  tileCard: {
    width: "100%",
    aspectRatio: 1.05,
    maxHeight: 68,
  },
  tileInner: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  tileLabel: {
    marginTop: 7,
    fontSize: 12,
    textAlign: "center",
  },
  categoryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingLeft: 6,
    paddingRight: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
});

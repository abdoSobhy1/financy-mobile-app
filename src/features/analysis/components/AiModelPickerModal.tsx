import React from "react";
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Modal } from "../../../shared/ui";

export interface AiChatModelChoice {
  id: string;
  label: string;
  shortLabel: string;
  tagline: string;
  badge: string;
  icon: keyof typeof Ionicons.glyphMap;
  used?: number;
  rpd?: number;
  isApproximateQuota?: boolean;
  isRateLimited?: boolean;
  cooldownRemainingSec?: number;
  isSessionOverloaded?: boolean;
}

interface AiModelPickerModalProps {
  visible: boolean;
  models: AiChatModelChoice[];
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  onClose: () => void;
}

export const AiModelPickerModal: React.FC<AiModelPickerModalProps> = ({
  visible,
  models,
  selectedModelId,
  onSelectModel,
  onClose,
}) => {
  const { colors, glass, isDark } = useAppTheme();

  return (
    <Modal
      visible={visible}
      onClose={onClose}
      autoHeight
      keyboardAvoiding={false}
      showCloseButton={false}
      sheetStyle={{ maxHeight: "78%" }}
      contentStyle={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 8 }}
    >
          <View style={styles.headerRow}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.title, { color: colors.onBackground }]}>
                AI Model
              </Text>
              <Text
                style={[styles.subtitle, { color: colors.onSurfaceVariant }]}
              >
                Choose a model for chat. Falls back automatically if busy.
              </Text>
            </View>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close model picker"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={onClose}
              style={[
                styles.closeBtn,
                {
                  backgroundColor: isDark ? "rgba(255,255,255,0.10)" : "rgba(15,23,42,0.06)",
                  borderColor: glass.specularEdge,
                  borderWidth: 1,
                },
              ]}
              activeOpacity={0.75}
            >
              <Ionicons name="close" size={17} color={colors.onSurface} />
            </TouchableOpacity>
          </View>

          <FlatList
            data={models}
            keyExtractor={(item) => item.id}
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) => {
              const isSelected = item.id === selectedModelId;
              const inRpmCooldown =
                !item.isRateLimited &&
                typeof item.cooldownRemainingSec === "number" &&
                item.cooldownRemainingSec > 0;
              const quotaText = item.isRateLimited
                ? "Daily limit reached"
                : inRpmCooldown
                  ? `RPM cooldown (~${item.cooldownRemainingSec}s)`
                  : item.isSessionOverloaded
                    ? "Busy (auto-skipped; tap to retry)"
                    : typeof item.rpd === "number"
                      ? item.isApproximateQuota
                        ? `${item.used ?? 0}/~${item.rpd} today (approx.)`
                        : `${item.used ?? 0}/${item.rpd} today`
                      : typeof item.used === "number" && item.id !== "auto"
                        ? `${item.used} req today`
                        : null;

              return (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected: isSelected }}
                  onPress={() => {
                    onSelectModel(item.id);
                    onClose();
                  }}
                  activeOpacity={0.78}
                  style={[
                    styles.modelCard,
                    {
                      backgroundColor: isSelected
                        ? colors.primaryContainer
                        : glass.contentSurface,
                      borderColor: isSelected
                        ? colors.primary
                        : glass.contentBorder,
                      opacity: item.isRateLimited ? 0.62 : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.iconWrap,
                      {
                        backgroundColor: isSelected
                          ? colors.primary
                          : colors.surface,
                      },
                    ]}
                  >
                    <Ionicons
                      name={item.icon}
                      size={17}
                      color={isSelected ? colors.onPrimary : colors.primary}
                    />
                  </View>

                  <View style={styles.infoCol}>
                    <View style={styles.nameRow}>
                      <Text
                        style={[
                          styles.modelName,
                          {
                            color: isSelected
                              ? colors.onPrimaryContainer
                              : colors.onBackground,
                          },
                        ]}
                      >
                        {item.label}
                      </Text>
                      <View
                        style={[
                          styles.badgePill,
                          {
                            backgroundColor: isSelected
                              ? colors.primary
                              : colors.surface,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.badgeText,
                            {
                              color: isSelected
                                ? colors.onPrimary
                                : colors.onSurfaceVariant,
                            },
                          ]}
                        >
                          {item.badge}
                        </Text>
                      </View>
                    </View>

                    <Text
                      style={[
                        styles.tagline,
                        {
                          color: isSelected
                            ? colors.onPrimaryContainer
                            : colors.onSurfaceVariant,
                        },
                      ]}
                    >
                      {item.tagline}
                    </Text>

                    {quotaText ? (
                      <Text
                        style={[
                          styles.quotaText,
                          {
                            color: item.isRateLimited
                              ? colors.error
                              : isSelected
                                ? colors.onPrimaryContainer
                                : colors.onSurfaceVariant,
                          },
                        ]}
                      >
                        {quotaText}
                      </Text>
                    ) : null}
                  </View>

                  {isSelected ? (
                    <Ionicons
                      name="checkmark-circle"
                      size={20}
                      color={colors.primary}
                    />
                  ) : null}
                </TouchableOpacity>
              );
            }}
          />
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.58)",
    justifyContent: "flex-end",
  },
  backdropTap: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
    paddingTop: 10,
    maxHeight: "78%",
  },
  dragHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 14,
    opacity: 0.65,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  headerTextWrap: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 19,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 12.5,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    gap: 9,
    paddingBottom: 8,
  },
  modelCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 16,
    borderWidth: 1,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  infoCol: {
    flex: 1,
    gap: 2,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  modelName: {
    fontSize: 14.5,
    fontWeight: "700",
  },
  badgePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "700",
  },
  tagline: {
    fontSize: 12,
    opacity: 0.88,
  },
  quotaText: {
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
});

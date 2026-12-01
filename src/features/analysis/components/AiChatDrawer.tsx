import React, { useEffect, useRef } from "react";
import {
  Animated,
  Dimensions,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { formatRelativeTime } from "../../../shared/utils";
import type { AiChatSession } from "../services/aiChatService";

export interface DrawerModelQuotaItem {
  name: string;
  shortLabel: string;
  used: number;
  rpd: number;
  isRateLimited: boolean;
}

export interface DrawerQuotaSummary {
  isOwner: boolean;
  provider: string;
  hasCustomKey: boolean;
  activeModel: string;
  availableModelsCount: number;
  totalModelsCount: number;
  totalRequestsToday: number;
  models: DrawerModelQuotaItem[];
}

interface AiChatDrawerProps {
  visible: boolean;
  sessions: AiChatSession[];
  activeSessionId: string;
  quota: DrawerQuotaSummary | null;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
  onNewChat: () => void;
  onDeleteSession: (sessionId: string) => void;
  onClearAll: () => void;
  onResetQuota: () => void;
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

const DRAWER_WIDTH = Math.min(Dimensions.get("window").width * 0.84, 336);

export const AiChatDrawer: React.FC<AiChatDrawerProps> = ({
  visible,
  sessions,
  activeSessionId,
  quota,
  onClose,
  onSelectSession,
  onNewChat,
  onDeleteSession,
  onClearAll,
  onResetQuota,
}) => {
  const { colors, isDark, categoryPalette } = useAppTheme();
  const insets = useSafeAreaInsets();
  const slideAnim = useRef(new Animated.Value(-DRAWER_WIDTH)).current;

  useEffect(() => {
    if (visible) {
      slideAnim.setValue(-DRAWER_WIDTH);
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 210,
        useNativeDriver: true,
      }).start();
    }
  }, [visible, slideAnim]);

  const handleClose = () => {
    Animated.timing(slideAnim, {
      toValue: -DRAWER_WIDTH,
      duration: 160,
      useNativeDriver: true,
    }).start(() => onClose());
  };

  const greenFg = isDark
    ? categoryPalette.green.iconDark
    : categoryPalette.green.iconLight;
  const greenBg = isDark
    ? categoryPalette.green.dark
    : categoryPalette.green.light;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <View style={styles.overlay}>
        {/* Sliding Left Drawer (Gemini Android style) */}
        <Animated.View
          style={[
            styles.drawer,
            {
              width: DRAWER_WIDTH,
              backgroundColor: colors.surface,
              borderRightColor: colors.outlineVariant,
              paddingTop: insets.top + 10,
              paddingBottom: Math.max(insets.bottom, 14),
              transform: [{ translateX: slideAnim }],
            },
          ]}
        >
          {/* Top Brand Row */}
          <View style={styles.topRow}>
            <View style={styles.brandGroup}>
              <Ionicons name="sparkles" size={18} color={colors.primary} />
              <Text style={[styles.brandText, { color: colors.onBackground }]}>
                Financy AI
              </Text>
            </View>
            <TouchableOpacity
              onPress={handleClose}
              style={[
                styles.closeIconBtn,
                { backgroundColor: colors.surfaceVariant },
              ]}
            >
              <Ionicons name="close" size={18} color={colors.onSurface} />
            </TouchableOpacity>
          </View>

          {/* Prominent Gemini-style New Chat Pill */}
          <TouchableOpacity
            onPress={() => {
              onNewChat();
              handleClose();
            }}
            activeOpacity={0.82}
            style={[
              styles.newChatPill,
              {
                backgroundColor: colors.primaryContainer,
              },
            ]}
          >
            <Ionicons
              name="create-outline"
              size={18}
              color={colors.onPrimaryContainer}
            />
            <Text
              style={[
                styles.newChatPillText,
                { color: colors.onPrimaryContainer },
              ]}
            >
              New chat
            </Text>
          </TouchableOpacity>

          {/* Recents Section Header */}
          <View style={styles.sectionHeader}>
            <Text
              style={[
                styles.sectionLabel,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Recent
            </Text>
            {sessions.length > 0 ? (
              <TouchableOpacity onPress={onClearAll}>
                <Text style={[styles.clearLink, { color: colors.error }]}>
                  Clear all
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {/* Scrollable Recents List */}
          <View style={styles.recentsFlex}>
            {sessions.length === 0 ? (
              <View style={styles.emptyRecents}>
                <Ionicons
                  name="chatbubbles-outline"
                  size={28}
                  color={colors.onSurfaceVariant}
                />
                <Text
                  style={[
                    styles.emptyRecentsText,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Your recent chats will appear here.
                </Text>
              </View>
            ) : (
              <FlatList
                data={sessions}
                keyExtractor={(item) => item.id}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={styles.recentsList}
                renderItem={({ item }) => {
                  const isActive = item.id === activeSessionId;
                  const isRtlTitle = containsArabic(item.title);
                  return (
                    <View
                      style={[
                        styles.recentRow,
                        {
                          backgroundColor: isActive
                            ? colors.surfaceVariant
                            : "transparent",
                        },
                      ]}
                    >
                      <TouchableOpacity
                        style={styles.recentTapArea}
                        activeOpacity={0.7}
                        onPress={() => {
                          onSelectSession(item.id);
                          handleClose();
                        }}
                      >
                        <Ionicons
                          name={
                            isActive
                              ? "chatbubble-ellipses"
                              : "chatbubble-outline"
                          }
                          size={16}
                          color={
                            isActive
                              ? colors.primary
                              : colors.onSurfaceVariant
                          }
                        />
                        <View style={styles.recentTextWrap}>
                          <Text
                            style={[
                              styles.recentTitle,
                              {
                                color: isActive
                                  ? colors.onBackground
                                  : colors.onSurface,
                                fontWeight: isActive ? "700" : "500",
                                textAlign: isRtlTitle ? "right" : "left",
                                writingDirection: isRtlTitle ? "rtl" : "ltr",
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {item.title}
                          </Text>
                          <Text
                            style={[
                              styles.recentMeta,
                              { color: colors.onSurfaceVariant },
                            ]}
                            numberOfLines={1}
                          >
                            {item.periodFilter} • {formatRelativeTime(item.updatedAt)}
                          </Text>
                        </View>
                      </TouchableOpacity>

                      <TouchableOpacity
                        onPress={() => onDeleteSession(item.id)}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        accessibilityLabel="Delete chat"
                        style={styles.recentDeleteBtn}
                      >
                        <Ionicons
                          name="trash-outline"
                          size={15}
                          color={colors.onSurfaceVariant}
                        />
                      </TouchableOpacity>
                    </View>
                  );
                }}
              />
            )}
          </View>

          {/* Pinned Bottom Limits & Quota Panel */}
          <View
            style={[
              styles.limitsCard,
              {
                backgroundColor: colors.background,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <View style={styles.limitsHeaderRow}>
              <View style={styles.limitsTitleGroup}>
                <Ionicons
                  name="speedometer-outline"
                  size={15}
                  color={colors.primary}
                />
                <Text
                  style={[styles.limitsTitle, { color: colors.onBackground }]}
                >
                  AI Limits & Quota
                </Text>
              </View>

              {quota?.isOwner ? (
                <View style={[styles.ownerPill, { backgroundColor: greenBg }]}>
                  <Text style={[styles.ownerPillText, { color: greenFg }]}>
                    Owner • Unlimited
                  </Text>
                </View>
              ) : (
                <View
                  style={[
                    styles.ownerPill,
                    { backgroundColor: colors.surfaceVariant },
                  ]}
                >
                  <Text
                    style={[
                      styles.ownerPillText,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    {quota?.hasCustomKey ? "Personal Key" : "Hosted"}
                  </Text>
                </View>
              )}
            </View>

            {quota ? (
              <>
                <View style={styles.limitsMetaRow}>
                  <Text
                    style={[
                      styles.limitsMetaText,
                      { color: colors.onSurfaceVariant },
                    ]}
                    numberOfLines={1}
                  >
                    Active: {quota.activeModel}
                  </Text>
                  <Text
                    style={[
                      styles.limitsMetaText,
                      { color: colors.primary, fontWeight: "700" },
                    ]}
                  >
                    {quota.totalRequestsToday} req today
                  </Text>
                </View>

                {quota.models.length > 0 ? (
                  <View style={styles.modelGrid}>
                    {quota.models.map((m) => {
                      const ratio = m.rpd > 0 ? Math.min(1, m.used / m.rpd) : 0;
                      const barColor = m.isRateLimited
                        ? colors.error
                        : ratio >= 0.8
                          ? categoryPalette.orange.iconLight
                          : colors.primary;
                      return (
                        <View key={m.name} style={styles.modelItem}>
                          <View style={styles.modelLabelRow}>
                            <Text
                              style={[
                                styles.modelName,
                                { color: colors.onSurface },
                              ]}
                              numberOfLines={1}
                            >
                              {m.shortLabel}
                            </Text>
                            <Text
                              style={[
                                styles.modelCount,
                                {
                                  color: m.isRateLimited
                                    ? colors.error
                                    : colors.onSurfaceVariant,
                                },
                              ]}
                            >
                              {m.isRateLimited ? "429" : `${m.used}/${m.rpd}`}
                            </Text>
                          </View>
                          <View
                            style={[
                              styles.miniTrack,
                              { backgroundColor: colors.surfaceVariant },
                            ]}
                          >
                            <View
                              style={[
                                styles.miniFill,
                                {
                                  width: `${Math.max(m.used > 0 ? 6 : 0, Math.round(ratio * 100))}%`,
                                  backgroundColor: barColor,
                                },
                              ]}
                            />
                          </View>
                        </View>
                      );
                    })}
                  </View>
                ) : null}

                <View style={styles.limitsFooterRow}>
                  <Text
                    style={[
                      styles.limitsFooterNote,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    {quota.availableModelsCount}/{quota.totalModelsCount} Gemini models ready
                  </Text>
                  <TouchableOpacity onPress={onResetQuota}>
                    <Text
                      style={[
                        styles.resetLink,
                        { color: colors.primary },
                      ]}
                    >
                      Reset
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <Text
                style={[
                  styles.limitsMetaText,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Loading quota stats...
              </Text>
            )}
          </View>
        </Animated.View>

        {/* Dimmed Backdrop Tap to Close */}
        <Pressable style={styles.backdropRest} onPress={handleClose} />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "rgba(0,0,0,0.48)",
  },
  drawer: {
    height: "100%",
    borderRightWidth: 1,
    paddingHorizontal: 14,
    justifyContent: "space-between",
  },
  backdropRest: {
    flex: 1,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  brandGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  brandText: {
    fontSize: 19,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  closeIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  newChatPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 24,
    marginBottom: 18,
  },
  newChatPillText: {
    fontSize: 15,
    fontWeight: "700",
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 12.5,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  clearLink: {
    fontSize: 12,
    fontWeight: "600",
  },
  recentsFlex: {
    flex: 1,
    minHeight: 80,
  },
  recentsList: {
    gap: 4,
    paddingBottom: 12,
  },
  recentRow: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 9,
    gap: 6,
  },
  recentTapArea: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  recentTextWrap: {
    flex: 1,
    gap: 2,
  },
  recentTitle: {
    fontSize: 14,
  },
  recentMeta: {
    fontSize: 11,
  },
  recentDeleteBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyRecents: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  emptyRecentsText: {
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
  limitsCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
    marginTop: 10,
    gap: 8,
  },
  limitsHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  limitsTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  limitsTitle: {
    fontSize: 13,
    fontWeight: "700",
  },
  ownerPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  ownerPillText: {
    fontSize: 10.5,
    fontWeight: "700",
  },
  limitsMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  limitsMetaText: {
    fontSize: 11.5,
    flexShrink: 1,
  },
  modelGrid: {
    gap: 6,
  },
  modelItem: {
    gap: 3,
  },
  modelLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  modelName: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  modelCount: {
    fontSize: 11,
    fontWeight: "600",
  },
  miniTrack: {
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
  },
  miniFill: {
    height: "100%",
    borderRadius: 2,
  },
  limitsFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 2,
  },
  limitsFooterNote: {
    fontSize: 11,
  },
  resetLink: {
    fontSize: 11.5,
    fontWeight: "700",
  },
});

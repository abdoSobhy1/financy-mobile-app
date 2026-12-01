import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { formatRelativeTime } from "../../../shared/utils";
import type { AnalysisPeriodFilter } from "../model/financialContextBuilder";
import type { AiChatSession } from "../services/aiChatService";
import type { AiVoiceOption } from "../services/aiVoiceService";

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
  sessions: AiChatSession[];
  activeSessionId: string;
  periodFilter: AnalysisPeriodFilter;
  language: "ar" | "en";
  quota: DrawerQuotaSummary | null;
  voiceOptions: AiVoiceOption[];
  cachedSampleKeys: string[];
  selectedVoiceName: string;
  previewingVoiceName: string | null;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
  onSelectPeriod: (period: AnalysisPeriodFilter) => void;
  onSelectVoice: (voiceName: string) => void;
  onNewChat: () => void;
  onDeleteSession: (sessionId: string) => void;
  onClearAll: () => void;
  onResetQuota: () => void;
  onExitChat: () => void;
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

const PERIOD_OPTIONS: AnalysisPeriodFilter[] = [
  "This Month",
  "Last Month",
  "3 Months",
];

export const AiChatDrawer: React.FC<AiChatDrawerProps> = ({
  sessions,
  activeSessionId,
  periodFilter,
  language,
  quota,
  voiceOptions,
  cachedSampleKeys,
  selectedVoiceName,
  previewingVoiceName,
  onClose,
  onSelectSession,
  onSelectPeriod,
  onSelectVoice,
  onNewChat,
  onDeleteSession,
  onClearAll,
  onResetQuota,
  onExitChat,
}) => {
  const { colors, isDark, categoryPalette } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [limitsExpanded, setLimitsExpanded] = useState(false);
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  const [voiceMenuOpen, setVoiceMenuOpen] = useState(false);

  const cachedSampleSet = useMemo(
    () => new Set(cachedSampleKeys),
    [cachedSampleKeys],
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.messages.some((m) => m.text.toLowerCase().includes(q)),
    );
  }, [sessions, searchQuery]);

  const greenFg = isDark
    ? categoryPalette.green.iconDark
    : categoryPalette.green.iconLight;
  const greenBg = isDark
    ? categoryPalette.green.dark
    : categoryPalette.green.light;

  const drawerBg = isDark ? "#000000" : colors.background;

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: drawerBg,
          paddingTop: insets.top + 8,
          paddingBottom: Math.max(insets.bottom, 14),
        },
      ]}
    >
      {/* Top Bar — Exact Gemini Android Minimal Header */}
      <View style={styles.topBar}>
        {searchOpen ? (
          <View
            style={[
              styles.searchInputWrap,
              {
                backgroundColor: colors.surface,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <Ionicons
              name="search-outline"
              size={18}
              color={colors.onSurfaceVariant}
            />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search chats..."
              placeholderTextColor={colors.onSurfaceVariant}
              autoFocus
              style={[styles.searchInput, { color: colors.onBackground }]}
            />
            {searchQuery.length > 0 ? (
              <TouchableOpacity onPress={() => setSearchQuery("")}>
                <Ionicons
                  name="close-circle"
                  size={17}
                  color={colors.onSurfaceVariant}
                />
              </TouchableOpacity>
            ) : null}
          </View>
        ) : (
          <Text style={[styles.brandTitle, { color: colors.onBackground }]}>
            Financy AI
          </Text>
        )}

        <View style={styles.topActions}>
          <TouchableOpacity
            onPress={() => {
              if (searchOpen) {
                setSearchQuery("");
                setSearchOpen(false);
              } else {
                setSearchOpen(true);
              }
            }}
            style={styles.topIconBtn}
            activeOpacity={0.7}
            accessibilityLabel="Search chats"
          >
            <Ionicons
              name={searchOpen ? "arrow-back" : "search-outline"}
              size={22}
              color={colors.onBackground}
            />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              setSearchOpen(false);
              setSearchQuery("");
              onClose();
            }}
            style={styles.topIconBtn}
            activeOpacity={0.7}
            accessibilityLabel="Close drawer"
          >
            <Ionicons name="close" size={24} color={colors.onBackground} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Gemini-Style Minimal Navigation Rows */}
      <View style={styles.navSection}>
        <TouchableOpacity
          onPress={() => setPeriodMenuOpen((prev) => !prev)}
          activeOpacity={0.7}
          style={styles.navRow}
        >
          <Ionicons
            name="calendar-outline"
            size={20}
            color={colors.onSurface}
          />
          <Text style={[styles.navRowText, { color: colors.onBackground }]}>
            Period: {periodFilter}
          </Text>
          <Ionicons
            name={periodMenuOpen ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.onSurfaceVariant}
          />
        </TouchableOpacity>

        {periodMenuOpen ? (
          <View style={styles.periodPillsRow}>
            {PERIOD_OPTIONS.map((opt) => {
              const selected = opt === periodFilter;
              return (
                <TouchableOpacity
                  key={opt}
                  onPress={() => {
                    onSelectPeriod(opt);
                    setPeriodMenuOpen(false);
                  }}
                  style={[
                    styles.periodChip,
                    {
                      backgroundColor: selected
                        ? colors.primaryContainer
                        : colors.surface,
                      borderColor: selected
                        ? colors.primary
                        : colors.outlineVariant,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.periodChipText,
                      {
                        color: selected
                          ? colors.onPrimaryContainer
                          : colors.onSurfaceVariant,
                      },
                    ]}
                  >
                    {opt}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        ) : null}

        <TouchableOpacity
          onPress={() => setVoiceMenuOpen((prev) => !prev)}
          activeOpacity={0.7}
          style={styles.navRow}
        >
          <Ionicons
            name="volume-high-outline"
            size={20}
            color={colors.onSurface}
          />
          <Text style={[styles.navRowText, { color: colors.onBackground }]}>
            AI Voice: {selectedVoiceName}
          </Text>
          {previewingVoiceName ? (
            <ActivityIndicator size={14} color={colors.primary} />
          ) : (
            <Ionicons
              name={voiceMenuOpen ? "chevron-up" : "chevron-down"}
              size={16}
              color={colors.onSurfaceVariant}
            />
          )}
        </TouchableOpacity>

        {voiceMenuOpen ? (
          <ScrollView
            style={styles.voiceScroll}
            contentContainerStyle={styles.voiceChipsWrap}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
          >
            {voiceOptions.map((voice) => {
              const isSelected = voice.name === selectedVoiceName;
              const isPreviewing = voice.name === previewingVoiceName;
              const isCached = cachedSampleSet.has(
                `${voice.name.toLowerCase()}:${language}`,
              );
              return (
                <TouchableOpacity
                  key={voice.name}
                  onPress={() => onSelectVoice(voice.name)}
                  activeOpacity={0.78}
                  style={[
                    styles.voiceChip,
                    {
                      backgroundColor: isSelected
                        ? colors.primaryContainer
                        : colors.surface,
                      borderColor: isSelected
                        ? colors.primary
                        : colors.outlineVariant,
                    },
                  ]}
                >
                  {isPreviewing ? (
                    <ActivityIndicator
                      size={12}
                      color={
                        isSelected ? colors.onPrimaryContainer : colors.primary
                      }
                    />
                  ) : (
                    <Ionicons
                      name={
                        isSelected
                          ? "volume-high"
                          : isCached
                            ? "play"
                            : "cloud-download-outline"
                      }
                      size={13}
                      color={
                        isSelected
                          ? colors.onPrimaryContainer
                          : isCached
                            ? colors.primary
                            : colors.onSurfaceVariant
                      }
                    />
                  )}
                  <Text
                    style={[
                      styles.voiceChipName,
                      {
                        color: isSelected
                          ? colors.onPrimaryContainer
                          : colors.onBackground,
                      },
                    ]}
                  >
                    {voice.label}
                  </Text>
                  <Text
                    style={[
                      styles.voiceChipStyle,
                      {
                        color: isSelected
                          ? colors.onPrimaryContainer
                          : colors.onSurfaceVariant,
                      },
                    ]}
                  >
                    {voice.style}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        ) : null}

        <TouchableOpacity
          onPress={onExitChat}
          activeOpacity={0.7}
          style={styles.navRow}
        >
          <Ionicons
            name="bar-chart-outline"
            size={20}
            color={colors.onSurface}
          />
          <Text style={[styles.navRowText, { color: colors.onBackground }]}>
            Back to App
          </Text>
        </TouchableOpacity>
      </View>

      <View
        style={[
          styles.sectionDivider,
          { backgroundColor: colors.outlineVariant },
        ]}
      />

      {/* Recents ("All") Section Header — matching Gemini Android */}
      <View style={styles.recentsHeader}>
        <Text
          style={[
            styles.recentsHeaderLabel,
            { color: colors.onSurfaceVariant },
          ]}
        >
          All{sessions.length > 0 ? ` (${filteredSessions.length})` : ""}
        </Text>
        {sessions.length > 0 ? (
          <TouchableOpacity
            onPress={onClearAll}
            activeOpacity={0.7}
            style={styles.clearAllTap}
          >
            <Ionicons
              name="trash-outline"
              size={16}
              color={colors.onSurfaceVariant}
            />
            <Text
              style={[
                styles.clearAllLabel,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Clear
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Scrollable Minimalist Recents List */}
      <View style={styles.listContainer}>
        {filteredSessions.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text
              style={[styles.emptyText, { color: colors.onSurfaceVariant }]}
            >
              {searchQuery.trim()
                ? "No matching chats found."
                : "Your recent chats will show up here."}
            </Text>
          </View>
        ) : (
          <FlatList
            data={filteredSessions}
            keyExtractor={(item) => item.id}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            renderItem={({ item }) => {
              const isActive = item.id === activeSessionId;
              const isRtlTitle = containsArabic(item.title);
              return (
                <View
                  style={[
                    styles.chatItemRow,
                    isActive && {
                      backgroundColor: isDark
                        ? "rgba(255,255,255,0.08)"
                        : colors.surfaceVariant,
                    },
                  ]}
                >
                  <TouchableOpacity
                    style={styles.chatItemMain}
                    activeOpacity={0.7}
                    onPress={() => {
                      onSelectSession(item.id);
                      onClose();
                    }}
                  >
                    <Text
                      style={[
                        styles.chatItemTitle,
                        {
                          color: isActive
                            ? colors.onBackground
                            : colors.onSurface,
                          fontWeight: isActive ? "700" : "400",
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
                        styles.chatItemMeta,
                        { color: colors.onSurfaceVariant },
                      ]}
                      numberOfLines={1}
                    >
                      {item.periodFilter} • {formatRelativeTime(item.updatedAt)}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => onDeleteSession(item.id)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityLabel="Delete conversation"
                    style={styles.itemDeleteBtn}
                  >
                    <Ionicons
                      name="trash-outline"
                      size={16}
                      color={colors.onSurfaceVariant}
                    />
                  </TouchableOpacity>
                </View>
              );
            }}
          />
        )}

        {/* Smooth Bottom Fade Above Pinned Footer (exact Gemini look) */}
        <LinearGradient
          colors={[
            "transparent",
            isDark ? "rgba(0,0,0,0.88)" : colors.background,
          ]}
          style={styles.bottomFade}
          pointerEvents="none"
        />
      </View>

      {/* Expandable Per-Model Limits Breakdown (when tapped) */}
      {limitsExpanded && quota ? (
        <View
          style={[
            styles.expandedLimitsBox,
            {
              backgroundColor: colors.surface,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
          <View style={styles.expandedLimitsTop}>
            <Text
              style={[
                styles.expandedLimitsTitle,
                { color: colors.onBackground },
              ]}
            >
              Active: {quota.activeModel}
            </Text>
            <TouchableOpacity onPress={onResetQuota}>
              <Text style={[styles.resetText, { color: colors.primary }]}>
                Reset
              </Text>
            </TouchableOpacity>
          </View>
          <View style={styles.modelBarsGrid}>
            {quota.models.map((m) => {
              const ratio = m.rpd > 0 ? Math.min(1, m.used / m.rpd) : 0;
              const barColor = m.isRateLimited
                ? colors.error
                : ratio >= 0.8
                  ? categoryPalette.orange.iconLight
                  : colors.primary;
              return (
                <View key={m.name} style={styles.modelBarItem}>
                  <View style={styles.modelLabelRow}>
                    <Text
                      style={[styles.modelName, { color: colors.onSurface }]}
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
        </View>
      ) : null}

      {/* Pinned Bottom Bar: Limits Pill (left) + Floating Gemini "Chat" Pill (right) */}
      <View style={styles.pinnedFooterRow}>
        <TouchableOpacity
          onPress={() => setLimitsExpanded((prev) => !prev)}
          activeOpacity={0.8}
          style={[
            styles.limitsPill,
            {
              backgroundColor: colors.surface,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
          <View style={styles.limitsPillTop}>
            <Ionicons
              name="speedometer-outline"
              size={14}
              color={colors.primary}
            />
            <Text
              style={[styles.limitsPillTitle, { color: colors.onBackground }]}
              numberOfLines={1}
            >
              {quota?.isOwner
                ? "Unlimited"
                : quota?.hasCustomKey
                  ? "Personal Key"
                  : "Limits"}
            </Text>
            {quota?.isOwner ? (
              <View style={[styles.ownerDotPill, { backgroundColor: greenBg }]}>
                <Text style={[styles.ownerDotText, { color: greenFg }]}>
                  Owner
                </Text>
              </View>
            ) : null}
            <Ionicons
              name={limitsExpanded ? "chevron-down" : "chevron-up"}
              size={14}
              color={colors.onSurfaceVariant}
            />
          </View>
          <Text
            style={[
              styles.limitsPillSub,
              { color: colors.onSurfaceVariant },
            ]}
            numberOfLines={1}
          >
            {quota
              ? `${quota.totalRequestsToday} req today • ${quota.availableModelsCount}/${quota.totalModelsCount} models`
              : "Loading limits..."}
          </Text>
        </TouchableOpacity>

        {/* Floating Gemini Android-Style "Chat" Pill */}
        <TouchableOpacity
          onPress={() => {
            onNewChat();
            onClose();
          }}
          activeOpacity={0.85}
          style={[
            styles.floatingChatPill,
            { backgroundColor: colors.primary },
          ]}
        >
          <Ionicons name="create-outline" size={19} color={colors.onPrimary} />
          <Text
            style={[
              styles.floatingChatText,
              { color: colors.onPrimary },
            ]}
          >
            Chat
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingHorizontal: 16,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    marginBottom: 18,
    gap: 10,
  },
  brandTitle: {
    fontSize: 22,
    fontWeight: "600",
    letterSpacing: -0.3,
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 40,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  navSection: {
    gap: 4,
    marginBottom: 14,
  },
  navRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 11,
    paddingHorizontal: 4,
  },
  navRowText: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: "500",
  },
  periodPillsRow: {
    flexDirection: "row",
    gap: 8,
    paddingLeft: 34,
    paddingBottom: 6,
  },
  periodChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  periodChipText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  voiceScroll: {
    maxHeight: 196,
  },
  voiceChipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
    paddingLeft: 32,
    paddingBottom: 8,
  },
  voiceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  voiceChipName: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  voiceChipStyle: {
    fontSize: 11,
    opacity: 0.85,
  },
  sectionDivider: {
    height: StyleSheet.hairlineWidth,
    opacity: 0.45,
    marginBottom: 16,
  },
  recentsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  recentsHeaderLabel: {
    fontSize: 14,
    fontWeight: "500",
  },
  clearAllTap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  clearAllLabel: {
    fontSize: 13,
    fontWeight: "500",
  },
  listContainer: {
    flex: 1,
    position: "relative",
  },
  listContent: {
    paddingBottom: 34,
    gap: 2,
  },
  chatItemRow: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 10,
    gap: 10,
  },
  chatItemMain: {
    flex: 1,
    gap: 2,
  },
  chatItemTitle: {
    fontSize: 15.5,
    lineHeight: 22,
  },
  chatItemMeta: {
    fontSize: 11.5,
    opacity: 0.78,
  },
  itemDeleteBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    opacity: 0.75,
  },
  emptyBox: {
    paddingTop: 32,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 14,
    textAlign: "center",
  },
  bottomFade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 36,
  },
  expandedLimitsBox: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
    marginBottom: 10,
    gap: 8,
  },
  expandedLimitsTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  expandedLimitsTitle: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  resetText: {
    fontSize: 12,
    fontWeight: "700",
  },
  modelBarsGrid: {
    gap: 6,
  },
  modelBarItem: {
    gap: 3,
  },
  modelLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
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
  pinnedFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 6,
  },
  limitsPill: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 2,
  },
  limitsPillTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  limitsPillTitle: {
    fontSize: 12.5,
    fontWeight: "700",
    flexShrink: 1,
  },
  ownerDotPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  ownerDotText: {
    fontSize: 9.5,
    fontWeight: "700",
  },
  limitsPillSub: {
    fontSize: 10.5,
  },
  floatingChatPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 46,
    paddingHorizontal: 15,
    borderRadius: 23,
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  floatingChatText: {
    fontSize: 14.5,
    fontWeight: "700",
  },
});

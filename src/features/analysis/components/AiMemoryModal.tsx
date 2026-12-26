import React, { useState } from "react";
import {
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Modal } from "../../../shared/ui";
import type {
  AiMemoryCategory,
  AiMemoryItem,
} from "../services/aiMemoryService";

interface AiMemoryModalProps {
  visible: boolean;
  memories: AiMemoryItem[];
  onAddMemory: (content: string) => void;
  onDeleteMemory: (id: string) => void;
  onClearAll: () => void;
  onClose: () => void;
}

const CATEGORY_META: Record<
  AiMemoryCategory,
  { label: string; icon: keyof typeof Ionicons.glyphMap }
> = {
  budget_rule: { label: "Budget Rule", icon: "pie-chart-outline" },
  wallet_rule: { label: "Wallet Rule", icon: "wallet-outline" },
  goal: { label: "Goal", icon: "flag-outline" },
  habit: { label: "Habit", icon: "repeat-outline" },
  preference: { label: "Preference", icon: "options-outline" },
};

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export const AiMemoryModal: React.FC<AiMemoryModalProps> = ({
  visible,
  memories,
  onAddMemory,
  onDeleteMemory,
  onClearAll,
  onClose,
}) => {
  const { colors, glass, glow, isDark } = useAppTheme();
  const [draft, setDraft] = useState("");

  const handleSubmit = () => {
    const clean = draft.trim();
    if (!clean) return;
    onAddMemory(clean);
    setDraft("");
  };

  return (
    <Modal
      visible={visible}
      onClose={onClose}
      autoHeight
      showCloseButton={false}
      sheetStyle={{ maxHeight: "82%" }}
      contentStyle={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 8 }}
    >
          <View style={styles.headerRow}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.title, { color: colors.onBackground }]}>
                AI Memory
              </Text>
              <Text
                style={[styles.subtitle, { color: colors.onSurfaceVariant }]}
              >
                Rules & preferences remembered across all chats
              </Text>
            </View>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close memory settings"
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

          {/* Quick manual rule input */}
          <View
            style={[
              styles.addBar,
              {
                backgroundColor: glass.inset,
                borderColor: glass.contentBorder,
              },
            ]}
          >
            <TextInput
              value={draft}
              onChangeText={setDraft}
              accessibilityLabel="Add memory rule"
              placeholder="Add a rule (e.g. مواصلات الشغل دايماً على بادجيت مصاريفي)"
              placeholderTextColor={colors.onSurfaceVariant}
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
              style={[styles.addInput, { color: colors.onBackground }]}
            />
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Save memory rule"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={handleSubmit}
              disabled={!draft.trim()}
              activeOpacity={0.8}
              style={[
                styles.addBtn,
                {
                  backgroundColor: draft.trim()
                    ? glow.accentVibrant
                    : glass.contentSurfaceElevated,
                  opacity: draft.trim() ? 1 : 0.5,
                },
              ]}
            >
              <Ionicons
                name="add"
                size={18}
                color={draft.trim() ? glow.onAccentVibrant : colors.onSurfaceVariant}
              />
            </TouchableOpacity>
          </View>

          <FlatList
            data={memories}
            keyExtractor={(item) => item.id}
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <View
                  style={[
                    styles.emptyIconWrap,
                    { backgroundColor: colors.surfaceVariant },
                  ]}
                >
                  <Ionicons
                    name="bookmark-outline"
                    size={22}
                    color={colors.primary}
                  />
                </View>
                <Text
                  style={[styles.emptyTitle, { color: colors.onBackground }]}
                >
                  No saved memories yet
                </Text>
                <Text
                  style={[styles.emptySub, { color: colors.onSurfaceVariant }]}
                >
                  Tell Financy AI any lasting rule in chat, such as default
                  budgets, wallets, or savings goals, and it will apply it
                  automatically in every new chat.
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const meta = CATEGORY_META[item.category] || CATEGORY_META.preference;
              const isRtl = containsArabic(item.content);
              return (
                <View
                  style={[
                    styles.memoryCard,
                    {
                      backgroundColor: glass.contentSurface,
                      borderColor: glass.contentBorder,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.catIconWrap,
                      { backgroundColor: colors.surface },
                    ]}
                  >
                    <Ionicons
                      name={meta.icon}
                      size={15}
                      color={colors.primary}
                    />
                  </View>

                  <View style={styles.memoryMain}>
                    <View style={styles.memoryTopRow}>
                      <Text
                        style={[
                          styles.catLabel,
                          { color: colors.primary },
                        ]}
                      >
                        {meta.label}
                      </Text>
                      <Text
                        style={[
                          styles.sourceTag,
                          { color: colors.onSurfaceVariant },
                        ]}
                      >
                        {item.source === "ai" ? "Learned" : "Manual"}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.memoryText,
                        {
                          color: colors.onBackground,
                          textAlign: isRtl ? "right" : "left",
                          writingDirection: isRtl ? "rtl" : "ltr",
                        },
                      ]}
                    >
                      {item.content}
                    </Text>
                  </View>

                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => onDeleteMemory(item.id)}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    style={styles.deleteBtn}
                    accessibilityLabel="Delete memory"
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

          {memories.length > 0 ? (
            <TouchableOpacity
              onPress={onClearAll}
              activeOpacity={0.75}
              style={[
                styles.clearAllBtn,
                { borderColor: colors.outlineVariant },
              ]}
            >
              <Ionicons
                name="trash-outline"
                size={15}
                color={colors.error}
              />
              <Text style={[styles.clearAllText, { color: colors.error }]}>
                Clear all memories ({memories.length})
              </Text>
            </TouchableOpacity>
          ) : null}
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
    maxHeight: "82%",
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
    marginBottom: 12,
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
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  addBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 999,
    borderWidth: 1,
    paddingLeft: 14,
    paddingRight: 5,
    paddingVertical: 5,
    marginBottom: 14,
  },
  addInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 4,
    includeFontPadding: false,
  },
  addBtn: {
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
    paddingBottom: 10,
  },
  emptyBox: {
    alignItems: "center",
    paddingVertical: 24,
    paddingHorizontal: 16,
    gap: 8,
  },
  emptyIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "700",
  },
  emptySub: {
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: "center",
  },
  memoryCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 11,
    borderRadius: 15,
    borderWidth: 1,
  },
  catIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  memoryMain: {
    flex: 1,
    gap: 4,
  },
  memoryTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  catLabel: {
    fontSize: 11,
    fontWeight: "700",
  },
  sourceTag: {
    fontSize: 10.5,
    opacity: 0.8,
  },
  memoryText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  deleteBtn: {
    padding: 4,
    marginTop: 2,
  },
  clearAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 8,
    paddingVertical: 11,
    borderRadius: 999,
    borderWidth: 1,
  },
  clearAllText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
});

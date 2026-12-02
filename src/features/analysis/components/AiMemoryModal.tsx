import React, { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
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
  preference: { label: "Preference", icon: "sparkles-outline" },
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
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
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
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.backdrop}
      >
        <Pressable style={styles.backdropTap} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: isDark ? "#0D0F14" : colors.surface,
              borderColor: colors.outlineVariant,
              paddingBottom: Math.max(insets.bottom, 16) + 6,
            },
          ]}
        >
          <View
            style={[
              styles.dragHandle,
              { backgroundColor: colors.outlineVariant },
            ]}
          />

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
              onPress={onClose}
              style={[
                styles.closeBtn,
                { backgroundColor: colors.surfaceVariant },
              ]}
              activeOpacity={0.75}
            >
              <Ionicons name="close" size={18} color={colors.onSurface} />
            </TouchableOpacity>
          </View>

          {/* Quick manual rule input */}
          <View
            style={[
              styles.addBar,
              {
                backgroundColor: isDark ? "#16181D" : colors.surfaceVariant,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Add a rule (e.g. مواصلات الشغل دايماً على بادجيت مصاريفي)"
              placeholderTextColor={colors.onSurfaceVariant}
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
              style={[styles.addInput, { color: colors.onBackground }]}
            />
            <TouchableOpacity
              onPress={handleSubmit}
              disabled={!draft.trim()}
              activeOpacity={0.8}
              style={[
                styles.addBtn,
                {
                  backgroundColor: draft.trim()
                    ? colors.primary
                    : colors.surface,
                  opacity: draft.trim() ? 1 : 0.5,
                },
              ]}
            >
              <Ionicons
                name="add"
                size={18}
                color={draft.trim() ? colors.onPrimary : colors.onSurfaceVariant}
              />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {memories.length === 0 ? (
              <View style={styles.emptyBox}>
                <View
                  style={[
                    styles.emptyIconWrap,
                    { backgroundColor: colors.surfaceVariant },
                  ]}
                >
                  <Ionicons
                    name="sparkles-outline"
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
                  Tell Financy AI any lasting rule in chat — like default
                  budgets, wallets, or savings goals — and it will remember it
                  automatically in every new chat.
                </Text>
              </View>
            ) : (
              memories.map((item) => {
                const meta = CATEGORY_META[item.category] || CATEGORY_META.preference;
                const isRtl = containsArabic(item.content);
                return (
                  <View
                    key={item.id}
                    style={[
                      styles.memoryCard,
                      {
                        backgroundColor: isDark
                          ? "#16181D"
                          : colors.surfaceVariant,
                        borderColor: colors.outlineVariant,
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
                      onPress={() => onDeleteMemory(item.id)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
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
              })
            )}
          </ScrollView>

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
        </View>
      </KeyboardAvoidingView>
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
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  addBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 6,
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
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  clearAllText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
});

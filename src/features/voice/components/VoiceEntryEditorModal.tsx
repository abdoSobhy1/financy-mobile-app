import React from "react";
import { useAppTheme, resolveCategoryColor } from "../../../shared/theme/ThemeProvider";
import type { Budget, Category, WalletAccount } from "../../../shared/types";
import { styles } from "./VoiceVerifySection.styles";

import { View, Text, TouchableOpacity, ScrollView, Modal, TextInput, TouchableWithoutFeedback, KeyboardAvoidingView, Platform } from "react-native";

import { Ionicons } from "@expo/vector-icons";

export interface VoiceEntryEditData {
  amount: string;
  description: string;
  categoryId: string;
  type: "income" | "expense";
  budgetId?: string;
  accountId?: string;
}

interface VoiceEntryEditorModalProps<T extends VoiceEntryEditData = VoiceEntryEditData> {
  editingIndex: number | null;
  setEditingIndex: (idx: number | null) => void;
  parsedTransactions: ReadonlyArray<unknown>;
  editData: T;
  setEditData: React.Dispatch<React.SetStateAction<T>>;
  categoryIds: string[];
  categoriesMap: Record<string, Category>;
  setShowCreateCategoryModal: (show: boolean) => void;
  budgetIds: string[];
  budgetsMap: Record<string, Budget>;
  wallets?: WalletAccount[];
  saveEdit: () => void;
}

export function VoiceEntryEditorModal<T extends VoiceEntryEditData = VoiceEntryEditData>({
  editingIndex,
  setEditingIndex,
  parsedTransactions,
  editData,
  setEditData,
  categoryIds,
  categoriesMap,
  setShowCreateCategoryModal,
  budgetIds,
  budgetsMap,
  wallets,
  saveEdit,
}: VoiceEntryEditorModalProps<T>) {
  const { colors, typography, isDark } = useAppTheme();

  return (<Modal
    visible={editingIndex !== null}
    transparent
    animationType="fade"
    onRequestClose={() => setEditingIndex(null)}>
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.modalOverlay}>
      <TouchableWithoutFeedback onPress={() => setEditingIndex(null)}>
        <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />
      </TouchableWithoutFeedback>
      <View style={[styles.modalCard, { backgroundColor: colors.surface }]}>
        <Text style={[typography.h3, { color: colors.onBackground, marginBottom: 16 }]}>
          {editingIndex !== null && editingIndex >= parsedTransactions.length
            ? "Add Item"
            : "Quick Edit"}
        </Text>

        <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
          Description
        </Text>
        <TextInput
          style={[styles.input, { backgroundColor: colors.surfaceVariant, color: colors.onBackground }]}
          value={editData.description}
          onChangeText={(t) => setEditData((prev) => ({ ...prev, description: t }))}
          placeholder="Optional — defaults to category name"
          placeholderTextColor={colors.onSurfaceVariant + "88"}
        />

        <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
          Amount
        </Text>
        <TextInput
          style={[styles.input, { backgroundColor: colors.surfaceVariant, color: colors.onBackground }]}
          value={editData.amount}
          onChangeText={(t) => setEditData((prev) => ({ ...prev, amount: t }))}
          placeholder="0.00"
          keyboardType="numeric"
          placeholderTextColor={colors.onSurfaceVariant + "88"}
        />

        <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
          Transaction type
        </Text>
        <View style={{ flexDirection: "row", gap: 8, marginBottom: 16 }}>
          {(["expense", "income"] as const).map((type) => {
            const selected = editData.type === type;
            const label = type === "income" ? "Income" : "Expense";
            const selectedBackground = type === "income" ? colors.primary : colors.error;
            return (
              <TouchableOpacity
                key={type}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => setEditData((prev) => ({
                  ...prev,
                  type,
                  categoryId: "",
                  budgetId: undefined,
                }))}
                style={{
                  flex: 1,
                  alignItems: "center",
                  paddingVertical: 10,
                  borderRadius: 18,
                  backgroundColor: selected ? selectedBackground : colors.surfaceVariant,
                  borderWidth: 1,
                  borderColor: selected ? selectedBackground : colors.outlineVariant,
                }}>
                <Text style={[typography.label, {
                  color: selected ? colors.onPrimary : colors.onSurfaceVariant,
                  fontWeight: "700",
                }]}>
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
          Category
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginBottom: 16, paddingBottom: 8 }}>
          {categoryIds.map((id) => {
            const c = categoriesMap[id];
            if (!c || c.deleted || c.type !== editData.type) return null;
            const isSelected = editData.categoryId === id;
            const resolved = resolveCategoryColor(c.color, isDark);
            return (
              <TouchableOpacity
                key={id}
                onPress={() => setEditData((prev) => ({ ...prev, categoryId: id }))}
                style={[
                  styles.modalCatPill,
                  { backgroundColor: isSelected ? resolved.fg : colors.surfaceVariant },
                ]}>
                <Ionicons
                  name={(c.icon || "pricetag") as React.ComponentProps<typeof Ionicons>["name"]}
                  size={14}
                  color={isSelected ? "#0C0E12" : resolved.fg}
                  style={{ marginRight: 4 }}
                />
                <Text style={[typography.label, { color: isSelected ? "#0C0E12" : colors.onSurfaceVariant }]}>
                  {c.name}
                </Text>
              </TouchableOpacity>
            );
          })}

          {/* Quick "+ New Category" Pill */}
          <TouchableOpacity
            onPress={() => setShowCreateCategoryModal(true)}
            style={[
              styles.modalCatPill,
              {
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderStyle: "dashed",
                borderColor: colors.primary,
              },
            ]}>
            <Ionicons
              name="add-circle-outline"
              size={15}
              color={colors.primary}
              style={{ marginRight: 4 }}
            />
            <Text style={[typography.label, { color: colors.primary, fontWeight: "700" }]}>
              New Category
            </Text>
          </TouchableOpacity>
        </ScrollView>

        <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
          Budget (Optional)
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginBottom: 24, paddingBottom: 8 }}>
          <TouchableOpacity
            onPress={() => setEditData((prev) => ({ ...prev, budgetId: undefined }))}
            style={[
              styles.modalCatPill,
              { backgroundColor: !editData.budgetId ? colors.primary : colors.surfaceVariant },
            ]}>
            <Text style={[typography.label, { color: !editData.budgetId ? colors.onPrimary : colors.onSurfaceVariant }]}>
              None
            </Text>
          </TouchableOpacity>
          {budgetIds.map((id) => {
            const b = budgetsMap[id];
            if (!b || b.deleted) return null;
            const isSelected = editData.budgetId === id;
            return (
              <TouchableOpacity
                key={id}
                onPress={() => setEditData((prev) => ({ ...prev, budgetId: id }))}
                style={[
                  styles.modalCatPill,
                  { backgroundColor: isSelected ? colors.primary : colors.surfaceVariant },
                ]}>
                <Ionicons
                  name="wallet-outline"
                  size={14}
                  color={isSelected ? colors.onPrimary : colors.onSurfaceVariant}
                  style={{ marginRight: 4 }}
                />
                <Text style={[typography.label, { color: isSelected ? colors.onPrimary : colors.onSurfaceVariant }]}>
                  {b.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {wallets && wallets.length > 0 ? (
          <>
            <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
              Wallet
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginBottom: 20, paddingBottom: 8 }}>
              {wallets.map((w) => {
                const isSelected = editData.accountId === w.id;
                return (
                  <TouchableOpacity
                    key={w.id}
                    onPress={() => setEditData((prev) => ({ ...prev, accountId: w.id }))}
                    style={[
                      styles.modalCatPill,
                      { backgroundColor: isSelected ? colors.primary : colors.surfaceVariant },
                    ]}>
                    <Ionicons
                      name={(w.icon || "wallet-outline") as React.ComponentProps<typeof Ionicons>["name"]}
                      size={14}
                      color={isSelected ? colors.onPrimary : colors.onSurfaceVariant}
                      style={{ marginRight: 4 }}
                    />
                    <Text style={[typography.label, { color: isSelected ? colors.onPrimary : colors.onSurfaceVariant }]}>
                      {w.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </>
        ) : null}

        <TouchableOpacity
          style={[styles.saveBtn, { backgroundColor: colors.primary }]}
          onPress={saveEdit}>
          <Text style={[typography.bodyLarge, { color: colors.onPrimary, fontWeight: "700" }]}>
            Save Changes
          </Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  </Modal>);
}

import React from "react";
import { useAppTheme, resolveCategoryColor } from "../../../shared/theme/ThemeProvider";
import type { Budget, Category, WalletAccount } from "../../../shared/types";
import { Button, FilterChips, GlassChip, Input, Modal } from "../../../shared/ui";

import { View, Text, ScrollView } from "react-native";

export interface VoiceEntryEditData {
  amount: string;
  description: string;
  categoryId: string;
  type: "income" | "expense" | "transfer";
  budgetId?: string;
  accountId?: string;
  toAccountId?: string;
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
  const { colors, typography, spacing, isDark } = useAppTheme();

  return (
    <Modal
      visible={editingIndex !== null}
      onClose={() => setEditingIndex(null)}
      title={
        editingIndex !== null && editingIndex >= parsedTransactions.length
          ? "Add Item"
          : "Quick Edit"
      }
      scrollable
      sheetStyle={{ maxHeight: "86%" }}
      footer={
        <View
          style={{
            flexDirection: "row",
            gap: 10,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.sm,
            paddingBottom: spacing.xs,
          }}>
          <Button
            title="Cancel"
            variant="secondary"
            onPress={() => setEditingIndex(null)}
            style={{ flex: 1 }}
          />
          <Button
            title="Save Changes"
            variant="primary"
            onPress={saveEdit}
            style={{ flex: 1.4 }}
          />
        </View>
      }>
      <Input
        label="Description"
        value={editData.description}
        onChangeText={(t) => setEditData((prev) => ({ ...prev, description: t }))}
        placeholder="Optional — defaults to category name"
      />

      <Input
        label="Amount"
        value={editData.amount}
        onChangeText={(t) => setEditData((prev) => ({ ...prev, amount: t }))}
        placeholder="0.00"
        keyboardType="numeric"
      />

      <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
        Transaction Type
      </Text>
      {editData.type === "transfer" ? (
        <View style={{ flexDirection: "row", marginBottom: 18 }}>
          <GlassChip
            label="Transfer"
            icon="swap-horizontal-outline"
            selected
            onPress={() => {}}
          />
        </View>
      ) : (
        <FilterChips
          variant="segmented"
          options={["Expense", "Income"]}
          selected={editData.type === "income" ? "Income" : "Expense"}
          onSelect={(val) =>
            setEditData((prev) => ({
              ...prev,
              type: val === "Income" ? "income" : "expense",
              categoryId: "",
              budgetId: undefined,
              toAccountId: undefined,
            }))
          }
          style={{ marginBottom: 18 }}
        />
      )}

      {editData.type !== "transfer" ? (
        <>
          <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
            Category
          </Text>
          <ScrollView
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingBottom: 6 }}
            style={{ marginBottom: 14 }}>
            {categoryIds.map((id) => {
              const c = categoriesMap[id];
              if (!c || c.deleted || c.type !== editData.type) return null;
              const isSelected = editData.categoryId === id;
              const resolved = resolveCategoryColor(c.color, isDark);
              return (
                <GlassChip
                  key={id}
                  label={c.name}
                  icon={c.icon || "pricetag"}
                  selected={isSelected}
                  selectedColor={resolved.fg}
                  iconColor={resolved.fg}
                  iconBgColor={resolved.bg}
                  onPress={() => setEditData((prev) => ({ ...prev, categoryId: id }))}
                />
              );
            })}

            <GlassChip
              label="New Category"
              icon="add-circle-outline"
              dashed
              onPress={() => setShowCreateCategoryModal(true)}
            />
          </ScrollView>

          <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
            Budget (Optional)
          </Text>
          <ScrollView
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingBottom: 6 }}
            style={{ marginBottom: 14 }}>
            <GlassChip
              label="None"
              selected={!editData.budgetId}
              onPress={() => setEditData((prev) => ({ ...prev, budgetId: undefined }))}
            />
            {budgetIds.map((id) => {
              const b = budgetsMap[id];
              if (!b || b.deleted) return null;
              return (
                <GlassChip
                  key={id}
                  label={b.name}
                  icon="wallet-outline"
                  selected={editData.budgetId === id}
                  onPress={() => setEditData((prev) => ({ ...prev, budgetId: id }))}
                />
              );
            })}
          </ScrollView>
        </>
      ) : null}

      {wallets && wallets.length > 0 ? (
        <>
          <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
            {editData.type === "transfer" ? "From Wallet" : "Wallet"}
          </Text>
          <ScrollView
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingBottom: 6 }}
            style={{ marginBottom: 10 }}>
            {wallets.map((w) => (
              <GlassChip
                key={w.id}
                label={w.name}
                icon={w.icon || "wallet-outline"}
                selected={editData.accountId === w.id}
                onPress={() => setEditData((prev) => ({ ...prev, accountId: w.id }))}
              />
            ))}
          </ScrollView>

          {editData.type === "transfer" ? (
            <>
              <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
                To Wallet
              </Text>
              <ScrollView
                horizontal
                nestedScrollEnabled
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingBottom: 6 }}
                style={{ marginBottom: 10 }}>
                {wallets.map((w) => (
                  <GlassChip
                    key={w.id}
                    label={w.name}
                    icon={w.icon || "wallet-outline"}
                    selected={editData.toAccountId === w.id}
                    onPress={() => setEditData((prev) => ({ ...prev, toAccountId: w.id }))}
                  />
                ))}
              </ScrollView>
            </>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}

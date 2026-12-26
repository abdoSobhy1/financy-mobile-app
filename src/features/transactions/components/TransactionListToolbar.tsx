import { createStyles } from "./TransactionListSection.styles";
import { useMemo } from "react";
import type { TransactionListScreenController } from "../hooks/useTransactionListScreen";

import { View, Text, TouchableOpacity, TextInput } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card, FilterChips, IconChip } from "../../../shared/ui";

import { formatCurrency } from "../../../shared/utils";

type TimeFilter =
  | "Today"
  | "This Month"
  | "Last Month"
  | "Year"
  | "All Time"
  | "custom";
interface TransactionListToolbarProps {
  searchQuery: TransactionListScreenController["searchQuery"];
  setSearchQuery: TransactionListScreenController["setSearchQuery"];
  openFilterModal: TransactionListScreenController["openFilterModal"];
  selectedCategoryIds: TransactionListScreenController["selectedCategoryIds"];
  selectedBudgetIds: TransactionListScreenController["selectedBudgetIds"];
  selectedWalletIds: TransactionListScreenController["selectedWalletIds"];
  typeFilter: TransactionListScreenController["typeFilter"];
  isSelectionMode: TransactionListScreenController["isSelectionMode"];
  handleSelectAll: TransactionListScreenController["handleSelectAll"];
  selectedTxIds: TransactionListScreenController["selectedTxIds"];
  filteredTransactions: TransactionListScreenController["filteredTransactions"];
  handleMassDelete: TransactionListScreenController["handleMassDelete"];
  isDeletingBulk: TransactionListScreenController["isDeletingBulk"];
  setTypeFilter: TransactionListScreenController["setTypeFilter"];
  timeFilter: TransactionListScreenController["timeFilter"];
  setTimeFilter: TransactionListScreenController["setTimeFilter"];
  totalAmount: TransactionListScreenController["totalAmount"];

}
export function TransactionListToolbar({ searchQuery, setSearchQuery, openFilterModal, selectedCategoryIds, selectedBudgetIds, selectedWalletIds, typeFilter, isSelectionMode, handleSelectAll, selectedTxIds, filteredTransactions, handleMassDelete, isDeletingBulk, setTypeFilter, timeFilter, setTimeFilter, totalAmount }: TransactionListToolbarProps) {
  const { colors, glass, glow, spacing, radius, typography } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const hasActiveFilters =
    selectedCategoryIds.size > 0 ||
    selectedBudgetIds.size > 0 ||
    selectedWalletIds.size > 0 ||
    typeFilter === "Transfer";

  return (<View style={styles.topContainer}>
    {/* Search Bar & Filter */}
    <View style={styles.searchRow}>
      <Card
        variant="pill"
        padding="none"
        style={{ flex: 1 }}
        contentStyle={[styles.searchBar, { backgroundColor: "transparent", borderWidth: 0, marginRight: 0 }]}>
        <Ionicons
          name="search"
          size={19}
          color={colors.onSurfaceVariant}
          style={styles.searchIcon}
        />
        {/* unslop-anything-ignore keyboard-cover -- pinned top search bar above list */}
        <TextInput
          style={styles.searchInput}
          placeholder="Search transactions"
          placeholderTextColor={colors.onSurfaceVariant}
          accessibilityLabel="Search transactions"
          returnKeyType="search"
          value={searchQuery}
          onChangeText={setSearchQuery}
        />
        {searchQuery.length > 0 && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            onPress={() => setSearchQuery("")}>
            <Ionicons
              name="close-circle"
              size={18}
              color={colors.onSurfaceVariant}
            />
          </TouchableOpacity>
        )}
      </Card>
      <View style={{ position: "relative" }}>
        <IconChip
          variant="glass"
          shape="circle"
          size={44}
          iconName="options-outline"
          iconSize={21}
          accessibilityLabel="Filter transactions"
          onPress={openFilterModal}
        />
        {hasActiveFilters && (
          <View
            pointerEvents="none"
            style={[
              styles.filterBadge,
              { backgroundColor: glow.accentVibrant, borderColor: glass.borderHighlight, borderWidth: 1 },
            ]}
          />
        )}
      </View>
    </View>

    {/* Multi-Select Action Banner */}
    {isSelectionMode && (
      <Card
        variant="glass"
        padding="none"
        borderRadius={18}
        style={{ marginTop: 6, marginBottom: 10 }}
        contentStyle={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
        }}>
        <TouchableOpacity
          onPress={handleSelectAll}
          style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          activeOpacity={0.7}>
          <Ionicons
            name={
              selectedTxIds.size === filteredTransactions.length && filteredTransactions.length > 0
                ? "checkbox"
                : "square-outline"
            }
            size={20}
            color={glow.accentVibrant}
          />
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.onSurfaceVariant }}>
            {selectedTxIds.size === filteredTransactions.length && filteredTransactions.length > 0
              ? "Deselect All"
              : `Select All (${filteredTransactions.length})`}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleMassDelete}
          disabled={selectedTxIds.size === 0 || isDeletingBulk}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            backgroundColor: selectedTxIds.size > 0 ? colors.error : colors.outlineVariant,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: radius.pill,
            opacity: selectedTxIds.size > 0 ? 1 : 0.5,
          }}
          activeOpacity={0.7}>
          <Ionicons name="trash-outline" size={16} color={colors.onError} />
          <Text style={{ fontSize: 13, fontWeight: "700", color: colors.onError }}>
            {isDeletingBulk ? "Deleting..." : `Delete (${selectedTxIds.size})`}
          </Text>
        </TouchableOpacity>
      </Card>
    )}

    {/* Segmented Control for Transaction Type (All | Income | Expense | Transfer) */}
    <FilterChips
      variant="segmented"
      options={["All", "Income", "Expense", "Transfer"]}
      selected={typeFilter}
      onSelect={(t) => setTypeFilter(t as any)}
      style={{ marginBottom: 12 }}
    />

    {/* Horizontal Time Filter Chips (This Month | Last Month | Year | All Time) */}
    <FilterChips
      variant="chips"
      options={["This Month", "Last Month", "Year", "All Time"]}
      selected={timeFilter}
      onSelect={(tf) => setTimeFilter(tf as TimeFilter)}
      style={{ marginBottom: 10 }}
    />

    {/* Total Summary */}
    <Card
      variant="glass"
      padding="none"
      borderRadius={20}
      style={{ marginBottom: spacing.md, marginTop: 2 }}
      contentStyle={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        paddingHorizontal: spacing.md,
        paddingVertical: 14,
      }}>
      <Text style={[typography.bodyLarge, { color: colors.onSurfaceVariant }]}>
        Total
      </Text>
      <Text
        style={[
          typography.h3,
          { color: totalAmount >= 0 ? glass.positiveText : glass.negativeText },
        ]}>
        {totalAmount > 0 ? "+" : ""}{formatCurrency(totalAmount)}
      </Text>
    </Card>
  </View>);
}

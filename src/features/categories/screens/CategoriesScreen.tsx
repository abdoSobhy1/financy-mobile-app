import { useCategoriesScreen } from "../hooks/useCategoriesScreen";
import React from "react";
import { View, Text, StyleSheet, TouchableOpacity, FlatList, StatusBar, Dimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import { useAppTheme, resolveCategoryColor } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, AppHeader, Card, IconChip } from "../../../shared/ui";
import { CategoryCreationModal } from "../components/CategoryCreationModal";

import { formatCurrency } from "../../../shared/utils";

import { Category } from "../../../shared/types";

const { width } = Dimensions.get("window");
const CARD_MARGIN = 8;
const CARD_WIDTH = (width - 40 - CARD_MARGIN * 2) / 2;

export const CategoriesScreen: React.FC = () => {
  const { colors, typography, spacing, isDark } = useAppTheme();
  const {
    viewMode,
    setViewMode,
    activeType,
    setActiveType,
    showAddModal,
    setShowAddModal,
    editingCategory,
    setEditingCategory,
    topSpendingCategories,
    filtered,
    handleAdd,
    handleEdit,
    handleCardPress,
  } = useCategoriesScreen();

  const renderGridCard = (cat: Category) => {
    const spendingData = topSpendingCategories.find((t) => t.category.id === cat.id);
    const spent = spendingData ? spendingData.totalSpent : 0;
    const resolved = resolveCategoryColor(cat.color, isDark);

    return (
      <Card
        variant="glass"
        padding="none"
        borderRadius={20}
        accessibilityLabel={`${cat.name}, ${cat.type === "expense" ? "Expense" : "Income"}`}
        style={{ width: CARD_WIDTH, margin: CARD_MARGIN }}
        contentStyle={[styles.categoryCard, { width: "100%", margin: 0, backgroundColor: "transparent", borderWidth: 0 }]}
        onPress={() => handleCardPress(cat)}>
        <View style={[styles.iconBox, { backgroundColor: resolved.bg }]}>
          <Ionicons name={(cat.icon || "pricetag") as React.ComponentProps<typeof Ionicons>["name"]} size={24} color={resolved.fg} />
        </View>
        <Text
          style={[typography.label, { color: colors.onBackground, textAlign: "center", marginBottom: 4 }]}
          numberOfLines={1}>
          {cat.name}
        </Text>
        <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant }]}>
          {cat.type === "expense" ? "Expense" : "Income"}
        </Text>
        {spent > 0 && (
          <Text style={[typography.bodySmall, { color: resolved.fg, fontWeight: "600", marginTop: 4 }]}>
            {formatCurrency(spent)}
          </Text>
        )}
      </Card>
    );
  };

  const renderListRow = (cat: Category) => {
    const spendingData = topSpendingCategories.find((t) => t.category.id === cat.id);
    const spent = spendingData ? spendingData.totalSpent : 0;
    const resolved = resolveCategoryColor(cat.color, isDark);

    return (
      <Card
        variant="glass"
        padding="none"
        borderRadius={18}
        accessibilityLabel={`${cat.name}, ${cat.type === "expense" ? "Expense" : "Income"}, ${cat.entryCount || 0} transactions`}
        contentStyle={[styles.listRow, { backgroundColor: "transparent", borderWidth: 0 }]}
        onPress={() => handleCardPress(cat)}>
        <View style={[styles.listIconBox, { backgroundColor: resolved.bg }]}>
          <Ionicons name={(cat.icon || "pricetag") as React.ComponentProps<typeof Ionicons>["name"]} size={20} color={resolved.fg} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[typography.label, { color: colors.onBackground }]}>{cat.name}</Text>
          <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant }]}>
            {cat.type === "expense" ? "Expense" : "Income"}, {cat.entryCount || 0} transactions
          </Text>
        </View>
        {spent > 0 && (
          <Text style={[typography.label, { color: resolved.fg }]}>{formatCurrency(spent)}</Text>
        )}
        <Ionicons name="chevron-forward" size={16} color={colors.onSurfaceVariant} style={{ marginLeft: 8 }} />
      </Card>
    );
  };

  const listHeader = (
    <>
      <View style={styles.filterRow}>
        {(["all", "expense", "income"] as const).map((t) => {
          const label = t === "all" ? "All" : t === "expense" ? "Expenses" : "Income";
          const isSelected = activeType === t;
          return (
            <TouchableOpacity
              key={t}
              accessibilityRole="button"
              accessibilityLabel={`Filter ${label}`}
              accessibilityState={{ selected: isSelected }}
              hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
              style={[
                styles.filterPill,
                {
                  backgroundColor: isSelected ? colors.primary : colors.surfaceVariant,
                  borderWidth: 1,
                  borderColor: isSelected ? colors.primary : colors.outlineVariant,
                },
              ]}
              onPress={() => setActiveType(t)}>
              <Text
                style={[
                  typography.bodySmall,
                  {
                    color: isSelected ? colors.onPrimary : colors.onSurfaceVariant,
                    fontWeight: "600",
                  },
                ]}>
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}

        <View style={{ flex: 1 }} />

        <IconChip
          variant="glass"
          shape="circle"
          size={38}
          iconName={viewMode === "grid" ? "list-outline" : "grid-outline"}
          iconSize={18}
          accessibilityLabel={viewMode === "grid" ? "Switch to list view" : "Switch to grid view"}
          onPress={() => setViewMode(viewMode === "grid" ? "list" : "grid")}
        />
      </View>

      <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant, marginBottom: spacing.lg }]}>
        {filtered.length} {activeType === "all" ? "total" : activeType} categories
      </Text>
    </>
  );

  const listFooter =
    viewMode === "grid" ? (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Add new category"
        style={[styles.addCard, { borderColor: colors.outlineVariant }]}
        onPress={() => setShowAddModal(true)}
        activeOpacity={0.7}>
        <View style={[styles.iconBox, { backgroundColor: colors.primaryContainer + "44" }]}>
          <Ionicons name="add" size={28} color={colors.primary} />
        </View>
        <Text style={[typography.label, { color: colors.primary }]}>Add new</Text>
      </TouchableOpacity>
    ) : (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Add new category"
        style={[styles.listAddRow, { backgroundColor: colors.primaryContainer + "22", borderColor: colors.primary + "44" }]}
        onPress={() => setShowAddModal(true)}
        activeOpacity={0.7}>
        <View style={[styles.listIconBox, { backgroundColor: colors.primaryContainer + "44" }]}>
          <Ionicons name="add" size={20} color={colors.primary} />
        </View>
        <Text style={[typography.label, { color: colors.primary }]}>Add new category</Text>
      </TouchableOpacity>
    );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />
      <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
        <AppHeader title="Categories" showBack={true} showAiChat={true} showSettings={false} />

        <FlatList
          key={viewMode}
          data={filtered}
          numColumns={viewMode === "grid" ? 2 : 1}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: 100 }}
          columnWrapperStyle={viewMode === "grid" ? { marginHorizontal: -CARD_MARGIN } : undefined}
          ItemSeparatorComponent={viewMode === "list" ? () => <View style={{ height: 10 }} /> : undefined}
          ListHeaderComponent={listHeader}
          ListFooterComponent={listFooter}
          ListFooterComponentStyle={viewMode === "list" ? { marginTop: 10 } : undefined}
          renderItem={({ item }) => (viewMode === "grid" ? renderGridCard(item) : renderListRow(item))}
        />
      </SafeAreaView>

      <CategoryCreationModal
        visible={showAddModal}
        onClose={() => setShowAddModal(false)}
        onCreateCategory={handleAdd}
      />

      {editingCategory && (
        <CategoryCreationModal
          visible={!!editingCategory}
          onClose={() => setEditingCategory(null)}
          onCreateCategory={handleEdit}
          initialData={{
            name: editingCategory.name,
            type: editingCategory.type,
            color: editingCategory.color,
            icon: editingCategory.icon,
          }}
          title={`Edit "${editingCategory.name}"`}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 12,
  },
  filterPill: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
  },
  viewToggle: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  categoryCard: {
    width: CARD_WIDTH,
    margin: CARD_MARGIN,
    padding: 20,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  addCard: {
    width: CARD_WIDTH,
    margin: CARD_MARGIN,
    padding: 20,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderStyle: "dashed",
  },
  iconBox: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 12,
  },
  listAddRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    gap: 12,
  },
  listIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
});

export default CategoriesScreen;

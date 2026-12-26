import { styles } from "../components/BudgetScreens.styles";
import { useBudgetDetailsScreen } from "../hooks/useBudgetDetailsScreen";

import React from "react";
import { View, Text, FlatList, TouchableOpacity, StatusBar } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Ionicons } from "@expo/vector-icons";
import { AmbientGlowBackground, Card, useTabBarHeight, IconChip, Screen } from "../../../shared/ui";

import { formatCurrency, formatRelativeTime } from "../../../shared/utils";
import { Transaction } from "../../../shared/types";

export const BudgetDetailsScreen: React.FC = () => {
  const { navigation, budgetId, budget, categoriesMap, periodRange, budgetTransactions, spent, remaining, progressPercentage, isOver, daysLeft, safeDaily, category, handleDelete } = useBudgetDetailsScreen();
  const { colors, glass, glow, typography, spacing, isDark } = useAppTheme();
  const tabBarHeight = useTabBarHeight();
  const insets = useSafeAreaInsets();

  if (!budget) {
    return (
      <Screen>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24 }}>
          <Text style={[typography.h3, { color: colors.onBackground }]}>Budget not found</Text>
          <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginTop: 16 }}>
            <Text style={[typography.bodyMedium, { color: colors.primary }]}>Go Back</Text>
          </TouchableOpacity>
        </View>
      </Screen>
    );
  }

  const renderTransactionItem = ({ item: tx }: { item: Transaction; }) => {
    const cat = tx.categoryId ? categoriesMap[tx.categoryId] : null;
    return (
      <Card
        variant="glass"
        padding="none"
        borderRadius={18}
        style={{ marginBottom: 10 }}
        contentStyle={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12 }}
        onPress={() => (navigation as any).navigate("AddTransaction", { editTransaction: tx })}
      >
        <IconChip
          icon={(cat?.icon as any) || "pricetag-outline"}
          color={cat?.color || colors.primary}
          shape="rounded-square"
          size={40}
        />
        <View style={{ flex: 1, marginLeft: 12 }}>
          <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "600" }]} numberOfLines={1}>
            {tx.description || cat?.name || "Expense"}
          </Text>
          <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
            {cat?.name || "Uncategorized"} • {formatRelativeTime(tx.date)}
          </Text>
        </View>
        <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
          -{formatCurrency(tx.amount)}
        </Text>
      </Card>
    );
  };

  return (
    <View style={[styles.safeArea, { backgroundColor: colors.background }]}>
      <AmbientGlowBackground variant="subtle" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />
      <View style={{ flex: 1, paddingTop: insets.top }}>
        <View style={styles.detailsHeader}>
          <IconChip
            variant="glass"
            shape="circle"
            size={40}
            iconName="chevron-back"
            iconSize={20}
            accessibilityLabel="Go back"
            onPress={() => navigation.goBack()}
          />
          <Text style={[typography.h2, { color: colors.onBackground, flex: 1, textAlign: "center" }]} numberOfLines={1}>
            {budget.name}
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <IconChip
              variant="glass"
              shape="circle"
              size={40}
              iconName="create-outline"
              iconSize={19}
              accessibilityLabel="Edit budget"
              onPress={() => navigation.navigate("BudgetForm", { budgetId: budget.id })}
            />
            <IconChip
              variant="glass"
              shape="circle"
              size={40}
              iconName="trash-outline"
              iconSize={19}
              iconColor={glass.negativeText}
              accessibilityLabel="Delete budget"
              onPress={handleDelete}
            />
          </View>
        </View>

        <FlatList
          data={budgetTransactions}
          keyExtractor={(item) => item.id}
          renderItem={renderTransactionItem}
          contentContainerStyle={[styles.container, { paddingBottom: tabBarHeight + 100 }]}
          ListHeaderComponent={
            <View style={{ marginBottom: spacing.lg }}>
              <Card variant="glass" padding="large" borderRadius={24}>
                <View style={styles.heroRow}>
                  <View>
                    <Text style={[typography.label, { color: colors.onSurfaceVariant, textTransform: "uppercase" }]}>
                      Spent This Period
                    </Text>
                    <Text style={[typography.h1, { color: colors.onSurface, fontSize: 32, marginTop: 4 }]}>
                      {formatCurrency(spent)}
                    </Text>
                    <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
                      of {formatCurrency(budget.amount)} limit {category ? `• ${category.name}` : ""}
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={[typography.label, { color: colors.onSurfaceVariant, textTransform: "uppercase" }]}>
                      {isOver ? "Over Limit" : "Safe Daily"}
                    </Text>
                    <Text style={[typography.h2, { color: isOver ? glass.negativeText : glass.positiveText, fontSize: 20, marginTop: 4 }]}>
                      {isOver ? formatCurrency(Math.abs(remaining)) : `${formatCurrency(safeDaily)}/d`}
                    </Text>
                    <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
                      {daysLeft} days left
                    </Text>
                  </View>
                </View>

                <View style={[styles.progressBarContainer, { backgroundColor: glass.inset, marginVertical: 16 }]}>
                  <View
                    style={[
                      styles.progressBarFill,
                      {
                        backgroundColor: isOver ? glass.negativeText : glow.accentVibrant,
                        width: `${Math.min(100, Math.max(0, progressPercentage))}%`,
                      },
                    ]}
                  />
                </View>

                <View style={styles.heroRow}>
                  <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
                    {isOver ? `${formatCurrency(Math.abs(remaining))} over budget` : `${formatCurrency(remaining)} remaining`}
                  </Text>
                  <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
                    {progressPercentage.toFixed(0)}% used
                  </Text>
                </View>
              </Card>

              <Text style={[typography.h3, { color: colors.onBackground, marginTop: 24, marginBottom: 8 }]}>
                Transactions ({budgetTransactions.length})
              </Text>
            </View>
          }
          ListEmptyComponent={
            <View style={{ alignItems: "center", paddingVertical: 40 }}>
              <Ionicons name="receipt-outline" size={40} color={colors.onSurfaceVariant} />
              <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant, marginTop: 12 }]}>
                No expenses recorded for this budget yet.
              </Text>
            </View>
          }
        />
      </View>
    </View>
  );
};

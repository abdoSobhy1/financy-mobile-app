import { TransactionListToolbar } from "../components/TransactionListToolbar";
import { TransactionRowItem } from "../components/TransactionRowItem";
import { createStyles } from "../components/TransactionListSection.styles";
import {
  TransactionDaySection,
  TransactionRowModel,
  useTransactionListScreen,
} from "../hooks/useTransactionListScreen";

import React, { useCallback, useMemo } from "react";
import {
  View,
  Text,
  SectionList,
  TouchableOpacity,
  RefreshControl,
  StatusBar,
  Platform,
  UIManager,
  ActivityIndicator,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, useTabBarHeight } from "../../../shared/ui";
import { AppHeader } from "../../../shared/ui/AppHeader";
import { formatCurrency } from "../../../shared/utils";
import { CustomDateRangeModal, TransactionFilterModal } from "../components";

export const TransactionListScreen: React.FC = () => {
  const {
    navigation,
    handleRowPress,
    loading,
    loadingMore,
    hasMore,
    handleLoadMore,
    categories,
    refreshing,
    searchQuery,
    setSearchQuery,
    timeFilter,
    setTimeFilter,
    typeFilter,
    setTypeFilter,
    selectedCategoryIds,
    selectedBudgetIds,
    selectedWalletIds,
    isSelectionMode,
    selectedTxIds,
    isDeletingBulk,
    showFilterModal,
    setShowFilterModal,
    tempTimeFilter,
    setTempTimeFilter,
    tempTypeFilter,
    setTempTypeFilter,
    tempCategoryIds,
    tempBudgetIds,
    tempWalletIds,
    showCustomDateModal,
    setShowCustomDateModal,
    setCustomStartDate,
    setCustomEndDate,
    tempCustomStartDate,
    setTempCustomStartDate,
    tempCustomEndDate,
    setTempCustomEndDate,
    wallets,
    walletsMap,
    handleRefresh,
    openFilterModal,
    applyModalFilters,
    resetModalFilters,
    toggleCategorySelection,
    toggleBudgetSelection,
    toggleWalletSelection,
    filteredTransactions,
    handleSelectAll,
    handleLongPressTx,
    exitSelectionMode,
    handleMassDelete,
    groupedTransactions,
    totalAmount,
  } = useTransactionListScreen();
  const { colors, glow, isDark } = useAppTheme();
  const tabBarHeight = useTabBarHeight();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const surfaceBg = colors.surface;
  const borderColor = colors.outlineVariant;

  const keyExtractor = useCallback((item: TransactionRowModel) => item.tx.id, []);

  const renderSectionHeader = useCallback(
    ({ section }: { section: TransactionDaySection }) => (
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionHeaderTitle}>{section.title}</Text>
        <Text
          style={[
            styles.sectionHeaderTotal,
            section.dailyTotal > 0 && { color: colors.tertiary },
          ]}>
          {section.dailyTotal >= 0 ? "+" : "-"}
          {formatCurrency(Math.abs(section.dailyTotal))}
        </Text>
      </View>
    ),
    [styles, colors.tertiary],
  );

  const renderItem = useCallback(
    ({ item }: { item: TransactionRowModel }) => {
      const { tx, timeLabel, isAdjustment, isSecret } = item;
      const cat = tx.categoryId ? categories[tx.categoryId] || null : null;
      const fromWallet = tx.accountId ? walletsMap[tx.accountId] || null : null;
      const toWallet = tx.toAccountId ? walletsMap[tx.toAccountId] || null : null;

      return (
        <TransactionRowItem
          tx={tx}
          cat={cat}
          fromWallet={fromWallet}
          toWallet={toWallet}
          timeLabel={timeLabel}
          isSecret={isSecret}
          isAdjustment={isAdjustment}
          isSelected={selectedTxIds.has(tx.id)}
          isSelectionMode={isSelectionMode}
          onPressItem={handleRowPress}
          onLongPressItem={handleLongPressTx}
          surfaceBg={surfaceBg}
          borderColor={borderColor}
          accentVibrant={glow.accentVibrant}
          accentGlowSoft={glow.accentGlowSoft}
          onAccentVibrant={glow.onAccentVibrant}
          onSurfaceVariant={colors.onSurfaceVariant}
          primaryColor={colors.primary}
          iconBadgeStyle={styles.iconBadge}
        />
      );
    },
    [
      categories,
      walletsMap,
      selectedTxIds,
      isSelectionMode,
      handleRowPress,
      handleLongPressTx,
      surfaceBg,
      borderColor,
      glow.accentVibrant,
      glow.accentGlowSoft,
      glow.onAccentVibrant,
      colors.onSurfaceVariant,
      colors.primary,
      styles.iconBadge,
    ],
  );

  const listHeader = useMemo(
    () => (
      <TransactionListToolbar
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        openFilterModal={openFilterModal}
        selectedCategoryIds={selectedCategoryIds}
        selectedBudgetIds={selectedBudgetIds}
        selectedWalletIds={selectedWalletIds}
        typeFilter={typeFilter}
        isSelectionMode={isSelectionMode}
        handleSelectAll={handleSelectAll}
        selectedTxIds={selectedTxIds}
        filteredTransactions={filteredTransactions}
        handleMassDelete={handleMassDelete}
        isDeletingBulk={isDeletingBulk}
        setTypeFilter={setTypeFilter}
        timeFilter={timeFilter}
        setTimeFilter={setTimeFilter}
        totalAmount={totalAmount}
      />
    ),
    [
      searchQuery,
      setSearchQuery,
      openFilterModal,
      selectedCategoryIds,
      selectedBudgetIds,
      selectedWalletIds,
      typeFilter,
      isSelectionMode,
      handleSelectAll,
      selectedTxIds,
      filteredTransactions,
      handleMassDelete,
      isDeletingBulk,
      setTypeFilter,
      timeFilter,
      setTimeFilter,
      totalAmount,
    ],
  );

  const listFooter = useMemo(() => {
    if (!loadingMore && !hasMore) return null;
    if (loadingMore) {
      return (
        <View style={{ paddingVertical: 16, alignItems: "center" }}>
          <ActivityIndicator size="small" color={colors.primary} />
        </View>
      );
    }
    return null;
  }, [loadingMore, hasMore, colors.primary]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="subtle" />
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />

      <View style={{ flex: 1, paddingTop: insets.top }}>
        {isSelectionMode ? (
          <AppHeader
            title={`${selectedTxIds.size} Selected`}
            showSettings={false}
            rightAction={
              <TouchableOpacity
                onPress={exitSelectionMode}
                style={{ paddingHorizontal: 12, paddingVertical: 6 }}
                activeOpacity={0.7}>
                <Text style={{ color: colors.primary, fontWeight: "700", fontSize: 16 }}>
                  Done
                </Text>
              </TouchableOpacity>
            }
          />
        ) : (
          <AppHeader title="Transactions" />
        )}

        <SectionList<TransactionRowModel, TransactionDaySection>
          sections={groupedTransactions}
          keyExtractor={keyExtractor}
          renderSectionHeader={renderSectionHeader}
          renderItem={renderItem}
          maxToRenderPerBatch={12}
          updateCellsBatchingPeriod={40}
          windowSize={7}
          initialNumToRender={12}
          removeClippedSubviews={Platform.OS === "android"}
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.4}
          ListHeaderComponent={listHeader}
          ListFooterComponent={listFooter}
          contentContainerStyle={{ paddingBottom: tabBarHeight + 20 }}
          showsVerticalScrollIndicator={false}
          stickySectionHeadersEnabled={false}
          ListEmptyComponent={
            !loading ? (
              <View style={styles.emptyContainer}>
                <Text style={styles.emptyTitle}>No transactions yet</Text>
                <Text style={styles.emptySubtitle}>
                  Add your first transaction to see your overview
                </Text>
                <TouchableOpacity
                  style={styles.emptyAddBtn}
                  onPress={() => navigation.navigate("AddTransaction" as any)}
                  activeOpacity={0.8}>
                  <Ionicons name="add" size={20} color={colors.onPrimaryContainer} />
                  <Text style={styles.emptyAddText}>Add Transaction</Text>
                </TouchableOpacity>
              </View>
            ) : null
          }
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={colors.primary}
            />
          }
        />
      </View>

      <TransactionFilterModal
        visible={showFilterModal}
        filterType={tempTypeFilter}
        filterPeriod={tempTimeFilter}
        selectedCategoryIds={tempCategoryIds}
        selectedBudgetIds={tempBudgetIds}
        selectedWalletIds={tempWalletIds}
        wallets={wallets}
        onFilterTypeChange={(t) => setTempTypeFilter(t as any)}
        onFilterPeriodChange={(p) => setTempTimeFilter(p as any)}
        onCategoryToggle={toggleCategorySelection}
        onBudgetToggle={toggleBudgetSelection}
        onWalletToggle={toggleWalletSelection}
        onOpenCustomDate={() => setShowCustomDateModal(true)}
        onReset={resetModalFilters}
        onApply={applyModalFilters}
        onClose={() => setShowFilterModal(false)}
      />

      <CustomDateRangeModal
        visible={showCustomDateModal}
        startDate={tempCustomStartDate}
        endDate={tempCustomEndDate}
        onStartDateChange={setTempCustomStartDate}
        onEndDateChange={setTempCustomEndDate}
        onApply={() => {
          setCustomStartDate(tempCustomStartDate);
          setCustomEndDate(tempCustomEndDate);
          setShowCustomDateModal(false);
        }}
        onClose={() => setShowCustomDateModal(false)}
      />
    </View>
  );
};

export default TransactionListScreen;

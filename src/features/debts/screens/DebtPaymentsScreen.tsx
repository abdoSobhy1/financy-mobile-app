import { styles } from "./DebtPaymentsScreen.styles";
import { useDebtPaymentsScreen } from "../hooks/useDebtPaymentsScreen";
import React from "react";
import { View, Text, FlatList, TouchableOpacity, StatusBar, ActivityIndicator, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";

import { Ionicons } from "@expo/vector-icons";

import { AmbientGlowBackground, Card, FloatingActionButton, IconChip } from "../../../shared/ui";
import { DebtPaymentCard } from "../components";

import { DebtPayment } from "../../../shared/types";
import { formatCurrency, formatDate } from "../../../shared/utils";

const DebtPaymentsScreen: React.FC = () => {
  const {
    navigation,
    debtName,
    payments,
    loading,
    refreshing,
    handleRefresh,
    navigateToAddPayment,
    handleDeletePayment,
    handleEditPayment,
    totalPaid,
    totalPrincipal,
    totalInterest,
    avgPayment,
    latestPaymentDate,
    isPaidOff
  } = useDebtPaymentsScreen();
  const { colors, glass, typography, spacing, radius, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();

  // ── Payment renderer ───────────────────────────────────────
  const renderPayment = ({ item }: { item: DebtPayment; }) => (
    <DebtPaymentCard
      payment={item}
      onEdit={handleEditPayment}
      onDelete={handleDeletePayment}
    />
  );

  // ── Header ─────────────────────────────────────────────────
  const renderHeader = () => (
    <View style={styles.headerContainer}>
      {/* Navigation bar */}
      <View style={styles.navBar}>
        <IconChip
          variant="glass"
          shape="circle"
          size={40}
          iconName="chevron-back"
          iconSize={20}
          accessibilityLabel="Go back"
          onPress={() => navigation.goBack()}
        />
        <View style={styles.navContent}>
          <Text accessibilityRole="header" style={[styles.navTitle, { color: colors.onBackground }]} numberOfLines={1}>
            {debtName}
          </Text>
          <Text style={[styles.navSubtitle, { color: colors.onSurfaceVariant }]}>Payment history</Text>
        </View>
        <View style={styles.placeholder} />
      </View>

      {/* Hero summary card */}
      {payments.length > 0 && (
        <Card variant="glass" padding="large" borderRadius={24} style={{ marginBottom: 16 }}>
          {/* Total paid */}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={[styles.heroLabel, { color: colors.onSurfaceVariant }]}>Total paid</Text>
            {isPaidOff && (
              <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: glass.positiveBg, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, gap: 4 }}>
                <Ionicons name="checkmark-circle" size={14} color={glass.positiveText} />
                <Text style={{ fontSize: 11, fontWeight: "700", color: glass.positiveText }}>Paid off</Text>
              </View>
            )}
          </View>
          <Text style={[styles.heroValue, { color: colors.onBackground }]}>{formatCurrency(totalPaid)}</Text>
          {latestPaymentDate && (
            <Text style={[styles.heroSubtext, { color: colors.onSurfaceVariant }]}>
              Last payment: {formatDate(latestPaymentDate)}
            </Text>
          )}

          {/* Mini stats row */}
          <View style={[styles.statsRow, { backgroundColor: glass.inset, borderColor: glass.border, borderWidth: 1 }]}>
            <View style={styles.statItem}>
              <Text style={[styles.statLabel, { color: colors.onSurfaceVariant }]}>Principal</Text>
              <Text style={[styles.statValue, { color: colors.onBackground }]}>
                {formatCurrency(totalPrincipal)}
              </Text>
            </View>
            <View style={[styles.statDivider, { backgroundColor: glass.border }]} />
            <View style={styles.statItem}>
              <Text style={[styles.statLabel, { color: colors.onSurfaceVariant }]}>Interest</Text>
              <Text style={[styles.statValue, { color: colors.onBackground }]}>
                {formatCurrency(totalInterest)}
              </Text>
            </View>
          </View>
        </Card>
      )}

      {/* Quick stats below hero */}
      {/* Quick stats below hero */}
      {payments.length > 0 && (
        <View style={styles.quickStatsRow}>
          <View style={[styles.quickStatCard, { backgroundColor: colors.surfaceVariant, borderColor: colors.outlineVariant }]}>
            <Ionicons name="receipt" size={16} color={colors.primary} />
            <Text style={[styles.quickStatValue, { color: colors.onSurface }]}>{payments.length}</Text>
            <Text style={[styles.quickStatLabel, { color: colors.onSurfaceVariant }]}>Payments</Text>
          </View>
          <View style={[styles.quickStatCard, { backgroundColor: colors.surfaceVariant, borderColor: colors.outlineVariant }]}>
            <Ionicons name="trending-up" size={16} color={colors.tertiary} />
            <Text style={[styles.quickStatValue, { color: colors.onSurface }]}>
              {formatCurrency(avgPayment)}
            </Text>
            <Text style={[styles.quickStatLabel, { color: colors.onSurfaceVariant }]}>Avg. Payment</Text>
          </View>
        </View>
      )}

      {/* Section label */}
      {payments.length > 0 && (
        <Text style={[styles.sectionLabel, { color: colors.primary }]}>All Payments</Text>
      )}
    </View>
  );

  // ── Empty State ────────────────────────────────────────────
  const renderEmptyState = () => (
    <View style={styles.emptyState}>
      <View style={[styles.emptyIconCircle, { backgroundColor: colors.primaryContainer }]}>
        <Ionicons name={isPaidOff ? "checkmark-circle-outline" : "receipt-outline"} size={40} color={colors.primary} />
      </View>
      <Text style={[styles.emptyTitle, { color: colors.onBackground }]}>
        {isPaidOff ? "Debt Paid Off" : "No Payments Yet"}
      </Text>
      <Text style={[styles.emptySubtitle, { color: colors.onSurfaceVariant }]}>
        {isPaidOff
          ? "This debt has been fully paid off."
          : "Start making payments to track your progress on this debt."}
      </Text>
      {!isPaidOff && (
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={navigateToAddPayment}>
          <View style={[styles.emptyButton, { backgroundColor: colors.primary }]}>
            <Ionicons name="add-circle" size={18} color={colors.onPrimary} />
            <Text style={[styles.emptyButtonText, { color: colors.onPrimary }]}>Record a Payment</Text>
          </View>
        </TouchableOpacity>
      )}
    </View>
  );

  return (
    <View style={[styles.safeArea, { backgroundColor: colors.background }]}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />

      <View style={{ flex: 1, paddingTop: insets.top }}>
        {loading && payments.length === 0 ? (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            data={payments}
            renderItem={renderPayment}
            keyExtractor={(item) => item.id}
            ListHeaderComponent={renderHeader}
            ListEmptyComponent={renderEmptyState}
            contentContainerStyle={styles.listContainer}
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor={colors.primary}
              />
            }
          />
        )}
      </View>

      {!isPaidOff && (
        <FloatingActionButton
          icon="add"
          accessibilityLabel="Record payment"
          onPress={navigateToAddPayment}
          style={{ position: "absolute", bottom: 30, right: 20 }}
        />
      )}
    </View>
  );
};

export default DebtPaymentsScreen;

import React, { useMemo } from "react";
import { View, Text, ScrollView, StatusBar, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeOutRight,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { DashboardBalanceCards } from "../components/DashboardBalanceCards";
import { DashboardCaptureInboxSection } from "../components/DashboardCaptureInboxSection";
import { DashboardWalletsSection } from "../components/DashboardWalletsSection";
import { DashboardQuickAddSection } from "../components/DashboardQuickAddSection";
import { DashboardRecentTransactions } from "../components/DashboardRecentTransactions";
import { styles } from "../components/DashboardSections.styles";
import { useDashboardScreen } from "../hooks/useDashboardScreen";
import type { OverspentBudgetAlert } from "../model/dashboardMetrics";

import { formatCurrency } from "../../../shared/utils";
import { triggerHaptic } from "../../../shared/utils/haptics";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import {
  AmbientGlowBackground,
  AnimatedPressable,
  IconChip,
  useTabBarHeight,
} from "../../../shared/ui";
import { AppHeader } from "../../../shared/ui/AppHeader";
import { WalletEditorModal } from "../../wallets/components/WalletEditorModal";
import { TransferModal } from "../../wallets/components/TransferModal";
import { ReceiptScanModal } from "../../receipts/components/ReceiptScanModal";

interface SwipeableAlertCardProps {
  alert: OverspentBudgetAlert;
  totalCount: number;
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
}

const SwipeableAlertCard: React.FC<SwipeableAlertCardProps> = ({
  alert,
  totalCount,
  onDismiss,
  onDismissAll,
}) => {
  const { colors, typography, radius, spacing, fonts } = useAppTheme();
  const translateX = useSharedValue(0);

  const dismissWithHaptic = (id: string) => {
    triggerHaptic("tick");
    onDismiss(id);
  };

  const panGesture = Gesture.Pan()
    .activeOffsetX([-12, 12])
    .onUpdate((e) => {
      translateX.value = e.translationX;
    })
    .onEnd((e) => {
      if (Math.abs(e.translationX) > 95 || Math.abs(e.velocityX) > 650) {
        const dir = e.translationX >= 0 ? 1 : -1;
        translateX.value = withTiming(dir * 380, { duration: 180 }, () => {
          runOnJS(dismissWithHaptic)(alert.id);
        });
      } else {
        translateX.value = withTiming(0, {
          duration: 180,
          easing: Easing.out(Easing.cubic),
        });
      }
    });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { rotateZ: `${(translateX.value / 320) * 4}deg` },
    ],
  }));

  return (
    <GestureDetector gesture={panGesture}>
      <Animated.View
        exiting={FadeOutRight.duration(180)}
        style={[
          styles.alertBanner,
          stackStyles.frontCard,
          {
            backgroundColor: colors.errorContainer,
            borderRadius: radius.lg,
            padding: spacing.md,
          },
          animatedStyle,
        ]}>
        <View style={[styles.alertIconWrap, { marginRight: spacing.md }]}>
          <Ionicons name="warning" size={22} color={colors.error} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={stackStyles.titleRow}>
            <Text
              style={[
                typography.label,
                {
                  fontFamily: fonts.bold,
                  color: colors.onErrorContainer,
                  flexShrink: 1,
                },
              ]}
              numberOfLines={1}>
              {alert.name} Overspent
            </Text>
            {totalCount > 1 && (
              <View
                style={[
                  stackStyles.countPill,
                  { backgroundColor: "rgba(255,255,255,0.22)" },
                ]}>
                <Text
                  style={{
                    fontSize: 11,
                    fontFamily: fonts.bold,
                    color: colors.onErrorContainer,
                  }}>
                  1 / {totalCount}
                </Text>
              </View>
            )}
          </View>
          <Text
            style={[
              typography.bodySmall,
              { color: colors.onErrorContainer, opacity: 0.9, marginTop: 2 },
            ]}
            numberOfLines={1}>
            Exceeded by {formatCurrency(alert.excess)}
          </Text>
          {totalCount > 1 && (
            <View style={stackStyles.metaRow}>
              <Text
                style={{
                  fontSize: 11,
                  fontFamily: fonts.medium,
                  color: colors.onErrorContainer,
                  opacity: 0.72,
                }}>
                Swipe to dismiss
              </Text>
              <AnimatedPressable
                scaleTo={0.96}
                haptic="tick"
                accessibilityRole="button"
                accessibilityLabel={`Clear all ${totalCount} budget alerts`}
                onPress={onDismissAll}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Text
                  style={{
                    fontSize: 11,
                    fontFamily: fonts.bold,
                    color: colors.onErrorContainer,
                    textDecorationLine: "underline",
                  }}>
                  Clear all ({totalCount})
                </Text>
              </AnimatedPressable>
            </View>
          )}
        </View>
        <AnimatedPressable
          scaleTo={0.95}
          haptic="tick"
          accessibilityRole="button"
          accessibilityLabel={`Dismiss ${alert.name} alert`}
          onPress={() => onDismiss(alert.id)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          style={{ padding: 6 }}>
          <Ionicons name="close" size={20} color={colors.onErrorContainer} />
        </AnimatedPressable>
      </Animated.View>
    </GestureDetector>
  );
};

export const DashboardScreen: React.FC = () => {
  const {
    handleTransferSuccess,
    navigation,
    handleTransactionPress,
    categoriesMap,
    totalIncome,
    totalExpenses,
    budgetedExpenses,
    balance,
    balanceChangePct,
    totalBudget,
    daysLeftInPeriod,
    balanceHistory,
    quickAddSlots,
    recentTransactions,
    overspentBudgets,
    dismissedAlertIds,
    alertsHydrated,
    hideBalances,
    activeCardIndex,
    setActiveCardIndex,
    wallets,
    visibleWallets,
    walletBalances,
    showTransferModal,
    setShowTransferModal,
    showAddWalletModal,
    setShowAddWalletModal,
    showScanModal,
    setShowScanModal,
    pendingProposals,
    dailyInsight,
    handleApproveProposal,
    handleReviewProposal,
    handleDismissProposal,
    handleDismissDailyInsight,
    fromWalletId,
    toWalletId,
    toggleHideBalances,
    maskCurrency,
    handleDismissAlert,
    handleDismissAllAlerts,
    handleScanComplete,
    handleQuickAddPress,
    handleMorePress,
    openAddWalletModal,
    handleCreateWalletSubmit,
    handleOpenTransferModal,
    handleOpenLiveVoice,
    isLiveVoiceActive,
    showAiChat,
    handleOpenAiChat,
    SCREEN_WIDTH,
  } = useDashboardScreen();
  const insets = useSafeAreaInsets();
  const { colors, glass, glow, spacing, radius, fonts, isDark } = useAppTheme();
  const tabBarHeight = useTabBarHeight();

  const visibleAlerts = useMemo(
    () =>
      alertsHydrated
        ? overspentBudgets.filter((ob) => !dismissedAlertIds.includes(ob.id))
        : [],
    [alertsHydrated, overspentBudgets, dismissedAlertIds],
  );

  const peekCount = Math.min(2, Math.max(0, visibleAlerts.length - 1));

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <AmbientGlowBackground variant="hero" />
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />

      <View style={{ flex: 1, paddingTop: insets.top }}>
        <AppHeader
          title="Dashboard"
          rightAction={
            <IconChip
              variant="glass"
              shape="circle"
              size={40}
              iconName="settings-outline"
              iconSize={19}
              accessibilityLabel="Open settings"
              onPress={() => navigation.navigate("Settings")}
            />
          }
        />

        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: spacing.xs,
            paddingBottom: tabBarHeight + 12,
          }}>
          {/* Stacked Once-Per-Day Overspending Alert Deck */}
          {visibleAlerts.length > 0 && (
            <View
              style={{
                paddingHorizontal: spacing.lg,
                marginBottom: spacing.md + peekCount * 8,
              }}>
              <View style={stackStyles.deckContainer}>
                {/* Peeking background cards underneath the front alert */}
                {peekCount >= 2 && (
                  <View
                    pointerEvents="none"
                    style={[
                      stackStyles.peekCard,
                      {
                        backgroundColor: glass.negativeBg,
                        borderRadius: radius.lg,
                        bottom: -14,
                        left: 16,
                        right: 16,
                        opacity: 0.45,
                      },
                    ]}
                  />
                )}
                {peekCount >= 1 && (
                  <View
                    pointerEvents="none"
                    style={[
                      stackStyles.peekCard,
                      {
                        backgroundColor: glass.negativeBg,
                        borderRadius: radius.lg,
                        bottom: -7,
                        left: 8,
                        right: 8,
                        opacity: 0.72,
                      },
                    ]}
                  />
                )}

                {/* Active Top Swipeable Card */}
                <SwipeableAlertCard
                  key={visibleAlerts[0].id}
                  alert={visibleAlerts[0]}
                  totalCount={visibleAlerts.length}
                  onDismiss={handleDismissAlert}
                  onDismissAll={handleDismissAllAlerts}
                />
              </View>
            </View>
          )}

          {/* Dashboard Summary Cards - Horizontal Scroll */}
          <DashboardBalanceCards
            SCREEN_WIDTH={SCREEN_WIDTH}
            activeCardIndex={activeCardIndex}
            setActiveCardIndex={setActiveCardIndex}
            balanceHistory={balanceHistory}
            toggleHideBalances={toggleHideBalances}
            hideBalances={hideBalances}
            maskCurrency={maskCurrency}
            balance={balance}
            balanceChangePct={balanceChangePct}
            totalIncome={totalIncome}
            totalExpenses={totalExpenses}
            budgetedExpenses={budgetedExpenses}
            totalBudget={totalBudget}
            daysLeftInPeriod={daysLeftInPeriod}
            navigation={navigation}
          />

          {/* Carousel Pagination Dots */}
          <View style={[styles.paginationRow, { marginBottom: spacing.lg }]}>
            <View
              style={[
                styles.paginationDot,
                {
                  width: activeCardIndex === 0 ? 18 : 6,
                  backgroundColor:
                    activeCardIndex === 0
                      ? glow.accentVibrant
                      : glass.borderHighlight,
                },
              ]}
            />
            <View
              style={[
                styles.paginationDot,
                {
                  width: activeCardIndex === 1 ? 18 : 6,
                  backgroundColor:
                    activeCardIndex === 1
                      ? glow.accentVibrant
                      : glass.borderHighlight,
                },
              ]}
            />
          </View>

          {/* Daily Proactive Insight (C3) & Pending Capture Review Inbox (C1) */}
          <DashboardCaptureInboxSection
            pendingProposals={pendingProposals}
            dailyInsight={dailyInsight}
            categoriesMap={categoriesMap}
            onApproveProposal={handleApproveProposal}
            onReviewProposal={handleReviewProposal}
            onDismissProposal={handleDismissProposal}
            onDismissInsight={handleDismissDailyInsight}
          />

          {/* Quick Actions & Quick Add Row */}
          <DashboardQuickAddSection
            quickAddSlots={quickAddSlots}
            handleQuickAddPress={handleQuickAddPress}
            handleOpenAiChat={handleOpenAiChat}
            handleOpenLiveVoice={handleOpenLiveVoice}
            isLiveVoiceActive={isLiveVoiceActive}
            navigation={navigation}
            setShowScanModal={setShowScanModal}
          />

          {/* Wallets & Accounts Strip */}
          <DashboardWalletsSection
            navigation={navigation}
            openAddWalletModal={openAddWalletModal}
            handleOpenTransferModal={handleOpenTransferModal}
            visibleWallets={visibleWallets}
            walletBalances={walletBalances}
            maskCurrency={maskCurrency}
          />

          {/* Recent Transactions Preview */}
          <DashboardRecentTransactions
            navigation={navigation}
            recentTransactions={recentTransactions}
            categoriesMap={categoriesMap}
            wallets={wallets}
            handleTransactionPress={handleTransactionPress}
            maskCurrency={maskCurrency}
            handleMorePress={handleMorePress}
          />
        </ScrollView>
      </View>

      {/* Reusable Modals */}
      <TransferModal
        visible={showTransferModal}
        onClose={() => setShowTransferModal(false)}
        wallets={wallets}
        initialFromWalletId={fromWalletId}
        initialToWalletId={toWalletId}
        onSuccess={handleTransferSuccess}
      />

      <WalletEditorModal
        visible={showAddWalletModal}
        onClose={() => setShowAddWalletModal(false)}
        onSave={handleCreateWalletSubmit}
      />

      <ReceiptScanModal
        visible={showScanModal}
        onClose={() => setShowScanModal(false)}
        categories={categoriesMap}
        onScanComplete={handleScanComplete}
      />
    </View>
  );
};

const stackStyles = StyleSheet.create({
  brandBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  deckContainer: {
    position: "relative",
  },
  frontCard: {
    zIndex: 3,
  },
  peekCard: {
    position: "absolute",
    top: 8,
    zIndex: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  countPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6,
  },
});

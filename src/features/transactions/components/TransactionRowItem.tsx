import React, { useCallback, useEffect, useRef } from "react";
import { View, Animated, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { Category, Transaction, WalletAccount } from "../../../shared/types";
import { IconChip } from "../../../shared/ui";
import { getTransactionPresentation } from "../model/transactionPresentation";
import {
  TRANSACTION_CARD_TOKENS,
  TransactionItemCard,
} from "./TransactionItemCard";

export interface TransactionRowItemProps {
  tx: Transaction;
  cat: Category | null;
  fromWallet: WalletAccount | null;
  toWallet: WalletAccount | null;
  timeLabel: string;
  isSecret: boolean;
  isAdjustment: boolean;
  isSelected: boolean;
  isSelectionMode: boolean;
  onPressItem: (tx: Transaction) => void;
  onLongPressItem: (tx: Transaction) => void;
  surfaceBg: string;
  borderColor: string;
  accentVibrant: string;
  accentGlowSoft: string;
  onAccentVibrant: string;
  onSurfaceVariant: string;
  primaryColor: string;
  iconBadgeStyle: any;
}

/**
 * Memoized transaction row for All Transactions screen.
 * Reuses the exact same TransactionItemCard component & styling tokens as Dashboard
 * (radius, padding, colors, typography, spacing, rounded-square 42px IconChip)
 * while adding multi-select highlight & checkmark overlay when in selection mode.
 */
export const TransactionRowItem: React.FC<TransactionRowItemProps> = React.memo(
  ({
    tx,
    cat,
    fromWallet,
    toWallet,
    timeLabel,
    isSecret,
    isAdjustment,
    isSelected,
    isSelectionMode,
    onPressItem,
    onLongPressItem,
    accentVibrant,
    accentGlowSoft,
    onAccentVibrant,
  }) => {
    const selectedActive = isSelectionMode && isSelected;
    const anim = useRef(new Animated.Value(selectedActive ? 1 : 0)).current;
    const prevSelectedActiveRef = useRef(selectedActive);

    useEffect(() => {
      // Skip no-op mount animation when row is not in selection mode
      if (prevSelectedActiveRef.current === selectedActive) return;
      prevSelectedActiveRef.current = selectedActive;
      Animated.timing(anim, {
        toValue: selectedActive ? 1 : 0,
        duration: 160,
        useNativeDriver: true,
      }).start();
    }, [anim, selectedActive]);

    const handlePress = useCallback(() => {
      onPressItem(tx);
    }, [onPressItem, tx]);

    const handleLongPress = useCallback(() => {
      onLongPressItem(tx);
    }, [onLongPressItem, tx]);

    // Avoid computing getTransactionPresentation twice per row outside selection mode
    // (TransactionSummary already computes it inside TransactionItemCard).
    let selectionLeading: React.ReactNode = undefined;
    if (isSelectionMode) {
      const presentation = getTransactionPresentation(
        tx,
        cat,
        fromWallet,
        toWallet,
        timeLabel,
        isSecret,
        isAdjustment,
      );
      const iconName = (
        presentation.icon in Ionicons.glyphMap
          ? presentation.icon
          : "receipt-outline"
      ) as React.ComponentProps<typeof Ionicons>["name"];

      selectionLeading = (
        <View style={rowStyles.leadingWrap}>
          <Animated.View
            style={{
              position: "absolute",
              opacity: anim.interpolate({
                inputRange: [0, 1],
                outputRange: [1, 0],
              }),
            }}>
            <IconChip
              icon={iconName}
              color={presentation.color}
              shape={TRANSACTION_CARD_TOKENS.iconShape}
              size={TRANSACTION_CARD_TOKENS.iconSize}
            />
          </Animated.View>

          <Animated.View
            style={[
              rowStyles.selectedCheckBadge,
              {
                backgroundColor: accentVibrant,
                opacity: anim,
                transform: [
                  {
                    scale: anim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.65, 1],
                    }),
                  },
                ],
              },
            ]}
            pointerEvents={isSelected ? "auto" : "none"}>
            <Ionicons name="checkmark" size={20} color={onAccentVibrant} />
          </Animated.View>
        </View>
      );
    }

    const selectionOverlay = isSelectionMode ? (
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: accentGlowSoft,
            opacity: anim,
          },
        ]}
      />
    ) : undefined;

    return (
      <TransactionItemCard
        transaction={tx}
        category={cat}
        fromWallet={fromWallet}
        toWallet={toWallet}
        dateLabel={timeLabel}
        secret={isSecret}
        adjustment={isAdjustment}
        leading={selectionLeading}
        overlay={selectionOverlay}
        onPress={handlePress}
        onLongPress={handleLongPress}
        style={
          isSelected
            ? [
                rowStyles.cardMargin,
                {
                  borderColor: accentVibrant,
                  borderWidth: 1.5,
                },
              ]
            : rowStyles.cardMargin
        }
      />
    );
  },
);

const rowStyles = StyleSheet.create({
  cardMargin: {
    marginHorizontal: TRANSACTION_CARD_TOKENS.horizontalMargin,
    marginBottom: TRANSACTION_CARD_TOKENS.cardGap,
  },
  leadingWrap: {
    width: TRANSACTION_CARD_TOKENS.iconSize,
    height: TRANSACTION_CARD_TOKENS.iconSize,
    marginRight: TRANSACTION_CARD_TOKENS.iconMarginRight,
    justifyContent: "center",
    alignItems: "center",
  },
  selectedCheckBadge: {
    position: "absolute",
    width: TRANSACTION_CARD_TOKENS.iconSize,
    height: TRANSACTION_CARD_TOKENS.iconSize,
    borderRadius: TRANSACTION_CARD_TOKENS.iconBorderRadius,
    justifyContent: "center",
    alignItems: "center",
  },
});

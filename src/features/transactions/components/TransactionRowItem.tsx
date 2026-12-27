import { TransactionSummary } from "./TransactionSummary";
import React, { useCallback, useEffect, useRef } from "react";
import { View, TouchableOpacity, Animated, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { Category, Transaction, WalletAccount } from "../../../shared/types";
import { IconChip } from "../../../shared/ui";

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
 * Memoized single-transaction row optimized for 60 FPS scrolling:
 * - Opaque card surface + crisp border (no blur/glass views inside list rows)
 * - Precomputed `timeLabel` (no `date-fns` formatting during render)
 * - Native-driver-only animations (`useNativeDriver: true`)
 * - Stable callbacks keyed by transaction object (no per-row inline closures)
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
    surfaceBg,
    borderColor,
    accentVibrant,
    accentGlowSoft,
    onAccentVibrant,
    onSurfaceVariant,
    primaryColor,
    iconBadgeStyle,
  }) => {
    const selectedActive = isSelectionMode && isSelected;
    const anim = useRef(new Animated.Value(selectedActive ? 1 : 0)).current;

    useEffect(() => {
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

    const isTransfer = tx.type === "transfer";

    return (
      <View
        style={[
          rowStyles.card,
          {
            backgroundColor: surfaceBg,
            borderColor: isSelected ? accentVibrant : borderColor,
            borderWidth: isSelected ? 1.5 : 1,
          },
        ]}>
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
        <TouchableOpacity
          style={rowStyles.touchable}
          onPress={handlePress}
          onLongPress={handleLongPress}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={tx.description || cat?.name || "Transaction"}>
          <TransactionSummary
            transaction={tx}
            category={cat}
            fromWallet={fromWallet}
            toWallet={toWallet}
            dateLabel={timeLabel}
            secret={isSecret}
            adjustment={isAdjustment}
            leading={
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
                    icon={
                      (isTransfer
                        ? "swap-horizontal-outline"
                        : isAdjustment
                          ? "wallet-outline"
                          : cat?.icon || "receipt-outline") as React.ComponentProps<
                        typeof Ionicons
                      >["name"]
                    }
                    color={
                      isTransfer
                        ? onSurfaceVariant
                        : isAdjustment
                          ? "teal"
                          : cat?.color || primaryColor
                    }
                    size="md"
                  />
                </Animated.View>

                <Animated.View
                  style={[
                    iconBadgeStyle,
                    {
                      position: "absolute",
                      marginRight: 0,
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
                  <Ionicons name="checkmark" size={22} color={onAccentVibrant} />
                </Animated.View>
              </View>
            }
          />
        </TouchableOpacity>
      </View>
    );
  },
);

const rowStyles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 18,
    overflow: "hidden",
  },
  touchable: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 13,
    minHeight: 68,
  },
  leadingWrap: {
    width: 44,
    height: 44,
    marginRight: 14,
    justifyContent: "center",
    alignItems: "center",
  },
});

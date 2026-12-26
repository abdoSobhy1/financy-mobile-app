import { TransactionSummary } from "./TransactionSummary";
import React, { useEffect, useRef } from "react";
import { View, TouchableOpacity, Animated } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { Transaction } from "../../../shared/types";
import { isSecretTransaction } from "../../wallets/model/walletVisibility";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card, IconChip } from "../../../shared/ui";

import { format } from "date-fns";

export const AnimatedTouchable = Animated.createAnimatedComponent(TouchableOpacity);
export interface TransactionRowItemProps {
  tx: Transaction;
  cat: any;
  walletsMap: Record<string, any>;
  secretWalletIds: Set<string>;
  isAdjustment: boolean;
  isFirst: boolean;
  isLast: boolean;
  isOnlyOne: boolean;
  isSelected: boolean;
  isSelectionMode: boolean;
  onPress: () => void;
  onLongPress: () => void;
  colors: any;
  styles: any;
}
export const TransactionRowItem: React.FC<TransactionRowItemProps> = React.memo(
  ({
    tx,
    cat,
    walletsMap,
    secretWalletIds,
    isAdjustment,
    isSelected,
    isSelectionMode,
    onPress,
    onLongPress,
    colors,
    styles,
  }) => {
    const { glow } = useAppTheme();
    const anim = useRef(
      new Animated.Value(isSelectionMode && isSelected ? 1 : 0),
    ).current;

    useEffect(() => {
      Animated.timing(anim, {
        toValue: isSelectionMode && isSelected ? 1 : 0,
        duration: 180,
        useNativeDriver: false,
      }).start();
    }, [isSelected, isSelectionMode]);

    const animatedBg = anim.interpolate({
      inputRange: [0, 1],
      outputRange: ["transparent", glow.accentGlowSoft],
    });

    const isTransfer = tx.type === "transfer";
    const fromWallet = tx.accountId ? walletsMap[tx.accountId] : null;
    const toWallet = tx.toAccountId ? walletsMap[tx.toAccountId] : null;

    return (
      <Card
        key={tx.id}
        variant="glass"
        padding="none"
        borderRadius={20}
        style={
          isSelected
            ? { borderColor: glow.accentVibrant, borderWidth: 1.5 }
            : undefined
        }>
        <AnimatedTouchable
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 14,
              paddingVertical: 13,
              backgroundColor: animatedBg,
            },
          ]}
          onPress={onPress}
          onLongPress={onLongPress}
          activeOpacity={0.75}>
          <TransactionSummary
            transaction={tx}
            category={cat}
            fromWallet={fromWallet}
            toWallet={toWallet}
            dateLabel={format(new Date(tx.date), "hh:mm a")}
            secret={isSecretTransaction(tx, secretWalletIds)}
            adjustment={isAdjustment}
            leading={
              <View
                style={{
                  width: 44,
                  height: 44,
                  marginRight: 14,
                  justifyContent: "center",
                  alignItems: "center",
                }}>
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
                          : cat?.icon || "receipt-outline") as React.ComponentProps<typeof Ionicons>["name"]
                    }
                    color={
                      isTransfer
                        ? colors.onSurfaceVariant
                        : isAdjustment
                          ? "teal"
                          : cat?.color || colors.primary
                    }
                    size="md"
                  />
                </Animated.View>

                <Animated.View
                  style={[
                    styles.iconBadge,
                    {
                      position: "absolute",
                      marginRight: 0,
                      backgroundColor: glow.accentVibrant,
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
                  <Ionicons name="checkmark" size={22} color={glow.onAccentVibrant} />
                </Animated.View>
              </View>
            }
          />
        </AnimatedTouchable>
      </Card>
    );
  },
);

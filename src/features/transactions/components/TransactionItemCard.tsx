import React, { type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import type { Category, Transaction, WalletAccount } from "../../../shared/types";
import { Card } from "../../../shared/ui";
import { TransactionSummary } from "./TransactionSummary";

/**
 * Single source of truth for transaction card styling shared identically
 * between Dashboard Recent Transactions and All Transactions screen.
 */
export const TRANSACTION_CARD_TOKENS = {
  variant: "glass" as const,
  padding: "none" as const,
  borderRadius: 20,
  paddingHorizontal: 14,
  paddingVertical: 13,
  cardGap: 10,
  horizontalMargin: 20,
  iconSize: 42,
  iconShape: "rounded-square" as const,
  iconBorderRadius: 12,
  iconMarginRight: 14,
} as const;

export interface TransactionItemCardProps {
  transaction: Transaction;
  category?: Category | null;
  fromWallet?: WalletAccount | null;
  toWallet?: WalletAccount | null;
  dateLabel: string;
  amountLabel?: string;
  secret?: boolean;
  adjustment?: boolean;
  leading?: ReactNode;
  overlay?: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel?: string;
}

const CARD_CONTENT_STYLE = {
  paddingHorizontal: TRANSACTION_CARD_TOKENS.paddingHorizontal,
  paddingVertical: TRANSACTION_CARD_TOKENS.paddingVertical,
} as const;

/**
 * Unified transaction card reused identically on Dashboard and All Transactions.
 */
export const TransactionItemCard: React.FC<TransactionItemCardProps> = React.memo(
  ({
    transaction,
    category,
    fromWallet,
    toWallet,
    dateLabel,
    amountLabel,
    secret,
    adjustment,
    leading,
    overlay,
    style,
    onPress,
    onLongPress,
    accessibilityLabel,
  }) => {
    return (
      <Card
        variant={TRANSACTION_CARD_TOKENS.variant}
        padding={TRANSACTION_CARD_TOKENS.padding}
        borderRadius={TRANSACTION_CARD_TOKENS.borderRadius}
        style={style}
        contentStyle={CARD_CONTENT_STYLE}
        onPress={onPress}
        onLongPress={onLongPress}
        accessibilityLabel={
          accessibilityLabel ?? transaction.description ?? category?.name ?? "Transaction"
        }>
        {overlay}
        <TransactionSummary
          transaction={transaction}
          category={category}
          fromWallet={fromWallet}
          toWallet={toWallet}
          dateLabel={dateLabel}
          amountLabel={amountLabel}
          secret={secret}
          adjustment={adjustment}
          leading={leading}
        />
      </Card>
    );
  },
);

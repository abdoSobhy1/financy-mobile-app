import { useTransferModal } from "../hooks/useTransferModal";
import React from "react";
import { View, Text, ScrollView, Keyboard } from "react-native";

import { WalletAccount } from "../../../shared/types";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, GlassChip, Input, Modal } from "../../../shared/ui";

export interface TransferModalProps {
  visible: boolean;
  onClose: () => void;
  wallets: WalletAccount[];
  initialFromWalletId?: string;
  initialToWalletId?: string;
  onSuccess?: (fromId: string, toId: string, amount: number) => Promise<void> | void;
}

export const TransferModal: React.FC<TransferModalProps> = ({
  visible,
  onClose,
  wallets,
  initialFromWalletId,
  initialToWalletId,
  onSuccess,
}) => {
  const {
    fromWalletId,
    toWalletId,
    setToWalletId,
    transferAmount,
    setTransferAmount,
    transferError,
    setTransferError,
    loading,
    amountInputRef,
    visibleWallets,
    handleFromWalletChange,
    handleTransferSubmit,
    confirmExit,
    destinationOptions,
  } = useTransferModal({ visible, onClose, wallets, initialFromWalletId, initialToWalletId, onSuccess });
  const { colors, typography, spacing, currencySymbol } = useAppTheme();

  return (
    <Modal
      visible={visible}
      onClose={() => confirmExit(onClose)}
      title="Transfer Money"
      autoHeight
      footer={
        <View
          style={{
            flexDirection: "row",
            gap: 10,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.sm,
            paddingBottom: spacing.xs,
          }}>
          <Button
            title="Cancel"
            variant="secondary"
            disabled={loading}
            onPress={() => confirmExit(onClose)}
            style={{ flex: 1 }}
          />
          <Button
            title={loading ? "Transferring..." : "Confirm Transfer"}
            variant="primary"
            loading={loading}
            disabled={loading}
            onPress={handleTransferSubmit}
            style={{ flex: 1.5 }}
          />
        </View>
      }>
      {/* From account */}
      <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
        From account
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
        style={{ marginBottom: spacing.md }}>
        {visibleWallets.map((w) => (
          <GlassChip
            key={`from_${w.id}`}
            label={w.name}
            icon={w.icon || "wallet-outline"}
            selected={w.id === fromWalletId}
            onPress={() => handleFromWalletChange(w.id)}
          />
        ))}
      </ScrollView>

      {/* To account */}
      <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
        To account
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
        style={{ marginBottom: spacing.md }}>
        {destinationOptions.map((w) => (
          <GlassChip
            key={`to_${w.id}`}
            label={w.name}
            icon={w.icon || "wallet-outline"}
            selected={w.id === toWalletId}
            onPress={() => {
              setToWalletId(w.id);
              if (transferError) setTransferError("");
            }}
          />
        ))}
      </ScrollView>

      {/* Transfer amount */}
      <Input
        ref={amountInputRef}
        label={`Transfer amount (${currencySymbol.trim()})`}
        accessibilityLabel="Transfer amount"
        value={transferAmount}
        onChangeText={(text) => {
          setTransferAmount(text);
          if (transferError) setTransferError("");
        }}
        error={transferError || undefined}
        placeholder="0.00"
        keyboardType="decimal-pad"
        returnKeyType="done"
        onSubmitEditing={() => Keyboard.dismiss()}
        inputStyle={{ fontSize: 18, fontWeight: "800" }}
      />
    </Modal>
  );
};

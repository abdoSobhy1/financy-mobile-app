import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import type { WalletManagementScreenController } from "../hooks/useWalletManagementScreen";

import { View, Text, TouchableOpacity } from "react-native";

import { Ionicons } from "@expo/vector-icons";

import { Button, Modal } from "../../../shared/ui";
import { isSecretWallet } from "../model/walletVisibility";

interface MoveWalletModalProps {
  showMoveModal: WalletManagementScreenController["showMoveModal"];
  setShowMoveModal: WalletManagementScreenController["setShowMoveModal"];
  walletToMove: WalletManagementScreenController["walletToMove"];
  wallets: WalletManagementScreenController["wallets"];
  destinationWalletId: WalletManagementScreenController["destinationWalletId"];
  setDestinationWalletId: WalletManagementScreenController["setDestinationWalletId"];
  handleMoveAndDeleteWallet: WalletManagementScreenController["handleMoveAndDeleteWallet"];
}

export function MoveWalletModal({
  showMoveModal,
  setShowMoveModal,
  walletToMove,
  wallets,
  destinationWalletId,
  setDestinationWalletId,
  handleMoveAndDeleteWallet,
}: MoveWalletModalProps) {
  const { spacing, colors, glass, glow, typography, radius } = useAppTheme();

  return (
    <Modal
      visible={showMoveModal}
      onClose={() => setShowMoveModal(false)}
      title="Move Transactions"
      autoHeight
      keyboardAvoiding={false}>
      <Text
        style={[
          typography.bodyMedium,
          { color: colors.onSurfaceVariant, marginBottom: spacing.md },
        ]}>
        Select the active wallet to receive all transactions from "{walletToMove?.name}" before deleting it:
        {walletToMove && isSecretWallet(walletToMove)
          ? " This is a secret wallet, so only other secret wallets can receive its transactions."
          : ""}
      </Text>
      <View style={{ gap: 8, marginBottom: spacing.lg }}>
        {wallets
          .filter(
            (w) =>
              w.id !== walletToMove?.id &&
              !w.archived &&
              (!walletToMove || !isSecretWallet(walletToMove) || isSecretWallet(w)),
          )
          .map((w) => {
            const selected = destinationWalletId === w.id;
            return (
              <TouchableOpacity
                key={w.id}
                onPress={() => setDestinationWalletId(w.id)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 13,
                  borderRadius: radius.md,
                  overflow: "hidden",
                  borderWidth: 1,
                  borderColor: selected ? glow.accentVibrant : glass.contentBorder,
                  backgroundColor: selected
                    ? colors.primaryContainer
                    : glass.contentSurface,
                }}>
                <Text
                  style={{
                    fontWeight: "600",
                    color: selected
                      ? colors.onPrimaryContainer
                      : colors.onSurface,
                  }}>
                  {w.name}
                </Text>
                {selected && (
                  <Ionicons
                    name="checkmark-circle"
                    size={19}
                    color={glow.accentVibrant}
                  />
                )}
              </TouchableOpacity>
            );
          })}
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button
          title="Cancel"
          variant="secondary"
          onPress={() => setShowMoveModal(false)}
          style={{ flex: 1 }}
        />
        <Button
          title="Move & Delete"
          variant="danger"
          onPress={handleMoveAndDeleteWallet}
          style={{ flex: 1.3 }}
        />
      </View>
    </Modal>
  );
}

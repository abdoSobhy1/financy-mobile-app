import { getAlphaColor } from "../../../shared/utils/colors";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import type { WalletManagementScreenController } from "../hooks/useWalletManagementScreen";

import { View, Text, TouchableOpacity } from "react-native";

import { Ionicons } from "@expo/vector-icons";

import { Card } from "../../../shared/ui";

import { formatCurrency } from "../../../shared/utils";

interface WalletBalanceSummaryProps {
  wallets: WalletManagementScreenController["wallets"];
  totalNetWorth: WalletManagementScreenController["totalNetWorth"];
  handleOpenTransfer: WalletManagementScreenController["handleOpenTransfer"];
  openAddModal: WalletManagementScreenController["openAddModal"];

}
export function WalletBalanceSummary({ wallets, totalNetWorth, handleOpenTransfer, openAddModal }: WalletBalanceSummaryProps) {
  const { colors, glass, glow, spacing, typography, fonts } = useAppTheme();

  return (
    <Card
      variant="glass"
      padding="large"
      borderRadius={26}
      style={{ marginBottom: spacing.lg }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: spacing.xs,
        }}>
        <Text
          style={[
            typography.label,
            { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
          ]}>
          Total balance
        </Text>
        <View
          style={{
            backgroundColor: glass.surfaceElevated,
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: glass.border,
          }}>
          <Text
            style={{
              fontSize: 12,
              fontFamily: fonts.bold,
              color: colors.onBackground,
            }}>
            {wallets.length} accounts
          </Text>
        </View>
      </View>
      <Text
        style={[
          typography.h1,
          {
            color: colors.onBackground,
            fontSize: 34,
            fontFamily: fonts.bold,
            marginBottom: spacing.md,
          },
        ]}>
        {formatCurrency(totalNetWorth)}
      </Text>

      {/* Transfer & Add Action Buttons inside Header Card */}
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Transfer between accounts"
          onPress={() => handleOpenTransfer()}
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            backgroundColor: glow.accentVibrant,
            minHeight: 48,
            paddingVertical: 10,
            borderRadius: 16,
          }}>
          <Ionicons name="swap-horizontal" size={18} color={glow.onAccentVibrant} />
          <Text
            style={{
              color: glow.onAccentVibrant,
              fontFamily: fonts.bold,
              fontSize: 14,
            }}>
            Transfer
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Add new account"
          onPress={openAddModal}
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            backgroundColor: glass.surfaceElevated,
            borderWidth: 1,
            borderColor: glass.border,
            minHeight: 48,
            paddingVertical: 10,
            borderRadius: 16,
          }}>
          <Ionicons
            name="add-circle-outline"
            size={18}
            color={colors.onBackground}
          />
          <Text
            style={{
              color: colors.onBackground,
              fontFamily: fonts.bold,
              fontSize: 14,
            }}>
            New account
          </Text>
        </TouchableOpacity>
      </View>
    </Card>
  );
}

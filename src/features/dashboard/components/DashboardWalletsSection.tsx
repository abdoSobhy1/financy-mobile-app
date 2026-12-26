import type { DashboardScreenController } from "../hooks/useDashboardScreen";
import { View, Text, ScrollView, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
import { IconChip } from "../../../shared/ui/IconChip";

interface DashboardWalletsSectionProps {
  navigation: DashboardScreenController["navigation"];
  openAddWalletModal: DashboardScreenController["openAddWalletModal"];
  handleOpenTransferModal: DashboardScreenController["handleOpenTransferModal"];
  visibleWallets: DashboardScreenController["visibleWallets"];
  walletBalances: DashboardScreenController["walletBalances"];
  maskCurrency: DashboardScreenController["maskCurrency"];
}

export function DashboardWalletsSection({
  navigation,
  openAddWalletModal,
  visibleWallets,
  walletBalances,
  maskCurrency,
}: DashboardWalletsSectionProps) {
  const { spacing, typography, colors, glass, glow, fonts, resolveFontFamily } =
    useAppTheme();

  return (
    <View style={{ marginBottom: spacing.xl }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingHorizontal: spacing.lg,
          marginBottom: spacing.md,
        }}>
        <Text
          accessibilityRole="header"
          style={[
            typography.h3,
            {
              color: colors.onBackground,
              fontSize: 17,
              fontFamily: fonts.bold,
            },
          ]}>
          Wallets
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Manage wallets"
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 6 }}
          onPress={() =>
            (navigation as any).navigate("Settings", {
              screen: "WalletManagement",
            })
          }>
          <Text
            style={[
              typography.bodySmall,
              { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
            ]}>
            Manage
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          gap: spacing.sm,
        }}>
        {visibleWallets.map((w) => {
          const bal = walletBalances[w.id] || 0;
          return (
            <Card
              key={w.id}
              variant="glass"
              padding="none"
              borderRadius={18}
              accessibilityLabel={`${w.name} wallet`}
              onPress={() =>
                (navigation as any).navigate("Settings", {
                  screen: "WalletManagement",
                })
              }
              style={{ minWidth: 148 }}
              contentStyle={{
                paddingHorizontal: 13,
                paddingVertical: 11,
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
              }}>
              <IconChip
                iconName={(w.icon || "wallet-outline") as any}
                colorName={(w.color as any) || "blue"}
                shape="rounded-square"
                size={36}
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    typography.bodySmall,
                    {
                      fontFamily: resolveFontFamily(w.name, "medium"),
                      color: colors.onSurfaceVariant,
                    },
                  ]}
                  numberOfLines={1}>
                  {w.name}
                </Text>
                <Text
                  style={[
                    typography.label,
                    {
                      fontSize: 14,
                      fontFamily: fonts.bold,
                      color: colors.onBackground,
                      marginTop: 2,
                    },
                  ]}
                  numberOfLines={1}>
                  {maskCurrency(bal)}
                </Text>
              </View>
            </Card>
          );
        })}

        {/* Instant Add New Wallet / Account Card */}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="New account"
          onPress={openAddWalletModal}
          activeOpacity={0.75}
          style={{
            backgroundColor: glass.surface,
            borderRadius: 18,
            paddingHorizontal: 14,
            paddingVertical: 11,
            minWidth: 132,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            borderWidth: 1,
            borderStyle: "dashed",
            borderColor: glow.accentVibrant,
          }}>
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 12,
              backgroundColor: glow.accentGlowSoft,
              alignItems: "center",
              justifyContent: "center",
            }}>
            <Ionicons name="add" size={20} color={glow.accentVibrant} />
          </View>
          <Text
            style={{
              fontSize: 13,
              fontFamily: fonts.semibold,
              color: colors.onBackground,
            }}>
            New
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

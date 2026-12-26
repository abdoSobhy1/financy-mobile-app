import { TransactionSummary } from "../../transactions/components/TransactionSummary";
import { styles } from "./DashboardSections.styles";
import type { DashboardScreenController } from "../hooks/useDashboardScreen";

import { View, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { formatDate } from "../../../shared/utils";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";

interface DashboardRecentTransactionsProps {
  navigation: DashboardScreenController["navigation"];
  recentTransactions: DashboardScreenController["recentTransactions"];
  categoriesMap: DashboardScreenController["categoriesMap"];
  wallets: DashboardScreenController["wallets"];
  handleTransactionPress: DashboardScreenController["handleTransactionPress"];
  maskCurrency: DashboardScreenController["maskCurrency"];
  handleMorePress: DashboardScreenController["handleMorePress"];
}

export function DashboardRecentTransactions({
  navigation,
  recentTransactions,
  categoriesMap,
  wallets,
  handleTransactionPress,
  maskCurrency,
  handleMorePress,
}: DashboardRecentTransactionsProps) {
  const { colors, glass, glow, spacing, typography, fonts } = useAppTheme();

  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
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
          Transactions
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="View all transactions"
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          onPress={() => navigation.navigate("TransactionList" as any)}>
          <Text
            style={[
              typography.bodySmall,
              { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
            ]}>
            View all
          </Text>
        </TouchableOpacity>
      </View>

      <View style={{ gap: 10 }}>
        {recentTransactions.map((tx) => (
          <Card
            key={tx.id}
            variant="glass"
            padding="none"
            borderRadius={20}
            onPress={() => handleTransactionPress(tx)}
            contentStyle={{ paddingHorizontal: 14, paddingVertical: 13 }}>
            <TransactionSummary
              transaction={tx}
              category={tx.categoryId ? categoriesMap[tx.categoryId] : undefined}
              fromWallet={wallets.find((w) => w.id === tx.accountId)}
              toWallet={wallets.find((w) => w.id === tx.toAccountId)}
              dateLabel={formatDate(tx.date)}
              amountLabel={maskCurrency(
                tx.amount,
                tx.type === "transfer" || tx.description === "Balance adjustment"
                  ? ""
                  : tx.type === "income"
                    ? "+"
                    : "-",
              )}
            />
          </Card>
        ))}

        {recentTransactions.length === 0 && (
          <Card variant="glass" padding="large" borderRadius={22}>
            <View style={styles.emptyTransactionsWrap}>
              <View
                style={[
                  styles.emptyTransactionsIcon,
                  {
                    backgroundColor: glass.surfaceElevated,
                    borderWidth: 1,
                    borderColor: glass.border,
                  },
                ]}>
                <Ionicons
                  name="receipt-outline"
                  size={26}
                  color={colors.onSurfaceVariant}
                />
              </View>
              <Text
                style={[
                  typography.label,
                  { color: colors.onBackground, fontSize: 15, marginBottom: 4 },
                ]}>
                No recent transactions
              </Text>
              <Text
                style={[
                  typography.bodySmall,
                  {
                    color: colors.onSurfaceVariant,
                    textAlign: "center",
                    marginBottom: spacing.md,
                  },
                ]}>
                Add your first entry to start tracking spending and income.
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Add transaction"
                onPress={handleMorePress}
                activeOpacity={0.8}
                style={[
                  styles.emptyAddButton,
                  { backgroundColor: glow.accentVibrant, minHeight: 46 },
                ]}>
                <Ionicons name="add" size={16} color={glow.onAccentVibrant} />
                <Text
                  style={{
                    fontSize: 13,
                    fontFamily: fonts.bold,
                    color: glow.onAccentVibrant,
                  }}>
                  Add transaction
                </Text>
              </TouchableOpacity>
            </View>
          </Card>
        )}
      </View>
    </View>
  );
}

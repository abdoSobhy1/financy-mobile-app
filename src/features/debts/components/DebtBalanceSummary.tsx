import { styles } from "./DebtsSections.styles";
import type { DebtsScreenController } from "../hooks/useDebtsScreen";

import { View, Text } from "react-native";

import { Ionicons } from "@expo/vector-icons";
import { useAppTheme, type AppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";

import { formatCurrency } from "../../../shared/utils";

interface DebtBalanceSummaryProps {
  colors: AppTheme["colors"];
  typography: AppTheme["typography"];
  totalOwedToYou: DebtsScreenController["totalOwedToYou"];
  owedToMeList: DebtsScreenController["owedToMeList"];
  totalYouOwe: DebtsScreenController["totalYouOwe"];
  overdueList: DebtsScreenController["overdueList"];
  iOweList: DebtsScreenController["iOweList"];
}
export function DebtBalanceSummary({ colors, typography, totalOwedToYou, owedToMeList, totalYouOwe, overdueList, iOweList }: DebtBalanceSummaryProps) {
  const { glass } = useAppTheme();

  return (<View style={styles.summaryGrid}>
    {/* Owed To You Card */}
    <Card variant="glass" padding="medium" borderRadius={22} style={{ flex: 1 }}>
      <View style={styles.summaryHeaderRow}>
        <View
          style={[
            styles.miniIconBadge,
            { backgroundColor: glass.positiveBg },
          ]}>
          <Ionicons
            name="arrow-down-outline"
            size={16}
            color={glass.positiveText}
          />
        </View>
        <Text
          style={[
            typography.label,
            { color: colors.onSurfaceVariant, fontSize: 11 },
          ]}>
          OWED TO YOU
        </Text>
      </View>
      <Text
        style={[styles.summaryAmount, { color: glass.positiveText }]}
        numberOfLines={1}
        adjustsFontSizeToFit>
        {formatCurrency(totalOwedToYou)}
      </Text>
      <Text
        style={[
          typography.bodySmall,
          { color: colors.onSurfaceVariant },
        ]}>
        {owedToMeList.length} active{" "}
        {owedToMeList.length === 1 ? "record" : "records"}
      </Text>
    </Card>

    {/* You Owe Card */}
    <Card variant="glass" padding="medium" borderRadius={22} style={{ flex: 1 }}>
      <View style={styles.summaryHeaderRow}>
        <View
          style={[
            styles.miniIconBadge,
            { backgroundColor: glass.negativeBg },
          ]}>
          <Ionicons
            name="arrow-up-outline"
            size={16}
            color={glass.negativeText}
          />
        </View>
        <Text
          style={[
            typography.label,
            { color: colors.onSurfaceVariant, fontSize: 11 },
          ]}>
          YOU OWE
        </Text>
      </View>
      <Text
        style={[styles.summaryAmount, { color: glass.negativeText }]}
        numberOfLines={1}
        adjustsFontSizeToFit>
        {formatCurrency(totalYouOwe)}
      </Text>
      <Text
        style={[
          typography.bodySmall,
          {
            color:
              overdueList.length > 0
                ? glass.negativeText
                : colors.onSurfaceVariant,
          },
        ]}>
        {overdueList.length > 0
          ? `${overdueList.length} overdue`
          : `${iOweList.length} active`}
      </Text>
    </Card>
  </View>);
}

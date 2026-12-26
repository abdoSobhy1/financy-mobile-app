import { styles } from "./DebtForm.styles";
import type { DebtFormController } from "../hooks/useDebtForm";

import { View, Text, TextInput, Keyboard } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
interface DebtPaymentFieldsProps {
  minPaymentRef: DebtFormController["minPaymentRef"];
  formData: DebtFormController["formData"];
  updateField: DebtFormController["updateField"];
  interestRateRef: DebtFormController["interestRateRef"];
  showMore: DebtFormController["showMore"];
  descriptionRef: DebtFormController["descriptionRef"];

}
export function DebtPaymentFields({ minPaymentRef, formData, updateField, interestRateRef, showMore, descriptionRef }: DebtPaymentFieldsProps) {
  const { colors, glass, typography, currencySymbol } = useAppTheme();

  return (
    <Card
      variant="glass"
      padding="none"
      borderRadius={22}
      style={{ marginBottom: 20 }}
      contentStyle={{ paddingHorizontal: 16, paddingVertical: 6 }}>
    {/* Minimum Payment */}
    <View
      style={[
        styles.optionRow,
        {
          borderBottomColor: glass.border,
          borderBottomWidth: 1,
        },
      ]}>
      <View
        style={[
          styles.optionIcon,
          { backgroundColor: glass.surfaceElevated, borderColor: glass.border, borderWidth: 1 },
        ]}>
        <Ionicons
          name="cash-outline"
          size={20}
          color={colors.primary}
        />
      </View>
      <View
        style={[
          styles.optionContent,
          { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
        ]}>
        <Text
          style={[
            typography.bodyMedium,
            { color: colors.onSurfaceVariant, marginRight: 8 },
          ]}>
          Min Payment
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text
            style={[
              typography.bodyMedium,
              { color: colors.onSurfaceVariant, marginRight: 4 },
            ]}>
            {currencySymbol.trim()}
          </Text>
          <TextInput
            ref={minPaymentRef}
            style={[
              typography.bodyMedium,
              {
                color: colors.onBackground,
                padding: 0,
                textAlign: "right",
                minWidth: 80,
              },
            ]}
            placeholder="0.00"
            placeholderTextColor={colors.onSurfaceVariant}
            keyboardType="decimal-pad"
            value={formData.minimumPayment}
            onChangeText={(text) => updateField("minimumPayment", text)}
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => interestRateRef.current?.focus()}
          />
        </View>
      </View>
    </View>

    {/* Interest Rate */}
    <View
      style={[
        styles.optionRow,
        {
          borderBottomColor: "transparent",
          borderBottomWidth: 0,
        },
      ]}>
      <View
        style={[
          styles.optionIcon,
          { backgroundColor: colors.surface },
        ]}>
        <Ionicons
          name="trending-up-outline"
          size={20}
          color={colors.primary}
        />
      </View>
      <View
        style={[
          styles.optionContent,
          { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
        ]}>
        <Text
          style={[
            typography.bodyMedium,
            { color: colors.onSurfaceVariant, marginRight: 8 },
          ]}>
          Interest Rate
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <TextInput
            ref={interestRateRef}
            style={[
              typography.bodyMedium,
              {
                color: colors.onBackground,
                padding: 0,
                textAlign: "right",
                minWidth: 60,
              },
            ]}
            placeholder="0"
            placeholderTextColor={colors.onSurfaceVariant}
            keyboardType="decimal-pad"
            value={formData.interestRate}
            onChangeText={(text) => updateField("interestRate", text)}
            returnKeyType={showMore ? "next" : "done"}
            blurOnSubmit={false}
            onSubmitEditing={() => {
              if (showMore) {
                descriptionRef.current?.focus();
              } else {
                Keyboard.dismiss();
              }
            }}
          />
          <Text
            style={[
              typography.bodyMedium,
              { color: colors.onSurfaceVariant, marginLeft: 4 },
            ]}>
            % APR
          </Text>
        </View>
      </View>
    </View>
    </Card>
  );
}

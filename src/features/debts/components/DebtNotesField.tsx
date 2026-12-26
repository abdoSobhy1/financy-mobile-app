import { styles } from "./DebtForm.styles";
import type { DebtFormController } from "../hooks/useDebtForm";

import { View, TextInput, Keyboard } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useAppTheme, type AppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
interface DebtNotesFieldProps {
  showMore: DebtFormController["showMore"];
  colors: AppTheme["colors"];
  spacing: AppTheme["spacing"];
  descriptionRef: DebtFormController["descriptionRef"];
  typography: AppTheme["typography"];
  formData: DebtFormController["formData"];
  updateField: DebtFormController["updateField"];
}
export function DebtNotesField({ showMore, colors, spacing, descriptionRef, typography, formData, updateField }: DebtNotesFieldProps) {
  const { glass } = useAppTheme();
  return (<>{showMore && (
    <Card
      variant="glass"
      padding="none"
      borderRadius={22}
      style={{ marginBottom: spacing.xl }}
      contentStyle={{ paddingHorizontal: 16, paddingVertical: 6 }}>
      <View
        style={[
          styles.optionRow,
          {
            borderBottomColor: "transparent",
            borderBottomWidth: 0,
            alignItems: "flex-start",
          },
        ]}>
        <View
          style={[
            styles.optionIcon,
            { backgroundColor: glass.surfaceElevated, borderColor: glass.border, borderWidth: 1, marginTop: 2 },
          ]}>
          <Ionicons
            name="document-text-outline"
            size={20}
            color={colors.primary}
          />
        </View>
        <View style={styles.optionContent}>
          <TextInput
            ref={descriptionRef}
            style={[
              typography.bodyMedium,
              {
                color: colors.onBackground,
                padding: 0,
                minHeight: 60,
                textAlignVertical: "top",
              },
            ]}
            placeholder="Additional notes about this debt..."
            placeholderTextColor={colors.onSurfaceVariant}
            value={formData.description}
            onChangeText={(text) => updateField("description", text)}
            multiline
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
          />
        </View>
      </View>
    </Card>
  )}</>);
}

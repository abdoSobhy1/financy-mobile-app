import { styles } from "./AddTransactionForm.styles";
import type { AddTransactionScreenController } from "../hooks/useAddTransactionScreen";

import { ScrollView, Text } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { GlassChip } from "../../../shared/ui";

interface TransactionBudgetPickerProps {
  showKeypad: AddTransactionScreenController["showKeypad"];
  setShowKeypad: AddTransactionScreenController["setShowKeypad"];
  setBudgetId: AddTransactionScreenController["setBudgetId"];
  setManualBudgetSelected: AddTransactionScreenController["setManualBudgetSelected"];
  budgetId: AddTransactionScreenController["budgetId"];
  budgets: AddTransactionScreenController["budgets"];

}
export function TransactionBudgetPicker({ showKeypad, setShowKeypad, setBudgetId, setManualBudgetSelected, budgetId, budgets }: TransactionBudgetPickerProps) {
  const { typography, colors, spacing } = useAppTheme();

  return (<>
    <Text
      style={[
        typography.label,
        {
          color: colors.onSurfaceVariant,
          marginBottom: spacing.sm,
        },
      ]}>
      Budget
    </Text>
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      style={{ flexGrow: 0 }}
      onScrollBeginDrag={() => {
        if (showKeypad) setShowKeypad(false);
      }}
      contentContainerStyle={{
        gap: spacing.sm,
        marginBottom: spacing.lg,
      }}>
      <GlassChip
        label="None"
        selected={!budgetId}
        icon="pie-chart-outline"
        iconColor={colors.onSurfaceVariant}
        onPress={() => {
          if (showKeypad) setShowKeypad(false);
          setBudgetId("");
          setManualBudgetSelected(true);
        }}
      />
      {Object.values(budgets)
        .filter((b) => !b.deleted)
        .map((b) => {
          const isSelected = b.id === budgetId;
          return (
            <GlassChip
              key={b.id}
              label={b.name}
              selected={isSelected}
              icon="pie-chart"
              onPress={() => {
                if (showKeypad) setShowKeypad(false);
                setBudgetId(b.id);
                setManualBudgetSelected(true);
              }}
            />
          );
        })}
    </ScrollView>
  </>);
}

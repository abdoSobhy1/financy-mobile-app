import { styles } from "./AddTransactionForm.styles";
import type { AddTransactionScreenController } from "../hooks/useAddTransactionScreen";

import { View, Text, TextInput, TouchableOpacity, Keyboard } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";

import { formatCurrency } from "../../../shared/utils";

interface TransactionAmountFieldProps {
  setShowKeypad: AddTransactionScreenController["setShowKeypad"];
  setAmountFocused: AddTransactionScreenController["setAmountFocused"];
  scrollViewRef: AddTransactionScreenController["scrollViewRef"];
  pinTopIfUntouched?: AddTransactionScreenController["pinTopIfUntouched"];
  amountFocused: AddTransactionScreenController["amountFocused"];
  amountStr: AddTransactionScreenController["amountStr"];
  amountInputRef: AddTransactionScreenController["amountInputRef"];
  amountSelection: AddTransactionScreenController["amountSelection"];
  handleAmountSelectionChange: AddTransactionScreenController["handleAmountSelectionChange"];
  type: AddTransactionScreenController["type"];
  amountDisplay: AddTransactionScreenController["amountDisplay"];
  showKeypad: AddTransactionScreenController["showKeypad"];
  cursorOpacity: AddTransactionScreenController["cursorOpacity"];
  hasMathOperator: AddTransactionScreenController["hasMathOperator"];
  evaluatedAmount: AddTransactionScreenController["evaluatedAmount"];
  handleEvaluateExpression: AddTransactionScreenController["handleEvaluateExpression"];
  formErrors: AddTransactionScreenController["formErrors"];
}

function getDynamicAmountFontSize(len: number): number {
  if (len <= 8) return 48;
  if (len <= 11) return 40;
  if (len <= 15) return 32;
  return 26;
}

export function TransactionAmountField({
  setShowKeypad,
  setAmountFocused,
  scrollViewRef,
  pinTopIfUntouched,
  amountFocused,
  amountStr,
  amountInputRef,
  amountSelection,
  handleAmountSelectionChange,
  type,
  amountDisplay,
  showKeypad,
  hasMathOperator,
  evaluatedAmount,
  handleEvaluateExpression,
  formErrors,
}: TransactionAmountFieldProps) {
  const { typography, colors, spacing, radius, currencySymbol } = useAppTheme();

  const openCustomKeypad = () => {
    Keyboard.dismiss();
    setShowKeypad(true);
    setAmountFocused(true);
    amountInputRef.current?.focus();
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
  };

  const displayLen = amountStr ? amountDisplay.length : 4;
  const fontSize = getDynamicAmountFontSize(displayLen);
  const symbolFontSize = Math.max(22, Math.round(fontSize * 0.66));

  return (
    <TouchableOpacity
      activeOpacity={0.9}
      style={styles.amountSection}
      onPress={openCustomKeypad}>
      <Text
        style={[
          typography.bodyMedium,
          {
            color: amountFocused ? colors.primary : colors.onSurfaceVariant,
            marginBottom: 6,
            fontWeight: amountFocused ? "700" : "500",
          },
        ]}>
        Amount
      </Text>
      <View
        style={[
          styles.amountRow,
          { maxWidth: "100%" },
          amountFocused && {
            paddingHorizontal: spacing.md,
            paddingVertical: 4,
            borderRadius: radius.md,
            backgroundColor: colors.surfaceVariant + "40",
          },
        ]}>
        <View style={[styles.amountTextContainer, { alignItems: "center", maxWidth: "100%" }]}>
          <Text
            style={[
              styles.currencySymbol,
              {
                fontSize: symbolFontSize,
                color: amountFocused ? colors.primary : colors.onSurfaceVariant,
              },
            ]}>
            {currencySymbol.trim()}
          </Text>
          <TextInput
            ref={amountInputRef}
            value={amountStr ? amountDisplay : ""}
            placeholder="0.00"
            placeholderTextColor={colors.onSurfaceVariant}
            editable={true}
            showSoftInputOnFocus={false}
            caretHidden={!showKeypad}
            cursorColor={colors.primary}
            selectionColor={colors.primary + "44"}
            selection={amountSelection}
            onSelectionChange={(e) =>
              handleAmountSelectionChange(e.nativeEvent.selection)
            }
            onPressIn={() => {
              Keyboard.dismiss();
              if (!showKeypad) {
                setShowKeypad(true);
                setAmountFocused(true);
              }
            }}
            onFocus={() => {
              Keyboard.dismiss();
              if (!showKeypad) {
                setShowKeypad(true);
                setAmountFocused(true);
                scrollViewRef.current?.scrollTo({ y: 0, animated: true });
              } else if (pinTopIfUntouched) {
                // Cancel Android ScrollView.requestChildRectangleOnScreen jump on initial programmatic focus
                requestAnimationFrame(() => pinTopIfUntouched());
                setTimeout(() => pinTopIfUntouched(), 60);
              }
            }}
            multiline={false}
            selectTextOnFocus={false}
            contextMenuHidden={true}
            accessibilityLabel="Transaction amount"
            maxFontSizeMultiplier={1.4}
            scrollEnabled={true}
            style={[
              styles.amountValue,
              {
                fontSize,
                color: amountStr
                  ? type === "income"
                    ? colors.tertiary
                    : colors.onBackground
                  : colors.onSurfaceVariant,
                paddingVertical: 0,
                paddingHorizontal: 2,
                includeFontPadding: false,
                minWidth: amountStr ? 24 : 112,
                maxWidth: "85%",
                textAlign: amountStr ? "left" : "center",
              },
            ]}
          />
        </View>
      </View>

      {/* Live Math Preview Pill */}
      {hasMathOperator && evaluatedAmount > 0 ? (
        <TouchableOpacity
          onPress={handleEvaluateExpression}
          style={{
            marginTop: 8,
            paddingHorizontal: 12,
            paddingVertical: 4,
            borderRadius: 12,
            backgroundColor: colors.secondaryContainer,
          }}>
          <Text
            style={[
              typography.label,
              { color: colors.onSecondaryContainer },
            ]}>
            = {formatCurrency(evaluatedAmount)} (Tap to resolve)
          </Text>
        </TouchableOpacity>
      ) : (
        <Text
          style={[
            typography.bodySmall,
            { color: colors.onSurfaceVariant, marginTop: 4, opacity: 0.7 },
          ]}>
          {showKeypad
            ? amountStr
              ? "Tap the number to move the cursor."
              : "Enter an amount or math expression."
            : "Tap to edit amount."}
        </Text>
      )}
      {formErrors.amount ? (
        <Text
          style={{
            color: colors.error,
            fontSize: 13,
            fontWeight: "600",
            marginTop: 6,
            textAlign: "center",
          }}>
          {formErrors.amount}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
}

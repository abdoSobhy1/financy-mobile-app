import { styles } from "./SmsDetectorSections.styles";

import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme, type AppTheme } from "../../../shared/theme/ThemeProvider";
import type { ParsedTransaction } from "../../../shared/types";

interface SmsTestResultProps {
  colors: AppTheme["colors"];
  testResult: {
    checked: boolean;
    isBank: boolean;
    isAtm: boolean;
    analyzedByAI: boolean;
    rejectedReason?: string;
    fromWalletName?: string;
    toWalletName?: string;
    parsed: ParsedTransaction | null;
  } | null;
}
export function SmsTestResult({ colors, testResult }: SmsTestResultProps) {
  const { glass, glow, isDark } = useAppTheme();
  if (!testResult) return null;
  return (<View
    style={[
      styles.resultContainer,
      {
        backgroundColor: colors.surfaceVariant,
        borderColor: colors.outlineVariant,
      },
    ]}
  >
    <Text
      style={[styles.resultTitle, { color: colors.onSurfaceVariant }]}
    >
      Parse diagnostics ({testResult.analyzedByAI ? "AI analyzed" : "Offline parser"}):
    </Text>

    {/* Bank Sender check */}
    <View style={styles.resultRow}>
      <Ionicons
        name={
          testResult.isBank
            ? "checkmark-circle"
            : "close-circle"
        }
        size={18}
        color={testResult.isBank ? "#22C55E" : colors.error}
      />
      <Text
        style={[styles.resultRowText, { color: colors.onSurface }]}
      >
        Bank Sender Whitelist:{" "}
        <Text style={{ fontWeight: "700" }}>
          {testResult.isBank ? "Recognized" : "Ignored (Not in whitelist)"}
        </Text>
      </Text>
    </View>

    {/* ATM check */}
    {testResult.isAtm && (
      <View style={styles.resultRow}>
        <Ionicons
          name={testResult.parsed?.type === "transfer" ? "swap-horizontal" : "alert-circle"}
          size={18}
          color={testResult.parsed?.type === "transfer" ? "#2563EB" : "#F59E0B"}
        />
        <Text
          style={[styles.resultRowText, { color: colors.onSurface }]}
        >
          ATM Cash Withdrawal:{" "}
          <Text
            style={{
              fontWeight: "700",
              color: testResult.parsed?.type === "transfer" ? "#2563EB" : "#F59E0B",
            }}
          >
            {testResult.parsed?.type === "transfer"
              ? "Proposed as Bank → Cash Transfer"
              : "Detected (Ignored by policy)"}
          </Text>
        </Text>
      </View>
    )}

    {/* Parsed Result Summary */}
    {testResult.parsed ? (
      (() => {
        const parsedType = testResult.parsed.type || "expense";
        const isIncome = parsedType === "income";
        const isTransfer = parsedType === "transfer";
        const bgColor = isTransfer
          ? glow.accentGlowSoft
          : isIncome
            ? glass.positiveBg
            : glass.negativeBg;
        const borderColor = isTransfer
          ? glow.accentVibrant
          : isIncome
            ? glass.positiveText
            : glass.negativeText;
        const badgeColor = isTransfer
          ? glow.accentVibrant
          : isIncome
            ? (isDark ? "#059669" : "#16A34A")
            : (isDark ? "#DC2626" : "#DC2626");
        const amountColor = isTransfer
          ? (isDark ? colors.onBackground : glow.accentVibrant)
          : isIncome
            ? glass.positiveText
            : glass.negativeText;
        const detailTextColor = isDark ? colors.onSurface : undefined;
        const sign = isTransfer ? "⇄ " : isIncome ? "+" : "-";
        return (
          <View
            style={[
              styles.parsedBox,
              {
                backgroundColor: bgColor,
                borderColor,
              },
            ]}
          >
            <View style={styles.parsedHeaderRow}>
              <View
                style={[
                  styles.parsedTypeBadge,
                  {
                    backgroundColor: badgeColor,
                  },
                ]}
              >
                <Text style={styles.parsedTypeText}>
                  {parsedType.toUpperCase()}
                </Text>
              </View>
              <Text
                style={[
                  styles.parsedAmount,
                  {
                    color: amountColor,
                  },
                ]}
              >
                {sign}
                {testResult.parsed.amount} EGP
              </Text>
            </View>

            <Text style={[styles.parsedDetailText, detailTextColor ? { color: detailTextColor } : undefined]}>
              <Text style={{ fontWeight: "700" }}>Description: </Text>
              {testResult.parsed.description}
            </Text>
            {testResult.parsed.entityName && (
              <Text style={[styles.parsedDetailText, detailTextColor ? { color: detailTextColor } : undefined]}>
                <Text style={{ fontWeight: "700" }}>Entity / Authority: </Text>
                {testResult.parsed.entityName}
              </Text>
            )}
            {testResult.parsed.serviceType && (
              <Text style={[styles.parsedDetailText, detailTextColor ? { color: detailTextColor } : undefined]}>
                <Text style={{ fontWeight: "700" }}>Service Type: </Text>
                {testResult.parsed.serviceType}
              </Text>
            )}
            {(testResult.fromWalletName || testResult.toWalletName) && (
              <Text style={[styles.parsedDetailText, detailTextColor ? { color: detailTextColor } : undefined]}>
                <Text style={{ fontWeight: "700" }}>Wallet: </Text>
                {isTransfer
                  ? `${testResult.fromWalletName || "Bank/Card"} → ${testResult.toWalletName || "Cash"}`
                  : testResult.fromWalletName}
              </Text>
            )}
            {testResult.parsed.categoryHint && !isTransfer && (
              <Text style={[styles.parsedDetailText, detailTextColor ? { color: detailTextColor } : undefined]}>
                <Text style={{ fontWeight: "700" }}>Category Hint: </Text>
                {testResult.parsed.categoryHint}
              </Text>
            )}
            <Text style={[styles.parsedDetailText, detailTextColor ? { color: detailTextColor } : undefined]}>
              <Text style={{ fontWeight: "700" }}>Confidence: </Text>
              {(testResult.parsed.confidence * 100).toFixed(0)}%
            </Text>
          </View>
        );
      })()
    ) : (
      <View
        style={[
          styles.unparsedBox,
          { backgroundColor: colors.errorContainer },
        ]}
      >
        <Ionicons
          name="information-circle"
          size={18}
          color={colors.onErrorContainer}
        />
        <Text
          style={[
            styles.unparsedText,
            { color: colors.onErrorContainer },
          ]}
        >
          {testResult.rejectedReason ||
            "Could not extract transaction amount or structure from this message."}
        </Text>
      </View>
    )}
  </View>);
}

import { styles } from "./VoiceVerifySection.styles";
import type { VoiceVerifyScreenController } from "../hooks/useVoiceVerifyScreen";

import { View, Text, StyleSheet, TouchableOpacity, FlatList, ActivityIndicator } from "react-native";

import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { formatCurrency } from "../../../shared/utils";
import { Card, IconChip } from "../../../shared/ui";

interface VoiceReviewEntriesProps {
  source: VoiceVerifyScreenController["source"];
  parsedTransactions: VoiceVerifyScreenController["parsedTransactions"];
  itemErrors?: VoiceVerifyScreenController["itemErrors"];
  summary: VoiceVerifyScreenController["summary"];
  totalAmount: VoiceVerifyScreenController["totalAmount"];
  itemsSum: VoiceVerifyScreenController["itemsSum"];
  discount: VoiceVerifyScreenController["discount"];
  rawText: VoiceVerifyScreenController["rawText"];
  imageUri: VoiceVerifyScreenController["imageUri"];
  audioUri: VoiceVerifyScreenController["audioUri"];
  isAiParsed: VoiceVerifyScreenController["isAiParsed"];
  handleEnhanceWithAI: VoiceVerifyScreenController["handleEnhanceWithAI"];
  isEnhancingAI: VoiceVerifyScreenController["isEnhancingAI"];
  categoriesMap: VoiceVerifyScreenController["categoriesMap"];
  budgetsMap?: VoiceVerifyScreenController["budgetsMap"];
  wallets?: VoiceVerifyScreenController["wallets"];
  handleEdit: VoiceVerifyScreenController["handleEdit"];
  handleRemove: VoiceVerifyScreenController["handleRemove"];
  handleAddAnotherVoice: VoiceVerifyScreenController["handleAddAnotherVoice"];
  setEditData: VoiceVerifyScreenController["setEditData"];
  setEditingIndex: VoiceVerifyScreenController["setEditingIndex"];
}

export function VoiceReviewEntries({
  source,
  parsedTransactions,
  itemErrors,
  summary,
  totalAmount,
  itemsSum,
  discount,
  rawText,
  imageUri,
  audioUri,
  isAiParsed,
  handleEnhanceWithAI,
  isEnhancingAI,
  categoriesMap,
  budgetsMap,
  wallets,
  handleEdit,
  handleRemove,
  handleAddAnotherVoice,
  setEditData,
  setEditingIndex,
}: VoiceReviewEntriesProps) {
  const { colors, typography } = useAppTheme();

  const listHeader = (
    <>
      {source === "ocr" && (
        <Card
          variant="elevated"
          style={StyleSheet.flatten([
            styles.summaryBanner,
            { backgroundColor: colors.surface, borderColor: colors.outlineVariant },
          ])}>
          <View style={styles.summaryTopRow}>
            <View style={styles.summaryBadge}>
              <Ionicons name="receipt-outline" size={16} color={colors.primary} />
              <Text style={[typography.label, { color: colors.primary, marginLeft: 6, fontWeight: "700" }]}>
                {parsedTransactions.length} items detected
              </Text>
            </View>
            {summary?.date && (
              <View style={styles.dateBadge}>
                <Ionicons name="calendar-outline" size={14} color={colors.onSurfaceVariant} />
                <Text style={[typography.label, { color: colors.onSurfaceVariant, marginLeft: 4 }]}>
                  {new Date(summary.date).toLocaleDateString()}
                </Text>
              </View>
            )}
          </View>

          <View style={styles.summaryStatsRow}>
            <View style={styles.statBox}>
              <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>Receipt total</Text>
              <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                {formatCurrency(totalAmount)}
              </Text>
            </View>

            <View style={styles.statDivider} />

            <View style={styles.statBox}>
              <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>Items sum</Text>
              <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                {formatCurrency(itemsSum)}
              </Text>
            </View>

            {discount > 0 ? (
              <>
                <View style={styles.statDivider} />
                <View style={styles.statBox}>
                  <Text style={[typography.label, { color: colors.error }]}>Discount</Text>
                  <Text style={[typography.bodyLarge, { color: colors.error, fontWeight: "700" }]}>
                    -{formatCurrency(discount)}
                  </Text>
                </View>
              </>
            ) : null}
          </View>

          {!isAiParsed && (imageUri || rawText) ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Re-parse receipt with AI"
              style={[
                styles.inspectBtn,
                {
                  backgroundColor: colors.primaryContainer,
                  marginTop: 8,
                  justifyContent: "center",
                  paddingHorizontal: 12,
                  minHeight: 48,
                },
              ]}
              onPress={handleEnhanceWithAI}
              disabled={isEnhancingAI}>
              {isEnhancingAI ? (
                <ActivityIndicator size="small" color={colors.onPrimaryContainer} />
              ) : (
                <Ionicons name="refresh-outline" size={16} color={colors.onPrimaryContainer} />
              )}
              <Text
                style={[
                  typography.label,
                  { color: colors.onPrimaryContainer, fontWeight: "700", marginLeft: 6 },
                ]}>
                {isEnhancingAI ? "Analyzing..." : "Re-parse with AI"}
              </Text>
            </TouchableOpacity>
          ) : null}
        </Card>
      )}

      {source === "voice" && (rawText || (!isAiParsed && (audioUri || parsedTransactions.length > 0))) && (
        <Card
          variant="elevated"
          style={StyleSheet.flatten([
            styles.summaryBanner,
            { backgroundColor: colors.surface, borderColor: colors.outlineVariant, marginBottom: 16 },
          ])}>
          <View style={styles.summaryTopRow}>
            <View style={styles.summaryBadge}>
              <Ionicons name="mic" size={16} color={colors.primary} />
              <Text style={[typography.label, { color: colors.primary, marginLeft: 6, fontWeight: "700" }]}>
                Spoken transcript
              </Text>
            </View>
            <View style={styles.dateBadge}>
              <Ionicons
                name={isAiParsed ? "checkmark-circle-outline" : "hardware-chip-outline"}
                size={14}
                color={colors.primary}
              />
              <Text style={[typography.label, { color: colors.primary, marginLeft: 4, fontWeight: "600" }]}>
                {isAiParsed ? "Parsed by Gemini AI" : "Gemini AI"}
              </Text>
            </View>
          </View>

          {rawText ? (
            <Text
              style={[
                typography.bodyMedium,
                { color: colors.onSurface, marginTop: 10, marginBottom: isAiParsed ? 4 : 12, lineHeight: 22 },
              ]}>
              "{rawText}"
            </Text>
          ) : null}

          {!isAiParsed && (audioUri || rawText || parsedTransactions.length > 0) ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Re-parse transcript with AI"
              style={[
                styles.inspectBtn,
                {
                  backgroundColor: colors.primaryContainer,
                  marginTop: rawText ? 0 : 8,
                  justifyContent: "center",
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  minHeight: 48,
                  borderRadius: 10,
                },
              ]}
              onPress={handleEnhanceWithAI}
              disabled={isEnhancingAI}>
              {isEnhancingAI ? (
                <ActivityIndicator size="small" color={colors.onPrimaryContainer} />
              ) : (
                <Ionicons name="refresh-outline" size={18} color={colors.onPrimaryContainer} />
              )}
              <Text
                style={[
                  typography.label,
                  { color: colors.onPrimaryContainer, fontWeight: "700", marginLeft: 8 },
                ]}>
                {isEnhancingAI ? "Analyzing with Gemini AI..." : "Re-parse with AI"}
              </Text>
            </TouchableOpacity>
          ) : null}
        </Card>
      )}

      <Text
        style={[typography.bodyMedium, styles.subtitle, { color: colors.onSurfaceVariant }]}>
        {source === "ocr"
          ? "Review each recognized item before saving."
          : source === "pending"
            ? `${parsedTransactions.length} pending transaction${parsedTransactions.length !== 1 ? "s" : ""}. Edit, discard, or confirm to save.`
            : `${parsedTransactions.length} transaction${parsedTransactions.length !== 1 ? "s" : ""} detected. Review before saving.`}
      </Text>
    </>
  );

  const listFooter =
    source === "pending" ? null : source === "voice" ? (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Record another transaction"
        style={[styles.addAnotherBtn, { borderColor: colors.outlineVariant, minHeight: 48 }]}
        onPress={handleAddAnotherVoice}>
        <Ionicons name="mic" size={18} color={colors.onSurfaceVariant} />
        <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant, marginLeft: 8 }]}>
          Add another transaction
        </Text>
      </TouchableOpacity>
    ) : (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Add item manually"
        style={[styles.addAnotherBtn, { borderColor: colors.outlineVariant, minHeight: 48 }]}
        onPress={() => {
          setEditData({
            amount: "",
            description: "",
            categoryId: "",
            type: summary?.type || (parsedTransactions[0]?.type === "income" ? "income" : "expense"),
            budgetId: undefined,
          });
          setEditingIndex(parsedTransactions.length);
        }}>
        <Ionicons name="add-circle-outline" size={18} color={colors.primary} />
        <Text style={[typography.bodyMedium, { color: colors.primary, marginLeft: 8, fontWeight: "600" }]}>
          Add item manually
        </Text>
      </TouchableOpacity>
    );

  return (
    <FlatList
      data={parsedTransactions}
      keyExtractor={(_, index) => `review-item-${index}`}
      contentContainerStyle={styles.scrollContent}
      ListHeaderComponent={listHeader}
      ListFooterComponent={listFooter}
      renderItem={({ item: tx, index }) => {
        const category = tx.categoryId ? categoriesMap[tx.categoryId] : null;
        const budget = tx.budgetId && budgetsMap ? budgetsMap[tx.budgetId] : null;
        const wallet = tx.accountId && wallets ? wallets.find((w) => w.id === tx.accountId) : null;
        const toWallet = tx.toAccountId && wallets ? wallets.find((w) => w.id === tx.toAccountId) : null;
        const itemError = itemErrors?.[index];
        const iconColor = category?.color || colors.primary;
        const transactionType = tx.type || "expense";
        const isIncome = transactionType === "income";
        const isTransfer = transactionType === "transfer";
        const typeLabel = isIncome
          ? "Income"
          : isTransfer
            ? "Transfer"
            : "Expense";
        const typeBackground = isIncome
          ? colors.primaryContainer
          : isTransfer
            ? colors.secondaryContainer
            : colors.errorContainer;
        const typeForeground = isIncome
          ? colors.onPrimaryContainer
          : isTransfer
            ? colors.onSecondaryContainer
            : colors.onErrorContainer;
        const itemLabel = tx.description?.trim() || category?.name || (isTransfer ? "Transfer" : "Item");

        return (
          <Card
            variant="elevated"
            style={StyleSheet.flatten([
              styles.card,
              {
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: itemError ? colors.error : colors.outlineVariant,
              },
            ])}>
            <View style={styles.cardTop}>
              <View style={styles.cardLeft}>
                <IconChip
                  icon={(isTransfer ? "swap-horizontal-outline" : category?.icon || "pricetag") as React.ComponentProps<typeof Ionicons>["name"]}
                  color={iconColor}
                  size="md"
                  style={{ marginRight: 12 }}
                />
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text
                    style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "600" }]}
                    numberOfLines={2}>
                    {itemLabel}
                  </Text>

                  {tx.quantity && tx.quantity > 1 ? (
                    <Text style={[typography.label, { color: colors.primary, marginTop: 2, fontWeight: "600" }]}>
                      {tx.quantity} × {formatCurrency(tx.unitPrice || (tx.amount || 0) / tx.quantity)}
                    </Text>
                  ) : null}

                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <View style={[styles.transactionTypePill, { backgroundColor: typeBackground }]}>
                      <Text style={[typography.label, { color: typeForeground, fontWeight: "700" }]}>
                        {typeLabel}
                      </Text>
                    </View>
                    {!isTransfer ? (
                      <View style={[styles.categoryPill, { backgroundColor: colors.surfaceVariant }]}>
                        <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
                          {category?.name || "Uncategorized"}
                        </Text>
                      </View>
                    ) : null}
                    {!isTransfer && budget && !budget.deleted ? (
                      <View style={[styles.categoryPill, { backgroundColor: colors.primaryContainer }]}>
                        <Text style={[typography.label, { color: colors.onPrimaryContainer }]}>
                          {budget.name}
                        </Text>
                      </View>
                    ) : null}
                    {isTransfer ? (
                      <View style={[styles.categoryPill, { backgroundColor: colors.surfaceVariant }]}>
                        <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
                          {`${wallet?.name || "Missing wallet"} to ${toWallet?.name || "Missing wallet"}`}
                        </Text>
                      </View>
                    ) : wallet ? (
                      <View style={[styles.categoryPill, { backgroundColor: colors.surfaceVariant }]}>
                        <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
                          {wallet.name}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  {source === "pending" && tx.note ? (
                    <Text
                      style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 4 }]}
                      numberOfLines={1}
                    >
                      {tx.note}
                    </Text>
                  ) : null}
                  {itemError ? (
                    <Text
                      style={[typography.caption, { color: colors.error, marginTop: 6, fontWeight: "600" }]}
                    >
                      {itemError}
                    </Text>
                  ) : null}
                </View>
              </View>

              <Text style={[typography.bodyLarge, { color: isIncome ? colors.primary : isTransfer ? colors.onSurface : colors.error, fontWeight: "700" }]}>
                {isIncome ? "+" : isTransfer ? "" : "-"}{formatCurrency(tx.amount || 0)}
              </Text>
            </View>

            <View style={styles.cardActions}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={itemError && isTransfer ? `Fix wallets for ${itemLabel}` : `Edit ${itemLabel}`}
                hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                style={styles.actionBtn}
                onPress={() => handleEdit(index)}>
                <Ionicons name="pencil" size={14} color={itemError ? colors.error : colors.primary} />
                <Text style={[typography.label, { color: itemError ? colors.error : colors.primary, marginLeft: 4 }]}>
                  {itemError && isTransfer ? "Fix wallets" : "Edit"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`Remove ${itemLabel}`}
                hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                style={styles.actionBtn}
                onPress={() => handleRemove(index)}>
                <Ionicons name="trash-outline" size={14} color={colors.error} />
                <Text style={[typography.label, { color: colors.error, marginLeft: 4 }]}>Remove</Text>
              </TouchableOpacity>
            </View>
          </Card>
        );
      }}
    />
  );
}

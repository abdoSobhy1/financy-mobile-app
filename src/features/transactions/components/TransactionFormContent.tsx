import { TransactionExtraNote } from "./TransactionExtraNote";
import { TransactionAmountField } from "./TransactionAmountField";
import { TransactionBudgetPicker } from "./TransactionBudgetPicker";
import { TransactionWalletPicker } from "./TransactionWalletPicker";
import { TransactionNotesSection } from "./TransactionNotesSection";
import { styles } from "./AddTransactionForm.styles";
import type { AddTransactionScreenController } from "../hooks/useAddTransactionScreen";

import { View, ScrollView, Text, TouchableOpacity } from "react-native";

import { Ionicons } from "@expo/vector-icons";
import { TransactionType } from "../../../shared/types";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";

interface TransactionFormContentProps {
  form: AddTransactionScreenController;
}
export function TransactionFormContent({ form }: TransactionFormContentProps) {
  const { colors, radius, spacing, typography, resolveCategoryColor } = useAppTheme();
  const {
    type,
    showKeypad,
    setShowKeypad,
    setAmountFocused,
    setType,
    scrollViewRef,
    amountFocused,
    amountStr,
    amountInputRef,
    amountSelection,
    handleAmountSelectionChange,
    amountDisplay,
    cursorOpacity,
    hasMathOperator,
    evaluatedAmount,
    handleEvaluateExpression,
    formErrors,
    activeCategories,
    categoryId,
    handleCategorySelect,
    setShowCreateCategoryModal,
    budgets,
    setBudgetId,
    setManualBudgetSelected,
    budgetId,
    displayWallets,
    accountId,
    setAccountId,
    toAccountId,
    setToAccountId,
    handleSwapTransferWallets,
    aiSmsMeta,
    editTransaction,
    setOptionsCardY,
    descriptionInputRef,
    description,
    setIsKeypadMounted,
    scrollToDescription,
    setDescription,
    showMore,
    noteInputRef,
    setShowDatePicker,
    date,
    setShowMore,
    setNoteY,
    note,
    scrollToNote,
    setNote,
  } = form;
  const typeTabs: TransactionType[] = editTransaction
    ? ["income", "expense"]
    : ["income", "expense", "transfer"];

  return (<View>
    {aiSmsMeta ? (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          backgroundColor: colors.primaryContainer,
          borderRadius: 14,
          paddingHorizontal: 12,
          paddingVertical: 10,
          marginBottom: spacing.md,
        }}>
        <Ionicons
          name={aiSmsMeta.isAtmWithdrawal ? "swap-horizontal" : "sparkles"}
          size={18}
          color={colors.primary}
        />
        <View style={{ flex: 1 }}>
          <Text
            style={{
              fontSize: 12.5,
              fontWeight: "700",
              color: colors.onPrimaryContainer,
            }}>
            {aiSmsMeta.isAtmWithdrawal
              ? "ATM Withdrawal → Proposed Transfer"
              : aiSmsMeta.parsedByAI
                ? "Analyzed by AI from Bank SMS"
                : "Detected from Bank SMS"}
          </Text>
          {(aiSmsMeta.entityName || aiSmsMeta.serviceType) ? (
            <Text
              style={{
                fontSize: 12,
                color: colors.onPrimaryContainer,
                opacity: 0.85,
                marginTop: 2,
              }}>
              {[aiSmsMeta.entityName, aiSmsMeta.serviceType].filter(Boolean).join(" • ")}
            </Text>
          ) : null}
        </View>
      </View>
    ) : null}

    <View
      style={[
        styles.segmentContainer,
        {
          backgroundColor: colors.surfaceVariant,
          borderRadius: radius.pill,
          marginBottom: spacing.xl,
        },
      ]}>
      {typeTabs.map((t) => {
        const isActive = type === t;
        return (
          <TouchableOpacity
            key={t}
            style={[
              styles.segmentButton,
              {
                borderRadius: radius.pill,
                backgroundColor: isActive
                  ? colors.surface
                  : "transparent",
              },
            ]}
            onPress={() => {
              if (showKeypad) {
                setShowKeypad(false);
                setAmountFocused(false);
              }
              setType(t as TransactionType);
            }}>
            <Text
              style={[
                typography.bodyMedium,
                {
                  color: isActive
                    ? colors.onBackground
                    : colors.onSurfaceVariant,
                  fontWeight: isActive ? "700" : "500",
                  textTransform: "capitalize",
                },
              ]}>
              {t}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>

    {/* Amount Section — Tactile Calculator Display */}
    <TransactionAmountField
      setShowKeypad={setShowKeypad}
      setAmountFocused={setAmountFocused}
      scrollViewRef={scrollViewRef}
      amountFocused={amountFocused}
      amountStr={amountStr}
      amountInputRef={amountInputRef}
      amountSelection={amountSelection}
      handleAmountSelectionChange={handleAmountSelectionChange}
      type={type}
      amountDisplay={amountDisplay}
      showKeypad={showKeypad}
      cursorOpacity={cursorOpacity}
      hasMathOperator={hasMathOperator}
      evaluatedAmount={evaluatedAmount}
      handleEvaluateExpression={handleEvaluateExpression}
      formErrors={formErrors}
    />

    {type !== "transfer" ? (
      <>
        <Text
          style={[
            typography.label,
            {
              color: colors.onSurfaceVariant,
              marginBottom: spacing.sm,
              textTransform: "uppercase",
              letterSpacing: 0.8,
            },
          ]}>
          Category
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
          {activeCategories.map((cat) => {
            const isSelected = cat.id === categoryId;
            const catTheme = resolveCategoryColor(cat.color);
            return (
              <TouchableOpacity
                key={cat.id}
                onPress={() => handleCategorySelect(cat.id)}
                activeOpacity={0.75}
                style={[
                  styles.categoryChip,
                  {
                    backgroundColor: isSelected
                      ? catTheme.bgColor
                      : colors.surfaceVariant,
                    borderColor: isSelected
                      ? catTheme.iconColor
                      : colors.outlineVariant,
                  },
                ]}>
                <Ionicons
                  name={(cat.icon || "pricetag") as React.ComponentProps<typeof Ionicons>["name"]}
                  size={18}
                  color={catTheme.iconColor}
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    typography.bodyMedium,
                    {
                      color: isSelected
                        ? catTheme.iconColor
                        : colors.onBackground,
                      fontWeight: isSelected ? "700" : "500",
                    },
                  ]}>
                  {cat.name}
                </Text>
              </TouchableOpacity>
            );
          })}

          {/* Quick "+ New" Category Chip */}
          <TouchableOpacity
            onPress={() => {
              if (showKeypad) setShowKeypad(false);
              setShowCreateCategoryModal(true);
            }}
            activeOpacity={0.75}
            style={[
              styles.categoryChip,
              {
                backgroundColor: colors.surface,
                borderColor: colors.primary,
                borderStyle: "dashed",
              },
            ]}>
            <Ionicons
              name="add-circle-outline"
              size={18}
              color={colors.primary}
              style={{ marginRight: 6 }}
            />
            <Text
              style={[
                typography.bodyMedium,
                { color: colors.primary, fontWeight: "700" },
              ]}>
              New Category
            </Text>
          </TouchableOpacity>
        </ScrollView>
        {formErrors.category ? (
          <Text
            style={{
              color: colors.error,
              fontSize: 13,
              fontWeight: "600",
              marginBottom: spacing.md,
              marginLeft: 4,
            }}>
            {formErrors.category}
          </Text>
        ) : null}

        {/* Budgets (Visible by default for expenses) */}
        {Object.values(budgets).length > 0 && type !== "income" && (
          <TransactionBudgetPicker showKeypad={showKeypad} setShowKeypad={setShowKeypad} setBudgetId={setBudgetId} setManualBudgetSelected={setManualBudgetSelected} budgetId={budgetId} budgets={budgets} />
        )}

        {/* Account / Wallet Selector - always rendered to prevent layout jump */}
        <TransactionWalletPicker showKeypad={showKeypad} setShowKeypad={setShowKeypad} displayWallets={displayWallets} accountId={accountId} setAccountId={setAccountId} />
      </>
    ) : (
      <>
        <TransactionWalletPicker
          showKeypad={showKeypad}
          setShowKeypad={setShowKeypad}
          displayWallets={displayWallets}
          accountId={accountId}
          setAccountId={setAccountId}
          label="From Wallet"
        />
        <TouchableOpacity
          onPress={handleSwapTransferWallets}
          activeOpacity={0.75}
          style={{
            flexDirection: "row",
            alignItems: "center",
            alignSelf: "center",
            gap: 6,
            paddingHorizontal: 14,
            paddingVertical: 6,
            borderRadius: 999,
            backgroundColor: colors.surfaceVariant,
            marginBottom: spacing.md,
          }}>
          <Ionicons name="swap-vertical" size={16} color={colors.primary} />
          <Text style={{ fontSize: 12, fontWeight: "700", color: colors.primary }}>
            Swap Wallets
          </Text>
        </TouchableOpacity>
        <TransactionWalletPicker
          showKeypad={showKeypad}
          setShowKeypad={setShowKeypad}
          displayWallets={displayWallets}
          accountId={toAccountId}
          setAccountId={setToAccountId}
          label="To Wallet"
        />
      </>
    )}

    {/* Options Grouped Card */}
    <TransactionNotesSection setOptionsCardY={setOptionsCardY} descriptionInputRef={descriptionInputRef} description={description} setShowKeypad={setShowKeypad} setIsKeypadMounted={setIsKeypadMounted} setAmountFocused={setAmountFocused} scrollToDescription={scrollToDescription} setDescription={setDescription} showMore={showMore} noteInputRef={noteInputRef} showKeypad={showKeypad} setShowDatePicker={setShowDatePicker} date={date} />

    {/* More Options */}
    <TouchableOpacity
      style={styles.moreOptionsBtn}
      onPress={() => {
        if (showKeypad) {
          setShowKeypad(false);
          setAmountFocused(false);
        }
        setShowMore(!showMore);
      }}>
      <Text
        style={[
          typography.bodyMedium,
          {
            color: colors.primary,
            fontWeight: "700",
            marginRight: 4,
          },
        ]}>
        More options
      </Text>
      <Ionicons
        name={showMore ? "chevron-up" : "chevron-down"}
        size={16}
        color={colors.primary}
      />
    </TouchableOpacity>

    <TransactionExtraNote showMore={showMore} setNoteY={setNoteY} noteInputRef={noteInputRef} note={note} setShowKeypad={setShowKeypad} setIsKeypadMounted={setIsKeypadMounted} setAmountFocused={setAmountFocused} scrollToNote={scrollToNote} setNote={setNote} />
  </View>);
}

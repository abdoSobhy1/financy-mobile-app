import { TransactionExtraNote } from "./TransactionExtraNote";
import { TransactionAmountField } from "./TransactionAmountField";
import { TransactionBudgetPicker } from "./TransactionBudgetPicker";
import { TransactionWalletPicker } from "./TransactionWalletPicker";
import { TransactionNotesSection } from "./TransactionNotesSection";
import { styles } from "./AddTransactionForm.styles";
import type { AddTransactionScreenController } from "../hooks/useAddTransactionScreen";

import { View, ScrollView, Text, TouchableOpacity } from "react-native";
import { useRef } from "react";

import { Ionicons } from "@expo/vector-icons";
import { TransactionType } from "../../../shared/types";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card, FilterChips, GlassChip } from "../../../shared/ui";

interface TransactionFormContentProps {
  form: AddTransactionScreenController;
}
export function TransactionFormContent({ form }: TransactionFormContentProps) {
  const formOffsetYRef = useRef(0);
  const { colors, glass, glow, radius, spacing, typography, resolveCategoryColor } = useAppTheme();
  const {
    type,
    showKeypad,
    setShowKeypad,
    setAmountFocused,
    setType,
    scrollViewRef,
    pinTopIfUntouched,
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
    setCategorySectionY,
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
    lastTransaction,
    handleRepeatLastTransaction,
    smartTemplates,
    handleApplySmartTemplate,
  } = form;
  const typeTabs: TransactionType[] = editTransaction
    ? ["income", "expense"]
    : ["income", "expense", "transfer"];

  return (<View onLayout={(e) => { formOffsetYRef.current = e.nativeEvent.layout.y; }}>
    {!editTransaction && lastTransaction ? (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Repeat last transaction"
        onPress={handleRepeatLastTransaction}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          minHeight: 48,
          backgroundColor: glass.surfaceElevated,
          borderColor: glass.border,
          borderWidth: 1,
          borderRadius: radius.md,
          paddingHorizontal: 14,
          paddingVertical: 10,
          marginBottom: spacing.md,
        }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Ionicons name="repeat" size={18} color={glow.accentVibrant} />
          <Text
            style={{
              fontSize: 13.5,
              fontWeight: "700",
              color: colors.onSurface,
              flexShrink: 1,
            }}
            numberOfLines={1}>
            Repeat last: {lastTransaction.description || "Transaction"} ({lastTransaction.amount})
          </Text>
        </View>
        <Ionicons name="flash-outline" size={16} color={glow.accentVibrant} />
      </TouchableOpacity>
    ) : null}

    {!editTransaction && smartTemplates && smartTemplates.length > 0 ? (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, marginBottom: spacing.md }}
        contentContainerStyle={{ gap: spacing.xs }}>
        {smartTemplates.map((tpl) => (
          <TouchableOpacity
            key={`${tpl.categoryId}_${tpl.hourBucket}`}
            accessibilityRole="button"
            accessibilityLabel={`Quick template ${tpl.categoryName} for ${tpl.typicalAmount}`}
            onPress={() => handleApplySmartTemplate(tpl)}
            style={{
              minHeight: 48,
              justifyContent: "center",
              paddingHorizontal: 12,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: glow.accentVibrant,
              backgroundColor: glow.accentGlowSoft,
            }}>
            <Text style={{ fontSize: 12.5, fontWeight: "700", color: colors.onSurface }}>
              ⚡ {tpl.categoryName} • {tpl.typicalAmount}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    ) : null}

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
          name={aiSmsMeta.isAtmWithdrawal ? "swap-horizontal" : "chatbox-ellipses-outline"}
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
              ? "ATM withdrawal (proposed transfer)"
              : aiSmsMeta.parsedByAI
                ? "Parsed from bank SMS"
                : "Detected from bank SMS"}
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

    <FilterChips
      variant="segmented"
      options={typeTabs.map((t) => t.charAt(0).toUpperCase() + t.slice(1))}
      selected={type.charAt(0).toUpperCase() + type.slice(1)}
      onSelect={(label) => {
        if (showKeypad) {
          setShowKeypad(false);
          setAmountFocused(false);
        }
        setType(label.toLowerCase() as TransactionType);
      }}
      style={{ marginBottom: spacing.xl }}
    />

    {/* Amount Section — Tactile Calculator Display */}
    <TransactionAmountField
      setShowKeypad={setShowKeypad}
      setAmountFocused={setAmountFocused}
      scrollViewRef={scrollViewRef}
      pinTopIfUntouched={pinTopIfUntouched}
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
          onLayout={(e) => setCategorySectionY(formOffsetYRef.current + e.nativeEvent.layout.y)}
          style={[
            typography.label,
            {
              color: colors.onSurfaceVariant,
              marginBottom: spacing.sm,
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
              <GlassChip
                key={cat.id}
                label={cat.name}
                selected={isSelected}
                icon={(cat.icon || "pricetag") as any}
                selectedColor={catTheme.iconColor}
                iconColor={catTheme.iconColor}
                iconBgColor={catTheme.bgColor}
                onPress={() => handleCategorySelect(cat.id)}
              />
            );
          })}

          {/* Quick "+ New" Category Chip */}
          <GlassChip
            label="New Category"
            icon="add-circle-outline"
            dashed
            borderColor={glow.accentVibrant}
            onPress={() => {
              if (showKeypad) setShowKeypad(false);
              setShowCreateCategoryModal(true);
            }}
          />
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
        <Card
          variant="pill"
          padding="none"
          borderRadius={999}
          onPress={handleSwapTransferWallets}
          style={{ alignSelf: "center", marginBottom: spacing.md }}
          contentStyle={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 14,
            paddingVertical: 8,
          }}>
          <Ionicons name="swap-vertical" size={16} color={glow.accentVibrant} />
          <Text style={{ fontSize: 12, fontWeight: "700", color: glow.accentVibrant }}>
            Swap Wallets
          </Text>
        </Card>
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

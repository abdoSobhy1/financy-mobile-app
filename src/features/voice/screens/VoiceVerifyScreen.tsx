import { VoiceReviewEntries } from "../components/VoiceReviewEntries";
import { VoiceEntryEditorModal } from "../components/VoiceEntryEditorModal";
import { styles } from "../components/VoiceVerifySection.styles";
import { useVoiceVerifyScreen } from "../hooks/useVoiceVerifyScreen";
import React from "react";
import { View, Text, TouchableOpacity, StatusBar } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, IconChip } from "../../../shared/ui";
import { formatCurrency } from "../../../shared/utils";

import { CategoryCreationModal } from "../../categories/components/CategoryCreationModal";

export const VoiceVerifyScreen: React.FC = () => {
  const { colors, typography, isDark } = useAppTheme();
  const {
    navigation,
    source,
    summary,
    rawText,
    imageUri,
    audioUri,
    isAiParsed,
    parsedTransactions,
    itemErrors,
    editingIndex,
    setEditingIndex,
    editData,
    setEditData,
    showCreateCategoryModal,
    setShowCreateCategoryModal,
    isEnhancingAI,
    isSaving,
    categoriesMap,
    categoryIds,
    budgetsMap,
    budgetIds,
    wallets,
    itemsSum,
    discount,
    totalAmount,
    handleQuickCreateCategory,
    handleConfirmAll,
    handleSaveAsSingle,
    handleAddAnotherVoice,
    handleEdit,
    saveEdit,
    handleRemove,
    handleEnhanceWithAI
  } = useVoiceVerifyScreen();

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />
      <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>

      {/* Header */}
      <View style={styles.header}>
        <IconChip
          variant="glass"
          shape="circle"
          size={40}
          iconName="chevron-back"
          iconSize={20}
          accessibilityLabel="Go back"
          onPress={() => navigation.goBack()}
        />
        <View style={{ alignItems: "center" }}>
          <Text style={[typography.h3, { color: colors.onBackground }]}>
            {source === "ocr"
              ? "Verify Receipt Items"
              : source === "pending"
                ? "Pending Transactions"
                : "Verify Transactions"}
          </Text>
          {source === "ocr" && summary?.merchant && (
            <Text style={[typography.label, { color: colors.primary, marginTop: 2 }]}>
              {summary.merchant}
            </Text>
          )}
        </View>
        <View style={{ width: 36 }} />
      </View>

      <VoiceReviewEntries source={source} parsedTransactions={parsedTransactions} itemErrors={itemErrors} summary={summary} totalAmount={totalAmount} itemsSum={itemsSum} discount={discount} rawText={rawText} imageUri={imageUri} audioUri={audioUri} isAiParsed={isAiParsed} handleEnhanceWithAI={handleEnhanceWithAI} isEnhancingAI={isEnhancingAI} categoriesMap={categoriesMap} budgetsMap={budgetsMap} wallets={wallets} handleEdit={handleEdit} handleRemove={handleRemove} handleAddAnotherVoice={handleAddAnotherVoice} setEditData={setEditData} setEditingIndex={setEditingIndex} />

      {/* Footer Actions */}
      <View
        style={[
          styles.footer,
          { backgroundColor: colors.background, borderTopColor: colors.outlineVariant },
        ]}>
        {source === "ocr" && parsedTransactions.length > 1 ? (
          <View style={styles.ocrFooterActions}>
            <TouchableOpacity
              style={[
                styles.singleCombinedBtn,
                {
                  borderColor: colors.primary,
                  backgroundColor: colors.surface,
                  opacity: isSaving ? 0.6 : 1,
                },
              ]}
              disabled={isSaving}
              onPress={handleSaveAsSingle}>
              <Ionicons name="receipt-outline" size={18} color={colors.primary} />
              <Text
                style={[typography.bodyMedium, { color: colors.primary, fontWeight: "700", marginLeft: 6 }]}>
                {isSaving ? "Saving..." : `Save as 1 Total (${formatCurrency(totalAmount)})`}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.confirmBtn,
                { backgroundColor: colors.primary, opacity: isSaving ? 0.6 : 1 },
              ]}
              disabled={isSaving}
              onPress={handleConfirmAll}>
              <Ionicons name="checkmark-done" size={20} color={colors.onPrimary} />
              <Text
                style={[typography.bodyMedium, { color: colors.onPrimary, fontWeight: "700", marginLeft: 6 }]}>
                {isSaving ? "Saving..." : `Save ${parsedTransactions.length} Items Separately`}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity
            style={[
              styles.confirmBtn,
              {
                backgroundColor: colors.primary,
                opacity: isSaving || parsedTransactions.length === 0 ? 0.6 : 1,
              },
            ]}
            disabled={isSaving || parsedTransactions.length === 0}
            onPress={handleConfirmAll}>
            <Ionicons name="checkmark-circle-outline" size={20} color={colors.onPrimary} />
            <Text style={[typography.bodyLarge, { color: colors.onPrimary, fontWeight: "700", marginLeft: 8 }]}>
              {isSaving ? "Saving..." : `Confirm All (${formatCurrency(totalAmount)})`}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Inline Quick Edit Modal */}
      <VoiceEntryEditorModal editingIndex={editingIndex} setEditingIndex={setEditingIndex} parsedTransactions={parsedTransactions} editData={editData} setEditData={setEditData} categoryIds={categoryIds} categoriesMap={categoriesMap} setShowCreateCategoryModal={setShowCreateCategoryModal} budgetIds={budgetIds} budgetsMap={budgetsMap} wallets={wallets} saveEdit={saveEdit} />

      <CategoryCreationModal
        visible={showCreateCategoryModal}
        onClose={() => setShowCreateCategoryModal(false)}
        onCreateCategory={handleQuickCreateCategory}
        type={editData.type === "income" ? "income" : "expense"}
      />
      </SafeAreaView>
    </View>
  );
};

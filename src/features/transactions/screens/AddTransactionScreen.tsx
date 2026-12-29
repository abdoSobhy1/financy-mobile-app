import { TransactionFormContent } from "../components/TransactionFormContent";

import { styles } from "../components/AddTransactionForm.styles";
import { useAddTransactionScreen } from "../hooks/useAddTransactionScreen";
import React, { useState } from "react";
import { View, ScrollView, Text, TouchableWithoutFeedback, KeyboardAvoidingView, Platform, Keyboard, Animated, StatusBar } from "react-native";

import { useSafeAreaInsets } from "react-native-safe-area-context";


import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, Button, CustomDatePicker, CustomKeypad, IconChip } from "../../../shared/ui";
import { CategoryCreationModal } from "../../categories/components/CategoryCreationModal";

export const AddTransactionScreen: React.FC = () => {
  const { colors, spacing, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [measuredKeypadHeight, setMeasuredKeypadHeight] = useState(288);
  const form = useAddTransactionScreen();
  const {
    navigation,
    editTransaction,
    type,
    date,
    setDate,
    showDatePicker,
    setShowDatePicker,
    showKeypad,
    setShowKeypad,
    isKeypadMounted,
    keypadTranslateY,
    keypadOpacity,
    setAmountFocused,
    showCreateCategoryModal,
    setShowCreateCategoryModal,
    scrollViewRef,
    markUserScrolled,
    pinTopIfUntouched,
    keyboardHeight,
    isKeyboardVisible,
    hasMathOperator,
    handleKeypadPress,
    handleKeypadBackspace,
    handleKeypadClear,
    handleEvaluateExpression,
    handleQuickCreateCategory,
    handleSave,
    loading,
  } = form;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {/* Custom Top Bar */}
        <TouchableWithoutFeedback
          onPress={() => {
            if (showKeypad) setShowKeypad(false);
            Keyboard.dismiss();
          }}
          accessible={false}>
          <View style={styles.topBar}>
            <IconChip
              variant="glass"
              shape="circle"
              size={40}
              iconName="close"
              iconSize={22}
              accessibilityLabel="Close"
              onPress={() => {
                if (showKeypad) setShowKeypad(false);
                navigation.goBack();
              }}
            />
            <Text style={[styles.title, { color: colors.onBackground }]}>
              {editTransaction ? "Edit Transaction" : "New Transaction"}
            </Text>
            <View style={{ width: 40, height: 40 }} />
          </View>
        </TouchableWithoutFeedback>

        <ScrollView
          ref={scrollViewRef}
          contentOffset={{ x: 0, y: 0 }}
          contentContainerStyle={{
            padding: spacing.lg,
            paddingBottom: isKeyboardVisible
              ? Math.max(keyboardHeight, 240) + spacing.lg
              : spacing.lg,
          }}
          keyboardDismissMode="on-drag"
          onContentSizeChange={pinTopIfUntouched}
          onScrollBeginDrag={() => {
            markUserScrolled();
            if (showKeypad) {
              setShowKeypad(false);
              setAmountFocused(false);
            }
          }}
          keyboardShouldPersistTaps="handled">
          <TouchableWithoutFeedback
            onPress={() => {
              if (showKeypad) {
                setShowKeypad(false);
                setAmountFocused(false);
              }
              Keyboard.dismiss();
            }}
            accessible={false}>
            <TransactionFormContent form={form} />
          </TouchableWithoutFeedback>
        </ScrollView>

        {/* Thumb-reachable sticky Save bar (sits flush above keypad or bottom) */}
        <View
          style={{
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.xs,
            paddingBottom: showKeypad ? measuredKeypadHeight + spacing.xs : spacing.sm,
            backgroundColor: colors.background,
          }}>
          <Button
            title={
              loading
                ? "Saving..."
                : editTransaction
                  ? "Update Transaction"
                  : type === "transfer"
                    ? "Confirm Transfer"
                    : "Save Transaction"
            }
            onPress={() => {
              if (showKeypad) setShowKeypad(false);
              handleSave();
            }}
            loading={loading}
            size="large"
            fullWidth
          />
        </View>

        {isKeypadMounted && (
          <Animated.View
            onLayout={(e) => {
              const h = Math.round(e.nativeEvent.layout.height);
              if (h > 0 && h !== measuredKeypadHeight) {
                setMeasuredKeypadHeight(h);
              }
            }}
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              zIndex: 100,
              transform: [{ translateY: keypadTranslateY }],
              opacity: keypadOpacity,
            }}>
            <CustomKeypad
              onPress={handleKeypadPress}
              onBackspace={handleKeypadBackspace}
              onClear={handleKeypadClear}
              onEvaluate={handleEvaluateExpression}
              onClose={() => setShowKeypad(false)}
              hasOperator={hasMathOperator}
            />
          </Animated.View>
        )}

        {showDatePicker && (
          <CustomDatePicker
            value={date}
            onDateChange={(d) => {
              setDate(d);
              setShowDatePicker(false);
            }}
            label="Transaction Date"
            hideTrigger
            open
            onClose={() => setShowDatePicker(false)}
          />
        )}

        <CategoryCreationModal
          visible={showCreateCategoryModal}
          onClose={() => setShowCreateCategoryModal(false)}
          onCreateCategory={handleQuickCreateCategory}
          type={type === "income" ? "income" : "expense"}
        />
      </KeyboardAvoidingView>
      </View>
    </View>
  );
};

export default AddTransactionScreen;

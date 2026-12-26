import { styles } from "./BudgetFormScreen.styles";
import React from "react";
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useBudgetFormScreen } from "../hooks/useBudgetFormScreen";

import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, Button, Card, IconChip, Switch } from "../../../shared/ui";

const BudgetFormScreen: React.FC = () => {
  const {
    navigation,
    budget,
    amountStr,
    setAmountStr,
    name,
    setName,
    alertsEnabled,
    setAlertsEnabled,
    formErrors,
    setFormErrors,
    loading,
    amountInputRef,
    nameInputRef,
    handleSave,
    handleDelete
  } = useBudgetFormScreen();
  const {
    colors,
    glow,
    typography,
    spacing,
    currencySymbol,
  } = useAppTheme();

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {/* Top Bar */}
        <View style={styles.topBar}>
          <IconChip
            variant="glass"
            shape="circle"
            size={40}
            iconName="close"
            iconSize={22}
            accessibilityLabel="Close"
            onPress={() => navigation.goBack()}
          />
          <Text style={[styles.title, { color: colors.onBackground }]}>
            {budget ? "Edit Budget" : "New Budget"}
          </Text>
          <View style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
            {budget ? (
              <IconChip
                variant="glass"
                shape="circle"
                size={40}
                iconName="trash-outline"
                iconSize={19}
                iconColor={colors.error}
                accessibilityLabel="Delete budget"
                onPress={handleDelete}
              />
            ) : null}
          </View>
        </View>

        <ScrollView
          contentContainerStyle={{
            padding: spacing.lg,
            paddingBottom: spacing.xxl,
          }}
          keyboardShouldPersistTaps="handled">
          {/* Amount Section — Tactile Display */}
          <View style={styles.amountSection}>
            <Text
              style={[
                typography.bodyMedium,
                { color: colors.onSurfaceVariant, marginBottom: 6 },
              ]}>
              Budget Limit
            </Text>
            <View style={styles.amountRow}>
              <View style={styles.amountTextContainer}>
                <Text
                  style={[
                    styles.currencySymbol,
                    { color: colors.onSurfaceVariant },
                  ]}>
                  {currencySymbol.trim()}
                </Text>
                <TextInput
                  ref={amountInputRef}
                  style={[
                    styles.amountValue,
                    {
                      color: amountStr
                        ? colors.onBackground
                        : colors.onSurfaceVariant,
                    },
                  ]}
                  placeholder="0.00"
                  placeholderTextColor={colors.onSurfaceVariant}
                  keyboardType="decimal-pad"
                  value={amountStr}
                  onChangeText={(val) => {
                    setAmountStr(val);
                    if (formErrors.amount) {
                      setFormErrors((prev) => ({ ...prev, amount: undefined }));
                    }
                  }}
                  autoFocus={!budget}
                  returnKeyType="next"
                  blurOnSubmit={false}
                  onSubmitEditing={() => nameInputRef.current?.focus()}
                />
              </View>
            </View>
            {formErrors.amount ? (
              <Text style={styles.errorText}>{formErrors.amount}</Text>
            ) : null}
          </View>

          {/* Options Grouped Card matching AddTransactionScreen */}
          <Card
            variant="glass"
            padding="none"
            borderRadius={22}
            style={{ marginBottom: 20 }}
            contentStyle={{ paddingHorizontal: 16, paddingVertical: 6 }}>
            {/* Budget Name */}
            <View
              style={[
                styles.optionRow,
                {
                  borderBottomColor: colors.outlineVariant,
                  borderBottomWidth: 1,
                },
              ]}>
              <View
                style={[
                  styles.optionIcon,
                  { backgroundColor: colors.surfaceVariant, borderColor: colors.outlineVariant, borderWidth: 1 },
                ]}>
                <Ionicons
                  name="pencil-outline"
                  size={20}
                  color={colors.primary}
                />
              </View>
              <View style={styles.optionContent}>
                <TextInput
                  ref={nameInputRef}
                  style={[
                    typography.bodyMedium,
                    { color: colors.onBackground, padding: 0 },
                  ]}
                  placeholder="Budget Name (e.g. Monthly Budget)"
                  placeholderTextColor={colors.onSurfaceVariant}
                  value={name}
                  onChangeText={(val) => {
                    setName(val);
                    if (formErrors.name) {
                      setFormErrors((prev) => ({ ...prev, name: undefined }));
                    }
                  }}
                  returnKeyType="done"
                  onSubmitEditing={() => Keyboard.dismiss()}
                />
              </View>
            </View>

            {/* Overspending Alerts */}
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
                  { backgroundColor: colors.surfaceVariant, borderColor: colors.outlineVariant, borderWidth: 1 },
                ]}>
                <Ionicons
                  name="notifications-outline"
                  size={20}
                  color={colors.primary}
                />
              </View>
              <View style={styles.optionContent}>
                <Text
                  style={[
                    typography.bodyMedium,
                    { color: colors.onBackground, fontWeight: "600" },
                  ]}>
                  Overspending Alerts
                </Text>
                <Text
                  style={[
                    typography.bodySmall,
                    { color: colors.onSurfaceVariant, marginTop: 2 },
                  ]}>
                  Notify when 80% reached
                </Text>
              </View>
              <Switch
                value={alertsEnabled}
                onValueChange={setAlertsEnabled}
              />
            </View>
          </Card>
          {formErrors.name ? (
            <Text
              style={[
                styles.errorText,
                {
                  marginTop: -16,
                  marginBottom: spacing.lg,
                  marginLeft: 8,
                  textAlign: "left",
                },
              ]}>
              {formErrors.name}
            </Text>
          ) : null}

          {/* Action Button at bottom */}
          <Button
            title={loading ? "Saving..." : budget ? "Update Budget" : "Create Budget"}
            onPress={handleSave}
            loading={loading}
            size="large"
            fullWidth
            style={{ marginTop: spacing.sm }}
          />
        </ScrollView>
      </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
};

export default BudgetFormScreen;

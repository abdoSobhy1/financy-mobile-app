import React from "react";
import { View, Text, ScrollView, TextInput, TouchableOpacity, StatusBar } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, AppHeader, Button, Card } from "../../../shared/ui";
import { useLearnedRulesScreen } from "../hooks/useLearnedRulesScreen";

export const LearnedRulesScreen: React.FC = () => {
  const { colors, glass, spacing, radius, typography, isDark } = useAppTheme();
  const {
    merchantRules,
    senderRules,
    wallets,
    categoriesMap,
    expenseCategories,
    keywordInput,
    setKeywordInput,
    selectedCategoryId,
    setSelectedCategoryId,
    handleAddRule,
    handleDeleteMerchantRule,
    handleDeleteSenderRule,
  } = useLearnedRulesScreen();

  const walletName = (id: string | null) =>
    id ? wallets.find((w) => w.id === id)?.name || "Wallet" : "Auto";

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />
      <SafeAreaView edges={["top"]} style={{ flex: 1 }}>
        <AppHeader
          title="Learned Rules"
          subtitle="On-device offline auto-categorization"
          showBack
          showSettings={false}
        />

        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: 80 }}>
          <Card variant="default" style={{ padding: spacing.md }}>
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              Add Manual Merchant Rule
            </Text>
            <TextInput
              value={keywordInput}
              onChangeText={setKeywordInput}
              placeholder="e.g. Starbucks or Uber"
              placeholderTextColor={colors.onSurfaceVariant}
              accessibilityLabel="Merchant name or keyword"
              style={{
                minHeight: 48,
                borderWidth: 1,
                borderColor: glass.border,
                borderRadius: radius.md,
                paddingHorizontal: 12,
                color: colors.onSurface,
                marginBottom: spacing.sm,
              }}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: spacing.md }}>
              {expenseCategories.map((cat) => {
                const active = selectedCategoryId === cat.id;
                return (
                  <TouchableOpacity
                    key={cat.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Select category ${cat.name}`}
                    onPress={() => setSelectedCategoryId(cat.id)}
                    style={{
                      minHeight: 44,
                      justifyContent: "center",
                      paddingHorizontal: 14,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ color: active ? colors.onPrimaryContainer : colors.onSurface, fontWeight: "700" }}>
                      {cat.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <Button title="Save Rule" onPress={handleAddRule} size="medium" fullWidth />
          </Card>

          <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
            Merchant Rules ({merchantRules.length})
          </Text>
          {merchantRules.length === 0 ? (
            <Card variant="default" style={{ padding: spacing.md }}>
              <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
                No learned rules yet. Whenever you categorize or edit a transaction, Financy learns it locally here.
              </Text>
            </Card>
          ) : (
            merchantRules.map((rule) => (
              <Card key={rule.id} variant="default" style={{ padding: spacing.md }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                      {rule.displayKeyword}
                    </Text>
                    <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
                      Category: {rule.categoryId ? categoriesMap[rule.categoryId]?.name || "—" : "—"} · Wallet: {walletName(rule.walletId)} · {rule.hitCount}×
                    </Text>
                  </View>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Delete rule ${rule.displayKeyword}`}
                    onPress={() => handleDeleteMerchantRule(rule.id)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" }}>
                    <Ionicons name="trash-outline" size={20} color={colors.error} />
                  </TouchableOpacity>
                </View>
              </Card>
            ))
          )}

          {senderRules.length > 0 && (
            <>
              <Text style={[typography.label, { color: colors.onSurfaceVariant, marginTop: spacing.sm }]}>
                Bank Sender Rules ({senderRules.length})
              </Text>
              {senderRules.map((s) => (
                <Card key={s.id} variant="default" style={{ padding: spacing.md }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                        {s.normalizedSender}
                      </Text>
                      <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>
                        Wallet: {walletName(s.walletId)} · {s.hitCount}×
                      </Text>
                    </View>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Delete sender rule ${s.normalizedSender}`}
                      onPress={() => handleDeleteSenderRule(s.id)}
                      style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" }}>
                      <Ionicons name="trash-outline" size={20} color={colors.error} />
                    </TouchableOpacity>
                  </View>
                </Card>
              ))}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
};

export default LearnedRulesScreen;

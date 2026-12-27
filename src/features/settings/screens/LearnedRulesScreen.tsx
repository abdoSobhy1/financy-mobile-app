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
    id ? wallets.find((w) => w.id === id)?.name || "محفظة" : "تلقائي";

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />
      <SafeAreaView edges={["top"]} style={{ flex: 1 }}>
        <AppHeader title="القواعد المتعلمة" subtitle="توقعات محلية بدون إنترنت" showBack showSettings={false} />

        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: 80 }}>
          <Card variant="default" style={{ padding: spacing.md }}>
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm, textAlign: "right" }]}>
              إضافة قاعدة تاجر يدوية
            </Text>
            <TextInput
              value={keywordInput}
              onChangeText={setKeywordInput}
              placeholder="مثال: ستاربكس أو أوبر"
              placeholderTextColor={colors.onSurfaceVariant}
              accessibilityLabel="اسم التاجر أو الكلمة المفتاحية"
              style={{
                minHeight: 48,
                borderWidth: 1,
                borderColor: glass.border,
                borderRadius: radius.md,
                paddingHorizontal: 12,
                color: colors.onSurface,
                textAlign: "right",
                marginBottom: spacing.sm,
              }}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: spacing.md }}>
              {expenseCategories.slice(0, 12).map((cat) => {
                const active = selectedCategoryId === cat.id;
                return (
                  <TouchableOpacity
                    key={cat.id}
                    accessibilityRole="button"
                    accessibilityLabel={`اختيار تصنيف ${cat.name}`}
                    onPress={() => setSelectedCategoryId(cat.id)}
                    style={{
                      minHeight: 48,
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
            <Button title="حفظ القاعدة" onPress={handleAddRule} size="medium" fullWidth />
          </Card>

          <Text style={[typography.label, { color: colors.onSurfaceVariant, textAlign: "right" }]}>
            قواعد التجار ({merchantRules.length})
          </Text>
          {merchantRules.length === 0 ? (
            <Card variant="default" style={{ padding: spacing.md }}>
              <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant, textAlign: "right" }]}>
                لسه مفيش قواعد متعلمة. أول ما تعدّل تصنيف أي عملية، التطبيق هيتعلمه تلقائياً هنا.
              </Text>
            </Card>
          ) : (
            merchantRules.map((rule) => (
              <Card key={rule.id} variant="default" style={{ padding: spacing.md }}>
                <View style={{ flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700", textAlign: "right" }]}>
                      {rule.displayKeyword}
                    </Text>
                    <Text style={[typography.caption, { color: colors.onSurfaceVariant, textAlign: "right", marginTop: 2 }]}>
                      التصنيف: {rule.categoryId ? categoriesMap[rule.categoryId]?.name || "—" : "—"} • المحفظة: {walletName(rule.walletId)} • {rule.hitCount}×
                    </Text>
                  </View>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`حذف قاعدة ${rule.displayKeyword}`}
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
              <Text style={[typography.label, { color: colors.onSurfaceVariant, textAlign: "right", marginTop: spacing.sm }]}>
                قواعد مرسلي الرسائل ({senderRules.length})
              </Text>
              {senderRules.map((s) => (
                <Card key={s.id} variant="default" style={{ padding: spacing.md }}>
                  <View style={{ flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700", textAlign: "right" }]}>
                        {s.normalizedSender}
                      </Text>
                      <Text style={[typography.caption, { color: colors.onSurfaceVariant, textAlign: "right" }]}>
                        المحفظة: {walletName(s.walletId)} • {s.hitCount}×
                      </Text>
                    </View>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`حذف قاعدة ${s.normalizedSender}`}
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

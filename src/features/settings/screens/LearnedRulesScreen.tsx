import React, { useMemo, useRef, useState } from "react";
import { View, Text, ScrollView, TextInput, TouchableOpacity, StatusBar } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { concentricRadius } from "../../../shared/utils/colors";
import { AmbientGlowBackground, AppHeader, Button, Card } from "../../../shared/ui";
import { useLearnedRulesScreen } from "../hooks/useLearnedRulesScreen";
import {
  filterMerchantRules,
  filterSenderRules,
  groupMerchantRulesByCategory,
  groupSenderRulesByWallet,
  normalizeRuleSearchQuery,
} from "../utils/learnedRulesGrouping";

export const LearnedRulesScreen: React.FC = () => {
  const { colors, glass, spacing, radius, typography, isDark } = useAppTheme();
  const {
    merchantRules,
    senderRules,
    wallets,
    categoriesMap,
    expenseCategories,
    editingMerchantRuleId,
    keywordInput,
    setKeywordInput,
    selectedCategoryId,
    setSelectedCategoryId,
    selectedWalletId,
    setSelectedWalletId,
    resetMerchantForm,
    handleStartEditMerchantRule,
    handleSaveMerchantRule,
    handleDeleteMerchantRule,
    editingSenderRuleId,
    senderInput,
    setSenderInput,
    senderWalletId,
    setSenderWalletId,
    senderCategoryId,
    setSenderCategoryId,
    resetSenderForm,
    handleStartEditSenderRule,
    handleSaveSenderRule,
    handleDeleteSenderRule,
    backfillRunning,
    backfillSummary,
    handleRunHistoryBackfill,
  } = useLearnedRulesScreen();

  const walletName = (id: string | null) =>
    id ? wallets.find((w) => w.id === id)?.name || "Wallet" : "Auto";
  const innerControlRadius = concentricRadius(radius.lg, spacing.md);

  // Accordion + search state. All groups start collapsed so the sender
  // options below stay reachable without scrolling every rule; an active
  // search force-expands the groups that contain matches.
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<ReadonlySet<string>>(new Set());
  const searching = normalizeRuleSearchQuery(searchQuery).length > 0;
  const toggleGroup = (key: string) =>
    setExpandedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const isGroupExpanded = (key: string) => searching || expandedGroupKeys.has(key);

  const categoryNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const cat of Object.values(categoriesMap)) {
      if (cat && !cat.deleted) map[cat.id] = cat.name;
    }
    return map;
  }, [categoriesMap]);
  const walletNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const w of wallets) map[w.id] = w.name;
    return map;
  }, [wallets]);

  const visibleMerchantRules = useMemo(
    () => filterMerchantRules(merchantRules, searchQuery, categoryNameById),
    [merchantRules, searchQuery, categoryNameById],
  );
  const merchantGroups = useMemo(
    () => groupMerchantRulesByCategory(visibleMerchantRules, categoryNameById),
    [visibleMerchantRules, categoryNameById],
  );
  const visibleSenderRules = useMemo(
    () => filterSenderRules(senderRules, searchQuery, walletNameById, categoryNameById),
    [senderRules, searchQuery, walletNameById, categoryNameById],
  );
  const senderGroups = useMemo(
    () => groupSenderRulesByWallet(visibleSenderRules, walletNameById),
    [visibleSenderRules, walletNameById],
  );

  // Editing a rule inside an expanded group fills a form that may be far
  // off-screen; scroll back to it so the tap visibly does something.
  const scrollRef = useRef<ScrollView>(null);
  const merchantFormY = useRef(0);
  const senderFormY = useRef(0);
  const scrollToForm = (y: number) =>
    scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.md), animated: true });

  const renderGroupHeader = (key: string, label: string, count: number) => {
    const expanded = isGroupExpanded(key);
    return (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${count} ${count === 1 ? "rule" : "rules"}`}
        accessibilityState={{ expanded }}
        onPress={() => toggleGroup(key)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}>
        <Text
          style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700", flex: 1 }]}
          numberOfLines={1}>
          {label}
        </Text>
        <View
          style={{
            minWidth: 28,
            alignItems: "center",
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: radius.pill,
            backgroundColor: colors.primaryContainer,
          }}>
          <Text style={[typography.caption, { color: colors.onPrimaryContainer, fontWeight: "700" }]}>
            {count}
          </Text>
        </View>
        <Ionicons
          name={expanded ? "chevron-up" : "chevron-down"}
          size={20}
          color={colors.onSurfaceVariant}
        />
      </TouchableOpacity>
    );
  };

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

        <ScrollView ref={scrollRef} contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: 80 }}>
          <Card variant="default" padding="medium">
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: 4 }]}>
              Learn From Past Transactions
            </Text>
            <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginBottom: spacing.sm }]}>
              Mine existing history for consistent merchant and sender patterns (minimum 3 entries and 70% agreement). Manual rules are never modified.
            </Text>
            <Button
              title={backfillRunning ? "Analyzing history..." : "Learn from my history"}
              onPress={handleRunHistoryBackfill}
              loading={backfillRunning}
              size="medium"
              fullWidth
            />
            {backfillSummary ? (
              <Text style={[typography.caption, { color: colors.primary, marginTop: spacing.sm }]}>
                {backfillSummary}
              </Text>
            ) : null}
          </Card>

          <View onLayout={(e) => { merchantFormY.current = e.nativeEvent.layout.y; }}>
          <Card variant="default" padding="medium">
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              {editingMerchantRuleId ? "Edit Merchant Rule" : "Add Manual Merchant Rule"}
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
                borderRadius: innerControlRadius,
                paddingHorizontal: 12,
                color: colors.onSurface,
                marginBottom: spacing.sm,
              }}
            />
            <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginBottom: 6 }]}>
              Category
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: spacing.sm }}>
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

            <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginBottom: 6 }]}>
              Wallet (optional)
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: spacing.md }}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Wallet Auto"
                onPress={() => setSelectedWalletId("")}
                style={{
                  minHeight: 40,
                  justifyContent: "center",
                  paddingHorizontal: 12,
                  borderRadius: radius.pill,
                  borderWidth: 1,
                  borderColor: selectedWalletId === "" ? colors.primary : glass.border,
                  backgroundColor: selectedWalletId === "" ? colors.primaryContainer : glass.surfaceElevated,
                }}>
                <Text style={{ color: selectedWalletId === "" ? colors.onPrimaryContainer : colors.onSurface, fontWeight: "600" }}>
                  Auto
                </Text>
              </TouchableOpacity>
              {wallets.map((w) => {
                const active = selectedWalletId === w.id;
                return (
                  <TouchableOpacity
                    key={w.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Select wallet ${w.name}`}
                    onPress={() => setSelectedWalletId(w.id)}
                    style={{
                      minHeight: 40,
                      justifyContent: "center",
                      paddingHorizontal: 12,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ color: active ? colors.onPrimaryContainer : colors.onSurface, fontWeight: "600" }}>
                      {w.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={{ flexDirection: "row", gap: 8 }}>
              {editingMerchantRuleId && (
                <View style={{ flex: 1 }}>
                  <Button title="Cancel" variant="secondary" onPress={resetMerchantForm} size="medium" fullWidth />
                </View>
              )}
              <View style={{ flex: 2 }}>
                <Button
                  title={editingMerchantRuleId ? "Update Rule" : "Save Rule"}
                  onPress={handleSaveMerchantRule}
                  size="medium"
                  fullWidth
                />
              </View>
            </View>
          </Card>

          </View>

          {(merchantRules.length > 0 || senderRules.length > 0) && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                minHeight: 48,
                borderWidth: 1,
                borderColor: glass.border,
                borderRadius: innerControlRadius,
                paddingHorizontal: 12,
                backgroundColor: glass.surfaceElevated,
              }}>
              <Ionicons name="search-outline" size={20} color={colors.onSurfaceVariant} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search rules by merchant, sender, category..."
                placeholderTextColor={colors.onSurfaceVariant}
                accessibilityLabel="Search learned rules"
                returnKeyType="search"
                style={{ flex: 1, minHeight: 48, color: colors.onSurface }}
              />
              {searching && (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Clear rule search"
                  onPress={() => setSearchQuery("")}
                  style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
                  <Ionicons name="close-circle" size={20} color={colors.onSurfaceVariant} />
                </TouchableOpacity>
              )}
            </View>
          )}

          <Text style={[typography.label, { color: colors.onSurfaceVariant }]}>
            Merchant Rules ({searching ? `${visibleMerchantRules.length} of ${merchantRules.length}` : merchantRules.length})
          </Text>
          {merchantRules.length === 0 ? (
            <Card variant="default" padding="medium">
              <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
                No learned rules yet. Whenever you categorize or edit a transaction, Financy learns it locally here.
              </Text>
            </Card>
          ) : merchantGroups.length === 0 ? (
            <Card variant="default" padding="medium">
              <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
                No merchant rules match "{searchQuery.trim()}".
              </Text>
            </Card>
          ) : (
            merchantGroups.map((group) => (
              <Card key={group.key} variant="default" padding="medium">
                {renderGroupHeader(group.key, group.label, group.rules.length)}
                {isGroupExpanded(group.key) &&
                  group.rules.map((rule) => (
                    <View
                      key={rule.id}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        borderTopWidth: 1,
                        borderTopColor: glass.border,
                        paddingVertical: spacing.xs,
                      }}>
                      <View style={{ flex: 1 }}>
                        <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                          {rule.displayKeyword}
                        </Text>
                        <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
                          Category: {rule.categoryId ? categoriesMap[rule.categoryId]?.name || "-" : "-"} · Wallet: {walletName(rule.walletId)} ·{" "}
                          {rule.source === "history"
                            ? `From ${rule.evidenceCount || rule.hitCount} past transactions`
                            : rule.source === "manual"
                              ? "Manual rule"
                              : `Learned (${rule.hitCount}x)`}
                        </Text>
                      </View>
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Edit rule ${rule.displayKeyword}`}
                        onPress={() => {
                          handleStartEditMerchantRule(rule);
                          scrollToForm(merchantFormY.current);
                        }}
                        style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
                        <Ionicons name="pencil-outline" size={20} color={colors.primary} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Delete rule ${rule.displayKeyword}`}
                        onPress={() => handleDeleteMerchantRule(rule.id)}
                        style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
                        <Ionicons name="trash-outline" size={20} color={colors.error} />
                      </TouchableOpacity>
                    </View>
                  ))}
              </Card>
            ))
          )}

          <View onLayout={(e) => { senderFormY.current = e.nativeEvent.layout.y; }}>
          <Card variant="default" padding="medium" style={{ marginTop: spacing.sm }}>
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              {editingSenderRuleId ? "Edit Bank / App Sender Rule" : "Add Bank / App Sender Rule"}
            </Text>
            <TextInput
              value={senderInput}
              onChangeText={setSenderInput}
              placeholder="e.g. CIB, NBE, or INSTAPAY"
              placeholderTextColor={colors.onSurfaceVariant}
              accessibilityLabel="Bank or app sender ID"
              style={{
                minHeight: 48,
                borderWidth: 1,
                borderColor: glass.border,
                borderRadius: innerControlRadius,
                paddingHorizontal: 12,
                color: colors.onSurface,
                marginBottom: spacing.sm,
              }}
            />
            <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginBottom: 6 }]}>
              Default Wallet
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: spacing.sm }}>
              {wallets.map((w) => {
                const active = senderWalletId === w.id;
                return (
                  <TouchableOpacity
                    key={w.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Sender wallet ${w.name}`}
                    onPress={() => setSenderWalletId(active ? "" : w.id)}
                    style={{
                      minHeight: 40,
                      justifyContent: "center",
                      paddingHorizontal: 12,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ color: active ? colors.onPrimaryContainer : colors.onSurface, fontWeight: "600" }}>
                      {w.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginBottom: 6 }]}>
              Default Category (optional)
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: spacing.md }}>
              {expenseCategories.map((cat) => {
                const active = senderCategoryId === cat.id;
                return (
                  <TouchableOpacity
                    key={cat.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Sender category ${cat.name}`}
                    onPress={() => setSenderCategoryId(active ? "" : cat.id)}
                    style={{
                      minHeight: 40,
                      justifyContent: "center",
                      paddingHorizontal: 12,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ color: active ? colors.onPrimaryContainer : colors.onSurface, fontWeight: "600" }}>
                      {cat.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {editingSenderRuleId && (
                <View style={{ flex: 1 }}>
                  <Button title="Cancel" variant="secondary" onPress={resetSenderForm} size="medium" fullWidth />
                </View>
              )}
              <View style={{ flex: 2 }}>
                <Button
                  title={editingSenderRuleId ? "Update Sender Rule" : "Save Sender Rule"}
                  onPress={handleSaveSenderRule}
                  size="medium"
                  fullWidth
                />
              </View>
            </View>
          </Card>

          </View>

          {senderRules.length > 0 && (
            <>
              <Text style={[typography.label, { color: colors.onSurfaceVariant, marginTop: spacing.sm }]}>
                Bank Sender Rules ({searching ? `${visibleSenderRules.length} of ${senderRules.length}` : senderRules.length})
              </Text>
              {senderGroups.length === 0 ? (
                <Card variant="default" padding="medium">
                  <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
                    No sender rules match "{searchQuery.trim()}".
                  </Text>
                </Card>
              ) : (
                senderGroups.map((group) => (
                  <Card key={group.key} variant="default" padding="medium">
                    {renderGroupHeader(group.key, group.label, group.rules.length)}
                    {isGroupExpanded(group.key) &&
                      group.rules.map((s) => (
                        <View
                          key={s.id}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            borderTopWidth: 1,
                            borderTopColor: glass.border,
                            paddingVertical: spacing.xs,
                          }}>
                          <View style={{ flex: 1 }}>
                            <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                              {s.normalizedSender}
                            </Text>
                            <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>
                              Wallet: {walletName(s.walletId)} · Category: {s.defaultCategoryId ? categoriesMap[s.defaultCategoryId]?.name || "-" : "Auto"} ·{" "}
                              {s.source === "history"
                                ? `From ${s.evidenceCount || s.hitCount} past transactions`
                                : s.source === "manual"
                                  ? "Manual rule"
                                  : `Learned (${s.hitCount}x)`}
                            </Text>
                          </View>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={`Edit sender rule ${s.normalizedSender}`}
                            onPress={() => {
                              handleStartEditSenderRule(s);
                              scrollToForm(senderFormY.current);
                            }}
                            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
                            <Ionicons name="pencil-outline" size={20} color={colors.primary} />
                          </TouchableOpacity>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={`Delete sender rule ${s.normalizedSender}`}
                            onPress={() => handleDeleteSenderRule(s.id)}
                            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
                            <Ionicons name="trash-outline" size={20} color={colors.error} />
                          </TouchableOpacity>
                        </View>
                      ))}
                  </Card>
                ))
              )}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
};

export default LearnedRulesScreen;

import { SectionHeading as SectionLabel } from "../../../shared/ui/SectionHeading";
import { ActionRow as SettingRow } from "../../../shared/ui/ActionRow";
import { SectionCard as GlassCard } from "../../../shared/ui/SectionCard";

import type { SettingsScreenController } from "../hooks/useSettingsScreen";

import { View, Text, ScrollView, TouchableOpacity, Platform } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";

import { Ionicons } from "@expo/vector-icons";
import { AnimatedPressable, Switch, useTabBarHeight } from "../../../shared/ui";

interface SettingsSectionsProps {
  settings: SettingsScreenController;
}
export function SettingsSections({ settings }: SettingsSectionsProps) {
  const {
    spacing,
    currencyCode,
    currencySymbol,
    typography,
    colors,
    glass,
    glow,
    fonts,
    isDark,
    accentPreset,
    accentPresets,
    selectAccentColor,
  } = useAppTheme();
  const tabBarHeight = useTabBarHeight();
  const {
    isGuest,
    user,
    setProfileNameInput,
    setShowProfileModal,
    handleSignOut,
    setShowCurrencyPicker,
    currentBillingDay,
    setBillingDayInput,
    setShowBillingDayPicker,
    handleToggleTheme,
    handleRefreshWidgetTheme,
    navigation,
    notifSettings,
    dismissedInsightsCount,
    handleRestoreDismissedInsights,
    handleReminderToggle,
    smsEnabled,
    handleSmsToggle,
    isOwner,
    aiStatus,
    handleOpenAiSettings,
    handleExportData,
    lastSyncSubtitle,
    handleSyncNow,
    setShowFirebaseCleanup,
  } = settings;

  return (<ScrollView contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingBottom: tabBarHeight + 100 }} showsVerticalScrollIndicator={false}>
    <SectionLabel text="ACCOUNT" />
    <GlassCard>
      <SettingRow
        icon="person-outline"
        title={
          isGuest
            ? user?.displayName || "Guest User"
            : user?.displayName || "Profile Information"
        }
        subtitle={
          isGuest
            ? "Guest Mode — Data stored locally on device only"
            : user?.email
              ? `Signed in as ${user.email}`
              : "Tap to customize your display name"
        }
        onPress={() => {
          setProfileNameInput(
            isGuest
              ? user?.displayName || "Guest User"
              : user?.displayName || "",
          );
          setShowProfileModal(true);
        }}
      />
      {isGuest && (
        <SettingRow
          icon="log-in-outline"
          title="Sign In / Create Account"
          subtitle="Leaves Guest Mode and deletes local guest data on this device"
          onPress={handleSignOut}
        />
      )}
    </GlassCard>

    <SectionLabel text="PREFERENCES" />
    <GlassCard>
      <SettingRow
        icon="cash-outline"
        title="Currency"
        subtitle={`Base currency for display (${currencyCode} • ${currencySymbol})`}
        rightElement={
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={[typography.bodyLarge, { color: colors.primary, fontWeight: "700", marginRight: 8 }]}>
              {currencyCode}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.onSurfaceVariant} />
          </View>
        }
        onPress={() => setShowCurrencyPicker(true)}
      />
      <SettingRow
        icon="calendar-outline"
        title="Billing Cycle"
        subtitle={`Starts on day ${currentBillingDay} of each month`}
        onPress={() => {
          setBillingDayInput(String(currentBillingDay));
          setShowBillingDayPicker(true);
        }}
      />
      <SettingRow
        icon={isDark ? "moon-outline" : "sunny-outline"}
        title="Dark Mode"
        subtitle={isDark ? "Active — Obsidian Glass dark theme" : "Disabled — Frosted Alabaster light theme"}
        rightElement={
          <Switch
            value={isDark}
            onValueChange={handleToggleTheme}
          />
        }
        onPress={() => handleToggleTheme(!isDark)}
      />
      <View
        style={{
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.md,
          borderTopWidth: 1,
          borderTopColor: glass.border,
          borderBottomWidth: 1,
          borderBottomColor: glass.border,
        }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <View>
            <Text style={[typography.bodyLarge, { color: colors.onSurface, fontFamily: fonts.medium }]}>
              Accent & Ambient Glow
            </Text>
            <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant, marginTop: 2 }]}>
              {accentPreset
                ? `Material 3 preset • ${accentPresets.find((p) => p.color === accentPreset)?.label ?? "Custom"}`
                : "Material 3 Dynamic • synced with device accent"}
            </Text>
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingVertical: 2 }}>
          {accentPresets.map((preset) => {
            const isSelected = accentPreset === preset.color;
            const swatchColor = preset.color === null ? glow.accentVibrant : preset.preview;
            return (
              <AnimatedPressable
                key={preset.id}
                scaleTo={0.94}
                haptic="tick"
                accessibilityRole="button"
                accessibilityLabel={`Accent color ${preset.label}`}
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  void selectAccentColor(preset.color).then(() => handleRefreshWidgetTheme());
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  borderRadius: 999,
                  backgroundColor: isSelected ? glow.accentGlowSoft : glass.surfaceElevated,
                  borderWidth: 1,
                  borderColor: isSelected ? glow.accentVibrant : glass.border,
                }}>
                <View
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 8,
                    backgroundColor: swatchColor,
                    alignItems: "center",
                    justifyContent: "center",
                  }}>
                  {preset.color === null ? (
                    <Ionicons name="sparkles" size={10} color="#FFFFFF" />
                  ) : isSelected ? (
                    <Ionicons name="checkmark" size={11} color="#FFFFFF" />
                  ) : null}
                </View>
                <Text
                  style={{
                    fontSize: 12,
                    fontFamily: isSelected ? fonts.bold : fonts.medium,
                    color: colors.onSurface,
                  }}>
                  {preset.label}
                </Text>
              </AnimatedPressable>
            );
          })}
        </ScrollView>
      </View>
      <SettingRow icon="apps-outline" title="Categories" subtitle="Manage transaction categories and icons" onPress={() => navigation.navigate("CategoryManagement")} />
      <SettingRow
        icon="wallet-outline"
        title="Wallets & Accounts"
        subtitle="Manage accounts, custom icons, and balances"
        onPress={() => navigation.navigate("WalletManagement")}
      />
      <SettingRow
        icon="notifications-outline"
        title="Smart Nudges"
        subtitle={
          notifSettings.transactionReminders
            ? "Enabled — smart timing with live numbers & quick actions"
            : "Paused — tap to configure and enable"
        }
        onPress={() => navigation.navigate("SmartNudges")}
      />
      {dismissedInsightsCount > 0 && (
        <SettingRow
          icon="refresh-outline"
          title="Restore hidden insights"
          subtitle={`${dismissedInsightsCount} hidden home insight${dismissedInsightsCount === 1 ? "" : "s"} — tap to show again`}
          onPress={handleRestoreDismissedInsights}
        />
      )}
      {Platform.OS === "android" && (
        <>
          <SettingRow
            icon="chatbubble-outline"
            title="SMS Transaction Detection"
            subtitle={smsEnabled ? "Active — listening for bank SMS" : "Disabled — tap to enable"}
            rightElement={
              <Switch
                value={smsEnabled}
                onValueChange={handleSmsToggle}
              />
            }
            onPress={() => handleSmsToggle(!smsEnabled)}
          />
          {smsEnabled && (
            <SettingRow
              icon="code-working-outline"
              title="SMS Detector Customization"
              subtitle="Customize bank senders, keywords & parsing rules"
              onPress={() => navigation.navigate("SmsSettings")}
            />
          )}
        </>
      )}
    </GlassCard>

    <SectionLabel text="AI ASSISTANT" />
    <GlassCard>
      <SettingRow
        icon="sparkles-outline"
        title="Learned Rules (Auto-Categorization)"
        subtitle="Edit or remove locally learned merchant & bank sender rules"
        onPress={() => navigation.navigate("LearnedRules")}
      />
      <SettingRow
        icon="sparkles-outline"
        title="Cloud AI Assistant"
        subtitle={
          isOwner
            ? (aiStatus.hasCustomKey
              ? `Active (Custom key • ${aiStatus.activeModel}${aiStatus.isFallbackModel ? " - Fallback" : ""})`
              : aiStatus.hasHostedKey
                ? "Hosted Gemini (sign-in required; secure server key)"
                : "Not configured — add a provider key")
            : (aiStatus.hasCustomKey
              ? "Personal provider key saved on this device"
              : "Hosted Gemini available after sign-in")
        }
        onPress={handleOpenAiSettings}
      />
    </GlassCard>

    <SectionLabel text="DATA" />
    <GlassCard>
      <SettingRow icon="download-outline" title="Export Data" subtitle="Download your transaction history (CSV/Excel)" onPress={handleExportData} />
      <SettingRow icon="document-attach-outline" title="Import Data" subtitle="Import transactions from CSV or Excel" onPress={() => navigation.navigate("Import")} />
      <SettingRow icon="cloud-upload-outline" title="Backup & Sync" subtitle={lastSyncSubtitle} onPress={handleSyncNow} />
      <SettingRow icon="shield-checkmark-outline" title="Cloud Diagnostics" subtitle="Read-only inspection (destructive cleanup disabled)" onPress={() => setShowFirebaseCleanup(true)} />
    </GlassCard>

    <SectionLabel text="ACCOUNT" />
    <GlassCard>
      <TouchableOpacity
        style={{ flexDirection: "row", alignItems: "center", paddingVertical: 12, paddingHorizontal: 16 }}
        onPress={handleSignOut}
      >
        <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.errorContainer, marginRight: 16 }}>
          <Ionicons name="log-out-outline" size={16} color={colors.error} />
        </View>
        <Text style={[typography.bodyLarge, { color: colors.error, fontWeight: "600" }]}>Sign Out</Text>
      </TouchableOpacity>
    </GlassCard>

  </ScrollView>);
}

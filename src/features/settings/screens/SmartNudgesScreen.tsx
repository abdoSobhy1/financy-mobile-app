import React from "react";
import { View, Text, ScrollView, TouchableOpacity, StatusBar } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { concentricRadius } from "../../../shared/utils/colors";
import { AmbientGlowBackground, AppHeader, Button, Card, Switch } from "../../../shared/ui";
import { useSmartNudgesScreen } from "../hooks/useSmartNudgesScreen";
import type { LockScreenDetailLevel, NudgeTone } from "../../../infrastructure/notifications/nudgeMessages";

const TONE_OPTIONS: Array<{ value: NudgeTone; label: string; desc: string }> = [
  { value: "calm", label: "Calm", desc: "Gentle, grounded reminders with minimal banter" },
  { value: "playful", label: "Playful", desc: "Warm, light, zero-guilt check-ins (Default)" },
  { value: "direct", label: "Direct", desc: "Crisp numbers and concise prompts" },
];

const DETAIL_OPTIONS: Array<{ value: LockScreenDetailLevel; label: string }> = [
  { value: "full", label: "Full with amounts" },
  { value: "minimal", label: "Minimal (hide amounts)" },
];

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

export const SmartNudgesScreen: React.FC = () => {
  const { colors, glass, spacing, radius, typography, isDark } = useAppTheme();
  const innerControlRadius = concentricRadius(radius.lg, spacing.md);
  const {
    settings,
    maxFitByQuietHours,
    stats,
    shouldAskFewerInApp,
    testing,
    handleToggleEnabled,
    handleToggleAiMessages,
    handleSetMaxPerDay,
    handleSetTone,
    handleSetLockScreenDetail,
    handleShiftQuietHour,
    handleSendTestNudge,
    handleReduceFrequencyPrompt,
  } = useSmartNudgesScreen();

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />
      <SafeAreaView edges={["top"]} style={{ flex: 1 }}>
        <AppHeader
          title="Smart Nudges"
          subtitle="Randomized, data-backed check-ins"
          showBack
          showSettings={false}
        />

        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: 80 }}>
          {shouldAskFewerInApp && (
            <Card variant="default" padding="medium" style={{ backgroundColor: colors.primaryContainer }}>
              <Text style={[typography.bodyLarge, { color: colors.onPrimaryContainer, fontWeight: "700" }]}>
                We noticed you dismissed 3 nudges in a row
              </Text>
              <Text style={[typography.bodySmall, { color: colors.onPrimaryContainer, marginTop: 4, marginBottom: spacing.sm }]}>
                We paused nudges for 3 days so we don't bother you. Would you like fewer daily reminders?
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button title="Yes, fewer" size="small" onPress={() => handleReduceFrequencyPrompt(true)} />
                <Button title="Keep current" size="small" variant="secondary" onPress={() => handleReduceFrequencyPrompt(false)} />
              </View>
            </Card>
          )}

          {/* Master toggle */}
          <Card variant="default" padding="medium">
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48 }}>
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                  Enable Smart Nudges
                </Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>
                  Delivered during your active hours with live numbers and quick actions
                </Text>
              </View>
              <Switch value={settings.enabled} onValueChange={handleToggleEnabled} />
            </View>
          </Card>

          {/* AI Arabic Spaced Messages toggle */}
          <Card variant="default" padding="medium">
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48 }}>
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                  AI Arabic Messages
                </Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>
                  Up to 3 personalized Arabic tips per day on Home and notifications (1 lightweight AI request/day)
                </Text>
              </View>
              <Switch
                value={settings.aiMessagesEnabled !== false}
                onValueChange={handleToggleAiMessages}
              />
            </View>
          </Card>

          {/* Max per day */}
          <Card variant="default" padding="medium">
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              Daily Cap (1 - 5)
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {[1, 2, 3, 4, 5].map((n) => {
                const active = settings.maxPerDay === n;
                return (
                  <TouchableOpacity
                    key={n}
                    accessibilityRole="button"
                    accessibilityLabel={`Maximum ${n} reminders per day`}
                    onPress={() => handleSetMaxPerDay(n)}
                    style={{
                      flex: 1,
                      minHeight: 48,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: innerControlRadius,
                      overflow: "hidden",
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ fontWeight: "700", fontSize: 16, color: active ? colors.onPrimaryContainer : colors.onSurface }}>
                      {n}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {maxFitByQuietHours < settings.maxPerDay && (
              <Text style={[typography.caption, { color: colors.onSurfaceVariant, marginTop: spacing.sm }]}>
                {maxFitByQuietHours === 0
                  ? "Your quiet hours currently block all reminders."
                  : `Your quiet hours allow up to ${maxFitByQuietHours} reminder${maxFitByQuietHours === 1 ? "" : "s"} a day.`}
              </Text>
            )}
          </Card>

          {/* Quiet hours */}
          <Card variant="default" padding="medium">
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              Quiet Hours (No notifications)
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
              <View style={{ flex: 1, alignItems: "center", gap: 6 }}>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>From</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Decrease quiet hours start"
                    onPress={() => handleShiftQuietHour("start", -1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: innerControlRadius, overflow: "hidden", backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>−</Text>
                  </TouchableOpacity>
                  <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                    {formatHour(settings.quietStartHour)}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Increase quiet hours start"
                    onPress={() => handleShiftQuietHour("start", 1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: innerControlRadius, overflow: "hidden", backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>
              <View style={{ flex: 1, alignItems: "center", gap: 6 }}>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>Until</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Decrease quiet hours end"
                    onPress={() => handleShiftQuietHour("end", -1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: innerControlRadius, overflow: "hidden", backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>−</Text>
                  </TouchableOpacity>
                  <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                    {formatHour(settings.quietEndHour)}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Increase quiet hours end"
                    onPress={() => handleShiftQuietHour("end", 1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: innerControlRadius, overflow: "hidden", backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Card>

          {/* Tone selector */}
          <Card variant="default" padding="medium" contentStyle={{ gap: spacing.xs }}>
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: 4 }]}>
              Message Tone
            </Text>
            {TONE_OPTIONS.map((opt) => {
              const active = settings.tone === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${opt.label} tone`}
                  onPress={() => handleSetTone(opt.value)}
                  style={{
                    minHeight: 52,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: innerControlRadius,
                    overflow: "hidden",
                    borderWidth: 1,
                    borderColor: active ? colors.primary : glass.border,
                    backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                  }}>
                  <Text style={{ fontWeight: "700", fontSize: 15, color: active ? colors.onPrimaryContainer : colors.onSurface }}>
                    {opt.label}
                  </Text>
                  <Text style={{ fontSize: 12, color: active ? colors.onPrimaryContainer : colors.onSurfaceVariant, marginTop: 2 }}>
                    {opt.desc}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </Card>

          {/* Lock screen detail level */}
          <Card variant="default" padding="medium">
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              Lock Screen Privacy (Secret wallets are always hidden)
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {DETAIL_OPTIONS.map((opt) => {
                const active = settings.lockScreenDetail === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    accessibilityRole="button"
                    accessibilityLabel={opt.label}
                    onPress={() => handleSetLockScreenDetail(opt.value)}
                    style={{
                      flex: 1,
                      minHeight: 48,
                      alignItems: "center",
                      justifyContent: "center",
                      paddingHorizontal: 8,
                      borderRadius: innerControlRadius,
                      overflow: "hidden",
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ fontWeight: "700", fontSize: 13, color: active ? colors.onPrimaryContainer : colors.onSurface, textAlign: "center" }}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </Card>

          {/* Stats */}
          <Card variant="default" padding="medium">
            <Text style={[typography.label, { color: colors.onSurface, marginBottom: spacing.sm }]}>
              Nudge Stats
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "space-around" }}>
              <View style={{ alignItems: "center" }}>
                <Text style={[typography.h3, { color: colors.onSurface }]}>{stats.sent}</Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>Sent</Text>
              </View>
              <View style={{ alignItems: "center" }}>
                <Text style={[typography.h3, { color: colors.primary }]}>{stats.actedOn}</Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>Acted on</Text>
              </View>
              <View style={{ alignItems: "center" }}>
                <Text style={[typography.h3, { color: colors.onSurface }]}>{stats.cleanDays}</Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>No-spend days</Text>
              </View>
            </View>
          </Card>

          {/* Test nudge button */}
          <Button
            title={testing ? "Sending..." : "Send Test Nudge Now"}
            onPress={handleSendTestNudge}
            loading={testing}
            size="large"
            fullWidth
          />
        </ScrollView>
      </SafeAreaView>
    </View>
  );
};

export default SmartNudgesScreen;

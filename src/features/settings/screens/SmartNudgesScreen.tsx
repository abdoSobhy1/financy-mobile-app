import React from "react";
import { View, Text, ScrollView, TouchableOpacity, StatusBar } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, AppHeader, Button, Card, Switch } from "../../../shared/ui";
import { useSmartNudgesScreen } from "../hooks/useSmartNudgesScreen";
import type { LockScreenDetailLevel, NudgeTone } from "../../../infrastructure/notifications/nudgeMessages";

const TONE_OPTIONS: Array<{ value: NudgeTone; label: string; desc: string }> = [
  { value: "calm", label: "هادي", desc: "رسائل هادية ومباشرة بدون هزار" },
  { value: "playful", label: "مرح", desc: "مصري دافي وخفيف (الافتراضي)" },
  { value: "direct", label: "صريح", desc: "أرقام واضحة وكلام مختصر جداً" },
];

const DETAIL_OPTIONS: Array<{ value: LockScreenDetailLevel; label: string }> = [
  { value: "full", label: "كامل بالأرقام" },
  { value: "minimal", label: "مختصر بدون أرقام" },
];

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

export const SmartNudgesScreen: React.FC = () => {
  const { colors, glass, spacing, radius, typography, isDark } = useAppTheme();
  const {
    settings,
    stats,
    shouldAskFewerInApp,
    testing,
    handleToggleEnabled,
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
          title="التنبيهات الذكية"
          subtitle="أوقات عشوائية ذكية بدل التذكير الثابت"
          showBack
          showSettings={false}
        />

        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: 80 }}>
          {shouldAskFewerInApp && (
            <Card variant="default" style={{ padding: spacing.md, backgroundColor: colors.primaryContainer }}>
              <Text style={[typography.bodyLarge, { color: colors.onPrimaryContainer, fontWeight: "700", textAlign: "right" }]}>
                لاحظنا إنك تجاهلت ٣ تنبيهات ورا بعض
              </Text>
              <Text style={[typography.bodySmall, { color: colors.onPrimaryContainer, textAlign: "right", marginTop: 4, marginBottom: spacing.sm }]}>
                أوقفنا التنبيهات ٣ أيام عشان ما نزعجكش. تحب نقلل عددها اليومي؟
              </Text>
              <View style={{ flexDirection: "row-reverse", gap: 8 }}>
                <Button title="أيوه قلّلها" size="small" onPress={() => handleReduceFrequencyPrompt(true)} />
                <Button title="خلّيها زي ما هي" size="small" variant="secondary" onPress={() => handleReduceFrequencyPrompt(false)} />
              </View>
            </Card>
          )}

          {/* Master toggle */}
          <Card variant="default" style={{ padding: spacing.md }}>
            <View style={{ flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", minHeight: 48 }}>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700", textAlign: "right" }]}>
                  تفعيل التنبيهات الذكية
                </Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant, textAlign: "right" }]}>
                  بتوصل في أوقات نشاطك بأرقام حقيقية وأزرار تسجيل فوري
                </Text>
              </View>
              <Switch value={settings.enabled} onValueChange={handleToggleEnabled} />
            </View>
          </Card>

          {/* Max per day */}
          <Card variant="default" style={{ padding: spacing.md }}>
            <Text style={[typography.label, { color: colors.onSurface, textAlign: "right", marginBottom: spacing.sm }]}>
              الحد الأقصى في اليوم (0 - 3)
            </Text>
            <View style={{ flexDirection: "row-reverse", gap: 8 }}>
              {[0, 1, 2, 3].map((n) => {
                const active = settings.maxPerDay === n;
                return (
                  <TouchableOpacity
                    key={n}
                    accessibilityRole="button"
                    accessibilityLabel={`حد أقصى ${n} تنبيهات في اليوم`}
                    onPress={() => handleSetMaxPerDay(n)}
                    style={{
                      flex: 1,
                      minHeight: 48,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: radius.md,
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
          </Card>

          {/* Quiet hours */}
          <Card variant="default" style={{ padding: spacing.md }}>
            <Text style={[typography.label, { color: colors.onSurface, textAlign: "right", marginBottom: spacing.sm }]}>
              ساعات الهدوء (ممنوع الإشعارات فيها)
            </Text>
            <View style={{ flexDirection: "row-reverse", justifyContent: "space-between", gap: 12 }}>
              <View style={{ flex: 1, alignItems: "center", gap: 6 }}>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>من الساعة</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="تقليل بداية ساعات الهدوء"
                    onPress={() => handleShiftQuietHour("start", -1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: radius.md, backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>−</Text>
                  </TouchableOpacity>
                  <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                    {formatHour(settings.quietStartHour)}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="زيادة بداية ساعات الهدوء"
                    onPress={() => handleShiftQuietHour("start", 1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: radius.md, backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>
              <View style={{ flex: 1, alignItems: "center", gap: 6 }}>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>لحد الساعة</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="تقليل نهاية ساعات الهدوء"
                    onPress={() => handleShiftQuietHour("end", -1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: radius.md, backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>−</Text>
                  </TouchableOpacity>
                  <Text style={[typography.bodyLarge, { color: colors.onSurface, fontWeight: "700" }]}>
                    {formatHour(settings.quietEndHour)}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="زيادة نهاية ساعات الهدوء"
                    onPress={() => handleShiftQuietHour("end", 1)}
                    style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: radius.md, backgroundColor: glass.surfaceElevated }}>
                    <Text style={{ color: colors.onSurface, fontSize: 18, fontWeight: "700" }}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Card>

          {/* Tone selector */}
          <Card variant="default" style={{ padding: spacing.md, gap: spacing.xs }}>
            <Text style={[typography.label, { color: colors.onSurface, textAlign: "right", marginBottom: 4 }]}>
              أسلوب الرسائل
            </Text>
            {TONE_OPTIONS.map((opt) => {
              const active = settings.tone === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  accessibilityRole="button"
                  accessibilityLabel={`اختيار أسلوب ${opt.label}`}
                  onPress={() => handleSetTone(opt.value)}
                  style={{
                    minHeight: 52,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: active ? colors.primary : glass.border,
                    backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                  }}>
                  <Text style={{ fontWeight: "700", fontSize: 15, color: active ? colors.onPrimaryContainer : colors.onSurface, textAlign: "right" }}>
                    {opt.label}
                  </Text>
                  <Text style={{ fontSize: 12, color: active ? colors.onPrimaryContainer : colors.onSurfaceVariant, textAlign: "right", marginTop: 2 }}>
                    {opt.desc}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </Card>

          {/* Lock screen detail level */}
          <Card variant="default" style={{ padding: spacing.md }}>
            <Text style={[typography.label, { color: colors.onSurface, textAlign: "right", marginBottom: spacing.sm }]}>
              تفاصيل شاشة القفل (المحافظ السرية لا تظهر أبداً)
            </Text>
            <View style={{ flexDirection: "row-reverse", gap: 8 }}>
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
                      borderRadius: radius.md,
                      borderWidth: 1,
                      borderColor: active ? colors.primary : glass.border,
                      backgroundColor: active ? colors.primaryContainer : glass.surfaceElevated,
                    }}>
                    <Text style={{ fontWeight: "700", color: active ? colors.onPrimaryContainer : colors.onSurface }}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </Card>

          {/* Stats */}
          <Card variant="default" style={{ padding: spacing.md }}>
            <Text style={[typography.label, { color: colors.onSurface, textAlign: "right", marginBottom: spacing.sm }]}>
              إحصائيات التنبيهات
            </Text>
            <View style={{ flexDirection: "row-reverse", justifyContent: "space-around" }}>
              <View style={{ alignItems: "center" }}>
                <Text style={[typography.h3, { color: colors.onSurface }]}>{stats.sent}</Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>أُرسلت</Text>
              </View>
              <View style={{ alignItems: "center" }}>
                <Text style={[typography.h3, { color: colors.primary }]}>{stats.actedOn}</Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>تفاعلت معها</Text>
              </View>
              <View style={{ alignItems: "center" }}>
                <Text style={[typography.h3, { color: colors.onSurface }]}>{stats.cleanDays}</Text>
                <Text style={[typography.caption, { color: colors.onSurfaceVariant }]}>أيام بدون مصاريف</Text>
              </View>
            </View>
          </Card>

          {/* Test nudge button */}
          <Button
            title={testing ? "جاري الإرسال..." : "جرّب إشعار دلوقتي"}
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

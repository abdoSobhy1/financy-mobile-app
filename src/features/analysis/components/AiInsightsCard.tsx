import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";
import { formatRelativeTime } from "../../../shared/utils";
import type { AiAnalysisController } from "../hooks/useAiAnalysis";
import type {
  AiHealthStatus,
  AiInsightTone,
} from "../services/aiAnalysisService";
import { FormattedAiText } from "./FormattedAiText";

interface AiInsightsCardProps {
  aiAnalysis: AiAnalysisController;
  onOpenChat?: () => void;
}

export function AiInsightsCard({ aiAnalysis, onOpenChat }: AiInsightsCardProps) {
  const { colors, glass, glow, typography, isDark, categoryPalette } = useAppTheme();

  if (!aiAnalysis.isAvailable) {
    return null;
  }

  const {
    periodLabel,
    periodRangeText,
    analysis,
    isGenerating,
    isStale,
    error,
    language,
    includeSecretVaults,
    hasSecretWallets,
    generate,
    setLanguage,
    toggleIncludeSecretVaults,
  } = aiAnalysis;

  // UI chrome stays in English; only the AI-generated response follows `language` (default: Arabic)
  const isArabicContent = language === "ar";
  const contentTextAlign = isArabicContent ? "right" : "left";
  const contentWritingDirection = isArabicContent ? "rtl" : "ltr";

  const getHealthBadgeStyle = (status: AiHealthStatus) => {
    if (status === "healthy") {
      return {
        bg: isDark ? categoryPalette.green.dark : categoryPalette.green.light,
        fg: isDark
          ? categoryPalette.green.iconDark
          : categoryPalette.green.iconLight,
        label: "Healthy",
      };
    }
    if (status === "critical") {
      return {
        bg: colors.errorContainer,
        fg: colors.onErrorContainer,
        label: "Needs Attention",
      };
    }
    return {
      bg: isDark ? categoryPalette.orange.dark : categoryPalette.orange.light,
      fg: isDark
        ? categoryPalette.orange.iconDark
        : categoryPalette.orange.iconLight,
      label: "Watch",
    };
  };

  const getToneVisuals = (tone: AiInsightTone) => {
    switch (tone) {
      case "positive":
        return {
          icon: "trending-up-outline" as const,
          color: isDark
            ? categoryPalette.green.iconDark
            : categoryPalette.green.iconLight,
          bg: isDark ? categoryPalette.green.dark : categoryPalette.green.light,
        };
      case "warning":
        return {
          icon: "alert-circle-outline" as const,
          color: isDark
            ? categoryPalette.orange.iconDark
            : categoryPalette.orange.iconLight,
          bg: isDark
            ? categoryPalette.orange.dark
            : categoryPalette.orange.light,
        };
      case "alert":
        return {
          icon: "warning-outline" as const,
          color: colors.error,
          bg: colors.errorContainer,
        };
      default:
        return {
          icon: "bulb-outline" as const,
          color: colors.primary,
          bg: colors.primaryContainer,
        };
    }
  };

  const healthBadge = analysis
    ? getHealthBadgeStyle(analysis.healthStatus)
    : null;

  return (
    <Card variant="glass" padding="large" borderRadius={24} style={{ marginBottom: 20 }}>
      {/* Header Row (Always English UI) */}
      <View style={localStyles.headerRow}>
        <View style={localStyles.titleGroup}>
          <View
            style={[
              localStyles.sparkleBadge,
              { backgroundColor: colors.primaryContainer },
            ]}
          >
            <Ionicons
              name="analytics-outline"
              size={17}
              color={colors.onPrimaryContainer}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[typography.h3, { color: colors.onBackground }]}>
              Financial insights
            </Text>
            <Text
              style={[
                typography.bodySmall,
                { color: colors.onSurfaceVariant, fontSize: 12.5, marginTop: 1 },
              ]}
              numberOfLines={1}
            >
              {periodLabel}, {periodRangeText}
            </Text>
          </View>
        </View>

        {/* AI Output Language Switcher (AR default / EN) + Refresh */}
        <View style={localStyles.headerActions}>
          <View
            style={[
              localStyles.langSwitch,
              {
                backgroundColor: colors.surfaceVariant,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Arabic insights"
              accessibilityState={{ selected: language === "ar" }}
              hitSlop={{ top: 8, bottom: 8, left: 4, right: 2 }}
              onPress={() => setLanguage("ar")}
              style={[
                localStyles.langBtn,
                language === "ar" && { backgroundColor: colors.primary },
              ]}
            >
              <Text
                style={[
                  localStyles.langText,
                  {
                    color:
                      language === "ar"
                        ? colors.onPrimary
                        : colors.onSurfaceVariant,
                  },
                ]}
              >
                AR
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="English insights"
              accessibilityState={{ selected: language === "en" }}
              hitSlop={{ top: 8, bottom: 8, left: 2, right: 4 }}
              onPress={() => setLanguage("en")}
              style={[
                localStyles.langBtn,
                language === "en" && { backgroundColor: colors.primary },
              ]}
            >
              <Text
                style={[
                  localStyles.langText,
                  {
                    color:
                      language === "en"
                        ? colors.onPrimary
                        : colors.onSurfaceVariant,
                  },
                ]}
              >
                EN
              </Text>
            </TouchableOpacity>
          </View>

          {analysis && (
            <TouchableOpacity
              onPress={generate}
              disabled={isGenerating}
              accessibilityLabel="Refresh AI analysis"
              style={[
                localStyles.iconButton,
                { backgroundColor: colors.surfaceVariant },
              ]}
            >
              {isGenerating ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="refresh" size={17} color={colors.primary} />
              )}
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Error Banner */}
      {error ? (
        <View
          style={[
            localStyles.errorBanner,
            { backgroundColor: colors.errorContainer },
          ]}
        >
          <Ionicons
            name="alert-circle"
            size={18}
            color={colors.onErrorContainer}
          />
          <Text
            style={[
              localStyles.errorText,
              { color: colors.onErrorContainer, flex: 1 },
            ]}
          >
            {error}
          </Text>
          <TouchableOpacity onPress={generate} disabled={isGenerating}>
            <Text
              style={[
                typography.label,
                { color: colors.onErrorContainer, fontSize: 13 },
              ]}
            >
              Retry
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Loading State */}
      {isGenerating && !analysis ? (
        <View style={localStyles.loadingBox}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text
            style={[
              localStyles.loadingText,
              { color: colors.onSurfaceVariant },
            ]}
          >
            Analyzing {periodLabel}...
          </Text>
        </View>
      ) : null}

      {/* Empty CTA */}
      {!analysis && !isGenerating ? (
        <View style={localStyles.emptyBox}>
          <Text
            style={[
              localStyles.emptyDescription,
              { color: colors.onSurfaceVariant },
            ]}
          >
            Get an in-depth review for {periodLabel}: cash-flow breakdown,
            burn-rate outlook, spending shifts, and practical advice (AI reply
            in {isArabicContent ? "Arabic" : "English"}).
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Analyze ${periodLabel}`}
            onPress={generate}
            activeOpacity={0.85}
            style={[
              localStyles.primaryButton,
              { backgroundColor: colors.primary },
            ]}
          >
            <Ionicons name="analytics-outline" size={17} color={colors.onPrimary} />
            <Text
              style={[
                localStyles.primaryButtonText,
                { color: colors.onPrimary },
              ]}
            >
              Analyze {periodLabel}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* AI Generated Content */}
      {analysis ? (
        <View style={{ gap: 14 }}>
          {/* Health Score + Headline + Executive Summary */}
          <View
            style={[
              localStyles.summaryBlock,
              {
                backgroundColor: colors.surfaceVariant,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <View style={localStyles.healthRow}>
              {healthBadge ? (
                <View
                  style={[
                    localStyles.healthPill,
                    { backgroundColor: healthBadge.bg },
                  ]}
                >
                  <Text
                    style={[
                      localStyles.healthPillText,
                      { color: healthBadge.fg },
                    ]}
                  >
                    {healthBadge.label} • {analysis.healthScore}/100
                  </Text>
                </View>
              ) : null}

              {isStale ? (
                <TouchableOpacity onPress={generate} disabled={isGenerating}>
                  <Text
                    style={[
                      localStyles.staleText,
                      { color: colors.primary },
                    ]}
                  >
                    Data updated • Refresh
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <View style={{ marginTop: 12 }}>
              <FormattedAiText
                text={analysis.headline}
                color={colors.onBackground}
                accentColor={colors.primary}
                isRtl={isArabicContent}
                style={localStyles.headlineText}
              />
            </View>

            {analysis.summary ? (
              <View style={{ marginTop: 8 }}>
                <FormattedAiText
                  text={analysis.summary}
                  color={colors.onSurface}
                  accentColor={colors.primary}
                  isRtl={isArabicContent}
                  style={localStyles.summaryText}
                />
              </View>
            ) : null}

            {analysis.forecastNote ? (
              <View
                style={[
                  localStyles.forecastStrip,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.outlineVariant,
                  },
                ]}
              >
                <View style={localStyles.forecastLabelRow}>
                  <Ionicons
                    name="pulse-outline"
                    size={15}
                    color={colors.primary}
                  />
                  <Text
                    style={[
                      localStyles.forecastLabel,
                      { color: colors.primary },
                    ]}
                  >
                    {periodLabel === "This Month"
                      ? "Pacing & Forecast"
                      : periodLabel === "Last Month"
                        ? "Month Outlook"
                        : "3-Month Trajectory"}
                  </Text>
                </View>
                <FormattedAiText
                  text={analysis.forecastNote}
                  color={colors.onBackground}
                  accentColor={colors.primary}
                  isRtl={isArabicContent}
                  style={localStyles.forecastBody}
                />
              </View>
            ) : null}
          </View>

          {/* Key Insights */}
          {analysis.insights.length > 0 ? (
            <View style={{ gap: 12 }}>
              <Text
                style={[
                  localStyles.sectionLabel,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                KEY INSIGHTS
              </Text>
              {analysis.insights.map((item) => {
                const visuals = getToneVisuals(item.tone);
                return (
                  <View
                    key={item.id}
                    style={[
                      localStyles.insightRow,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.outlineVariant,
                      },
                      isArabicContent && { flexDirection: "row-reverse" },
                    ]}
                  >
                    <View
                      style={[
                        localStyles.insightIconWrap,
                        { backgroundColor: visuals.bg },
                      ]}
                    >
                      <Ionicons
                        name={visuals.icon}
                        size={18}
                        color={visuals.color}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <View
                        style={[
                          localStyles.insightTitleRow,
                          isArabicContent && { flexDirection: "row-reverse" },
                        ]}
                      >
                        <Text
                          style={[
                            localStyles.insightTitle,
                            {
                              color: colors.onBackground,
                              flex: 1,
                              textAlign: contentTextAlign,
                              writingDirection: contentWritingDirection,
                            },
                          ]}
                        >
                          {item.title}
                        </Text>
                        {item.metric ? (
                          <View
                            style={[
                              localStyles.metricBadge,
                              { backgroundColor: visuals.bg },
                            ]}
                          >
                            <Text
                              style={[
                                localStyles.metricText,
                                { color: visuals.color },
                              ]}
                            >
                              {item.metric}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <View style={{ marginTop: 6 }}>
                        <FormattedAiText
                          text={item.detail}
                          color={colors.onSurfaceVariant}
                          accentColor={colors.primary}
                          isRtl={isArabicContent}
                          style={localStyles.insightDetail}
                        />
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {/* Actionable Advice */}
          {analysis.actionItems.length > 0 ? (
            <View
              style={[
                localStyles.actionsBox,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <View style={localStyles.actionsHeaderRow}>
                <Ionicons
                  name="checkmark-done-circle-outline"
                  size={17}
                  color={colors.primary}
                />
                <Text
                  style={[
                    localStyles.actionsHeader,
                    { color: colors.onBackground },
                  ]}
                >
                  Actionable Advice
                </Text>
              </View>
              <View style={{ gap: 10 }}>
                {analysis.actionItems.map((action, index) => (
                  <View
                    key={`action_${index}`}
                    style={[
                      localStyles.actionRow,
                      isArabicContent && { flexDirection: "row-reverse" },
                    ]}
                  >
                    <View
                      style={[
                        localStyles.actionIndexBadge,
                        { backgroundColor: colors.primaryContainer },
                      ]}
                    >
                      <Text
                        style={[
                          localStyles.actionIndexText,
                          { color: colors.onPrimaryContainer },
                        ]}
                      >
                        {index + 1}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <FormattedAiText
                        text={action}
                        color={colors.onSurface}
                        accentColor={colors.primary}
                        isRtl={isArabicContent}
                        style={localStyles.actionText}
                      />
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Ask AI Chat CTA */}
      {onOpenChat ? (
        <TouchableOpacity
          onPress={onOpenChat}
          activeOpacity={0.8}
          style={[
            localStyles.chatCtaButton,
            {
              backgroundColor: colors.surfaceVariant,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
          <Ionicons
            name="chatbubble-ellipses-outline"
            size={17}
            color={colors.primary}
          />
          <Text
            style={[
              localStyles.chatCtaText,
              { color: colors.onBackground },
            ]}
          >
            Ask Financy AI about {periodLabel}
          </Text>
          <Ionicons
            name="chevron-forward"
            size={16}
            color={colors.onSurfaceVariant}
          />
        </TouchableOpacity>
      ) : null}

      {/* Footer: Privacy Scope & Timestamp (English UI) */}
      <View
        style={[
          localStyles.footerRow,
          { borderTopColor: colors.outlineVariant },
        ]}
      >
        {hasSecretWallets ? (
          <TouchableOpacity
            onPress={toggleIncludeSecretVaults}
            style={localStyles.privacyToggle}
          >
            <Ionicons
              name={
                includeSecretVaults
                  ? "lock-open-outline"
                  : "lock-closed-outline"
              }
              size={14}
              color={
                includeSecretVaults ? colors.primary : colors.onSurfaceVariant
              }
            />
            <Text
              style={[
                localStyles.footerText,
                {
                  color: includeSecretVaults
                    ? colors.primary
                    : colors.onSurfaceVariant,
                  marginLeft: 5,
                },
              ]}
            >
              {includeSecretVaults
                ? "Secret vaults included"
                : "Secret vaults excluded"}
            </Text>
          </TouchableOpacity>
        ) : (
          <View style={localStyles.privacyToggle}>
            <Ionicons
              name="shield-checkmark-outline"
              size={14}
              color={colors.onSurfaceVariant}
            />
            <Text
              style={[
                localStyles.footerText,
                { color: colors.onSurfaceVariant, marginLeft: 5 },
              ]}
            >
              Cached offline
            </Text>
          </View>
        )}

        {analysis?.generatedAt ? (
          <Text
            style={[
              localStyles.footerText,
              { color: colors.onSurfaceVariant },
            ]}
          >
            Updated {formatRelativeTime(analysis.generatedAt)}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

const localStyles = StyleSheet.create({
  card: {
    padding: 20,
    borderRadius: 24,
    borderWidth: 1,
    marginBottom: 20,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
    gap: 10,
  },
  titleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  sparkleBadge: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  langSwitch: {
    flexDirection: "row",
    borderRadius: 999,
    borderWidth: 1,
    padding: 2,
  },
  langBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  langText: {
    fontSize: 11.5,
    fontWeight: "700",
  },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 14,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  loadingBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
  },
  loadingText: {
    fontSize: 14.5,
    marginTop: 10,
  },
  emptyBox: {
    paddingVertical: 4,
  },
  emptyDescription: {
    fontSize: 14.5,
    lineHeight: 22,
    marginBottom: 16,
  },
  primaryButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 13,
    paddingHorizontal: 18,
    borderRadius: 14,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: "700",
    marginLeft: 8,
  },
  summaryBlock: {
    padding: 16,
    borderRadius: 18,
    borderWidth: 1,
  },
  healthRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  healthPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  healthPillText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  staleText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  headlineText: {
    fontSize: 18,
    lineHeight: 26,
    fontWeight: "700",
  },
  summaryText: {
    fontSize: 15,
    lineHeight: 24,
  },
  forecastStrip: {
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 12,
    gap: 6,
  },
  forecastLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  forecastLabel: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  forecastBody: {
    fontSize: 14.5,
    lineHeight: 22,
  },
  sectionLabel: {
    fontSize: 11.5,
    fontWeight: "700",
    letterSpacing: 0.8,
    marginTop: 2,
  },
  insightRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  insightIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  insightTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  insightTitle: {
    fontSize: 15.5,
    lineHeight: 23,
    fontWeight: "700",
  },
  metricBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  metricText: {
    fontSize: 12,
    fontWeight: "700",
  },
  insightDetail: {
    fontSize: 14.5,
    lineHeight: 23,
  },
  actionsBox: {
    padding: 16,
    borderRadius: 18,
    borderWidth: 1,
  },
  actionsHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginBottom: 12,
  },
  actionsHeader: {
    fontSize: 15,
    fontWeight: "700",
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  actionIndexBadge: {
    width: 22,
    height: 22,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  actionIndexText: {
    fontSize: 12,
    fontWeight: "700",
  },
  actionText: {
    fontSize: 14.5,
    lineHeight: 23,
  },
  chatCtaButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 14,
  },
  chatCtaText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  privacyToggle: {
    flexDirection: "row",
    alignItems: "center",
  },
  footerText: {
    fontSize: 12,
  },
});

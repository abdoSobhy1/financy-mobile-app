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
import type { AiChatMessage } from "../services/aiChatService";
import { FormattedAiText } from "./FormattedAiText";

interface AiChatBubbleProps {
  message: AiChatMessage;
  showFollowUps: boolean;
  disabled?: boolean;
  isSpeaking?: boolean;
  isLoadingSpeech?: boolean;
  onToggleSpeak?: (message: AiChatMessage) => void;
  onRetry?: (message: AiChatMessage) => void;
  onSelectFollowUp: (prompt: string) => void;
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export function AiChatBubble({
  message,
  showFollowUps,
  disabled = false,
  isSpeaking = false,
  isLoadingSpeech = false,
  onToggleSpeak,
  onRetry,
  onSelectFollowUp,
}: AiChatBubbleProps) {
  const { colors } = useAppTheme();
  const isUser = message.role === "user";
  const isRtl = containsArabic(message.text) || message.language === "ar";
  const textAlign = isRtl ? "right" : "left";
  const writingDirection = isRtl ? "rtl" : "ltr";

  if (isUser) {
    return (
      <View style={styles.userRow}>
        <View
          style={[
            styles.userBubble,
            { backgroundColor: colors.primary },
          ]}
        >
          <Text
            style={[
              styles.userText,
              {
                color: colors.onPrimary,
                textAlign,
                writingDirection,
              },
            ]}
          >
            {message.text}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.assistantRow}>
      <View
        style={[
          styles.assistantAvatar,
          {
            backgroundColor: message.isError
              ? colors.errorContainer
              : colors.primaryContainer,
          },
        ]}
      >
        <Ionicons
          name={message.isError ? "alert-circle" : "sparkles"}
          size={15}
          color={
            message.isError
              ? colors.onErrorContainer
              : colors.onPrimaryContainer
          }
        />
      </View>

      <View style={styles.assistantColumn}>
        <View
          style={[
            styles.assistantBubble,
            {
              backgroundColor: message.isError
                ? colors.errorContainer
                : colors.surface,
              borderColor: message.isError
                ? colors.error
                : colors.outlineVariant,
            },
          ]}
        >
          <View style={styles.bubbleTopRow}>
            {message.toolsUsed && message.toolsUsed.length > 0 ? (
              <View
                style={[
                  styles.toolBadge,
                  { backgroundColor: colors.surfaceVariant },
                ]}
              >
                <Ionicons
                  name="server-outline"
                  size={12}
                  color={colors.primary}
                />
                <Text
                  style={[
                    styles.toolBadgeText,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Verified from local records
                </Text>
              </View>
            ) : (
              <View />
            )}

            {!message.isError && onToggleSpeak ? (
              <TouchableOpacity
                onPress={() => onToggleSpeak(message)}
                activeOpacity={0.75}
                accessibilityLabel={isSpeaking ? "Stop voice playback" : "Listen to reply"}
                style={[
                  styles.speakBtn,
                  {
                    backgroundColor: isSpeaking
                      ? colors.primaryContainer
                      : colors.surfaceVariant,
                  },
                ]}
              >
                {isLoadingSpeech ? (
                  <ActivityIndicator size={12} color={colors.primary} />
                ) : (
                  <Ionicons
                    name={isSpeaking ? "stop" : "volume-medium-outline"}
                    size={14}
                    color={
                      isSpeaking
                        ? colors.onPrimaryContainer
                        : colors.onSurfaceVariant
                    }
                  />
                )}
                <Text
                  style={[
                    styles.speakBtnText,
                    {
                      color: isSpeaking
                        ? colors.onPrimaryContainer
                        : colors.onSurfaceVariant,
                    },
                  ]}
                >
                  {isLoadingSpeech
                    ? "Loading..."
                    : isSpeaking
                      ? "Stop"
                      : "Listen"}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>

          <FormattedAiText
            text={message.text}
            color={
              message.isError
                ? colors.onErrorContainer
                : colors.onBackground
            }
            accentColor={colors.primary}
            codeBackgroundColor={colors.surfaceVariant}
            isRtl={isRtl}
            style={styles.assistantText}
          />

          {message.isError && onRetry ? (
            <TouchableOpacity
              onPress={() => onRetry(message)}
              disabled={disabled}
              activeOpacity={0.8}
              style={[
                styles.retryBtn,
                {
                  backgroundColor: colors.error,
                  opacity: disabled ? 0.6 : 1,
                },
              ]}
            >
              <Ionicons name="refresh" size={15} color={colors.onError} />
              <Text style={[styles.retryBtnText, { color: colors.onError }]}>
                Retry
              </Text>
            </TouchableOpacity>
          ) : null}

          {message.highlights && message.highlights.length > 0 ? (
            <View style={styles.highlightsWrap}>
              {message.highlights.map((item, idx) => (
                <View
                  key={`hl_${idx}`}
                  style={[
                    styles.highlightChip,
                    {
                      backgroundColor: colors.surfaceVariant,
                      borderColor: colors.outlineVariant,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.highlightLabel,
                      { color: colors.onSurfaceVariant },
                    ]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                  <Text
                    style={[
                      styles.highlightValue,
                      { color: colors.onBackground },
                    ]}
                    numberOfLines={1}
                  >
                    {item.value}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {showFollowUps && message.followUps && message.followUps.length > 0 ? (
          <View style={styles.followUpsWrap}>
            {message.followUps.map((prompt, idx) => {
              const promptRtl = containsArabic(prompt);
              return (
                <TouchableOpacity
                  key={`fu_${idx}`}
                  disabled={disabled}
                  activeOpacity={0.75}
                  onPress={() => onSelectFollowUp(prompt)}
                  style={[
                    styles.followUpChip,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.outlineVariant,
                    },
                  ]}
                >
                  <Ionicons
                    name="return-down-forward-outline"
                    size={14}
                    color={colors.primary}
                  />
                  <Text
                    style={[
                      styles.followUpText,
                      {
                        color: colors.onSurface,
                        textAlign: promptRtl ? "right" : "left",
                        writingDirection: promptRtl ? "rtl" : "ltr",
                      },
                    ]}
                  >
                    {prompt}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  userRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginBottom: 14,
  },
  userBubble: {
    maxWidth: "82%",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 20,
    borderBottomRightRadius: 6,
  },
  userText: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: "500",
  },
  assistantRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    marginBottom: 16,
  },
  assistantAvatar: {
    width: 30,
    height: 30,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  assistantColumn: {
    flex: 1,
    maxWidth: "88%",
  },
  assistantBubble: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 20,
    borderTopLeftRadius: 6,
    borderWidth: 1,
  },
  bubbleTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
  },
  toolBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  toolBadgeText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  speakBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  speakBtnText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  assistantText: {
    fontSize: 15,
    lineHeight: 24,
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    marginTop: 12,
  },
  retryBtnText: {
    fontSize: 13,
    fontWeight: "700",
  },
  highlightsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  highlightChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
  },
  highlightLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  highlightValue: {
    fontSize: 13.5,
    fontWeight: "700",
    marginTop: 1,
  },
  followUpsWrap: {
    gap: 8,
    marginTop: 10,
  },
  followUpChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  followUpText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 20,
    fontWeight: "500",
  },
});

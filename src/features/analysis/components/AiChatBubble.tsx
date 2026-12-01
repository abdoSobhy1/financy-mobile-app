import React, { useState } from "react";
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
import { VoiceNotePlayer } from "./VoiceNotePlayer";

interface AiChatBubbleProps {
  message: AiChatMessage;
  isLastMessage: boolean;
  showFollowUps: boolean;
  disabled?: boolean;
  isStreamingText?: boolean;
  isStreamingVoice?: boolean;
  isPlayingAudio?: boolean;
  isLoadingSpeech?: boolean;
  playbackPositionMs?: number;
  playbackDurationMs?: number;
  onTogglePlayVoice?: (message: AiChatMessage) => void;
  onSeekVoice?: (message: AiChatMessage, positionMs: number) => void;
  onSkipVoice?: (message: AiChatMessage, deltaMs: number) => void;
  onRetry?: (message: AiChatMessage) => void;
  onSelectFollowUp: (prompt: string) => void;
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export function AiChatBubble({
  message,
  isLastMessage,
  showFollowUps,
  disabled = false,
  isStreamingText = false,
  isStreamingVoice = false,
  isPlayingAudio = false,
  isLoadingSpeech = false,
  playbackPositionMs = 0,
  playbackDurationMs = 0,
  onTogglePlayVoice,
  onSeekVoice,
  onSkipVoice,
  onRetry,
  onSelectFollowUp,
}: AiChatBubbleProps) {
  const { colors } = useAppTheme();
  const isUser = message.role === "user";
  const hasVoicePlayer = Boolean(
    message.audioUri || message.isVoiceMessage || isStreamingVoice,
  );

  // User voice bubbles start with transcript collapsed; AI voice bubbles show transcript open (collapsible anytime)
  const [transcriptExpanded, setTranscriptExpanded] = useState(!isUser);

  const isRtl = containsArabic(message.text) || message.language === "ar";
  const textAlign = isRtl ? "right" : "left";
  const writingDirection = isRtl ? "rtl" : "ltr";

  const effectiveDurationMs =
    playbackDurationMs > 0
      ? playbackDurationMs
      : message.audioDurationMs || 0;
  const effectivePositionMs =
    isPlayingAudio || playbackPositionMs > 0 ? playbackPositionMs : 0;

  if (isUser) {
    if (message.audioUri || message.isVoiceMessage) {
      const hasTranscript =
        Boolean(message.text?.trim()) && message.text.trim() !== "Voice message";
      return (
        <View style={styles.userRow}>
          <View
            style={[
              styles.userBubble,
              styles.userVoiceBubble,
              { backgroundColor: colors.primary },
            ]}
          >
            <VoiceNotePlayer
              variant="user"
              isPlaying={isPlayingAudio}
              hasAudioFile={Boolean(message.audioUri)}
              positionMs={effectivePositionMs}
              durationMs={effectiveDurationMs}
              primaryColor={colors.primary}
              onPrimaryColor={colors.onPrimary}
              surfaceColor={colors.surface}
              onSurfaceColor={colors.onSurface}
              mutedColor={colors.onSurfaceVariant}
              trackBgColor={colors.surfaceVariant}
              onTogglePlay={() => onTogglePlayVoice?.(message)}
              onSeekToMs={(ms) => onSeekVoice?.(message, ms)}
              onSkipByMs={(delta) => onSkipVoice?.(message, delta)}
            />

            {hasTranscript ? (
              <View style={styles.userTranscriptWrap}>
                <TouchableOpacity
                  onPress={() => setTranscriptExpanded((prev) => !prev)}
                  activeOpacity={0.75}
                  style={styles.transcriptToggleRow}
                >
                  <Ionicons
                    name={
                      transcriptExpanded
                        ? "chevron-up-outline"
                        : "chevron-down-outline"
                    }
                    size={14}
                    color={colors.onPrimary}
                  />
                  <Text
                    style={[
                      styles.transcriptToggleText,
                      { color: colors.onPrimary },
                    ]}
                  >
                    {transcriptExpanded ? "Hide transcript" : "Show transcript"}
                  </Text>
                </TouchableOpacity>
                {transcriptExpanded ? (
                  <Text
                    style={[
                      styles.userTranscriptText,
                      {
                        color: colors.onPrimary,
                        textAlign,
                        writingDirection,
                      },
                    ]}
                  >
                    {message.text}
                  </Text>
                ) : null}
              </View>
            ) : (
              <Text
                style={[
                  styles.transcribingHint,
                  { color: colors.onPrimary },
                ]}
              >
                {isLastMessage && disabled
                  ? "Transcribing..."
                  : "Voice recording"}
              </Text>
            )}
          </View>
        </View>
      );
    }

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
          {/* Top badges + Listen button (for text-only AI messages) */}
          {(message.toolsUsed && message.toolsUsed.length > 0) ||
          (!message.isError && !hasVoicePlayer && !isStreamingText && onTogglePlayVoice) ? (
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

              {!message.isError &&
              !hasVoicePlayer &&
              !isStreamingText &&
              onTogglePlayVoice ? (
                <TouchableOpacity
                  onPress={() => onTogglePlayVoice(message)}
                  activeOpacity={0.75}
                  accessibilityLabel={
                    isPlayingAudio ? "Stop voice playback" : "Listen to reply"
                  }
                  style={[
                    styles.speakBtn,
                    {
                      backgroundColor: isPlayingAudio
                        ? colors.primaryContainer
                        : colors.surfaceVariant,
                    },
                  ]}
                >
                  {isLoadingSpeech ? (
                    <ActivityIndicator size={12} color={colors.primary} />
                  ) : (
                    <Ionicons
                      name={isPlayingAudio ? "stop" : "volume-medium-outline"}
                      size={14}
                      color={
                        isPlayingAudio
                          ? colors.onPrimaryContainer
                          : colors.onSurfaceVariant
                      }
                    />
                  )}
                  <Text
                    style={[
                      styles.speakBtnText,
                      {
                        color: isPlayingAudio
                          ? colors.onPrimaryContainer
                          : colors.onSurfaceVariant,
                      },
                    ]}
                  >
                    {isLoadingSpeech
                      ? "Loading..."
                      : isPlayingAudio
                        ? "Stop"
                        : "Listen"}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}

          {/* Voice Reply Player (when AI replied in voice mode or audio was generated) */}
          {!message.isError && hasVoicePlayer ? (
            <View
              style={[
                styles.assistantVoiceBox,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <VoiceNotePlayer
                variant="assistant"
                isPlaying={isPlayingAudio}
                isStreamingAudio={isStreamingVoice}
                isLoadingAudio={isLoadingSpeech}
                hasAudioFile={Boolean(message.audioUri)}
                positionMs={effectivePositionMs}
                durationMs={effectiveDurationMs}
                primaryColor={colors.primary}
                onPrimaryColor={colors.onPrimary}
                surfaceColor={colors.surface}
                onSurfaceColor={colors.onBackground}
                mutedColor={colors.onSurfaceVariant}
                trackBgColor={colors.outlineVariant}
                onTogglePlay={() => onTogglePlayVoice?.(message)}
                onSeekToMs={(ms) => onSeekVoice?.(message, ms)}
                onSkipByMs={(delta) => onSkipVoice?.(message, delta)}
              />
            </View>
          ) : null}

          {/* Collapsible Transcript Header for Voice Replies */}
          {!message.isError && hasVoicePlayer && message.text.trim().length > 0 ? (
            <TouchableOpacity
              onPress={() => setTranscriptExpanded((prev) => !prev)}
              activeOpacity={0.75}
              style={styles.assistantTranscriptToggle}
            >
              <Ionicons
                name={
                  transcriptExpanded
                    ? "chevron-up-outline"
                    : "chevron-down-outline"
                }
                size={14}
                color={colors.onSurfaceVariant}
              />
              <Text
                style={[
                  styles.assistantTranscriptLabel,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {transcriptExpanded ? "Hide transcript" : "Show transcript"}
              </Text>
            </TouchableOpacity>
          ) : null}

          {/* Formatted Markdown Reply / Transcript */}
          {(!hasVoicePlayer || transcriptExpanded || isStreamingText) &&
          message.text.trim().length > 0 ? (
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
          ) : null}

          {/* Streaming cursor indicator */}
          {isStreamingText ? (
            <View style={styles.streamingRow}>
              <ActivityIndicator size={12} color={colors.primary} />
              <Text
                style={[
                  styles.streamingLabel,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {isStreamingVoice ? "Streaming text & voice..." : "Writing..."}
              </Text>
            </View>
          ) : null}

          {/* Retry button ONLY on the latest message when it failed (hidden if anything was sent after it!) */}
          {message.isError && isLastMessage && onRetry ? (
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

          {/* Key Metric Highlights */}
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
    maxWidth: "84%",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 20,
    borderBottomRightRadius: 6,
  },
  userVoiceBubble: {
    width: "82%",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  userText: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: "500",
  },
  userTranscriptWrap: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(255,255,255,0.25)",
  },
  transcriptToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  transcriptToggleText: {
    fontSize: 12,
    fontWeight: "700",
    opacity: 0.92,
  },
  userTranscriptText: {
    fontSize: 14,
    lineHeight: 22,
    marginTop: 6,
    opacity: 0.96,
  },
  transcribingHint: {
    fontSize: 11.5,
    marginTop: 6,
    opacity: 0.85,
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
    paddingHorizontal: 15,
    paddingVertical: 13,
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
  assistantVoiceBox: {
    padding: 10,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 8,
  },
  assistantTranscriptToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginBottom: 6,
  },
  assistantTranscriptLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  assistantText: {
    fontSize: 15,
    lineHeight: 24,
  },
  streamingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 8,
  },
  streamingLabel: {
    fontSize: 12,
    fontWeight: "500",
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

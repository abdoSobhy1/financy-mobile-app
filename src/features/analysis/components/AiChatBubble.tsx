import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  type GestureResponderEvent,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { RADIUS, SPACING, useAppTheme } from "../../../shared/theme/ThemeProvider";
import { concentricRadius } from "../../../shared/utils/colors";
import { formatCurrency } from "../../../shared/utils";
import type { AiChatMessage } from "../services/aiChatService";
import {
  formatModelDisplayLabel,
  getMessageImageUris,
  getMessageVersionMeta,
} from "../model/chatMessageActions";
import { FormattedAiText } from "./FormattedAiText";
import { VoiceNotePlayer } from "./VoiceNotePlayer";

interface AiChatBubbleProps {
  message: AiChatMessage;
  isLastMessage: boolean;
  showFollowUps: boolean;
  disabled?: boolean;
  isStreamingText?: boolean;
  isRegenerating?: boolean;
  regeneratingStatusText?: string;
  isStreamingVoice?: boolean;
  isPlayingAudio?: boolean;
  isLoadingSpeech?: boolean;
  isConfirmingProposal?: boolean;
  playbackPositionMs?: number;
  playbackDurationMs?: number;
  onTogglePlayVoice?: (message: AiChatMessage) => void;
  onSeekVoice?: (message: AiChatMessage, positionMs: number) => void;
  onSkipVoice?: (message: AiChatMessage, deltaMs: number) => void;
  onRetry?: (message: AiChatMessage) => void;
  onSwitchVersion?: (messageId: string, direction: "prev" | "next") => void;
  onLongPress?: (
    message: AiChatMessage,
    anchor: {
      x: number;
      y: number;
      width: number;
      height: number;
      pressX?: number;
      pressY?: number;
    },
  ) => void;
  onEditProposalAction?: (messageId: string, actionId: string) => void;
  onConfirmProposal?: (messageId: string, selectedActionIds: string[]) => void;
  onCancelProposal?: (messageId: string) => void;
  onSelectFollowUp: (prompt: string) => void;
  onPressImage?: (uris: string[], index: number) => void;
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function AiChatBubbleInner({
  message,
  isLastMessage,
  showFollowUps,
  disabled = false,
  isStreamingText = false,
  isRegenerating = false,
  regeneratingStatusText,
  isStreamingVoice = false,
  isPlayingAudio = false,
  isLoadingSpeech = false,
  isConfirmingProposal = false,
  playbackPositionMs = 0,
  playbackDurationMs = 0,
  onTogglePlayVoice,
  onSeekVoice,
  onSkipVoice,
  onRetry,
  onSwitchVersion,
  onLongPress,
  onEditProposalAction,
  onConfirmProposal,
  onCancelProposal,
  onSelectFollowUp,
  onPressImage,
}: AiChatBubbleProps) {
  const { colors, isDark, categoryPalette } = useAppTheme();
  const isUser = message.role === "user";
  const hasVoicePlayer = Boolean(
    message.audioUri || message.isVoiceMessage || isStreamingVoice || isLoadingSpeech,
  );

  // User voice bubbles start with transcript collapsed; AI voice bubbles show transcript open (collapsible anytime)
  const [transcriptExpanded, setTranscriptExpanded] = useState(!isUser);
  const [deselectedActionIds, setDeselectedActionIds] = useState<string[]>([]);

  const selectedActionIds = useMemo(() => {
    const actions = message.proposedActions || [];
    if (deselectedActionIds.length === 0) return actions.map((a) => a.id);
    const deselected = new Set(deselectedActionIds);
    return actions.filter((a) => !deselected.has(a.id)).map((a) => a.id);
  }, [message.proposedActions, deselectedActionIds]);

  const toggleActionSelection = (actionId: string) => {
    setDeselectedActionIds((prev) =>
      prev.includes(actionId)
        ? prev.filter((id) => id !== actionId)
        : [...prev, actionId],
    );
  };

  const isRtl = containsArabic(message.text) || message.language === "ar";
  const textAlign = isRtl ? "right" : "left";
  const writingDirection = isRtl ? "rtl" : "ltr";

  const effectiveDurationMs =
    playbackDurationMs > 0
      ? playbackDurationMs
      : message.audioDurationMs || 0;
  const effectivePositionMs =
    isPlayingAudio || playbackPositionMs > 0 ? playbackPositionMs : 0;

  const bubbleRef = useRef<View | null>(null);
  const handleBubbleLongPress = useCallback(
    (event?: GestureResponderEvent) => {
      if (!onLongPress) return;
      const rawPressX = event?.nativeEvent?.pageX;
      const rawPressY = event?.nativeEvent?.pageY;
      const pressX =
        typeof rawPressX === "number" && Number.isFinite(rawPressX)
          ? rawPressX
          : undefined;
      const pressY =
        typeof rawPressY === "number" && Number.isFinite(rawPressY)
          ? rawPressY
          : undefined;

      const node = bubbleRef.current;
      if (node && typeof node.measureInWindow === "function") {
        node.measureInWindow((x, y, width, height) => {
          onLongPress(message, {
            x: Number.isFinite(x) ? x : pressX ?? 20,
            y: Number.isFinite(y) ? y : pressY ?? 120,
            width: Number.isFinite(width) && width > 0 ? width : 220,
            height: Number.isFinite(height) && height > 0 ? height : 56,
            ...(pressX !== undefined ? { pressX } : {}),
            ...(pressY !== undefined ? { pressY } : {}),
          });
        });
      } else {
        onLongPress(message, {
          x: pressX ?? 20,
          y: pressY ?? 120,
          width: 220,
          height: 56,
          ...(pressX !== undefined ? { pressX } : {}),
          ...(pressY !== undefined ? { pressY } : {}),
        });
      }
    },
    [message, onLongPress],
  );

  const versionMeta = useMemo(() => getMessageVersionMeta(message), [message]);
  const hideOldReplyWhileRegenerating = isRegenerating && !isStreamingText;
  const fallbackModelBadgeText =
    !message.isError &&
    !hideOldReplyWhileRegenerating &&
    message.fallbackFromModel &&
    message.modelUsed &&
    message.fallbackFromModel !== message.modelUsed
      ? `Answered by ${formatModelDisplayLabel(message.modelUsed)} (fallback)`
      : null;

  if (isUser) {
    if (message.audioUri || message.isVoiceMessage) {
      const hasTranscript =
        Boolean(message.text?.trim()) && message.text.trim() !== "Voice message";
      return (
        <View style={styles.userRow}>
          <Pressable
            ref={bubbleRef}
            onLongPress={handleBubbleLongPress}
            delayLongPress={260}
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
          </Pressable>
        </View>
      );
    }

    const attachedImageUris = getMessageImageUris(message);
    const hasAttachedImages = attachedImageUris.length > 0;
    const isDefaultPhotoPlaceholder =
      hasAttachedImages &&
      (message.text.trim() === "Photo attachment" ||
        /^\d+ photo attachments$/i.test(message.text.trim()));
    const hasCaption =
      Boolean(message.text?.trim()) && !isDefaultPhotoPlaceholder;

    return (
      <View style={styles.userRow}>
        <Pressable
          ref={bubbleRef}
          onLongPress={handleBubbleLongPress}
          delayLongPress={260}
          style={[
            styles.userBubble,
            hasAttachedImages ? styles.userImageBubble : null,
            { backgroundColor: colors.primary },
          ]}
        >
          {attachedImageUris.length === 1 ? (
            <TouchableOpacity
              activeOpacity={0.9}
              onPress={() => onPressImage?.(attachedImageUris, 0)}
              onLongPress={handleBubbleLongPress}
              delayLongPress={260}
            >
              <Image
                source={{ uri: attachedImageUris[0] }}
                style={styles.userImagePreview}
                resizeMode="cover"
                accessibilityLabel="Attached photo"
              />
            </TouchableOpacity>
          ) : attachedImageUris.length > 1 ? (
            <View style={styles.userMultiImageGrid}>
              {attachedImageUris.map((uri, imgIdx) => (
                <TouchableOpacity
                  key={`${uri}_${imgIdx}`}
                  activeOpacity={0.9}
                  onPress={() => onPressImage?.(attachedImageUris, imgIdx)}
                  onLongPress={handleBubbleLongPress}
                  delayLongPress={260}
                  style={styles.userMultiImageCell}
                >
                  <Image
                    source={{ uri }}
                    style={styles.userMultiImageThumb}
                    resizeMode="cover"
                    accessibilityLabel={`Attached photo ${imgIdx + 1} of ${attachedImageUris.length}`}
                  />
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          {hasCaption ? (
            <Text
              style={[
                styles.userText,
                hasAttachedImages ? styles.userImageCaption : null,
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
        </Pressable>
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
          name={message.isError ? "alert-circle" : "chatbubble-ellipses-outline"}
          size={15}
          color={
            message.isError
              ? colors.onErrorContainer
              : colors.onPrimaryContainer
          }
        />
      </View>

      <View style={styles.assistantColumn}>
        <Pressable
          ref={bubbleRef}
          onLongPress={hideOldReplyWhileRegenerating ? undefined : handleBubbleLongPress}
          delayLongPress={260}
          style={[
            styles.assistantBubble,
            {
              backgroundColor:
                message.isError && !hideOldReplyWhileRegenerating
                  ? colors.errorContainer
                  : colors.surface,
              borderColor:
                message.isError && !hideOldReplyWhileRegenerating
                  ? colors.error
                  : colors.outlineVariant,
            },
          ]}
        >
          {hideOldReplyWhileRegenerating ? (
            <View style={styles.regeneratingRow}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text
                style={[
                  styles.regeneratingText,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {regeneratingStatusText || "Regenerating reply..."}
              </Text>
            </View>
          ) : (
            <>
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
                  disabled={disabled}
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
                      opacity: disabled ? 0.55 : 1,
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

          {/* Human-in-the-loop Database Write Proposal Card */}
          {message.proposedActions && message.proposedActions.length > 0 ? (
            <View
              style={[
                styles.proposalCard,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor:
                    message.proposalStatus === "confirmed"
                      ? isDark
                        ? categoryPalette.green.iconDark
                        : categoryPalette.green.iconLight
                      : colors.outlineVariant,
                },
              ]}
            >
              <View style={styles.proposalHeader}>
                <View style={styles.proposalHeaderLeft}>
                  <Ionicons
                    name={
                      message.proposalStatus === "confirmed"
                        ? "checkmark-circle"
                        : message.proposalStatus === "cancelled"
                          ? "close-circle-outline"
                          : "receipt-outline"
                    }
                    size={15}
                    color={
                      message.proposalStatus === "confirmed"
                        ? isDark
                          ? categoryPalette.green.iconDark
                          : categoryPalette.green.iconLight
                        : colors.primary
                    }
                  />
                  <Text
                    style={[
                      styles.proposalHeaderTitle,
                      { color: colors.onBackground },
                    ]}
                  >
                    {message.proposalStatus === "confirmed"
                      ? `Saved ${message.savedCount ?? message.proposedActions.length} ${
                          (message.savedCount ?? message.proposedActions.length) === 1
                            ? "entry"
                            : "entries"
                        }`
                      : message.proposalStatus === "cancelled"
                        ? "Proposal cancelled"
                        : `Review & Confirm (${message.proposedActions.length})`}
                  </Text>
                </View>
              </View>

              <View style={styles.proposalItemsList}>
                {message.proposedActions.map((act) => {
                  const isPending =
                    !message.proposalStatus ||
                    message.proposalStatus === "pending";
                  const isIncluded = selectedActionIds.includes(act.id);
                  const typeColor =
                    act.type === "income"
                      ? isDark
                        ? categoryPalette.green.iconDark
                        : categoryPalette.green.iconLight
                      : act.type === "transfer"
                        ? isDark
                          ? categoryPalette.blue.iconDark
                          : categoryPalette.blue.iconLight
                        : isDark
                          ? categoryPalette.red.iconDark
                          : categoryPalette.red.iconLight;
                  const typeBg =
                    act.type === "income"
                      ? isDark
                        ? categoryPalette.green.dark
                        : categoryPalette.green.light
                      : act.type === "transfer"
                        ? isDark
                          ? categoryPalette.blue.dark
                          : categoryPalette.blue.light
                        : isDark
                          ? categoryPalette.red.dark
                          : categoryPalette.red.light;
                  const isBudget =
                    act.kind === "create_budget" ||
                    act.kind === "update_budget";
                  const periodLabel =
                    act.budgetPeriod === "weekly" ? "Weekly" : "Monthly";
                  const previousPeriodLabel =
                    act.previousBudgetPeriod === "weekly"
                      ? "Weekly"
                      : "Monthly";
                  const metaLine = isBudget
                    ? [
                        act.kind === "update_budget" &&
                        act.previousDescription &&
                        act.previousDescription !== act.description
                          ? `Renamed from ${act.previousDescription}`
                          : null,
                        act.kind === "update_budget" &&
                        act.previousCategoryName !== act.categoryName
                          ? `Category: ${act.previousCategoryName || "None"} → ${act.categoryName || "None"}`
                          : act.categoryName
                            ? `Category: ${act.categoryName}`
                            : "No category",
                        act.kind === "update_budget" &&
                        act.previousBudgetPeriod &&
                        act.previousBudgetPeriod !== act.budgetPeriod
                          ? `${previousPeriodLabel} → ${periodLabel}`
                          : periodLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : act.type === "transfer"
                      ? `${act.accountName} → ${act.toAccountName || ""} · ${act.date}`
                      : [
                          act.categoryName || "General",
                          act.budgetName ? `Budget: ${act.budgetName}` : null,
                          act.accountName,
                          act.date,
                        ]
                          .filter(Boolean)
                          .join(" · ");

                  const canEditRow =
                    isPending &&
                    !disabled &&
                    act.type !== "transfer" &&
                    act.kind !== "delete_transaction" &&
                    !isBudget &&
                    Boolean(onEditProposalAction);
                  const isUpdate =
                    act.kind === "update_transaction" ||
                    act.kind === "update_budget";
                  const isDelete = act.kind === "delete_transaction";
                  const badgeBg = isDelete
                    ? isDark
                      ? categoryPalette.red.dark
                      : categoryPalette.red.light
                    : isUpdate
                      ? isDark
                        ? categoryPalette.blue.dark
                        : categoryPalette.blue.light
                      : typeBg;
                  const badgeFg = isDelete
                    ? isDark
                      ? categoryPalette.red.iconDark
                      : categoryPalette.red.iconLight
                    : isUpdate
                      ? isDark
                        ? categoryPalette.blue.iconDark
                        : categoryPalette.blue.iconLight
                      : typeColor;
                  const badgeText = isDelete
                    ? "Delete"
                    : act.kind === "create_budget"
                      ? "New budget"
                      : act.kind === "update_budget"
                        ? "Edit budget"
                        : isUpdate
                          ? "Update"
                          : act.type === "income"
                            ? "Income"
                            : act.type === "transfer"
                              ? "Transfer"
                              : "Expense";
                  const amountDisplay =
                    isUpdate &&
                    typeof act.previousAmount === "number" &&
                    act.previousAmount !== act.amount
                      ? `${formatCurrency(act.previousAmount)} → ${formatCurrency(act.amount)}`
                      : `${!isBudget && act.type === "income" ? "+" : !isBudget && act.type === "expense" ? "-" : ""}${formatCurrency(act.amount)}`;

                  return (
                    <View
                      key={act.id}
                      style={[
                        styles.proposalItemRow,
                        {
                          backgroundColor: colors.surface,
                          borderColor: isDelete
                            ? colors.error
                            : colors.outlineVariant,
                          opacity: isPending && !isIncluded ? 0.45 : 1,
                        },
                      ]}
                    >
                      {isPending && message.proposedActions!.length > 1 ? (
                        <TouchableOpacity
                          disabled={disabled || isConfirmingProposal}
                          onPress={() => toggleActionSelection(act.id)}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <Ionicons
                            name={isIncluded ? "checkbox" : "square-outline"}
                            size={18}
                            color={
                              isIncluded
                                ? colors.primary
                                : colors.onSurfaceVariant
                            }
                          />
                        </TouchableOpacity>
                      ) : null}

                      <TouchableOpacity
                        disabled={!canEditRow}
                        onPress={() =>
                          onEditProposalAction?.(message.id, act.id)
                        }
                        activeOpacity={0.75}
                        style={styles.proposalItemMain}
                      >
                        <View style={styles.proposalItemTop}>
                          <Text
                            style={[
                              styles.proposalItemDesc,
                              {
                                color: colors.onBackground,
                                textDecorationLine: isDelete
                                  ? "line-through"
                                  : "none",
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {act.description}
                          </Text>
                          <View style={styles.proposalAmountEditRow}>
                            <Text
                              style={[
                                styles.proposalItemAmount,
                                { color: isDelete ? colors.error : typeColor },
                              ]}
                            >
                              {amountDisplay}
                            </Text>
                            {canEditRow ? (
                              <Ionicons
                                name="create-outline"
                                size={14}
                                color={colors.onSurfaceVariant}
                              />
                            ) : null}
                          </View>
                        </View>

                        <View style={styles.proposalItemBottom}>
                          <View
                            style={[
                              styles.proposalTypePill,
                              { backgroundColor: badgeBg },
                            ]}
                          >
                            <Text
                              style={[
                                styles.proposalTypePillText,
                                { color: badgeFg },
                              ]}
                            >
                              {badgeText}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.proposalItemMeta,
                              { color: colors.onSurfaceVariant },
                            ]}
                            numberOfLines={1}
                          >
                            {metaLine}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    </View>
                  );
                })}
              </View>

              {(!message.proposalStatus ||
                message.proposalStatus === "pending") &&
              onConfirmProposal &&
              onCancelProposal ? (
                <View style={styles.proposalButtonsRow}>
                  <TouchableOpacity
                    onPress={() => onCancelProposal(message.id)}
                    disabled={disabled || isConfirmingProposal}
                    activeOpacity={0.78}
                    style={[
                      styles.proposalCancelBtn,
                      {
                        borderColor: colors.outlineVariant,
                        backgroundColor: colors.surface,
                        opacity: disabled || isConfirmingProposal ? 0.55 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.proposalCancelText,
                        { color: colors.onSurfaceVariant },
                      ]}
                    >
                      Cancel
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() =>
                      onConfirmProposal(message.id, selectedActionIds)
                    }
                    disabled={
                      disabled || isConfirmingProposal || selectedActionIds.length === 0
                    }
                    activeOpacity={0.82}
                    style={[
                      styles.proposalConfirmBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity:
                          disabled || isConfirmingProposal || selectedActionIds.length === 0
                            ? 0.55
                            : 1,
                      },
                    ]}
                  >
                    {isConfirmingProposal ? (
                      <ActivityIndicator size={14} color={colors.onPrimary} />
                    ) : (
                      <Ionicons
                        name="checkmark"
                        size={15}
                        color={colors.onPrimary}
                      />
                    )}
                    <Text
                      style={[
                        styles.proposalConfirmText,
                        { color: colors.onPrimary },
                      ]}
                    >
                      {isConfirmingProposal
                        ? "Saving..."
                        : selectedActionIds.length > 1
                          ? `Confirm & Save (${selectedActionIds.length})`
                          : "Confirm & Save"}
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Learned Long-Term Memory Pill */}
          {message.memoriesSaved && message.memoriesSaved.length > 0 ? (
            <View
              style={[
                styles.memorySavedPill,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Ionicons
                name="bookmark-outline"
                size={13}
                color={colors.primary}
              />
              <Text
                style={[
                  styles.memorySavedText,
                  { color: colors.onSurfaceVariant },
                ]}
                numberOfLines={2}
              >
                Memory saved: {message.memoriesSaved.join(" · ")}
              </Text>
            </View>
          ) : null}
          {/* Fallback Model Notice */}
          {fallbackModelBadgeText ? (
            <View
              style={[
                styles.fallbackBadge,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Ionicons
                name="swap-horizontal-outline"
                size={12}
                color={colors.onSurfaceVariant}
              />
              <Text
                style={[
                  styles.fallbackBadgeText,
                  { color: colors.onSurfaceVariant },
                ]}
                numberOfLines={1}
              >
                {fallbackModelBadgeText}
              </Text>
            </View>
          ) : null}
            </>
          )}
        </Pressable>

        {/* Version Switcher (< 1/2 >) under message after successful retry/regenerate */}
        {versionMeta && !isRegenerating && !isStreamingText && onSwitchVersion ? (
          <View style={styles.versionRow}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Previous reply version"
              disabled={disabled || !versionMeta.canPrev}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => onSwitchVersion(message.id, "prev")}
              style={[
                styles.versionArrowBtn,
                {
                  backgroundColor: colors.surfaceVariant,
                  opacity: disabled || !versionMeta.canPrev ? 0.35 : 1,
                },
              ]}
            >
              <Ionicons
                name="chevron-back"
                size={13}
                color={colors.onSurfaceVariant}
              />
            </TouchableOpacity>
            <Text
              accessibilityLabel={`Version ${versionMeta.current} of ${versionMeta.total}`}
              style={[
                styles.versionIndicatorText,
                { color: colors.onSurfaceVariant },
              ]}
            >
              {versionMeta.current}/{versionMeta.total}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Next reply version"
              disabled={disabled || !versionMeta.canNext}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => onSwitchVersion(message.id, "next")}
              style={[
                styles.versionArrowBtn,
                {
                  backgroundColor: colors.surfaceVariant,
                  opacity: disabled || !versionMeta.canNext ? 0.35 : 1,
                },
              ]}
            >
              <Ionicons
                name="chevron-forward"
                size={13}
                color={colors.onSurfaceVariant}
              />
            </TouchableOpacity>
          </View>
        ) : null}

        {!hideOldReplyWhileRegenerating && showFollowUps && message.followUps && message.followUps.length > 0 ? (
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

export const AiChatBubble: React.FC<AiChatBubbleProps> =
  typeof React.memo === "function"
    ? React.memo(AiChatBubbleInner)
    : AiChatBubbleInner;

const BUBBLE_RADIUS = RADIUS.lg; // 20
const BUBBLE_TAIL_RADIUS = RADIUS.sm; // 10
const BUBBLE_INSET = 10;
const BUBBLE_INNER_RADIUS = concentricRadius(BUBBLE_RADIUS, BUBBLE_INSET); // 10 (RADIUS.sm)
const IMAGE_BUBBLE_PADDING = SPACING.sm; // 8
const IMAGE_PREVIEW_RADIUS = concentricRadius(BUBBLE_RADIUS, IMAGE_BUBBLE_PADDING); // 12
const PROPOSAL_PADDING = SPACING.xs; // 4
const PROPOSAL_INNER_RADIUS = concentricRadius(BUBBLE_INNER_RADIUS, PROPOSAL_PADDING); // 6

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
    borderRadius: BUBBLE_RADIUS,
    borderBottomRightRadius: BUBBLE_TAIL_RADIUS,
    overflow: "hidden",
  },
  userImageBubble: {
    padding: IMAGE_BUBBLE_PADDING,
    borderBottomRightRadius: BUBBLE_RADIUS,
  },
  userImagePreview: {
    width: 210,
    height: 170,
    borderRadius: IMAGE_PREVIEW_RADIUS,
    backgroundColor: "rgba(0,0,0,0.12)",
  },
  userImageCaption: {
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 2,
  },
  userVoiceBubble: {
    width: "82%",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  userMultiImageGrid: {
    width: 224,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
  },
  userMultiImageCell: {
    width: 110,
    height: 110,
    borderRadius: concentricRadius(BUBBLE_RADIUS, 6),
    overflow: "hidden",
  },
  userMultiImageThumb: {
    width: "100%",
    height: "100%",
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
    borderRadius: RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  assistantColumn: {
    flex: 1,
    maxWidth: "88%",
  },
  assistantBubble: {
    padding: BUBBLE_INSET,
    paddingHorizontal: 14,
    borderRadius: BUBBLE_RADIUS,
    borderTopLeftRadius: BUBBLE_TAIL_RADIUS,
    borderWidth: 1,
    overflow: "hidden",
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
    borderRadius: RADIUS.pill,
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
    borderRadius: RADIUS.pill,
  },
  speakBtnText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  assistantVoiceBox: {
    padding: 10,
    borderRadius: BUBBLE_INNER_RADIUS,
    borderWidth: 1,
    overflow: "hidden",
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
  regeneratingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 6,
  },
  regeneratingText: {
    fontSize: 13.5,
    fontWeight: "500",
  },
  fallbackBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 5,
    marginTop: 10,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADIUS.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fallbackBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  versionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 6,
    paddingLeft: 4,
  },
  versionArrowBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  versionIndicatorText: {
    fontSize: 11.5,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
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
    borderRadius: BUBBLE_INNER_RADIUS,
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
  proposalCard: {
    marginTop: 12,
    borderRadius: BUBBLE_INNER_RADIUS,
    borderWidth: 1,
    padding: PROPOSAL_PADDING,
    gap: 6,
    overflow: "hidden",
  },
  proposalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingTop: 4,
  },
  proposalHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  proposalHeaderTitle: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  proposalItemsList: {
    gap: 6,
  },
  proposalItemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: PROPOSAL_INNER_RADIUS,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 9,
    overflow: "hidden",
  },
  proposalItemMain: {
    flex: 1,
    gap: 4,
  },
  proposalItemTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  proposalItemDesc: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
  },
  proposalItemAmount: {
    fontSize: 13.5,
    fontWeight: "800",
  },
  proposalAmountEditRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  proposalItemBottom: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  proposalTypePill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADIUS.pill,
  },
  proposalTypePillText: {
    fontSize: 10,
    fontWeight: "700",
  },
  proposalItemMeta: {
    flex: 1,
    fontSize: 11.5,
  },
  proposalButtonsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  proposalCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: PROPOSAL_INNER_RADIUS,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  proposalCancelText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  proposalConfirmBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: PROPOSAL_INNER_RADIUS,
  },
  proposalConfirmText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  memorySavedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: BUBBLE_INNER_RADIUS,
    borderWidth: StyleSheet.hairlineWidth,
  },
  memorySavedText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "600",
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
    borderRadius: RADIUS.md,
    borderWidth: 1,
    overflow: "hidden",
  },
  followUpText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 20,
    fontWeight: "500",
  },
});

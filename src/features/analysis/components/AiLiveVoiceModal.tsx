import React, { useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, AnimatedPressable, Button, Card, IconChip } from "../../../shared/ui";
import { useReduceTransparency } from "../../../shared/ui/BlurSurface";
import { formatCurrency } from "../../../shared/utils";
import { LinearGradient } from "expo-linear-gradient";
import type { AiProposedTransactionAction } from "../services/aiChatService";
import type {
  LiveTranscriptTurn,
  LiveVoiceStatus,
} from "../services/aiLiveVoiceService";
import { MaterialYouFluidOrb } from "./MaterialYouFluidOrb";

interface AiLiveVoiceModalProps {
  visible: boolean;
  status: LiveVoiceStatus;
  modelName: string;
  voiceName: string;
  isMuted: boolean;
  micLevel: number;
  errorMessage: string | null;
  transcriptTurns: LiveTranscriptTurn[];
  pendingProposals: AiProposedTransactionAction[];
  confirmingProposalId: string | null;
  canDrawOutsideOverlay: boolean;
  onRequestOverlayPermission: () => void;
  onConfirmProposal: (proposalId: string) => void;
  onDismissProposal: (proposalId: string) => void;
  onMinimize: () => void;
  onToggleMute: () => void;
  onPause: () => void;
  onResume: () => void;
  onInterrupt: () => void;
  onRetry: () => void;
  onEndCall: () => void;
}

function hexWithAlpha(hex: string, alphaHex: string): string {
  const clean = (hex || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    return `${clean}${alphaHex}`;
  }
  return clean;
}

export const AiLiveVoiceModal: React.FC<AiLiveVoiceModalProps> = ({
  visible,
  status,
  modelName,
  voiceName,
  isMuted,
  micLevel,
  errorMessage,
  transcriptTurns,
  pendingProposals,
  confirmingProposalId,
  canDrawOutsideOverlay,
  onRequestOverlayPermission,
  onConfirmProposal,
  onDismissProposal,
  onMinimize,
  onToggleMute,
  onPause,
  onResume,
  onInterrupt,
  onRetry,
  onEndCall,
}) => {
  const { colors, glass, glow, fonts, resolveFontFamily, isDark } = useAppTheme();
  const reduceTransparency = useReduceTransparency();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);

  const isPaused = status === "paused";
  const isSpeaking = status === "speaking";

  useEffect(() => {
    if (transcriptTurns.length > 0) {
      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 60);
    }
  }, [transcriptTurns]);

  const statusMeta = useMemo(() => {
    switch (status) {
      case "connecting":
        return { label: "Connecting to Live Voice...", accent: glow.accentVibrant };
      case "listening":
        return {
          label: isMuted ? "Mic muted" : "Listening — speak freely",
          accent: isMuted ? colors.onSurfaceVariant : glow.accentVibrant,
        };
      case "speaking":
        return { label: "Financy AI is speaking...", accent: glow.accentVibrantEnd };
      case "thinking":
        return { label: "Checking your records...", accent: glow.accentVibrant };
      case "paused":
        return { label: "Paused (idle) — tap orb to resume", accent: colors.onSurfaceVariant };
      case "error":
        return { label: "Connection interrupted", accent: colors.error };
      default:
        return { label: "Live Voice", accent: glow.accentVibrant };
    }
  }, [status, isMuted, colors, glow]);

  const hasProposals = pendingProposals.length > 0;
  const orbSize = hasProposals ? 104 : 172;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      statusBarTranslucent
      onRequestClose={onMinimize}
    >
      <View style={[styles.modalRoot, { backgroundColor: colors.background }]}>
        <AmbientGlowBackground variant="hero" />
        <StatusBar
          barStyle={isDark ? "light-content" : "dark-content"}
          backgroundColor="transparent"
          translucent
        />

        <View
          style={[
            styles.container,
            {
              paddingTop: insets.top + 12,
              paddingBottom: Math.max(insets.bottom, 20) + 12,
            },
          ]}
        >
          {/* Top Bar: Floating Regular Liquid Glass Minimize + Live Badge Pills */}
          <View style={styles.topBar}>
            <AnimatedPressable
              scaleTo={0.95}
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel="Minimize live call to floating bubble"
              onPress={onMinimize}
              style={[
                styles.glassTopPill,
                {
                  borderColor: glass.specularEdge,
                  backgroundColor: reduceTransparency
                    ? glass.regularVeilOpaque
                    : isDark
                      ? "rgba(255, 255, 255, 0.10)"
                      : "rgba(255, 255, 255, 0.62)",
                },
              ]}
            >
              {!reduceTransparency ? (
                <LinearGradient
                  pointerEvents="none"
                  colors={[
                    isDark ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.72)",
                    "rgba(255,255,255,0.0)",
                  ]}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 0.55 }}
                  style={StyleSheet.absoluteFill}
                />
              ) : null}
              <View style={styles.minimizeBtnInner}>
                <Ionicons name="chevron-down" size={17} color={colors.onBackground} />
                <Text
                  style={[
                    styles.minimizeText,
                    { color: colors.onBackground, fontFamily: fonts.bold },
                  ]}
                >
                  Minimize
                </Text>
              </View>
            </AnimatedPressable>

            <View
              style={[
                styles.glassTopPill,
                {
                  borderColor: glass.specularEdge,
                  backgroundColor: reduceTransparency
                    ? glass.regularVeilOpaque
                    : isDark
                      ? "rgba(255, 255, 255, 0.10)"
                      : "rgba(255, 255, 255, 0.62)",
                },
              ]}
            >
              <View style={styles.liveBadgeInner}>
                <View style={[styles.liveDot, { backgroundColor: statusMeta.accent }]} />
                <Text
                  style={[
                    styles.liveBadgeText,
                    { color: colors.onBackground, fontFamily: fonts.bold },
                  ]}
                >
                  Live • {voiceName}
                </Text>
              </View>
            </View>
          </View>

          {/* Optional 1-tap Liquid Glass enable banner for outside-app floating bubble */}
          {!canDrawOutsideOverlay ? (
            <Card
              variant="glass"
              padding="none"
              borderRadius={16}
              onPress={onRequestOverlayPermission}
              style={styles.overlayBannerCard}
              contentStyle={styles.overlayBannerInner}
            >
              <Ionicons name="layers-outline" size={16} color={glow.accentVibrant} />
              <Text
                style={[
                  styles.overlayBannerText,
                  { color: colors.onSurface, fontFamily: fonts.medium },
                ]}
                numberOfLines={1}
              >
                Enable floating bubble over other apps
              </Text>
              <Ionicons name="chevron-forward" size={15} color={colors.onSurfaceVariant} />
            </Card>
          ) : null}

          {/* Center Theme-Bound Fluid Smoke Voice Orb */}
          <View style={[styles.orbSection, hasProposals && styles.orbSectionCompact]}>
            <TouchableOpacity
              onPress={isPaused ? onResume : isSpeaking ? onInterrupt : undefined}
              activeOpacity={isPaused || isSpeaking ? 0.85 : 1}
              style={[
                styles.orbWrapper,
                {
                  width: orbSize + (hasProposals ? 68 : 112),
                  height: orbSize + (hasProposals ? 68 : 112),
                },
                hasProposals && styles.orbWrapperCompact,
              ]}
            >
              <MaterialYouFluidOrb
                size={orbSize}
                status={status}
                isMuted={isMuted}
                micLevel={micLevel}
                showOuterRipple={true}
              >
                {status === "connecting" ? (
                  <ActivityIndicator size="large" color={glow.accentVibrant} />
                ) : isPaused ? (
                  <View
                    style={[
                      styles.centerIconPill,
                      {
                        backgroundColor: glass.modalSurface,
                        borderColor: glass.borderHighlight,
                        borderWidth: 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="play"
                      size={hasProposals ? 22 : 30}
                      color={glow.accentVibrant}
                      style={{ marginLeft: 3 }}
                    />
                  </View>
                ) : status === "error" ? (
                  <View
                    style={[
                      styles.centerIconPill,
                      {
                        backgroundColor: hexWithAlpha(colors.error, "30"),
                        borderColor: hexWithAlpha(colors.error, "88"),
                        borderWidth: 1,
                      },
                    ]}
                  >
                    <Ionicons name="warning-outline" size={30} color={colors.error} />
                  </View>
                ) : isMuted ? (
                  <View
                    style={[
                      styles.centerIconPill,
                      {
                        backgroundColor: hexWithAlpha(colors.error, "D0"),
                        borderColor: "rgba(255,255,255,0.28)",
                        borderWidth: 1,
                      },
                    ]}
                  >
                    <Ionicons name="mic-off" size={24} color="#FFFFFF" />
                  </View>
                ) : null}
              </MaterialYouFluidOrb>
            </TouchableOpacity>

            <Text
              style={[
                styles.statusLabel,
                { color: colors.onBackground, fontFamily: fonts.bold },
              ]}
            >
              {statusMeta.label}
            </Text>
            {modelName ? (
              <Text
                style={[
                  styles.modelCaption,
                  { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
                ]}
              >
                {modelName} • Auto-pauses after 30s idle
              </Text>
            ) : null}

            {errorMessage ? (
              <Card
                variant="glass"
                padding="none"
                borderRadius={18}
                style={[
                  styles.errorCard,
                  { borderColor: hexWithAlpha(colors.error, "66") },
                ]}
                contentStyle={styles.errorCardInner}
              >
                <Text
                  style={[
                    styles.errorText,
                    { color: colors.error, fontFamily: fonts.medium },
                  ]}
                >
                  {errorMessage}
                </Text>
                <Button
                  title="Retry"
                  variant="danger"
                  size="small"
                  onPress={onRetry}
                />
              </Card>
            ) : null}
          </View>

          {/* Live Action Proposal Glass Cards */}
          {hasProposals ? (
            <View style={styles.proposalsWrap}>
              <FlatList
                data={pendingProposals}
                keyExtractor={(item) => item.id}
                style={styles.proposalsScroll}
                contentContainerStyle={styles.proposalsContent}
                showsVerticalScrollIndicator={false}
                renderItem={({ item }) => {
                  const isConfirming = confirmingProposalId === item.id;
                  const isDelete = item.kind === "delete_transaction";
                  const isBudget =
                    item.kind === "create_budget" ||
                    item.kind === "update_budget";
                  const badgeMeta = isDelete
                    ? {
                        label: "Delete",
                        bg: glass.negativeBg,
                        fg: glass.negativeText,
                      }
                    : item.kind === "create_budget"
                      ? {
                          label: "New budget",
                          bg: hexWithAlpha(glow.accentVibrant, "24"),
                          fg: glow.accentVibrant,
                        }
                      : item.kind === "update_budget"
                        ? {
                            label: "Edit budget",
                            bg: hexWithAlpha(glow.accentVibrant, "24"),
                            fg: glow.accentVibrant,
                          }
                        : item.kind === "update_transaction"
                          ? {
                              label: "Update",
                              bg: hexWithAlpha(glow.accentVibrant, "24"),
                              fg: glow.accentVibrant,
                            }
                          : item.type === "transfer"
                            ? {
                                label: "Transfer",
                                bg: hexWithAlpha(glow.accentVibrantEnd, "24"),
                                fg: glow.accentVibrant,
                              }
                            : item.type === "income"
                              ? {
                                  label: "Income",
                                  bg: glass.positiveBg,
                                  fg: glass.positiveText,
                                }
                              : {
                                  label: "Expense",
                                  bg: glass.surfaceElevated,
                                  fg: colors.onSurfaceVariant,
                                };

                  const amountLabel =
                    (item.kind === "update_transaction" ||
                      item.kind === "update_budget") &&
                    typeof item.previousAmount === "number" &&
                    item.previousAmount !== item.amount
                      ? `${formatCurrency(item.previousAmount)} -> ${formatCurrency(item.amount)}`
                      : formatCurrency(item.amount);

                  const walletRoute =
                    item.type === "transfer" && item.toAccountName
                      ? `${item.accountName} -> ${item.toAccountName}`
                      : item.accountName;

                  const periodLabel =
                    item.budgetPeriod === "weekly" ? "Weekly" : "Monthly";
                  const previousPeriodLabel =
                    item.previousBudgetPeriod === "weekly"
                      ? "Weekly"
                      : "Monthly";
                  const metaParts = isBudget
                    ? [
                        item.kind === "update_budget" &&
                        item.previousDescription &&
                        item.previousDescription !== item.description
                          ? `Renamed from ${item.previousDescription}`
                          : undefined,
                        item.kind === "update_budget" &&
                        item.previousCategoryName !== item.categoryName
                          ? `Category: ${item.previousCategoryName || "None"} -> ${item.categoryName || "None"}`
                          : item.categoryName
                            ? `Category: ${item.categoryName}`
                            : "No category",
                        item.kind === "update_budget" &&
                        item.previousBudgetPeriod &&
                        item.previousBudgetPeriod !== item.budgetPeriod
                          ? `${previousPeriodLabel} -> ${periodLabel}`
                          : periodLabel,
                      ].filter(Boolean)
                    : [
                        item.categoryName,
                        item.budgetName
                          ? `Budget: ${item.budgetName}`
                          : undefined,
                        walletRoute,
                        item.date,
                      ].filter(Boolean);

                  return (
                    <Card
                      variant="glass"
                      padding="none"
                      borderRadius={20}
                      style={{
                        borderColor: isDelete
                          ? hexWithAlpha(colors.error, "66")
                          : hexWithAlpha(glow.accentVibrant, isDark ? "66" : "48"),
                      }}
                      contentStyle={styles.proposalCardInner}
                    >
                      <View style={styles.proposalTopRow}>
                        <View
                          style={[
                            styles.proposalBadge,
                            { backgroundColor: badgeMeta.bg },
                          ]}
                        >
                          <Text
                            style={[
                              styles.proposalBadgeText,
                              { color: badgeMeta.fg, fontFamily: fonts.bold },
                            ]}
                          >
                            {badgeMeta.label}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.proposalAmount,
                            { color: colors.onSurface, fontFamily: fonts.bold },
                          ]}
                        >
                          {amountLabel}
                        </Text>
                      </View>

                      <Text
                        style={[
                          styles.proposalDesc,
                          {
                            color: colors.onSurface,
                            fontFamily: resolveFontFamily(item.description, "bold"),
                          },
                        ]}
                      >
                        {item.description}
                      </Text>

                      {metaParts.length > 0 ? (
                        <Text
                          style={[
                            styles.proposalMeta,
                            {
                              color: colors.onSurfaceVariant,
                              fontFamily: fonts.regular,
                            },
                          ]}
                        >
                          {metaParts.join(", ")}
                        </Text>
                      ) : null}

                      <View style={styles.proposalActions}>
                        <Button
                          title="Cancel"
                          variant="secondary"
                          size="small"
                          disabled={isConfirming}
                          onPress={() => onDismissProposal(item.id)}
                          style={{ flex: 1 }}
                        />
                        <Button
                          title={isDelete ? "Confirm delete" : "Confirm & save"}
                          variant={isDelete ? "danger" : "primary"}
                          size="small"
                          icon="checkmark"
                          loading={isConfirming}
                          disabled={isConfirming}
                          onPress={() => onConfirmProposal(item.id)}
                          style={{ flex: 1.5 }}
                        />
                      </View>
                    </Card>
                  );
                }}
              />
            </View>
          ) : null}

          {/* Live Scrolling Captions — Liquid Glass Card */}
          <Card
            variant="glass"
            padding="none"
            borderRadius={24}
            style={[
              styles.captionsCard,
              hasProposals && styles.captionsCardCompact,
            ]}
            contentStyle={styles.captionsCardInner}
          >
            {/* unslop-anything-ignore unvirtualized-list -- bounded to last 8 live caption turns */}
            <ScrollView
              ref={scrollRef}
              contentContainerStyle={styles.captionsContent}
              showsVerticalScrollIndicator={false}
            >
              {transcriptTurns.length === 0 ? (
                <Text
                  style={[
                    styles.captionPlaceholder,
                    { color: colors.onSurfaceVariant, fontFamily: fonts.regular },
                  ]}
                >
                  Speak in Egyptian Arabic or English to ask about your spending, add, update, or delete a transaction, or create or edit a budget. Changes apply only after you tap Confirm.
                </Text>
              ) : (
                transcriptTurns.slice(-8).map((turn) => (
                  <View key={turn.id} style={styles.turnRow}>
                    <Text
                      style={[
                        styles.turnRole,
                        {
                          color:
                            turn.role === "user"
                              ? colors.onSurfaceVariant
                              : glow.accentVibrant,
                          fontFamily: fonts.bold,
                        },
                      ]}
                    >
                      {turn.role === "user" ? "You" : "Financy AI"}
                    </Text>
                    <Text
                      style={[
                        styles.turnText,
                        {
                          color: colors.onSurface,
                          fontFamily: resolveFontFamily(turn.text, "regular"),
                        },
                      ]}
                    >
                      {turn.text}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
          </Card>

          {/* Bottom Floating Regular Liquid Glass Call Controls */}
          <View style={styles.controlsRow}>
            {isPaused ? (
              <View style={styles.controlSlot}>
                <IconChip
                  variant="accent"
                  shape="circle"
                  size={62}
                  iconName="play"
                  iconSize={24}
                  accessibilityLabel="Resume live voice"
                  onPress={onResume}
                />
                <Text
                  style={[
                    styles.controlLabel,
                    { color: glow.accentVibrant, fontFamily: fonts.medium },
                  ]}
                >
                  Resume
                </Text>
              </View>
            ) : (
              <View style={styles.controlSlot}>
                <IconChip
                  variant="glass"
                  shape="circle"
                  size={62}
                  iconName={isMuted ? "mic-off" : "mic"}
                  iconSize={24}
                  iconColor={isMuted ? colors.error : colors.onBackground}
                  accessibilityLabel={isMuted ? "Unmute microphone" : "Mute microphone"}
                  onPress={onToggleMute}
                  style={
                    isMuted
                      ? {
                          borderColor: hexWithAlpha(colors.error, "88"),
                          backgroundColor: hexWithAlpha(colors.error, isDark ? "36" : "20"),
                        }
                      : undefined
                  }
                />
                <Text
                  style={[
                    styles.controlLabel,
                    {
                      color: isMuted ? colors.error : colors.onSurfaceVariant,
                      fontFamily: fonts.medium,
                    },
                  ]}
                >
                  {isMuted ? "Unmute" : "Mute"}
                </Text>
              </View>
            )}

            <View style={styles.controlSlot}>
              <AnimatedPressable
                scaleTo={0.94}
                haptic="medium"
                onPress={onEndCall}
                accessibilityRole="button"
                accessibilityLabel="End live voice call"
                style={[
                  styles.endCallBtn,
                  {
                    backgroundColor: isDark ? "#FF453A" : "#FF3B30",
                    shadowColor: "#FF3B30",
                    overflow: "hidden",
                    borderWidth: 1,
                    borderColor: "rgba(255, 255, 255, 0.36)",
                  },
                ]}
              >
                <LinearGradient
                  pointerEvents="none"
                  colors={["rgba(255, 255, 255, 0.32)", "rgba(255, 255, 255, 0.0)"]}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 0.55 }}
                  style={StyleSheet.absoluteFill}
                />
                <Ionicons
                  name="call"
                  size={26}
                  color="#FFFFFF"
                  style={{ transform: [{ rotate: "135deg" }] }}
                />
              </AnimatedPressable>
              <Text
                style={[
                  styles.controlLabel,
                  { color: colors.error, fontFamily: fonts.medium },
                ]}
              >
                End
              </Text>
            </View>

            {isSpeaking ? (
              <View style={styles.controlSlot}>
                <IconChip
                  variant="glass"
                  shape="circle"
                  size={62}
                  iconName="hand-left-outline"
                  iconSize={23}
                  iconColor={glow.accentVibrant}
                  accessibilityLabel="Interrupt AI speaking"
                  onPress={onInterrupt}
                  style={{
                    borderColor: hexWithAlpha(glow.accentVibrant, isDark ? "77" : "55"),
                    backgroundColor: hexWithAlpha(glow.accentVibrant, isDark ? "28" : "18"),
                  }}
                />
                <Text
                  style={[
                    styles.controlLabel,
                    { color: glow.accentVibrant, fontFamily: fonts.medium },
                  ]}
                >
                  Interrupt
                </Text>
              </View>
            ) : (
              <View style={styles.controlSlot}>
                <IconChip
                  variant="glass"
                  shape="circle"
                  size={62}
                  iconName={isPaused ? "play-outline" : "pause-outline"}
                  iconSize={23}
                  iconColor={colors.onBackground}
                  accessibilityLabel={isPaused ? "Resume live voice" : "Pause live voice"}
                  onPress={
                    status === "connecting"
                      ? undefined
                      : isPaused
                        ? onResume
                        : onPause
                  }
                  style={status === "connecting" ? { opacity: 0.45 } : undefined}
                />
                <Text
                  style={[
                    styles.controlLabel,
                    { color: colors.onSurfaceVariant, fontFamily: fonts.medium },
                  ]}
                >
                  {isPaused ? "Resume" : "Pause"}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    justifyContent: "space-between",
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  glassTopPill: {
    borderRadius: 999,
    borderWidth: 1,
    overflow: "hidden",
    position: "relative",
  },
  minimizeBtnInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  minimizeText: {
    fontSize: 12.5,
  },
  liveBadgeInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  liveDot: {
    width: 8, // unslop-anything-ignore status-dot -- live voice session state indicator paired with text label
    height: 8,
    borderRadius: 4,
  },
  liveBadgeText: {
    fontSize: 12.5,
  },
  overlayBannerCard: {
    marginTop: 10,
  },
  overlayBannerInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  overlayBannerText: {
    flex: 1,
    fontSize: 12.5,
  },
  orbSection: {
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 4,
    overflow: "visible",
  },
  orbSectionCompact: {
    marginVertical: 0,
  },
  orbWrapper: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
    overflow: "visible",
  },
  orbWrapperCompact: {
    marginBottom: 2,
  },
  centerIconPill: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  statusLabel: {
    fontSize: 17,
    textAlign: "center",
  },
  modelCaption: {
    fontSize: 11.5,
    marginTop: 4,
  },
  errorCard: {
    marginTop: 12,
    width: "100%",
  },
  errorCardInner: {
    padding: 14,
    alignItems: "center",
    gap: 10,
  },
  errorText: {
    fontSize: 12.5,
    textAlign: "center",
  },
  proposalsWrap: {
    maxHeight: 215,
    marginVertical: 6,
  },
  proposalsScroll: {
    flexGrow: 0,
  },
  proposalsContent: {
    gap: 10,
  },
  proposalCardInner: {
    padding: 14,
    gap: 6,
  },
  proposalTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  proposalBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  proposalBadgeText: {
    fontSize: 10.5,
    letterSpacing: 0.4,
  },
  proposalAmount: {
    fontSize: 15,
    fontVariant: ["tabular-nums"],
  },
  proposalDesc: {
    fontSize: 14.5,
  },
  proposalMeta: {
    fontSize: 11.5,
  },
  proposalActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 6,
  },
  captionsCard: {
    height: 154,
  },
  captionsCardCompact: {
    height: 102,
  },
  captionsCardInner: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  captionsContent: {
    gap: 10,
  },
  captionPlaceholder: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
    marginTop: 24,
  },
  turnRow: {
    gap: 2,
  },
  turnRole: {
    fontSize: 11,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  turnText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-evenly",
    marginTop: 14,
  },
  controlSlot: {
    alignItems: "center",
    gap: 7,
    minWidth: 74,
  },
  controlCircleCard: {
    width: 64,
    height: 64,
  },
  controlCircleInner: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  controlLabel: {
    fontSize: 11.5,
  },
  endCallBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.28)",
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.42,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
});

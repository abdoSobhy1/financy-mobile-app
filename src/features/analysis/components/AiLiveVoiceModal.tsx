import React, { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import type { AiProposedTransactionAction } from "../services/aiChatService";
import type {
  LiveTranscriptTurn,
  LiveVoiceStatus,
} from "../services/aiLiveVoiceService";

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
  onConfirmProposal: (proposalId: string) => void;
  onDismissProposal: (proposalId: string) => void;
  onMinimize: () => void;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onRetry: () => void;
  onEndCall: () => void;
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
  onConfirmProposal,
  onDismissProposal,
  onMinimize,
  onToggleMute,
  onInterrupt,
  onRetry,
  onEndCall,
}) => {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const ringAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) return;
    if (status === "speaking" || status === "thinking") {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: status === "speaking" ? 1.16 : 1.07,
            duration: status === "speaking" ? 420 : 700,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 0.96,
            duration: status === "speaking" ? 420 : 700,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      );
      loop.start();
      return () => loop.stop();
    }

    const targetScale =
      status === "listening" && !isMuted ? 1 + Math.min(0.28, micLevel * 0.35) : 1;
    Animated.spring(pulseAnim, {
      toValue: targetScale,
      useNativeDriver: true,
      speed: 24,
      bounciness: 4,
    }).start();
  }, [visible, status, micLevel, isMuted, pulseAnim]);

  useEffect(() => {
    if (!visible) return;
    if (status === "listening" || status === "speaking") {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(ringAnim, {
            toValue: 1,
            duration: 1500,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(ringAnim, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ]),
      );
      loop.start();
      return () => loop.stop();
    }
    ringAnim.setValue(0);
  }, [visible, status, ringAnim]);

  useEffect(() => {
    if (transcriptTurns.length > 0) {
      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 60);
    }
  }, [transcriptTurns]);

  const statusMeta = (() => {
    switch (status) {
      case "connecting":
        return { label: "Connecting to Gemini Live...", accent: colors.primary };
      case "listening":
        return {
          label: isMuted ? "Mic muted" : "Listening — speak freely",
          accent: isMuted ? colors.onSurfaceVariant : "#22C55E",
        };
      case "speaking":
        return { label: "Financy AI is speaking...", accent: colors.primary };
      case "thinking":
        return { label: "Checking your records...", accent: "#F59E0B" };
      case "error":
        return { label: "Connection interrupted", accent: colors.error };
      default:
        return { label: "Live Voice", accent: colors.primary };
    }
  })();

  const ringScale = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.6],
  });
  const ringOpacity = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 0],
  });

  const hasProposals = pendingProposals.length > 0;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      statusBarTranslucent
      onRequestClose={onMinimize}
    >
      <View
        style={[
          styles.container,
          {
            backgroundColor: isDark ? "#080A0F" : colors.background,
            paddingTop: insets.top + 12,
            paddingBottom: Math.max(insets.bottom, 20) + 12,
          },
        ]}
      >
        {/* Top Bar: Minimize + Live Badge + Voice */}
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={onMinimize}
            activeOpacity={0.8}
            accessibilityLabel="Minimize live call to floating bubble"
            style={[
              styles.minimizeBtn,
              {
                backgroundColor: isDark ? "#151B28" : colors.surfaceVariant,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <Ionicons name="chevron-down" size={18} color={colors.onBackground} />
            <Text style={[styles.minimizeText, { color: colors.onBackground }]}>
              Minimize
            </Text>
          </TouchableOpacity>

          <View
            style={[
              styles.liveBadge,
              {
                backgroundColor: isDark ? "#121824" : colors.primaryContainer,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <View style={[styles.liveDot, { backgroundColor: statusMeta.accent }]} />
            <Text style={[styles.liveBadgeText, { color: colors.onBackground }]}>
              Live • {voiceName}
            </Text>
          </View>
        </View>

        {/* Center Pulsing Voice Orb */}
        <View style={[styles.orbSection, hasProposals && styles.orbSectionCompact]}>
          <View style={[styles.orbWrapper, hasProposals && styles.orbWrapperCompact]}>
            <Animated.View
              style={[
                styles.outerRing,
                hasProposals && styles.orbCompactSize,
                {
                  borderColor: statusMeta.accent,
                  transform: [{ scale: ringScale }],
                  opacity: ringOpacity,
                },
              ]}
            />
            <Animated.View
              style={[
                styles.orbCore,
                hasProposals && styles.orbCompactSize,
                {
                  backgroundColor: isDark ? "#121A2B" : colors.primaryContainer,
                  borderColor: statusMeta.accent,
                  transform: [{ scale: pulseAnim }],
                },
              ]}
            >
              {status === "connecting" ? (
                <ActivityIndicator size="large" color={colors.primary} />
              ) : (
                <Ionicons
                  name={
                    status === "error"
                      ? "warning-outline"
                      : status === "speaking"
                        ? "volume-high"
                        : isMuted
                          ? "mic-off"
                          : "radio-outline"
                  }
                  size={hasProposals ? 32 : 44}
                  color={statusMeta.accent}
                />
              )}
            </Animated.View>
          </View>

          <Text style={[styles.statusLabel, { color: colors.onBackground }]}>
            {statusMeta.label}
          </Text>
          {modelName ? (
            <Text style={[styles.modelCaption, { color: colors.onSurfaceVariant }]}>
              {modelName} • Unlimited
            </Text>
          ) : null}

          {errorMessage ? (
            <View
              style={[
                styles.errorCard,
                { backgroundColor: colors.errorContainer },
              ]}
            >
              <Text style={[styles.errorText, { color: colors.onErrorContainer }]}>
                {errorMessage}
              </Text>
              <TouchableOpacity
                onPress={onRetry}
                style={[styles.retryBtn, { backgroundColor: colors.error }]}
              >
                <Text style={styles.retryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        {/* Live Action Proposal Cards (Add / Update / Delete / Transfer) */}
        {hasProposals ? (
          <View style={styles.proposalsWrap}>
            <ScrollView
              style={styles.proposalsScroll}
              contentContainerStyle={styles.proposalsContent}
              showsVerticalScrollIndicator={false}
            >
              {pendingProposals.map((item) => {
                const isConfirming = confirmingProposalId === item.id;
                const badgeMeta =
                  item.kind === "delete_transaction"
                    ? { label: "DELETE", bg: "#DC2626" }
                    : item.kind === "update_transaction"
                      ? { label: "UPDATE", bg: "#2563EB" }
                      : item.type === "transfer"
                        ? { label: "TRANSFER", bg: "#0891B2" }
                        : item.type === "income"
                          ? { label: "INCOME", bg: "#16A34A" }
                          : { label: "EXPENSE", bg: "#D97706" };

                const amountLabel =
                  item.kind === "update_transaction" &&
                  typeof item.previousAmount === "number" &&
                  item.previousAmount !== item.amount
                    ? `${item.previousAmount} → ${item.amount} EGP`
                    : `${item.amount} EGP`;

                const walletRoute =
                  item.type === "transfer" && item.toAccountName
                    ? `${item.accountName} → ${item.toAccountName}`
                    : item.accountName;

                const metaParts = [
                  item.categoryName,
                  item.budgetName ? `Budget: ${item.budgetName}` : undefined,
                  walletRoute,
                  item.date,
                ].filter(Boolean);

                return (
                  <View
                    key={item.id}
                    style={[
                      styles.proposalCard,
                      {
                        backgroundColor: isDark ? "#121722" : colors.surface,
                        borderColor: colors.primary,
                      },
                    ]}
                  >
                    <View style={styles.proposalTopRow}>
                      <View style={[styles.proposalBadge, { backgroundColor: badgeMeta.bg }]}>
                        <Text style={styles.proposalBadgeText}>{badgeMeta.label}</Text>
                      </View>
                      <Text style={[styles.proposalAmount, { color: colors.onBackground }]}>
                        {amountLabel}
                      </Text>
                    </View>

                    <Text style={[styles.proposalDesc, { color: colors.onBackground }]}>
                      {item.description}
                    </Text>

                    {metaParts.length > 0 ? (
                      <Text style={[styles.proposalMeta, { color: colors.onSurfaceVariant }]}>
                        {metaParts.join(" · ")}
                      </Text>
                    ) : null}

                    <View style={styles.proposalActions}>
                      <TouchableOpacity
                        onPress={() => onDismissProposal(item.id)}
                        disabled={isConfirming}
                        style={[
                          styles.proposalBtnSecondary,
                          { borderColor: colors.outlineVariant },
                        ]}
                      >
                        <Text
                          style={[
                            styles.proposalBtnSecondaryText,
                            { color: colors.onSurfaceVariant },
                          ]}
                        >
                          Cancel
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        onPress={() => onConfirmProposal(item.id)}
                        disabled={isConfirming}
                        style={[
                          styles.proposalBtnPrimary,
                          {
                            backgroundColor:
                              item.kind === "delete_transaction"
                                ? "#DC2626"
                                : colors.primary,
                            opacity: isConfirming ? 0.7 : 1,
                          },
                        ]}
                      >
                        {isConfirming ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <>
                            <Ionicons name="checkmark" size={16} color="#FFFFFF" />
                            <Text style={styles.proposalBtnPrimaryText}>
                              {item.kind === "delete_transaction"
                                ? "Confirm Delete"
                                : "Confirm & Save"}
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {/* Live Scrolling Captions */}
        <View
          style={[
            styles.captionsCard,
            hasProposals && styles.captionsCardCompact,
            {
              backgroundColor: isDark ? "#10141D" : colors.surfaceVariant,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
          <ScrollView
            ref={scrollRef}
            contentContainerStyle={styles.captionsContent}
            showsVerticalScrollIndicator={false}
          >
            {transcriptTurns.length === 0 ? (
              <Text style={[styles.captionPlaceholder, { color: colors.onSurfaceVariant }]}>
                Speak freely in Egyptian Arabic or English — ask about your spending, or tell me to add, update, or delete a transaction.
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
                            : colors.primary,
                      },
                    ]}
                  >
                    {turn.role === "user" ? "You" : "Financy AI"}
                  </Text>
                  <Text style={[styles.turnText, { color: colors.onBackground }]}>
                    {turn.text}
                  </Text>
                </View>
              ))
            )}
          </ScrollView>
        </View>

        {/* Bottom Call Controls */}
        <View style={styles.controlsRow}>
          <TouchableOpacity
            onPress={onToggleMute}
            activeOpacity={0.8}
            style={[
              styles.controlBtn,
              {
                backgroundColor: isMuted
                  ? colors.errorContainer
                  : isDark
                    ? "#1A202E"
                    : colors.surfaceVariant,
              },
            ]}
          >
            <Ionicons
              name={isMuted ? "mic-off" : "mic"}
              size={24}
              color={isMuted ? colors.error : colors.onBackground}
            />
            <Text
              style={[
                styles.controlLabel,
                { color: isMuted ? colors.error : colors.onSurfaceVariant },
              ]}
            >
              {isMuted ? "Unmute" : "Mute"}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={onEndCall}
            activeOpacity={0.82}
            style={[styles.endCallBtn, { backgroundColor: "#DC2626" }]}
          >
            <Ionicons
              name="call"
              size={28}
              color="#FFFFFF"
              style={{ transform: [{ rotate: "135deg" }] }}
            />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={onInterrupt}
            activeOpacity={0.8}
            disabled={status !== "speaking"}
            style={[
              styles.controlBtn,
              {
                backgroundColor: isDark ? "#1A202E" : colors.surfaceVariant,
                opacity: status === "speaking" ? 1 : 0.45,
              },
            ]}
          >
            <Ionicons name="hand-left-outline" size={23} color={colors.onBackground} />
            <Text style={[styles.controlLabel, { color: colors.onSurfaceVariant }]}>
              Interrupt
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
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
  minimizeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  minimizeText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  liveBadgeText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  orbSection: {
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 8,
  },
  orbSectionCompact: {
    marginVertical: 2,
  },
  orbWrapper: {
    width: 158,
    height: 158,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  orbWrapperCompact: {
    width: 102,
    height: 102,
    marginBottom: 8,
  },
  outerRing: {
    position: "absolute",
    width: 118,
    height: 118,
    borderRadius: 59,
    borderWidth: 2,
  },
  orbCore: {
    width: 118,
    height: 118,
    borderRadius: 59,
    borderWidth: 2.5,
    alignItems: "center",
    justifyContent: "center",
  },
  orbCompactSize: {
    width: 78,
    height: 78,
    borderRadius: 39,
  },
  statusLabel: {
    fontSize: 17,
    fontWeight: "700",
    textAlign: "center",
  },
  modelCaption: {
    fontSize: 11.5,
    marginTop: 3,
  },
  errorCard: {
    marginTop: 12,
    padding: 12,
    borderRadius: 14,
    width: "100%",
    alignItems: "center",
    gap: 8,
  },
  errorText: {
    fontSize: 12.5,
    textAlign: "center",
  },
  retryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 7,
    borderRadius: 999,
  },
  retryBtnText: {
    color: "#FFFFFF",
    fontSize: 12.5,
    fontWeight: "700",
  },
  proposalsWrap: {
    maxHeight: 205,
    marginVertical: 6,
  },
  proposalsScroll: {
    flexGrow: 0,
  },
  proposalsContent: {
    gap: 8,
  },
  proposalCard: {
    borderRadius: 16,
    borderWidth: 1.2,
    padding: 12,
    gap: 6,
  },
  proposalTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  proposalBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  proposalBadgeText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  proposalAmount: {
    fontSize: 15,
    fontWeight: "800",
  },
  proposalDesc: {
    fontSize: 14,
    fontWeight: "700",
  },
  proposalMeta: {
    fontSize: 11.5,
  },
  proposalActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 4,
  },
  proposalBtnSecondary: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  proposalBtnSecondaryText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  proposalBtnPrimary: {
    flex: 1.6,
    flexDirection: "row",
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  proposalBtnPrimaryText: {
    color: "#FFFFFF",
    fontSize: 12.5,
    fontWeight: "700",
  },
  captionsCard: {
    height: 160,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  captionsCardCompact: {
    height: 108,
  },
  captionsContent: {
    gap: 8,
  },
  captionPlaceholder: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 28,
  },
  turnRow: {
    gap: 2,
  },
  turnRole: {
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  turnText: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-evenly",
    marginTop: 12,
  },
  controlBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  controlLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  endCallBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
  },
});

import React, { useEffect, useMemo, useRef } from "react";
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
import { LinearGradient } from "expo-linear-gradient";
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
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const ringAnim = useRef(new Animated.Value(0)).current;
  const glowRiseAnim = useRef(new Animated.Value(0.35)).current;
  const swayAnim = useRef(new Animated.Value(0)).current;

  const isPaused = status === "paused";
  const isSpeaking = status === "speaking";

  // Smooth horizontal sway of the luminous bottom glow inside the sphere
  useEffect(() => {
    if (!visible) return;
    swayAnim.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(swayAnim, {
          toValue: 1,
          duration: isPaused ? 4200 : isSpeaking ? 1300 : 2400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(swayAnim, {
          toValue: -1,
          duration: isPaused ? 4200 : isSpeaking ? 1300 : 2400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [visible, isPaused, isSpeaking, swayAnim]);

  // Voice-reactive breathing & rising glow intensity
  useEffect(() => {
    if (!visible) return;
    if (isSpeaking || status === "thinking") {
      const pulseLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: isSpeaking ? 1.1 : 1.05,
            duration: isSpeaking ? 360 : 620,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 0.98,
            duration: isSpeaking ? 360 : 620,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      );
      const glowLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(glowRiseAnim, {
            toValue: isSpeaking ? 1 : 0.7,
            duration: isSpeaking ? 340 : 600,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(glowRiseAnim, {
            toValue: isSpeaking ? 0.55 : 0.4,
            duration: isSpeaking ? 340 : 600,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      );
      pulseLoop.start();
      glowLoop.start();
      return () => {
        pulseLoop.stop();
        glowLoop.stop();
      };
    }

    const activeLevel =
      status === "listening" && !isMuted ? Math.min(1, Math.max(0, micLevel)) : 0;
    const targetScale = isPaused ? 0.96 : 1 + activeLevel * 0.16;
    const targetGlow = isPaused ? 0.16 : isMuted ? 0.2 : 0.34 + activeLevel * 0.66;

    Animated.parallel([
      Animated.spring(pulseAnim, {
        toValue: targetScale,
        useNativeDriver: true,
        speed: 24,
        bounciness: 3,
      }),
      Animated.spring(glowRiseAnim, {
        toValue: targetGlow,
        useNativeDriver: true,
        speed: 22,
        bounciness: 2,
      }),
    ]).start();
  }, [visible, status, micLevel, isMuted, isPaused, isSpeaking, pulseAnim, glowRiseAnim]);

  useEffect(() => {
    if (!visible) return;
    if ((status === "listening" && !isMuted) || isSpeaking) {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(ringAnim, {
            toValue: 1,
            duration: 1700,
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
  }, [visible, status, isMuted, isSpeaking, ringAnim]);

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
        return { label: "Connecting to Live Voice...", accent: colors.primary };
      case "listening":
        return {
          label: isMuted ? "Mic muted" : "Listening — speak freely",
          accent: isMuted ? colors.onSurfaceVariant : colors.primary,
        };
      case "speaking":
        return { label: "Financy AI is speaking...", accent: colors.tertiary || colors.primary };
      case "thinking":
        return { label: "Checking your records...", accent: colors.secondary || colors.primary };
      case "paused":
        return { label: "Paused (idle) — tap orb to resume", accent: colors.onSurfaceVariant };
      case "error":
        return { label: "Connection interrupted", accent: colors.error };
      default:
        return { label: "Live Voice", accent: colors.primary };
    }
  }, [status, isMuted, colors]);

  const ringScale = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.52],
  });
  const ringOpacity = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.3, 0],
  });

  const hasProposals = pendingProposals.length > 0;
  const orbSize = hasProposals ? 88 : 134;

  const glowTranslateY = glowRiseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [orbSize * 0.42, -orbSize * 0.04],
  });
  const glowTranslateX = swayAnim.interpolate({
    inputRange: [-1, 1],
    outputRange: [-orbSize * 0.14, orbSize * 0.14],
  });
  const glowScale = glowRiseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.92, 1.24],
  });

  // Material You luminous sphere colors (100% derived from active theme)
  const sphereBaseColors = isDark
    ? ([colors.surface, colors.background] as const)
    : ([colors.surfaceVariant, colors.primaryContainer] as const);

  const glowColors = isPaused
    ? ([
        "transparent",
        hexWithAlpha(colors.onSurfaceVariant, "28"),
        hexWithAlpha(colors.onSurfaceVariant, "55"),
      ] as const)
    : status === "error"
      ? ([
          "transparent",
          hexWithAlpha(colors.error, "66"),
          colors.error,
        ] as const)
      : ([
          "transparent",
          hexWithAlpha(colors.tertiary || colors.secondary || colors.primary, "88"),
          hexWithAlpha(colors.primary, "DD"),
          isDark ? colors.primary : colors.primaryContainer,
        ] as const);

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
            backgroundColor: colors.background,
            paddingTop: insets.top + 12,
            paddingBottom: Math.max(insets.bottom, 20) + 12,
          },
        ]}
      >
        {/* Top Bar: Minimize + Live Badge */}
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={onMinimize}
            activeOpacity={0.8}
            accessibilityLabel="Minimize live call to floating bubble"
            style={[
              styles.minimizeBtn,
              {
                backgroundColor: colors.surfaceVariant,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <Ionicons name="chevron-down" size={18} color={colors.onSurface} />
            <Text style={[styles.minimizeText, { color: colors.onSurface }]}>
              Minimize
            </Text>
          </TouchableOpacity>

          <View
            style={[
              styles.liveBadge,
              {
                backgroundColor: colors.primaryContainer,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <View style={[styles.liveDot, { backgroundColor: statusMeta.accent }]} />
            <Text style={[styles.liveBadgeText, { color: colors.onPrimaryContainer }]}>
              Live • {voiceName}
            </Text>
          </View>
        </View>

        {/* Optional 1-tap enable banner for outside-app floating bubble */}
        {!canDrawOutsideOverlay ? (
          <TouchableOpacity
            onPress={onRequestOverlayPermission}
            activeOpacity={0.82}
            style={[
              styles.overlayBanner,
              {
                backgroundColor: colors.secondaryContainer,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <Ionicons name="layers-outline" size={16} color={colors.onSecondaryContainer} />
            <Text
              style={[
                styles.overlayBannerText,
                { color: colors.onSecondaryContainer },
              ]}
              numberOfLines={1}
            >
              Enable floating bubble over other apps
            </Text>
            <Ionicons name="chevron-forward" size={15} color={colors.onSecondaryContainer} />
          </TouchableOpacity>
        ) : null}

        {/* Center Material You Luminous Voice Orb */}
        <View style={[styles.orbSection, hasProposals && styles.orbSectionCompact]}>
          <TouchableOpacity
            onPress={isPaused ? onResume : isSpeaking ? onInterrupt : undefined}
            activeOpacity={isPaused || isSpeaking ? 0.85 : 1}
            style={[
              styles.orbWrapper,
              {
                width: orbSize + 36,
                height: orbSize + 36,
              },
              hasProposals && styles.orbWrapperCompact,
            ]}
          >
            <Animated.View
              style={[
                styles.outerRing,
                {
                  width: orbSize,
                  height: orbSize,
                  borderRadius: orbSize / 2,
                  borderColor: statusMeta.accent,
                  transform: [{ scale: ringScale }],
                  opacity: ringOpacity,
                },
              ]}
            />

            <Animated.View
              style={[
                styles.orbSphere,
                {
                  width: orbSize,
                  height: orbSize,
                  borderRadius: orbSize / 2,
                  borderColor: hexWithAlpha(colors.primary, isDark ? "55" : "44"),
                  shadowColor: colors.primary,
                  transform: [{ scale: pulseAnim }],
                },
              ]}
            >
              {/* Deep Material You Sphere Base */}
              <LinearGradient
                colors={[...sphereBaseColors]}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                style={styles.absFill}
              />

              {/* Bottom-Up Voice-Reactive Material You Luminous Glow */}
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.glowLayer,
                  {
                    width: orbSize * 1.4,
                    height: orbSize * 1.2,
                    left: -orbSize * 0.2,
                    bottom: -orbSize * 0.25,
                    transform: [
                      { translateY: glowTranslateY },
                      { translateX: glowTranslateX },
                      { scale: glowScale },
                    ],
                  },
                ]}
              >
                <LinearGradient
                  colors={[...glowColors]}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 1 }}
                  style={styles.absFill}
                />
              </Animated.View>

              {/* Soft Luminous Rim Highlight at Bottom Edge */}
              {!isPaused ? (
                <LinearGradient
                  colors={[
                    "transparent",
                    hexWithAlpha(colors.onPrimary, isDark ? "30" : "45"),
                  ]}
                  start={{ x: 0.5, y: 0.65 }}
                  end={{ x: 0.5, y: 1 }}
                  style={styles.absFill}
                  pointerEvents="none"
                />
              ) : null}

              {/* Minimal Center Affordance only when Connecting / Paused / Muted / Error */}
              {status === "connecting" ? (
                <ActivityIndicator size="large" color={colors.primary} />
              ) : isPaused ? (
                <View
                  style={[
                    styles.centerIconPill,
                    { backgroundColor: hexWithAlpha(colors.surface, "CC") },
                  ]}
                >
                  <Ionicons
                    name="play"
                    size={hasProposals ? 22 : 30}
                    color={colors.primary}
                    style={{ marginLeft: 3 }}
                  />
                </View>
              ) : status === "error" ? (
                <Ionicons name="warning-outline" size={32} color={colors.error} />
              ) : isMuted ? (
                <View
                  style={[
                    styles.centerIconPill,
                    { backgroundColor: hexWithAlpha(colors.errorContainer, "DD") },
                  ]}
                >
                  <Ionicons name="mic-off" size={24} color={colors.onErrorContainer} />
                </View>
              ) : null}
            </Animated.View>
          </TouchableOpacity>

          <Text style={[styles.statusLabel, { color: colors.onBackground }]}>
            {statusMeta.label}
          </Text>
          {modelName ? (
            <Text style={[styles.modelCaption, { color: colors.onSurfaceVariant }]}>
              {modelName} • Auto-pauses after 30s idle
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
                <Text style={[styles.retryBtnText, { color: colors.onError }]}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        {/* Live Action Proposal Cards */}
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
                    ? {
                        label: "DELETE",
                        bg: colors.errorContainer,
                        fg: colors.onErrorContainer,
                      }
                    : item.kind === "update_transaction"
                      ? {
                          label: "UPDATE",
                          bg: colors.secondaryContainer,
                          fg: colors.onSecondaryContainer,
                        }
                      : item.type === "transfer"
                        ? {
                            label: "TRANSFER",
                            bg: colors.tertiaryContainer || colors.secondaryContainer,
                            fg: colors.onTertiaryContainer || colors.onSecondaryContainer,
                          }
                        : item.type === "income"
                          ? {
                              label: "INCOME",
                              bg: colors.primaryContainer,
                              fg: colors.onPrimaryContainer,
                            }
                          : {
                              label: "EXPENSE",
                              bg: colors.surfaceVariant,
                              fg: colors.onSurfaceVariant,
                            };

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
                        backgroundColor: colors.surface,
                        borderColor: colors.primary,
                      },
                    ]}
                  >
                    <View style={styles.proposalTopRow}>
                      <View style={[styles.proposalBadge, { backgroundColor: badgeMeta.bg }]}>
                        <Text style={[styles.proposalBadgeText, { color: badgeMeta.fg }]}>
                          {badgeMeta.label}
                        </Text>
                      </View>
                      <Text style={[styles.proposalAmount, { color: colors.onSurface }]}>
                        {amountLabel}
                      </Text>
                    </View>

                    <Text style={[styles.proposalDesc, { color: colors.onSurface }]}>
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
                          {
                            backgroundColor: colors.surfaceVariant,
                            borderColor: colors.outlineVariant,
                          },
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
                                ? colors.error
                                : colors.primary,
                            opacity: isConfirming ? 0.7 : 1,
                          },
                        ]}
                      >
                        {isConfirming ? (
                          <ActivityIndicator
                            size="small"
                            color={
                              item.kind === "delete_transaction"
                                ? colors.onError
                                : colors.onPrimary
                            }
                          />
                        ) : (
                          <>
                            <Ionicons
                              name="checkmark"
                              size={16}
                              color={
                                item.kind === "delete_transaction"
                                  ? colors.onError
                                  : colors.onPrimary
                              }
                            />
                            <Text
                              style={[
                                styles.proposalBtnPrimaryText,
                                {
                                  color:
                                    item.kind === "delete_transaction"
                                      ? colors.onError
                                      : colors.onPrimary,
                                },
                              ]}
                            >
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
              backgroundColor: colors.surface,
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
                  <Text style={[styles.turnText, { color: colors.onSurface }]}>
                    {turn.text}
                  </Text>
                </View>
              ))
            )}
          </ScrollView>
        </View>

        {/* Bottom Material You Tonal Call Controls */}
        <View style={styles.controlsRow}>
          {isPaused ? (
            <TouchableOpacity
              onPress={onResume}
              activeOpacity={0.82}
              style={[styles.controlBtn, { backgroundColor: colors.primary }]}
            >
              <Ionicons
                name="play"
                size={24}
                color={colors.onPrimary}
                style={{ marginLeft: 2 }}
              />
              <Text style={[styles.controlLabel, { color: colors.onPrimary }]}>
                Resume
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPress={onToggleMute}
              activeOpacity={0.8}
              style={[
                styles.controlBtn,
                {
                  backgroundColor: isMuted
                    ? colors.errorContainer
                    : colors.surfaceVariant,
                },
              ]}
            >
              <Ionicons
                name={isMuted ? "mic-off" : "mic"}
                size={24}
                color={isMuted ? colors.onErrorContainer : colors.onSurface}
              />
              <Text
                style={[
                  styles.controlLabel,
                  { color: isMuted ? colors.onErrorContainer : colors.onSurfaceVariant },
                ]}
              >
                {isMuted ? "Unmute" : "Mute"}
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            onPress={onEndCall}
            activeOpacity={0.82}
            style={[styles.endCallBtn, { backgroundColor: colors.error }]}
          >
            <Ionicons
              name="call"
              size={28}
              color={colors.onError}
              style={{ transform: [{ rotate: "135deg" }] }}
            />
          </TouchableOpacity>

          {isSpeaking ? (
            <TouchableOpacity
              onPress={onInterrupt}
              activeOpacity={0.8}
              style={[
                styles.controlBtn,
                { backgroundColor: colors.secondaryContainer },
              ]}
            >
              <Ionicons
                name="hand-left-outline"
                size={23}
                color={colors.onSecondaryContainer}
              />
              <Text style={[styles.controlLabel, { color: colors.onSecondaryContainer }]}>
                Interrupt
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPress={isPaused ? onResume : onPause}
              disabled={status === "connecting"}
              activeOpacity={0.8}
              style={[
                styles.controlBtn,
                {
                  backgroundColor: colors.surfaceVariant,
                  opacity: status === "connecting" ? 0.45 : 1,
                },
              ]}
            >
              <Ionicons
                name={isPaused ? "play-outline" : "pause-outline"}
                size={23}
                color={colors.onSurface}
              />
              <Text style={[styles.controlLabel, { color: colors.onSurfaceVariant }]}>
                {isPaused ? "Resume" : "Pause"}
              </Text>
            </TouchableOpacity>
          )}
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
  absFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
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
  overlayBanner: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  overlayBannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
  },
  orbSection: {
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 6,
  },
  orbSectionCompact: {
    marginVertical: 2,
  },
  orbWrapper: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  orbWrapperCompact: {
    marginBottom: 8,
  },
  outerRing: {
    position: "absolute",
    borderWidth: 2,
  },
  orbSphere: {
    overflow: "hidden",
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  glowLayer: {
    position: "absolute",
  },
  centerIconPill: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  statusLabel: {
    fontSize: 16.5,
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
    fontSize: 12.5,
    fontWeight: "700",
  },
  proposalsWrap: {
    maxHeight: 200,
    marginVertical: 4,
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
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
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
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  proposalBtnPrimaryText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  captionsCard: {
    height: 150,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  captionsCardCompact: {
    height: 100,
  },
  captionsContent: {
    gap: 8,
  },
  captionPlaceholder: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 26,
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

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
            toValue: status === "speaking" ? 1.18 : 1.08,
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

    const targetScale = status === "listening" && !isMuted ? 1 + Math.min(0.28, micLevel * 0.35) : 1;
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
    outputRange: [1, 1.65],
  });
  const ringOpacity = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 0],
  });

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      statusBarTranslucent
      onRequestClose={onEndCall}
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
        {/* Top Bar */}
        <View style={styles.topBar}>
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
              Gemini Live • Unlimited
            </Text>
          </View>

          <Text style={[styles.voiceMetaText, { color: colors.onSurfaceVariant }]}>
            Voice: {voiceName}
          </Text>
        </View>

        {/* Center Pulsing Voice Orb */}
        <View style={styles.orbSection}>
          <View style={styles.orbWrapper}>
            <Animated.View
              style={[
                styles.outerRing,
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
                  size={44}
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
              {modelName}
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

        {/* Live Scrolling Captions */}
        <View
          style={[
            styles.captionsCard,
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
                Talk naturally in Egyptian Arabic or English — ask about your spending, wallets, or budgets.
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
            <Ionicons name="call" size={28} color="#FFFFFF" style={{ transform: [{ rotate: "135deg" }] }} />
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
  voiceMetaText: {
    fontSize: 12,
    fontWeight: "600",
  },
  orbSection: {
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 12,
  },
  orbWrapper: {
    width: 170,
    height: 170,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  outerRing: {
    position: "absolute",
    width: 122,
    height: 122,
    borderRadius: 61,
    borderWidth: 2,
  },
  orbCore: {
    width: 122,
    height: 122,
    borderRadius: 61,
    borderWidth: 2.5,
    alignItems: "center",
    justifyContent: "center",
  },
  statusLabel: {
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
  },
  modelCaption: {
    fontSize: 11.5,
    marginTop: 4,
  },
  errorCard: {
    marginTop: 14,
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
  captionsCard: {
    height: 175,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  captionsContent: {
    gap: 10,
  },
  captionPlaceholder: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "center",
    marginTop: 42,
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
    fontSize: 14,
    lineHeight: 20,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-evenly",
    marginTop: 16,
  },
  controlBtn: {
    width: 74,
    height: 74,
    borderRadius: 37,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  controlLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  endCallBtn: {
    width: 74,
    height: 74,
    borderRadius: 37,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
  },
});

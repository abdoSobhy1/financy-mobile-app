import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  PanResponder,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";

interface AiLiveFloatingBubbleProps {
  status: LiveVoiceStatus;
  isMuted: boolean;
  micLevel: number;
  pendingProposalCount: number;
  onExpand: () => void;
  onToggleMute: () => void;
  onResume: () => void;
  onEndCall: () => void;
}

const BUBBLE_WIDTH = 192;
const BUBBLE_HEIGHT = 58;
const EDGE_MARGIN = 12;

const GEMINI_GRADIENT = ["#4285F4", "#22D3EE", "#9B72CB", "#EC4899", "#4285F4"] as const;
const PAUSED_GRADIENT = ["#475569", "#64748B", "#334155", "#64748B"] as const;

export const AiLiveFloatingBubble: React.FC<AiLiveFloatingBubbleProps> = ({
  status,
  isMuted,
  micLevel,
  pendingProposalCount,
  onExpand,
  onToggleMute,
  onResume,
  onEndCall,
}) => {
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const initialX = Math.max(EDGE_MARGIN, screenWidth - BUBBLE_WIDTH - EDGE_MARGIN);
  const initialY = Math.max(insets.top + 64, screenHeight - insets.bottom - 175);

  const pan = useRef(new Animated.ValueXY({ x: initialX, y: initialY })).current;
  const posRef = useRef({ x: initialX, y: initialY });
  const dragStartRef = useRef({ x: initialX, y: initialY });

  const spinAnim = useRef(new Animated.Value(0)).current;
  const orbScaleAnim = useRef(new Animated.Value(1)).current;
  const waveAnim = useRef(new Animated.Value(0)).current;

  const boundsRef = useRef({ screenWidth, screenHeight, top: insets.top, bottom: insets.bottom });
  boundsRef.current = { screenWidth, screenHeight, top: insets.top, bottom: insets.bottom };

  const isPaused = status === "paused";
  const isSpeaking = status === "speaking";

  useEffect(() => {
    const sub = pan.addListener((val) => {
      posRef.current = { x: val.x, y: val.y };
    });
    return () => pan.removeListener(sub);
  }, [pan]);

  // Continuous Gemini gradient rotation
  useEffect(() => {
    spinAnim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: isPaused ? 9000 : isSpeaking ? 2000 : 3800,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [isPaused, isSpeaking, spinAnim]);

  // Animated 4-bar waveform pulse while speaking or listening
  useEffect(() => {
    if (isPaused || isMuted) {
      waveAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(waveAnim, {
          toValue: 1,
          duration: isSpeaking ? 260 : 480,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.timing(waveAnim, {
          toValue: 0,
          duration: isSpeaking ? 260 : 480,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [isPaused, isMuted, isSpeaking, waveAnim]);

  // Voice-reactive orb scale
  useEffect(() => {
    const targetScale = isPaused
      ? 1
      : isSpeaking
        ? 1.1
        : isMuted
          ? 0.96
          : 1 + Math.min(0.2, micLevel * 0.28);
    Animated.spring(orbScaleAnim, {
      toValue: targetScale,
      useNativeDriver: true,
      speed: 28,
      bounciness: 3,
    }).start();
  }, [isPaused, isSpeaking, isMuted, micLevel, orbScaleAnim]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_evt, gesture) =>
        Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6,
      onPanResponderGrant: () => {
        dragStartRef.current = { ...posRef.current };
      },
      onPanResponderMove: (_evt, gesture) => {
        const b = boundsRef.current;
        const minX = EDGE_MARGIN;
        const maxX = Math.max(EDGE_MARGIN, b.screenWidth - BUBBLE_WIDTH - EDGE_MARGIN);
        const minY = b.top + 12;
        const maxY = Math.max(minY, b.screenHeight - b.bottom - BUBBLE_HEIGHT - 16);
        const nextX = Math.min(maxX, Math.max(minX, dragStartRef.current.x + gesture.dx));
        const nextY = Math.min(maxY, Math.max(minY, dragStartRef.current.y + gesture.dy));
        pan.setValue({ x: nextX, y: nextY });
      },
      onPanResponderRelease: (_evt, gesture) => {
        const b = boundsRef.current;
        const minX = EDGE_MARGIN;
        const maxX = Math.max(EDGE_MARGIN, b.screenWidth - BUBBLE_WIDTH - EDGE_MARGIN);
        const minY = b.top + 12;
        const maxY = Math.max(minY, b.screenHeight - b.bottom - BUBBLE_HEIGHT - 16);
        const currentX = dragStartRef.current.x + gesture.dx;
        const currentY = dragStartRef.current.y + gesture.dy;
        const snapX = currentX + BUBBLE_WIDTH / 2 < b.screenWidth / 2 ? minX : maxX;
        const clampedY = Math.min(maxY, Math.max(minY, currentY));

        Animated.spring(pan, {
          toValue: { x: snapX, y: clampedY },
          useNativeDriver: false,
          friction: 7,
          tension: 70,
        }).start();
      },
    }),
  ).current;

  const spinInterpolate = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });

  const activeAmp = isSpeaking ? 0.88 : isMuted || isPaused ? 0 : Math.max(0.22, micLevel);
  const bar1H = waveAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [5, 5 + 11 * activeAmp],
  });
  const bar2H = waveAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [5 + 10 * activeAmp, 6],
  });
  const bar3H = waveAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [6, 5 + 13 * activeAmp],
  });
  const bar4H = waveAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [5 + 8 * activeAmp, 5],
  });

  const statusText =
    pendingProposalCount > 0
      ? `${pendingProposalCount} confirm`
      : isPaused
        ? "Paused"
        : isSpeaking
          ? "Speaking"
          : status === "thinking"
            ? "Checking..."
            : status === "connecting"
              ? "Connecting"
              : isMuted
                ? "Muted"
                : "Listening";

  const statusColor =
    pendingProposalCount > 0
      ? "#FBBF24"
      : isPaused
        ? "#94A3B8"
        : isSpeaking
          ? "#38BDF8"
          : status === "error" || isMuted
            ? "#F87171"
            : "#4ADE80";

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none">
      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.outerClip,
          { transform: pan.getTranslateTransform() },
        ]}
      >
        {/* Rotating Gemini Gradient Border Aura */}
        <Animated.View
          style={[
            styles.rotatingBorderLayer,
            { transform: [{ rotate: spinInterpolate }] },
          ]}
          pointerEvents="none"
        >
          <LinearGradient
            colors={isPaused ? [...PAUSED_GRADIENT] : [...GEMINI_GRADIENT]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.rotatingGradientFill}
          />
        </Animated.View>

        {/* Glassmorphic Dark Pill Interior */}
        <View style={styles.innerPill}>
          <TouchableOpacity
            onPress={onExpand}
            activeOpacity={0.85}
            accessibilityLabel="Expand Gemini Live Voice"
            style={styles.expandArea}
          >
            {/* Glowing Gemini Orb with Live Waveform */}
            <Animated.View
              style={[
                styles.orbShell,
                { transform: [{ scale: orbScaleAnim }] },
              ]}
            >
              <Animated.View
                style={[
                  styles.orbSpinFill,
                  { transform: [{ rotate: spinInterpolate }] },
                ]}
              >
                <LinearGradient
                  colors={isPaused ? [...PAUSED_GRADIENT] : [...GEMINI_GRADIENT]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.orbGradient}
                />
              </Animated.View>
              <View style={styles.orbCore}>
                {isPaused ? (
                  <Ionicons name="play" size={14} color="#FFFFFF" style={{ marginLeft: 2 }} />
                ) : (
                  <View style={styles.eqRow}>
                    <Animated.View style={[styles.eqBar, { height: bar1H }]} />
                    <Animated.View style={[styles.eqBar, { height: bar2H }]} />
                    <Animated.View style={[styles.eqBar, { height: bar3H }]} />
                    <Animated.View style={[styles.eqBar, { height: bar4H }]} />
                  </View>
                )}
              </View>
            </Animated.View>

            <View style={styles.textCol}>
              <Text style={styles.title} numberOfLines={1}>
                AI Live
              </Text>
              <Text style={[styles.subtitle, { color: statusColor }]} numberOfLines={1}>
                {statusText}
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={isPaused ? onResume : onToggleMute}
            activeOpacity={0.78}
            accessibilityLabel={isPaused ? "Resume live voice" : isMuted ? "Unmute mic" : "Mute mic"}
            style={[
              styles.miniBtn,
              {
                backgroundColor: isPaused
                  ? "#16A34A"
                  : isMuted
                    ? "#7F1D1D"
                    : "#1E293B",
              },
            ]}
          >
            <Ionicons
              name={isPaused ? "play" : isMuted ? "mic-off" : "mic"}
              size={14}
              color="#FFFFFF"
            />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={onEndCall}
            activeOpacity={0.82}
            accessibilityLabel="End live voice call"
            style={[styles.miniBtn, { backgroundColor: "#DC2626" }]}
          >
            <Ionicons
              name="close"
              size={16}
              color="#FFFFFF"
            />
          </TouchableOpacity>
        </View>
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  overlayRoot: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999,
    elevation: 9999,
  },
  outerClip: {
    position: "absolute",
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    borderRadius: BUBBLE_HEIGHT / 2,
    padding: 2.2,
    overflow: "hidden",
    shadowColor: "#4285F4",
    shadowOpacity: 0.48,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 14,
  },
  rotatingBorderLayer: {
    position: "absolute",
    top: -BUBBLE_WIDTH / 2,
    left: -BUBBLE_WIDTH / 4,
    width: BUBBLE_WIDTH * 1.5,
    height: BUBBLE_WIDTH * 1.5,
  },
  rotatingGradientFill: {
    flex: 1,
  },
  innerPill: {
    flex: 1,
    borderRadius: (BUBBLE_HEIGHT - 4) / 2,
    backgroundColor: "rgba(12, 17, 30, 0.96)",
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 7,
    paddingRight: 7,
    gap: 5,
  },
  expandArea: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  orbShell: {
    width: 36,
    height: 36,
    borderRadius: 18,
    overflow: "hidden",
    padding: 2.2,
    alignItems: "center",
    justifyContent: "center",
  },
  orbSpinFill: {
    position: "absolute",
    width: 48,
    height: 48,
  },
  orbGradient: {
    flex: 1,
  },
  orbCore: {
    flex: 1,
    width: "100%",
    borderRadius: 16,
    backgroundColor: "rgba(10, 15, 28, 0.82)",
    alignItems: "center",
    justifyContent: "center",
  },
  eqRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2.2,
  },
  eqBar: {
    width: 2.4,
    borderRadius: 1.2,
    backgroundColor: "#FFFFFF",
  },
  textCol: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 14,
  },
  subtitle: {
    fontSize: 10.5,
    fontWeight: "700",
    lineHeight: 13,
  },
  miniBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
});

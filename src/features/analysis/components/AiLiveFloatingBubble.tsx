import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  Vibration,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";

interface AiLiveFloatingBubbleProps {
  status: LiveVoiceStatus;
  isMuted: boolean;
  micLevel: number;
  pendingProposalCount: number;
  onExpand: () => void;
  onToggleMute: () => void;
  onPause: () => void;
  onResume: () => void;
  onInterrupt: () => void;
  onEndCall: () => void;
}

const ORB_SIZE = 62;
const EDGE_MARGIN = 12;
const DISMISS_SIZE = 74;
const DISMISS_HIT_RADIUS = 72;

function hexWithAlpha(hex: string, alphaHex: string): string {
  const clean = (hex || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    return `${clean}${alphaHex}`;
  }
  return clean;
}

export const AiLiveFloatingBubble: React.FC<AiLiveFloatingBubbleProps> = ({
  status,
  isMuted,
  micLevel,
  pendingProposalCount,
  onExpand,
  onToggleMute,
  onPause,
  onResume,
  onInterrupt,
  onEndCall,
}) => {
  const { colors, isDark } = useAppTheme();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const [isDockOpen, setIsDockOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isOverDismiss, setIsOverDismiss] = useState(false);

  const initialX = Math.max(EDGE_MARGIN, screenWidth - ORB_SIZE - EDGE_MARGIN);
  const initialY = Math.max(insets.top + 88, screenHeight * 0.44);

  const pan = useRef(new Animated.ValueXY({ x: initialX, y: initialY })).current;
  const posRef = useRef({ x: initialX, y: initialY });
  const dragStartRef = useRef({ x: initialX, y: initialY });
  const overDismissRef = useRef(false);
  const didDragRef = useRef(false);

  const glowRiseAnim = useRef(new Animated.Value(0.38)).current;
  const swayAnim = useRef(new Animated.Value(0)).current;
  const orbScaleAnim = useRef(new Animated.Value(1)).current;
  const dismissAnim = useRef(new Animated.Value(0)).current;
  const dockAnim = useRef(new Animated.Value(0)).current;

  const boundsRef = useRef({
    screenWidth,
    screenHeight,
    top: insets.top,
    bottom: insets.bottom,
  });
  boundsRef.current = {
    screenWidth,
    screenHeight,
    top: insets.top,
    bottom: insets.bottom,
  };

  const onEndCallRef = useRef(onEndCall);
  onEndCallRef.current = onEndCall;

  const isPaused = status === "paused";
  const isSpeaking = status === "speaking";

  useEffect(() => {
    const sub = pan.addListener((val) => {
      posRef.current = { x: val.x, y: val.y };
    });
    return () => pan.removeListener(sub);
  }, [pan]);

  // Animate dismiss target visibility
  useEffect(() => {
    Animated.spring(dismissAnim, {
      toValue: isDragging ? 1 : 0,
      useNativeDriver: true,
      speed: 22,
      bounciness: 5,
    }).start();
  }, [isDragging, dismissAnim]);

  // Animate compact bottom dock entrance
  useEffect(() => {
    Animated.spring(dockAnim, {
      toValue: isDockOpen ? 1 : 0,
      useNativeDriver: true,
      speed: 22,
      bounciness: 4,
    }).start();
  }, [isDockOpen, dockAnim]);

  // Smooth horizontal sway of the luminous glow
  useEffect(() => {
    swayAnim.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(swayAnim, {
          toValue: 1,
          duration: isPaused ? 4200 : isSpeaking ? 1100 : 2200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(swayAnim, {
          toValue: -1,
          duration: isPaused ? 4200 : isSpeaking ? 1100 : 2200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [isPaused, isSpeaking, swayAnim]);

  // Voice-reactive glow level & gentle sphere pulse
  useEffect(() => {
    if (isSpeaking || status === "thinking") {
      const glowLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(glowRiseAnim, {
            toValue: isSpeaking ? 1 : 0.7,
            duration: isSpeaking ? 300 : 540,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(glowRiseAnim, {
            toValue: isSpeaking ? 0.52 : 0.36,
            duration: isSpeaking ? 300 : 540,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      );
      const scaleLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(orbScaleAnim, {
            toValue: isSpeaking ? 1.07 : 1.03,
            duration: isSpeaking ? 320 : 560,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(orbScaleAnim, {
            toValue: 0.99,
            duration: isSpeaking ? 320 : 560,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      );
      glowLoop.start();
      scaleLoop.start();
      return () => {
        glowLoop.stop();
        scaleLoop.stop();
      };
    }

    const level = status === "listening" && !isMuted ? Math.min(1, Math.max(0, micLevel)) : 0;
    const targetGlow = isPaused ? 0.14 : isMuted ? 0.2 : 0.36 + level * 0.64;
    const targetScale = isPaused ? 0.96 : 1 + level * 0.12;

    Animated.parallel([
      Animated.spring(glowRiseAnim, {
        toValue: targetGlow,
        useNativeDriver: true,
        speed: 26,
        bounciness: 2,
      }),
      Animated.spring(orbScaleAnim, {
        toValue: targetScale,
        useNativeDriver: true,
        speed: 26,
        bounciness: 3,
      }),
    ]).start();
  }, [status, isPaused, isSpeaking, isMuted, micLevel, glowRiseAnim, orbScaleAnim]);

  const checkInDismissZone = useCallback((orbX: number, orbY: number) => {
    const b = boundsRef.current;
    const orbCx = orbX + ORB_SIZE / 2;
    const orbCy = orbY + ORB_SIZE / 2;
    const targetCx = b.screenWidth / 2;
    const targetCy = b.screenHeight - Math.max(b.bottom, 20) - 52 - DISMISS_SIZE / 2;
    const dist = Math.hypot(orbCx - targetCx, orbCy - targetCy);
    return dist <= DISMISS_HIT_RADIUS;
  }, []);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_evt, gesture) =>
        Math.abs(gesture.dx) > 4 || Math.abs(gesture.dy) > 4,
      onPanResponderGrant: () => {
        dragStartRef.current = { ...posRef.current };
        didDragRef.current = false;
        overDismissRef.current = false;
      },
      onPanResponderMove: (_evt, gesture) => {
        if (!didDragRef.current && (Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6)) {
          didDragRef.current = true;
          setIsDragging(true);
        }
        if (!didDragRef.current) return;

        const b = boundsRef.current;
        const minX = EDGE_MARGIN;
        const maxX = Math.max(EDGE_MARGIN, b.screenWidth - ORB_SIZE - EDGE_MARGIN);
        const minY = b.top + 12;
        const maxY = Math.max(minY, b.screenHeight - b.bottom - ORB_SIZE - 16);
        const nextX = Math.min(maxX, Math.max(minX, dragStartRef.current.x + gesture.dx));
        const nextY = Math.min(maxY, Math.max(minY, dragStartRef.current.y + gesture.dy));
        pan.setValue({ x: nextX, y: nextY });

        const nowOver = checkInDismissZone(nextX, nextY);
        if (nowOver !== overDismissRef.current) {
          overDismissRef.current = nowOver;
          setIsOverDismiss(nowOver);
          if (nowOver) {
            Vibration.vibrate(14);
          }
        }
      },
      onPanResponderRelease: (_evt, gesture) => {
        const wasDragging = didDragRef.current;
        const droppedOnDismiss = overDismissRef.current;

        didDragRef.current = false;
        overDismissRef.current = false;
        setIsDragging(false);
        setIsOverDismiss(false);

        if (!wasDragging) {
          // Clean tap on the circular orb -> open compact floating bottom dock
          setIsDockOpen(true);
          return;
        }

        if (droppedOnDismiss) {
          onEndCallRef.current();
          return;
        }

        const b = boundsRef.current;
        const minX = EDGE_MARGIN;
        const maxX = Math.max(EDGE_MARGIN, b.screenWidth - ORB_SIZE - EDGE_MARGIN);
        const minY = b.top + 12;
        const maxY = Math.max(minY, b.screenHeight - b.bottom - ORB_SIZE - 16);
        const currentX = dragStartRef.current.x + gesture.dx;
        const currentY = dragStartRef.current.y + gesture.dy;
        const snapX = currentX + ORB_SIZE / 2 < b.screenWidth / 2 ? minX : maxX;
        const clampedY = Math.min(maxY, Math.max(minY, currentY));

        Animated.spring(pan, {
          toValue: { x: snapX, y: clampedY },
          useNativeDriver: false,
          friction: 7,
          tension: 70,
        }).start();
      },
      onPanResponderTerminate: () => {
        didDragRef.current = false;
        overDismissRef.current = false;
        setIsDragging(false);
        setIsOverDismiss(false);
      },
    }),
  ).current;

  const sphereBaseColors = isDark
    ? ([colors.surface, colors.background] as const)
    : ([colors.surfaceVariant, colors.primaryContainer] as const);

  const glowColors = isPaused
    ? ([
        "transparent",
        hexWithAlpha(colors.onSurfaceVariant, "2A"),
        hexWithAlpha(colors.onSurfaceVariant, "5A"),
      ] as const)
    : status === "error"
      ? ([
          "transparent",
          hexWithAlpha(colors.error, "77"),
          colors.error,
        ] as const)
      : ([
          "transparent",
          hexWithAlpha(colors.tertiary || colors.secondary || colors.primary, "8C"),
          hexWithAlpha(colors.primary, "E0"),
          isDark ? colors.primary : colors.primaryContainer,
        ] as const);

  const orbGlowY = glowRiseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [ORB_SIZE * 0.44, -ORB_SIZE * 0.05],
  });
  const orbGlowX = swayAnim.interpolate({
    inputRange: [-1, 1],
    outputRange: [-ORB_SIZE * 0.16, ORB_SIZE * 0.16],
  });
  const dockGlowY = glowRiseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [26, -6],
  });
  const dockGlowX = swayAnim.interpolate({
    inputRange: [-1, 1],
    outputRange: [-22, 22],
  });

  const dismissTranslateY = dismissAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [44, 0],
  });
  const dockTranslateY = dockAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [36, 0],
  });

  const handleDockPillPress = () => {
    if (isPaused) {
      onResume();
    } else if (isMuted) {
      onToggleMute();
    } else if (isSpeaking) {
      onInterrupt();
    } else {
      setIsDockOpen(false);
      onExpand();
    }
  };

  const dockPillHint = isPaused
    ? "Paused • Tap to resume"
    : isMuted
      ? "Muted"
      : status === "connecting"
        ? "Connecting..."
        : status === "thinking"
          ? "Checking..."
          : null;

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none">
      {/* Tap-outside backdrop when compact bottom dock is open */}
      {isDockOpen ? (
        <Pressable
          style={styles.dockBackdrop}
          onPress={() => setIsDockOpen(false)}
        />
      ) : null}

      {/* Drag-to-dismiss circular X target at bottom-center (Video 2 interaction) */}
      {isDragging ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.dismissWrap,
            {
              bottom: Math.max(insets.bottom, 20) + 52,
              opacity: dismissAnim,
              transform: [
                { translateY: dismissTranslateY },
                { scale: isOverDismiss ? 1.15 : 1 },
              ],
            },
          ]}
        >
          <View
            style={[
              styles.dismissCircle,
              {
                backgroundColor: isOverDismiss ? colors.error : colors.primary,
                shadowColor: isOverDismiss ? colors.error : colors.primary,
              },
            ]}
          >
            <Ionicons
              name="close"
              size={28}
              color={isOverDismiss ? colors.onError : colors.onPrimary}
            />
          </View>
        </Animated.View>
      ) : null}

      {/* STATE A: Minimal Floating Circular Material You Luminous Orb */}
      {!isDockOpen ? (
        <Animated.View
          {...panResponder.panHandlers}
          style={[
            styles.orbPositioner,
            { transform: pan.getTranslateTransform() },
          ]}
        >
          <Animated.View
            style={[
              styles.orbSphere,
              {
                borderColor: hexWithAlpha(colors.primary, isDark ? "55" : "44"),
                shadowColor: colors.primary,
                transform: [{ scale: isOverDismiss ? 0.84 : orbScaleAnim }],
              },
            ]}
          >
            {/* Sphere Base */}
            <LinearGradient
              colors={[...sphereBaseColors]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={styles.absFill}
            />

            {/* Bottom-Up Voice-Reactive Material You Glow */}
            <Animated.View
              pointerEvents="none"
              style={[
                styles.orbGlowLayer,
                {
                  transform: [
                    { translateY: orbGlowY },
                    { translateX: orbGlowX },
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

            {/* Luminous Bottom Rim Sheen */}
            {!isPaused ? (
              <LinearGradient
                colors={[
                  "transparent",
                  hexWithAlpha(colors.onPrimary, isDark ? "32" : "48"),
                ]}
                start={{ x: 0.5, y: 0.65 }}
                end={{ x: 0.5, y: 1 }}
                style={styles.absFill}
                pointerEvents="none"
              />
            ) : null}

            {/* Minimal icon only when Paused or Muted */}
            {isPaused ? (
              <View
                style={[
                  styles.orbCenterBadge,
                  { backgroundColor: hexWithAlpha(colors.surface, "CC") },
                ]}
              >
                <Ionicons
                  name="play"
                  size={16}
                  color={colors.primary}
                  style={{ marginLeft: 2 }}
                />
              </View>
            ) : isMuted ? (
              <View
                style={[
                  styles.orbCenterBadge,
                  { backgroundColor: hexWithAlpha(colors.errorContainer, "DD") },
                ]}
              >
                <Ionicons name="mic-off" size={14} color={colors.onErrorContainer} />
              </View>
            ) : null}
          </Animated.View>

          {/* Pending transaction confirmation count badge */}
          {pendingProposalCount > 0 ? (
            <View
              pointerEvents="none"
              style={[
                styles.proposalDot,
                {
                  backgroundColor: colors.primary,
                  borderColor: colors.background,
                },
              ]}
            >
              <Text style={[styles.proposalDotText, { color: colors.onPrimary }]}>
                {pendingProposalCount}
              </Text>
            </View>
          ) : null}
        </Animated.View>
      ) : null}

      {/* STATE B: Compact Floating Bottom Dock (Video 2 tap interaction) */}
      {isDockOpen ? (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.dockContainer,
            {
              bottom: Math.max(insets.bottom, 16) + 12,
              opacity: dockAnim,
              transform: [{ translateY: dockTranslateY }],
            },
          ]}
        >
          {/* Quick confirmation chip if AI proposed a transaction */}
          {pendingProposalCount > 0 ? (
            <TouchableOpacity
              onPress={() => {
                setIsDockOpen(false);
                onExpand();
              }}
              activeOpacity={0.85}
              style={[
                styles.confirmChip,
                {
                  backgroundColor: colors.primaryContainer,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Ionicons
                name="checkmark-circle-outline"
                size={15}
                color={colors.onPrimaryContainer}
              />
              <Text style={[styles.confirmChipText, { color: colors.onPrimaryContainer }]}>
                {pendingProposalCount} action{pendingProposalCount > 1 ? "s" : ""} ready to confirm
              </Text>
              <Ionicons
                name="chevron-forward"
                size={14}
                color={colors.onPrimaryContainer}
              />
            </TouchableOpacity>
          ) : null}

          <View style={styles.dockRow}>
            {/* Left Button: Expand to full Live screen */}
            <TouchableOpacity
              onPress={() => {
                setIsDockOpen(false);
                onExpand();
              }}
              activeOpacity={0.82}
              accessibilityLabel="Open full Live Voice screen"
              style={[
                styles.dockCircleBtn,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Ionicons name="expand-outline" size={20} color={colors.onSurface} />
            </TouchableOpacity>

            {/* Center Wide Luminous Material You Voice Pill */}
            <TouchableOpacity
              onPress={handleDockPillPress}
              activeOpacity={0.88}
              accessibilityLabel={
                isPaused
                  ? "Resume live voice"
                  : isSpeaking
                    ? "Interrupt AI"
                    : "Pause live voice"
              }
              style={[
                styles.dockVoicePill,
                {
                  borderColor: hexWithAlpha(colors.primary, isDark ? "55" : "44"),
                  shadowColor: colors.primary,
                },
              ]}
            >
              <LinearGradient
                colors={[...sphereBaseColors]}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                style={styles.absFill}
              />

              <Animated.View
                pointerEvents="none"
                style={[
                  styles.dockGlowLayer,
                  {
                    transform: [
                      { translateY: dockGlowY },
                      { translateX: dockGlowX },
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

              {!isPaused ? (
                <LinearGradient
                  colors={[
                    "transparent",
                    hexWithAlpha(colors.onPrimary, isDark ? "2E" : "45"),
                  ]}
                  start={{ x: 0.5, y: 0.65 }}
                  end={{ x: 0.5, y: 1 }}
                  style={styles.absFill}
                  pointerEvents="none"
                />
              ) : null}

              {dockPillHint ? (
                <Text
                  style={[
                    styles.dockPillHint,
                    { color: colors.onSurface },
                  ]}
                  numberOfLines={1}
                >
                  {dockPillHint}
                </Text>
              ) : null}
            </TouchableOpacity>

            {/* Right Button 1: Mute / Unmute (or Resume when paused) */}
            <TouchableOpacity
              onPress={isPaused ? onResume : onToggleMute}
              activeOpacity={0.82}
              accessibilityLabel={
                isPaused ? "Resume live voice" : isMuted ? "Unmute mic" : "Mute mic"
              }
              style={[
                styles.dockCircleBtn,
                {
                  backgroundColor: isPaused
                    ? colors.primary
                    : isMuted
                      ? colors.errorContainer
                      : colors.surface,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Ionicons
                name={isPaused ? "play" : isMuted ? "mic-off" : "mic"}
                size={20}
                color={
                  isPaused
                    ? colors.onPrimary
                    : isMuted
                      ? colors.onErrorContainer
                      : colors.onSurface
                }
                style={isPaused ? { marginLeft: 2 } : undefined}
              />
            </TouchableOpacity>

            {/* Right Button 2: Collapse back to floating circular orb */}
            <TouchableOpacity
              onPress={() => setIsDockOpen(false)}
              activeOpacity={0.82}
              accessibilityLabel="Collapse to floating bubble"
              style={[
                styles.dockCircleBtn,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Ionicons name="chevron-down" size={20} color={colors.onSurfaceVariant} />
            </TouchableOpacity>
          </View>
        </Animated.View>
      ) : null}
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
  absFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  dockBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "transparent",
  },
  orbPositioner: {
    position: "absolute",
    width: ORB_SIZE,
    height: ORB_SIZE,
  },
  orbSphere: {
    width: ORB_SIZE,
    height: ORB_SIZE,
    borderRadius: ORB_SIZE / 2,
    overflow: "hidden",
    borderWidth: 1.2,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.36,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 12,
  },
  orbGlowLayer: {
    position: "absolute",
    width: ORB_SIZE * 1.5,
    height: ORB_SIZE * 1.25,
    left: -ORB_SIZE * 0.25,
    bottom: -ORB_SIZE * 0.25,
  },
  orbCenterBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  proposalDot: {
    position: "absolute",
    top: -2,
    right: -2,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  proposalDotText: {
    fontSize: 10,
    fontWeight: "800",
  },
  dismissWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  dismissCircle: {
    width: DISMISS_SIZE,
    height: DISMISS_SIZE,
    borderRadius: DISMISS_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.35,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 14,
  },
  dockContainer: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    gap: 10,
  },
  confirmChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    elevation: 6,
  },
  confirmChipText: {
    fontSize: 12,
    fontWeight: "700",
  },
  dockRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  dockCircleBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    elevation: 8,
    shadowColor: "#000000",
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  dockVoicePill: {
    width: 158,
    height: 52,
    borderRadius: 26,
    overflow: "hidden",
    borderWidth: 1.2,
    alignItems: "center",
    justifyContent: "center",
    elevation: 10,
    shadowOpacity: 0.34,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  dockGlowLayer: {
    position: "absolute",
    width: 220,
    height: 70,
    left: -31,
    bottom: -14,
  },
  dockPillHint: {
    fontSize: 11.5,
    fontWeight: "700",
    paddingHorizontal: 10,
  },
});

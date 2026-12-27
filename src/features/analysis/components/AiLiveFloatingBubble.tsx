import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  Vibration,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AnimatedPressable, BlurSurface } from "../../../shared/ui";
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";
import { MaterialYouFluidOrb } from "./MaterialYouFluidOrb";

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
  const { colors, glass, glow, fonts, isDark } = useAppTheme();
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
                backgroundColor: isOverDismiss
                  ? colors.error
                  : glow.accentVibrant,
                borderColor: "rgba(255, 255, 255, 0.32)",
                shadowColor: isOverDismiss
                  ? colors.error
                  : glow.accentVibrant,
              },
            ]}
          >
            <Ionicons
              name="close"
              size={28}
              color={isOverDismiss ? "#FFFFFF" : glow.onAccentVibrant}
            />
          </View>
        </Animated.View>
      ) : null}

      {/* STATE A: Minimal Floating Circular Theme-Bound Fluid Smoke Orb */}
      {!isDockOpen ? (
        <Animated.View
          {...panResponder.panHandlers}
          style={[
            styles.orbPositioner,
            { transform: pan.getTranslateTransform() },
          ]}
        >
          <View style={{ transform: [{ scale: isOverDismiss ? 0.84 : 1 }] }}>
            <MaterialYouFluidOrb
              size={ORB_SIZE}
              status={status}
              isMuted={isMuted}
              micLevel={micLevel}
            >
              {isPaused ? (
                <View
                  style={[
                    styles.orbCenterBadge,
                    {
                      backgroundColor: glass.modalSurface,
                      borderColor: glass.borderHighlight,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <Ionicons
                    name="play"
                    size={16}
                    color={glow.accentVibrant}
                    style={{ marginLeft: 2 }}
                  />
                </View>
              ) : isMuted ? (
                <View
                  style={[
                    styles.orbCenterBadge,
                    {
                      backgroundColor: hexWithAlpha(colors.error, "D8"),
                      borderColor: "rgba(255, 255, 255, 0.28)",
                      borderWidth: 1,
                    },
                  ]}
                >
                  <Ionicons name="mic-off" size={14} color="#FFFFFF" />
                </View>
              ) : null}
            </MaterialYouFluidOrb>
          </View>

          {/* Pending transaction confirmation count badge */}
          {pendingProposalCount > 0 ? (
            <View
              pointerEvents="none"
              style={[
                styles.proposalDot,
                {
                  backgroundColor: glow.accentVibrant,
                  borderColor: glow.canvasBase,
                },
              ]}
            >
              <Text
                style={[
                  styles.proposalDotText,
                  { color: glow.onAccentVibrant, fontFamily: fonts.bold },
                ]}
              >
                {pendingProposalCount}
              </Text>
            </View>
          ) : null}
        </Animated.View>
      ) : null}

      {/* STATE B: Compact Floating Liquid Glass Bottom Dock */}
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
          {/* Quick confirmation Liquid Glass chip if AI proposed a transaction */}
          {pendingProposalCount > 0 ? (
            <AnimatedPressable
              scaleTo={0.96}
              haptic="tick"
              onPress={() => {
                setIsDockOpen(false);
                onExpand();
              }}>
              <BlurSurface
                target="app"
                material="regular"
                borderRadius={999}
                borderWidth={1}
                borderColor={hexWithAlpha(glow.accentVibrant, isDark ? "66" : "48")}
                sensorHighlight={false}
                dynamicBackground={false}
                specularHighlight={true}
                contentStyle={styles.confirmChipInner}
              >
                <Ionicons
                  name="checkmark-circle-outline"
                  size={15}
                  color={glow.accentVibrant}
                />
                <Text
                  style={[
                    styles.confirmChipText,
                    { color: colors.onSurface, fontFamily: fonts.bold },
                  ]}
                >
                  {pendingProposalCount} action{pendingProposalCount > 1 ? "s" : ""} ready to confirm
                </Text>
                <Ionicons
                  name="chevron-forward"
                  size={14}
                  color={colors.onSurfaceVariant}
                />
              </BlurSurface>
            </AnimatedPressable>
          ) : null}

          <View style={styles.dockRow}>
            {/* Left Button: Expand to full Live screen */}
            <AnimatedPressable
              scaleTo={0.94}
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel="Open full Live Voice screen"
              onPress={() => {
                setIsDockOpen(false);
                onExpand();
              }}>
              <BlurSurface
                target="app"
                material="regular"
                borderRadius={24}
                borderWidth={1}
                borderColor={glass.specularEdge}
                sensorHighlight={false}
                dynamicBackground={false}
                specularHighlight={true}
                style={styles.dockCircleCard}
                contentStyle={styles.dockCircleInner}
              >
                <Ionicons name="expand-outline" size={20} color={colors.onBackground} />
              </BlurSurface>
            </AnimatedPressable>

            {/* Center Wide Luminous Theme-Bound Smoke Pill */}
            <TouchableOpacity
              onPress={handleDockPillPress}
              activeOpacity={0.88}
              accessibilityLabel={
                isPaused
                  ? "Resume live voice"
                  : isSpeaking
                    ? "Interrupt AI"
                    : "Open full live voice screen"
              }
            >
              <MaterialYouFluidOrb
                size={52}
                pillWidth={158}
                status={status}
                isMuted={isMuted}
                micLevel={micLevel}
              >
                {dockPillHint ? (
                  <Text
                    style={[
                      styles.dockPillHint,
                      { fontFamily: fonts.bold },
                    ]}
                    numberOfLines={1}
                  >
                    {dockPillHint}
                  </Text>
                ) : null}
              </MaterialYouFluidOrb>
            </TouchableOpacity>

            {/* Right Button 1: Mute / Unmute (or Resume when paused) */}
            <AnimatedPressable
              scaleTo={0.94}
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel={
                isPaused ? "Resume live voice" : isMuted ? "Unmute mic" : "Mute mic"
              }
              onPress={isPaused ? onResume : onToggleMute}>
              <BlurSurface
                target="app"
                material="regular"
                borderRadius={24}
                borderWidth={1}
                borderColor={
                  isPaused
                    ? glow.accentVibrant
                    : isMuted
                      ? hexWithAlpha(colors.error, "88")
                      : glass.specularEdge
                }
                tintColor={
                  isPaused
                    ? hexWithAlpha(glow.accentVibrant, isDark ? "44" : "2E")
                    : isMuted
                      ? hexWithAlpha(colors.error, isDark ? "36" : "20")
                      : undefined
                }
                sensorHighlight={false}
                dynamicBackground={false}
                specularHighlight={true}
                style={styles.dockCircleCard}
                contentStyle={styles.dockCircleInner}
              >
                <Ionicons
                  name={isPaused ? "play" : isMuted ? "mic-off" : "mic"}
                  size={20}
                  color={
                    isPaused
                      ? isDark
                        ? "#FFFFFF"
                        : glow.accentVibrant
                      : isMuted
                        ? colors.error
                        : colors.onBackground
                  }
                  style={isPaused ? { marginLeft: 2 } : undefined}
                />
              </BlurSurface>
            </AnimatedPressable>

            {/* Right Button 2: Collapse back to floating circular orb */}
            <AnimatedPressable
              scaleTo={0.94}
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel="Collapse to floating bubble"
              onPress={() => setIsDockOpen(false)}>
              <BlurSurface
                target="app"
                material="regular"
                borderRadius={24}
                borderWidth={1}
                borderColor={glass.specularEdge}
                sensorHighlight={false}
                dynamicBackground={false}
                specularHighlight={true}
                style={styles.dockCircleCard}
                contentStyle={styles.dockCircleInner}
              >
                <Ionicons name="chevron-down" size={20} color={colors.onSurfaceVariant} />
              </BlurSurface>
            </AnimatedPressable>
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
    overflow: "visible",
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
    borderWidth: 1,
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
  confirmChipInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  confirmChipText: {
    fontSize: 12,
  },
  dockRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  dockCircleCard: {
    width: 48,
    height: 48,
  },
  dockCircleInner: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  dockPillHint: {
    fontSize: 11.5,
    color: "#FFFFFF",
    paddingHorizontal: 10,
    textShadowColor: "rgba(0, 0, 0, 0.45)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
});

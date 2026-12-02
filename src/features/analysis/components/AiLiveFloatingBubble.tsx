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
  onEndCall: () => void;
}

const BUBBLE_WIDTH = 178;
const BUBBLE_HEIGHT = 54;
const EDGE_MARGIN = 12;

export const AiLiveFloatingBubble: React.FC<AiLiveFloatingBubbleProps> = ({
  status,
  isMuted,
  micLevel,
  pendingProposalCount,
  onExpand,
  onToggleMute,
  onEndCall,
}) => {
  const { colors, isDark } = useAppTheme();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const initialX = Math.max(EDGE_MARGIN, screenWidth - BUBBLE_WIDTH - EDGE_MARGIN);
  const initialY = Math.max(insets.top + 64, screenHeight - insets.bottom - 170);

  const pan = useRef(new Animated.ValueXY({ x: initialX, y: initialY })).current;
  const posRef = useRef({ x: initialX, y: initialY });
  const dragStartRef = useRef({ x: initialX, y: initialY });
  const pulseAnim = useRef(new Animated.Value(1)).current;

  const boundsRef = useRef({ screenWidth, screenHeight, top: insets.top, bottom: insets.bottom });
  boundsRef.current = { screenWidth, screenHeight, top: insets.top, bottom: insets.bottom };

  useEffect(() => {
    const sub = pan.addListener((val) => {
      posRef.current = { x: val.x, y: val.y };
    });
    return () => pan.removeListener(sub);
  }, [pan]);

  useEffect(() => {
    if (status === "speaking" || status === "thinking" || pendingProposalCount > 0) {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.15,
            duration: 450,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 0.96,
            duration: 450,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      );
      loop.start();
      return () => loop.stop();
    }
    const target = status === "listening" && !isMuted ? 1 + Math.min(0.22, micLevel * 0.3) : 1;
    Animated.spring(pulseAnim, {
      toValue: target,
      useNativeDriver: true,
      speed: 26,
      bounciness: 3,
    }).start();
  }, [status, isMuted, micLevel, pendingProposalCount, pulseAnim]);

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

  const accent =
    status === "error"
      ? colors.error
      : status === "speaking"
        ? colors.primary
        : status === "thinking"
          ? "#F59E0B"
          : isMuted
            ? colors.onSurfaceVariant
            : "#22C55E";

  const statusText =
    pendingProposalCount > 0
      ? `${pendingProposalCount} to confirm`
      : status === "speaking"
        ? "Speaking"
        : status === "thinking"
          ? "Checking..."
          : status === "connecting"
            ? "Connecting"
            : isMuted
              ? "Muted"
              : "Live";

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none">
      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.bubbleShell,
          {
            backgroundColor: isDark ? "#121722" : colors.surface,
            borderColor: pendingProposalCount > 0 ? colors.primary : accent,
            transform: pan.getTranslateTransform(),
          },
        ]}
      >
        <TouchableOpacity
          onPress={onExpand}
          activeOpacity={0.85}
          accessibilityLabel="Expand Gemini Live Voice"
          style={styles.expandArea}
        >
          <Animated.View
            style={[
              styles.orbCircle,
              {
                backgroundColor: isDark ? "#1B2436" : colors.primaryContainer,
                borderColor: accent,
                transform: [{ scale: pulseAnim }],
              },
            ]}
          >
            <Ionicons
              name={
                status === "speaking"
                  ? "volume-high"
                  : isMuted
                    ? "mic-off"
                    : "radio-outline"
              }
              size={16}
              color={accent}
            />
          </Animated.View>

          <View style={styles.textCol}>
            <Text style={[styles.title, { color: colors.onBackground }]} numberOfLines={1}>
              AI Live
            </Text>
            <Text
              style={[
                styles.subtitle,
                { color: pendingProposalCount > 0 ? colors.primary : accent },
              ]}
              numberOfLines={1}
            >
              {statusText}
            </Text>
          </View>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={onToggleMute}
          activeOpacity={0.75}
          accessibilityLabel={isMuted ? "Unmute live mic" : "Mute live mic"}
          style={[
            styles.miniBtn,
            {
              backgroundColor: isMuted
                ? colors.errorContainer
                : isDark
                  ? "#1E2636"
                  : colors.surfaceVariant,
            },
          ]}
        >
          <Ionicons
            name={isMuted ? "mic-off" : "mic"}
            size={15}
            color={isMuted ? colors.error : colors.onSurface}
          />
        </TouchableOpacity>

        <TouchableOpacity
          onPress={onEndCall}
          activeOpacity={0.8}
          accessibilityLabel="End live voice call"
          style={[styles.miniBtn, { backgroundColor: "#DC2626" }]}
        >
          <Ionicons
            name="call"
            size={14}
            color="#FFFFFF"
            style={{ transform: [{ rotate: "135deg" }] }}
          />
        </TouchableOpacity>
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
  bubbleShell: {
    position: "absolute",
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    borderRadius: 27,
    borderWidth: 1.5,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 7,
    paddingRight: 7,
    gap: 5,
    shadowColor: "#000",
    shadowOpacity: 0.34,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 12,
  },
  expandArea: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
  },
  orbCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  textCol: {
    flex: 1,
    minWidth: 0,
  },
  title: {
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

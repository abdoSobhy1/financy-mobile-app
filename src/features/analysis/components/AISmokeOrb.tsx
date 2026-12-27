import React, { useEffect, useId, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, {
  Circle,
  Defs,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { hexToRgb, hslToRgb, rgbToHsl } from "../../../shared/utils/colors";
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";

export type OrbStatus = "idle" | "listening" | "thinking" | "speaking";

export interface AISmokeOrbProps {
  /** Diameter of the circular orb (or height when pillWidth is provided) */
  size?: number;
  /** Optional width to render as a horizontal smoke pill (for compact bottom dock) */
  pillWidth?: number;
  /** Supports both standalone OrbStatus and Financy LiveVoiceStatus */
  status: OrbStatus | LiveVoiceStatus;
  /** Live normalized audio level (0.0–1.0) from mic or AI speaker */
  micLevel?: number;
  /** Optional external Reanimated SharedValue (0.0–1.0) for speaking/mic audio amplitude */
  outputAudioLevel?: SharedValue<number>;
  /** True when microphone is muted */
  isMuted?: boolean;
  /** Show subtle unclipped ambient outer glow halo behind the orb */
  showAmbientGlow?: boolean;
  /** Optional centered overlay content */
  children?: React.ReactNode;
}

const STATUS_CONFIG: Record<OrbStatus, { saturation: number; periodMs: number }> = {
  idle: { saturation: 0.35, periodMs: 3600 },
  listening: { saturation: 0.85, periodMs: 2000 },
  thinking: { saturation: 1.1, periodMs: 1150 },
  speaking: { saturation: 1.0, periodMs: 1500 },
};

function resolveStatusConfig(
  status: OrbStatus | LiveVoiceStatus,
  isMuted: boolean,
): { saturation: number; periodMs: number; normalized: OrbStatus } {
  if (status === "idle" || status === "paused" || status === "error") {
    return { ...STATUS_CONFIG.idle, normalized: "idle" };
  }
  if (status === "thinking" || status === "connecting") {
    return { ...STATUS_CONFIG.thinking, normalized: "thinking" };
  }
  if (status === "speaking") {
    return { ...STATUS_CONFIG.speaking, normalized: "speaking" };
  }
  if (isMuted) {
    return { saturation: 0.35, periodMs: 3200, normalized: "idle" };
  }
  return { ...STATUS_CONFIG.listening, normalized: "listening" };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * Lightweight Live Voice fluid orb powered by `react-native-svg` + Reanimated
 * (replaces `@shopify/react-native-skia` to save ~4.4 MB compressed native .so
 * and ~379 KB JS bundle weight while keeping smooth 60 FPS GPU-composited motion).
 */
export const AISmokeOrb: React.FC<AISmokeOrbProps> = ({
  size = 160,
  pillWidth,
  status,
  micLevel = 0,
  outputAudioLevel,
  isMuted = false,
  showAmbientGlow = true,
  children,
}) => {
  const { colors, glow } = useAppTheme();
  const cfg = resolveStatusConfig(status, isMuted);

  const width = pillWidth ?? size;
  const height = size;
  const isPill = Boolean(pillWidth);

  const palette = useMemo(() => {
    const accentHex = glow?.accentVibrant || colors.primary || "#6C5CE7";
    const rgb = hexToRgb(accentHex);
    const { h, s } = rgbToHsl(rgb);
    const sat = Math.min(100, s * cfg.saturation);
    const core = hslToRgb({ h, s: sat, l: 72 });
    const mid = hslToRgb({ h, s: sat, l: 48 });
    const deep = hslToRgb({ h: (h + 18) % 360, s: sat * 0.9, l: 24 });
    const rim = hslToRgb({ h: (h + 335) % 360, s: Math.min(100, sat * 1.05), l: 62 });
    return {
      coreHex: rgbToHex(core.r, core.g, core.b),
      midHex: rgbToHex(mid.r, mid.g, mid.b),
      deepHex: rgbToHex(deep.r, deep.g, deep.b),
      rimHex: rgbToHex(rim.r, rim.g, rim.b),
    };
  }, [glow?.accentVibrant, colors.primary, cfg.saturation]);

  const rawOrbId = useId();
  const safeOrbId = rawOrbId.replace(/[^a-zA-Z0-9_-]/g, "");
  const orbBaseId = `orbBase_${safeOrbId}`;
  const orbSwirlId = `orbSwirl_${safeOrbId}`;
  const pulse = useSharedValue(0);
  const rotation = useSharedValue(0);
  const audioScale = useSharedValue(0);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: cfg.periodMs, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: cfg.periodMs, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
      false,
    );
    rotation.value = withRepeat(
      withTiming(360, { duration: cfg.periodMs * 4, easing: Easing.linear }),
      -1,
      false,
    );
  }, [cfg.periodMs, pulse, rotation]);

  useEffect(() => {
    const clamped = Math.max(0, Math.min(1, micLevel));
    audioScale.value = withSpring(clamped, { damping: 14, stiffness: 160 });
  }, [micLevel, audioScale]);

  const orbAnimStyle = useAnimatedStyle(() => {
    const liveAudio = outputAudioLevel ? outputAudioLevel.value : audioScale.value;
    const scale = 1 + pulse.value * 0.045 + liveAudio * 0.12;
    return {
      transform: [{ scale }],
    };
  });

  const swirlAnimStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  const glowAnimStyle = useAnimatedStyle(() => {
    const liveAudio = outputAudioLevel ? outputAudioLevel.value : audioScale.value;
    return {
      opacity: 0.28 + pulse.value * 0.16 + liveAudio * 0.22,
      transform: [{ scale: 1.15 + pulse.value * 0.08 + liveAudio * 0.16 }],
    };
  });

  return (
    <View
      style={[
        orbStyles.container,
        { width, height },
      ]}>
      {showAmbientGlow && !isPill ? (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius: width / 2,
              backgroundColor: palette.midHex,
            },
            glowAnimStyle,
          ]}
        />
      ) : null}

      <Animated.View
        style={[
          orbStyles.surface,
          {
            width,
            height,
            borderRadius: isPill ? height / 2 : width / 2,
            borderColor: palette.rimHex,
          },
          orbAnimStyle,
        ]}>
        <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id={orbBaseId} cx="42%" cy="38%" r="68%">
              <Stop offset="0%" stopColor={palette.coreHex} stopOpacity="0.98" />
              <Stop offset="55%" stopColor={palette.midHex} stopOpacity="0.95" />
              <Stop offset="100%" stopColor={palette.deepHex} stopOpacity="1" />
            </RadialGradient>
          </Defs>
          {isPill ? (
            <Rect
              x={0}
              y={0}
              width={width}
              height={height}
              rx={height / 2}
              fill={`url(#${orbBaseId})`}
            />
          ) : (
            <Circle cx={width / 2} cy={height / 2} r={width / 2} fill={`url(#${orbBaseId})`} />
          )}
        </Svg>

        {!isPill ? (
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, swirlAnimStyle]}>
            <Svg width={width} height={height}>
              <Defs>
                <RadialGradient id={orbSwirlId} cx="68%" cy="62%" r="52%">
                  <Stop offset="0%" stopColor={palette.rimHex} stopOpacity="0.55" />
                  <Stop offset="100%" stopColor={palette.deepHex} stopOpacity="0" />
                </RadialGradient>
              </Defs>
              <Circle cx={width / 2} cy={height / 2} r={width / 2} fill={`url(#${orbSwirlId})`} />
            </Svg>
          </Animated.View>
        ) : null}

        {children ? <View style={orbStyles.overlay}>{children}</View> : null}
      </Animated.View>
    </View>
  );
};

const orbStyles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
  },
  surface: {
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});

import React, { useEffect, useId, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";

interface MaterialYouFluidOrbProps {
  /** Diameter of the circular orb (or height when pillWidth is provided) */
  size: number;
  /** Optional width to render as a horizontal glowing pill (for compact bottom dock) */
  pillWidth?: number;
  status: LiveVoiceStatus;
  isMuted?: boolean;
  micLevel?: number;
  /** Show subtle outer voice-reactive ripple rings (best for full Live screen) */
  showOuterRipple?: boolean;
  /** Optional centered overlay content (e.g. Play icon when paused, ActivityIndicator) */
  children?: React.ReactNode;
}

function hexWithAlpha(hex: string, alphaHex: string): string {
  const clean = (hex || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    return `${clean}${alphaHex}`;
  }
  return clean;
}

/**
 * 60fps UI-thread voice-reactive iridescent fluid orb (continuous velocity-lerped
 * multi-layer plasma lobes, organic squash/stretch caustic morphing, soft unclipped
 * ambient radial aura, and 3D glass specular dome), 100% Material You dynamic themed.
 */
export const MaterialYouFluidOrb: React.FC<MaterialYouFluidOrbProps> = ({
  size,
  pillWidth,
  status,
  isMuted = false,
  micLevel = 0,
  showOuterRipple = false,
  children,
}) => {
  const { colors, isDark } = useAppTheme();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  const isPill = Boolean(pillWidth && pillWidth > size);
  const width = pillWidth ?? size;
  const height = size;
  const borderRadius = height / 2;

  const isPaused = status === "paused";
  const isSpeaking = status === "speaking";
  const isThinking = status === "thinking";
  const isError = status === "error";

  // Target reactive parameters (updated cleanly without ever resetting rotation phases!)
  const targetSpeedSV = useSharedValue(1);
  const targetAudioSV = useSharedValue(0.26);
  const isSpeakingSV = useSharedValue(0);
  const isPausedSV = useSharedValue(0);
  const rippleActiveSV = useSharedValue(0);

  // Continuous UI-thread physics state
  const currentSpeedSV = useSharedValue(1);
  const smoothAudioSV = useSharedValue(0.26);
  const angleASV = useSharedValue(0);
  const angleBSV = useSharedValue(115);
  const angleCSV = useSharedValue(235);
  const breathPhaseSV = useSharedValue(0);
  const ripplePhaseSV = useSharedValue(0);

  useEffect(() => {
    const clampedMic = Math.min(1, Math.max(0, micLevel));
    targetSpeedSV.value = isPaused
      ? 0.25
      : isThinking
        ? 2.65
        : isSpeaking
          ? 2.05
          : isMuted
            ? 0.55
            : 0.95 + clampedMic * 1.15;

    targetAudioSV.value = isPaused
      ? 0.06
      : isSpeaking
        ? 0.78
        : isThinking
          ? 0.58
          : isMuted
            ? 0.12
            : 0.22 + clampedMic * 0.78;

    isSpeakingSV.value = isSpeaking ? 1 : 0;
    isPausedSV.value = isPaused ? 1 : 0;
    rippleActiveSV.value = showOuterRipple && !isPaused && !isMuted ? 1 : 0;
  }, [
    isPaused,
    isThinking,
    isSpeaking,
    isMuted,
    micLevel,
    showOuterRipple,
    targetSpeedSV,
    targetAudioSV,
    isSpeakingSV,
    isPausedSV,
    rippleActiveSV,
  ]);

  // Continuous 60/120fps native UI-thread integrator — zero jumps on state changes!
  useFrameCallback((frameInfo) => {
    "worklet";
    const dtMs = Math.min(frameInfo.timeSincePreviousFrame ?? 16.6, 50);
    const dt = dtMs / 1000;

    // Smoothly ramp orbital speed & audio amplitude
    const speed = currentSpeedSV.value + (targetSpeedSV.value - currentSpeedSV.value) * Math.min(1, dt * 5.5);
    currentSpeedSV.value = speed;

    // Add gentle organic voice cadence modulation when AI is speaking
    const speakMod =
      isSpeakingSV.value > 0.5
        ? 0.14 * Math.sin(breathPhaseSV.value * 3.1) + 0.08 * Math.cos(breathPhaseSV.value * 5.3)
        : 0;
    const desiredAudio = Math.min(1, Math.max(0, targetAudioSV.value + speakMod));
    smoothAudioSV.value =
      smoothAudioSV.value + (desiredAudio - smoothAudioSV.value) * Math.min(1, dt * 11);

    // 3 non-harmonic orbital angles -> organic swirling liquid plasma
    angleASV.value = (angleASV.value + dt * 52 * speed) % 360;
    angleBSV.value = (angleBSV.value - dt * 39 * speed + 360) % 360;
    angleCSV.value = (angleCSV.value + dt * 27 * speed) % 360;

    breathPhaseSV.value = (breathPhaseSV.value + dt * (isPausedSV.value > 0.5 ? 0.9 : 2.1)) % (Math.PI * 200);

    if (rippleActiveSV.value > 0.5) {
      const rippleRate = isSpeakingSV.value > 0.5 ? 0.68 : 0.44;
      ripplePhaseSV.value = (ripplePhaseSV.value + dt * rippleRate) % 1;
    }
  });

  // Material You iridescent palette (100% derived from active dynamic theme)
  const palette = useMemo(() => {
    if (isError) {
      return {
        baseTop: colors.surface,
        baseBottom: colors.errorContainer,
        lobeA: colors.error,
        lobeB: colors.errorContainer,
        lobeC: colors.onErrorContainer,
        rim: colors.error,
        auraPrimary: colors.error,
        auraSecondary: colors.errorContainer,
      };
    }
    if (isPaused) {
      return {
        baseTop: colors.surface,
        baseBottom: colors.surfaceVariant,
        lobeA: colors.onSurfaceVariant,
        lobeB: colors.outlineVariant,
        lobeC: colors.surfaceVariant,
        rim: colors.outlineVariant,
        auraPrimary: colors.onSurfaceVariant,
        auraSecondary: colors.outlineVariant,
      };
    }
    return {
      baseTop: isDark ? colors.surface : colors.surfaceVariant,
      baseBottom: isDark ? colors.background : colors.primaryContainer,
      lobeA: colors.primary,
      lobeB: colors.tertiary || colors.secondary || colors.primary,
      lobeC: isDark
        ? colors.primaryContainer || colors.secondary || colors.primary
        : colors.secondary || colors.primary,
      rim: colors.primary,
      auraPrimary: colors.primary,
      auraSecondary: colors.tertiary || colors.secondary || colors.primary,
    };
  }, [colors, isDark, isError, isPaused]);

  // Soft unclipped ambient aura dimensions (fades to 0% alpha well before box edge!)
  const auraPad = isPill ? Math.round(height * 0.34) : Math.round(size * 0.42);
  const auraW = width + auraPad * 2;
  const auraH = height + auraPad * 2;
  const lobeDim = Math.max(width, height) * 1.24;

  const auraStyle = useAnimatedStyle(() => {
    const a = smoothAudioSV.value;
    const breath = Math.sin(breathPhaseSV.value) * 0.035;
    const scale = 0.94 + a * 0.16 + breath;
    const baseOpacity = isPausedSV.value > 0.5 ? 0.2 : 0.52 + a * 0.44;
    return {
      opacity: baseOpacity,
      transform: [{ scale }],
    };
  });

  const shellStyle = useAnimatedStyle(() => {
    const a = smoothAudioSV.value;
    const breath = Math.sin(breathPhaseSV.value) * 0.022;
    const scale = 0.97 + a * 0.095 + breath;
    return {
      transform: [{ scale }],
    };
  });

  const lobeAStyle = useAnimatedStyle(() => {
    const a = smoothAudioSV.value;
    const morph = Math.sin(breathPhaseSV.value * 1.35) * 0.06;
    const baseScale = 0.9 + a * 0.28;
    return {
      opacity: isPausedSV.value > 0.5 ? 0.28 : 0.62 + a * 0.38,
      transform: [
        { rotate: `${angleASV.value}deg` },
        { scaleX: baseScale + morph },
        { scaleY: baseScale - morph },
      ],
    };
  });

  const lobeBStyle = useAnimatedStyle(() => {
    const a = smoothAudioSV.value;
    const morph = Math.cos(breathPhaseSV.value * 1.15) * 0.06;
    const baseScale = 0.88 + a * 0.26;
    return {
      opacity: isPausedSV.value > 0.5 ? 0.22 : 0.58 + a * 0.4,
      transform: [
        { rotate: `${angleBSV.value}deg` },
        { scaleX: baseScale - morph },
        { scaleY: baseScale + morph },
      ],
    };
  });

  const rimSheenStyle = useAnimatedStyle(() => {
    const a = smoothAudioSV.value;
    return {
      opacity: isPausedSV.value > 0.5 ? 0.15 : 0.42 + a * 0.45,
      transform: [{ rotate: `${angleCSV.value}deg` }],
    };
  });

  const ripple1Style = useAnimatedStyle(() => {
    if (rippleActiveSV.value < 0.5) {
      return { opacity: 0, transform: [{ scale: 1 }] };
    }
    const p = ripplePhaseSV.value;
    const eased = 1 - (1 - p) * (1 - p);
    return {
      opacity: (1 - p) * (0.28 + smoothAudioSV.value * 0.22),
      transform: [{ scale: 1 + eased * 0.42 }],
    };
  });

  const ripple2Style = useAnimatedStyle(() => {
    if (rippleActiveSV.value < 0.5) {
      return { opacity: 0, transform: [{ scale: 1 }] };
    }
    const p = (ripplePhaseSV.value + 0.5) % 1;
    const eased = 1 - (1 - p) * (1 - p);
    return {
      opacity: (1 - p) * (0.24 + smoothAudioSV.value * 0.18),
      transform: [{ scale: 1 + eased * 0.42 }],
    };
  });

  return (
    <View style={[styles.root, { width, height }]}>
      {/* Layer 0: Unclipped Soft Material You Ambient Radial Aura (360° smooth fade to 0) */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.auraLayer,
          {
            width: auraW,
            height: auraH,
            left: -auraPad,
            top: -auraPad,
          },
          auraStyle,
        ]}
      >
        <Svg width={auraW} height={auraH}>
          <Defs>
            <RadialGradient id={`aura_${uid}`} cx="50%" cy="50%" r="48%">
              <Stop offset="0%" stopColor={palette.auraPrimary} stopOpacity={isDark ? "0.62" : "0.42"} />
              <Stop offset="48%" stopColor={palette.auraSecondary} stopOpacity={isDark ? "0.26" : "0.18"} />
              <Stop offset="78%" stopColor={palette.auraPrimary} stopOpacity="0.06" />
              <Stop offset="100%" stopColor={palette.auraPrimary} stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect x={0} y={0} width={auraW} height={auraH} fill={`url(#aura_${uid})`} />
        </Svg>
      </Animated.View>

      {/* Dual Staggered Voice-Reactive Outer Ripples */}
      {showOuterRipple ? (
        <>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.rippleRing,
              {
                width,
                height,
                borderRadius,
                borderColor: palette.rim,
              },
              ripple1Style,
            ]}
          />
          <Animated.View
            pointerEvents="none"
            style={[
              styles.rippleRing,
              {
                width,
                height,
                borderRadius,
                borderColor: palette.lobeB,
              },
              ripple2Style,
            ]}
          />
        </>
      ) : null}

      <Animated.View
        style={[
          styles.orbShell,
          {
            width,
            height,
            borderRadius,
            borderColor: hexWithAlpha(palette.rim, isPaused ? "44" : isDark ? "72" : "58"),
          },
          shellStyle,
        ]}
      >
        {/* Layer 1: 3D Spherical Base Illumination */}
        <Svg width={width} height={height} style={styles.absFill}>
          <Defs>
            <RadialGradient id={`base_${uid}`} cx="34%" cy="26%" r="78%">
              <Stop offset="0%" stopColor={palette.baseTop} stopOpacity="1" />
              <Stop offset="100%" stopColor={palette.baseBottom} stopOpacity="1" />
            </RadialGradient>
          </Defs>
          <Circle
            cx={width / 2}
            cy={height / 2}
            r={Math.max(width, height) * 0.72}
            fill={`url(#base_${uid})`}
          />
        </Svg>

        {/* Layer 2A: Clockwise Morphing Iridescent Plasma Lobe */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.orbitLayer,
            {
              width: lobeDim,
              height: lobeDim,
              left: (width - lobeDim) / 2,
              top: (height - lobeDim) / 2,
            },
            lobeAStyle,
          ]}
        >
          <Svg width={lobeDim} height={lobeDim}>
            <Defs>
              <RadialGradient id={`lobeA_${uid}`} cx="68%" cy="70%" r="54%">
                <Stop offset="0%" stopColor={palette.lobeA} stopOpacity="0.96" />
                <Stop offset="50%" stopColor={palette.lobeB} stopOpacity="0.58" />
                <Stop offset="100%" stopColor={palette.lobeB} stopOpacity="0" />
              </RadialGradient>
              <RadialGradient id={`lobeA2_${uid}`} cx="24%" cy="30%" r="44%">
                <Stop offset="0%" stopColor={palette.lobeB} stopOpacity="0.78" />
                <Stop offset="100%" stopColor={palette.lobeB} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeA_${uid})`} />
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeA2_${uid})`} />
          </Svg>
        </Animated.View>

        {/* Layer 2B: Counter-Clockwise Iridescent Warp + Luminous Core */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.orbitLayer,
            {
              width: lobeDim,
              height: lobeDim,
              left: (width - lobeDim) / 2,
              top: (height - lobeDim) / 2,
            },
            lobeBStyle,
          ]}
        >
          <Svg width={lobeDim} height={lobeDim}>
            <Defs>
              <RadialGradient id={`lobeB_${uid}`} cx="32%" cy="74%" r="52%">
                <Stop offset="0%" stopColor={palette.lobeC} stopOpacity="0.9" />
                <Stop offset="55%" stopColor={palette.lobeA} stopOpacity="0.48" />
                <Stop offset="100%" stopColor={palette.lobeA} stopOpacity="0" />
              </RadialGradient>
              <RadialGradient id={`lobeHot_${uid}`} cx="58%" cy="76%" r="36%">
                <Stop
                  offset="0%"
                  stopColor={isDark ? colors.onPrimary : colors.surface}
                  stopOpacity={isPaused ? "0.18" : "0.72"}
                />
                <Stop offset="62%" stopColor={palette.lobeA} stopOpacity="0.34" />
                <Stop offset="100%" stopColor={palette.lobeA} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeB_${uid})`} />
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeHot_${uid})`} />
          </Svg>
        </Animated.View>

        {/* Layer 2C: Gently Orbiting Iridescent Crescent Rim Sheen */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.orbitLayer,
            {
              width: lobeDim,
              height: lobeDim,
              left: (width - lobeDim) / 2,
              top: (height - lobeDim) / 2,
            },
            rimSheenStyle,
          ]}
        >
          <Svg width={lobeDim} height={lobeDim}>
            <Defs>
              <RadialGradient id={`rimSheen_${uid}`} cx="80%" cy="22%" r="42%">
                <Stop
                  offset="0%"
                  stopColor={isDark ? colors.onPrimary : colors.surface}
                  stopOpacity="0.52"
                />
                <Stop offset="55%" stopColor={palette.lobeB} stopOpacity="0.22" />
                <Stop offset="100%" stopColor={palette.lobeB} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#rimSheen_${uid})`} />
          </Svg>
        </Animated.View>

        {/* Layer 3: 3D Tactile Glass Specular Dome Highlight + Inner Bottom Glow */}
        <Svg width={width} height={height} style={styles.absFill} pointerEvents="none">
          <Defs>
            <RadialGradient id={`specTop_${uid}`} cx="32%" cy="18%" r="46%">
              <Stop
                offset="0%"
                stopColor={colors.onSurface}
                stopOpacity={isDark ? "0.24" : "0.45"}
              />
              <Stop offset="100%" stopColor={colors.onSurface} stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id={`specBot_${uid}`} cx="50%" cy="96%" r="54%">
              <Stop
                offset="0%"
                stopColor={isDark ? colors.primary : colors.onPrimary}
                stopOpacity={isPaused ? "0.14" : "0.48"}
              />
              <Stop offset="100%" stopColor={colors.primary} stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Circle
            cx={width / 2}
            cy={height / 2}
            r={Math.max(width, height) * 0.72}
            fill={`url(#specTop_${uid})`}
          />
          <Circle
            cx={width / 2}
            cy={height / 2}
            r={Math.max(width, height) * 0.72}
            fill={`url(#specBot_${uid})`}
          />
        </Svg>

        {/* Optional centered badge/icon (Paused / Muted / Connecting / Error) */}
        {children}
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "visible",
  },
  auraLayer: {
    position: "absolute",
  },
  absFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  rippleRing: {
    position: "absolute",
    borderWidth: 1.8,
  },
  orbShell: {
    overflow: "hidden",
    borderWidth: 1.4,
    alignItems: "center",
    justifyContent: "center",
  },
  orbitLayer: {
    position: "absolute",
  },
});

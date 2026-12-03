import React, { useEffect, useId, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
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
  /** Show subtle outer voice-reactive ripple ring (best for full Live screen) */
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
 * Voice-reactive multi-layer iridescent fluid orb inspired by WebGL shader orbs
 * (counter-orbiting plasma lobes, smooth audio-level reactivity, 3D specular dome,
 * and state-driven motion), 100% themed with Financy's dynamic Material You palette.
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

  const width = pillWidth ?? size;
  const height = size;
  const borderRadius = height / 2;

  const isPaused = status === "paused";
  const isSpeaking = status === "speaking";
  const isThinking = status === "thinking";
  const isError = status === "error";

  // 3 non-harmonic orbital loops -> organic, liquid iridescent motion that never feels robotic
  const orbitA = useRef(new Animated.Value(0)).current;
  const orbitB = useRef(new Animated.Value(0)).current;
  const breathAnim = useRef(new Animated.Value(0)).current;
  const audioAnim = useRef(new Animated.Value(0.25)).current;
  const rippleAnim = useRef(new Animated.Value(0)).current;

  // State-driven orbital speeds (slow calm idle, fast tight thinking swirl, vibrant speaking)
  useEffect(() => {
    const durA = isPaused ? 11000 : isThinking ? 1900 : isSpeaking ? 2600 : 4800;
    const durB = isPaused ? 14500 : isThinking ? 2500 : isSpeaking ? 3500 : 6500;

    orbitA.setValue(0);
    orbitB.setValue(0);

    const loopA = Animated.loop(
      Animated.timing(orbitA, {
        toValue: 1,
        duration: durA,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    const loopB = Animated.loop(
      Animated.timing(orbitB, {
        toValue: 1,
        duration: durB,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loopA.start();
    loopB.start();
    return () => {
      loopA.stop();
      loopB.stop();
    };
  }, [isPaused, isThinking, isSpeaking, orbitA, orbitB]);

  // Organic breathing wave
  useEffect(() => {
    const halfDur = isPaused ? 2600 : isSpeaking ? 360 : isThinking ? 520 : 1350;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathAnim, {
          toValue: 1,
          duration: halfDur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(breathAnim, {
          toValue: 0,
          duration: halfDur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [isPaused, isSpeaking, isThinking, breathAnim]);

  // Smooth audio reactivity (lerp-like spring so zero jitter)
  useEffect(() => {
    const clampedMic = Math.min(1, Math.max(0, micLevel));
    const target = isPaused
      ? 0.08
      : isSpeaking
        ? 0.88
        : isThinking
          ? 0.62
          : isMuted
            ? 0.14
            : 0.24 + clampedMic * 0.76;

    Animated.spring(audioAnim, {
      toValue: target,
      useNativeDriver: true,
      speed: 24,
      bounciness: 2,
    }).start();
  }, [isPaused, isSpeaking, isThinking, isMuted, micLevel, audioAnim]);

  // Expanding outer boundary ripple when actively speaking or listening
  useEffect(() => {
    if (!showOuterRipple || isPaused || isMuted) {
      rippleAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(rippleAnim, {
          toValue: 1,
          duration: isSpeaking ? 1150 : 1800,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(rippleAnim, {
          toValue: 0,
          duration: 0,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [showOuterRipple, isPaused, isMuted, isSpeaking, rippleAnim]);

  // Material You iridescent palette (100% derived from active wallpaper/theme colors)
  const palette = useMemo(() => {
    if (isError) {
      return {
        baseTop: colors.surface,
        baseBottom: colors.errorContainer,
        lobeA: colors.error,
        lobeB: colors.errorContainer,
        lobeC: colors.onErrorContainer,
        rim: colors.error,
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
    };
  }, [colors, isDark, isError, isPaused]);

  const spinCW = orbitA.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });
  const spinCCW = orbitB.interpolate({
    inputRange: [0, 1],
    outputRange: ["360deg", "0deg"],
  });

  const sphereScale = audioAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.97, 1.09],
  });
  const breathScale = breathAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.985, 1.035],
  });
  const lobeBloomScale = audioAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.86, 1.24],
  });
  const coreOpacity = audioAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [isPaused ? 0.25 : 0.55, 1],
  });
  const rippleScale = rippleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.48],
  });
  const rippleOpacity = rippleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.34, 0],
  });

  const lobeDim = Math.max(width, height) * 1.15;

  return (
    <View style={[styles.root, { width, height }]}>
      {/* Optional Voice-Reactive Boundary Ripple */}
      {showOuterRipple ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.rippleRing,
            {
              width,
              height,
              borderRadius,
              borderColor: palette.rim,
              opacity: rippleOpacity,
              transform: [{ scale: rippleScale }],
            },
          ]}
        />
      ) : null}

      <Animated.View
        style={[
          styles.orbShell,
          {
            width,
            height,
            borderRadius,
            borderColor: hexWithAlpha(palette.rim, isPaused ? "44" : isDark ? "66" : "55"),
            shadowColor: palette.rim,
            transform: [{ scale: Animated.multiply(sphereScale, breathScale) }],
          },
        ]}
      >
        {/* Layer 1: 3D Spherical Base Illumination */}
        <Svg width={width} height={height} style={styles.absFill}>
          <Defs>
            <RadialGradient id={`base_${uid}`} cx="35%" cy="28%" r="78%">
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

        {/* Layer 2A: Clockwise Orbiting Iridescent Plasma Lobe (Primary + Tertiary) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.orbitLayer,
            {
              width: lobeDim,
              height: lobeDim,
              left: (width - lobeDim) / 2,
              top: (height - lobeDim) / 2,
              opacity: coreOpacity,
              transform: [{ rotate: spinCW }, { scale: lobeBloomScale }],
            },
          ]}
        >
          <Svg width={lobeDim} height={lobeDim}>
            <Defs>
              <RadialGradient id={`lobeA_${uid}`} cx="68%" cy="72%" r="54%">
                <Stop offset="0%" stopColor={palette.lobeA} stopOpacity="0.95" />
                <Stop offset="52%" stopColor={palette.lobeB} stopOpacity="0.55" />
                <Stop offset="100%" stopColor={palette.lobeB} stopOpacity="0" />
              </RadialGradient>
              <RadialGradient id={`lobeA2_${uid}`} cx="24%" cy="32%" r="44%">
                <Stop offset="0%" stopColor={palette.lobeB} stopOpacity="0.72" />
                <Stop offset="100%" stopColor={palette.lobeB} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeA_${uid})`} />
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeA2_${uid})`} />
          </Svg>
        </Animated.View>

        {/* Layer 2B: Counter-Clockwise Orbiting Iridescent Warp Lobe (Secondary + Luminous Core) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.orbitLayer,
            {
              width: lobeDim,
              height: lobeDim,
              left: (width - lobeDim) / 2,
              top: (height - lobeDim) / 2,
              opacity: coreOpacity,
              transform: [{ rotate: spinCCW }, { scale: lobeBloomScale }],
            },
          ]}
        >
          <Svg width={lobeDim} height={lobeDim}>
            <Defs>
              <RadialGradient id={`lobeB_${uid}`} cx="32%" cy="74%" r="52%">
                <Stop offset="0%" stopColor={palette.lobeC} stopOpacity="0.88" />
                <Stop offset="55%" stopColor={palette.lobeA} stopOpacity="0.45" />
                <Stop offset="100%" stopColor={palette.lobeA} stopOpacity="0" />
              </RadialGradient>
              <RadialGradient id={`lobeHot_${uid}`} cx="58%" cy="78%" r="36%">
                <Stop
                  offset="0%"
                  stopColor={isDark ? colors.onPrimary : colors.surface}
                  stopOpacity={isPaused ? "0.18" : "0.62"}
                />
                <Stop offset="65%" stopColor={palette.lobeA} stopOpacity="0.32" />
                <Stop offset="100%" stopColor={palette.lobeA} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeB_${uid})`} />
            <Circle cx={lobeDim / 2} cy={lobeDim / 2} r={lobeDim / 2} fill={`url(#lobeHot_${uid})`} />
          </Svg>
        </Animated.View>

        {/* Layer 3: 3D Tactile Glass Specular Dome Highlight + Bottom Rim Glow */}
        <Svg width={width} height={height} style={styles.absFill} pointerEvents="none">
          <Defs>
            <RadialGradient id={`specTop_${uid}`} cx="32%" cy="18%" r="48%">
              <Stop
                offset="0%"
                stopColor={colors.onSurface}
                stopOpacity={isDark ? "0.22" : "0.42"}
              />
              <Stop offset="100%" stopColor={colors.onSurface} stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id={`specBot_${uid}`} cx="50%" cy="100%" r="58%">
              <Stop
                offset="0%"
                stopColor={isDark ? colors.primary : colors.onPrimary}
                stopOpacity={isPaused ? "0.12" : "0.52"}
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
    borderWidth: 2,
  },
  orbShell: {
    overflow: "hidden",
    borderWidth: 1.4,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.38,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 5 },
    elevation: 12,
  },
  orbitLayer: {
    position: "absolute",
  },
});

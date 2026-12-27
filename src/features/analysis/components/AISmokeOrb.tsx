import React, { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  Canvas,
  Circle,
  RadialGradient,
  RoundedRect,
  Shader,
  Skia,
  vec,
} from "@shopify/react-native-skia";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import {
  hexToRgb,
  hslToRgb,
  hslToRgba,
  rgbToHsl,
} from "../../../shared/utils/colors";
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
  /** Optional centered overlay content (e.g. Play icon when paused, ActivityIndicator) */
  children?: React.ReactNode;
}

// Constant hue across all states — ONLY saturation and smoke turbulence speed transition!
const STATUS_CONFIG: Record<OrbStatus, { saturation: number; speed: number }> = {
  idle: { saturation: 0.25, speed: 0.25 },
  listening: { saturation: 0.85, speed: 0.55 },
  thinking: { saturation: 1.2, speed: 1.1 },
  speaking: { saturation: 1.0, speed: 0.75 },
};

function resolveStatusConfig(
  status: OrbStatus | LiveVoiceStatus,
  isMuted: boolean,
): { saturation: number; speed: number; normalized: OrbStatus } {
  if (status === "idle" || status === "paused") {
    return { ...STATUS_CONFIG.idle, normalized: "idle" };
  }
  if (status === "thinking" || status === "connecting") {
    return { ...STATUS_CONFIG.thinking, normalized: "thinking" };
  }
  if (status === "speaking") {
    return { ...STATUS_CONFIG.speaking, normalized: "speaking" };
  }
  if (status === "error") {
    return { saturation: 0.45, speed: 0.3, normalized: "idle" };
  }
  if (isMuted) {
    return { saturation: 0.35, speed: 0.3, normalized: "idle" };
  }
  return { ...STATUS_CONFIG.listening, normalized: "listening" };
}

/**
 * Exact 5-octave FBM + Double Domain Warping (3.8*q -> 3.5*r) rising smoke shader
 * dynamically bound to the active Material 3 accent theme, with pure
 * luminance-preserving saturation control, strong voice reactivity,
 * circular vignette + rim glow, and ZERO white specular glass highlights.
 */
const SMOKE_SHADER_SOURCE = `
uniform float u_time;
uniform float u_audio;
uniform float u_saturation;
uniform vec2 u_resolution;
uniform vec2 u_origin;
uniform vec3 u_bg;
uniform vec3 u_deep;
uniform vec3 u_mid;
uniform vec3 u_hot;
uniform vec3 u_rim;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += amp * noise(p);
    p = rot * p * 2.02;
    amp *= 0.5;
  }
  return v;
}

half4 main(vec2 fragCoord) {
  vec2 localCoord = fragCoord - u_origin;
  vec2 uv = (localCoord - 0.5 * u_resolution) / max(1.0, min(u_resolution.x, u_resolution.y));
  float dist = length(uv);
  float t = u_time;
  float a = clamp(u_audio, 0.0, 1.0);

  // Rising smoke motion + stronger voice-reactive zoom & turbulence
  vec2 p = uv * (3.0 - a * 0.45);
  p.y += t * 0.7;

  // Double Domain Warping (3.8*q -> 3.5*r) for silky curling tendrils
  vec2 q = vec2(
    fbm(p + vec2(0.0, 0.0) + 0.15 * t + a * 0.22),
    fbm(p + vec2(5.2, 1.3) - 0.12 * t - a * 0.22)
  );

  float qWarp = 3.8 + a * 0.95;
  vec2 r = vec2(
    fbm(p + qWarp * q + vec2(1.7, 9.2) + 0.22 * t + a * 0.68),
    fbm(p + qWarp * q + vec2(8.3, 2.8) + 0.18 * t - a * 0.68)
  );

  float density = fbm(p + (3.5 + a * 0.65) * r);

  // Sculpt ethereal translucent smoke wisps and crisp high-frequency tendrils
  float wisp = smoothstep(0.32 - a * 0.07, 0.88, density);
  float fineTendrils = smoothstep(0.45 - a * 0.09, 0.95, fbm(p * 1.8 + r * 2.5));

  // Theme-bound smoke palette (constant per theme — ONLY u_saturation shifts across states)
  vec3 col = mix(u_bg, u_deep, smoothstep(0.15, 0.65, length(q)));
  col = mix(col, u_mid, wisp * (0.85 + a * 0.15));
  col = mix(col, u_hot, fineTendrils * wisp * (0.55 + a * 0.78));

  // Edge vignette + audio-reactive outer accent rim glow (zero white specular shine)
  float vignette = smoothstep(0.52, 0.25, dist);
  float rim = smoothstep(0.38, 0.495, dist);
  col *= 0.65 + 0.35 * vignette;
  col += u_rim * rim * (0.40 + a * 0.78);

  // Luminance-preserving saturation transition per status
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(luma), col, u_saturation);

  col = clamp(col, 0.0, 1.0);
  return half4(col, 1.0);
}
`;

const SMOKE_RUNTIME_EFFECT =
  typeof Skia?.RuntimeEffect?.Make === "function"
    ? Skia.RuntimeEffect.Make(SMOKE_SHADER_SOURCE)
    : null;

function clampChannel(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rgbToNormalizedVec3(rgb: {
  r: number;
  g: number;
  b: number;
}): [number, number, number] {
  return [rgb.r / 255, rgb.g / 255, rgb.b / 255];
}

interface OrbPalette {
  bg: [number, number, number];
  deep: [number, number, number];
  mid: [number, number, number];
  hot: [number, number, number];
  rim: [number, number, number];
  haloColors: [string, string, string];
}

function deriveOrbPalette(accentHex: string, isDark: boolean): OrbPalette {
  const { h, s } = rgbToHsl(hexToRgb(accentHex));
  const richSat = clampChannel(Math.round(s * 1.08), 64, 94);
  const deepSat = clampChannel(Math.round(s * 0.86), 48, 82);
  const bgSat = clampChannel(Math.round(s * 0.48), 20, 42);
  const deepHue = (h - 28 + 360) % 360;
  const highlightHue = (h + 14) % 360;

  return {
    bg: rgbToNormalizedVec3(
      hslToRgb({ h: deepHue, s: bgSat, l: isDark ? 4.5 : 8.5 }),
    ),
    deep: rgbToNormalizedVec3(
      hslToRgb({ h: deepHue, s: deepSat, l: isDark ? 24 : 28 }),
    ),
    mid: rgbToNormalizedVec3(
      hslToRgb({ h, s: richSat, l: isDark ? 48 : 50 }),
    ),
    hot: rgbToNormalizedVec3(
      hslToRgb({
        h: highlightHue,
        s: clampChannel(Math.round(s * 0.52), 24, 62),
        l: 92,
      }),
    ),
    rim: rgbToNormalizedVec3(
      hslToRgb({
        h: highlightHue,
        s: clampChannel(Math.round(s * 0.96), 60, 92),
        l: 58,
      }),
    ),
    haloColors: [
      hslToRgba({ h, s: richSat, l: 52 }, isDark ? 0.44 : 0.34),
      hslToRgba({ h: deepHue, s: deepSat, l: 30 }, isDark ? 0.22 : 0.16),
      hslToRgba({ h, s: richSat, l: 52 }, 0),
    ],
  };
}

export const AISmokeOrb: React.FC<AISmokeOrbProps> = ({
  size = 144,
  pillWidth,
  status = "idle",
  micLevel = 0,
  outputAudioLevel,
  isMuted = false,
  showAmbientGlow = true,
  children,
}) => {
  const { glow, isDark } = useAppTheme();
  const palette = useMemo(
    () => deriveOrbPalette(glow.accentVibrant, isDark),
    [glow.accentVibrant, isDark],
  );

  const isPill = Boolean(pillWidth && pillWidth > size);
  const width = pillWidth ?? size;
  const height = size;
  const radius = height / 2;

  // Generous GPU-canvas padding so outer ambient glow fades completely to 0 before canvas edges
  const glowPad = showAmbientGlow
    ? isPill
      ? Math.round(height * 0.34)
      : Math.round(size * 0.34)
    : 0;
  const canvasW = width + glowPad * 2;
  const canvasH = height + glowPad * 2;

  const config = resolveStatusConfig(status, isMuted);

  // Reanimated SharedValues driving GPU uniforms directly (zero React re-renders per frame!)
  const phase = useSharedValue(0);
  const cadenceClock = useSharedValue(0);
  const currentSpeed = useSharedValue(config.speed);
  const currentSaturation = useSharedValue(config.saturation);
  const micAudioSV = useSharedValue(0);
  const activeAudio = useSharedValue(0);
  const isSpeakingSV = useSharedValue(config.normalized === "speaking" ? 1 : 0);
  const isThinkingSV = useSharedValue(config.normalized === "thinking" ? 1 : 0);
  const bgSV = useSharedValue<[number, number, number]>(palette.bg);
  const deepSV = useSharedValue<[number, number, number]>(palette.deep);
  const midSV = useSharedValue<[number, number, number]>(palette.mid);
  const hotSV = useSharedValue<[number, number, number]>(palette.hot);
  const rimSV = useSharedValue<[number, number, number]>(palette.rim);

  useEffect(() => {
    bgSV.value = palette.bg;
    deepSV.value = palette.deep;
    midSV.value = palette.mid;
    hotSV.value = palette.hot;
    rimSV.value = palette.rim;
  }, [palette, bgSV, deepSV, midSV, hotSV, rimSV]);

  // Smoothly interpolate ONLY saturation & turbulence speed (600ms cubic in-out)
  useEffect(() => {
    const timingCfg = { duration: 600, easing: Easing.inOut(Easing.cubic) };
    currentSaturation.value = withTiming(config.saturation, timingCfg);
    currentSpeed.value = withTiming(config.speed, timingCfg);
    isSpeakingSV.value = config.normalized === "speaking" ? 1 : 0;
    isThinkingSV.value = config.normalized === "thinking" ? 1 : 0;
  }, [
    config.saturation,
    config.speed,
    config.normalized,
    currentSaturation,
    currentSpeed,
    isSpeakingSV,
    isThinkingSV,
  ]);

  // Snappy spring-filtered voice input (stronger perceptual curve so normal speech pops visibly!)
  useEffect(() => {
    const clamped = Math.min(1, Math.max(0, micLevel));
    const boosted =
      isMuted || config.normalized === "idle"
        ? 0
        : Math.min(1, Math.pow(clamped, 0.72) * 1.18);

    micAudioSV.value = withSpring(boosted, {
      damping: 11,
      stiffness: 220,
      mass: 0.45,
    });
  }, [micLevel, isMuted, config.normalized, micAudioSV]);

  // Incremental phase accumulation -> zero visual jumps when u_speed changes + strong audio surge!
  useFrameCallback((frameInfo) => {
    "worklet";
    const dtMs = Math.min(frameInfo.timeSincePreviousFrame ?? 16.6, 50);
    const dt = dtMs / 1000;
    cadenceClock.value += dt;

    let targetAudio = micAudioSV.value;
    if (outputAudioLevel !== undefined) {
      targetAudio = Math.max(targetAudio, Math.min(1, Math.max(0, outputAudioLevel.value)));
    } else if (isSpeakingSV.value > 0.5 && targetAudio < 0.12) {
      // Rhythmic fallback cadence only if speaker meter momentarily dips between chunks
      const c = cadenceClock.value;
      targetAudio = Math.max(
        targetAudio,
        0.38 + 0.24 * Math.sin(c * 6.0) + 0.14 * Math.sin(c * 9.5 + 1.1),
      );
    } else if (isThinkingSV.value > 0.5) {
      targetAudio = Math.max(targetAudio, 0.28 + 0.14 * Math.sin(cadenceClock.value * 4.2));
    }

    activeAudio.value += (targetAudio - activeAudio.value) * Math.min(1, dt * 16);

    // Accumulate phase with strong voice-reactive turbulence acceleration
    phase.value += dt * (currentSpeed.value + activeAudio.value * 0.72);
  });

  const uniforms = useDerivedValue(() => ({
    u_time: phase.value,
    u_audio: activeAudio.value,
    u_saturation: currentSaturation.value,
    u_resolution: [width, height],
    u_origin: [glowPad, glowPad],
    u_bg: bgSV.value,
    u_deep: deepSV.value,
    u_mid: midSV.value,
    u_hot: hotSV.value,
    u_rim: rimSV.value,
  }));

  // Expressive whole-orb scale pulse synced tightly to voice energy
  const shellScale = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + activeAudio.value * 0.21 }],
  }));

  const haloOpacity = useDerivedValue(() => {
    const satNorm = Math.min(1, currentSaturation.value / 1.0);
    return Math.min(1, 0.22 + satNorm * 0.42 + activeAudio.value * 0.55);
  });

  return (
    <View style={[styles.root, { width, height }]}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.canvasWrap,
          {
            width: canvasW,
            height: canvasH,
            left: -glowPad,
            top: -glowPad,
          },
          shellScale,
        ]}
      >
        <Canvas style={{ width: canvasW, height: canvasH }}>
          {/* Unclipped Soft Theme-Matched Ambient Halo fading cleanly to 0 before canvas edge */}
          {showAmbientGlow ? (
            isPill ? (
              <RoundedRect
                x={glowPad * 0.18}
                y={glowPad * 0.18}
                width={canvasW - glowPad * 0.36}
                height={canvasH - glowPad * 0.36}
                r={(canvasH - glowPad * 0.36) / 2}
                opacity={haloOpacity}
              >
                <RadialGradient
                  c={vec(canvasW / 2, canvasH / 2)}
                  r={Math.max(canvasW, canvasH) * 0.48}
                  colors={palette.haloColors}
                  positions={[0.35, 0.72, 1.0]}
                />
              </RoundedRect>
            ) : (
              <Circle
                cx={canvasW / 2}
                cy={canvasH / 2}
                r={canvasW / 2}
                opacity={haloOpacity}
              >
                <RadialGradient
                  c={vec(canvasW / 2, canvasH / 2)}
                  r={canvasW * 0.48}
                  colors={palette.haloColors}
                  positions={[0.42, 0.74, 1.0]}
                />
              </Circle>
            )
          ) : null}

          {/* Main Smoke Orb Circle / Pill driven by exact SkSL Smoke Shader */}
          {SMOKE_RUNTIME_EFFECT ? (
            isPill ? (
              <RoundedRect
                x={glowPad}
                y={glowPad}
                width={width}
                height={height}
                r={radius}
              >
                <Shader source={SMOKE_RUNTIME_EFFECT} uniforms={uniforms} />
              </RoundedRect>
            ) : (
              <Circle cx={canvasW / 2} cy={canvasH / 2} r={radius}>
                <Shader source={SMOKE_RUNTIME_EFFECT} uniforms={uniforms} />
              </Circle>
            )
          ) : null}
        </Canvas>
      </Animated.View>

      {/* Optional centered icon / badge overlay (Paused / Muted / Connecting / Error) */}
      {children ? (
        <View
          pointerEvents="none"
          style={[
            styles.overlayChildren,
            { width, height, borderRadius: radius },
          ]}
        >
          {children}
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "visible",
  },
  canvasWrap: {
    position: "absolute",
  },
  overlayChildren: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
});

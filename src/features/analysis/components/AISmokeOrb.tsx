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
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";

export type OrbStatus = "idle" | "listening" | "thinking" | "speaking";

export interface AISmokeOrbProps {
  /** Diameter of the circular orb (or height when pillWidth is provided) */
  size?: number;
  /** Optional width to render as a horizontal smoke pill (for compact bottom dock) */
  pillWidth?: number;
  /** Supports both standalone OrbStatus and Financy LiveVoiceStatus */
  status: OrbStatus | LiveVoiceStatus;
  /** Live normalized microphone level (0.0–1.0) */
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

/**
 * 5-octave Fractional Brownian Motion (37° octave rotation) with double domain warping
 * (q -> r -> density), luminance-preserving saturation control, Fresnel rim glow,
 * and circular vignette. Zero white specular glass shines.
 */
const SMOKE_SHADER_SOURCE = `
uniform float u_time;
uniform float u_audio;
uniform float u_saturation;
uniform vec2 u_resolution;
uniform vec2 u_origin;
uniform vec3 u_colDeep;
uniform vec3 u_colMid;
uniform vec3 u_colAccent;
uniform vec3 u_colWisp;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    value += amp * noise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    amp *= 0.5;
  }
  return value;
}

half4 main(vec2 fragCoord) {
  vec2 localCoord = fragCoord - u_origin;
  float minDim = max(1.0, min(u_resolution.x, u_resolution.y));
  vec2 p = (localCoord - 0.5 * u_resolution) / minDim;
  vec2 normPos = (localCoord - 0.5 * u_resolution) / max(vec2(1.0), 0.5 * u_resolution);
  float radial = length(normPos);

  float t = u_time;
  float audio = clamp(u_audio, 0.0, 1.0);
  float scale = 2.6 - audio * 0.38;
  vec2 st = p * scale;

  // Domain warp pass 1 (q)
  vec2 q = vec2(
    fbm(st + vec2(t * 0.28, -t * 0.19)),
    fbm(st + vec2(5.2, 1.3) + vec2(-t * 0.22, t * 0.26))
  );

  // Domain warp pass 2 (r) -> wispy curling smoke tendrils
  float warpAmp = 1.65 + audio * 0.88;
  vec2 r = vec2(
    fbm(st + warpAmp * q + vec2(1.7, 9.2) + vec2(t * 0.37, t * 0.16)),
    fbm(st + warpAmp * q + vec2(8.3, 2.8) + vec2(-t * 0.31, -t * 0.24))
  );

  float density = fbm(st + (1.85 + audio * 0.68) * r);

  // Sculpt billowing clouds and fine silver-blue tendrils
  float smoke = smoothstep(0.16, 0.88, density);
  float curlStrength = smoothstep(0.28, 0.94, length(r));
  float wisps = pow(clamp(density * 1.16, 0.001, 1.0), 2.55) * curlStrength;
  float tendril = smoothstep(0.42, 0.88, abs(q.x - r.y) * 1.55) * (0.42 + audio * 0.58);

  // Deep obsidian core blended with deep indigo/theme smoke, ethereal mist, and bright wisps
  vec3 obsidian = vec3(0.03, 0.04, 0.09);
  vec3 col = mix(obsidian, u_colDeep, smoothstep(0.04, 0.60, smoke));
  col = mix(col, u_colMid, smoothstep(0.30, 0.82, smoke * (0.64 + 0.54 * q.x)));
  col = mix(col, u_colAccent, smoothstep(0.26, 0.84, r.y * smoke) * (0.66 + audio * 0.34));
  col += u_colWisp * (wisps * (0.58 + audio * 0.52) + tendril * 0.30);

  // Subtle Fresnel rim glow (no white specular glass highlights!)
  float fresnel = pow(clamp(radial, 0.001, 1.0), 3.1) * smoothstep(1.06, 0.72, radial);
  vec3 rimCol = mix(u_colMid, u_colWisp, 0.45);
  col += rimCol * fresnel * (0.38 + audio * 0.36);

  // Soft circular vignette
  float vignette = smoothstep(1.08, 0.34, radial);
  col *= mix(0.40, 1.0, vignette);

  // Subtle audio-reactive core lift
  col *= 0.94 + audio * 0.26;

  // Luminance-preserving saturation adjustment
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

type RgbTuple = [number, number, number];

function hexToRgb01(hex: string, fallback: RgbTuple): RgbTuple {
  const clean = (hex || "").trim().replace(/^#/, "");
  if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }
  return fallback;
}

function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function hexWithAlpha(hex: string, alphaHex: string): string {
  const clean = (hex || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    return `${clean}${alphaHex}`;
  }
  return clean;
}

function getStatusPreset(
  status: OrbStatus | LiveVoiceStatus,
  isMuted: boolean,
): { saturation: number; speed: number; normalized: OrbStatus | "error" } {
  if (status === "error") {
    return { saturation: 0.95, speed: 0.45, normalized: "error" };
  }
  if (status === "idle" || status === "paused") {
    return { saturation: 0.25, speed: 0.25, normalized: "idle" };
  }
  if (status === "thinking" || status === "connecting") {
    return { saturation: 1.15, speed: 1.1, normalized: "thinking" };
  }
  if (status === "speaking") {
    return { saturation: 1.0, speed: 0.75, normalized: "speaking" };
  }
  // listening
  if (isMuted) {
    return { saturation: 0.36, speed: 0.3, normalized: "idle" };
  }
  return { saturation: 0.85, speed: 0.55, normalized: "listening" };
}

export const AISmokeOrb: React.FC<AISmokeOrbProps> = ({
  size = 144,
  pillWidth,
  status,
  micLevel = 0,
  outputAudioLevel,
  isMuted = false,
  showAmbientGlow = true,
  children,
}) => {
  const { colors } = useAppTheme();

  const isPill = Boolean(pillWidth && pillWidth > size);
  const width = pillWidth ?? size;
  const height = size;
  const radius = height / 2;

  // Generous GPU-canvas padding so outer ambient glow fades completely to 0 before canvas edge
  const glowPad = showAmbientGlow
    ? isPill
      ? Math.round(height * 0.32)
      : Math.round(size * 0.34)
    : 0;
  const canvasW = width + glowPad * 2;
  const canvasH = height + glowPad * 2;

  const preset = getStatusPreset(status, isMuted);

  // Material You harmonized smoke palettes per AI status (deep obsidian + rich smoke tendrils)
  const palette = useMemo(() => {
    const primary = hexToRgb01(colors.primary, [0.22, 0.78, 0.92]);
    const tertiary = hexToRgb01(colors.tertiary || colors.secondary, [0.56, 0.34, 0.96]);
    const errorRgb = hexToRgb01(colors.error, [0.92, 0.26, 0.32]);

    if (preset.normalized === "error") {
      return {
        deep: mixRgb([0.22, 0.05, 0.08], errorRgb, 0.35),
        mid: errorRgb,
        accent: [0.95, 0.45, 0.36] as RgbTuple,
        wisp: [1.0, 0.82, 0.80] as RgbTuple,
        haloHex: colors.error,
        haloSecondaryHex: colors.errorContainer,
      };
    }
    if (preset.normalized === "thinking") {
      // Electric violet, magenta, and cyan tendrils harmonized with Material You primary/tertiary
      return {
        deep: mixRgb([0.14, 0.07, 0.34], tertiary, 0.3),
        mid: mixRgb([0.52, 0.22, 0.94], tertiary, 0.35),
        accent: mixRgb([0.16, 0.84, 0.96], primary, 0.45),
        wisp: mixRgb([0.92, 0.72, 1.0], primary, 0.25),
        haloHex: colors.tertiary || colors.primary,
        haloSecondaryHex: colors.primary,
      };
    }
    if (preset.normalized === "speaking") {
      // Full rich rhythmic billowing tendrils
      return {
        deep: mixRgb([0.08, 0.14, 0.34], primary, 0.28),
        mid: mixRgb([0.14, 0.72, 0.88], primary, 0.55),
        accent: mixRgb([0.46, 0.32, 0.94], tertiary, 0.5),
        wisp: mixRgb([0.82, 0.93, 1.0], primary, 0.25),
        haloHex: colors.primary,
        haloSecondaryHex: colors.tertiary || colors.secondary || colors.primary,
      };
    }
    if (preset.normalized === "listening") {
      // Cyan-teal and violet wisps harmonized with Material You primary/tertiary
      return {
        deep: mixRgb([0.07, 0.13, 0.30], primary, 0.25),
        mid: mixRgb([0.12, 0.76, 0.84], primary, 0.55),
        accent: mixRgb([0.44, 0.32, 0.90], tertiary, 0.45),
        wisp: mixRgb([0.78, 0.92, 1.0], primary, 0.25),
        haloHex: colors.primary,
        haloSecondaryHex: colors.tertiary || colors.secondary || colors.primary,
      };
    }
    // idle / paused: calm cool slate-indigo mist
    return {
      deep: mixRgb([0.08, 0.11, 0.24], primary, 0.18),
      mid: mixRgb([0.24, 0.36, 0.58], primary, 0.3),
      accent: mixRgb([0.34, 0.32, 0.56], tertiary, 0.25),
      wisp: [0.74, 0.82, 0.94] as RgbTuple,
      haloHex: colors.outlineVariant,
      haloSecondaryHex: colors.onSurfaceVariant,
    };
  }, [colors, preset.normalized]);

  // Reanimated SharedValues — all GPU shader uniforms update on UI thread (0 React re-renders!)
  const phase = useSharedValue(0);
  const cadenceClock = useSharedValue(0);
  const currentSpeed = useSharedValue(preset.speed);
  const currentSaturation = useSharedValue(preset.saturation);
  const inputAudioSV = useSharedValue(0.15);
  const smoothAudio = useSharedValue(0.15);
  const isSpeakingSV = useSharedValue(preset.normalized === "speaking" ? 1 : 0);
  const isIdleSV = useSharedValue(preset.normalized === "idle" ? 1 : 0);

  // Smoothly animated RGB uniform channels (600ms cubic in-out across status changes)
  const deepR = useSharedValue(palette.deep[0]);
  const deepG = useSharedValue(palette.deep[1]);
  const deepB = useSharedValue(palette.deep[2]);
  const midR = useSharedValue(palette.mid[0]);
  const midG = useSharedValue(palette.mid[1]);
  const midB = useSharedValue(palette.mid[2]);
  const accR = useSharedValue(palette.accent[0]);
  const accG = useSharedValue(palette.accent[1]);
  const accB = useSharedValue(palette.accent[2]);
  const wispR = useSharedValue(palette.wisp[0]);
  const wispG = useSharedValue(palette.wisp[1]);
  const wispB = useSharedValue(palette.wisp[2]);

  useEffect(() => {
    const timingCfg = { duration: 600, easing: Easing.inOut(Easing.cubic) };
    currentSpeed.value = withTiming(preset.speed, timingCfg);
    currentSaturation.value = withTiming(preset.saturation, timingCfg);
    isSpeakingSV.value = preset.normalized === "speaking" ? 1 : 0;
    isIdleSV.value = preset.normalized === "idle" ? 1 : 0;

    deepR.value = withTiming(palette.deep[0], timingCfg);
    deepG.value = withTiming(palette.deep[1], timingCfg);
    deepB.value = withTiming(palette.deep[2], timingCfg);
    midR.value = withTiming(palette.mid[0], timingCfg);
    midG.value = withTiming(palette.mid[1], timingCfg);
    midB.value = withTiming(palette.mid[2], timingCfg);
    accR.value = withTiming(palette.accent[0], timingCfg);
    accG.value = withTiming(palette.accent[1], timingCfg);
    accB.value = withTiming(palette.accent[2], timingCfg);
    wispR.value = withTiming(palette.wisp[0], timingCfg);
    wispG.value = withTiming(palette.wisp[1], timingCfg);
    wispB.value = withTiming(palette.wisp[2], timingCfg);
  }, [
    preset.speed,
    preset.saturation,
    preset.normalized,
    palette,
    currentSpeed,
    currentSaturation,
    isSpeakingSV,
    isIdleSV,
    deepR,
    deepG,
    deepB,
    midR,
    midG,
    midB,
    accR,
    accG,
    accB,
    wispR,
    wispG,
    wispB,
  ]);

  useEffect(() => {
    const clampedMic = Math.min(1, Math.max(0, micLevel));
    const targetAudio =
      preset.normalized === "idle"
        ? 0.08
        : preset.normalized === "thinking"
          ? 0.56
          : preset.normalized === "speaking"
            ? 0.68
            : isMuted
              ? 0.08
              : 0.16 + clampedMic * 0.84;

    inputAudioSV.value = withSpring(targetAudio, {
      damping: 18,
      stiffness: 190,
      mass: 0.6,
    });
  }, [micLevel, isMuted, preset.normalized, inputAudioSV]);

  // Incremental phase accumulation -> zero visual jumps or backward snaps when u_speed changes!
  useFrameCallback((frameInfo) => {
    "worklet";
    const dtMs = Math.min(frameInfo.timeSincePreviousFrame ?? 16.6, 50);
    const dtSec = dtMs / 1000;

    phase.value += dtSec * currentSpeed.value;
    cadenceClock.value += dtSec;

    let targetLevel = inputAudioSV.value;
    if (outputAudioLevel !== undefined) {
      targetLevel = Math.min(1, Math.max(0, outputAudioLevel.value));
    } else if (isSpeakingSV.value > 0.5) {
      // Organic rhythmic voice cadence billowing fallback when speaking
      const c = cadenceClock.value;
      const wave =
        0.52 +
        0.22 * Math.sin(c * 5.2) +
        0.14 * Math.sin(c * 8.7 + 1.3) +
        0.08 * Math.cos(c * 3.1);
      targetLevel = Math.min(1, Math.max(0.18, wave));
    } else if (isIdleSV.value > 0.5) {
      targetLevel = 0.08 + 0.04 * Math.sin(cadenceClock.value * 1.4);
    }

    smoothAudio.value += (targetLevel - smoothAudio.value) * Math.min(1, dtSec * 12);
  });

  const uniforms = useDerivedValue(() => ({
    u_time: phase.value,
    u_audio: smoothAudio.value,
    u_saturation: currentSaturation.value,
    u_resolution: [width, height],
    u_origin: [glowPad, glowPad],
    u_colDeep: [deepR.value, deepG.value, deepB.value],
    u_colMid: [midR.value, midG.value, midB.value],
    u_colAccent: [accR.value, accG.value, accB.value],
    u_colWisp: [wispR.value, wispG.value, wispB.value],
  }));

  // Gentle tactile breathing scale on the whole orb wrapper
  const scaleStyle = useAnimatedStyle(() => {
    const s = 0.985 + smoothAudio.value * 0.055;
    return {
      transform: [{ scale: s }],
    };
  });

  const haloAlpha =
    preset.normalized === "idle"
      ? ["28", "0E", "00"]
      : preset.normalized === "thinking"
        ? ["66", "28", "00"]
        : ["58", "22", "00"];

  const haloColors = useMemo(
    () => [
      hexWithAlpha(palette.haloHex, haloAlpha[0]),
      hexWithAlpha(palette.haloSecondaryHex, haloAlpha[1]),
      hexWithAlpha(palette.haloHex, haloAlpha[2]),
    ],
    [palette.haloHex, palette.haloSecondaryHex, haloAlpha],
  );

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
          scaleStyle,
        ]}
      >
        <Canvas style={{ width: canvasW, height: canvasH }}>
          {/* Unclipped Soft GPU Ambient Halo (fades to alpha 0 well inside canvas bounds) */}
          {showAmbientGlow ? (
            isPill ? (
              <RoundedRect
                x={glowPad * 0.2}
                y={glowPad * 0.2}
                width={canvasW - glowPad * 0.4}
                height={canvasH - glowPad * 0.4}
                r={(canvasH - glowPad * 0.4) / 2}
              >
                <RadialGradient
                  c={vec(canvasW / 2, canvasH / 2)}
                  r={Math.max(canvasW, canvasH) * 0.48}
                  colors={haloColors}
                  positions={[0.35, 0.72, 1.0]}
                />
              </RoundedRect>
            ) : (
              <Circle
                cx={canvasW / 2}
                cy={canvasH / 2}
                r={canvasW / 2}
              >
                <RadialGradient
                  c={vec(canvasW / 2, canvasH / 2)}
                  r={canvasW * 0.48}
                  colors={haloColors}
                  positions={[0.42, 0.74, 1.0]}
                />
              </Circle>
            )
          ) : null}

          {/* Main Smoke Orb Circle / Pill driven by SkSL 5-octave FBM Shader */}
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

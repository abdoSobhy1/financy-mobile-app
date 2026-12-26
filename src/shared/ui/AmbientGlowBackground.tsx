import React from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import {
  Canvas,
  Fill,
  FractalNoise,
  Group,
  RadialGradient,
  Rect,
  vec,
} from "@shopify/react-native-skia";
import { useAppTheme } from "../theme/ThemeProvider";

export type GlowVariant = "hero" | "subtle" | "minimal" | "none";

interface AmbientGlowBackgroundProps {
  /** Controls the presence of the sweeping top-right accent ambient bloom */
  variant?: GlowVariant;
}

const VARIANT_CONFIG: Record<
  Exclude<GlowVariant, "none">,
  {
    primaryOpacity: number;
    secondaryOpacity: number;
    radiusRatio: number;
    instantOpacity: number;
  }
> = {
  hero: {
    primaryOpacity: 1,
    secondaryOpacity: 0.48,
    radiusRatio: 0.94,
    instantOpacity: 0.92,
  },
  subtle: {
    primaryOpacity: 0.94,
    secondaryOpacity: 0.44,
    radiusRatio: 0.92,
    instantOpacity: 0.88,
  },
  minimal: {
    primaryOpacity: 0.82,
    secondaryOpacity: 0.32,
    radiusRatio: 0.84,
    instantOpacity: 0.78,
  },
};

/**
 * Full-bleed accent-driven obsidian canvas with a large radial glow sweeping from
 * the top-right corner across the entire screen (never clipped to a header strip).
 *
 * Renders an instant synchronous LinearGradient on frame 0 so there is zero pop-in
 * during screen navigation transitions, layered beneath a full-screen Skia radial
 * bloom + subtle film grain. Tagged with `nativeID="financy_screen_backdrop"` so
 * Liquid Glass cards & buttons can refract this backdrop cleanly at 60fps.
 */
export const AmbientGlowBackground: React.FC<AmbientGlowBackgroundProps> = React.memo(
  ({ variant = "subtle" }) => {
    const { glow, isDark } = useAppTheme();
    const { width, height } = useWindowDimensions();

    if (variant === "none") {
      return (
        <View
          nativeID="financy_screen_backdrop"
          collapsable={false}
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: glow.canvasBase }]}
        />
      );
    }

    const cfg = VARIANT_CONFIG[variant];
    const maxDim = Math.max(width, height);
    const primaryRadius = Math.round(maxDim * cfg.radiusRatio);
    const secondaryRadius = Math.round(maxDim * 0.62);

    return (
      <>
        {/* Fast native LinearGradient backdrop tagged for Liquid Glass capture (~10x faster than Skia re-draw) */}
        <View
          nativeID="financy_screen_backdrop"
          collapsable={false}
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: glow.canvasBase }]}>
          <LinearGradient
            colors={[glow.glowCore, glow.glowMid, glow.glowOuter]}
            locations={[0, 0.44, 0.88]}
            start={{ x: 1, y: 0 }}
            end={{ x: 0.08, y: 0.78 }}
            style={[StyleSheet.absoluteFill, { opacity: cfg.instantOpacity }]}
          />
        </View>

        {/* Full-screen Skia radial bloom + subtle grain layered cleanly as a direct sibling */}
        {Platform.OS !== "web" && width > 0 && height > 0 && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <Canvas style={StyleSheet.absoluteFill}>
              <Fill color={glow.canvasBase} />

              {/* Primary sweeping glow anchored at top-right corner */}
              <Group opacity={cfg.primaryOpacity}>
                <Rect x={0} y={0} width={width} height={height}>
                  <RadialGradient
                    c={vec(Math.round(width * 0.98), -Math.round(height * 0.02))}
                    r={primaryRadius}
                    colors={[glow.glowCore, glow.glowMid, glow.glowOuter]}
                    positions={[0, 0.46, 1]}
                  />
                </Rect>
              </Group>

              {/* Secondary atmospheric depth bloom sweeping diagonally toward center */}
              {cfg.secondaryOpacity > 0 && (
                <Group opacity={cfg.secondaryOpacity}>
                  <Rect x={0} y={0} width={width} height={height}>
                    <RadialGradient
                      c={vec(Math.round(width * 0.72), Math.round(height * 0.16))}
                      r={secondaryRadius}
                      colors={[glow.glowMid, glow.glowOuter]}
                      positions={[0, 1]}
                    />
                  </Rect>
                </Group>
              )}

              {/* Subtle full-screen tactile film grain to eliminate OLED gradient banding */}
              {isDark && (
                <Group opacity={0.028} blendMode="overlay">
                  <Rect x={0} y={0} width={width} height={height}>
                    <FractalNoise freqX={0.78} freqY={0.78} octaves={2} seed={4} />
                  </Rect>
                </Group>
              )}
            </Canvas>
          </View>
        )}
      </>
    );
  },
);

AmbientGlowBackground.displayName = "AmbientGlowBackground";

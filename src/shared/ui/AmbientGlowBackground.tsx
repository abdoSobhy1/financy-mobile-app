import React from "react";
import { StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useAppTheme } from "../theme/ThemeProvider";

export type GlowVariant = "hero" | "subtle" | "minimal" | "none";

interface AmbientGlowBackgroundProps {
  /** Controls the presence of the sweeping top-right accent ambient bloom */
  variant?: GlowVariant;
}

const VARIANT_OPACITY: Record<Exclude<GlowVariant, "none">, number> = {
  hero: 0.78,
  subtle: 0.54,
  minimal: 0.36,
};

/**
 * Full-bleed accent-driven canvas with a soft, restrained ambient glow sweeping
 * from the top-right corner. Uses a single GPU-accelerated native LinearGradient
 * (no full-screen Skia Canvas or FractalNoise) for locked 60–120fps navigation
 * and minimal memory overhead across mounted tabs and stacks.
 */
export const AmbientGlowBackground: React.FC<AmbientGlowBackgroundProps> = React.memo(
  ({ variant = "subtle" }) => {
    const { glow } = useAppTheme();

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

    const opacity = VARIANT_OPACITY[variant];

    return (
      <View
        nativeID="financy_screen_backdrop"
        collapsable={false}
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: glow.canvasBase }]}>
        <LinearGradient
          colors={[glow.glowCore, glow.glowMid, glow.glowOuter]}
          locations={[0, 0.42, 0.85]}
          start={{ x: 1, y: 0 }}
          end={{ x: 0.12, y: 0.72 }}
          style={[StyleSheet.absoluteFill, { opacity }]}
        />
      </View>
    );
  },
);

AmbientGlowBackground.displayName = "AmbientGlowBackground";

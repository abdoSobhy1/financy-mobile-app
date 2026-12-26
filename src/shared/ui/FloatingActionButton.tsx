import React from "react";
import { findNodeHandle, StyleSheet, StyleProp, ViewStyle, Platform, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../theme/ThemeProvider";
import { AnimatedPressable } from "./AnimatedPressable";
import { getNativeLiquidGlass, useReduceTransparency } from "./BlurSurface";

interface FloatingActionButtonProps {
  onPress: () => void;
  icon: keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
  size?: number;
  color?: string;
  accessibilityLabel?: string;
  /** Optional sibling backdrop target ref so the FAB refracts live scrolling content */
  backdropTarget?: React.RefObject<View | null>;
  targetKey?: string;
  dynamicBackground?: boolean;
}

/**
 * Apple Liquid Glass HIG Prominent Tinted floating action control.
 * Uses Regular Liquid Glass tinted with the active accent color to guide focus
 * toward the primary screen action while preserving optical refraction & specular rim.
 */
export const FloatingActionButton: React.FC<FloatingActionButtonProps> = ({
  onPress,
  icon,
  style,
  size = 26,
  color,
  accessibilityLabel = "Primary action",
  backdropTarget,
  targetKey = "fab",
  dynamicBackground = false,
}) => {
  const { glow, isDark, radius } = useAppTheme();
  const reduceTransparency = useReduceTransparency();
  const NativeLiquidGlass = getNativeLiquidGlass();

  const backdropTag =
    !reduceTransparency && NativeLiquidGlass && backdropTarget?.current
      ? (findNodeHandle(backdropTarget.current) ?? -1)
      : -1;

  const tintGradient: [string, string] = reduceTransparency
    ? [glow.accentVibrant, glow.accentVibrantEnd]
    : [`${glow.accentVibrant}CC`, `${glow.accentVibrantEnd}B0`];

  return (
    <AnimatedPressable
      scaleTo={0.94}
      haptic="medium"
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.fab,
        {
          borderRadius: radius.pill,
          shadowColor: glow.accentVibrant,
          borderWidth: 1,
          borderColor: isDark ? "rgba(255, 255, 255, 0.44)" : "rgba(255, 255, 255, 0.78)",
          overflow: "hidden",
        },
        style,
      ]}
      onPress={onPress}>
      {!reduceTransparency && NativeLiquidGlass ? (
        <NativeLiquidGlass
          key={`fab_${targetKey}`}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          cornerRadius={radius.pill}
          bevelWidth={22}
          refractionHeight={18}
          dispersionStrength={0.20}
          blurAmount={0.125}
          saturation={144}
          sensorHighlight={true}
          adaptiveTint={false}
          dynamicBackground={dynamicBackground}
          overLight={!isDark}
          material="regular"
          backdropViewTag={backdropTag}
          backdropNativeId={backdropTag > 0 ? undefined : "financy_screen_backdrop"}
        />
      ) : null}
      <LinearGradient
        pointerEvents="none"
        colors={tintGradient}
        start={{ x: 0.15, y: 0 }}
        end={{ x: 0.85, y: 1 }}
        style={[styles.gradient, { borderRadius: radius.pill }]}>
        {!reduceTransparency ? (
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(255, 255, 255, 0.42)", "rgba(255, 255, 255, 0.0)"]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 0.52 }}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        <Ionicons name={icon} size={size} color={color || glow.onAccentVibrant} />
      </LinearGradient>
    </AnimatedPressable>
  );
};

const styles = StyleSheet.create({
  fab: {
    width: 56,
    height: 56,
    zIndex: 1000,
    ...Platform.select({
      ios: {
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.45,
        shadowRadius: 14,
      },
      android: {
        elevation: 0,
      },
    }),
  },
  gradient: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
});

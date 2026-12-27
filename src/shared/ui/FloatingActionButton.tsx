import React from "react";
import { StyleSheet, StyleProp, ViewStyle, Platform, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../theme/ThemeProvider";
import { AnimatedPressable } from "./AnimatedPressable";
import { BlurSurface, useReduceTransparency } from "./BlurSurface";

interface FloatingActionButtonProps {
  onPress: () => void;
  icon: keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
  size?: number;
  color?: string;
  accessibilityLabel?: string;
  /** "glass" matches the neutral frosted Liquid Glass TabBar; "accent" uses tinted accent fill */
  variant?: "glass" | "accent";
  /** Optional sibling backdrop target ref so the FAB refracts live scrolling content */
  backdropTarget?: React.RefObject<View | null>;
  targetKey?: string;
  dynamicBackground?: boolean;
}

/**
 * Apple Liquid Glass HIG floating action control.
 * Defaults to neutral Regular Liquid Glass matching the floating TabBar capsule.
 */
export const FloatingActionButton: React.FC<FloatingActionButtonProps> = ({
  onPress,
  icon,
  style,
  size = 26,
  color,
  accessibilityLabel = "Primary action",
  variant = "glass",
  backdropTarget,
  targetKey = "fab",
  dynamicBackground = false,
}) => {
  const { colors, glass, glow, isDark, radius } = useAppTheme();
  const reduceTransparency = useReduceTransparency();

  if (variant === "glass") {
    return (
      <AnimatedPressable
        scaleTo={0.94}
        haptic="medium"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={[styles.fab, style]}
        onPress={onPress}>
        <BlurSurface
          target={backdropTarget ?? "app"}
          targetKey={`fab_${targetKey}`}
          material="regular"
          borderRadius={radius.pill}
          borderWidth={1}
          borderColor={glass.specularEdge}
          sensorHighlight={false}
          dynamicBackground={dynamicBackground}
          dispersionStrength={0}
          specularHighlight={true}
          style={styles.glassFill}
          contentStyle={styles.glassContent}>
          <Ionicons name={icon} size={size} color={color || colors.onBackground} />
        </BlurSurface>
      </AnimatedPressable>
    );
  }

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
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.22,
        shadowRadius: 20,
      },
      android: {
        elevation: 0,
      },
    }),
  },
  glassFill: {
    width: "100%",
    height: "100%",
  },
  glassContent: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
  gradient: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
});

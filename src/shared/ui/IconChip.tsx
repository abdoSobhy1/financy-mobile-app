import React from "react";
import { View, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme, CATEGORY_PALETTE } from "../theme/ThemeProvider";
import { AnimatedPressable } from "./AnimatedPressable";
import { getNativeLiquidGlass, useReduceTransparency } from "./BlurSurface";
import type { HapticStyle } from "../utils/haptics";

type PaletteColor = keyof typeof CATEGORY_PALETTE | string;

export interface IconChipProps {
  iconName?: keyof typeof Ionicons.glyphMap | string;
  icon?: keyof typeof Ionicons.glyphMap | string;
  colorName?: PaletteColor;
  color?: PaletteColor;
  /** "category" uses category palette; "glass" renders frosted obsidian button/tile; "accent" uses vibrant accent */
  variant?: "category" | "glass" | "accent";
  /** Optional explicit icon foreground tint override */
  iconColor?: string;
  /** Optional explicit icon size override */
  iconSize?: number;
  size?: number | "sm" | "md" | "lg";
  shape?: "circle" | "rounded-square";
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  accessibilityLabel?: string;
  haptic?: HapticStyle;
  hitSlop?: { top?: number; bottom?: number; left?: number; right?: number };
}

export const IconChip: React.FC<IconChipProps> = ({
  iconName,
  icon,
  colorName,
  color,
  variant = "category",
  iconColor: iconColorOverride,
  iconSize,
  size = 40,
  shape = "circle",
  style,
  onPress,
  accessibilityLabel,
  haptic = "tick",
  hitSlop,
}) => {
  const { colors, glass, glow, radius, resolveCategoryColor, isDark } = useAppTheme();
  const reduceTransparency = useReduceTransparency();
  const NativeLiquidGlass = getNativeLiquidGlass();
  const resolvedColorKey = colorName || color || "bluegrey";
  const resolvedIcon = iconName || icon || "receipt-outline";
  const numericSize =
    typeof size === "number"
      ? size
      : size === "sm"
        ? 32
        : size === "lg"
          ? 52
          : 44;

  const categoryColors = resolveCategoryColor(resolvedColorKey);

  // "category" is Content Layer (non-glass); "glass" & "accent" are Navigation/Control Layer Liquid Glass
  const isGlassControl = variant === "glass" || variant === "accent";

  let bgColor = categoryColors.bgColor;
  let fgColor = categoryColors.iconColor;
  let borderColor: string | undefined = isDark ? glass.contentBorder : undefined;
  let borderWidth = isDark ? 1 : 0;

  if (variant === "glass") {
    bgColor = reduceTransparency
      ? glass.regularVeilOpaque
      : NativeLiquidGlass
        ? (isDark ? "rgba(255, 255, 255, 0.11)" : "rgba(255, 255, 255, 0.64)")
        : glass.surfaceElevated;
    fgColor = colors.onBackground;
    borderColor = glass.specularEdge;
    borderWidth = 1;
  } else if (variant === "accent") {
    bgColor =
      reduceTransparency || !NativeLiquidGlass
        ? glow.accentVibrant
        : `${glow.accentVibrant}CC`;
    fgColor = glow.onAccentVibrant;
    borderColor = isDark ? "rgba(255, 255, 255, 0.42)" : "rgba(255, 255, 255, 0.76)";
    borderWidth = 1;
  }

  if (iconColorOverride) {
    fgColor = iconColorOverride;
  }

  const borderRadius = shape === "circle" ? radius.pill : Math.min(radius.md, Math.round(numericSize * 0.34));
  const resolvedIconSize = iconSize ?? Math.round(numericSize * 0.5);

  const containerStyle: StyleProp<ViewStyle> = [
    styles.container,
    {
      width: numericSize,
      height: numericSize,
      backgroundColor: bgColor,
      borderRadius,
      borderColor,
      borderWidth,
      overflow: "hidden",
    },
    style,
  ];

  const glyph = (
    <>
      {isGlassControl && !reduceTransparency && NativeLiquidGlass ? (
        <NativeLiquidGlass
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          cornerRadius={borderRadius}
          bevelWidth={16}
          refractionHeight={14}
          dispersionStrength={0.16}
          blurAmount={0.135}
          saturation={138}
          sensorHighlight={false}
          adaptiveTint={false}
          dynamicBackground={false}
          overLight={!isDark}
          material="regular"
          backdropNativeId="financy_screen_backdrop"
        />
      ) : null}
      {isGlassControl && !reduceTransparency ? (
        <LinearGradient
          pointerEvents="none"
          colors={[
            variant === "accent"
              ? "rgba(255, 255, 255, 0.34)"
              : isDark
                ? "rgba(255, 255, 255, 0.22)"
                : "rgba(255, 255, 255, 0.72)",
            "rgba(255, 255, 255, 0.0)",
          ]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 0.55 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <Ionicons name={resolvedIcon as any} size={resolvedIconSize} color={fgColor} />
    </>
  );

  if (onPress) {
    return (
      <AnimatedPressable
        scaleTo={0.94}
        haptic={haptic}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        hitSlop={hitSlop ?? { top: 6, bottom: 6, left: 6, right: 6 }}
        style={containerStyle}
        onPress={onPress}>
        {glyph}
      </AnimatedPressable>
    );
  }

  return <View style={containerStyle}>{glyph}</View>;
};

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
  },
});

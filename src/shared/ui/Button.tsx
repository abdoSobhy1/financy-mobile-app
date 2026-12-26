import React from "react";
import { Text, StyleSheet, ActivityIndicator, ViewStyle, TextStyle, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../theme/ThemeProvider";
import { AnimatedPressable } from "./AnimatedPressable";
import { getNativeLiquidGlass, useReduceTransparency } from "./BlurSurface";

interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "small" | "medium" | "large";
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  textStyle?: TextStyle;
  fullWidth?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
  iconPosition?: "left" | "right";
}

/**
 * Apple Liquid Glass HIG Capsule Button:
 * - primary: Prominent Tinted Regular Liquid Glass (draws focus to key CTA)
 * - secondary: Neutral Regular Liquid Glass (no brand-color over-saturation)
 * - danger: Semantic Destructive Tinted Liquid Glass
 * - ghost: Borderless inline text action
 */
const Button: React.FC<ButtonProps> = ({
  title,
  onPress,
  variant = "primary",
  size = "medium",
  disabled = false,
  loading = false,
  style,
  textStyle,
  fullWidth = false,
  icon,
  iconPosition = "left",
}) => {
  const { colors, glass, glow, isDark, typography, radius, spacing, resolveFontFamily } = useAppTheme();
  const reduceTransparency = useReduceTransparency();
  const NativeLiquidGlass = getNativeLiquidGlass();

  const handlePress = () => {
    if (!disabled && !loading) {
      onPress();
    }
  };

  let textColor = glow.onAccentVibrant;
  let borderColor = "rgba(255, 255, 255, 0.36)";
  let borderWidth = 1;
  let gradientColors: [string, string] = [`${glow.accentVibrant}D4`, `${glow.accentVibrantEnd}B8`];
  const isGlassButton = variant !== "ghost";

  switch (variant) {
    case "primary":
      textColor = glow.onAccentVibrant;
      borderColor = isDark ? "rgba(255, 255, 255, 0.38)" : "rgba(255, 255, 255, 0.72)";
      gradientColors = reduceTransparency
        ? [glow.accentVibrant, glow.accentVibrantEnd]
        : [`${glow.accentVibrant}D6`, `${glow.accentVibrantEnd}B8`];
      break;
    case "secondary":
      textColor = colors.onBackground;
      borderColor = glass.specularEdge;
      gradientColors = reduceTransparency
        ? [glass.regularVeilOpaque, glass.regularVeilOpaque]
        : NativeLiquidGlass
          ? isDark
            ? ["rgba(255, 255, 255, 0.14)", "rgba(255, 255, 255, 0.05)"]
            : ["rgba(255, 255, 255, 0.68)", "rgba(255, 255, 255, 0.44)"]
          : [glass.surfaceElevated, glass.surface];
      break;
    case "danger":
      textColor = "#FFFFFF";
      borderColor = "rgba(255, 180, 180, 0.44)";
      gradientColors = reduceTransparency
        ? ["#DC2626", "#B91C1C"]
        : ["rgba(239, 68, 68, 0.84)", "rgba(220, 38, 38, 0.68)"];
      break;
    case "ghost":
      textColor = colors.primary;
      borderColor = "transparent";
      borderWidth = 0;
      gradientColors = ["transparent", "transparent"];
      break;
  }

  let paddingHorizontal = spacing.lg;
  let paddingVertical = spacing.sm;
  let minHeight = 48;
  let textSize = typography.bodyMedium;

  switch (size) {
    case "small":
      paddingHorizontal = spacing.md;
      paddingVertical = spacing.xs;
      minHeight = 38;
      textSize = typography.bodySmall;
      break;
    case "large":
      paddingHorizontal = spacing.xl;
      paddingVertical = spacing.md;
      minHeight = 54;
      textSize = typography.bodyLarge;
      break;
  }

  const buttonRadius = radius.pill;

  return (
    <AnimatedPressable
      scaleTo={0.96}
      haptic={variant === "danger" ? "medium" : "key"}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      hitSlop={size === "small" ? { top: 6, bottom: 6, left: 4, right: 4 } : undefined}
      style={[
        styles.button,
        {
          backgroundColor: "transparent",
          borderColor,
          borderWidth,
          paddingHorizontal,
          paddingVertical,
          minHeight,
          borderRadius: buttonRadius,
          width: fullWidth ? "100%" : undefined,
          opacity: disabled || loading ? 0.56 : 1,
          overflow: "hidden",
        },
        variant === "primary" && { shadowColor: glow.accentVibrant },
        variant !== "ghost" && styles.shadow,
        style,
      ]}
      onPress={handlePress}
      disabled={disabled || loading}>
      {isGlassButton && !reduceTransparency && NativeLiquidGlass ? (
        <NativeLiquidGlass
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          cornerRadius={buttonRadius}
          bevelWidth={20}
          refractionHeight={16}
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
      {isGlassButton ? (
        <LinearGradient
          pointerEvents="none"
          colors={gradientColors}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {isGlassButton && !reduceTransparency ? (
        <LinearGradient
          pointerEvents="none"
          colors={[
            variant === "secondary" && !isDark
              ? "rgba(255, 255, 255, 0.72)"
              : "rgba(255, 255, 255, 0.30)",
            "rgba(255, 255, 255, 0.0)",
          ]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 0.52 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {loading ? (
        <ActivityIndicator size="small" color={textColor} />
      ) : (
        <View style={styles.contentContainer}>
          {icon && iconPosition === "left" && (
            <Ionicons name={icon} size={17} color={textColor} style={{ marginRight: 8 }} />
          )}
          <Text
            style={[
              textSize,
              {
                color: textColor,
                textAlign: "center",
                fontFamily: resolveFontFamily(title, "bold"),
              },
              textStyle,
            ]}>
            {title}
          </Text>
          {icon && iconPosition === "right" && (
            <Ionicons name={icon} size={17} color={textColor} style={{ marginLeft: 8 }} />
          )}
        </View>
      )}
    </AnimatedPressable>
  );
};

const styles = StyleSheet.create({
  button: {
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    position: "relative",
  },
  shadow: {
    shadowColor: "#000",
    shadowOffset: {
      width: 0,
      height: 4,
    },
    shadowOpacity: 0.22,
    shadowRadius: 10,
    elevation: 0,
  },
  contentContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
});

export default Button;

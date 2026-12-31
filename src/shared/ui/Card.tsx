import React from "react";
import { Platform, View, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useAppTheme } from "../theme/ThemeProvider";
import { AnimatedPressable } from "./AnimatedPressable";

export type CardVariant = "default" | "elevated" | "outlined" | "glass" | "tile" | "pill";

interface CardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  onPress?: () => void;
  onLongPress?: () => void;
  variant?: CardVariant;
  padding?: "none" | "small" | "medium" | "large";
  borderRadius?: number;
  accessibilityLabel?: string;
}

/**
 * Content-layer container following Apple's Liquid Glass HIG:
 * Liquid Glass is reserved exclusively for floating navigation & controls;
 * content cards, rows, and summaries render calm, legible surface materials
 * underneath so scrolling content never creates muddy glass-on-glass stacking.
 */
const Card: React.FC<CardProps> = ({
  children,
  style,
  contentStyle,
  onPress,
  onLongPress,
  variant = "default",
  padding = "medium",
  borderRadius,
  accessibilityLabel,
}) => {
  const { glass, radius, spacing, isDark } = useAppTheme();

  const resolvedRadius =
    borderRadius ??
    (variant === "pill" ? radius.pill : variant === "tile" ? radius.md : radius.lg);

  const isOutlined = variant === "outlined";
  const isElevated = variant === "elevated" || variant === "tile" || variant === "pill";

  const bgColor = isOutlined
    ? "transparent"
    : isElevated
      ? glass.contentSurfaceElevated
      : glass.contentSurface;

  const borderColor = isOutlined
    ? glass.border
    : variant === "elevated"
      ? glass.border
      : glass.contentBorder;

  // Never apply Android `elevation` to translucent glass surfaces: Android paints
  // an opaque shadow box behind semi-transparent `rgba(...)` backgrounds, producing
  // a muddy grey/white artifact inside the card. Keep soft shadows on iOS only.
  const shadowStyle: ViewStyle =
    Platform.OS === "ios"
      ? variant === "elevated"
        ? {
            shadowColor: "#0F172A",
            shadowOffset: { width: 0, height: 6 },
            shadowOpacity: isDark ? 0.28 : 0.07,
            shadowRadius: 14,
          }
        : !isDark && !isOutlined
          ? {
              shadowColor: "#0F172A",
              shadowOffset: { width: 0, height: 2 },
              shadowOpacity: 0.05,
              shadowRadius: 10,
            }
          : {}
      : { elevation: 0 };

  let paddingValue = spacing.md;
  if (padding === "none") paddingValue = 0;
  if (padding === "small") paddingValue = spacing.sm;
  if (padding === "large") paddingValue = spacing.lg;

  const containerStyle: StyleProp<ViewStyle> = [
    styles.card,
    {
      backgroundColor: bgColor,
      borderColor,
      borderWidth: 1,
      borderRadius: resolvedRadius,
    },
    shadowStyle,
    style,
  ];

  const topSheen = !isOutlined ? (
    isDark ? (
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(255, 255, 255, 0.055)", "rgba(255, 255, 255, 0.0)"]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 0.45 }}
        style={StyleSheet.absoluteFill}
      />
    ) : (
      <>
        <LinearGradient
          pointerEvents="none"
          colors={[
            "rgba(255, 255, 255, 0.72)",
            "rgba(255, 255, 255, 0.14)",
            "rgba(255, 255, 255, 0.34)",
          ]}
          locations={[0, 0.52, 1]}
          start={{ x: 0.15, y: 0 }}
          end={{ x: 0.85, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <View
          pointerEvents="none"
          style={[
            styles.lightSpecularTopEdge,
            {
              borderTopLeftRadius: resolvedRadius,
              borderTopRightRadius: resolvedRadius,
            },
          ]}
        />
      </>
    )
  ) : null;

  const innerContent = (
    <>
      {topSheen}
      <View style={[styles.body, { padding: paddingValue }, contentStyle]}>
        {children}
      </View>
    </>
  );

  if (onPress || onLongPress) {
    return (
      <AnimatedPressable
        scaleTo={0.975}
        haptic="tick"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={containerStyle}
        onPress={onPress}
        onLongPress={onLongPress}>
        {innerContent}
      </AnimatedPressable>
    );
  }

  return <View style={containerStyle}>{innerContent}</View>;
};

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
    position: "relative",
  },
  body: {
    width: "100%",
    position: "relative",
  },
  lightSpecularTopEdge: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: "rgba(255, 255, 255, 0.92)",
  },
});

export default React.memo(Card);

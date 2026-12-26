import React from "react";
import { View, Text, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useAppTheme } from "../theme/ThemeProvider";

interface ScreenHeroHeaderProps {
  /** Concise sentence-case label above the hero value (e.g. "Total remaining") */
  heroLabel?: string;
  /** Large prominent value displayed center-stage */
  heroValue: string;
  /** Color override for the hero value text */
  heroValueColor?: string;
  /** Any content rendered below the hero value (mini stats, action pills, etc.) */
  children?: React.ReactNode;
  /** Optional style override for the outer container */
  style?: StyleProp<ViewStyle>;
  /** Optional gradient color stops when explicitly requested by caller */
  gradientColors?: readonly [string, string, ...string[]];
  /** "glass" = optical glass panel over ambient glow; "transparent" = floating borderless over hero glow */
  variant?: "glass" | "transparent";
}

export const ScreenHeroHeader: React.FC<ScreenHeroHeaderProps> = ({
  heroLabel,
  heroValue,
  heroValueColor,
  children,
  style,
  gradientColors,
  variant = "glass",
}) => {
  const { colors, glass, typography, spacing, radius, resolveFontFamily } = useAppTheme();
  const usesExplicitGradient = Boolean(gradientColors);
  const textColor = heroValueColor || (usesExplicitGradient ? "#FFFFFF" : colors.onBackground);
  const labelColor = heroValueColor
    ? colors.onSurfaceVariant
    : usesExplicitGradient
      ? "rgba(255,255,255,0.82)"
      : colors.onSurfaceVariant;

  const content = (
    <>
      {heroLabel && (
        <Text
          style={[
            typography.bodySmall,
            styles.heroLabel,
            {
              color: labelColor,
              fontFamily: resolveFontFamily(heroLabel, "medium"),
            },
          ]}>
          {heroLabel}
        </Text>
      )}
      <Text
        style={[
          typography.h1,
          styles.heroValue,
          { color: textColor, marginBottom: spacing.md },
        ]}>
        {heroValue}
      </Text>
      {children}
    </>
  );

  if (gradientColors) {
    return (
      <View style={style}>
        <LinearGradient
          colors={gradientColors}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[
            styles.heroCard,
            {
              borderRadius: radius.lg,
              padding: spacing.lg,
              borderWidth: 1,
              borderColor: glass.borderHighlight,
            },
          ]}>
          {content}
        </LinearGradient>
      </View>
    );
  }

  if (variant === "transparent") {
    return (
      <View style={[styles.transparentHero, { paddingVertical: spacing.sm }, style]}>
        {content}
      </View>
    );
  }

  return (
    <View style={style}>
      <View
        style={[
          styles.heroCard,
          {
            backgroundColor: glass.contentSurface,
            borderRadius: radius.lg + 4,
            padding: spacing.lg,
            borderWidth: 1,
            borderColor: glass.contentBorder,
          },
        ]}>
        <LinearGradient
          pointerEvents="none"
          colors={[glass.gradientTop, glass.gradientBottom]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 0.6 }}
          style={StyleSheet.absoluteFill}
        />
        {content}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  heroCard: {
    paddingBottom: 20,
    overflow: "hidden",
  },
  transparentHero: {
    backgroundColor: "transparent",
  },
  heroLabel: {
    marginBottom: 4,
  },
  heroValue: {
    fontSize: 34,
    lineHeight: 40,
  },
});

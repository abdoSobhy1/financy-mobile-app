import React from "react";
import { View, Text, ActivityIndicator, StyleSheet } from "react-native";
import { useAppTheme } from "../theme/ThemeProvider";
import { BlurSurface } from "./BlurSurface";

interface LoadingOverlayProps {
  visible: boolean;
  message?: string;
}

export const LoadingOverlay: React.FC<LoadingOverlayProps> = ({
  visible,
  message = "Loading...",
}) => {
  const { colors, isDark, typography, radius, spacing } = useAppTheme();
  if (!visible) return null;

  return (
    <View style={[StyleSheet.absoluteFill, styles.overlay]}>
      <BlurSurface
        target="app"
        intensity={62}
        blurReductionFactor={2}
        overlayColor={isDark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.22)"}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <View
        style={[
          styles.container,
          {
            backgroundColor: colors.surface,
            borderRadius: radius.lg,
            padding: spacing.xl,
            borderColor: colors.outlineVariant,
          },
        ]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text
          style={[
            typography.bodyMedium,
            styles.message,
            { color: colors.onSurface, marginTop: spacing.md },
          ]}>
          {message}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    justifyContent: "center",
    alignItems: "center",
    zIndex: 1000,
  },
  container: {
    alignItems: "center",
    minWidth: 160,
    borderWidth: 1,
  },
  message: {
    textAlign: "center",
  },
});

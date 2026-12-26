import React from "react";
import { View, Text, ActivityIndicator, StyleSheet } from "react-native";
import { useAppTheme } from "../theme/ThemeProvider";
import { BlurSurface } from "./BlurSurface";

interface LoadingOverlayProps {
  visible: boolean;
  message?: string;
}

/**
 * Apple Liquid Glass HIG floating HUD overlay:
 * Clean dimmed scrim with a single centered Regular Liquid Glass HUD capsule
 * (no full-screen glass-on-glass stacking).
 */
export const LoadingOverlay: React.FC<LoadingOverlayProps> = ({
  visible,
  message = "Loading...",
}) => {
  const { colors, glass, glow, isDark, typography, spacing } = useAppTheme();
  if (!visible) return null;

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        styles.overlay,
        { backgroundColor: isDark ? "rgba(4, 6, 12, 0.42)" : "rgba(15, 23, 42, 0.22)" },
      ]}>
      <BlurSurface
        target="app"
        material="regular"
        sensorHighlight={true}
        specularHighlight={true}
        dynamicBackground={false}
        borderRadius={28}
        borderWidth={1}
        borderColor={glass.specularEdge}
        style={styles.hudCard}
        contentStyle={[styles.container, { paddingHorizontal: spacing.xl + 4, paddingVertical: spacing.xl }]}>
        <ActivityIndicator size="large" color={glow.accentVibrant} />
        <Text
          style={[
            typography.bodyMedium,
            styles.message,
            { color: colors.onBackground, marginTop: spacing.md },
          ]}>
          {message}
        </Text>
      </BlurSurface>
    </View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    justifyContent: "center",
    alignItems: "center",
    zIndex: 1000,
  },
  hudCard: {
    minWidth: 176,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.26,
    shadowRadius: 24,
  },
  container: {
    alignItems: "center",
  },
  message: {
    textAlign: "center",
    fontWeight: "600",
  },
});

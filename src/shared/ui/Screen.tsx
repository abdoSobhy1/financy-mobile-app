import React from "react";
import {
  View,
  ScrollView,
  StyleSheet,
  StatusBar,
  StyleProp,
  ViewStyle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { UI } from "../constants";
import { useAppTheme } from "../theme/ThemeProvider";
import { AmbientGlowBackground, type GlowVariant } from "./AmbientGlowBackground";

interface ScreenProps {
  children: React.ReactNode;
  scrollable?: boolean;
  /** Ambient accent glow intensity behind the screen (defaults to "subtle") */
  glowVariant?: GlowVariant;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  showsVerticalScrollIndicator?: boolean;
  keyboardShouldPersistTaps?: "always" | "never" | "handled";
}

const Screen: React.FC<ScreenProps> = ({
  children,
  scrollable = false,
  glowVariant = "subtle",
  style,
  contentContainerStyle,
  showsVerticalScrollIndicator = false,
  keyboardShouldPersistTaps = "handled",
}) => {
  const { colors, isDark } = useAppTheme();

  const content = scrollable ? (
    <ScrollView
      style={[styles.scrollView, style]}
      contentContainerStyle={[styles.scrollContent, contentContainerStyle]}
      showsVerticalScrollIndicator={showsVerticalScrollIndicator}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}>
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.container, style]}>{children}</View>
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <AmbientGlowBackground variant={glowVariant} />
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />
      <SafeAreaView style={styles.safeArea}>{content}</SafeAreaView>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },

  safeArea: {
    flex: 1,
  },

  container: {
    flex: 1,
  },

  scrollView: {
    flex: 1,
  },

  scrollContent: {
    flexGrow: 1,
    paddingBottom: UI.SPACING.LG,
  },
});

export default Screen;

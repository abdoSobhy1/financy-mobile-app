import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../theme/ThemeProvider";
import Button from "./Button";

interface EmptyStateProps {
  icon: string;
  title: string;
  message: string;
  action?: {
    text: string;
    onPress: () => void;
  };
}

export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, message, action }) => {
  const { colors, glass, typography, spacing, resolveFontFamily } = useAppTheme();

  return (
    <View style={[styles.container, { paddingHorizontal: spacing.xl, paddingVertical: spacing.xl }]}>
      <View
        style={[
          styles.iconContainer,
          {
            marginBottom: spacing.lg,
            backgroundColor: glass.contentSurfaceElevated,
            borderColor: glass.contentBorder,
          },
        ]}>
        <Ionicons name={icon as any} size={32} color={colors.onSurfaceVariant} />
      </View>
      <Text
        style={[
          typography.h3,
          styles.title,
          {
            color: colors.onSurface,
            marginBottom: spacing.sm,
            fontFamily: resolveFontFamily(title, "semibold"),
          },
        ]}>
        {title}
      </Text>
      <Text
        style={[
          typography.bodyMedium,
          styles.message,
          {
            color: colors.onSurfaceVariant,
            marginBottom: spacing.lg,
            fontFamily: resolveFontFamily(message, "regular"),
          },
        ]}>
        {message}
      </Text>
      {action && (
        <Button
          title={action.text}
          variant="primary"
          size="medium"
          onPress={action.onPress}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  iconContainer: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    textAlign: "center",
  },
  message: {
    textAlign: "center",
    maxWidth: 300,
  },
});

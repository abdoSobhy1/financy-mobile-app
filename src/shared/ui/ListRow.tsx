import React from "react";
import { View, Text, StyleSheet, ViewStyle } from "react-native";
import { useAppTheme } from "../theme/ThemeProvider";
import { AnimatedPressable } from "./AnimatedPressable";

interface ListRowProps {
  leading?: React.ReactNode;
  title: string;
  subtitle?: string;
  trailing?: React.ReactNode;
  onPress?: () => void;
  style?: ViewStyle;
}

export const ListRow: React.FC<ListRowProps> = ({
  leading,
  title,
  subtitle,
  trailing,
  onPress,
  style,
}) => {
  const { colors, typography, spacing, resolveFontFamily } = useAppTheme();

  const rowContent = (
    <>
      {leading && (
        <View style={[styles.leading, { marginRight: spacing.md }]}>
          {leading}
        </View>
      )}

      <View style={styles.content}>
        <Text
          style={[
            typography.bodyLarge,
            {
              color: colors.onSurface,
              fontFamily: resolveFontFamily(title, "medium"),
            },
          ]}
          numberOfLines={1}>
          {title}
        </Text>
        {subtitle && (
          <Text
            style={[
              typography.bodySmall,
              {
                color: colors.onSurfaceVariant,
                marginTop: 2,
                fontFamily: resolveFontFamily(subtitle, "regular"),
              },
            ]}
            numberOfLines={1}>
            {subtitle}
          </Text>
        )}
      </View>

      {trailing && (
        <View style={[styles.trailing, { marginLeft: spacing.md }]}>
          {trailing}
        </View>
      )}
    </>
  );

  const containerStyle = [
    styles.container,
    {
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.md,
      backgroundColor: "transparent",
    },
    style,
  ];

  if (onPress) {
    return (
      <AnimatedPressable
        scaleTo={0.98}
        haptic="tick"
        accessibilityRole="button"
        accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
        style={containerStyle}
        onPress={onPress}>
        {rowContent}
      </AnimatedPressable>
    );
  }

  return <View style={containerStyle}>{rowContent}</View>;
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
  },
  leading: {
    justifyContent: "center",
    alignItems: "center",
  },
  content: {
    flex: 1,
    justifyContent: "center",
  },
  trailing: {
    justifyContent: "center",
    alignItems: "flex-end",
  },
});

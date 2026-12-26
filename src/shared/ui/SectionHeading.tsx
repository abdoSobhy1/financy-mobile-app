import { StyleSheet, Text } from "react-native";
import { useAppTheme } from "../theme/ThemeProvider";

export function SectionHeading({ text }: { text: string }) {
  const { colors, typography, resolveFontFamily } = useAppTheme();
  return (
    <Text
      accessibilityRole="header"
      style={[
        typography.label,
        styles.label,
        {
          color: colors.onSurfaceVariant,
          fontFamily: resolveFontFamily(text, "semibold"),
        },
      ]}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  label: {
    fontSize: 13,
    letterSpacing: 0,
    marginBottom: 8,
    marginTop: 8,
    paddingHorizontal: 4,
  },
});

import type { ComponentProps, ReactNode } from "react";
import { View, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../theme/ThemeProvider";
import { ListRow } from "./ListRow";

interface ActionRowProps {
  icon: ComponentProps<typeof Ionicons>["name"];
  title: string;
  subtitle?: string;
  onPress?: () => void;
  rightElement?: ReactNode;
  destructive?: boolean;
}

export function ActionRow({ icon, title, subtitle, onPress, rightElement, destructive }: ActionRowProps) {
  const { colors, glass } = useAppTheme();
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      onPress={onPress}
      leading={
        <View
          style={[
            styles.icon,
            {
              backgroundColor: destructive ? glass.negativeBg : glass.surfaceElevated,
              borderColor: destructive ? "transparent" : glass.border,
              borderWidth: 1,
            },
          ]}>
          <Ionicons
            name={icon}
            size={16}
            color={destructive ? glass.negativeText : colors.primary}
          />
        </View>
      }
      trailing={rightElement || <Ionicons name="chevron-forward" size={16} color={colors.onSurfaceVariant} />}
    />
  );
}

const styles = StyleSheet.create({
  icon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
});

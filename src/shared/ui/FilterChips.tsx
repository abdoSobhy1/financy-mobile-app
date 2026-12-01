import React from "react";
import { ScrollView, TouchableOpacity, Text, StyleSheet, ViewStyle, View } from "react-native";
import { useAppTheme } from "../theme/ThemeProvider";

interface FilterChipsProps {
  options: string[];
  selected: string;
  onSelect: (option: string) => void;
  style?: ViewStyle;
  contentContainerStyle?: ViewStyle;
}

export const FilterChips: React.FC<FilterChipsProps> = ({
  options,
  selected,
  onSelect,
  style,
  contentContainerStyle,
}) => {
  const { colors, typography } = useAppTheme();

  return (
    <View style={[styles.wrapper, style]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scrollView}
        contentContainerStyle={[styles.contentContainer, contentContainerStyle]}
      >
        {options.map((f, index) => {
          const isSelected = selected === f;
          const isLast = index === options.length - 1;
          return (
            <TouchableOpacity
              key={f}
              onPress={() => onSelect(f)}
              activeOpacity={0.75}
              style={[
                styles.filterChip,
                isLast && styles.lastChip,
                {
                  borderColor: isSelected ? colors.primaryContainer : colors.outlineVariant,
                  backgroundColor: isSelected ? colors.primaryContainer : colors.surface,
                },
              ]}
            >
              <Text
                style={[
                  typography.bodyMedium,
                  {
                    color: isSelected ? colors.onPrimaryContainer : colors.onSurfaceVariant,
                    fontWeight: isSelected ? "700" : "500",
                    includeFontPadding: false,
                  },
                ]}
              >
                {f}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    flexGrow: 0,
    flexShrink: 0,
  },
  scrollView: {
    flexGrow: 0,
    flexShrink: 0,
  },
  contentContainer: {
    alignItems: "center",
    paddingVertical: 4,
  },
  filterChip: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 22,
    borderWidth: 1,
    marginRight: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  lastChip: {
    marginRight: 0,
  },
});

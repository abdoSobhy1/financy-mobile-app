import React from 'react';
import { View, Text, StyleSheet, ViewStyle, TextStyle } from 'react-native';
import { useAppTheme } from '../theme/ThemeProvider';

type ColorRole = 'primary' | 'secondary' | 'tertiary' | 'error' | 'success' | 'warning' | 'surfaceVariant';

interface BadgeProps {
  label: string;
  role?: ColorRole;
  size?: 'small' | 'medium' | 'large';
  style?: ViewStyle;
}

export const Badge: React.FC<BadgeProps> = ({ 
  label, 
  role = 'primary',
  size = 'small',
  style 
}) => {
  const { colors, glass, typography, fonts, radius, spacing } = useAppTheme();

  let bgColor = colors.primaryContainer;
  let textColor = colors.onPrimaryContainer;
  let borderColor = glass.contentBorder;

  switch (role) {
    case 'primary':
      bgColor = colors.primaryContainer;
      textColor = colors.onPrimaryContainer;
      break;
    case 'secondary':
      bgColor = glass.contentSurfaceElevated;
      textColor = colors.onSecondaryContainer;
      borderColor = glass.contentBorder;
      break;
    case 'error':
      bgColor = glass.negativeBg;
      textColor = glass.negativeText;
      borderColor = 'transparent';
      break;
    case 'success':
      bgColor = glass.positiveBg;
      textColor = glass.positiveText;
      borderColor = 'transparent';
      break;
    case 'warning':
      bgColor = 'rgba(245, 158, 11, 0.16)';
      textColor = '#F59E0B';
      borderColor = 'transparent';
      break;
    case 'surfaceVariant':
      bgColor = glass.contentSurfaceElevated;
      textColor = colors.onSurfaceVariant;
      borderColor = glass.contentBorder;
      break;
    default:
      bgColor = colors.primaryContainer;
      textColor = colors.onPrimaryContainer;
  }

  let textStyle: TextStyle = typography.bodySmall;
  let paddingHorizontal = spacing.sm + 2;
  let paddingVertical = 3;

  if (size === 'medium') {
    textStyle = typography.bodyMedium;
    paddingHorizontal = spacing.md;
    paddingVertical = spacing.xs;
  } else if (size === 'large') {
    textStyle = typography.bodyLarge;
    paddingHorizontal = spacing.lg;
    paddingVertical = spacing.sm;
  }

  return (
    <View 
      style={[
        styles.container, 
        { 
          backgroundColor: bgColor, 
          borderColor,
          borderWidth: borderColor === "transparent" ? 0 : 1,
          borderRadius: radius.pill,
          paddingHorizontal,
          paddingVertical,
        },
        style
      ]}
    >
      <Text style={[textStyle, { color: textColor, fontFamily: fonts.semibold }]}>
        {label}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignSelf: 'flex-start',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

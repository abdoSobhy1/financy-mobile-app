import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { useAppTheme } from "../theme/ThemeProvider";
import { IconChip } from "./IconChip";
import {
  APP_HEADER_AI_CHAT_CONFIG,
  APP_HEADER_SETTINGS_CONFIG,
  getHeaderAiAccess,
  resolveAppHeaderActions,
  subscribeHeaderAiAccess,
  triggerHeaderAiChatNavigation,
} from "./appHeaderActions";

export interface AppHeaderProps {
  title: string;
  subtitle?: string;
  leading?: React.ReactNode;
  showBack?: boolean;
  onBackPress?: () => void;
  showSettings?: boolean;
  showAiChat?: boolean;
  onAiChatPress?: () => void;
  rightAction?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  title,
  subtitle,
  leading,
  showBack = false,
  onBackPress,
  showSettings = true,
  showAiChat,
  onAiChatPress,
  rightAction,
  style,
}) => {
  const { colors, spacing, typography, resolveFontFamily } = useAppTheme();
  const navigation = useNavigation<any>();
  const isArabicTitle = /[\u0600-\u06FF]/.test(title);
  const [canUseAi, setCanUseAi] = useState<boolean>(() => getHeaderAiAccess());

  useEffect(() => {
    setCanUseAi(getHeaderAiAccess());
    return subscribeHeaderAiAccess(setCanUseAi);
  }, []);

  const actions = resolveAppHeaderActions({
    showSettings,
    showAiChat,
    canUseAi,
    hasCustomRightAction: Boolean(rightAction),
  });

  const handleBack = () => {
    if (onBackPress) {
      onBackPress();
    } else if (navigation.canGoBack()) {
      navigation.goBack();
    }
  };

  const handleAiChatPress = () => {
    try {
      triggerHeaderAiChatNavigation(navigation, onAiChatPress, { canUseAi });
    } catch (e) {
      console.warn("Could not navigate to AiChat:", e);
    }
  };

  const handleSettingsPress = () => {
    try {
      navigation.navigate(APP_HEADER_SETTINGS_CONFIG.routeName);
    } catch (e) {
      console.warn("Could not navigate to Settings:", e);
    }
  };

  return (
    <View style={[styles.container, { paddingHorizontal: spacing.lg }, style]}>
      <View style={styles.leftContainer}>
        {showBack && (
          <IconChip
            variant="glass"
            shape="circle"
            size={40}
            iconName="chevron-back"
            iconSize={20}
            accessibilityLabel="Go back"
            onPress={handleBack}
            style={styles.backButton}
          />
        )}
        {leading && <View style={styles.leadingWrap}>{leading}</View>}
        <View style={styles.titleContainer}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={[
              typography.h2,
              styles.title,
              {
                color: colors.onBackground,
                fontFamily: resolveFontFamily(title, "bold"),
                letterSpacing: isArabicTitle ? 0 : -0.3,
              },
            ]}>
            {title}
          </Text>
          {subtitle && (
            <Text
              numberOfLines={1}
              style={[
                typography.bodySmall,
                styles.subtitle,
                {
                  color: colors.onSurfaceVariant,
                  fontFamily: resolveFontFamily(subtitle, "regular"),
                },
              ]}>
              {subtitle}
            </Text>
          )}
        </View>
      </View>

      <View style={styles.rightContainer}>
        {actions.renderCustomRightAction ? (
          rightAction
        ) : (
          <>
            {actions.renderAiChatButton ? (
              <IconChip
                variant="glass"
                shape="circle"
                size={40}
                iconName={APP_HEADER_AI_CHAT_CONFIG.iconName}
                iconSize={19}
                accessibilityLabel={APP_HEADER_AI_CHAT_CONFIG.accessibilityLabel}
                haptic="key"
                onPress={handleAiChatPress}
              />
            ) : null}
            {actions.renderSettingsButton ? (
              <IconChip
                variant="glass"
                shape="circle"
                size={40}
                iconName={APP_HEADER_SETTINGS_CONFIG.iconName}
                iconSize={20}
                accessibilityLabel={APP_HEADER_SETTINGS_CONFIG.accessibilityLabel}
                onPress={handleSettingsPress}
              />
            ) : null}
          </>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 8,
    paddingBottom: 10,
  },
  leftContainer: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  backButton: {
    marginRight: 10,
  },
  leadingWrap: {
    marginRight: 10,
  },
  titleContainer: {
    flex: 1,
  },
  title: {
    fontSize: 24,
  },
  subtitle: {
    fontSize: 13,
    marginTop: 2,
  },
  rightContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});

export default AppHeader;

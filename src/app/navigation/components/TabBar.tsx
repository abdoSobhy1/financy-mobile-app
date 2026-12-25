import React, { useEffect } from "react";
import { View, Text, StyleSheet, Platform, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AnimatedPressable, BlurSurface } from "../../../shared/ui";
import { triggerHaptic } from "../../../shared/utils/haptics";

const TAB_CONFIG: Record<
  string,
  { active: string; inactive: string; label: string }
> = {
  Transactions: { active: "home", inactive: "home-outline", label: "Home" },
  Budgets: {
    active: "pie-chart",
    inactive: "pie-chart-outline",
    label: "Budgets",
  },
  Debts: { active: "card", inactive: "card-outline", label: "Debts" },
  Analysis: {
    active: "bar-chart",
    inactive: "bar-chart-outline",
    label: "Analytics",
  },
};

const ReanimatedPressable = Animated.createAnimatedComponent(Pressable);

interface TabItemButtonProps {
  isFocused: boolean;
  iconName: string;
  label: string;
  onPress: () => void;
}

const TabItemButton: React.FC<TabItemButtonProps> = ({
  isFocused,
  iconName,
  label,
  onPress,
}) => {
  const { colors, radius, fonts } = useAppTheme();
  const pillScale = useSharedValue(isFocused ? 1 : 0.85);
  const pillOpacity = useSharedValue(isFocused ? 1 : 0);

  useEffect(() => {
    const timing = { duration: 170, easing: Easing.out(Easing.cubic) };
    pillScale.value = withTiming(isFocused ? 1 : 0.85, timing);
    pillOpacity.value = withTiming(isFocused ? 1 : 0, timing);
  }, [isFocused, pillScale, pillOpacity]);

  const pillAnimStyle = useAnimatedStyle(() => ({
    opacity: pillOpacity.value,
    transform: [{ scaleX: pillScale.value }, { scaleY: pillScale.value }],
  }));

  return (
    <AnimatedPressable
      scaleTo={0.97}
      haptic="tick"
      onPress={onPress}
      style={styles.tabItem}>
      <View style={[styles.iconContainer, { borderRadius: radius.pill }]}>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: colors.primaryContainer,
              borderRadius: radius.pill,
            },
            pillAnimStyle,
          ]}
        />
        <Ionicons
          name={iconName as any}
          size={20}
          color={
            isFocused ? colors.onPrimaryContainer : colors.onSurfaceVariant
          }
        />
      </View>
      <Text
        style={[
          styles.tabLabel,
          {
            fontFamily: isFocused ? fonts.bold : fonts.medium,
            color: isFocused ? colors.onSurface : colors.onSurfaceVariant,
          },
        ]}
        numberOfLines={1}>
        {label}
      </Text>
    </AnimatedPressable>
  );
};

const CenterFabButton: React.FC<{ onPress: () => void }> = ({ onPress }) => {
  const { colors, radius } = useAppTheme();
  const scale = useSharedValue(1);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <ReanimatedPressable
      style={[
        styles.fabContainer,
        { backgroundColor: colors.primary, borderRadius: radius.pill },
        animStyle,
      ]}
      onPressIn={() => {
        scale.value = withTiming(0.94, {
          duration: 90,
          easing: Easing.out(Easing.quad),
        });
      }}
      onPressOut={() => {
        scale.value = withTiming(1, {
          duration: 150,
          easing: Easing.out(Easing.cubic),
        });
      }}
      onPress={() => {
        triggerHaptic("medium");
        onPress();
      }}>
      <Ionicons name="add" size={28} color={colors.onPrimary} />
    </ReanimatedPressable>
  );
};

export const TabBar = ({ state, descriptors, navigation, blurTarget }: any) => {
  const insets = useSafeAreaInsets();
  const { spacing, isDark } = useAppTheme();

  const focusedRoute = state.routes[state.index];
  const focusedDescriptor = descriptors[focusedRoute.key];
  const focusedOptions = focusedDescriptor.options;

  if (focusedOptions.tabBarStyle?.display === "none") return null;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.floatingBarOuter,
        { bottom: Math.max(insets.bottom, spacing.md) },
      ]}>
      <BlurSurface
        target={blurTarget}
        targetKey={focusedRoute.name}
        intensity={74}
        blurReductionFactor={2}
        borderRadius={34}
        borderWidth={1}
        borderColor={
          isDark ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.08)"
        }
        overlayColor={
          isDark ? "rgba(10, 14, 16, 0.32)" : "rgba(255, 255, 255, 0.24)"
        }
        style={styles.floatingBar}
        contentStyle={styles.tabItemsContainer}>
        {state.routes.map((route: any, index: number) => {
          const isFocused = state.index === index;
          const cfg = TAB_CONFIG[route.name] || {
            active: "ellipse",
            inactive: "ellipse-outline",
            label: route.name,
          };
          const iconName = isFocused ? cfg.active : cfg.inactive;

          const onPress = () => {
            const event = navigation.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!isFocused && !event.defaultPrevented) {
              navigation.navigate(route.name);
            }
          };

          const tabItem = (
            <TabItemButton
              key={route.key}
              isFocused={isFocused}
              iconName={iconName}
              label={cfg.label}
              onPress={onPress}
            />
          );

          if (index === 1) {
            return (
              <React.Fragment key={route.key + "_fragment"}>
                {tabItem}
                <CenterFabButton
                  key="fab"
                  onPress={() => {
                    const currentRoute = state.routes[state.index].name;
                    if (currentRoute === "Transactions") {
                      navigation.navigate("Transactions", {
                        screen: "AddTransaction",
                      });
                    } else if (currentRoute === "Budgets") {
                      navigation.navigate("Budgets", { screen: "BudgetForm" });
                    } else if (currentRoute === "Debts") {
                      navigation.navigate("Debts", { screen: "DebtForm" });
                    } else {
                      navigation.navigate("Transactions", {
                        screen: "AddTransaction",
                      });
                    }
                  }}
                />
              </React.Fragment>
            );
          }
          return tabItem;
        })}
      </BlurSurface>
    </View>
  );
};

const styles = StyleSheet.create({
  floatingBarOuter: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: -4 },
        shadowOpacity: 0.18,
        shadowRadius: 16,
      },
      android: {},
    }),
  },
  floatingBar: {
    width: "100%",
    maxWidth: 420,
  },
  tabItemsContainer: {
    flexDirection: "row",
    paddingVertical: 6,
    paddingHorizontal: 8,
    alignItems: "center",
  },
  tabItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 4,
    position: "relative",
  },
  iconContainer: {
    width: 52,
    height: 28,
    borderRadius: 14,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  tabLabel: {
    fontSize: 11,
    marginTop: 3,
    letterSpacing: 0.1,
  },
  fabContainer: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 6,
  },
});

import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AnimatedPressable, BlurSurface, FloatingActionButton } from "../../../shared/ui";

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

const DOCK_HEIGHT = 62;
const DOCK_PADDING = 5;
const PILL_HEIGHT = DOCK_HEIGHT - DOCK_PADDING * 2;

const SPRING_CONFIG = {
  damping: 22,
  stiffness: 240,
  mass: 0.85,
};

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
  const { colors, glow, fonts } = useAppTheme();

  const activeColor = glow.accentVibrant;
  const inactiveColor = colors.onSurfaceVariant;

  return (
    <AnimatedPressable
      scaleTo={0.95}
      haptic="tick"
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected: isFocused }}
      onPress={onPress}
      style={styles.tabItem}>
      <Ionicons
        name={iconName as any}
        size={20}
        color={isFocused ? activeColor : inactiveColor}
      />
      <Text
        numberOfLines={1}
        style={[
          styles.tabLabel,
          {
            color: isFocused ? activeColor : inactiveColor,
            fontFamily: isFocused ? fonts.semibold : fonts.medium,
          },
        ]}>
        {label}
      </Text>
    </AnimatedPressable>
  );
};

export const TabBar = ({ state, descriptors, navigation, blurTarget }: any) => {
  const insets = useSafeAreaInsets();
  const { spacing, glass, isDark } = useAppTheme();
  const reduceMotion = useReducedMotion();
  const [trackWidth, setTrackWidth] = useState(0);

  const focusedRoute = state.routes[state.index];
  const focusedDescriptor = descriptors[focusedRoute.key];
  const focusedOptions = focusedDescriptor.options;

  const routeCount = Math.max(1, state.routes.length);
  const innerWidth = Math.max(0, trackWidth - DOCK_PADDING * 2);
  const slotWidth = innerWidth / routeCount;
  const indicatorX = useSharedValue(0);

  useEffect(() => {
    if (slotWidth <= 0) return;
    const targetX = state.index * slotWidth;
    if (reduceMotion) {
      indicatorX.value = targetX;
    } else {
      indicatorX.value = withSpring(targetX, SPRING_CONFIG);
    }
  }, [state.index, slotWidth, reduceMotion, indicatorX]);

  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: indicatorX.value }],
  }));

  if (focusedOptions.tabBarStyle?.display === "none") return null;

  const currentRoute = focusedRoute.name;
  const fabLabel =
    currentRoute === "Budgets"
      ? "Add budget"
      : currentRoute === "Debts"
        ? "Add debt"
        : "Add transaction";

  const handleFabPress = () => {
    if (currentRoute === "Budgets") {
      navigation.navigate("Budgets", { screen: "BudgetForm" });
    } else if (currentRoute === "Debts") {
      navigation.navigate("Debts", { screen: "DebtForm" });
    } else {
      navigation.navigate("Transactions", { screen: "AddTransaction" });
    }
  };

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.floatingBarOuter,
        { bottom: Math.max(insets.bottom, spacing.md) },
      ]}>
      <View style={styles.splitRow} pointerEvents="box-none">
        {/* Floating Regular Liquid Glass navigation capsule (Apple HIG) */}
        <BlurSurface
          target={blurTarget}
          targetKey={focusedRoute.name}
          material="regular"
          borderRadius={999}
          borderWidth={1}
          borderColor={glass.specularEdge}
          sensorHighlight={false}
          dynamicBackground={true}
          dispersionStrength={0}
          specularHighlight={true}
          style={styles.dockCapsule}
          contentStyle={styles.tabItemsContainer}>
          <View
            style={styles.tabTrack}
            onLayout={(e) => {
              const w = e.nativeEvent.layout.width;
              if (w > 0 && Math.abs(w - trackWidth) > 0.5) {
                setTrackWidth(w);
              }
            }}>
            {/* Concentric sliding glass selection pill */}
            {slotWidth > 0 ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.activePill,
                  {
                    width: slotWidth,
                    backgroundColor: glass.selectionPill,
                    borderColor: glass.selectionPillBorder,
                  },
                  !isDark && styles.activePillLightShadow,
                  indicatorStyle,
                ]}>
                <LinearGradient
                  pointerEvents="none"
                  colors={[
                    isDark ? "rgba(255, 255, 255, 0.16)" : "rgba(255, 255, 255, 0.85)",
                    "rgba(255, 255, 255, 0.0)",
                  ]}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 0.7 }}
                  style={StyleSheet.absoluteFill}
                />
              </Animated.View>
            ) : null}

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

              return (
                <TabItemButton
                  key={route.key}
                  isFocused={isFocused}
                  iconName={iconName}
                  label={cfg.label}
                  onPress={onPress}
                />
              );
            })}
          </View>
        </BlurSurface>

        {/* Detached prominent tinted circular Liquid Glass action button */}
        <FloatingActionButton
          icon="add"
          size={28}
          accessibilityLabel={fabLabel}
          onPress={handleFabPress}
          backdropTarget={blurTarget}
          targetKey={focusedRoute.name}
          dynamicBackground={true}
          style={styles.detachedFab}
        />
      </View>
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
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.22,
        shadowRadius: 20,
      },
      android: {},
    }),
  },
  splitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    width: "100%",
    maxWidth: 420,
  },
  dockCapsule: {
    flex: 1,
    height: DOCK_HEIGHT,
    justifyContent: "center",
  },
  tabItemsContainer: {
    height: DOCK_HEIGHT,
    width: "100%",
  },
  tabTrack: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: DOCK_PADDING,
    position: "relative",
  },
  activePill: {
    position: "absolute",
    left: DOCK_PADDING,
    top: DOCK_PADDING,
    height: PILL_HEIGHT,
    borderRadius: 999,
    borderWidth: 1,
    overflow: "hidden",
  },
  activePillLightShadow: Platform.select({
    ios: {
      shadowColor: "#0F172A",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.08,
      shadowRadius: 6,
    },
    android: {
      elevation: 0,
    },
    default: {},
  }) as any,
  tabItem: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    zIndex: 1,
  },
  tabLabel: {
    fontSize: 10.5,
    lineHeight: 13,
    letterSpacing: 0.1,
    includeFontPadding: false,
  },
  detachedFab: {
    width: DOCK_HEIGHT,
    height: DOCK_HEIGHT,
  },
});

import React, { useEffect, useState } from "react";
import { ScrollView, Text, StyleSheet, StyleProp, ViewStyle, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useAppTheme } from "../theme/ThemeProvider";
import { getContrastText } from "../utils/colors";
import { AnimatedPressable } from "./AnimatedPressable";
import { getNativeLiquidGlass, useReduceTransparency } from "./BlurSurface";

export interface GlassChipProps {
  label: string;
  selected?: boolean;
  onPress: () => void;
  /** Optional leading Ionicon name */
  icon?: keyof typeof Ionicons.glyphMap | string;
  /** Optional custom accent fill hex when selected (defaults to Material 3 glow.accentVibrant) */
  selectedColor?: string;
  /** Optional secondary gradient stop when selected */
  selectedColorEnd?: string;
  /** Optional icon color when unselected */
  iconColor?: string;
  /** Optional icon badge tint when unselected */
  iconBgColor?: string;
  /** Optional trailing Ionicon (e.g. lock for secret wallets) */
  trailingIcon?: keyof typeof Ionicons.glyphMap;
  trailingIconColor?: string;
  /** Optional explicit border color override (e.g. error/secret ring) */
  borderColor?: string;
  /** Dashed outline for "+ New" action chips */
  dashed?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

const SEGMENT_PADDING = 4;
const SEGMENT_SPRING = {
  damping: 22,
  stiffness: 250,
  mass: 0.82,
};

/**
 * Unified Apple Liquid Glass HIG control chip:
 * - Uses Regular Liquid Glass for crisp legibility in both dark & light themes
 * - Unselected stays neutral frosted glass (restraining color saturation)
 * - Selected adopts a clean semantic/accent tinted glass coat with top specular sheen
 * - Respects Reduce Transparency accessibility preferences
 */
export const GlassChip: React.FC<GlassChipProps> = React.memo(
  ({
    label,
    selected = false,
    onPress,
    icon,
    selectedColor,
    selectedColorEnd,
    iconColor,
    iconBgColor,
    trailingIcon,
    trailingIconColor,
    borderColor: borderColorOverride,
    dashed = false,
    style,
    accessibilityLabel,
  }) => {
    const { colors, glass, glow, isDark, typography, fonts } = useAppTheme();
    const reduceTransparency = useReduceTransparency();
    const NativeLiquidGlass = getNativeLiquidGlass();

    const activeHex = selectedColor || glow.accentVibrant;
    const activeEndHex = selectedColorEnd || (selectedColor ? selectedColor : glow.accentVibrantEnd);
    const activeTextColor = selectedColor ? getContrastText(selectedColor) : glow.onAccentVibrant;

    const fillColors: [string, string] = selected
      ? reduceTransparency
        ? [activeHex, activeEndHex]
        : [`${activeHex}D8`, `${activeEndHex}BE`]
      : reduceTransparency
        ? [glass.regularVeilOpaque, glass.regularVeilOpaque]
        : NativeLiquidGlass
          ? isDark
            ? ["rgba(255, 255, 255, 0.10)", "rgba(255, 255, 255, 0.04)"]
            : ["rgba(255, 255, 255, 0.66)", "rgba(255, 255, 255, 0.42)"]
          : [glass.surfaceElevated, glass.surface];

    const resolvedBorderColor =
      borderColorOverride ??
      (selected
        ? isDark
          ? "rgba(255, 255, 255, 0.42)"
          : "rgba(255, 255, 255, 0.78)"
        : glass.specularEdge);

    const textColor = selected
      ? activeTextColor
      : dashed
        ? glow.accentVibrant
        : colors.onBackground;

    const resolvedIconColor = selected
      ? activeTextColor
      : iconColor || glow.accentVibrant;

    return (
      <AnimatedPressable
        scaleTo={0.96}
        haptic="tick"
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel || label}
        accessibilityState={{ selected }}
        hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
        onPress={onPress}
        style={[
          styles.filterChip,
          {
            overflow: "hidden",
            backgroundColor: "transparent",
            borderColor: resolvedBorderColor,
            borderWidth: selected ? 1.25 : 1,
            borderStyle: dashed ? "dashed" : "solid",
          },
          style,
        ]}>
        {!reduceTransparency && NativeLiquidGlass ? (
          <NativeLiquidGlass
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            cornerRadius={999}
            bevelWidth={16}
            refractionHeight={13}
            dispersionStrength={0.15}
            blurAmount={0.135}
            saturation={138}
            sensorHighlight={false}
            adaptiveTint={false}
            dynamicBackground={false}
            overLight={!isDark}
            material="regular"
            backdropNativeId="financy_screen_backdrop"
          />
        ) : null}
        <LinearGradient
          pointerEvents="none"
          colors={fillColors}
          start={{ x: 0.08, y: 0 }}
          end={{ x: 0.92, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        {!reduceTransparency ? (
          <LinearGradient
            pointerEvents="none"
            colors={[
              selected
                ? "rgba(255, 255, 255, 0.30)"
                : isDark
                  ? "rgba(255, 255, 255, 0.14)"
                  : "rgba(255, 255, 255, 0.55)",
              "rgba(255, 255, 255, 0.0)",
            ]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 0.52 }}
            style={StyleSheet.absoluteFill}
          />
        ) : null}

        <View style={styles.chipInner}>
          {icon ? (
            dashed ? (
              <Ionicons
                name={icon as any}
                size={17}
                color={resolvedIconColor}
                style={{ marginRight: 6 }}
              />
            ) : (
              <View
                style={[
                  styles.chipIconBadge,
                  {
                    backgroundColor: selected
                      ? "rgba(255, 255, 255, 0.22)"
                      : iconBgColor || glass.inset,
                  },
                ]}>
                <Ionicons name={icon as any} size={14} color={resolvedIconColor} />
              </View>
            )
          ) : null}
          <Text
            style={[
              typography.bodyMedium,
              {
                color: textColor,
                fontFamily: selected || dashed ? fonts.bold : fonts.medium,
                includeFontPadding: false,
              },
            ]}
            numberOfLines={1}>
            {label}
          </Text>
          {trailingIcon ? (
            <Ionicons
              name={trailingIcon}
              size={12}
              color={selected ? activeTextColor : trailingIconColor || colors.onSurfaceVariant}
              style={{ marginLeft: 5 }}
            />
          ) : null}
        </View>
      </AnimatedPressable>
    );
  },
);

GlassChip.displayName = "GlassChip";

interface FilterChipsProps {
  options: string[];
  selected: string;
  onSelect: (option: string) => void;
  /** "chips" = horizontal scrollable glass pills; "segmented" = concentric sliding Liquid Glass segmented control */
  variant?: "chips" | "segmented";
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

/**
 * Apple Liquid Glass HIG Segmented Control:
 * Capsule-in-capsule concentricity with a neutral elevated sliding glass thumb
 * (restraining color saturation so primary CTAs stand out cleanly).
 */
const SegmentedLiquidControl: React.FC<{
  options: string[];
  selected: string;
  onSelect: (option: string) => void;
  style?: StyleProp<ViewStyle>;
}> = ({ options, selected, onSelect, style }) => {
  const { colors, glass, isDark, typography, fonts, radius } = useAppTheme();
  const reduceTransparency = useReduceTransparency();
  const reduceMotion = useReducedMotion();
  const NativeLiquidGlass = getNativeLiquidGlass();
  const [trackWidth, setTrackWidth] = useState(0);

  const selectedIndex = Math.max(0, options.indexOf(selected));
  const innerWidth = Math.max(0, trackWidth - SEGMENT_PADDING * 2);
  const slotWidth = options.length > 0 ? innerWidth / options.length : 0;
  const thumbX = useSharedValue(0);

  useEffect(() => {
    if (slotWidth <= 0) return;
    const targetX = selectedIndex * slotWidth;
    if (reduceMotion) {
      thumbX.value = targetX;
    } else {
      thumbX.value = withSpring(targetX, SEGMENT_SPRING);
    }
  }, [selectedIndex, slotWidth, reduceMotion, thumbX]);

  const thumbAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: thumbX.value }],
  }));

  const trackVeil: [string, string] = reduceTransparency
    ? [glass.regularVeilOpaque, glass.regularVeilOpaque]
    : NativeLiquidGlass
      ? isDark
        ? ["rgba(255, 255, 255, 0.08)", "rgba(255, 255, 255, 0.03)"]
        : ["rgba(15, 23, 42, 0.04)", "rgba(15, 23, 42, 0.02)"]
      : [glass.inset, glass.inset];

  return (
    <View
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && Math.abs(w - trackWidth) > 0.5) {
          setTrackWidth(w);
        }
      }}
      style={[
        styles.segmentedTrack,
        {
          backgroundColor: "transparent",
          borderColor: isDark ? glass.specularEdge : glass.contentBorder,
          borderRadius: radius.pill,
          overflow: "hidden",
        },
        style,
      ]}>
      {!reduceTransparency && NativeLiquidGlass ? (
        <NativeLiquidGlass
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          cornerRadius={radius.pill}
          bevelWidth={18}
          refractionHeight={14}
          dispersionStrength={0.15}
          blurAmount={0.135}
          saturation={138}
          sensorHighlight={false}
          adaptiveTint={false}
          dynamicBackground={false}
          overLight={!isDark}
          material="regular"
          backdropNativeId="financy_screen_backdrop"
        />
      ) : null}
      <LinearGradient
        pointerEvents="none"
        colors={trackVeil}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.4, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {/* Sliding concentric neutral glass thumb */}
      {slotWidth > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.segmentedThumb,
            {
              width: slotWidth,
              backgroundColor: glass.selectionPill,
              borderColor: glass.selectionPillBorder,
              borderRadius: radius.pill,
            },
            !isDark && styles.segmentedThumbLightShadow,
            thumbAnimStyle,
          ]}>
          {!reduceTransparency ? (
            <LinearGradient
              pointerEvents="none"
              colors={[
                isDark ? "rgba(255, 255, 255, 0.20)" : "rgba(255, 255, 255, 0.90)",
                "rgba(255, 255, 255, 0.0)",
              ]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 0.65 }}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
        </Animated.View>
      ) : null}

      {options.map((f) => {
        const isSelected = selected === f;
        return (
          <AnimatedPressable
            key={f}
            scaleTo={0.97}
            haptic="tick"
            accessibilityRole="button"
            accessibilityLabel={f}
            accessibilityState={{ selected: isSelected }}
            onPress={() => onSelect(f)}
            style={styles.segmentedItem}>
            <Text
              style={[
                typography.bodyMedium,
                {
                  color: isSelected ? colors.onBackground : colors.onSurfaceVariant,
                  fontFamily: isSelected ? fonts.bold : fonts.medium,
                  includeFontPadding: false,
                },
              ]}
              numberOfLines={1}>
              {f}
            </Text>
          </AnimatedPressable>
        );
      })}
    </View>
  );
};

export const FilterChips: React.FC<FilterChipsProps> = ({
  options,
  selected,
  onSelect,
  variant = "chips",
  style,
  contentContainerStyle,
}) => {
  if (variant === "segmented") {
    return (
      <SegmentedLiquidControl
        options={options}
        selected={selected}
        onSelect={onSelect}
        style={style}
      />
    );
  }

  return (
    <View style={[styles.wrapper, style]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scrollView}
        contentContainerStyle={[styles.contentContainer, contentContainerStyle]}>
        {options.map((f, index) => {
          const isSelected = selected === f;
          const isLast = index === options.length - 1;
          return (
            <GlassChip
              key={f}
              label={f}
              selected={isSelected}
              onPress={() => onSelect(f)}
              style={!isLast ? styles.chipSpacing : undefined}
            />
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
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  chipSpacing: {
    marginRight: 10,
  },
  chipInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  chipIconBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 7,
  },
  segmentedTrack: {
    flexDirection: "row",
    alignItems: "center",
    padding: SEGMENT_PADDING,
    borderWidth: 1,
    position: "relative",
    minHeight: 44,
  },
  segmentedThumb: {
    position: "absolute",
    left: SEGMENT_PADDING,
    top: SEGMENT_PADDING,
    bottom: SEGMENT_PADDING,
    borderWidth: 1,
    overflow: "hidden",
  },
  segmentedThumbLightShadow: {
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 5,
    elevation: 2,
  },
  segmentedItem: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    zIndex: 1,
  },
});

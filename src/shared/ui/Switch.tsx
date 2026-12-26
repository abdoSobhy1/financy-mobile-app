import React, { useEffect } from "react";
import { Pressable, StyleSheet, SwitchProps } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Animated, {
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useAppTheme } from "../theme/ThemeProvider";
import { triggerHaptic } from "../utils/haptics";

export interface AppSwitchProps extends Omit<SwitchProps, "trackColor" | "thumbColor"> {
  trackColor?: { false?: string; true?: string };
  thumbColor?: string;
}

const TRACK_W = 52;
const TRACK_H = 31;
const TRACK_PAD = 2;
const THUMB_SIZE = TRACK_H - TRACK_PAD * 2;
const THUMB_TRAVEL = TRACK_W - THUMB_SIZE - TRACK_PAD * 2;

const SPRING_CFG = {
  damping: 20,
  stiffness: 260,
  mass: 0.75,
};

/**
 * Apple Liquid Glass HIG Toggle:
 * Concentric capsule track with a tactile luminous thumb that subtly expands
 * into a fluid lens pill while pressed and glides smoothly on state change.
 */
export const Switch: React.FC<AppSwitchProps> = ({
  value = false,
  onValueChange,
  trackColor,
  thumbColor,
  disabled = false,
  style,
  accessibilityLabel,
}) => {
  const { glass, glow, isDark } = useAppTheme();
  const reduceMotion = useReducedMotion();

  const progress = useSharedValue(value ? 1 : 0);
  const pressed = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion) {
      progress.value = value ? 1 : 0;
    } else {
      progress.value = withSpring(value ? 1 : 0, SPRING_CFG);
    }
  }, [value, reduceMotion, progress]);

  const offTrack =
    trackColor?.false ||
    (isDark ? "rgba(255, 255, 255, 0.16)" : "rgba(15, 23, 42, 0.14)");
  const onTrack = trackColor?.true || glow.accentVibrant;
  const resolvedThumbColor = thumbColor || "#FFFFFF";

  const trackAnimStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.value, [0, 1], [offTrack, onTrack]),
  }));

  const thumbAnimStyle = useAnimatedStyle(() => {
    const stretch = interpolate(pressed.value, [0, 1], [0, 5]);
    const xBase = interpolate(progress.value, [0, 1], [0, THUMB_TRAVEL]);
    const xAdjusted = progress.value > 0.5 ? Math.max(0, xBase - stretch) : xBase;
    return {
      width: THUMB_SIZE + stretch,
      transform: [{ translateX: xAdjusted }],
    };
  });

  const handleToggle = () => {
    if (disabled) return;
    triggerHaptic("tick");
    onValueChange?.(!value);
  };

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: Boolean(value), disabled: Boolean(disabled) }}
      disabled={disabled}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      onPressIn={() => {
        if (!reduceMotion && !disabled) {
          pressed.value = withTiming(1, { duration: 90 });
        }
      }}
      onPressOut={() => {
        if (!reduceMotion) {
          pressed.value = withTiming(0, { duration: 140 });
        }
      }}
      onPress={handleToggle}
      style={[styles.hitWrapper, disabled && styles.disabled, style as any]}>
      <Animated.View
        style={[
          styles.track,
          {
            borderColor: value
              ? isDark
                ? "rgba(255, 255, 255, 0.28)"
                : "rgba(255, 255, 255, 0.55)"
              : glass.specularEdge,
          },
          trackAnimStyle,
        ]}>
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(255, 255, 255, 0.20)", "rgba(255, 255, 255, 0.0)"]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 0.6 }}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View
          style={[
            styles.thumb,
            { backgroundColor: resolvedThumbColor },
            thumbAnimStyle,
          ]}>
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(255, 255, 255, 0.95)", "rgba(255, 255, 255, 0.65)"]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  hitWrapper: {
    alignSelf: "center",
  },
  disabled: {
    opacity: 0.48,
  },
  track: {
    width: TRACK_W,
    height: TRACK_H,
    borderRadius: 999,
    padding: TRACK_PAD,
    justifyContent: "center",
    borderWidth: 1,
    overflow: "hidden",
  },
  thumb: {
    height: THUMB_SIZE,
    borderRadius: 999,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.22,
    shadowRadius: 4,
    elevation: 3,
  },
});

export default Switch;

import React from "react";
import { Pressable, PressableProps, StyleProp, ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { HapticStyle, triggerHaptic } from "../utils/haptics";

const ReanimatedPressable = Animated.createAnimatedComponent(Pressable);

export interface AnimatedPressableProps extends Omit<PressableProps, "style"> {
  style?: StyleProp<ViewStyle>;
  /** Scale value while pressed (default 0.98) */
  scaleTo?: number;
  /** Optional native haptic style fired on press */
  haptic?: HapticStyle | "none";
  children?: React.ReactNode;
}

const PRESS_IN_CONFIG = {
  duration: 90,
  easing: Easing.out(Easing.quad),
};

const PRESS_OUT_CONFIG = {
  duration: 140,
  easing: Easing.out(Easing.cubic),
};

/**
 * Reusable crisp tactile pressable with native Android hardware haptics.
 * Uses smooth critically-damped timing (no bounce) on a single Animated Pressable node.
 */
export const AnimatedPressable: React.FC<AnimatedPressableProps> = ({
  style,
  scaleTo = 0.98,
  haptic = "tick",
  onPressIn,
  onPressOut,
  onPress,
  disabled,
  children,
  ...rest
}) => {
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);

  // Keep press scale subtle across all callers (clamp any overly deep scaleTo)
  const clampedScale = Math.max(scaleTo, 0.96);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: opacity.value,
  }));

  return (
    <ReanimatedPressable
      disabled={disabled}
      style={[style, animatedStyle]}
      onPressIn={(e) => {
        scale.value = withTiming(clampedScale, PRESS_IN_CONFIG);
        opacity.value = withTiming(0.88, PRESS_IN_CONFIG);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        scale.value = withTiming(1, PRESS_OUT_CONFIG);
        opacity.value = withTiming(1, PRESS_OUT_CONFIG);
        onPressOut?.(e);
      }}
      onPress={(e) => {
        if (haptic !== "none") {
          triggerHaptic(haptic);
        }
        onPress?.(e);
      }}
      {...rest}>
      {children}
    </ReanimatedPressable>
  );
};

import { NativeModules, Platform, Vibration } from "react-native";

export type HapticStyle = "key" | "tick" | "medium" | "confirm";

const { HapticsModule } = NativeModules;

/**
 * Triggers crisp native hardware haptic feedback on Android (LRA via
 * HapticFeedbackConstants / predefined VibrationEffect) with safe fallback.
 */
export function triggerHaptic(style: HapticStyle = "key"): void {
  try {
    if (Platform.OS === "android" && typeof HapticsModule?.trigger === "function") {
      HapticsModule.trigger(style);
      return;
    }
    if (Platform.OS === "android" && typeof Vibration?.vibrate === "function") {
      const duration = style === "tick" ? 8 : style === "key" ? 10 : 15;
      Vibration.vibrate(duration);
    }
  } catch {
    // Non-fatal on unsupported environments / unit tests
  }
}

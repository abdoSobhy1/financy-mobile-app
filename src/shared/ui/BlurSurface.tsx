import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { StyleProp, StyleSheet, View, ViewStyle } from "react-native";
import { BlurTargetView, BlurView } from "expo-blur";
import { useAppTheme } from "../theme/ThemeProvider";

interface AppBlurContextValue {
  appTargetRef: React.RefObject<View | null>;
  readyTick: number;
}

const AppBlurContext = createContext<AppBlurContextValue | null>(null);

export function useAppBlurTarget() {
  return useContext(AppBlurContext);
}

/**
 * Wraps the main app tree in a root BlurTargetView and renders sibling overlays
 * (Alerts, Toasts, Loading) outside it so they blur the live app screen at 60fps
 * on Android 12+ without recursion.
 */
export const AppBlurProvider: React.FC<{
  children: React.ReactNode;
  overlays?: React.ReactNode;
}> = ({ children, overlays }) => {
  const { colors } = useAppTheme();
  const appTargetRef = useRef<View | null>(null);
  const [readyTick, setReadyTick] = useState(0);

  useEffect(() => {
    const raf = requestAnimationFrame(() => setReadyTick(1));
    const timer = setTimeout(() => setReadyTick(2), 100);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, []);

  return (
    <AppBlurContext.Provider value={{ appTargetRef, readyTick }}>
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <BlurTargetView
          ref={appTargetRef}
          style={[styles.root, { backgroundColor: colors.background }]}>
          {children}
        </BlurTargetView>
        {overlays}
      </View>
    </AppBlurContext.Provider>
  );
};

export interface BlurSurfaceProps {
  children?: React.ReactNode;
  /** Target BlurTargetView ref, or "app" to blur the entire live app screen */
  target?: "app" | React.RefObject<View | null>;
  /** Key that triggers clean re-binding (e.g., active tab name) */
  targetKey?: string;
  /** Blur intensity (1–100). Defaults to 68 */
  intensity?: number;
  /** Android blur reduction factor (lower = stronger, creamier blur). Defaults to 2 */
  blurReductionFactor?: number;
  /** Corner radius */
  borderRadius?: number;
  /** Translucent tint veil over the live blur */
  overlayColor?: string;
  /** Optional subtle border */
  borderColor?: string;
  borderWidth?: number;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  pointerEvents?: "box-none" | "none" | "box-only" | "auto";
}

/**
 * Reusable live hardware blur surface (Android Dimezis RenderEffect + iOS UIVisualEffectView).
 * Includes a two-frame mount/intensity settle to guarantee ExpoBlurView enables blur reliably on Android.
 */
export const BlurSurface: React.FC<BlurSurfaceProps> = ({
  children,
  target = "app",
  targetKey = "default",
  intensity = 68,
  blurReductionFactor = 2,
  borderRadius = 0,
  overlayColor,
  borderColor,
  borderWidth = 0,
  style,
  contentStyle,
  pointerEvents,
}) => {
  const { isDark } = useAppTheme();
  const appBlurCtx = useAppBlurTarget();
  const [phase, setPhase] = useState<0 | 1 | 2>(0);

  const resolvedRef: React.RefObject<View | null> | undefined =
    target === "app" ? appBlurCtx?.appTargetRef : target;

  useEffect(() => {
    setPhase(0);
    let raf2: number | null = null;
    const raf1 = requestAnimationFrame(() => {
      setPhase(1);
      raf2 = requestAnimationFrame(() => setPhase(2));
    });
    const safety = setTimeout(() => setPhase(2), 90);
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
      clearTimeout(safety);
    };
  }, [targetKey, appBlurCtx?.readyTick, resolvedRef]);

  const effectiveIntensity =
    phase >= 2 ? intensity : Math.max(4, intensity - 2);
  const resolvedOverlay =
    overlayColor ??
    (isDark ? "rgba(8, 12, 14, 0.30)" : "rgba(255, 255, 255, 0.24)");

  return (
    <View
      pointerEvents={pointerEvents}
      style={[
        styles.container,
        {
          borderRadius,
          borderColor,
          borderWidth,
        },
        style,
      ]}>
      {phase >= 1 && resolvedRef && (
        <BlurView
          key={`${targetKey}_${appBlurCtx?.readyTick ?? 0}`}
          blurTarget={resolvedRef}
          blurMethod="dimezisBlurView"
          blurReductionFactor={blurReductionFactor}
          intensity={effectiveIntensity}
          tint={isDark ? "systemUltraThinMaterialDark" : "default"}
          style={StyleSheet.absoluteFill}
        />
      )}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: resolvedOverlay }]}
      />
      <View style={contentStyle}>{children}</View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  container: {
    overflow: "hidden",
    position: "relative",
  },
});

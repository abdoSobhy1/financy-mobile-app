import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  Platform,
  requireNativeComponent,
  StyleProp,
  StyleSheet,
  UIManager,
  View,
  ViewStyle,
} from "react-native";
import { BlurTargetView, BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { useAppTheme } from "../theme/ThemeProvider";

interface NativeLiquidGlassProps {
  style?: StyleProp<ViewStyle>;
  pointerEvents?: "none" | "auto" | "box-none" | "box-only";
  cornerRadius?: number;
  bevelWidth?: number;
  refractionHeight?: number;
  dispersionStrength?: number;
  blurAmount?: number;
  saturation?: number;
  glassTint?: string;
  sensorHighlight?: boolean;
  adaptiveTint?: boolean;
  dynamicBackground?: boolean;
  overLight?: boolean;
  material?: "regular" | "clear";
  backdropNativeId?: string;
  backdropViewTag?: number;
}

let CachedNativeLiquidGlass: React.ComponentType<NativeLiquidGlassProps> | null | undefined;

/**
 * Returns the native Android AGSL `FinancyLiquidGlassView` when registered.
 * Reserved exclusively for floating navigation chrome (TabBar, FAB, Toast,
 * CustomAlert, AiChat composer) — never for high-frequency inline controls.
 */
export function getNativeLiquidGlass(): React.ComponentType<NativeLiquidGlassProps> | null {
  if (CachedNativeLiquidGlass !== undefined) return CachedNativeLiquidGlass;
  if (Platform.OS !== "android") {
    CachedNativeLiquidGlass = null;
    return null;
  }
  try {
    const hasManager =
      typeof UIManager?.getViewManagerConfig === "function" &&
      Boolean(UIManager.getViewManagerConfig("FinancyLiquidGlassView"));
    CachedNativeLiquidGlass = hasManager
      ? requireNativeComponent<NativeLiquidGlassProps>("FinancyLiquidGlassView")
      : null;
  } catch {
    CachedNativeLiquidGlass = null;
  }
  return CachedNativeLiquidGlass;
}

interface AppBlurContextValue {
  appTargetRef: React.RefObject<View | null>;
  readyTick: number;
}

const AppBlurContext = createContext<AppBlurContextValue | null>(null);

export function useAppBlurTarget() {
  return useContext(AppBlurContext);
}

// Single shared Reduce Transparency subscription so buttons/chips/surfaces never
// spawn redundant native bridge queries or event listeners per mounted instance.
let cachedReduceTransparency = false;
let reduceTransparencyInitialized = false;
const reduceTransparencyListeners = new Set<(enabled: boolean) => void>();

function ensureReduceTransparencySubscription() {
  if (reduceTransparencyInitialized) return;
  reduceTransparencyInitialized = true;

  const notifyAll = (enabled: boolean) => {
    const next = Boolean(enabled);
    if (next === cachedReduceTransparency) return;
    cachedReduceTransparency = next;
    reduceTransparencyListeners.forEach((listener) => listener(next));
  };

  const query = (AccessibilityInfo as any)?.isReduceTransparencyEnabled;
  if (typeof query === "function") {
    query().then(notifyAll).catch(() => {});
  }
  (AccessibilityInfo as any)?.addEventListener?.(
    "reduceTransparencyChanged",
    notifyAll,
  );
}

/**
 * Apple HIG Accessibility: Tracks OS "Reduce Transparency" preference so glass
 * surfaces gracefully fall back to high-contrast opaque materials when enabled.
 */
export function useReduceTransparency(): boolean {
  const [reduced, setReduced] = useState(cachedReduceTransparency);

  useEffect(() => {
    ensureReduceTransparencySubscription();
    setReduced(cachedReduceTransparency);
    const listener = (enabled: boolean) => setReduced(enabled);
    reduceTransparencyListeners.add(listener);
    return () => {
      reduceTransparencyListeners.delete(listener);
    };
  }, []);

  return reduced;
}

/**
 * Wraps the main app tree in a root BlurTargetView and renders sibling overlays
 * (Alerts, Toasts, Loading) outside it so hardware blur stays smooth at 60fps.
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

  const useNativeLiquidGlass = Boolean(getNativeLiquidGlass());
  const blurContextValue = useMemo(
    () => ({ appTargetRef, readyTick }),
    [readyTick],
  );

  return (
    <AppBlurContext.Provider value={blurContextValue}>
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        {useNativeLiquidGlass ? (
          <View
            ref={appTargetRef}
            nativeID="financy_app_backdrop"
            collapsable={false}
            style={[styles.root, { backgroundColor: colors.background }]}>
            {children}
          </View>
        ) : (
          <BlurTargetView
            ref={appTargetRef}
            nativeID="financy_app_backdrop"
            collapsable={false}
            style={[styles.root, { backgroundColor: colors.background }]}>
            {children}
          </BlurTargetView>
        )}
        {overlays}
      </View>
    </AppBlurContext.Provider>
  );
};

export interface BlurSurfaceProps {
  children?: React.ReactNode;
  /** Target BlurTargetView ref, or "app" to refract/blur the entire live app screen */
  target?: "app" | React.RefObject<View | null>;
  /** Key that triggers clean re-binding (e.g., active tab name) */
  targetKey?: string;
  /** Blur intensity (1–100). Defaults to 68 */
  intensity?: number;
  /** Android blur reduction factor (fallback when LiquidGlassView isn't active). Defaults to 2 */
  blurReductionFactor?: number;
  /** Corner radius */
  borderRadius?: number;
  /** Translucent tint veil over the live lens/blur */
  overlayColor?: string;
  /** Optional subtle border */
  borderColor?: string;
  borderWidth?: number;
  /** Liquid Glass refraction depth in dp (Android API 33+ AGSL lens) */
  refractionHeight?: number;
  /** Liquid Glass bevel width in dp */
  bevelWidth?: number;
  /** Liquid Glass chromatic dispersion strength (0..1) */
  dispersionStrength?: number;
  /** Enable gravity-sensor moving specular rim highlight */
  sensorHighlight?: boolean;
  /** Continuously track moving/scrolling backdrop */
  dynamicBackground?: boolean;
  /** Liquid Glass material variant (Apple HIG: "regular" default for legibility; "clear" over rich media) */
  material?: "regular" | "clear";
  /** Render crisp top-down Fresnel specular highlight sheen (default true) */
  specularHighlight?: boolean;
  /** Optional prominent tint color coat (Apple HIG: reserve tinting for primary actions & status) */
  tintColor?: string;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  pointerEvents?: "box-none" | "none" | "box-only" | "auto";
}

/**
 * Apple Liquid Glass HIG floating surface.
 * Reserved exclusively for the Navigation & Control layer (TabBar, Floating Actions,
 * Toasts, Alerts, Overlays, Composers) — never for content-layer cards or lists.
 *
 * Uses native AGSL SDF refraction on Android API 33+ and hardware BlurView on iOS,
 * automatically adapting to Reduce Transparency accessibility preferences.
 */
export const BlurSurface: React.FC<BlurSurfaceProps> = ({
  children,
  target = "app",
  targetKey = "default",
  intensity,
  blurReductionFactor = 2,
  borderRadius = 0,
  overlayColor,
  borderColor,
  borderWidth = 0,
  refractionHeight,
  bevelWidth,
  dispersionStrength,
  sensorHighlight = false,
  dynamicBackground = false,
  material = "regular",
  specularHighlight = true,
  tintColor,
  style,
  contentStyle,
  pointerEvents,
}) => {
  const { isDark, glass } = useAppTheme();
  const appBlurCtx = useAppBlurTarget();
  const reduceTransparency = useReduceTransparency();
  const [phase, setPhase] = useState<0 | 1 | 2>(0);
  const NativeLiquidGlass = getNativeLiquidGlass();

  const resolvedRef: React.RefObject<View | null> | undefined =
    target === "app" ? appBlurCtx?.appTargetRef : target;

  useEffect(() => {
    // Native Android AGSL LiquidGlassView stays bound to the root backdrop;
    // tearing down and re-phasing on every tab switch (targetKey) destroyed
    // and recreated both TabBar + FAB shader views and forced 3 JS renders.
    if (NativeLiquidGlass && phase >= 1) {
      return;
    }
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
  }, [NativeLiquidGlass ? null : targetKey, appBlurCtx?.readyTick, resolvedRef, NativeLiquidGlass]);

  const isClear = material === "clear";
  const resolvedIntensity = intensity ?? (isClear ? 56 : 74);
  const effectiveIntensity =
    phase >= 2 ? resolvedIntensity : Math.max(4, resolvedIntensity - 2);

  const resolvedRefractionHeight = refractionHeight ?? (isClear ? 20 : 15);
  const resolvedBevelWidth = bevelWidth ?? (isClear ? 24 : 20);
  // Skip chromatic dispersion pass on live-scrolling targets to preserve 60fps
  const resolvedDispersion = dispersionStrength ?? (dynamicBackground ? 0 : 0.08);
  const resolvedBlurAmount = isClear
    ? Math.min(0.11, Math.max(0.065, resolvedIntensity / 820))
    : Math.min(0.16, Math.max(0.115, resolvedIntensity / 580));

  const resolvedOverlay = reduceTransparency
    ? (tintColor ??
      glass?.regularVeilOpaque ??
      (isDark ? "rgba(16, 20, 30, 0.95)" : "rgba(255, 255, 255, 0.96)"))
    : (overlayColor ??
      (isClear
        ? (glass?.clearVeil ?? (isDark ? "rgba(10, 14, 24, 0.22)" : "rgba(255, 255, 255, 0.34)"))
        : (glass?.regularVeil ?? (isDark ? "rgba(14, 18, 28, 0.44)" : "rgba(255, 255, 255, 0.72)"))));

  const resolvedBorderColor =
    borderColor ??
    (borderWidth > 0
      ? (glass?.specularEdge ?? (isDark ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.86)"))
      : undefined);

  const backdropTag =
    !reduceTransparency && NativeLiquidGlass && phase >= 1 && resolvedRef?.current
      ? (findNodeHandle(resolvedRef.current) ?? -1)
      : -1;

  return (
    <View
      pointerEvents={pointerEvents}
      style={[
        styles.container,
        {
          borderRadius,
          borderColor: resolvedBorderColor,
          borderWidth,
        },
        style,
      ]}>
      {!reduceTransparency && NativeLiquidGlass ? (
        <NativeLiquidGlass
          key={`lg_${appBlurCtx?.readyTick ?? 0}`}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          cornerRadius={borderRadius}
          bevelWidth={resolvedBevelWidth}
          refractionHeight={resolvedRefractionHeight}
          dispersionStrength={resolvedDispersion}
          blurAmount={resolvedBlurAmount}
          saturation={isClear ? 142 : 134}
          sensorHighlight={sensorHighlight}
          adaptiveTint={false}
          dynamicBackground={dynamicBackground}
          overLight={!isDark}
          material={material}
          backdropViewTag={backdropTag}
          backdropNativeId={target === "app" ? "financy_app_backdrop" : undefined}
        />
      ) : !reduceTransparency && phase >= 1 && resolvedRef ? (
        <BlurView
          key={`${targetKey}_${appBlurCtx?.readyTick ?? 0}`}
          blurTarget={resolvedRef}
          blurMethod="dimezisBlurView"
          blurReductionFactor={blurReductionFactor}
          intensity={effectiveIntensity}
          tint={
            isDark
              ? isClear
                ? "systemUltraThinMaterialDark"
                : "systemMaterialDark"
              : isClear
                ? "systemUltraThinMaterialLight"
                : "systemMaterialLight"
          }
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: resolvedOverlay }]}
      />
      {!reduceTransparency && tintColor ? (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: tintColor }]}
        />
      ) : null}
      {!reduceTransparency && specularHighlight ? (
        <LinearGradient
          pointerEvents="none"
          colors={[
            isDark ? "rgba(255, 255, 255, 0.20)" : "rgba(255, 255, 255, 0.48)",
            "rgba(255, 255, 255, 0.0)",
            isDark ? "rgba(255, 255, 255, 0.04)" : "rgba(255, 255, 255, 0.14)",
          ]}
          locations={[0, 0.42, 1]}
          start={{ x: 0.2, y: 0 }}
          end={{ x: 0.8, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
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

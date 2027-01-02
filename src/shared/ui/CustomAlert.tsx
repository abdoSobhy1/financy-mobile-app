/**
 * CustomAlert  — beautiful in-app alert that replaces the OS system dialog.
 *
 * Three exports:
 *  1. <CustomAlert>          – low-level controlled modal (used internally)
 *  2. <GlobalAlertProvider>  – mount once near the root; wires AlertService
 *  3. useCustomAlert()       – hook for local per-screen alert state (legacy)
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableWithoutFeedback,
  Animated,
  BackHandler,
} from "react-native";

import { LinearGradient } from "expo-linear-gradient";
import { useAppTheme } from "../theme/ThemeProvider";
import { AlertService, AlertButton } from "../services/AlertService";
import { getNativeLiquidGlass, useReduceTransparency } from "./BlurSurface";
import { AnimatedPressable } from "./AnimatedPressable";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CustomAlertButton extends AlertButton {}

interface AlertConfig {
  visible: boolean;
  title: string;
  message?: string;
  buttons: CustomAlertButton[];
}

interface CustomAlertProps {
  visible: boolean;
  title: string;
  message?: string;
  buttons: CustomAlertButton[];
  onRequestClose?: () => void;
  /** Render inside the main Activity window so Android live blur refracts the full screen behind it */
  inWindow?: boolean;
}

const ARABIC_REGEX = /[\u0600-\u06FF]/;

// Concentric Apple iOS 26 Alert geometry: outerRadius (36) = buttonInset (14) + pillRadius (22)
const ALERT_OUTER_RADIUS = 36;
const ALERT_BUTTON_INSET = 14;
const ALERT_BUTTON_HEIGHT = 44;
const ALERT_BUTTON_RADIUS = ALERT_BUTTON_HEIGHT / 2;

// ─── Presentation component ───────────────────────────────────────────────────

/**
 * Apple iOS 26 Liquid Glass HIG Alert:
 * - Icon-free, leading-aligned typography (auto-RTL for Arabic)
 * - Floating Regular Liquid Glass surface with subtle dimming scrim
 * - Exact concentric capsule buttons (36 outer = 14 inset + 22 pill radius)
 * - Restrained button hierarchy: neutral glass cancel, prominent accent confirm, crisp red destructive
 * - Spring scale + fade presentation
 */
export const CustomAlert: React.FC<CustomAlertProps> = ({
  visible,
  title,
  message,
  buttons,
  onRequestClose,
  inWindow = false,
}) => {
  const { colors, glass, glow, isDark, resolveFontFamily } = useAppTheme();
  const reduceTransparency = useReduceTransparency();
  const NativeLiquidGlass = getNativeLiquidGlass();
  const useLiveGlass = Boolean(NativeLiquidGlass) && !reduceTransparency;

  const opacityAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.92)).current;

  useEffect(() => {
    if (!inWindow || !visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onRequestClose?.();
      return true;
    });
    return () => sub.remove();
  }, [inWindow, visible, onRequestClose]);

  useEffect(() => {
    if (visible) {
      opacityAnim.setValue(0);
      scaleAnim.setValue(0.92);
      Animated.parallel([
        Animated.timing(opacityAnim, {
          toValue: 1,
          duration: 160,
          useNativeDriver: true,
        }),
        Animated.spring(scaleAnim, {
          toValue: 1,
          speed: 26,
          bounciness: 4,
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      opacityAnim.setValue(0);
      scaleAnim.setValue(0.92);
    }
  }, [visible, opacityAnim, scaleAnim]);

  const handleButtonPress = (button: CustomAlertButton) => {
    if (onRequestClose) onRequestClose();
    if (button.onPress) setTimeout(() => button.onPress!(), 60);
  };

  const isRtlTitle = ARABIC_REGEX.test(title);
  const isRtlMessage = Boolean(message && ARABIC_REGEX.test(message));
  const stackedButtons = buttons.length > 2 || buttons.some((b) => (b.text?.length ?? 0) > 14);
  const destructiveFill = isDark ? "#FF453A" : "#FF3B30";

  const alertContent = (
    <TouchableWithoutFeedback onPress={onRequestClose}>
      <Animated.View
        style={[
          styles.overlay,
          {
            backgroundColor: isDark ? "rgba(0, 0, 0, 0.36)" : "rgba(15, 23, 42, 0.22)",
            opacity: opacityAnim,
          },
        ]}>
        <TouchableWithoutFeedback>
          <Animated.View
            style={[
              styles.card,
              {
                backgroundColor: useLiveGlass
                  ? "transparent"
                  : glass.regularVeilOpaque,
                borderColor: glass.specularEdge,
                transform: [{ scale: scaleAnim }],
              },
            ]}>
            {useLiveGlass && NativeLiquidGlass ? (
              <NativeLiquidGlass
                pointerEvents="none"
                style={StyleSheet.absoluteFill}
                cornerRadius={ALERT_OUTER_RADIUS}
                bevelWidth={22}
                refractionHeight={16}
                dispersionStrength={0.08}
                blurAmount={0.145}
                saturation={138}
                sensorHighlight={false}
                adaptiveTint={false}
                dynamicBackground={false}
                overLight={!isDark}
                material="regular"
                backdropNativeId="financy_app_backdrop"
              />
            ) : null}
            <LinearGradient
              pointerEvents="none"
              colors={
                useLiveGlass
                  ? isDark
                    ? ["rgba(24, 28, 40, 0.58)", "rgba(16, 20, 30, 0.52)"]
                    : ["rgba(255, 255, 255, 0.66)", "rgba(246, 248, 252, 0.58)"]
                  : isDark
                    ? ["rgba(22, 26, 36, 0.96)", "rgba(16, 20, 28, 0.95)"]
                    : ["rgba(255, 255, 255, 0.98)", "rgba(248, 250, 254, 0.96)"]
              }
              start={{ x: 0.1, y: 0 }}
              end={{ x: 0.9, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            {!reduceTransparency ? (
              <LinearGradient
                pointerEvents="none"
                colors={
                  isDark
                    ? ["rgba(255, 255, 255, 0.20)", "rgba(255, 255, 255, 0.0)"]
                    : ["rgba(255, 255, 255, 0.72)", "rgba(255, 255, 255, 0.0)"]
                }
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 0.34 }}
                style={StyleSheet.absoluteFill}
              />
            ) : null}

            {/* Clean iOS 26 Leading-Aligned Typography Block (No Decorative Icon) */}
            <View style={styles.textBlock}>
              <Text
                accessibilityRole="header"
                style={[
                  styles.title,
                  {
                    color: colors.onBackground,
                    fontFamily: resolveFontFamily(title, "bold"),
                    textAlign: isRtlTitle ? "right" : "left",
                    writingDirection: isRtlTitle ? "rtl" : "ltr",
                  },
                ]}>
                {title}
              </Text>

              {message ? (
                <Text
                  style={[
                    styles.message,
                    {
                      color: colors.onSurfaceVariant,
                      fontFamily: resolveFontFamily(message, "regular"),
                      textAlign: isRtlMessage ? "right" : "left",
                      writingDirection: isRtlMessage ? "rtl" : "ltr",
                    },
                  ]}>
                  {message}
                </Text>
              ) : null}
            </View>

            {/* Concentric Capsule Action Pills */}
            <View
              style={[
                styles.buttonRow,
                { flexDirection: stackedButtons ? "column" : "row" },
              ]}>
              {buttons.map((button, index) => {
                const isDestructive = button.style === "destructive";
                const isCancel = button.style === "cancel";
                const btnStyle = [
                  styles.btn,
                  !stackedButtons && { flex: 1 },
                ];

                if (isDestructive) {
                  return (
                    <AnimatedPressable
                      key={index}
                      scaleTo={0.96}
                      haptic="medium"
                      accessibilityRole="button"
                      accessibilityLabel={button.text}
                      style={[
                        btnStyle,
                        {
                          backgroundColor: reduceTransparency
                            ? destructiveFill
                            : `${destructiveFill}E8`,
                          overflow: "hidden",
                        },
                      ]}
                      onPress={() => handleButtonPress(button)}>
                      {!reduceTransparency ? (
                        <LinearGradient
                          pointerEvents="none"
                          colors={["rgba(255,255,255,0.26)", "rgba(255,255,255,0.0)"]}
                          start={{ x: 0.5, y: 0 }}
                          end={{ x: 0.5, y: 0.55 }}
                          style={StyleSheet.absoluteFill}
                        />
                      ) : null}
                      <Text
                        style={[
                          styles.destructiveBtnText,
                          { fontFamily: resolveFontFamily(button.text, "semibold") },
                        ]}>
                        {button.text}
                      </Text>
                    </AnimatedPressable>
                  );
                }

                if (isCancel) {
                  return (
                    <AnimatedPressable
                      key={index}
                      scaleTo={0.96}
                      haptic="tick"
                      accessibilityRole="button"
                      accessibilityLabel={button.text}
                      style={[
                        btnStyle,
                        {
                          backgroundColor: isDark
                            ? "rgba(255, 255, 255, 0.13)"
                            : "rgba(15, 23, 42, 0.075)",
                          overflow: "hidden",
                        },
                      ]}
                      onPress={() => handleButtonPress(button)}>
                      <Text
                        style={[
                          styles.cancelBtnText,
                          {
                            color: colors.onBackground,
                            fontFamily: resolveFontFamily(button.text, "semibold"),
                          },
                        ]}>
                        {button.text}
                      </Text>
                    </AnimatedPressable>
                  );
                }

                // Default / Prominent Tinted Liquid Glass Pill
                return (
                  <AnimatedPressable
                    key={index}
                    scaleTo={0.96}
                    haptic="key"
                    accessibilityRole="button"
                    accessibilityLabel={button.text}
                    onPress={() => handleButtonPress(button)}
                    style={[
                      btnStyle,
                      {
                        backgroundColor: reduceTransparency
                          ? glow.accentVibrant
                          : "transparent",
                        overflow: "hidden",
                      },
                    ]}>
                    {!reduceTransparency ? (
                      <>
                        <LinearGradient
                          pointerEvents="none"
                          colors={[`${glow.accentVibrant}E8`, `${glow.accentVibrantEnd}CC`]}
                          start={{ x: 0.1, y: 0 }}
                          end={{ x: 0.9, y: 1 }}
                          style={StyleSheet.absoluteFill}
                        />
                        <LinearGradient
                          pointerEvents="none"
                          colors={["rgba(255, 255, 255, 0.28)", "rgba(255, 255, 255, 0.0)"]}
                          start={{ x: 0.5, y: 0 }}
                          end={{ x: 0.5, y: 0.55 }}
                          style={StyleSheet.absoluteFill}
                        />
                      </>
                    ) : null}
                    <Text
                      style={[
                        styles.primaryBtnText,
                        {
                          color: glow.onAccentVibrant,
                          fontFamily: resolveFontFamily(button.text, "semibold"),
                        },
                      ]}>
                      {button.text}
                    </Text>
                  </AnimatedPressable>
                );
              })}
            </View>
          </Animated.View>
        </TouchableWithoutFeedback>
      </Animated.View>
    </TouchableWithoutFeedback>
  );

  if (inWindow) {
    if (!visible) return null;
    return (
      <View style={[StyleSheet.absoluteFill, { zIndex: 99990, elevation: 990 }]}>
        {alertContent}
      </View>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onRequestClose}>
      {alertContent}
    </Modal>
  );
};

// ─── GlobalAlertProvider ──────────────────────────────────────────────────────
// Mount this ONCE near the root (in App.tsx / RootNavigator).
// It registers itself with AlertService so AlertService.alert() works anywhere.

export const GlobalAlertProvider: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const [config, setConfig] = useState<AlertConfig>({
    visible: false,
    title: "",
    buttons: [],
  });

  const hide = useCallback(() => {
    setConfig((c) => ({ ...c, visible: false }));
  }, []);

  useEffect(() => {
    AlertService.register((title, message, buttons = [{ text: "OK" }]) => {
      setConfig((c) => {
        if (c.visible) {
          // dismiss current then show next
          setTimeout(
            () => setConfig({ visible: true, title, message, buttons }),
            120,
          );
          return { ...c, visible: false };
        }
        return { visible: true, title, message, buttons };
      });
    });
  }, []);

  return (
    <>
      {children}
      <CustomAlert
        visible={config.visible}
        title={config.title}
        message={config.message}
        buttons={config.buttons}
        onRequestClose={hide}
        inWindow
      />
    </>
  );
};

// ─── Legacy per-screen hook ───────────────────────────────────────────────────

export const useCustomAlert = () => {
  const [alertConfig, setAlertConfig] = useState<AlertConfig>({
    visible: false,
    title: "",
    buttons: [],
  });
  const configRef = useRef(alertConfig);
  configRef.current = alertConfig;

  const showAlert = useCallback((
    title: string,
    message?: string,
    buttons: CustomAlertButton[] = [{ text: "OK" }],
  ) => {
    if (configRef.current.visible) {
      setAlertConfig((prev) => ({ ...prev, visible: false }));
      setTimeout(() => setAlertConfig({ visible: true, title, message, buttons }), 100);
    } else {
      setAlertConfig({ visible: true, title, message, buttons });
    }
  }, []);

  const hideAlert = useCallback(
    () => setAlertConfig((prev) => ({ ...prev, visible: false })),
    [],
  );

  // Keep AlertComponent identity stable across renders so callers rendering
  // `<AlertComponent />` do not unmount & remount the native Modal on every
  // keystroke or unrelated state update.
  const AlertComponent = useMemo(
    () =>
      function BoundCustomAlert() {
        const cfg = configRef.current;
        return (
          <CustomAlert
            visible={cfg.visible}
            title={cfg.title}
            message={cfg.message}
            buttons={cfg.buttons}
            onRequestClose={hideAlert}
          />
        );
      },
    [hideAlert],
  );

  return { showAlert, hideAlert, AlertComponent };
};

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 28,
  },
  card: {
    width: "100%",
    maxWidth: 318,
    borderRadius: ALERT_OUTER_RADIUS,
    paddingTop: 22,
    borderWidth: 1,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.34,
    shadowRadius: 34,
    elevation: 0,
  },
  textBlock: {
    width: "100%",
    paddingHorizontal: 22,
    gap: 8,
  },
  title: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  message: {
    fontSize: 14.5,
    lineHeight: 20,
  },
  buttonRow: {
    width: "100%",
    paddingHorizontal: ALERT_BUTTON_INSET,
    paddingBottom: ALERT_BUTTON_INSET,
    paddingTop: 20,
    gap: 10,
  },
  btn: {
    height: ALERT_BUTTON_HEIGHT,
    borderRadius: ALERT_BUTTON_RADIUS,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  destructiveBtnText: {
    fontSize: 15,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  cancelBtnText: {
    fontSize: 15,
    fontWeight: "600",
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "600",
    color: "#FFFFFF",
  },
});

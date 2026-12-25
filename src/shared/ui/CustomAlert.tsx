/**
 * CustomAlert  — beautiful in-app alert that replaces the OS system dialog.
 *
 * Three exports:
 *  1. <CustomAlert>          – low-level controlled modal (used internally)
 *  2. <GlobalAlertProvider>  – mount once near the root; wires AlertService
 *  3. useCustomAlert()       – hook for local per-screen alert state (legacy)
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableWithoutFeedback,
  Animated,
  BackHandler,
} from "react-native";

import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../theme/ThemeProvider";
import { AlertService, AlertButton } from "../services/AlertService";
import { BlurSurface } from "./BlurSurface";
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

// ─── Presentation component ───────────────────────────────────────────────────

export const CustomAlert: React.FC<CustomAlertProps> = ({
  visible,
  title,
  message,
  buttons,
  onRequestClose,
  inWindow = false,
}) => {
  const { colors, isDark } = useAppTheme();
  const scaleAnim = useRef(new Animated.Value(0.88)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;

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
      Animated.parallel([
        Animated.spring(scaleAnim, {
          toValue: 1,
          useNativeDriver: true,
          tension: 200,
          friction: 20,
        }),
        Animated.timing(opacityAnim, {
          toValue: 1,
          duration: 160,
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      scaleAnim.setValue(0.85);
      opacityAnim.setValue(0);
    }
  }, [visible]);

  const handleButtonPress = (button: CustomAlertButton) => {
    if (onRequestClose) onRequestClose();
    if (button.onPress) setTimeout(() => button.onPress!(), 60);
  };

  const hasDestructive = buttons.some((b) => b.style === "destructive");
  const iconName: any = hasDestructive ? "warning" : "information-circle";
  const iconBgColor = hasDestructive ? "#3A1A1A" : colors.primaryContainer;
  const iconFgColor = hasDestructive ? "#FFB3A7" : colors.primary;

  const alertContent = (
    <TouchableWithoutFeedback onPress={onRequestClose}>
      <View style={styles.overlay}>
        {inWindow && (
          <BlurSurface
            target="app"
            intensity={66}
            blurReductionFactor={2}
            overlayColor={isDark ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.28)"}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
        )}
        <TouchableWithoutFeedback>
          <Animated.View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.outlineVariant,
                transform: [{ scale: scaleAnim }],
                opacity: opacityAnim,
              },
            ]}>
            {/* Icon badge */}
            <View
              style={[styles.iconCircle, { backgroundColor: iconBgColor }]}>
              <Ionicons name={iconName} size={28} color={iconFgColor} />
            </View>

            {/* Title */}
            <Text style={[styles.title, { color: colors.onBackground }]}>
              {title}
            </Text>

            {/* Message */}
            {message ? (
              <Text style={[styles.message, { color: colors.onSurfaceVariant }]}>
                {message}
              </Text>
            ) : null}

            {/* Buttons */}
            <View
              style={[
                styles.buttonRow,
                { flexDirection: buttons.length > 2 ? "column" : "row" },
              ]}>
              {buttons.map((button, index) => {
                const isDestructive = button.style === "destructive";
                const isCancel = button.style === "cancel";
                const btnStyle = [
                  styles.btn,
                  buttons.length <= 2 && { flex: 1 },
                ];

                if (isDestructive) {
                  return (
                    <AnimatedPressable
                      key={index}
                      scaleTo={0.95}
                      haptic="medium"
                      style={[
                        btnStyle,
                        styles.destructiveBtn,
                        { backgroundColor: "#FFB3A7" },
                      ]}
                      onPress={() => handleButtonPress(button)}>
                      <Text style={[styles.destructiveBtnText, { color: "#7A1C1C" }]}>{button.text}</Text>
                    </AnimatedPressable>
                  );
                }

                if (isCancel) {
                  return (
                    <AnimatedPressable
                      key={index}
                      scaleTo={0.95}
                      haptic="tick"
                      style={btnStyle}
                      onPress={() => handleButtonPress(button)}>
                      <Text
                        style={[
                          styles.cancelBtnText,
                          { color: "#80CAFF" },
                        ]}>
                        {button.text}
                      </Text>
                    </AnimatedPressable>
                  );
                }

                // default / primary
                return (
                  <AnimatedPressable
                    key={index}
                    scaleTo={0.95}
                    haptic="key"
                    onPress={() => handleButtonPress(button)}
                    style={[btnStyle, { backgroundColor: colors.primaryContainer }]}>
                    <Text style={[styles.primaryBtnText, { color: colors.onPrimaryContainer }]}>{button.text}</Text>
                  </AnimatedPressable>
                );
              })}
            </View>
          </Animated.View>
        </TouchableWithoutFeedback>
      </View>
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

  const showAlert = (
    title: string,
    message?: string,
    buttons: CustomAlertButton[] = [{ text: "OK" }],
  ) => {
    if (alertConfig.visible) {
      setAlertConfig((prev) => ({ ...prev, visible: false }));
      setTimeout(() => setAlertConfig({ visible: true, title, message, buttons }), 100);
    } else {
      setAlertConfig({ visible: true, title, message, buttons });
    }
  };

  const hideAlert = () => setAlertConfig((prev) => ({ ...prev, visible: false }));

  const AlertComponent = () => (
    <CustomAlert
      visible={alertConfig.visible}
      title={alertConfig.title}
      message={alertConfig.message}
      buttons={alertConfig.buttons}
      onRequestClose={hideAlert}
    />
  );

  return { showAlert, hideAlert, AlertComponent };
};

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    borderRadius: 24,
    paddingTop: 30,
    paddingBottom: 0,
    paddingHorizontal: 0,
    alignItems: "center",
    borderWidth: 1,
    overflow: "hidden",
    // shadow
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.55,
    shadowRadius: 32,
    elevation: 20,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  title: {
    fontSize: 19,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 8,
    paddingHorizontal: 24,
  },
  message: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    marginBottom: 8,
    paddingHorizontal: 24,
  },
  buttonRow: {
    width: "100%",
    paddingHorizontal: 24,
    paddingBottom: 24,
    paddingTop: 12,
    gap: 12,
  },
  btn: {
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  destructiveBtn: {
    // Red background applied in JSX
  },
  destructiveBtnText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#FF6B6B",
  },
  cancelBtnText: {
    fontSize: 15,
    fontWeight: "600",
  },
  primaryBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#fff",
  },
});

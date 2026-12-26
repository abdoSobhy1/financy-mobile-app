import React from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useAppTheme } from "../theme/ThemeProvider";
import { Ionicons } from "@expo/vector-icons";
import { triggerHaptic } from "../utils";

interface CustomKeypadProps {
  onPress: (key: string) => void;
  onBackspace: () => void;
  onClear?: () => void;
  onEvaluate?: () => void;
  onSubmit?: () => void;
  onClose?: () => void;
  hasOperator?: boolean;
}

export const CustomKeypad: React.FC<CustomKeypadProps> = ({
  onPress,
  onBackspace,
  onClear,
  onEvaluate,
  onSubmit,
  onClose,
  hasOperator = false,
}) => {
  const { colors, glass, glow, isDark } = useAppTheme();

  const keys = [
    ["7", "8", "9", "÷"],
    ["4", "5", "6", "×"],
    ["1", "2", "3", "-"],
    [".", "0", "backspace", "+"],
  ];

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: glass.modalSurface,
          borderColor: glass.specularEdge,
        },
      ]}>
      <LinearGradient
        pointerEvents="none"
        colors={[
          isDark ? "rgba(255, 255, 255, 0.10)" : "rgba(255, 255, 255, 0.65)",
          "rgba(255, 255, 255, 0.0)",
        ]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 0.25 }}
        style={StyleSheet.absoluteFill}
      />
      {onClose && (
        <View style={styles.headerBar}>
          <View
            style={[
              styles.dragHandle,
              { backgroundColor: glass.specularEdge },
            ]}
          />
          <TouchableOpacity
            style={[
              styles.closeBtn,
              {
                backgroundColor: isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.06)",
              },
            ]}
            onPressIn={() => triggerHaptic("tick")}
            onPress={onClose}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            activeOpacity={0.7}>
            <Ionicons
              name="chevron-down"
              size={18}
              color={colors.onSurfaceVariant}
            />
          </TouchableOpacity>
        </View>
      )}
      {keys.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.row}>
          {row.map((key) => {
            const isOperator = ["+", "-", "×", "÷"].includes(key);
            const isBackspace = key === "backspace";

            return (
              <TouchableOpacity
                key={key}
                activeOpacity={0.65}
                style={[
                  styles.key,
                  {
                    backgroundColor: isOperator
                      ? glow.accentGlowSoft
                      : glass.contentSurfaceElevated,
                    borderWidth: 1,
                    borderColor: isOperator ? `${glow.accentVibrant}66` : glass.contentBorder,
                  },
                ]}
                onPressIn={() => triggerHaptic(isBackspace ? "tick" : "key")}
                onLongPress={() => {
                  if (isBackspace && onClear) {
                    triggerHaptic("medium");
                    onClear();
                  }
                }}
                onPress={() => {
                  if (isBackspace) onBackspace();
                  else if (key === "×") onPress("*");
                  else if (key === "÷") onPress("/");
                  else onPress(key);
                }}>
                {isBackspace ? (
                  <Ionicons
                    name="backspace-outline"
                    size={22}
                    color={colors.onSurface}
                  />
                ) : (
                  <Text
                    style={[
                      styles.keyText,
                      {
                        color: isOperator
                          ? colors.onBackground
                          : colors.onSurface,
                      },
                    ]}>
                    {key}
                  </Text>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      ))}

      {(onEvaluate || onClose || onSubmit) && (
        <View style={styles.actionRow}>
          {onClear && (
            <TouchableOpacity
              activeOpacity={0.7}
              style={[
                styles.clearBtn,
                {
                  backgroundColor: glass.surfaceElevated,
                  borderColor: glass.border,
                },
              ]}
              onPressIn={() => triggerHaptic("medium")}
              onPress={onClear}>
              <Text style={[styles.clearText, { color: colors.onSurfaceVariant }]}>
                AC
              </Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            activeOpacity={0.8}
            style={[
              styles.submitBtn,
              { backgroundColor: glow.accentVibrant },
            ]}
            onPressIn={() => triggerHaptic("confirm")}
            onPress={() => {
              if (hasOperator && onEvaluate) {
                onEvaluate();
              } else if (onClose) {
                onClose();
              } else if (onSubmit) {
                onSubmit();
              }
            }}>
            <Ionicons
              name={hasOperator ? "calculator-outline" : "checkmark-outline"}
              size={20}
              color={glow.onAccentVibrant}
              style={{ marginRight: 6 }}
            />
            <Text
              style={[
                styles.submitText,
                { color: glow.onAccentVibrant },
              ]}>
              {hasOperator ? "Calculate (=)" : "Done"}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 18,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 12,
  },
  headerBar: {
    height: 28,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8,
    position: "relative",
  },
  dragHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  closeBtn: {
    position: "absolute",
    right: 4,
    top: 0,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  key: {
    flex: 1,
    height: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 16,
    marginHorizontal: 4,
  },
  keyText: {
    fontSize: 22,
    fontWeight: "600",
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 6,
    paddingHorizontal: 4,
    gap: 8,
  },
  clearBtn: {
    height: 48,
    paddingHorizontal: 22,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  clearText: {
    fontSize: 15,
    fontWeight: "700",
  },
  submitBtn: {
    flex: 1,
    height: 48,
    borderRadius: 999,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  submitText: {
    fontSize: 16,
    fontWeight: "700",
  },
});

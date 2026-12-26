import { getStyles } from "./SettingsModals.styles";
import { useMemo } from "react";
import type { SettingsScreenController } from "../hooks/useSettingsScreen";

import { View, Text, FlatList, TouchableOpacity } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, Modal } from "../../../shared/ui";

import { Ionicons } from "@expo/vector-icons";

import { CURRENCY_METADATA } from "../../../shared/utils";

interface CurrencyPickerModalProps {
  showCurrencyPicker: SettingsScreenController["showCurrencyPicker"];
  setShowCurrencyPicker: SettingsScreenController["setShowCurrencyPicker"];
  handleSelectCurrency: SettingsScreenController["handleSelectCurrency"];
}

const CURRENCY_NAMES: Record<string, string> = {
  EGP: "Egyptian Pound",
  USD: "US Dollar",
  EUR: "Euro",
  GBP: "British Pound",
  SAR: "Saudi Riyal",
  AED: "UAE Dirham",
};

export function CurrencyPickerModal({
  showCurrencyPicker,
  setShowCurrencyPicker,
  handleSelectCurrency,
}: CurrencyPickerModalProps) {
  const { colors, glass, glow, currencyCode } = useAppTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  const currencyEntries = useMemo(() => Object.entries(CURRENCY_METADATA), []);

  return (
    <Modal
      visible={showCurrencyPicker}
      onClose={() => setShowCurrencyPicker(false)}
      title="Select Currency"
      autoHeight
      keyboardAvoiding={false}>
      <Text style={{ fontSize: 13.5, color: colors.onSurfaceVariant, marginBottom: 14 }}>
        Choose your primary display currency across all screens.
      </Text>
      <FlatList
        data={currencyEntries}
        keyExtractor={([code]) => code}
        style={{ maxHeight: 340 }}
        showsVerticalScrollIndicator={false}
        renderItem={({ item: [code, meta] }) => {
          const isSelected = currencyCode === code;
          const name = CURRENCY_NAMES[code] || code;
          return (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`${code}, ${name}`}
              accessibilityState={{ selected: isSelected }}
              style={[
                styles.dayOption,
                {
                  borderRadius: 16,
                  backgroundColor: isSelected ? colors.primaryContainer : glass.contentSurface,
                  borderColor: isSelected ? glow.accentVibrant : glass.contentBorder,
                },
              ]}
              onPress={() => handleSelectCurrency(code)}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 18,
                    backgroundColor: isSelected ? glow.accentVibrant : glass.contentSurfaceElevated,
                    alignItems: "center",
                    justifyContent: "center",
                  }}>
                  <Text
                    style={{
                      color: isSelected ? glow.onAccentVibrant : colors.onSurface,
                      fontWeight: "700",
                      fontSize: 13,
                    }}>
                    {meta.symbol}
                  </Text>
                </View>
                <View>
                  <Text style={[styles.dayText, isSelected && styles.dayTextActive]}>
                    {code}
                  </Text>
                  <Text style={{ fontSize: 12, color: colors.onSurfaceVariant }}>
                    {name}
                  </Text>
                </View>
              </View>
              {isSelected && (
                <Ionicons name="checkmark-circle" size={22} color={glow.accentVibrant} />
              )}
            </TouchableOpacity>
          );
        }}
      />
      <View style={styles.modalActions}>
        <Button
          title="Close"
          variant="secondary"
          onPress={() => setShowCurrencyPicker(false)}
          fullWidth
        />
      </View>
    </Modal>
  );
}

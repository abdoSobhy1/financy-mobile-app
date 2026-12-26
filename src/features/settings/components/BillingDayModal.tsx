import { getStyles } from "./SettingsModals.styles";
import { useMemo } from "react";
import type { SettingsScreenController } from "../hooks/useSettingsScreen";

import { View, Text, TouchableOpacity, TextInput } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, Modal } from "../../../shared/ui";

import { Ionicons } from "@expo/vector-icons";

interface BillingDayModalProps {
  showBillingDayPicker: SettingsScreenController["showBillingDayPicker"];
  setShowBillingDayPicker: SettingsScreenController["setShowBillingDayPicker"];
  isBillingDayValid: SettingsScreenController["isBillingDayValid"];
  billingDayInput: SettingsScreenController["billingDayInput"];
  setBillingDayInput: SettingsScreenController["setBillingDayInput"];
  parsedBillingDay: SettingsScreenController["parsedBillingDay"];
  getBillingDayError: SettingsScreenController["getBillingDayError"];
  saveBillingDay: SettingsScreenController["saveBillingDay"];
}

export function BillingDayModal({
  showBillingDayPicker,
  setShowBillingDayPicker,
  isBillingDayValid,
  billingDayInput,
  setBillingDayInput,
  parsedBillingDay,
  getBillingDayError,
  saveBillingDay,
}: BillingDayModalProps) {
  const { colors, glass, glow } = useAppTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);

  return (
    <Modal
      visible={showBillingDayPicker}
      onClose={() => setShowBillingDayPicker(false)}
      title="Billing Cycle Start"
      autoHeight>
      <Text style={{ fontSize: 13.5, color: colors.onSurfaceVariant, marginBottom: 16 }}>
        Enter the day of the month your billing cycle starts (1 to 30 inclusive).
      </Text>

      <View style={{ marginBottom: 14 }}>
        <Text style={[styles.inputLabel, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>
          Start Day of Month (1–30)
        </Text>
        <TextInput
          style={[
            styles.billingNumberInput,
            {
              backgroundColor: glass.inset,
              color: colors.onSurface,
              borderColor:
                !isBillingDayValid && billingDayInput.length > 0
                  ? colors.error
                  : glass.contentBorder,
            },
          ]}
          value={billingDayInput}
          onChangeText={(text) => setBillingDayInput(text.replace(/[^0-9]/g, ""))}
          placeholder="e.g. 1"
          placeholderTextColor={colors.onSurfaceVariant}
          keyboardType="number-pad"
          maxLength={2}
          autoFocus
        />

        {/* Quick Presets */}
        <View style={styles.quickPresetRow}>
          <Text style={[styles.quickPresetLabel, { color: colors.onSurfaceVariant }]}>Common:</Text>
          {[1, 5, 15, 25, 28, 30].map((presetDay) => {
            const isSelected = parsedBillingDay === presetDay;
            return (
              <TouchableOpacity
                key={presetDay}
                style={[
                  styles.quickPresetChip,
                  {
                    borderRadius: 999,
                    backgroundColor: isSelected ? glow.accentVibrant : glass.contentSurfaceElevated,
                    borderWidth: 1,
                    borderColor: isSelected ? "rgba(255,255,255,0.3)" : glass.contentBorder,
                  },
                ]}
                onPress={() => setBillingDayInput(String(presetDay))}>
                <Text
                  style={[
                    styles.quickPresetChipText,
                    { color: isSelected ? glow.onAccentVibrant : colors.onSurface },
                  ]}>
                  {presetDay}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Validation Feedback & February Handling Note */}
      {!isBillingDayValid && billingDayInput.length > 0 && (
        <View style={[styles.billingNoticeCard, { backgroundColor: glass.negativeBg, borderColor: `${glass.negativeText}44` }]}>
          <Ionicons name="alert-circle" size={18} color={glass.negativeText} />
          <Text style={[styles.billingNoticeText, { color: glass.negativeText, marginLeft: 8, flex: 1 }]}>
            {getBillingDayError()}
          </Text>
        </View>
      )}

      {isBillingDayValid && parsedBillingDay >= 29 && (
        <View style={[styles.billingNoticeCard, { backgroundColor: glass.contentSurface, borderColor: glass.contentBorder }]}>
          <Ionicons name="information-circle" size={18} color={glow.accentVibrant} />
          <View style={{ flex: 1, marginLeft: 8 }}>
            <Text style={[styles.billingNoticeTitle, { color: colors.onSurface }]}>
              February Handling
            </Text>
            <Text style={[styles.billingNoticeText, { color: colors.onSurfaceVariant }]}>
              February has 28 days (29 in leap years). For February, your cycle automatically starts on the final day of the month (Feb 28/29).
            </Text>
          </View>
        </View>
      )}

      {isBillingDayValid && parsedBillingDay === 1 && (
        <View style={[styles.billingNoticeCard, { backgroundColor: glass.contentSurface, borderColor: glass.contentBorder }]}>
          <Ionicons name="checkmark-circle" size={18} color={glass.positiveText} />
          <View style={{ flex: 1, marginLeft: 8 }}>
            <Text style={[styles.billingNoticeText, { color: colors.onSurface }]}>
              Cycle aligns with standard calendar months (1st to the last day of each month).
            </Text>
          </View>
        </View>
      )}

      {isBillingDayValid && parsedBillingDay > 1 && parsedBillingDay < 29 && (
        <View style={[styles.billingNoticeCard, { backgroundColor: glass.contentSurface, borderColor: glass.contentBorder }]}>
          <Ionicons name="checkmark-circle" size={18} color={glass.positiveText} />
          <View style={{ flex: 1, marginLeft: 8 }}>
            <Text style={[styles.billingNoticeText, { color: colors.onSurface }]}>
              Cycle runs from Day {parsedBillingDay} of each month to Day {parsedBillingDay - 1} of the next month.
            </Text>
          </View>
        </View>
      )}

      <View style={styles.modalActions}>
        <Button
          title="Cancel"
          variant="secondary"
          onPress={() => setShowBillingDayPicker(false)}
          style={{ flex: 1 }}
        />
        <Button
          title="Save"
          variant="primary"
          disabled={!isBillingDayValid}
          onPress={saveBillingDay}
          style={{ flex: 1.2 }}
        />
      </View>
    </Modal>
  );
}

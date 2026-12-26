import { styles } from "./AddTransactionForm.styles";
import type { AddTransactionScreenController } from "../hooks/useAddTransactionScreen";

import { View, TextInput, Text, TouchableOpacity, Keyboard } from "react-native";

import { Ionicons } from "@expo/vector-icons";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Card } from "../../../shared/ui";

interface TransactionNotesSectionProps {
  setOptionsCardY: AddTransactionScreenController["setOptionsCardY"];
  descriptionInputRef: AddTransactionScreenController["descriptionInputRef"];
  description: AddTransactionScreenController["description"];
  setShowKeypad: AddTransactionScreenController["setShowKeypad"];
  setIsKeypadMounted: AddTransactionScreenController["setIsKeypadMounted"];
  setAmountFocused: AddTransactionScreenController["setAmountFocused"];
  scrollToDescription: AddTransactionScreenController["scrollToDescription"];
  setDescription: AddTransactionScreenController["setDescription"];
  showMore: AddTransactionScreenController["showMore"];
  noteInputRef: AddTransactionScreenController["noteInputRef"];
  showKeypad: AddTransactionScreenController["showKeypad"];
  setShowDatePicker: AddTransactionScreenController["setShowDatePicker"];
  date: AddTransactionScreenController["date"];

}
export function TransactionNotesSection({ setOptionsCardY, descriptionInputRef, description, setShowKeypad, setIsKeypadMounted, setAmountFocused, scrollToDescription, setDescription, showMore, noteInputRef, showKeypad, setShowDatePicker, date }: TransactionNotesSectionProps) {
  const { colors, glass, typography } = useAppTheme();

  return (
    <View onLayout={(e) => setOptionsCardY(e.nativeEvent.layout.y)} style={{ marginBottom: 16 }}>
      <Card
        variant="glass"
        padding="none"
        borderRadius={22}
        contentStyle={{ paddingHorizontal: 16, paddingVertical: 6 }}>
        {/* Description */}
        <View
          style={[
            styles.optionRow,
            {
              borderBottomColor: glass.border,
              borderBottomWidth: 1,
            },
          ]}>
          <View
            style={[
              styles.optionIcon,
              { backgroundColor: glass.surfaceElevated, borderColor: glass.border, borderWidth: 1 },
            ]}>
            <Ionicons
              name="pencil-outline"
              size={20}
              color={colors.primary}
            />
          </View>
          <View style={styles.optionContent}>
            <TextInput
              ref={descriptionInputRef}
              style={[
                typography.bodyMedium,
                { color: colors.onBackground, padding: 0 },
              ]}
              placeholder="Add a description..."
              placeholderTextColor={colors.onSurfaceVariant}
              value={description}
              onFocus={() => {
                setShowKeypad(false);
                setIsKeypadMounted(false);
                setAmountFocused(false);
                scrollToDescription();
              }}
              onChangeText={setDescription}
              returnKeyType={showMore ? "next" : "done"}
              blurOnSubmit={false}
              onSubmitEditing={() => {
                if (showMore) {
                  noteInputRef.current?.focus();
                } else {
                  Keyboard.dismiss();
                }
              }}
            />
          </View>
        </View>

        {/* Date */}
        <TouchableOpacity
          style={[
            styles.optionRow,
            {
              borderBottomColor: "transparent",
              borderBottomWidth: 0,
            },
          ]}
          onPress={() => {
            if (showKeypad) {
              setShowKeypad(false);
              setAmountFocused(false);
            }
            setShowDatePicker(true);
          }}>
          <View
            style={[
              styles.optionIcon,
              { backgroundColor: glass.surfaceElevated, borderColor: glass.border, borderWidth: 1 },
            ]}>
            <Ionicons
              name="calendar-outline"
              size={20}
              color={colors.primary}
            />
          </View>
          <View style={styles.optionContent}>
            <Text
              style={[
                typography.bodyMedium,
                { color: colors.onBackground, fontWeight: "600" },
              ]}>
              {date.toLocaleDateString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </Text>
          </View>
          <Ionicons
            name="chevron-forward"
            size={18}
            color={colors.onSurfaceVariant}
          />
        </TouchableOpacity>
      </Card>
    </View>
  );
}

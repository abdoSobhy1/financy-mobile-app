import { WalletPreview } from "./WalletPreview";
import { WalletTypePicker } from "./WalletTypePicker";
import { WalletPrivacyToggle } from "./WalletPrivacyToggle";
import { WalletIconPicker } from "./WalletIconPicker";
import { WalletColorPicker } from "./WalletColorPicker";
import { useWalletEditorModal } from "../hooks/useWalletEditorModal";
import React from "react";
import { View, Text, Keyboard } from "react-native";
import { WalletAccount, WalletType } from "../../../shared/types";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, Input, Modal } from "../../../shared/ui";

export { WALLET_COLORS, WALLET_ICONS } from "../model/walletEditorOptions";

export interface WalletEditorFormValues {
  name: string;
  type: WalletType;
  icon: string;
  color: string;
  initialBalance: string;
  isSecret: boolean;
}

interface WalletEditorModalProps {
  visible: boolean;
  editingWallet?: WalletAccount | null;
  currentBalance?: number;
  initialType?: WalletType;
  initialName?: string;
  onClose: () => void;
  onSave: (values: WalletEditorFormValues) => Promise<void> | void;
}

export const WalletEditorModal: React.FC<WalletEditorModalProps> = ({
  visible,
  editingWallet = null,
  currentBalance = 0,
  initialType,
  initialName,
  onClose,
  onSave,
}) => {
  const {
    formName,
    setFormName,
    formType,
    setFormType,
    formIcon,
    setFormIcon,
    formColor,
    setFormColor,
    formInitialBalance,
    setFormInitialBalance,
    formIsSecret,
    setFormIsSecret,
    errors,
    setErrors,
    isSubmitting,
    nameInputRef,
    balanceInputRef,
    handleSave,
    confirmExit,
  } = useWalletEditorModal({ visible, editingWallet, currentBalance, initialType, initialName, onClose, onSave });
  const { colors, spacing, currencySymbol } = useAppTheme();

  return (
    <Modal
      visible={visible}
      onClose={() => confirmExit(onClose)}
      title={editingWallet ? "Edit Account" : "New Account"}
      scrollable
      sheetStyle={{ maxHeight: "90%" }}
      footer={
        <View
          style={{
            flexDirection: "row",
            gap: 10,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.sm,
            paddingBottom: spacing.xs,
          }}>
          <Button
            title="Cancel"
            variant="secondary"
            disabled={isSubmitting}
            onPress={() => confirmExit(onClose)}
            style={{ flex: 1 }}
          />
          <Button
            title={editingWallet ? "Save Changes" : "Create Account"}
            variant="primary"
            loading={isSubmitting}
            disabled={isSubmitting}
            onPress={handleSave}
            style={{ flex: 1.5 }}
          />
        </View>
      }>
      {/* Live Preview */}
      <WalletPreview
        colors={colors}
        spacing={spacing}
        formIcon={formIcon}
        formColor={formColor}
        formName={formName}
        formType={formType}
      />

      {/* Name Input */}
      <Input
        ref={nameInputRef}
        label="Account Name"
        value={formName}
        onChangeText={(text) => {
          setFormName(text);
          if (errors.name) {
            setErrors((prev) => ({ ...prev, name: undefined }));
          }
        }}
        error={errors.name}
        placeholder="e.g. CIB Salary, Vodafone Cash, Cash Safe"
        returnKeyType="next"
        blurOnSubmit={false}
        onSubmitEditing={() => balanceInputRef.current?.focus()}
      />

      {/* Account Type */}
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: colors.onSurfaceVariant,
          marginBottom: 8,
        }}>
        Account Type
      </Text>
      <WalletTypePicker spacing={spacing} formType={formType} setFormType={setFormType} colors={colors} />

      {/* Secret Wallet Toggle */}
      <WalletPrivacyToggle
        formIsSecret={formIsSecret}
        setFormIsSecret={setFormIsSecret}
        setFormIcon={setFormIcon}
        colors={colors}
        spacing={spacing}
      />

      {/* Initial / Reconcile Balance */}
      <Input
        ref={balanceInputRef}
        label={
          editingWallet
            ? `Reconcile Balance (${currencySymbol.trim()})`
            : `Initial Balance (${currencySymbol.trim()})`
        }
        value={formInitialBalance}
        onChangeText={(text) => {
          setFormInitialBalance(text);
          if (errors.initialBalance) {
            setErrors((prev) => ({ ...prev, initialBalance: undefined }));
          }
        }}
        error={errors.initialBalance}
        hint={
          editingWallet
            ? 'Enter the actual current balance. An adjustment transaction named "Balance adjustment" will be created for the difference.'
            : "Starting balance for this account."
        }
        placeholder="0.00"
        keyboardType="decimal-pad"
        returnKeyType="done"
        onSubmitEditing={() => Keyboard.dismiss()}
        inputStyle={{ fontWeight: "700" }}
      />

      {/* Icon Picker Grid */}
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: colors.onSurfaceVariant,
          marginBottom: 8,
        }}>
        Custom Icon
      </Text>
      <WalletIconPicker spacing={spacing} formIcon={formIcon} setFormIcon={setFormIcon} colors={colors} />

      {/* Color Picker Palette */}
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: colors.onSurfaceVariant,
          marginBottom: 8,
        }}>
        Custom Color Theme
      </Text>
      <WalletColorPicker spacing={spacing} formColor={formColor} setFormColor={setFormColor} colors={colors} />
    </Modal>
  );
};

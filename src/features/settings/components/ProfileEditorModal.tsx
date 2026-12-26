import type { SettingsScreenController } from "../hooks/useSettingsScreen";

import { View, Text } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, Input, Modal } from "../../../shared/ui";

interface ProfileEditorModalProps {
  showProfileModal: SettingsScreenController["showProfileModal"];
  setShowProfileModal: SettingsScreenController["setShowProfileModal"];
  isGuest: SettingsScreenController["isGuest"];
  profileNameInput: SettingsScreenController["profileNameInput"];
  setProfileNameInput: SettingsScreenController["setProfileNameInput"];
  user: SettingsScreenController["user"];
  savingProfile: SettingsScreenController["savingProfile"];
  handleSaveProfile: SettingsScreenController["handleSaveProfile"];
}

export function ProfileEditorModal({
  showProfileModal,
  setShowProfileModal,
  isGuest,
  profileNameInput,
  setProfileNameInput,
  user,
  savingProfile,
  handleSaveProfile,
}: ProfileEditorModalProps) {
  const { colors, glass } = useAppTheme();

  return (
    <Modal
      visible={showProfileModal}
      onClose={() => setShowProfileModal(false)}
      title="Profile Information"
      autoHeight>
      <Text style={{ fontSize: 13.5, color: colors.onSurfaceVariant, marginBottom: 16 }}>
        {isGuest
          ? "Update your local guest display name."
          : "Update your account display name."}
      </Text>

      <Input
        label="Display Name"
        value={profileNameInput}
        onChangeText={setProfileNameInput}
        placeholder="Your Name"
        autoFocus
      />

      {!isGuest && user?.email ? (
        <View style={{ marginBottom: 12 }}>
          <Text
            style={{
              fontSize: 13,
              fontWeight: "600",
              color: colors.onSurfaceVariant,
              marginBottom: 6,
            }}>
            Account Email
          </Text>
          <View
            style={{
              backgroundColor: glass.inset,
              borderColor: glass.contentBorder,
              borderWidth: 1,
              borderRadius: 16,
              paddingHorizontal: 14,
              paddingVertical: 13,
              opacity: 0.72,
            }}>
            <Text style={{ color: colors.onSurfaceVariant, fontSize: 15 }}>
              {user.email}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}>
        <Button
          title="Cancel"
          variant="secondary"
          disabled={savingProfile}
          onPress={() => setShowProfileModal(false)}
          style={{ flex: 1 }}
        />
        <Button
          title="Save"
          variant="primary"
          loading={savingProfile}
          disabled={savingProfile}
          onPress={handleSaveProfile}
          style={{ flex: 1.2 }}
        />
      </View>
    </Modal>
  );
}

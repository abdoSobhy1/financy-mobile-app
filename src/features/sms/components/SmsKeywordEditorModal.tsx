import type { SmsDetectorSettingsScreenController } from "../hooks/useSmsDetectorSettingsScreen";

import { View, Text } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, Input, Modal } from "../../../shared/ui";

interface SmsKeywordEditorModalProps {
  activeGroup: SmsDetectorSettingsScreenController["activeGroup"];
  setActiveGroup: SmsDetectorSettingsScreenController["setActiveGroup"];
  newKeywordInput: SmsDetectorSettingsScreenController["newKeywordInput"];
  setNewKeywordInput: SmsDetectorSettingsScreenController["setNewKeywordInput"];
  handleAddKeyword: SmsDetectorSettingsScreenController["handleAddKeyword"];
}

export function SmsKeywordEditorModal({
  activeGroup,
  setActiveGroup,
  newKeywordInput,
  setNewKeywordInput,
  handleAddKeyword,
}: SmsKeywordEditorModalProps) {
  const { colors } = useAppTheme();

  return (
    <Modal
      visible={activeGroup !== null}
      onClose={() => setActiveGroup(null)}
      title={activeGroup ? `Add to ${activeGroup.title}` : "Add Keyword"}
      autoHeight>
      {activeGroup?.subtitle ? (
        <Text style={{ fontSize: 13.5, color: colors.onSurfaceVariant, marginBottom: 14 }}>
          {activeGroup.subtitle}
        </Text>
      ) : null}

      <Input
        value={newKeywordInput}
        onChangeText={setNewKeywordInput}
        placeholder={activeGroup?.placeholder}
        autoFocus
        autoCapitalize="none"
        returnKeyType="done"
        onSubmitEditing={handleAddKeyword}
      />

      <View style={{ flexDirection: "row", gap: 10, marginTop: 6 }}>
        <Button
          title="Cancel"
          variant="secondary"
          onPress={() => setActiveGroup(null)}
          style={{ flex: 1 }}
        />
        <Button
          title="Add Keyword"
          variant="primary"
          disabled={!newKeywordInput.trim()}
          onPress={handleAddKeyword}
          style={{ flex: 1.3 }}
        />
      </View>
    </Modal>
  );
}

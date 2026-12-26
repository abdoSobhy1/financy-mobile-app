import { AiConnectionStatus } from "./AiConnectionStatus";
import { AiProviderPicker } from "./AiProviderPicker";
import { GeminiQuotaPanel } from "./GeminiQuotaPanel";
import { AiApiKeyField } from "./AiApiKeyField";
import type { SettingsScreenController } from "../hooks/useSettingsScreen";

import { View, Text, TouchableOpacity, Linking } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Button, Modal } from "../../../shared/ui";

import { Ionicons } from "@expo/vector-icons";

interface AiSettingsModalProps {
  settings: SettingsScreenController;
}
export function AiSettingsModal({ settings }: AiSettingsModalProps) {
  const { colors, spacing } = useAppTheme();
  const {
    showAiModal,
    setShowAiModal,
    isOwner,
    aiStatus,
    selectedAiProvider,
    handleResetGeminiQuota,
    setSelectedAiProvider,
    setShowModelChain,
    showModelChain,
    geminiUsage,
    geminiFallbackModels,
    geminiModelMetadata,
    aiKeyInput,
    setAiKeyInput,
    showAiKeySecret,
    setShowAiKeySecret,
    handleTestAi,
    isTestingAi,
    handleSaveAiConfig,
  } = settings;

  return (
    <Modal
      visible={showAiModal}
      onClose={() => setShowAiModal(false)}
      title="Cloud AI Assistant"
      scrollable
      sheetStyle={{ maxHeight: "86%" }}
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
            onPress={() => setShowAiModal(false)}
            style={{ flex: 1 }}
          />
          <Button
            title="Save Key"
            variant="primary"
            onPress={handleSaveAiConfig}
            style={{ flex: 1.3 }}
          />
        </View>
      }>
      <Text style={{ fontSize: 13.5, color: colors.onSurfaceVariant, marginBottom: 14 }}>
        Receipt scanning, voice entry, and chat analysis
      </Text>

      {/* Active Status Banner */}
      <AiConnectionStatus
        isOwner={isOwner}
        aiStatus={aiStatus}
        colors={colors}
        selectedAiProvider={selectedAiProvider}
        handleResetGeminiQuota={handleResetGeminiQuota}
      />

      {/* Provider Selection */}
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: colors.onSurfaceVariant,
          marginBottom: 8,
          marginTop: 6,
        }}>
        Provider
      </Text>

      <AiProviderPicker
        selectedAiProvider={selectedAiProvider}
        setSelectedAiProvider={setSelectedAiProvider}
        colors={colors}
      />

      {/* Gemini Multi-Model Fallback Cascade Details (Owner Only) */}
      <GeminiQuotaPanel
        isOwner={isOwner}
        selectedAiProvider={selectedAiProvider}
        colors={colors}
        setShowModelChain={setShowModelChain}
        showModelChain={showModelChain}
        aiStatus={aiStatus}
        geminiUsage={geminiUsage}
        geminiFallbackModels={geminiFallbackModels}
        geminiModelMetadata={geminiModelMetadata}
        handleResetGeminiQuota={handleResetGeminiQuota}
      />

      {/* API Key Input (Never pre-populated with stored or bundled keys) */}
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: colors.onSurfaceVariant,
          marginBottom: 6,
        }}>
        {selectedAiProvider.charAt(0).toUpperCase() + selectedAiProvider.slice(1)} API key
      </Text>
      <AiApiKeyField
        colors={colors}
        aiKeyInput={aiKeyInput}
        setAiKeyInput={setAiKeyInput}
        selectedAiProvider={selectedAiProvider}
        showAiKeySecret={showAiKeySecret}
        setShowAiKeySecret={setShowAiKeySecret}
      />

      {/* Helpful link to get key */}
      <TouchableOpacity
        accessibilityRole="link"
        onPress={() => {
          if (selectedAiProvider === "gemini") {
            Linking.openURL("https://aistudio.google.com/app/apikey");
          } else if (selectedAiProvider === "groq") {
            Linking.openURL("https://console.groq.com/keys");
          } else {
            Linking.openURL("https://platform.openai.com/api-keys");
          }
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingVertical: 10,
          marginBottom: 12,
        }}>
        <Ionicons name="open-outline" size={14} color={colors.primary} />
        <Text
          style={{
            fontSize: 12.5,
            color: colors.primary,
            fontWeight: "600",
            marginLeft: 6,
            textDecorationLine: "underline",
          }}>
          {selectedAiProvider === "gemini"
            ? "Get a Gemini API key (Google AI Studio)"
            : selectedAiProvider === "groq"
              ? "Get a Groq API key (console.groq.com)"
              : "Get an OpenAI API key"}
        </Text>
      </TouchableOpacity>

      {/* Test Connection Button */}
      <Button
        title={isTestingAi ? "Testing Connection..." : "Test API Key"}
        variant="secondary"
        size="small"
        icon="flash-outline"
        loading={isTestingAi}
        disabled={isTestingAi}
        onPress={handleTestAi}
        fullWidth
        style={{ marginBottom: 8 }}
      />
    </Modal>
  );
}

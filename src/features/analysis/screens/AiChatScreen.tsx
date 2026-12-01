import React, { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AiChatBubble } from "../components/AiChatBubble";
import { AiChatHistoryModal } from "../components/AiChatHistoryModal";
import { useAiChatScreen } from "../hooks/useAiChatScreen";

export const AiChatScreen: React.FC = () => {
  const {
    periodFilter,
    language,
    setLanguage,
    includeSecretVaults,
    toggleIncludeSecretVaults,
    hasSecretWallets,
    sessions,
    activeSessionId,
    messages,
    showHistoryModal,
    setShowHistoryModal,
    inputText,
    setInputText,
    isSending,
    statusText,
    starterPrompts,
    isRecording,
    liveTranscript,
    voiceRepliesEnabled,
    speakingMessageId,
    loadingSpeechMessageId,
    sendMessage,
    handleRetryMessage,
    handleToggleVoiceRecording,
    handleCancelVoiceRecording,
    toggleVoiceReplies,
    handleToggleSpeakMessage,
    handleNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleClearAllSessions,
    handleGoBack,
  } = useAiChatScreen();

  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const listRef = useRef<FlatList<any>>(null);

  useEffect(() => {
    if (messages.length > 0 || isSending) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true });
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [messages.length, isSending]);

  const isArabicReply = language === "ar";
  const canSend = inputText.trim().length > 0 && !isSending && !isRecording;

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: colors.background, paddingTop: insets.top },
      ]}
    >
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />

      {/* Header (English UI Chrome) */}
      <View
        style={[
          styles.header,
          { borderBottomColor: colors.outlineVariant },
        ]}
      >
        <TouchableOpacity
          onPress={handleGoBack}
          style={styles.backButton}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={24} color={colors.onBackground} />
        </TouchableOpacity>

        <View style={styles.headerTitleWrap}>
          <View style={styles.titleRow}>
            <Ionicons name="sparkles" size={16} color={colors.primary} />
            <Text style={[styles.headerTitle, { color: colors.onBackground }]}>
              Financy AI
            </Text>
          </View>
          <Text
            style={[styles.headerSubtitle, { color: colors.onSurfaceVariant }]}
            numberOfLines={1}
          >
            {periodFilter} • Local data assistant
          </Text>
        </View>

        <View style={styles.headerActions}>
          {/* AI Reply Language Switcher (AR default / EN) */}
          <View
            style={[
              styles.langSwitch,
              {
                backgroundColor: colors.surfaceVariant,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <TouchableOpacity
              onPress={() => setLanguage("ar")}
              style={[
                styles.langBtn,
                language === "ar" && { backgroundColor: colors.primary },
              ]}
            >
              <Text
                style={[
                  styles.langText,
                  {
                    color:
                      language === "ar"
                        ? colors.onPrimary
                        : colors.onSurfaceVariant,
                  },
                ]}
              >
                AR
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setLanguage("en")}
              style={[
                styles.langBtn,
                language === "en" && { backgroundColor: colors.primary },
              ]}
            >
              <Text
                style={[
                  styles.langText,
                  {
                    color:
                      language === "en"
                        ? colors.onPrimary
                        : colors.onSurfaceVariant,
                  },
                ]}
              >
                EN
              </Text>
            </TouchableOpacity>
          </View>

          {/* Chat History Button */}
          <TouchableOpacity
            onPress={() => setShowHistoryModal(true)}
            disabled={isSending}
            accessibilityLabel="Chat history"
            style={[
              styles.iconBtn,
              { backgroundColor: colors.surfaceVariant },
            ]}
          >
            <Ionicons
              name="time-outline"
              size={18}
              color={colors.onSurface}
            />
            {sessions.length > 0 ? (
              <View
                style={[
                  styles.countDot,
                  { backgroundColor: colors.primary },
                ]}
              >
                <Text
                  style={[styles.countDotText, { color: colors.onPrimary }]}
                >
                  {sessions.length > 9 ? "9+" : sessions.length}
                </Text>
              </View>
            ) : null}
          </TouchableOpacity>

          {/* New Chat Button */}
          <TouchableOpacity
            onPress={handleNewChat}
            disabled={isSending || messages.length === 0}
            accessibilityLabel="Start new chat"
            style={[
              styles.iconBtn,
              {
                backgroundColor: colors.surfaceVariant,
                opacity: messages.length === 0 ? 0.45 : 1,
              },
            ]}
          >
            <Ionicons
              name="create-outline"
              size={18}
              color={colors.primary}
            />
          </TouchableOpacity>
        </View>
      </View>

      {/* Context & Voice Bar */}
      <View
        style={[
          styles.contextBar,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.outlineVariant,
          },
        ]}
      >
        {hasSecretWallets ? (
          <TouchableOpacity
            onPress={toggleIncludeSecretVaults}
            style={styles.contextPill}
          >
            <Ionicons
              name={
                includeSecretVaults
                  ? "lock-open-outline"
                  : "lock-closed-outline"
              }
              size={14}
              color={
                includeSecretVaults ? colors.primary : colors.onSurfaceVariant
              }
            />
            <Text
              style={[
                styles.contextBarText,
                {
                  color: includeSecretVaults
                    ? colors.primary
                    : colors.onSurfaceVariant,
                },
              ]}
            >
              {includeSecretVaults ? "Vaults included" : "Vaults hidden"}
            </Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.contextPill}>
            <Ionicons
              name="shield-checkmark-outline"
              size={14}
              color={colors.onSurfaceVariant}
            />
            <Text
              style={[
                styles.contextBarText,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Local SQLite verified
            </Text>
          </View>
        )}

        <TouchableOpacity
          onPress={toggleVoiceReplies}
          activeOpacity={0.75}
          style={[
            styles.voiceTogglePill,
            {
              backgroundColor: voiceRepliesEnabled
                ? colors.primaryContainer
                : colors.surfaceVariant,
            },
          ]}
        >
          <Ionicons
            name={
              voiceRepliesEnabled
                ? "volume-high-outline"
                : "volume-mute-outline"
            }
            size={14}
            color={
              voiceRepliesEnabled
                ? colors.onPrimaryContainer
                : colors.onSurfaceVariant
            }
          />
          <Text
            style={[
              styles.voiceToggleText,
              {
                color: voiceRepliesEnabled
                  ? colors.onPrimaryContainer
                  : colors.onSurfaceVariant,
              },
            ]}
          >
            {voiceRepliesEnabled ? "Voice reply: ON" : "Voice reply: OFF"}
          </Text>
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={0}
      >
        {/* Chat Feed / Empty Starter State */}
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[
            styles.listContent,
            messages.length === 0 && styles.emptyListContent,
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item, index }) => (
            <AiChatBubble
              message={item}
              showFollowUps={index === messages.length - 1 && !isSending}
              disabled={isSending}
              isSpeaking={speakingMessageId === item.id}
              isLoadingSpeech={loadingSpeechMessageId === item.id}
              onToggleSpeak={handleToggleSpeakMessage}
              onRetry={handleRetryMessage}
              onSelectFollowUp={(prompt) => sendMessage(prompt)}
            />
          )}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <View
                style={[
                  styles.heroIcon,
                  { backgroundColor: colors.primaryContainer },
                ]}
              >
                <Ionicons
                  name="sparkles"
                  size={28}
                  color={colors.onPrimaryContainer}
                />
              </View>
              <Text style={[styles.heroTitle, { color: colors.onBackground }]}>
                Ask Financy AI
              </Text>
              <Text
                style={[
                  styles.heroSubtitle,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Type or tap the mic to talk about your spending, budgets,
                wallets, debts, or trends. Replies are backed by exact local
                calculations ({isArabicReply ? "Arabic" : "English"}).
              </Text>

              <View style={styles.startersContainer}>
                <Text
                  style={[
                    styles.startersLabel,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  SUGGESTED QUESTIONS
                </Text>
                {starterPrompts.map((prompt, idx) => (
                  <TouchableOpacity
                    key={`starter_${idx}`}
                    activeOpacity={0.78}
                    disabled={isSending || isRecording}
                    onPress={() => sendMessage(prompt)}
                    style={[
                      styles.starterChip,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.outlineVariant,
                      },
                    ]}
                  >
                    <Ionicons
                      name="chatbubble-ellipses-outline"
                      size={16}
                      color={colors.primary}
                    />
                    <Text
                      style={[
                        styles.starterText,
                        {
                          color: colors.onBackground,
                          textAlign: isArabicReply ? "right" : "left",
                          writingDirection: isArabicReply ? "rtl" : "ltr",
                        },
                      ]}
                    >
                      {prompt}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          }
          ListFooterComponent={
            isSending ? (
              <View style={styles.thinkingRow}>
                <View
                  style={[
                    styles.thinkingAvatar,
                    { backgroundColor: colors.primaryContainer },
                  ]}
                >
                  <Ionicons
                    name="sparkles"
                    size={15}
                    color={colors.onPrimaryContainer}
                  />
                </View>
                <View
                  style={[
                    styles.thinkingBubble,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.outlineVariant,
                    },
                  ]}
                >
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text
                    style={[
                      styles.thinkingText,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    {statusText}
                  </Text>
                </View>
              </View>
            ) : null
          }
        />

        {/* Active Voice Recording Strip */}
        {isRecording ? (
          <View
            style={[
              styles.recordingStrip,
              {
                backgroundColor: colors.errorContainer,
                borderTopColor: colors.error,
              },
            ]}
          >
            <View style={styles.recordingLeft}>
              <View
                style={[styles.recordingDot, { backgroundColor: colors.error }]}
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.recordingTitle,
                    { color: colors.onErrorContainer },
                  ]}
                >
                  Listening ({isArabicReply ? "Arabic" : "English"})...
                </Text>
                {liveTranscript ? (
                  <Text
                    style={[
                      styles.recordingTranscript,
                      {
                        color: colors.onErrorContainer,
                        textAlign: isArabicReply ? "right" : "left",
                      },
                    ]}
                    numberOfLines={2}
                  >
                    {liveTranscript}
                  </Text>
                ) : (
                  <Text
                    style={[
                      styles.recordingHint,
                      { color: colors.onErrorContainer },
                    ]}
                  >
                    Speak naturally, then tap Send/Stop
                  </Text>
                )}
              </View>
            </View>

            <TouchableOpacity
              onPress={handleCancelVoiceRecording}
              style={styles.cancelRecBtn}
            >
              <Ionicons
                name="close"
                size={18}
                color={colors.onErrorContainer}
              />
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Composer Input Bar */}
        <View
          style={[
            styles.composerOuter,
            {
              backgroundColor: colors.surface,
              borderTopColor: colors.outlineVariant,
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
        >
          <View
            style={[
              styles.inputWrap,
              {
                backgroundColor: colors.background,
                borderColor: isRecording ? colors.error : colors.outlineVariant,
              },
            ]}
          >
            {/* Mic Button */}
            <TouchableOpacity
              onPress={handleToggleVoiceRecording}
              disabled={isSending}
              activeOpacity={0.8}
              accessibilityLabel={
                isRecording ? "Stop and send voice message" : "Speak to AI"
              }
              style={[
                styles.micButton,
                {
                  backgroundColor: isRecording
                    ? colors.error
                    : colors.surfaceVariant,
                },
              ]}
            >
              <Ionicons
                name={isRecording ? "stop" : "mic-outline"}
                size={19}
                color={isRecording ? colors.onError : colors.primary}
              />
            </TouchableOpacity>

            <TextInput
              value={isRecording ? liveTranscript : inputText}
              onChangeText={setInputText}
              placeholder={
                isRecording ? "Listening..." : "Ask about your finances..."
              }
              placeholderTextColor={colors.onSurfaceVariant}
              multiline
              maxLength={600}
              editable={!isSending && !isRecording}
              style={[
                styles.textInput,
                { color: colors.onBackground },
              ]}
              returnKeyType="send"
              blurOnSubmit={false}
              onSubmitEditing={() => {
                if (canSend) sendMessage();
              }}
            />

            <TouchableOpacity
              onPress={() =>
                isRecording ? handleToggleVoiceRecording() : sendMessage()
              }
              disabled={!canSend && !isRecording}
              activeOpacity={0.8}
              accessibilityLabel="Send message"
              style={[
                styles.sendButton,
                {
                  backgroundColor:
                    canSend || isRecording
                      ? colors.primary
                      : colors.surfaceVariant,
                },
              ]}
            >
              <Ionicons
                name="arrow-up"
                size={20}
                color={
                  canSend || isRecording
                    ? colors.onPrimary
                    : colors.onSurfaceVariant
                }
              />
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* Saved Conversations Modal */}
      <AiChatHistoryModal
        visible={showHistoryModal}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onClose={() => setShowHistoryModal(false)}
        onSelectSession={handleSelectSession}
        onNewChat={handleNewChat}
        onDeleteSession={handleDeleteSession}
        onClearAll={handleClearAllSessions}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: {
    flex: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  headerSubtitle: {
    fontSize: 11.5,
    marginTop: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  langSwitch: {
    flexDirection: "row",
    borderRadius: 999,
    borderWidth: 1,
    padding: 2,
  },
  langBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  langText: {
    fontSize: 11,
    fontWeight: "700",
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  countDot: {
    position: "absolute",
    top: -3,
    right: -3,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  countDotText: {
    fontSize: 9.5,
    fontWeight: "800",
  },
  contextBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  contextPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  contextBarText: {
    fontSize: 12,
    fontWeight: "500",
  },
  voiceTogglePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  voiceToggleText: {
    fontSize: 11.5,
    fontWeight: "700",
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 20,
  },
  emptyListContent: {
    flexGrow: 1,
    justifyContent: "center",
  },
  emptyWrap: {
    alignItems: "center",
    paddingVertical: 12,
  },
  heroIcon: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  heroTitle: {
    fontSize: 22,
    fontWeight: "800",
    marginBottom: 8,
  },
  heroSubtitle: {
    fontSize: 14.5,
    lineHeight: 22,
    textAlign: "center",
    paddingHorizontal: 12,
    marginBottom: 24,
  },
  startersContainer: {
    width: "100%",
    gap: 10,
  },
  startersLabel: {
    fontSize: 11.5,
    fontWeight: "700",
    letterSpacing: 0.8,
    marginBottom: 2,
  },
  starterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 16,
    borderWidth: 1,
  },
  starterText: {
    flex: 1,
    fontSize: 14.5,
    lineHeight: 21,
    fontWeight: "500",
  },
  thinkingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
    marginBottom: 10,
  },
  thinkingAvatar: {
    width: 30,
    height: 30,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  thinkingBubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 18,
    borderTopLeftRadius: 6,
    borderWidth: 1,
  },
  thinkingText: {
    fontSize: 14,
    fontWeight: "500",
  },
  recordingStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    gap: 10,
  },
  recordingLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  recordingDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  recordingTitle: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  recordingTranscript: {
    fontSize: 14,
    marginTop: 2,
  },
  recordingHint: {
    fontSize: 12,
    opacity: 0.85,
    marginTop: 1,
  },
  cancelRecBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  composerOuter: {
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inputWrap: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 6,
  },
  micButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  textInput: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 22,
    maxHeight: 110,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  sendButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
});

export default AiChatScreen;

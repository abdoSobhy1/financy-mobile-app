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
import { useAiChatScreen } from "../hooks/useAiChatScreen";

export const AiChatScreen: React.FC = () => {
  const {
    periodFilter,
    language,
    setLanguage,
    includeSecretVaults,
    toggleIncludeSecretVaults,
    hasSecretWallets,
    messages,
    inputText,
    setInputText,
    isSending,
    statusText,
    starterPrompts,
    sendMessage,
    handleClearChat,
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
  const canSend = inputText.trim().length > 0 && !isSending;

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

          {messages.length > 0 ? (
            <TouchableOpacity
              onPress={handleClearChat}
              disabled={isSending}
              accessibilityLabel="Clear chat history"
              style={[
                styles.iconBtn,
                { backgroundColor: colors.surfaceVariant },
              ]}
            >
              <Ionicons
                name="trash-outline"
                size={17}
                color={colors.onSurfaceVariant}
              />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* Privacy Context Bar */}
      {hasSecretWallets ? (
        <View
          style={[
            styles.contextBar,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.outlineVariant,
            },
          ]}
        >
          <TouchableOpacity
            onPress={toggleIncludeSecretVaults}
            style={styles.privacyRow}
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
              {includeSecretVaults
                ? "Secret vaults included in answers (tap to hide)"
                : "Secret vaults excluded from answers (tap to include)"}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 0 : 0}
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
                Ask anything about your spending, budgets, wallets, debts, or
                multi-month trends. Answers are backed by exact local
                calculations (AI replies in{" "}
                {isArabicReply ? "Arabic" : "English"}).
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
                    disabled={isSending}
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
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <TextInput
              value={inputText}
              onChangeText={setInputText}
              placeholder="Ask about your finances..."
              placeholderTextColor={colors.onSurfaceVariant}
              multiline
              maxLength={600}
              editable={!isSending}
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
              onPress={() => sendMessage()}
              disabled={!canSend}
              activeOpacity={0.8}
              accessibilityLabel="Send message"
              style={[
                styles.sendButton,
                {
                  backgroundColor: canSend
                    ? colors.primary
                    : colors.surfaceVariant,
                },
              ]}
            >
              <Ionicons
                name="arrow-up"
                size={20}
                color={canSend ? colors.onPrimary : colors.onSurfaceVariant}
              />
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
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
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  backButton: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: {
    flex: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 19,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  headerSubtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  langSwitch: {
    flexDirection: "row",
    borderRadius: 999,
    borderWidth: 1,
    padding: 2,
  },
  langBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  langText: {
    fontSize: 11.5,
    fontWeight: "700",
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  contextBar: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  privacyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  contextBarText: {
    fontSize: 12,
    fontWeight: "500",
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
  composerOuter: {
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inputWrap: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderRadius: 24,
    borderWidth: 1,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
    gap: 8,
  },
  textInput: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 22,
    maxHeight: 110,
    paddingVertical: 6,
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

import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeIn,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { BlurTargetView } from "expo-blur";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AnimatedPressable, BlurSurface } from "../../../shared/ui";
import { triggerHaptic, type HapticStyle } from "../../../shared/utils";
import { CategoryCreationModal } from "../../categories/components/CategoryCreationModal";
import { VoiceEntryEditorModal } from "../../voice/components/VoiceEntryEditorModal";
import { AiChatBubble } from "../components/AiChatBubble";
import { AiChatDrawer } from "../components/AiChatDrawer";
import { AiMemoryModal } from "../components/AiMemoryModal";
import { AiModelPickerModal } from "../components/AiModelPickerModal";
import { AiVoicePickerModal } from "../components/AiVoicePickerModal";
import { useAiChatScreen } from "../hooks/useAiChatScreen";

function formatRecTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export const AiChatScreen: React.FC = () => {
  const {
    periodFilter,
    setPeriodFilter,
    language,
    includeSecretVaults,
    toggleIncludeSecretVaults,
    hasSecretWallets,
    sessions,
    activeSessionId,
    messages,
    showDrawer,
    setShowDrawer,
    showVoicePicker,
    setShowVoicePicker,
    handleCloseVoicePicker,
    showModelPicker,
    setShowModelPicker,
    showMemoryModal,
    setShowMemoryModal,
    liveVoiceSupported,
    startLiveVoiceSession,
    memories,
    handleAddManualMemory,
    handleDeleteMemory,
    handleClearAllMemories,
    selectedModelId,
    selectedModelLabel,
    modelChoices,
    handleSelectModel,
    confirmingProposalMessageId,
    handleConfirmProposedActions,
    handleCancelProposedActions,
    editingProposalIndex,
    editingProposalItems,
    proposalEditData,
    setProposalEditData,
    showCreateCategoryModal,
    setShowCreateCategoryModal,
    categoriesMap,
    categoryIds,
    budgetsMap,
    budgetIds,
    visibleEditorWallets,
    handleEditProposedAction,
    handleSetProposalEditorIndex,
    handleSaveProposedActionEdit,
    handleQuickCreateCategory,
    quotaSummary,
    inputText,
    setInputText,
    isSending,
    statusText,
    streamingMessageId,
    starterPrompts,
    isRecording,
    recordingSeconds,
    voiceRepliesEnabled,
    voiceOptions,
    cachedSampleKeys,
    selectedVoiceName,
    previewingVoiceName,
    handleSelectVoice,
    playingMessageId,
    streamingVoiceMessageId,
    loadingSpeechMessageId,
    playbackPositionMs,
    playbackDurationMs,
    sendMessage,
    handleRetryMessage,
    handleToggleVoiceRecording,
    handleCancelVoiceRecording,
    toggleVoiceReplies,
    handleTogglePlayVoice,
    handleSeekVoice,
    handleSkipVoice,
    handleNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleClearAllSessions,
    handleResetQuota,
    handleGoBack,
  } = useAiChatScreen();

  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { width: screenWidth } = useWindowDimensions();
  const listRef = useRef<FlatList<any>>(null);
  const chatFeedBlurRef = useRef<View | null>(null);

  // Layered Sheet-Over-Drawer (~78%): Drawer sits anchored underneath while the main chat
  // screen floats on top as an elevated rounded card sliding off to reveal it.
  const drawerWidth = Math.min(Math.round(screenWidth * 0.78), 330);
  const drawerProgress = useSharedValue(0);
  const dragStartProgress = useSharedValue(0);
  const dragCrossedThreshold = useSharedValue(0);

  const fireDrawerHapticJS = useCallback((style: HapticStyle) => {
    triggerHaptic(style);
  }, []);

  const animateDrawer = useCallback(
    (open: boolean) => {
      if (open) {
        Keyboard.dismiss();
      }
      if (open !== showDrawer) {
        triggerHaptic("medium");
      }
      setShowDrawer(open);
      drawerProgress.value = withTiming(open ? 1 : 0, {
        duration: 240,
        easing: Easing.out(Easing.cubic),
      });
    },
    [drawerProgress, setShowDrawer, showDrawer],
  );

  // Sync programmatic drawer state changes (e.g. Clear All closing drawer)
  useEffect(() => {
    drawerProgress.value = withTiming(showDrawer ? 1 : 0, {
      duration: 240,
      easing: Easing.out(Easing.cubic),
    });
  }, [showDrawer, drawerProgress]);

  // Handle Android hardware Back button: close drawer first if open
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (showDrawer) {
        animateDrawer(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [showDrawer, animateDrawer]);

  const dismissKeyboardJS = useCallback(() => {
    Keyboard.dismiss();
  }, []);

  const syncDrawerOpenJS = useCallback(
    (open: boolean) => {
      setShowDrawer(open);
    },
    [setShowDrawer],
  );

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-14, 14])
        .failOffsetY([-20, 20])
        .onBegin(() => {
          dragStartProgress.value = drawerProgress.value;
          dragCrossedThreshold.value = 0;
        })
        .onStart((e) => {
          if (dragStartProgress.value < 0.5 && e.translationX > 0) {
            runOnJS(dismissKeyboardJS)();
          }
        })
        .onUpdate((e) => {
          const next = Math.min(
            1,
            Math.max(0, dragStartProgress.value + e.translationX / drawerWidth),
          );
          drawerProgress.value = next;

          const openingFromClosed = dragStartProgress.value < 0.5;
          if (openingFromClosed) {
            if (next >= 0.32 && dragCrossedThreshold.value === 0) {
              dragCrossedThreshold.value = 1;
              runOnJS(fireDrawerHapticJS)("tick");
            } else if (next < 0.22 && dragCrossedThreshold.value === 1) {
              dragCrossedThreshold.value = 0;
              runOnJS(fireDrawerHapticJS)("tick");
            }
          } else {
            if (next <= 0.68 && dragCrossedThreshold.value === 0) {
              dragCrossedThreshold.value = 1;
              runOnJS(fireDrawerHapticJS)("tick");
            } else if (next > 0.78 && dragCrossedThreshold.value === 1) {
              dragCrossedThreshold.value = 0;
              runOnJS(fireDrawerHapticJS)("tick");
            }
          }
        })
        .onEnd((e) => {
          const wasOpen = dragStartProgress.value >= 0.5;
          const shouldOpen =
            e.velocityX > 550
              ? true
              : e.velocityX < -550
                ? false
                : drawerProgress.value > 0.32;
          if (shouldOpen !== wasOpen && dragCrossedThreshold.value === 0) {
            runOnJS(fireDrawerHapticJS)("medium");
          }
          drawerProgress.value = withTiming(shouldOpen ? 1 : 0, {
            duration: 220,
            easing: Easing.out(Easing.cubic),
          });
          runOnJS(syncDrawerOpenJS)(shouldOpen);
        }),
    [
      drawerProgress,
      dragStartProgress,
      dragCrossedThreshold,
      drawerWidth,
      dismissKeyboardJS,
      fireDrawerHapticJS,
      syncDrawerOpenJS,
    ],
  );

  // Back layer: Drawer stays anchored underneath with subtle depth reveal (NOT sliding side-by-side)
  const drawerAnimatedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(drawerProgress.value, [0, 0.25, 1], [0.4, 0.85, 1]),
    transform: [
      { translateX: interpolate(drawerProgress.value, [0, 1], [-22, 0]) },
      { scale: interpolate(drawerProgress.value, [0, 1], [0.96, 1]) },
    ],
  }));

  // Top floating layer: Main Chat Screen sits ABOVE the drawer with elevation, scale & rounded corners
  const chatOuterAnimatedStyle = useAnimatedStyle(() => {
    const p = drawerProgress.value;
    return {
      transform: [
        { translateX: p * drawerWidth },
        { scale: interpolate(p, [0, 1], [1, 0.94]) },
      ],
      borderRadius: p * 28,
      borderWidth: p > 0.01 ? StyleSheet.hairlineWidth : 0,
      elevation: p * 24,
      shadowOpacity: p * 0.42,
    };
  });

  const chatInnerAnimatedStyle = useAnimatedStyle(() => ({
    borderRadius: drawerProgress.value * 28,
  }));

  const scrimAnimatedStyle = useAnimatedStyle(() => ({
    opacity: drawerProgress.value * 0.36,
  }));

  const lastMessageLen = messages[messages.length - 1]?.text?.length || 0;
  useEffect(() => {
    if (messages.length > 0 || isSending) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [messages.length, lastMessageLen, isSending]);

  const isArabicReply = language === "ar";
  const canSend = inputText.trim().length > 0 && !isSending && !isRecording;

  const drawerBackdropBg = isDark ? "#000000" : colors.surfaceVariant;

  return (
    <GestureDetector gesture={panGesture}>
      <View style={[styles.viewport, { backgroundColor: drawerBackdropBg }]}>
        <StatusBar
          barStyle={isDark ? "light-content" : "dark-content"}
          backgroundColor="transparent"
          translucent
        />

        {/* Layer 1 (Back Layer): Drawer anchored underneath */}
        <Animated.View
          pointerEvents={showDrawer ? "auto" : "none"}
          style={[
            styles.fullScreenLayer,
            styles.drawerLayer,
            { width: drawerWidth },
            drawerAnimatedStyle,
          ]}
        >
          <AiChatDrawer
            sessions={sessions}
            activeSessionId={activeSessionId}
            periodFilter={periodFilter}
            quota={quotaSummary}
            selectedVoiceName={selectedVoiceName}
            selectedModelLabel={selectedModelLabel}
            memoryCount={memories.length}
            onClose={() => animateDrawer(false)}
            onSelectSession={handleSelectSession}
            onSelectPeriod={setPeriodFilter}
            onOpenVoicePicker={() => setShowVoicePicker(true)}
            onOpenModelPicker={() => setShowModelPicker(true)}
            onOpenMemory={() => setShowMemoryModal(true)}
            onNewChat={handleNewChat}
            onDeleteSession={handleDeleteSession}
            onClearAll={handleClearAllSessions}
            onResetQuota={handleResetQuota}
            onExitChat={handleGoBack}
          />
        </Animated.View>

        {/* Layer 2 (Elevated Top Sheet): Main Financy AI Chat Screen floating over the Drawer */}
        <Animated.View
          style={[
            styles.fullScreenLayer,
            styles.chatSheetShadow,
            {
              width: screenWidth,
              backgroundColor: colors.background,
              borderColor: colors.outlineVariant,
            },
            chatOuterAnimatedStyle,
          ]}
        >
          <Animated.View
            style={[
              styles.chatSheetInner,
              {
                backgroundColor: colors.background,
              },
              chatInnerAnimatedStyle,
            ]}
          >
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            keyboardVerticalOffset={0}
          >
            {/* Normal Solid Top Header + Context Bar */}
            <View
              style={{
                paddingTop: insets.top,
                backgroundColor: colors.background,
              }}
            >
              <View
                style={[
                  styles.header,
                  { borderBottomColor: colors.outlineVariant },
                ]}
              >
                <AnimatedPressable
                  scaleTo={0.96}
                  haptic="tick"
                  onPress={() => animateDrawer(true)}
                  style={styles.headerNavBtn}
                  accessibilityLabel="Open recent chats drawer"
                >
                  <Ionicons name="menu" size={24} color={colors.onBackground} />
                </AnimatedPressable>

                <AnimatedPressable
                  scaleTo={0.96}
                  haptic="tick"
                  onPress={handleGoBack}
                  style={styles.headerNavBtn}
                  accessibilityLabel="Go back"
                >
                  <Ionicons
                    name="arrow-back"
                    size={21}
                    color={colors.onSurfaceVariant}
                  />
                </AnimatedPressable>

                <View style={styles.headerTitleWrap}>
                  <View style={styles.titleRow}>
                    <Ionicons name="sparkles" size={16} color={colors.primary} />
                    <Text
                      style={[styles.headerTitle, { color: colors.onBackground }]}
                    >
                      Financy AI
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.headerSubtitle,
                      { color: colors.onSurfaceVariant },
                    ]}
                    numberOfLines={1}
                  >
                    {periodFilter} • Local data assistant
                  </Text>
                </View>

                <View style={styles.headerActions}>
                  <AnimatedPressable
                    scaleTo={0.97}
                    haptic="tick"
                    onPress={() => setShowModelPicker(true)}
                    accessibilityLabel="Switch AI model"
                    style={[
                      styles.modelChipBtn,
                      {
                        backgroundColor: colors.surfaceVariant,
                        borderColor: colors.outlineVariant,
                      },
                    ]}
                  >
                    <Ionicons
                      name="sparkles-outline"
                      size={13}
                      color={colors.primary}
                    />
                    <Text
                      style={[
                        styles.modelChipText,
                        { color: colors.onBackground },
                      ]}
                      numberOfLines={1}
                    >
                      {selectedModelLabel}
                    </Text>
                    <Ionicons
                      name="chevron-down"
                      size={13}
                      color={colors.onSurfaceVariant}
                    />
                  </AnimatedPressable>

                  <AnimatedPressable
                    scaleTo={0.96}
                    haptic="tick"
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
                  </AnimatedPressable>
                </View>
              </View>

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
                        includeSecretVaults
                          ? colors.primary
                          : colors.onSurfaceVariant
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

                <AnimatedPressable
                  scaleTo={0.97}
                  haptic="tick"
                  onPress={toggleVoiceReplies}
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
                </AnimatedPressable>
              </View>
            </View>

            {/* Chat Feed wrapped in BlurTargetView so the floating bottom composer blurs messages live */}
            <View style={{ flex: 1 }}>
            <BlurTargetView
              ref={chatFeedBlurRef}
              style={{ flex: 1, backgroundColor: colors.background }}
            >
              <FlatList
                ref={listRef}
                data={messages}
                keyExtractor={(item) => item.id}
                contentContainerStyle={[
                  styles.listContent,
                  {
                    paddingBottom: Math.max(insets.bottom, 12) + 86,
                  },
                  messages.length === 0 && styles.emptyListContent,
                ]}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item, index }) => {
                  const isLast = index === messages.length - 1;
                  const isPlayingThis = playingMessageId === item.id;
                  const isStreamingThisText = streamingMessageId === item.id;
                  const isStreamingThisVoice =
                    streamingVoiceMessageId === item.id;
                  return (
                    <Animated.View
                      entering={FadeIn.duration(180)}
                    >
                      <AiChatBubble
                    message={item}
                    isLastMessage={isLast}
                    showFollowUps={
                      isLast && !isSending && !isStreamingThisText
                    }
                    disabled={isSending}
                    isStreamingText={isStreamingThisText}
                    isStreamingVoice={isStreamingThisVoice}
                    isPlayingAudio={isPlayingThis}
                    isLoadingSpeech={loadingSpeechMessageId === item.id}
                    isConfirmingProposal={
                      confirmingProposalMessageId === item.id
                    }
                    playbackPositionMs={
                      isPlayingThis ? playbackPositionMs : 0
                    }
                    playbackDurationMs={
                      isPlayingThis
                        ? playbackDurationMs
                        : item.audioDurationMs || 0
                    }
                    onTogglePlayVoice={handleTogglePlayVoice}
                    onSeekVoice={handleSeekVoice}
                    onSkipVoice={handleSkipVoice}
                    onRetry={handleRetryMessage}
                    onEditProposalAction={handleEditProposedAction}
                    onConfirmProposal={handleConfirmProposedActions}
                    onCancelProposal={handleCancelProposedActions}
                    onSelectFollowUp={(prompt) => sendMessage(prompt)}
                      />
                    </Animated.View>
                  );
                }}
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
                  <Text
                    style={[styles.heroTitle, { color: colors.onBackground }]}
                  >
                    Ask Financy AI
                  </Text>
                  <Text
                    style={[
                      styles.heroSubtitle,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    Ask about your finances or describe expenses to log them
                    after your approval. Replies automatically match your
                    language.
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
                      <Animated.View
                        key={`starter_${idx}`}
                        entering={FadeIn.delay(idx * 40).duration(180)}
                        style={{ width: "100%" }}
                      >
                        <AnimatedPressable
                          scaleTo={0.98}
                          haptic="key"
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
                        </AnimatedPressable>
                      </Animated.View>
                    ))}
                  </View>
                </View>
              }
              ListFooterComponent={
                isSending && !streamingMessageId ? (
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
            </BlurTargetView>

            {/* Floating Bottom Recording Strip + Blurred Composer Bar */}
            <View
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: 20,
              }}
            >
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
                    style={[
                      styles.recordingDot,
                      { backgroundColor: colors.error },
                    ]}
                  />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[
                        styles.recordingTitle,
                        { color: colors.onErrorContainer },
                      ]}
                    >
                      Recording voice note • {formatRecTime(recordingSeconds)}
                    </Text>
                    <Text
                      style={[
                        styles.recordingHint,
                        { color: colors.onErrorContainer },
                      ]}
                    >
                      Speak naturally — tap Send when done
                    </Text>
                  </View>
                </View>

                <TouchableOpacity
                  onPress={handleCancelVoiceRecording}
                  style={styles.cancelRecBtn}
                  accessibilityLabel="Cancel voice recording"
                >
                  <Ionicons
                    name="trash-outline"
                    size={18}
                    color={colors.onErrorContainer}
                  />
                </TouchableOpacity>
              </View>
            ) : null}

            {/* Blurred Floating Composer Input Bar */}
            <BlurSurface
              target={chatFeedBlurRef}
              targetKey="ai_chat_composer"
              intensity={66}
              blurReductionFactor={2}
              overlayColor={
                isDark ? "rgba(8, 12, 14, 0.44)" : "rgba(255, 255, 255, 0.48)"
              }
              style={[
                styles.composerOuter,
                {
                  backgroundColor: "transparent",
                  borderTopColor: colors.outlineVariant,
                  paddingBottom: Math.max(insets.bottom, 12),
                },
              ]}
            >
              <View
                style={[
                  styles.inputWrap,
                  {
                    backgroundColor: isDark
                      ? "rgba(255, 255, 255, 0.08)"
                      : "rgba(255, 255, 255, 0.65)",
                    borderColor: isRecording
                      ? colors.error
                      : colors.outlineVariant,
                  },
                ]}
              >
                <TouchableOpacity
                  onPress={handleToggleVoiceRecording}
                  disabled={isSending}
                  activeOpacity={0.8}
                  accessibilityLabel={
                    isRecording
                      ? "Stop and send voice note"
                      : "Record voice note"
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
                  value={
                    isRecording
                      ? `Recording ${formatRecTime(recordingSeconds)}...`
                      : inputText
                  }
                  onChangeText={setInputText}
                  placeholder="Ask about your finances..."
                  placeholderTextColor={colors.onSurfaceVariant}
                  multiline
                  maxLength={600}
                  editable={!isSending && !isRecording}
                  textAlignVertical="center"
                  style={[
                    styles.textInput,
                    {
                      color: isRecording ? colors.error : colors.onBackground,
                    },
                  ]}
                  returnKeyType="send"
                  blurOnSubmit={false}
                  onSubmitEditing={() => {
                    if (canSend) sendMessage();
                  }}
                />

                {liveVoiceSupported && !isRecording && !canSend ? (
                  <TouchableOpacity
                    onPress={startLiveVoiceSession}
                    disabled={isSending}
                    activeOpacity={0.8}
                    accessibilityLabel="Start Gemini Live voice conversation"
                    style={[
                      styles.sendButton,
                      {
                        backgroundColor: colors.primaryContainer,
                      },
                    ]}
                  >
                    <Ionicons
                      name="radio-outline"
                      size={20}
                      color={colors.primary}
                    />
                  </TouchableOpacity>
                ) : (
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
                )}
              </View>
            </BlurSurface>
            </View>
            </View>
          </KeyboardAvoidingView>

          {/* Dimmed tap-to-close scrim over the peeking chat screen when drawer is open */}
          <Animated.View
            pointerEvents={showDrawer ? "auto" : "none"}
            style={[styles.chatScrim, scrimAnimatedStyle]}
          >
            <TouchableOpacity
              style={{ flex: 1 }}
              activeOpacity={1}
              onPress={() => animateDrawer(false)}
              accessibilityLabel="Close drawer"
            />
          </Animated.View>
          </Animated.View>
        </Animated.View>

        <AiVoicePickerModal
          visible={showVoicePicker}
          voiceOptions={voiceOptions}
          selectedVoiceName={selectedVoiceName}
          previewingVoiceName={previewingVoiceName}
          cachedSampleKeys={cachedSampleKeys}
          onSelectVoice={handleSelectVoice}
          onClose={handleCloseVoicePicker}
        />

        <AiModelPickerModal
          visible={showModelPicker}
          models={modelChoices}
          selectedModelId={selectedModelId}
          onSelectModel={handleSelectModel}
          onClose={() => setShowModelPicker(false)}
        />

        <AiMemoryModal
          visible={showMemoryModal}
          memories={memories}
          onAddMemory={handleAddManualMemory}
          onDeleteMemory={handleDeleteMemory}
          onClearAll={handleClearAllMemories}
          onClose={() => setShowMemoryModal(false)}
        />

        <VoiceEntryEditorModal
          editingIndex={editingProposalIndex}
          setEditingIndex={handleSetProposalEditorIndex}
          parsedTransactions={editingProposalItems}
          editData={proposalEditData}
          setEditData={setProposalEditData}
          categoryIds={categoryIds}
          categoriesMap={categoriesMap}
          setShowCreateCategoryModal={setShowCreateCategoryModal}
          budgetIds={budgetIds}
          budgetsMap={budgetsMap}
          wallets={visibleEditorWallets}
          saveEdit={handleSaveProposedActionEdit}
        />

        <CategoryCreationModal
          visible={showCreateCategoryModal}
          onClose={() => setShowCreateCategoryModal(false)}
          onCreateCategory={handleQuickCreateCategory}
          type={proposalEditData.type}
        />
      </View>
    </GestureDetector>
  );
};

const styles = StyleSheet.create({
  viewport: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: "#000000",
  },
  fullScreenLayer: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
  },
  drawerLayer: {
    zIndex: 1,
  },
  chatSheetShadow: {
    zIndex: 10,
    shadowColor: "#000000",
    shadowOffset: { width: -10, height: 4 },
    shadowRadius: 24,
  },
  chatSheetInner: {
    flex: 1,
    overflow: "hidden",
  },
  chatScrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "#000000",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  headerNavBtn: {
    width: 34,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: {
    flex: 1,
    marginLeft: 2,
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
  modelChipBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 118,
  },
  modelChipText: {
    fontSize: 12,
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
    fontSize: 13,
    fontWeight: "700",
  },
  recordingHint: {
    fontSize: 12,
    opacity: 0.88,
    marginTop: 1,
  },
  cancelRecBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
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
    alignItems: "center",
    borderRadius: 26,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 5,
    gap: 6,
    minHeight: 48,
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
    lineHeight: 20,
    minHeight: 38,
    maxHeight: 110,
    paddingTop: 0,
    paddingBottom: 0,
    paddingHorizontal: 6,
    includeFontPadding: false,
    textAlignVertical: "center",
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

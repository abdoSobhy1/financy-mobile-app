import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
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
  useAnimatedKeyboard,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { BlurTargetView } from "expo-blur";
import { RADIUS, useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, AnimatedPressable, BlurSurface, IconChip } from "../../../shared/ui";
import { getNativeLiquidGlass } from "../../../shared/ui/BlurSurface";
import { triggerHaptic, type HapticStyle } from "../../../shared/utils";
import { CategoryCreationModal } from "../../categories/components/CategoryCreationModal";
import { VoiceEntryEditorModal } from "../../voice/components/VoiceEntryEditorModal";
import { AiChatBubble } from "../components/AiChatBubble";
import { AiChatDrawer } from "../components/AiChatDrawer";
import { AiMemoryModal } from "../components/AiMemoryModal";
import {
  AiImagePreviewModal,
  AiImageSourceModal,
  AiMessageMenuModal,
} from "../components/AiMessageMenuModal";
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
    canUseAi,
    isGuest,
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
    regeneratingMessageId,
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
    handleSwitchMessageVersion,
    attachedImages,
    maxImagesPerMessage,
    isPreparingImage,
    showImageSourceModal,
    setShowImageSourceModal,
    editingMessageId,
    messageMenuTarget,
    handleOpenImagePicker,
    handlePickChatImage,
    handleRemoveAttachedImage,
    handleCancelEditMessage,
    handleOpenMessageMenu,
    handleDismissMessageMenu,
    handleSelectMessageMenuAction,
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
  // Edge-to-edge Android does not resize the window for the keyboard, and
  // KeyboardAvoidingView "height" only reacts to the late keyboardDidShow
  // event, leaving the composer hidden behind the keyboard for moments.
  // Drive both the floating composer and a bottom spacer below the FlatList
  // frame-by-frame from the IME animation so neither composer nor messages
  // are obscured.
  const keyboard = useAnimatedKeyboard();
  const composerKeyboardStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateY:
          Platform.OS === "android"
            ? -Math.max(0, keyboard.height.value - insets.bottom)
            : 0,
      },
    ],
  }));
  const androidKeyboardSpacerStyle = useAnimatedStyle(() => ({
    height:
      Platform.OS === "android"
        ? Math.max(0, keyboard.height.value - insets.bottom)
        : 0,
  }));
  const { colors, glass, glow, isDark } = useAppTheme();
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

  const keyExtractor = useCallback((item: any) => item.id, []);

  const handleSelectFollowUp = useCallback(
    (prompt: string) => {
      sendMessage(prompt);
    },
    [sendMessage],
  );

  const handlePressImage = useCallback((uris: string[], imgIdx: number) => {
    setImagePreview({ uris, index: imgIdx });
  }, []);

  const renderChatItem = useCallback(
    ({ item, index }: { item: any; index: number }) => {
      const isLast = index === messages.length - 1;
      const isPlayingThis = playingMessageId === item.id;
      const isStreamingThisText = streamingMessageId === item.id;
      const isStreamingThisVoice = streamingVoiceMessageId === item.id;
      return (
        <Animated.View entering={FadeIn.duration(180)}>
          <AiChatBubble
            message={item}
            isLastMessage={isLast}
            showFollowUps={
              isLast &&
              !isSending &&
              !isStreamingThisText &&
              regeneratingMessageId !== item.id
            }
            disabled={isSending}
            isStreamingText={isStreamingThisText}
            isRegenerating={regeneratingMessageId === item.id}
            regeneratingStatusText={statusText}
            isStreamingVoice={isStreamingThisVoice}
            isPlayingAudio={isPlayingThis}
            isLoadingSpeech={loadingSpeechMessageId === item.id}
            isConfirmingProposal={confirmingProposalMessageId === item.id}
            playbackPositionMs={isPlayingThis ? playbackPositionMs : 0}
            playbackDurationMs={
              isPlayingThis ? playbackDurationMs : item.audioDurationMs || 0
            }
            onTogglePlayVoice={handleTogglePlayVoice}
            onSeekVoice={handleSeekVoice}
            onSkipVoice={handleSkipVoice}
            onRetry={handleRetryMessage}
            onSwitchVersion={handleSwitchMessageVersion}
            onLongPress={handleOpenMessageMenu}
            onEditProposalAction={handleEditProposedAction}
            onConfirmProposal={handleConfirmProposedActions}
            onCancelProposal={handleCancelProposedActions}
            onSelectFollowUp={handleSelectFollowUp}
            onPressImage={handlePressImage}
          />
        </Animated.View>
      );
    },
    [
      messages.length,
      playingMessageId,
      streamingMessageId,
      streamingVoiceMessageId,
      isSending,
      regeneratingMessageId,
      statusText,
      loadingSpeechMessageId,
      confirmingProposalMessageId,
      playbackPositionMs,
      playbackDurationMs,
      handleTogglePlayVoice,
      handleSeekVoice,
      handleSkipVoice,
      handleRetryMessage,
      handleSwitchMessageVersion,
      handleOpenMessageMenu,
      handleEditProposedAction,
      handleConfirmProposedActions,
      handleCancelProposedActions,
      handleSelectFollowUp,
      handlePressImage,
    ],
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

  const [imagePreview, setImagePreview] = useState<{
    uris: string[];
    index: number;
  } | null>(null);

  const isArabicReply = language === "ar";
  const canSend =
    (inputText.trim().length > 0 || attachedImages.length > 0) &&
    !isSending &&
    !isRecording &&
    !isPreparingImage;

  const drawerBackdropBg = isDark ? colors.background : colors.surfaceVariant;
  const ChatBackdropTarget = getNativeLiquidGlass() ? View : BlurTargetView;

  if (!canUseAi) {
    return (
      <View
        style={[
          styles.viewport,
          {
            backgroundColor: colors.background,
            paddingTop: insets.top,
            paddingBottom: insets.bottom + 24,
            paddingHorizontal: 24,
            justifyContent: "center",
            alignItems: "center",
          },
        ]}
      >
        <StatusBar
          barStyle={isDark ? "light-content" : "dark-content"}
          backgroundColor="transparent"
          translucent
        />
        <Ionicons
          name="lock-closed-outline"
          size={40}
          color={colors.onSurfaceVariant}
          style={{ marginBottom: 14 }}
        />
        <Text
          style={{
            fontSize: 20,
            fontWeight: "700",
            color: colors.onBackground,
            textAlign: "center",
            marginBottom: 8,
          }}
        >
          {isGuest ? "Sign in required for Financy AI" : "Financy AI unavailable"}
        </Text>
        <Text
          style={{
            fontSize: 14,
            lineHeight: 20,
            color: colors.onSurfaceVariant,
            textAlign: "center",
            marginBottom: 24,
            maxWidth: 320,
          }}
        >
          {isGuest
            ? "Guest mode keeps your data offline on this device and does not include Financy AI. Sign in with an account from Settings to use AI features."
            : "Configure an AI provider in Settings to use Financy AI."}
        </Text>
        <TouchableOpacity
          onPress={handleGoBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={{
            paddingHorizontal: 22,
            paddingVertical: 12,
            borderRadius: RADIUS.lg,
            backgroundColor: glow.accentVibrant,
          }}
        >
          <Text
            style={{
              fontSize: 14,
              fontWeight: "600",
              color: glow.onAccentVibrant,
            }}
          >
            Go Back
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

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
          <AmbientGlowBackground variant="minimal" />
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            keyboardVerticalOffset={0}
          >
            {/* Header + Context Bar */}
            <View
              style={{
                paddingTop: insets.top,
              }}
            >
              <View
                style={[
                  styles.header,
                  { borderBottomColor: glass.contentBorder },
                ]}
              >
                <IconChip
                  variant="glass"
                  shape="circle"
                  size={38}
                  iconName="menu"
                  iconSize={20}
                  accessibilityLabel="Open recent chats drawer"
                  onPress={() => animateDrawer(true)}
                />

                <IconChip
                  variant="glass"
                  shape="circle"
                  size={38}
                  iconName="chevron-back"
                  iconSize={20}
                  accessibilityLabel="Go back"
                  onPress={handleGoBack}
                />

                <View style={styles.headerTitleWrap}>
                  <View style={styles.titleRow}>
                    <Text
                      style={[styles.headerTitle, { color: colors.onBackground }]}
                      numberOfLines={1}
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
                    {periodFilter} · Local assistant
                  </Text>
                </View>

                <View style={styles.headerActions}>
                  <AnimatedPressable
                    scaleTo={0.96}
                    haptic="tick"
                    onPress={() => setShowModelPicker(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Switch AI model"
                    style={[
                      styles.modelChipBtn,
                      {
                        backgroundColor: glass.contentSurfaceElevated,
                        borderColor: glass.specularEdge,
                      },
                    ]}
                  >
                    <Ionicons
                      name="hardware-chip-outline"
                      size={13}
                      color={glow.accentVibrant}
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

                  <IconChip
                    variant="glass"
                    shape="circle"
                    size={38}
                    iconName="create-outline"
                    iconSize={18}
                    iconColor={glow.accentVibrant}
                    accessibilityLabel="Start new chat"
                    onPress={isSending || messages.length === 0 ? undefined : handleNewChat}
                    style={{ opacity: messages.length === 0 ? 0.45 : 1 }}
                  />
                </View>
              </View>

              <View
                style={[
                  styles.contextBar,
                  {
                    backgroundColor: "transparent",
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

            {/* Chat Feed wrapped in ChatBackdropTarget so the floating bottom composer blurs/refracts messages live */}
            <View style={{ flex: 1 }}>
            <ChatBackdropTarget
              ref={chatFeedBlurRef}
              collapsable={false}
              style={{ flex: 1, backgroundColor: colors.background }}
            >
              <FlatList
                ref={listRef}
                data={messages}
                keyExtractor={keyExtractor}
                initialNumToRender={12}
                maxToRenderPerBatch={8}
                windowSize={7}
                contentContainerStyle={[
                  styles.listContent,
                  {
                    paddingBottom: Math.max(insets.bottom, 12) + 86,
                  },
                  messages.length === 0 && styles.emptyListContent,
                ]}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                onScrollBeginDrag={handleDismissMessageMenu}
                renderItem={renderChatItem}
              ListEmptyComponent={
                <View style={styles.emptyWrap}>
                  <View
                    style={[
                      styles.heroIcon,
                      { backgroundColor: colors.primaryContainer },
                    ]}
                  >
                    <Ionicons
                      name="chatbubble-ellipses-outline"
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
                    after your approval. Replies match your language.
                  </Text>

                  <View style={styles.startersContainer}>
                    <Text
                      style={[
                        styles.startersLabel,
                        { color: colors.onSurfaceVariant },
                      ]}
                    >
                      Suggested questions
                    </Text>
                    {starterPrompts.map((prompt, idx) => (
                      <View
                        key={`starter_${idx}`}
                        style={{ width: "100%" }}
                      >
                        <AnimatedPressable
                          scaleTo={0.98}
                          haptic="key"
                          accessibilityRole="button"
                          disabled={isSending || isRecording}
                          onPress={() => sendMessage(prompt)}
                          style={[
                            styles.starterChip,
                            {
                              backgroundColor: glass.contentSurface,
                              borderColor: glass.contentBorder,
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
                      </View>
                    ))}
                  </View>
                </View>
              }
              ListFooterComponent={
                isSending && !streamingMessageId && !regeneratingMessageId ? (
                  <View style={styles.thinkingRow}>
                    <View
                      style={[
                        styles.thinkingAvatar,
                        { backgroundColor: colors.primaryContainer },
                      ]}
                    >
                      <Ionicons
                        name="chatbubble-ellipses-outline"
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
            <Animated.View style={androidKeyboardSpacerStyle} />
            </ChatBackdropTarget>

            {/* Floating Bottom Recording Strip + Blurred Composer Bar */}
            <Animated.View
              style={[
                {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 20,
                },
                composerKeyboardStyle,
              ]}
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
                      Recording voice note ({formatRecTime(recordingSeconds)})
                    </Text>
                    <Text
                      style={[
                        styles.recordingHint,
                        { color: colors.onErrorContainer },
                      ]}
                    >
                      Speak naturally, then tap Send when done.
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

            {/* Editing Message Banner */}
            {editingMessageId ? (
              <View
                style={[
                  styles.editBannerStrip,
                  {
                    backgroundColor: colors.primaryContainer,
                    borderTopColor: colors.primary,
                  },
                ]}
              >
                <View style={styles.editBannerLeft}>
                  <Ionicons
                    name="create-outline"
                    size={16}
                    color={colors.onPrimaryContainer}
                  />
                  <Text
                    style={[
                      styles.editBannerText,
                      { color: colors.onPrimaryContainer },
                    ]}
                  >
                    Editing message
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={handleCancelEditMessage}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel editing message"
                  style={styles.editBannerCancelBtn}
                >
                  <Ionicons
                    name="close"
                    size={18}
                    color={colors.onPrimaryContainer}
                  />
                </TouchableOpacity>
              </View>
            ) : null}

            {/* Attached Images Preview Strip (up to 4 photos, removable individually) */}
            {attachedImages.length > 0 || isPreparingImage ? (
              <View
                style={[
                  styles.imagePreviewStrip,
                  {
                    backgroundColor: isDark
                      ? glass.modalSurface
                      : colors.surface,
                    borderTopColor: colors.outlineVariant,
                  },
                ]}
              >
                <View style={styles.imagePreviewHeaderRow}>
                  <Text
                    style={[
                      styles.attachedImageTitle,
                      { color: colors.onSurface },
                    ]}
                  >
                    {isPreparingImage
                      ? "Preparing photos..."
                      : `${attachedImages.length} / ${maxImagesPerMessage} photo${
                          attachedImages.length === 1 ? "" : "s"
                        } attached`}
                  </Text>
                  <Text
                    style={[
                      styles.attachedImageHint,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    EXIF removed
                  </Text>
                </View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.attachedImagesScroll}
                >
                  {attachedImages.map((img, idx) => (
                    <View
                      key={`${img.localUri}_${idx}`}
                      style={styles.composerThumbWrap}
                    >
                      <TouchableOpacity
                        activeOpacity={0.85}
                        onPress={() =>
                          setImagePreview({
                            uris: attachedImages.map((i) => i.localUri),
                            index: idx,
                          })
                        }
                        accessibilityRole="button"
                        accessibilityLabel={`Preview attached photo ${idx + 1}`}
                      >
                        <Image
                          source={{ uri: img.localUri }}
                          style={[
                            styles.composerThumb,
                            { borderColor: colors.outlineVariant },
                          ]}
                          resizeMode="cover"
                          accessibilityLabel={`Selected photo ${idx + 1}`}
                        />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => handleRemoveAttachedImage(img.localUri)}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove attached photo ${idx + 1}`}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        style={[
                          styles.removeThumbBadge,
                          {
                            backgroundColor: colors.surface,
                            borderColor: colors.outlineVariant,
                          },
                        ]}
                      >
                        <Ionicons
                          name="close"
                          size={13}
                          color={colors.onSurface}
                        />
                      </TouchableOpacity>
                    </View>
                  ))}

                  {isPreparingImage ? (
                    <View
                      style={[
                        styles.composerThumbLoading,
                        {
                          backgroundColor: colors.surfaceVariant,
                          borderColor: colors.outlineVariant,
                        },
                      ]}
                    >
                      <ActivityIndicator size="small" color={colors.primary} />
                    </View>
                  ) : attachedImages.length < maxImagesPerMessage ? (
                    <TouchableOpacity
                      onPress={handleOpenImagePicker}
                      activeOpacity={0.8}
                      accessibilityRole="button"
                      accessibilityLabel="Add another photo"
                      style={[
                        styles.composerThumbAdd,
                        {
                          backgroundColor: colors.surfaceVariant,
                          borderColor: colors.outlineVariant,
                        },
                      ]}
                    >
                      <Ionicons
                        name="add"
                        size={22}
                        color={colors.primary}
                      />
                    </TouchableOpacity>
                  ) : null}
                </ScrollView>
              </View>
            ) : null}

            {/* Floating iOS 26 Liquid Glass Capsule Composer (Apple HIG Navigation/Control Layer) */}
            <View
              pointerEvents="box-none"
              style={[
                styles.composerOuter,
                { paddingBottom: Math.max(insets.bottom, 12) },
              ]}
            >
              <BlurSurface
                target={chatFeedBlurRef}
                targetKey="ai_chat_composer"
                material="regular"
                borderRadius={28}
                borderWidth={1}
                borderColor={isRecording ? colors.error : glass.specularEdge}
                sensorHighlight={false}
                dynamicBackground={true}
                dispersionStrength={0}
                specularHighlight={true}
                style={styles.composerCapsule}
                contentStyle={styles.inputWrap}
              >
                <TouchableOpacity
                  onPress={handleOpenImagePicker}
                  disabled={isSending || isRecording || isPreparingImage}
                  activeOpacity={0.8}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel="Attach photos"
                  style={[
                    styles.attachButton,
                    {
                      backgroundColor:
                        attachedImages.length > 0
                          ? colors.primaryContainer
                          : isDark
                            ? "rgba(255, 255, 255, 0.12)"
                            : "rgba(15, 23, 42, 0.07)",
                      opacity:
                        isSending || isRecording || isPreparingImage ? 0.5 : 1,
                    },
                  ]}
                >
                  <Ionicons
                    name="image-outline"
                    size={19}
                    color={
                      attachedImages.length > 0
                        ? colors.onPrimaryContainer
                        : glow.accentVibrant
                    }
                  />
                </TouchableOpacity>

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
                        : isDark
                          ? "rgba(255, 255, 255, 0.12)"
                          : "rgba(15, 23, 42, 0.07)",
                    },
                  ]}
                >
                  <Ionicons
                    name={isRecording ? "stop" : "mic-outline"}
                    size={19}
                    color={isRecording ? colors.onError : glow.accentVibrant}
                  />
                </TouchableOpacity>

                <TextInput
                  value={
                    isRecording
                      ? `Recording ${formatRecTime(recordingSeconds)}...`
                      : inputText
                  }
                  onChangeText={setInputText}
                  placeholder={
                    attachedImages.length > 0
                      ? "Add an optional caption..."
                      : "Ask about your finances..."
                  }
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
                        backgroundColor: glow.accentGlowSoft,
                      },
                    ]}
                  >
                    <Ionicons
                      name="radio-outline"
                      size={20}
                      color={glow.accentVibrant}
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
                            ? glow.accentVibrant
                            : isDark
                              ? "rgba(255, 255, 255, 0.10)"
                              : "rgba(15, 23, 42, 0.06)",
                      },
                    ]}
                  >
                    <Ionicons
                      name="arrow-up"
                      size={20}
                      color={
                        canSend || isRecording
                          ? glow.onAccentVibrant
                          : colors.onSurfaceVariant
                      }
                    />
                  </TouchableOpacity>
                )}
              </BlurSurface>
            </View>
            </Animated.View>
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
          type={proposalEditData.type === "income" ? "income" : "expense"}
        />

        <AiMessageMenuModal
          visible={Boolean(messageMenuTarget)}
          message={messageMenuTarget?.message ?? null}
          anchor={messageMenuTarget?.anchor ?? null}
          disabled={isSending}
          onSelectAction={handleSelectMessageMenuAction}
          onClose={handleDismissMessageMenu}
        />

        <AiImageSourceModal
          visible={showImageSourceModal}
          attachedCount={attachedImages.length}
          maxImages={maxImagesPerMessage}
          onSelectCamera={() => handlePickChatImage("camera")}
          onSelectGallery={() => handlePickChatImage("gallery")}
          onClose={() => setShowImageSourceModal(false)}
        />

        <AiImagePreviewModal
          visible={Boolean(imagePreview)}
          uris={imagePreview?.uris ?? []}
          activeIndex={imagePreview?.index ?? 0}
          onChangeIndex={(nextIndex) =>
            setImagePreview((prev) =>
              prev ? { ...prev, index: nextIndex } : null,
            )
          }
          onClose={() => setImagePreview(null)}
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
    borderRadius: RADIUS.lg,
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
    borderRadius: RADIUS.md,
    borderWidth: 1,
    overflow: "hidden",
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
    borderRadius: RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  thinkingBubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: RADIUS.lg,
    borderTopLeftRadius: RADIUS.sm,
    borderWidth: 1,
    overflow: "hidden",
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
    width: 10, // unslop-anything-ignore status-dot -- active recording indicator paired with timer text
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
    paddingTop: 6,
  },
  composerCapsule: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 18,
  },
  inputWrap: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingVertical: 5,
    gap: 6,
    minHeight: 50,
  },
  micButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  attachButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  editBannerStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: 1,
  },
  editBannerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  editBannerText: {
    fontSize: 13,
    fontWeight: "600",
  },
  editBannerCancelBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  imagePreviewStrip: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  imagePreviewHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  attachedImagesScroll: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 4,
    paddingRight: 4,
  },
  composerThumbWrap: {
    position: "relative",
  },
  composerThumb: {
    width: 60,
    height: 60,
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  removeThumbBadge: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    elevation: 3,
  },
  composerThumbLoading: {
    width: 60,
    height: 60,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  composerThumbAdd: {
    width: 60,
    height: 60,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  attachedImageTitle: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  attachedImageHint: {
    fontSize: 11.5,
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

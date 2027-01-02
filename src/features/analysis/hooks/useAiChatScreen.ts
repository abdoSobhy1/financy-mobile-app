import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clipboard, PermissionsAndroid, Platform } from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import { useDispatch, useSelector } from "react-redux";
import { createSelector } from "@reduxjs/toolkit";
import * as ImagePicker from "expo-image-picker";
import * as FileSystem from "expo-file-system/legacy";
import type { AppDispatch, RootState } from "../../../app/store";
import type {
  Budget,
  Category,
  Debt,
  DebtPayment,
  Transaction,
  WalletAccount,
} from "../../../shared/types";
import {
  getActiveCurrency,
  parseMoneyInput,
  parseTransactionDate,
  triggerHaptic,
} from "../../../shared/utils";
import { useToast } from "../../../shared/ui";
import { AlertService } from "../../../shared/services/AlertService";
import {
  CAMERA_PERMISSION_PRIMING,
  confirmPermissionPriming,
  GALLERY_PERMISSION_PRIMING,
} from "../../../shared/services/permissionPriming";
import { getAIConfig, getAIConfigStatus } from "../../../infrastructure/ai/aiConfigService";
import {
  GEMINI_FALLBACK_MODELS,
  GEMINI_MODEL_METADATA,
  getDailyGeminiUsage,
  getModelCooldownRemainingSeconds,
  isModelOverloadedInSession,
  resetDailyGeminiUsage,
  type GeminiDailyUsage,
} from "../../../infrastructure/ai/geminiQuotaService";
import { useAiAccess } from "./useAiAccess";
import { addCategory } from "../../categories/store/categoriesSlice";
import { addBudget, updateBudget } from "../../budgets/store/budgetsSlice";
import {
  applyAiProposalOnConfirm,
  isBudgetProposal,
} from "../services/aiProposalActions";
import {
  addTransaction,
  deleteTransaction,
  invalidateTransactions,
  updateTransaction,
} from "../../transactions/store/transactionsSlice";
import {
  learnFromUserCorrection,
  recordCapturePattern,
} from "../../transactions/services/learningRulesService";
import type { VoiceEntryEditData } from "../../voice/components/VoiceEntryEditorModal";
import { walletService } from "../../wallets/services/walletService";
import { isSecretWallet } from "../../wallets/model/walletVisibility";
import type { DrawerQuotaSummary } from "../components/AiChatDrawer";
import type { AiChatModelChoice } from "../components/AiModelPickerModal";
import {
  buildFinancialContext,
  getBillingCycleRangeForFilter,
  type AnalysisPeriodFilter,
} from "../model/financialContextBuilder";
import {
  getAiAnalysisPreferences,
  saveAiAnalysisPreferences,
  type AiAnalysisLanguage,
} from "../services/aiAnalysisService";
import {
  clearAllAiChatSessions,
  createEmptyChatSession,
  deleteAiChatSession,
  detectMessageLanguage,
  getAiChatSessions,
  getAiChatStarterPrompts,
  getSelectedChatModel,
  saveAiChatSession,
  saveSelectedChatModel,
  sendAiChatMessage,
  type AiChatMessage,
  type AiChatSession,
} from "../services/aiChatService";
import {
  addAiMemoriesBatch,
  addAiMemory,
  clearAllAiMemories,
  deleteAiMemory,
  getAiMemories,
  type AiMemoryItem,
} from "../services/aiMemoryService";
import {
  adoptLocalAiDataForUser,
  hasPendingUnstampedAiAdoption,
  retryPendingAiUploads,
  subscribeAiCloudSync,
  subscribeAiCloudSyncError,
  syncAiStateWithCloud,
} from "../services/aiCloudSyncService";
import { db } from "../../../infrastructure/database/repositories";
import { useLiveVoice } from "../providers/DeferredLiveVoiceProvider";
import {
  recoverInterruptedLiveSessionIntoChat,
  type LiveTranscriptTurn,
} from "../services/aiLiveVoiceService";
import { loadFreshAiDataset } from "../services/freshAiDataset";
import {
  MAX_CHAT_IMAGES_PER_MESSAGE,
  checkModelSupportsImages,
  dedupeImageUris,
  deleteChatImageFiles,
  loadChatImageForUpload,
  prepareAndPersistChatImage,
  resolveChatImagesForUpload,
  type PersistedChatImage,
} from "../services/aiChatMediaService";
import {
  executeGuardedEditSubmission,
  formatMessageForCopy,
  getMessageImageUris,
  hasFollowingAiReplies,
  mergeRegeneratedAssistantReply,
  resolveMessageRetryPlan,
  resolveRegenerateFailureMessages,
  switchMessageVersion,
  type ChatMessageMenuActionId,
  type EditApplyMode,
} from "../model/chatMessageActions";
import type { MessageMenuAnchor } from "../components/AiMessageMenuModal";
import {
  AI_VOICE_OPTIONS,
  DEFAULT_AI_VOICE_NAME,
  cancelVoiceRecording,
  createLiveVoiceStreamer,
  getCachedAiReplyAudio,
  getCachedVoiceOptions,
  getCachedVoiceSampleKeys,
  getSelectedVoiceName,
  getVoicePlaybackStatus,
  getVoiceReplyPreference,
  pauseVoicePlayback,
  playVoiceFile,
  previewAiVoice,
  removeCachedAiReplyAudio,
  resumeVoicePlayback,
  saveSelectedVoiceName,
  saveVoiceReplyPreference,
  seekVoicePlayback,
  speakAiReplyProgressively,
  startVoiceRecording,
  stopAiSpeech,
  stopVoiceRecording,
  syncVoiceCatalogIfStale,
  type AiVoiceOption,
} from "../services/aiVoiceService";

const EMPTY_RECORD: Record<string, never> = {};

const selectTransactionsArray = createSelector(
  [(state: RootState) => state.transactions?.items || EMPTY_RECORD],
  (items): Transaction[] => Object.values(items || {}),
);

const selectCategoriesArray = createSelector(
  [(state: RootState) => state.categories?.items || EMPTY_RECORD],
  (items): Category[] => Object.values(items || {}),
);

const selectBudgetsArray = createSelector(
  [(state: RootState) => state.budgets?.items || EMPTY_RECORD],
  (items): Budget[] => Object.values(items || {}),
);

const selectDebtsArray = createSelector(
  [(state: RootState) => state.debts?.items || EMPTY_RECORD],
  (items): Debt[] => Object.values(items || {}),
);

const selectDebtPaymentsArray = createSelector(
  [(state: RootState) => state.debts?.payments || EMPTY_RECORD],
  (payments): DebtPayment[] => Object.values(payments || {}),
);

export interface AiChatRouteParams {
  initialPeriod?: AnalysisPeriodFilter;
  initialPrompt?: string;
}

const KEY_DRAWER_MODELS = [
  { name: "gemini-4-hydrogen", shortLabel: "4 Hydrogen" },
  { name: "gemini-helium", shortLabel: "Helium" },
  { name: "gemini-3.8-flash", shortLabel: "3.8 Flash" },
  { name: "gemini-3.5-flash-lite", shortLabel: "3.5 Lite" },
  { name: "gemini-3.1-flash-lite", shortLabel: "3.1 Lite" },
  { name: "gemma-4-31b", shortLabel: "Gemma 4" },
];

const CHAT_MODEL_CATALOG: Omit<AiChatModelChoice, "used" | "rpd" | "isRateLimited" | "cooldownRemainingSec" | "isSessionOverloaded">[] = [
  {
    id: "auto",
    label: "Auto",
    shortLabel: "Auto",
    tagline: "Automatic routing across available Gemini models",
    badge: "Recommended",
    icon: "git-branch-outline",
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    shortLabel: "4 Hydrogen",
    tagline: "Deep reasoning for complex financial analysis and plans",
    badge: "Smartest",
    icon: "bulb-outline",
  },
  {
    id: "gemini-helium",
    label: "Gemini Helium",
    shortLabel: "Helium",
    tagline: "Next-gen smart reasoning with fast multimodal responses",
    badge: "New",
    icon: "sparkles-outline",
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    shortLabel: "3.8 Flash",
    tagline: "Fast reasoning with quick streaming replies",
    badge: "Smart & Fast",
    icon: "flash-outline",
  },
  {
    id: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    shortLabel: "3.6 Flash",
    tagline: "Crisp everyday financial assistant",
    badge: "Balanced",
    icon: "speedometer-outline",
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    shortLabel: "3.5 Lite",
    tagline: "Ultra-fast replies with generous 500/day quota",
    badge: "500/day",
    icon: "rocket-outline",
  },
  {
    id: "gemma-4-31b",
    label: "Gemma 4 31B",
    shortLabel: "Gemma 4",
    tagline: "Massive 14,400/day quota — high-capacity chat fallback",
    badge: "14.4K/day",
    icon: "infinite-outline",
  },
  {
    id: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    shortLabel: "2.5 Flash",
    tagline: "Reliable reasoning & natural Arabic fluency",
    badge: "Reliable",
    icon: "shield-checkmark-outline",
  },
];

function formatChatErrorMessage(err: any): string {
  const raw = String(err?.message || "").trim();
  if (
    /UnknownHostException|Unable to resolve host|Network request failed|Failed to fetch|network/i.test(
      raw,
    )
  ) {
    return "Couldn't reach the AI server. Check your internet connection and tap Retry.";
  }
  if (/timed out|timeout|deadline-exceeded/i.test(raw)) {
    return "The AI request timed out. Tap Retry to try again.";
  }
  return (
    raw ||
    "Could not reach Financy AI right now. Check your connection and tap Retry."
  );
}

async function requestMicPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  try {
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export function useAiChatScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { showError, showSuccess } = useToast();
  const { canUseAi, isGuest, isOwner } = useAiAccess();
  const params = (route.params || {}) as AiChatRouteParams;

  const [periodFilter, setPeriodFilter] = useState<AnalysisPeriodFilter>(
    params.initialPeriod || "This Month",
  );
  const dataVersion = useSelector((state: RootState) => state.transactions?.dataVersion ?? 0);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const categories = useSelector(selectCategoriesArray);
  const budgets = useSelector(selectBudgetsArray);
  const debts = useSelector(selectDebtsArray);
  const debtPayments = useSelector(selectDebtPaymentsArray);
  const settingsData = useSelector((state: RootState) => state.settings?.data);
  const authDisplayName = useSelector((state: RootState) => state.auth?.user?.displayName);
  const authUserUid = useSelector((state: RootState) => state.auth?.user?.uid);
  const adoptionPromptedRef = useRef<string | null>(null);

  useEffect(() => {
    return subscribeAiCloudSyncError((msg) => {
      if (isMountedRef.current) {
        showError(msg);
      }
    });
  }, [showError]);

  useEffect(() => {
    let active = true;
    db.transactions
      .getAllTransactions()
      .then((all) => {
        if (active) setTransactions(all);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [dataVersion]);
  const { items: categoriesMap, ids: categoryIds } = useSelector(
    (state: RootState) => state.categories,
  );
  const { items: budgetsMap, ids: budgetIds } = useSelector(
    (state: RootState) => state.budgets,
  );

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );
  const [language, setLanguageState] = useState<AiAnalysisLanguage>("ar");
  const [includeSecretVaults, setIncludeSecretVaultsState] = useState(false);

  // Multi-session chat, drawer & picker popups
  const [sessions, setSessions] = useState<AiChatSession[]>([]);
  const [activeSession, setActiveSession] = useState<AiChatSession>(() =>
    createEmptyChatSession(params.initialPeriod || "This Month", "ar"),
  );
  const [showDrawer, setShowDrawer] = useState(false);
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [showMemoryModal, setShowMemoryModal] = useState(false);
  const [memories, setMemories] = useState<AiMemoryItem[]>([]);
  const [selectedModelId, setSelectedModelIdState] = useState<string>("auto");
  const [dailyUsageSnapshot, setDailyUsageSnapshot] =
    useState<GeminiDailyUsage | null>(null);
  const [quotaSummary, setQuotaSummary] = useState<DrawerQuotaSummary | null>(
    null,
  );
  const [confirmingProposalMessageId, setConfirmingProposalMessageId] =
    useState<string | null>(null);
  const [editingProposalTarget, setEditingProposalTarget] = useState<{
    messageId: string;
    actionId: string;
    index: number;
  } | null>(null);
  const [proposalEditData, setProposalEditData] = useState<VoiceEntryEditData>({
    amount: "",
    description: "",
    categoryId: "",
    type: "expense",
    budgetId: undefined,
    accountId: undefined,
  });
  const [showCreateCategoryModal, setShowCreateCategoryModal] = useState(false);

  // Composer & live streaming state
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [statusText, setStatusText] = useState("Thinking...");
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(
    null,
  );
  const [regeneratingMessageId, setRegeneratingMessageId] = useState<string | null>(
    null,
  );
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // Multi-image attachment, edit mode, and long-press message menu state
  const [attachedImages, setAttachedImages] = useState<PersistedChatImage[]>([]);
  const existingImageUrisRef = useRef<Set<string>>(new Set());
  const [isPreparingImage, setIsPreparingImage] = useState(false);
  const [showImageSourceModal, setShowImageSourceModal] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [messageMenuTarget, setMessageMenuTarget] = useState<{
    message: AiChatMessage;
    anchor: MessageMenuAnchor;
  } | null>(null);

  // Voice recording state (native AAC .m4a sent directly to Gemini)
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  // Voice playback & progressive streaming voice state
  const [voiceRepliesEnabled, setVoiceRepliesEnabledState] = useState(false);
  const [voiceOptions, setVoiceOptions] =
    useState<AiVoiceOption[]>(AI_VOICE_OPTIONS);
  const [cachedSampleKeys, setCachedSampleKeys] = useState<string[]>([]);
  const [selectedVoiceName, setSelectedVoiceNameState] = useState(
    DEFAULT_AI_VOICE_NAME,
  );
  const [previewingVoiceName, setPreviewingVoiceName] = useState<string | null>(
    null,
  );
  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
  const [pausedMessageId, setPausedMessageId] = useState<string | null>(null);
  const [streamingVoiceMessageId, setStreamingVoiceMessageId] = useState<
    string | null
  >(null);
  const [loadingSpeechMessageId, setLoadingSpeechMessageId] = useState<
    string | null
  >(null);
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [playbackDurationMs, setPlaybackDurationMs] = useState(0);

  const liveVoice = useLiveVoice();
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const activeSessionRef = useRef<AiChatSession>(activeSession);
  activeSessionRef.current = activeSession;
  const languageRef = useRef<AiAnalysisLanguage>(language);
  languageRef.current = language;
  const voiceRepliesEnabledRef = useRef<boolean>(voiceRepliesEnabled);
  voiceRepliesEnabledRef.current = voiceRepliesEnabled;
  const selectedVoiceNameRef = useRef<string>(selectedVoiceName);
  selectedVoiceNameRef.current = selectedVoiceName;
  const selectedModelIdRef = useRef<string>(selectedModelId);
  selectedModelIdRef.current = selectedModelId;
  const memoriesRef = useRef<AiMemoryItem[]>(memories);
  memoriesRef.current = memories;
  const isSendingRef = useRef(false);
  const confirmingProposalRef = useRef(false);

  const initialPromptHandledRef = useRef(false);
  const speechTokenRef = useRef(0);
  const activeVoiceStreamerRef = useRef<ReturnType<
    typeof createLiveVoiceStreamer
  > | null>(null);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refreshQuotaSummary = useCallback(async () => {
    try {
      const [status, daily] = await Promise.all([
        getAIConfigStatus(),
        getDailyGeminiUsage(),
      ]);
      setDailyUsageSnapshot(daily);
      let totalToday = 0;
      for (const rec of Object.values(daily.models || {})) {
        totalToday += rec?.requestCount || 0;
      }
      const nowMs = Date.now();
      const models = KEY_DRAWER_MODELS.map((m) => {
        const meta = GEMINI_MODEL_METADATA[m.name];
        const rec = daily.models?.[m.name];
        return {
          name: m.name,
          shortLabel: m.shortLabel,
          used: rec?.requestCount || 0,
          rpd: meta?.rpd,
          isApproximateQuota: meta?.isApproximateQuota,
          isRateLimited: Boolean(rec?.isRateLimited),
          cooldownRemainingSec: getModelCooldownRemainingSeconds(rec, nowMs),
          isSessionOverloaded: isModelOverloadedInSession(m.name),
        };
      });
      setQuotaSummary({
        isOwner,
        provider: status.provider,
        hasCustomKey: status.hasCustomKey,
        activeModel: status.activeModel,
        availableModelsCount:
          status.availableGeminiModelsCount ?? GEMINI_FALLBACK_MODELS.length,
        totalModelsCount:
          status.totalGeminiModelsCount ?? GEMINI_FALLBACK_MODELS.length,
        totalRequestsToday: totalToday,
        models,
      });
    } catch {
      // Ignore quota refresh errors
    }
  }, [isOwner]);

  useEffect(() => {
    refreshQuotaSummary().catch(() => {});
  }, [refreshQuotaSummary, showDrawer, showModelPicker]);

  useEffect(() => {
    let active = true;
    walletService
      .getWallets({ includeArchived: true, includeDeleted: true })
      .then((list) => {
        if (active) setWallets(list);
      })
      .catch(() => {});

    recoverInterruptedLiveSessionIntoChat()
      .catch(() => null)
      .then(() =>
        Promise.all([
          getAiAnalysisPreferences(),
          getAiChatSessions(),
          getVoiceReplyPreference(),
          getSelectedVoiceName(),
          getSelectedChatModel(),
          getCachedVoiceOptions(),
          getCachedVoiceSampleKeys(),
          getAiMemories(),
        ]),
      )
      .then(
        ([
          prefs,
          savedSessions,
          voicePref,
          savedVoice,
          savedModel,
          cachedVoices,
          sampleKeys,
          savedMemories,
        ]) => {
          if (!active) return;
          setLanguageState(prefs.language);
          setIncludeSecretVaultsState(prefs.includeSecretVaults);
          setVoiceRepliesEnabledState(voicePref);
          setSelectedVoiceNameState(savedVoice);
          setSelectedModelIdState(
            savedModel === "gemini-2.5-pro" ? "auto" : savedModel,
          );
          setVoiceOptions(cachedVoices);
          setCachedSampleKeys(sampleKeys);
          setMemories(savedMemories);
          setSessions(savedSessions);

          if (savedSessions.length > 0 && !params.initialPrompt) {
            setActiveSession(savedSessions[0]);
          } else {
            setActiveSession(
              createEmptyChatSession(
                params.initialPeriod || "This Month",
                prefs.language,
              ),
            );
          }
          setHistoryLoaded(true);

          // Opportunistically pull/merge AI memories & chat sessions from cloud
          // so clean installs hydrate immediately, while repeat opens within 60s
          // skip redundant full-collection Firestore reads & secret scans.
          syncAiStateWithCloud({
            minIntervalMs: savedSessions.length > 0 ? 60_000 : 0,
          })
            .then(async (synced) => {
              if (!active || !synced) return;
              if (synced.errors.length > 0) {
                showError(`AI cloud sync incomplete: ${synced.errors[0]}`);
              }
              const retryRes = await retryPendingAiUploads().catch(() => null);
              if (active && retryRes && retryRes.failed > 0 && retryRes.errors[0]) {
                showError(`AI upload retry failed: ${retryRes.errors[0]}`);
              }
              const [freshSessions, freshMemories] = await Promise.all([
                getAiChatSessions().catch(() => []),
                getAiMemories().catch(() => []),
              ]);
              if (!active) return;
              setMemories(freshMemories);
              setSessions(freshSessions);
              if (
                activeSessionRef.current.messages.length === 0 &&
                freshSessions.length > 0 &&
                !params.initialPrompt
              ) {
                activeSessionRef.current = freshSessions[0];
                setActiveSession(freshSessions[0]);
              }
            })
            .catch((err) => {
              if (active && err?.message && !/cancelled/i.test(String(err.message))) {
                showError(`AI cloud sync failed: ${err.message}`);
              }
            });

          // Weekly silent background check for new Gemini voices
          syncVoiceCatalogIfStale()
            .then((syncRes) => {
              if (active && syncRes && syncRes.voices.length > 0) {
                setVoiceOptions(syncRes.voices);
              }
            })
            .catch(() => {});
        },
      )
      .catch(() => {
        if (active) setHistoryLoaded(true);
      });

    return () => {
      active = false;
      speechTokenRef.current += 1;
      activeVoiceStreamerRef.current?.cancel();
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      cancelVoiceRecording().catch(() => {});
      stopAiSpeech().catch(() => {});
    };
  }, []);

  // Explicit adoption prompt for unstamped legacy local AI chats/memories.
  // Never implicitly uploads pre-login/unstamped local AI data without user confirmation.
  useEffect(() => {
    if (!historyLoaded || !canUseAi || isGuest || !authUserUid || authUserUid === "guest") {
      return;
    }
    if (adoptionPromptedRef.current === authUserUid) return;

    let active = true;
    hasPendingUnstampedAiAdoption(authUserUid)
      .then((pending) => {
        if (!active || !pending.hasPending) return;
        adoptionPromptedRef.current = authUserUid;
        const parts: string[] = [];
        if (pending.chatCount > 0) {
          parts.push(
            `${pending.chatCount} local conversation${pending.chatCount === 1 ? "" : "s"}`,
          );
        }
        if (pending.memoryCount > 0) {
          parts.push(
            `${pending.memoryCount} local memory item${pending.memoryCount === 1 ? "" : "s"}`,
          );
        }
        AlertService.alert(
          "Keep local AI data?",
          `You have ${parts.join(" and ")} saved on this device without an account owner. Keep this data under your account and sync it, or keep it local-only?`,
          [
            {
              text: "Keep local-only",
              style: "cancel",
            },
            {
              text: "Keep and sync",
              onPress: () => {
                adoptLocalAiDataForUser(authUserUid)
                  .then(async (res) => {
                    if (!isMountedRef.current) return;
                    const [freshSessions, freshMemories] = await Promise.all([
                      getAiChatSessions().catch(() => []),
                      getAiMemories().catch(() => []),
                    ]);
                    if (!isMountedRef.current) return;
                    setSessions(freshSessions);
                    setMemories(freshMemories);
                    if (
                      activeSessionRef.current.messages.length === 0 &&
                      freshSessions.length > 0
                    ) {
                      activeSessionRef.current = freshSessions[0];
                      setActiveSession(freshSessions[0]);
                    }
                    if (res && res.errors.length > 0) {
                      showError(`AI adoption sync incomplete: ${res.errors[0]}`);
                    } else {
                      showSuccess("Local AI data adopted into your account.");
                    }
                  })
                  .catch((err: any) => {
                    if (isMountedRef.current) {
                      showError(`Could not adopt local AI data: ${err?.message || "Sync failed"}`);
                    }
                  });
              },
            },
          ],
        );
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [historyLoaded, canUseAi, isGuest, authUserUid, showError, showSuccess]);

  // Poll native MediaPlayer position smoothly while playing a saved voice recording
  useEffect(() => {
    if (!playingMessageId || streamingVoiceMessageId) return;
    const interval = setInterval(() => {
      getVoicePlaybackStatus()
        .then((st) => {
          if (st.isPlaying) {
            setPlaybackPositionMs(st.positionMs);
            if (st.durationMs > 0) setPlaybackDurationMs(st.durationMs);
          } else if (!st.isPaused) {
            setPlayingMessageId(null);
            setPausedMessageId(null);
            setPlaybackPositionMs(0);
          }
        })
        .catch(() => {});
    }, 220);
    return () => clearInterval(interval);
  }, [playingMessageId, streamingVoiceMessageId]);

  const hasSecretWallets = useMemo(
    () => wallets.some((w) => !w.deleted && !w.archived && isSecretWallet(w)),
    [wallets],
  );

  const currency = settingsData?.currency || getActiveCurrency();
  const billingPeriodStartDay = settingsData?.billingPeriodStartDay || 1;

  const dateRange = useMemo(
    () => getBillingCycleRangeForFilter(periodFilter, billingPeriodStartDay),
    [periodFilter, billingPeriodStartDay],
  );

  const snapshot = useMemo(
    () =>
      buildFinancialContext({
        periodLabel: periodFilter,
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        transactions,
        categories,
        budgets,
        debts,
        debtPayments,
        wallets,
        currency,
        billingPeriodStartDay,
        includeSecretVaults,
      }),
    [
      periodFilter,
      dateRange.startDate.getTime(),
      dateRange.endDate.getTime(),
      transactions,
      categories,
      budgets,
      debts,
      debtPayments,
      wallets,
      currency,
      billingPeriodStartDay,
      includeSecretVaults,
    ],
  );

  const dataset = useMemo(
    () => ({
      transactions,
      categories,
      budgets,
      debts,
      debtPayments,
      wallets,
      currency,
      billingPeriodStartDay,
      includeSecretVaults,
    }),
    [
      transactions,
      categories,
      budgets,
      debts,
      debtPayments,
      wallets,
      currency,
      billingPeriodStartDay,
      includeSecretVaults,
    ],
  );

  const starterPrompts = useMemo(
    () => getAiChatStarterPrompts(language, periodFilter),
    [language, periodFilter],
  );

  const updateSessionMessage = useCallback(
    (
      sessionId: string,
      messageId: string,
      updater: (msg: AiChatMessage) => AiChatMessage,
      persist = false,
    ) => {
      if (activeSessionRef.current.id === sessionId) {
        const updatedMessages = activeSessionRef.current.messages.map((m) =>
          m.id === messageId ? updater(m) : m,
        );
        const updatedSession: AiChatSession = {
          ...activeSessionRef.current,
          updatedAt: new Date().toISOString(),
          messages: updatedMessages,
        };
        setActiveSession(updatedSession);
        if (persist) {
          saveAiChatSession(updatedSession)
            .then((list) => setSessions(list))
            .catch(() => {});
        }
        return;
      }

      // If the user switched sessions while audio finished caching, still persist it to storage!
      if (persist) {
        getAiChatSessions()
          .then((all) => {
            const target = all.find((s) => s.id === sessionId);
            if (!target) return;
            const updatedSession: AiChatSession = {
              ...target,
              updatedAt: new Date().toISOString(),
              messages: target.messages.map((m) =>
                m.id === messageId ? updater(m) : m,
              ),
            };
            return saveAiChatSession(updatedSession).then((list) =>
              setSessions(list),
            );
          })
          .catch(() => {});
      }
    },
    [],
  );

  const handleStopSpeaking = useCallback(async () => {
    speechTokenRef.current += 1;
    activeVoiceStreamerRef.current?.cancel();
    activeVoiceStreamerRef.current = null;
    setPlayingMessageId(null);
    setPausedMessageId(null);
    setStreamingVoiceMessageId(null);
    setLoadingSpeechMessageId(null);
    setPreviewingVoiceName(null);
    setPlaybackPositionMs(0);
    await stopAiSpeech();
  }, []);

  const handleSelectVoice = useCallback(
    async (voiceName: string, sampleLanguage?: AiAnalysisLanguage) => {
      if (previewingVoiceName === voiceName) {
        await handleStopSpeaking();
        return;
      }

      setSelectedVoiceNameState(voiceName);
      saveSelectedVoiceName(voiceName).catch(() => {});

      const myToken = ++speechTokenRef.current;
      await handleStopSpeaking();
      speechTokenRef.current = myToken;
      setPreviewingVoiceName(voiceName);

      try {
        const previewRes = await previewAiVoice(
          voiceName,
          sampleLanguage || languageRef.current,
          () => speechTokenRef.current !== myToken,
        );
        if (previewRes?.cacheKey) {
          setCachedSampleKeys((prev) => {
            if (previewRes.savedToCache) {
              return prev.includes(previewRes.cacheKey)
                ? prev
                : [...prev, previewRes.cacheKey];
            }
            return prev.filter((k) => k !== previewRes.cacheKey);
          });
        }
      } catch (err: any) {
        // Re-sync actual cached keys from disk if a stale entry was pruned
        getCachedVoiceSampleKeys()
          .then(setCachedSampleKeys)
          .catch(() => {});
        if (speechTokenRef.current === myToken) {
          showError(err?.message || "Could not play voice sample right now.");
        }
      } finally {
        if (speechTokenRef.current === myToken) {
          setPreviewingVoiceName(null);
        }
        refreshQuotaSummary().catch(() => {});
      }
    },
    [previewingVoiceName, handleStopSpeaking, showError, refreshQuotaSummary],
  );

  const handleCloseVoicePicker = useCallback(() => {
    setShowVoicePicker(false);
    if (previewingVoiceName) {
      handleStopSpeaking().catch(() => {});
    }
  }, [previewingVoiceName, handleStopSpeaking]);

  const handleSelectModel = useCallback((modelId: string) => {
    setSelectedModelIdState(modelId);
    saveSelectedChatModel(modelId).catch(() => {});
  }, []);

  const modelChoices: AiChatModelChoice[] = useMemo(() => {
    const nowMs = Date.now();
    return CHAT_MODEL_CATALOG.map((item) => {
      if (item.id === "auto") return item;
      const meta = GEMINI_MODEL_METADATA[item.id];
      const rec = dailyUsageSnapshot?.models?.[item.id];
      return {
        ...item,
        used: rec?.requestCount || 0,
        rpd: meta?.rpd,
        isApproximateQuota: meta?.isApproximateQuota,
        isRateLimited: Boolean(rec?.isRateLimited),
        cooldownRemainingSec: getModelCooldownRemainingSeconds(rec, nowMs),
        isSessionOverloaded: isModelOverloadedInSession(item.id),
      };
    });
  }, [dailyUsageSnapshot, showModelPicker]);

  const selectedModelLabel = useMemo(() => {
    return (
      CHAT_MODEL_CATALOG.find((m) => m.id === selectedModelId)?.shortLabel ||
      "Auto"
    );
  }, [selectedModelId]);

  // Play / Pause / Progressive TTS on any voice note or text bubble
  const handleTogglePlayVoice = useCallback(
    async (message: AiChatMessage) => {
      if (isSendingRef.current || isSending) return;

      // If currently streaming voice for this message -> stop it
      if (
        streamingVoiceMessageId === message.id ||
        loadingSpeechMessageId === message.id
      ) {
        await handleStopSpeaking();
        return;
      }

      // If this saved audio file is currently playing -> pause it
      if (playingMessageId === message.id && message.audioUri) {
        const res = await pauseVoicePlayback().catch(() => null);
        setPlayingMessageId(null);
        setPausedMessageId(message.id);
        if (res) {
          setPlaybackPositionMs(res.positionMs);
          if (res.durationMs > 0) setPlaybackDurationMs(res.durationMs);
        }
        return;
      }

      // If this saved audio file is paused -> resume it
      if (pausedMessageId === message.id && message.audioUri) {
        await resumeVoicePlayback().catch(() => {});
        setPausedMessageId(null);
        setPlayingMessageId(message.id);
        return;
      }

      const sessionId = activeSessionRef.current.id;

      // If this message already has a saved audio file -> play immediately (zero regeneration!)
      if (message.audioUri) {
        await handleStopSpeaking();
        try {
          const started = await playVoiceFile(message.audioUri, 0);
          setPlayingMessageId(message.id);
          setPausedMessageId(null);
          setPlaybackPositionMs(started.positionMs);
          setPlaybackDurationMs(
            started.durationMs || message.audioDurationMs || 0,
          );
          return;
        } catch {
          // Stale or deleted file on disk -> clear stale entry and regenerate cleanly below
          await removeCachedAiReplyAudio(
            message.text,
            selectedVoiceNameRef.current,
          ).catch(() => {});
          updateSessionMessage(
            sessionId,
            message.id,
            (m) => ({ ...m, audioUri: undefined, audioDurationMs: undefined }),
            true,
          );
        }
      }

      // Check persistent disk TTS cache by text + voice BEFORE calling Gemini TTS!
      const cachedDisk = await getCachedAiReplyAudio(
        message.text,
        selectedVoiceNameRef.current,
      ).catch(() => null);
      if (cachedDisk?.uri) {
        await handleStopSpeaking();
        try {
          const started = await playVoiceFile(cachedDisk.uri, 0);
          const durationMs = started.durationMs || cachedDisk.durationMs || 0;
          updateSessionMessage(
            sessionId,
            message.id,
            (m) => ({
              ...m,
              audioUri: cachedDisk.uri,
              audioDurationMs: durationMs,
              isVoiceMessage: true,
            }),
            true,
          );
          setPlayingMessageId(message.id);
          setPausedMessageId(null);
          setPlaybackPositionMs(started.positionMs);
          setPlaybackDurationMs(durationMs);
          return;
        } catch {
          await removeCachedAiReplyAudio(
            message.text,
            selectedVoiceNameRef.current,
          ).catch(() => {});
        }
      }

      // Otherwise (first time playing): synthesize progressively & persist as seekable cached WAV!
      const myToken = ++speechTokenRef.current;
      await handleStopSpeaking();
      speechTokenRef.current = myToken;
      setLoadingSpeechMessageId(message.id);

      let switchedToFilePlayer = false;
      try {
        await speakAiReplyProgressively(
          message.text,
          message.language || languageRef.current,
          {
            fileName: `ai_${message.id}.wav`,
            voiceName: selectedVoiceNameRef.current,
            isCancelled: () => speechTokenRef.current !== myToken,
            onChunkStarted: () => {
              if (speechTokenRef.current === myToken) {
                setLoadingSpeechMessageId(null);
                setStreamingVoiceMessageId(message.id);
              }
            },
            onAudioSaved: (saved) => {
              updateSessionMessage(
                sessionId,
                message.id,
                (m) => ({
                  ...m,
                  audioUri: saved.uri,
                  audioDurationMs: saved.durationMs,
                  isVoiceMessage: true,
                }),
                true,
              );
            },
            onPlayCachedFileStarted: (started) => {
              if (speechTokenRef.current === myToken) {
                switchedToFilePlayer = true;
                setLoadingSpeechMessageId(null);
                setStreamingVoiceMessageId(null);
                setPausedMessageId(null);
                setPlayingMessageId(message.id);
                setPlaybackPositionMs(started.positionMs);
                setPlaybackDurationMs(started.durationMs);
              }
            },
          },
        );
      } finally {
        if (speechTokenRef.current === myToken && !switchedToFilePlayer) {
          setLoadingSpeechMessageId(null);
          setStreamingVoiceMessageId(null);
        }
        refreshQuotaSummary().catch(() => {});
      }
    },
    [
      isSending,
      streamingVoiceMessageId,
      loadingSpeechMessageId,
      playingMessageId,
      pausedMessageId,
      handleStopSpeaking,
      showError,
      updateSessionMessage,
      refreshQuotaSummary,
    ],
  );

  const handleSeekVoice = useCallback(
    async (message: AiChatMessage, positionMs: number) => {
      if (!message.audioUri) return;
      const clamped = Math.max(0, Math.round(positionMs));

      if (playingMessageId === message.id || pausedMessageId === message.id) {
        const res = await seekVoicePlayback(clamped).catch(() => null);
        if (res) {
          setPlaybackPositionMs(res.positionMs);
          if (res.durationMs > 0) setPlaybackDurationMs(res.durationMs);
        }
        return;
      }

      await handleStopSpeaking();
      try {
        const started = await playVoiceFile(message.audioUri, clamped);
        setPlayingMessageId(message.id);
        setPausedMessageId(null);
        setPlaybackPositionMs(started.positionMs);
        setPlaybackDurationMs(
          started.durationMs || message.audioDurationMs || 0,
        );
      } catch {
      }
    },
    [playingMessageId, pausedMessageId, handleStopSpeaking],
  );

  const handleSkipVoice = useCallback(
    async (message: AiChatMessage, deltaMs: number) => {
      const basePos =
        playingMessageId === message.id || pausedMessageId === message.id
          ? playbackPositionMs
          : 0;
      const maxDur =
        playbackDurationMs > 0
          ? playbackDurationMs
          : message.audioDurationMs || 0;
      const target = Math.max(
        0,
        maxDur > 0 ? Math.min(maxDur - 200, basePos + deltaMs) : basePos + deltaMs,
      );
      await handleSeekVoice(message, target);
    },
    [
      playingMessageId,
      pausedMessageId,
      playbackPositionMs,
      playbackDurationMs,
      handleSeekVoice,
    ],
  );

  const setLanguage = useCallback(
    (nextLang: AiAnalysisLanguage) => {
      setLanguageState(nextLang);
      saveAiAnalysisPreferences({
        language: nextLang,
        includeSecretVaults,
      }).catch(() => {});
    },
    [includeSecretVaults],
  );

  const toggleIncludeSecretVaults = useCallback(() => {
    setIncludeSecretVaultsState((prev) => {
      const next = !prev;
      saveAiAnalysisPreferences({
        language,
        includeSecretVaults: next,
      }).catch(() => {});
      return next;
    });
  }, [language]);

  const toggleVoiceReplies = useCallback(() => {
    setVoiceRepliesEnabledState((prev) => {
      const next = !prev;
      if (!next) {
        handleStopSpeaking().catch(() => {});
      }
      saveVoiceReplyPreference(next).catch(() => {});
      return next;
    });
  }, [handleStopSpeaking]);

  const executeSendTurn = useCallback(
    async (
      rawText?: string,
      options?: {
        userAudioUri?: string;
        userAudioDurationMs?: number;
        userImageUri?: string;
        userImageUris?: string[];
        preparedImage?: { base64: string; mimeType: string };
        preparedImages?: Array<{ base64: string; mimeType: string }>;
        imageWidth?: number;
        imageHeight?: number;
        replaceErrorMessageId?: string;
        replaceAssistantMessageId?: string;
        reuseExistingUserMessage?: boolean;
        overrideBaseMessages?: AiChatMessage[];
        overrideHistoryBeforeSend?: AiChatMessage[];
        alreadyLockedSending?: boolean;
        deferPersistenceUntilSuccess?: boolean;
        rollbackSessionOnFailure?: AiChatSession;
      },
    ): Promise<boolean> => {
      const hasAudio = Boolean(options?.userAudioUri);
      const effectiveImageUris = dedupeImageUris([
        ...(Array.isArray(options?.userImageUris) ? options.userImageUris : []),
        options?.userImageUri,
      ]);
      const effectiveImageUri = effectiveImageUris[0];
      const effectivePreparedImages = [
        ...(Array.isArray(options?.preparedImages) ? options.preparedImages : []),
        ...(options?.preparedImage?.base64 ? [options.preparedImage] : []),
      ].filter((img) => Boolean(img?.base64));
      const hasImage =
        effectiveImageUris.length > 0 || effectivePreparedImages.length > 0;
      const textToSend = (rawText ?? inputText).trim();
      if (!textToSend && !hasAudio && !hasImage) return false;

      if (!options?.alreadyLockedSending) {
        if (isSendingRef.current || isSending || confirmingProposalRef.current) {
          return false;
        }
        isSendingRef.current = true;
        setIsSending(true);
      }

      let liveVoiceStreamer: ReturnType<typeof createLiveVoiceStreamer> | null =
        null;
      let turnSucceeded = false;
      let turnFailedOrCancelled = false;
      const savedAudioBox: { current: { uri: string; durationMs: number } | null } = {
        current: null,
      };
      const isRegenerateInPlace = Boolean(options?.replaceAssistantMessageId);
      const deferPersist =
        isRegenerateInPlace || Boolean(options?.deferPersistenceUntilSuccess);

      try {
        // Upfront vision-support check before appending or uploading an image
        if (hasImage) {
          try {
            const aiConfig = await getAIConfig();
            const effectiveModel =
              aiConfig.provider === "gemini" &&
              selectedModelIdRef.current &&
              selectedModelIdRef.current !== "auto"
                ? selectedModelIdRef.current
                : aiConfig.model;
            const visionCheck = checkModelSupportsImages(
              aiConfig.provider,
              effectiveModel,
            );
            if (!visionCheck.supported) {
              showError(
                visionCheck.reason ||
                  "The selected model does not support images. Switch to a vision-capable model before sending photos.",
              );
              return false;
            }
          } catch {
            // Proceed and let sendAiChatMessage surface any config issue
          }
        }

        await handleStopSpeaking();

        const currentSession = activeSessionRef.current;
        let baseMessages = options?.overrideBaseMessages ?? currentSession.messages;
        if (options?.replaceErrorMessageId) {
          baseMessages = baseMessages.filter(
            (m) => m.id !== options.replaceErrorMessageId,
          );
        }

        const replaceAssistantIdx = isRegenerateInPlace
          ? baseMessages.findIndex(
              (m) => m.id === options?.replaceAssistantMessageId,
            )
          : -1;
        const originalAssistantMsg =
          isRegenerateInPlace && replaceAssistantIdx >= 0
            ? baseMessages[replaceAssistantIdx]
            : null;

        const historyBeforeSend = options?.overrideHistoryBeforeSend
          ? options.overrideHistoryBeforeSend
          : options?.reuseExistingUserMessage
            ? baseMessages.slice(0, -1)
            : baseMessages;

        const userMsgId = options?.reuseExistingUserMessage
          ? baseMessages[baseMessages.length - 1]?.id || `user_${Date.now()}`
          : `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

        const userMsg: AiChatMessage = options?.reuseExistingUserMessage
          ? baseMessages[baseMessages.length - 1]
          : {
              id: userMsgId,
              role: "user",
              text:
                textToSend ||
                (hasAudio
                  ? "Voice message"
                  : effectiveImageUris.length > 1
                    ? `${effectiveImageUris.length} photo attachments`
                    : "Photo attachment"),
              createdAt: new Date().toISOString(),
              audioUri: options?.userAudioUri,
              audioDurationMs: options?.userAudioDurationMs,
              isVoiceMessage: hasAudio,
              ...(effectiveImageUri
                ? {
                    imageUri: effectiveImageUri,
                    imageUris: effectiveImageUris,
                    imageMimeType:
                      effectivePreparedImages[0]?.mimeType || "image/jpeg",
                    imageWidth: options?.imageWidth,
                    imageHeight: options?.imageHeight,
                  }
                : {}),
            };

        const draftAssistantId =
          isRegenerateInPlace && options?.replaceAssistantMessageId
            ? options.replaceAssistantMessageId
            : `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const wantVoiceReply = voiceRepliesEnabledRef.current;

        // For regenerate-in-place, keep the original assistant reply intact until
        // the new reply actually succeeds (never blank or persist an empty message).
        const messagesWithUser: AiChatMessage[] = isRegenerateInPlace
          ? baseMessages
          : options?.reuseExistingUserMessage
            ? baseMessages
            : [...baseMessages, userMsg];

        const sessionWithUser: AiChatSession = {
          ...currentSession,
          periodFilter,
          language,
          updatedAt: new Date().toISOString(),
          messages: messagesWithUser,
        };

        activeSessionRef.current = sessionWithUser;
        setActiveSession(sessionWithUser);
        if (isRegenerateInPlace) {
          setRegeneratingMessageId(draftAssistantId);
        }
        if (rawText === undefined && !hasAudio) {
          setInputText("");
        }
        setStatusText(
          hasAudio
            ? "Listening to your voice note..."
            : hasImage
              ? "Analyzing image..."
              : isRegenerateInPlace
                ? "Regenerating reply..."
                : "Thinking...",
        );
        if (!deferPersist) {
          saveAiChatSession(sessionWithUser)
            .then((updatedList) => setSessions(updatedList))
            .catch(() => {});
        }

        let draftInserted = false;
        let latestUserTranscript: string | undefined;

        const detectedTurnLang: AiAnalysisLanguage = textToSend
          ? detectMessageLanguage(textToSend, languageRef.current)
          : languageRef.current;

        // Progressive live voice streamer when Voice Reply mode is ON
        const myVoiceToken = ++speechTokenRef.current;
        if (wantVoiceReply) {
          liveVoiceStreamer = createLiveVoiceStreamer(
            detectedTurnLang,
            `ai_${draftAssistantId}.wav`,
            {
              voiceName: selectedVoiceNameRef.current,
              onChunkStarted: () => {
                if (speechTokenRef.current === myVoiceToken) {
                  setLoadingSpeechMessageId(null);
                  setStreamingVoiceMessageId(draftAssistantId);
                }
              },
              onAudioSaved: (saved) => {
                if (turnFailedOrCancelled) return;
                savedAudioBox.current = saved;
                if (deferPersist && !turnSucceeded) {
                  return;
                }
                updateSessionMessage(
                  currentSession.id,
                  draftAssistantId,
                  (m) => ({
                    ...m,
                    audioUri: saved.uri,
                    audioDurationMs: saved.durationMs,
                    isVoiceMessage: true,
                  }),
                  true,
                );
              },
              onPlaybackDone: () => {
                if (speechTokenRef.current === myVoiceToken) {
                  setStreamingVoiceMessageId(null);
                  setLoadingSpeechMessageId(null);
                }
              },
            },
          );
          activeVoiceStreamerRef.current = liveVoiceStreamer;
        }

        try {
          const [freshDataset, freshMemories] = await Promise.all([
            loadFreshAiDataset(dataset),
            getAiMemories().catch(() => memoriesRef.current),
          ]);
          setTransactions(freshDataset.transactions);
          setWallets(freshDataset.wallets);
          setMemories(freshMemories);
          const now = new Date();
          const freshDateRange = getBillingCycleRangeForFilter(
            periodFilter,
            freshDataset.billingPeriodStartDay ?? billingPeriodStartDay,
            now,
          );
          const freshSnapshot = buildFinancialContext({
            periodLabel: periodFilter,
            startDate: freshDateRange.startDate,
            endDate: freshDateRange.endDate,
            transactions: freshDataset.transactions,
            categories: freshDataset.categories,
            budgets: freshDataset.budgets,
            debts: freshDataset.debts,
            debtPayments: freshDataset.debtPayments,
            wallets: freshDataset.wallets,
            currency: freshDataset.currency,
            billingPeriodStartDay: freshDataset.billingPeriodStartDay,
            includeSecretVaults: freshDataset.includeSecretVaults,
            referenceDate: now,
          });
          const result = await sendAiChatMessage({
            history: historyBeforeSend,
            userText: textToSend,
            userAudioUri: options?.userAudioUri,
            userImageUri: effectiveImageUri,
            userImageUris: effectiveImageUris,
            preparedImages:
              effectivePreparedImages.length >= effectiveImageUris.length &&
              effectivePreparedImages.length > 0
                ? effectivePreparedImages
                : undefined,
            snapshot: freshSnapshot,
            dataset: freshDataset,
            memories: freshMemories,
            language: "auto",
            preferredModel: selectedModelIdRef.current,
            userDisplayName: authDisplayName,
            onStatusChange: setStatusText,
            onResetDraft: () => {
              // Cancel any started TTS streamer if an unvalidated draft was reset
              if (liveVoiceStreamer) {
                liveVoiceStreamer.cancel();
                activeVoiceStreamerRef.current = null;
                liveVoiceStreamer = null;
                if (speechTokenRef.current === myVoiceToken) {
                  setStreamingVoiceMessageId(null);
                  setLoadingSpeechMessageId(null);
                }
              }
              if (draftInserted && activeSessionRef.current.id === currentSession.id) {
                draftInserted = false;
                setStreamingMessageId(null);
                if (isRegenerateInPlace && originalAssistantMsg) {
                  updateSessionMessage(
                    currentSession.id,
                    draftAssistantId,
                    () => originalAssistantMsg,
                    false,
                  );
                } else {
                  setActiveSession({
                    ...activeSessionRef.current,
                    messages: activeSessionRef.current.messages.filter(
                      (m) => m.id !== draftAssistantId,
                    ),
                  });
                }
              }
            },
            onUserTranscript: (transcript) => {
              latestUserTranscript = transcript;
              updateSessionMessage(
                currentSession.id,
                userMsgId,
                (m) => ({ ...m, text: transcript }),
                false,
              );
            },
            onStreamText: (visibleText) => {
              if (activeSessionRef.current.id !== currentSession.id) return;
              const liveLang = detectMessageLanguage(visibleText, detectedTurnLang);
              if (!draftInserted) {
                draftInserted = true;
                setStreamingMessageId(draftAssistantId);
                if (wantVoiceReply) {
                  setLoadingSpeechMessageId(draftAssistantId);
                }
                if (isRegenerateInPlace) {
                  updateSessionMessage(
                    currentSession.id,
                    draftAssistantId,
                    (m) => ({
                      ...m,
                      text: visibleText,
                      language: liveLang,
                      isError: false,
                      isVoiceMessage: wantVoiceReply,
                    }),
                    false,
                  );
                } else {
                  const draftMsg: AiChatMessage = {
                    id: draftAssistantId,
                    role: "assistant",
                    text: visibleText,
                    language: liveLang,
                    isVoiceMessage: wantVoiceReply,
                    createdAt: new Date().toISOString(),
                  };
                  const updatedMsgs = activeSessionRef.current.messages.map((m) =>
                    m.id === userMsgId && latestUserTranscript
                      ? { ...m, text: latestUserTranscript }
                      : m,
                  );
                  setActiveSession({
                    ...activeSessionRef.current,
                    messages: [...updatedMsgs, draftMsg],
                  });
                }
              } else {
                updateSessionMessage(
                  currentSession.id,
                  draftAssistantId,
                  (m) => ({ ...m, text: visibleText }),
                  false,
                );
              }

              liveVoiceStreamer?.pushStreamedText(visibleText);
            },
          });

          turnSucceeded = true;

          const finalTranscript = result.userTranscript || latestUserTranscript;
          if (result.assistantMessage.language) {
            setLanguageState(result.assistantMessage.language);
          }

          let newlySavedMemoryTexts: string[] | undefined;
          if (result.newMemories && result.newMemories.length > 0) {
            const batchRes = await addAiMemoriesBatch(result.newMemories, "ai");
            setMemories(batchRes.memories);
            if (batchRes.addedItems.length > 0) {
              newlySavedMemoryTexts = batchRes.addedItems.map((m) => m.content);
            }
          }

          const savedAudio = savedAudioBox.current;
          const rawFinalAssistant: AiChatMessage = {
            ...result.assistantMessage,
            id: draftAssistantId,
            isVoiceMessage: wantVoiceReply || result.assistantMessage.isVoiceMessage,
            ...(savedAudio
              ? {
                  audioUri: savedAudio.uri,
                  audioDurationMs: savedAudio.durationMs,
                }
              : {}),
            ...(newlySavedMemoryTexts ? { memoriesSaved: newlySavedMemoryTexts } : {}),
          };
          const finalAssistant: AiChatMessage = isRegenerateInPlace
            ? mergeRegeneratedAssistantReply(originalAssistantMsg, rawFinalAssistant)
            : rawFinalAssistant;

          const baseMessagesForFinish =
            activeSessionRef.current.id === currentSession.id
              ? activeSessionRef.current.messages
              : sessionWithUser.messages;
          const currentMsgs = baseMessagesForFinish.map((m) =>
            m.id === userMsgId && finalTranscript
              ? { ...m, text: finalTranscript }
              : m,
          );
          const alreadyHasDraft = currentMsgs.some(
            (m) => m.id === draftAssistantId,
          );
          const finalMessages = alreadyHasDraft
            ? currentMsgs.map((m) =>
                m.id === draftAssistantId
                  ? {
                      ...finalAssistant,
                      audioUri:
                        savedAudio?.uri ||
                        finalAssistant.audioUri ||
                        (isRegenerateInPlace ? undefined : m.audioUri),
                      audioDurationMs:
                        savedAudio?.durationMs ||
                        finalAssistant.audioDurationMs ||
                        (isRegenerateInPlace ? undefined : m.audioDurationMs),
                    }
                  : m,
              )
            : [...currentMsgs, finalAssistant];

          const completedSession: AiChatSession = {
            ...sessionWithUser,
            updatedAt: new Date().toISOString(),
            messages: finalMessages,
          };

          if (activeSessionRef.current.id === completedSession.id) {
            activeSessionRef.current = completedSession;
            setActiveSession(completedSession);
          }
          setStreamingMessageId(null);
          setRegeneratingMessageId(null);
          saveAiChatSession(completedSession)
            .then((updatedList) => setSessions(updatedList))
            .catch(() => {});

          if (wantVoiceReply && finalAssistant.text) {
            if (!liveVoiceStreamer) {
              const recreated = createLiveVoiceStreamer(
                finalAssistant.language || detectedTurnLang,
                `ai_${draftAssistantId}.wav`,
                {
                  voiceName: selectedVoiceNameRef.current,
                  onChunkStarted: () => {
                    if (speechTokenRef.current === myVoiceToken) {
                      setLoadingSpeechMessageId(null);
                      setStreamingVoiceMessageId(draftAssistantId);
                    }
                  },
                  onAudioSaved: (saved) => {
                    if (turnFailedOrCancelled) return;
                    savedAudioBox.current = saved;
                    updateSessionMessage(
                      currentSession.id,
                      draftAssistantId,
                      (m) => ({
                        ...m,
                        audioUri: saved.uri,
                        audioDurationMs: saved.durationMs,
                        isVoiceMessage: true,
                      }),
                      true,
                    );
                  },
                  onPlaybackDone: () => {
                    if (speechTokenRef.current === myVoiceToken) {
                      setStreamingVoiceMessageId(null);
                      setLoadingSpeechMessageId(null);
                    }
                  },
                },
              );
              liveVoiceStreamer = recreated;
              activeVoiceStreamerRef.current = recreated;
            }
            liveVoiceStreamer.finish(finalAssistant.text).catch(() => {});
          }
          return true;
        } catch (err: any) {
          turnFailedOrCancelled = true;
          liveVoiceStreamer?.cancel();
          setStreamingMessageId(null);
          setRegeneratingMessageId(null);
          setStreamingVoiceMessageId(null);
          setLoadingSpeechMessageId(null);

          const errText = formatChatErrorMessage(err);

          // Edit-replace rollback: restore the full original conversation and
          // never persist a truncated session on send failure.
          if (options?.rollbackSessionOnFailure) {
            const restored = options.rollbackSessionOnFailure;
            if (activeSessionRef.current.id === restored.id) {
              activeSessionRef.current = restored;
              setActiveSession(restored);
            }
            showError(errText);
            return false;
          }

          const errorMsg: AiChatMessage = {
            id: isRegenerateInPlace ? draftAssistantId : `err_${Date.now()}`,
            role: "assistant",
            text: errText,
            language: "en",
            createdAt: new Date().toISOString(),
            isError: true,
            retryPrompt: textToSend || latestUserTranscript,
            ...(effectiveImageUri
              ? {
                  retryImageUri: effectiveImageUri,
                  retryImageUris: effectiveImageUris,
                }
              : {}),
          };

          const baseMessagesForError =
            activeSessionRef.current.id === currentSession.id
              ? activeSessionRef.current.messages
              : sessionWithUser.messages;

          let nextMessages: AiChatMessage[];
          let shouldPersistFailure = true;
          if (isRegenerateInPlace) {
            const outcome = resolveRegenerateFailureMessages(
              baseMessagesForError,
              draftAssistantId,
              originalAssistantMsg,
              errorMsg,
            );
            nextMessages = outcome.messages;
            if (outcome.preservedOriginal) {
              shouldPersistFailure = false;
              showError(errText);
            }
          } else {
            nextMessages = [
              ...baseMessagesForError.filter((m) => m.id !== draftAssistantId),
              errorMsg,
            ];
          }

          const failedSession: AiChatSession = {
            ...sessionWithUser,
            updatedAt: new Date().toISOString(),
            messages: nextMessages,
          };
          if (activeSessionRef.current.id === failedSession.id) {
            activeSessionRef.current = failedSession;
            setActiveSession(failedSession);
          }
          if (shouldPersistFailure) {
            saveAiChatSession(failedSession)
              .then((updatedList) => setSessions(updatedList))
              .catch(() => {});
          }
          return false;
        }
      } finally {
        if (!options?.alreadyLockedSending) {
          isSendingRef.current = false;
          setIsSending(false);
        }
        refreshQuotaSummary().catch(() => {});
      }
    },
    [
      inputText,
      isSending,
      handleStopSpeaking,
      periodFilter,
      language,
      snapshot,
      dataset,
      dateRange,
      authDisplayName,
      updateSessionMessage,
      refreshQuotaSummary,
      showError,
    ],
  );

  const commitEditSubmission = useCallback(
    async (
      targetMessageId: string,
      mode: EditApplyMode,
      textToSend: string,
      draftImages: PersistedChatImage[],
    ) => {
      if (isSendingRef.current || isSending || confirmingProposalRef.current) return;
      const draftImageUris = draftImages
        .map((img) => img.localUri)
        .filter(Boolean);
      const hasImage = draftImageUris.length > 0;
      if (!textToSend && !hasImage) return;

      // Close double-submit window synchronously before any async validation await
      isSendingRef.current = true;
      setIsSending(true);
      const originalSessionSnapshot = activeSessionRef.current;
      const savedExistingUriSet = new Set(existingImageUrisRef.current);
      let resolvedPreparedImages: Array<{ base64: string; mimeType: string }> = [];

      try {
        const outcome = await executeGuardedEditSubmission({
          messages: originalSessionSnapshot.messages,
          targetMessageId,
          mode,
          textToSend,
          retainedImageUri: draftImageUris[0] ?? null,
          retainedImageUris: draftImageUris,
          validateBeforeSend: async () => {
            if (!hasImage) return { ok: true };
            const aiConfig = await getAIConfig();
            const effectiveModel =
              aiConfig.provider === "gemini" &&
              selectedModelIdRef.current &&
              selectedModelIdRef.current !== "auto"
                ? selectedModelIdRef.current
                : aiConfig.model;
            const visionCheck = checkModelSupportsImages(
              aiConfig.provider,
              effectiveModel,
            );
            if (!visionCheck.supported) {
              return {
                ok: false,
                error:
                  visionCheck.reason ||
                  "The selected model does not support images. Switch to a vision-capable model before sending photos.",
              };
            }
            try {
              resolvedPreparedImages = await resolveChatImagesForUpload(draftImages);
            } catch (loadErr: any) {
              return {
                ok: false,
                error:
                  loadErr?.message ||
                  "One or more existing photos could not be loaded from this device. Remove unavailable photos before saving your edit.",
              };
            }
            if (resolvedPreparedImages.length !== draftImageUris.length) {
              return {
                ok: false,
                error:
                  "Could not load all attached photos for this edit. Remove unavailable photos and try again.",
              };
            }
            return { ok: true };
          },
          onClearDraft: () => {
            setEditingMessageId(null);
            setAttachedImages([]);
            existingImageUrisRef.current = new Set();
            setInputText("");
          },
          onRestoreDraft:
            mode === "replace"
              ? () => {
                  setEditingMessageId(targetMessageId);
                  setAttachedImages(draftImages);
                  existingImageUrisRef.current = savedExistingUriSet;
                  setInputText(textToSend);
                }
              : undefined,
          onSend: (baseMessages) =>
            executeSendTurn(textToSend, {
              userImageUri: draftImageUris[0],
              userImageUris: draftImageUris,
              preparedImages:
                resolvedPreparedImages.length > 0
                  ? resolvedPreparedImages
                  : undefined,
              imageWidth: draftImages[0]?.width,
              imageHeight: draftImages[0]?.height,
              overrideBaseMessages: baseMessages,
              overrideHistoryBeforeSend: baseMessages,
              alreadyLockedSending: true,
              deferPersistenceUntilSuccess: mode === "replace",
              rollbackSessionOnFailure:
                mode === "replace" ? originalSessionSnapshot : undefined,
            }),
          onDeleteFiles: async (removedImageUris, removedAudioUris) => {
            if (removedImageUris.length > 0) {
              await deleteChatImageFiles(removedImageUris).catch(() => {});
            }
            if (removedAudioUris.length > 0) {
              await Promise.all(
                removedAudioUris.map((uri) =>
                  FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {}),
                ),
              );
            }
          },
        });

        if (!outcome.ok && outcome.error) {
          showError(outcome.error);
        }
      } finally {
        isSendingRef.current = false;
        setIsSending(false);
      }
    },
    [isSending, executeSendTurn, showError],
  );

  const sendMessage = useCallback(
    async (
      rawText?: string,
      options?: {
        userAudioUri?: string;
        userAudioDurationMs?: number;
        userImageUri?: string;
        userImageUris?: string[];
        replaceErrorMessageId?: string;
        reuseExistingUserMessage?: boolean;
      },
    ) => {
      if (
        !canUseAi ||
        isSendingRef.current ||
        isSending ||
        isPreparingImage ||
        confirmingProposalRef.current
      ) {
        if (!canUseAi) {
          showError(
            isGuest
              ? "Sign in with an account to use Financy AI. Guest mode does not include AI."
              : "Financy AI is not available for this session.",
          );
        }
        return;
      }

      const isDirectComposerSend = rawText === undefined && !options?.userAudioUri;
      const draftImages = isDirectComposerSend ? attachedImages : [];
      const textToSend = (rawText ?? inputText).trim();
      const effectiveImageUris = dedupeImageUris([
        ...(Array.isArray(options?.userImageUris) ? options.userImageUris : []),
        options?.userImageUri,
        ...draftImages.map((img) => img.localUri),
      ]);
      const effectiveImageUri = effectiveImageUris[0];
      const draftPrepared = draftImages
        .filter((img) => Boolean(img.base64))
        .map((img) => ({ base64: img.base64, mimeType: img.mimeType }));

      if (!textToSend && !options?.userAudioUri && effectiveImageUris.length === 0) return;

      // Handle sending an edited owner message cleanly
      if (isDirectComposerSend && editingMessageId) {
        const targetId = editingMessageId;
        const followingExists = hasFollowingAiReplies(
          activeSessionRef.current.messages,
          targetId,
        );
        if (followingExists) {
          AlertService.alert(
            "Edit message",
            "Replies already follow this message. Replace the conversation from here, or send your edit as a new message at the end?",
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Send as new",
                onPress: () => {
                  commitEditSubmission(targetId, "append", textToSend, draftImages).catch(
                    () => {},
                  );
                },
              },
              {
                text: "Replace from here",
                style: "destructive",
                onPress: () => {
                  commitEditSubmission(targetId, "replace", textToSend, draftImages).catch(
                    () => {},
                  );
                },
              },
            ],
          );
          return;
        }
        await commitEditSubmission(targetId, "replace", textToSend, draftImages);
        return;
      }

      if (isDirectComposerSend && draftImages.length > 0) {
        // Lock sending synchronously BEFORE awaiting vision validation so rapid taps cannot double-submit
        isSendingRef.current = true;
        setIsSending(true);
        try {
          // Verify model vision support BEFORE clearing the composer preview so user doesn't lose their photos
          try {
            const aiConfig = await getAIConfig();
            const effectiveModel =
              aiConfig.provider === "gemini" &&
              selectedModelIdRef.current &&
              selectedModelIdRef.current !== "auto"
                ? selectedModelIdRef.current
                : aiConfig.model;
            const visionCheck = checkModelSupportsImages(
              aiConfig.provider,
              effectiveModel,
            );
            if (!visionCheck.supported) {
              showError(
                visionCheck.reason ||
                  "The selected model does not support images. Switch to a vision-capable model before sending photos.",
              );
              return;
            }
          } catch {}

          setAttachedImages([]);
          existingImageUrisRef.current = new Set();
          setInputText("");

          await executeSendTurn(rawText, {
            ...options,
            userImageUri: effectiveImageUri,
            userImageUris: effectiveImageUris,
            preparedImages: draftPrepared.length > 0 ? draftPrepared : undefined,
            imageWidth: draftImages[0]?.width,
            imageHeight: draftImages[0]?.height,
            alreadyLockedSending: true,
          });
        } finally {
          isSendingRef.current = false;
          setIsSending(false);
        }
        return;
      }

      await executeSendTurn(rawText, {
        ...options,
        userImageUri: effectiveImageUri,
        userImageUris: effectiveImageUris,
        preparedImages: draftPrepared.length > 0 ? draftPrepared : undefined,
        imageWidth: draftImages[0]?.width,
        imageHeight: draftImages[0]?.height,
      });
    },
    [
      canUseAi,
      isGuest,
      isSending,
      isPreparingImage,
      attachedImages,
      inputText,
      editingMessageId,
      commitEditSubmission,
      executeSendTurn,
      showError,
    ],
  );

  const handleOpenImagePicker = useCallback(async () => {
    if (isSending || isRecording || isPreparingImage) return;
    if (attachedImages.length >= MAX_CHAT_IMAGES_PER_MESSAGE) {
      showError(
        `You can attach up to ${MAX_CHAT_IMAGES_PER_MESSAGE} photos per message.`,
      );
      return;
    }
    try {
      const aiConfig = await getAIConfig();
      const effectiveModel =
        aiConfig.provider === "gemini" &&
        selectedModelIdRef.current &&
        selectedModelIdRef.current !== "auto"
          ? selectedModelIdRef.current
          : aiConfig.model;
      const visionCheck = checkModelSupportsImages(
        aiConfig.provider,
        effectiveModel,
      );
      if (!visionCheck.supported) {
        showError(
          visionCheck.reason ||
            "The selected model does not support images. Switch to a vision-capable model in Settings first.",
        );
        return;
      }
    } catch {}
    setShowImageSourceModal(true);
  }, [
    isSending,
    isRecording,
    isPreparingImage,
    attachedImages.length,
    showError,
  ]);

  const handlePickChatImage = useCallback(
    async (source: "camera" | "gallery") => {
      setShowImageSourceModal(false);
      if (isSending || isPreparingImage) return;

      const remainingSlots = Math.max(
        0,
        MAX_CHAT_IMAGES_PER_MESSAGE - attachedImages.length,
      );
      if (remainingSlots === 0) {
        showError(
          `You can attach up to ${MAX_CHAT_IMAGES_PER_MESSAGE} photos per message.`,
        );
        return;
      }

      const permissionCheck =
        source === "camera"
          ? await ImagePicker.getCameraPermissionsAsync().catch(() => ({
              granted: false,
            }))
          : await ImagePicker.getMediaLibraryPermissionsAsync().catch(() => ({
              granted: false,
            }));

      if (!permissionCheck.granted) {
        const confirmed = await confirmPermissionPriming(
          source === "camera"
            ? CAMERA_PERMISSION_PRIMING
            : GALLERY_PERMISSION_PRIMING,
        );
        if (!confirmed) return;

        const requested =
          source === "camera"
            ? await ImagePicker.requestCameraPermissionsAsync().catch(() => ({
                granted: false,
              }))
            : await ImagePicker.requestMediaLibraryPermissionsAsync().catch(
                () => ({ granted: false }),
              );
        if (!requested.granted) {
          showError(
            source === "camera"
              ? "Camera permission was denied. Enable camera access in device settings to take a photo."
              : "Photo library permission was denied. Enable photo access in device settings to attach images.",
          );
          return;
        }
      }

      try {
        const pickerResult =
          source === "camera"
            ? await ImagePicker.launchCameraAsync({
                mediaTypes: ["images"],
                quality: 0.9,
              })
            : await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ["images"],
                quality: 0.9,
                allowsMultipleSelection: true,
                selectionLimit: remainingSlots,
              });

        if (pickerResult.canceled || !pickerResult.assets?.length) {
          return;
        }

        const selectedUris = dedupeImageUris(
          pickerResult.assets.map((a) => a?.uri),
        ).slice(0, remainingSlots);
        if (selectedUris.length === 0) return;

        setIsPreparingImage(true);
        const preparedList: PersistedChatImage[] = [];
        for (const uri of selectedUris) {
          const prepared = await prepareAndPersistChatImage(uri);
          preparedList.push(prepared);
        }

        setAttachedImages((prev) => {
          const existingKeys = new Set(prev.map((item) => item.localUri));
          const merged = [...prev];
          for (const item of preparedList) {
            if (
              !existingKeys.has(item.localUri) &&
              merged.length < MAX_CHAT_IMAGES_PER_MESSAGE
            ) {
              existingKeys.add(item.localUri);
              merged.push(item);
            }
          }
          return merged;
        });
      } catch (err: any) {
        showError(
          err?.message ||
            "Could not prepare the selected photos. Please try different images.",
        );
      } finally {
        setIsPreparingImage(false);
      }
    },
    [isSending, isPreparingImage, attachedImages.length, showError],
  );

  const handleRemoveAttachedImage = useCallback((targetUri?: string) => {
    setAttachedImages((prev) => {
      if (prev.length === 0) return prev;
      const toRemove = targetUri
        ? prev.filter((item) => item.localUri === targetUri)
        : [prev[0]];
      const deletable = toRemove
        .map((item) => item.localUri)
        .filter((uri) => uri && !existingImageUrisRef.current.has(uri));
      if (deletable.length > 0) {
        deleteChatImageFiles(deletable).catch(() => {});
      }
      if (!targetUri) {
        return prev.slice(1);
      }
      return prev.filter((item) => item.localUri !== targetUri);
    });
  }, []);

  const handleCancelEditMessage = useCallback(() => {
    setEditingMessageId(null);
    setInputText("");
    setAttachedImages((prev) => {
      const deletable = prev
        .map((item) => item.localUri)
        .filter((uri) => uri && !existingImageUrisRef.current.has(uri));
      if (deletable.length > 0) {
        deleteChatImageFiles(deletable).catch(() => {});
      }
      return [];
    });
    existingImageUrisRef.current = new Set();
  }, []);

  const handleRetryMessage = useCallback(
    (targetMessage: AiChatMessage) => {
      if (!canUseAi) {
        showError(
          isGuest
            ? "Sign in with an account to use Financy AI. Guest mode does not include AI."
            : "Financy AI is not available for this session.",
        );
        return;
      }
      if (isSendingRef.current || isSending || confirmingProposalRef.current) return;
      const plan = resolveMessageRetryPlan(
        activeSessionRef.current.messages,
        targetMessage,
      );
      if (!plan) return;

      if (plan.kind === "regenerate_in_place") {
        executeSendTurn(plan.promptText, {
          userAudioUri: plan.userAudioUri,
          userAudioDurationMs: plan.userAudioDurationMs,
          userImageUri: plan.userImageUri,
          userImageUris: plan.userImageUris,
          replaceAssistantMessageId: plan.replaceAssistantMessageId,
          overrideHistoryBeforeSend: plan.historyBeforeTurn,
        }).catch(() => {});
        return;
      }

      // Owner message retry: resend exact payload (including image(s)/audio)
      // with history prior to this turn so the question is sent once, not twice.
      executeSendTurn(plan.promptText, {
        userAudioUri: plan.userAudioUri,
        userAudioDurationMs: plan.userAudioDurationMs,
        userImageUri: plan.userImageUri,
        userImageUris: plan.userImageUris,
        overrideHistoryBeforeSend: plan.historyBeforeTurn,
      }).catch(() => {});
    },
    [canUseAi, isGuest, isSending, executeSendTurn, showError],
  );

  const handleSwitchMessageVersion = useCallback(
    (messageId: string, direction: "prev" | "next") => {
      if (isSendingRef.current || isSending) return;
      const sessionId = activeSessionRef.current.id;
      updateSessionMessage(
        sessionId,
        messageId,
        (m) => switchMessageVersion(m, direction),
        true,
      );
    },
    [isSending, updateSessionMessage],
  );

  const handleOpenMessageMenu = useCallback(
    (message: AiChatMessage, anchor: MessageMenuAnchor) => {
      triggerHaptic("medium");
      setMessageMenuTarget({ message, anchor });
    },
    [],
  );

  const handleDismissMessageMenu = useCallback(() => {
    setMessageMenuTarget(null);
  }, []);

  const handleSelectMessageMenuAction = useCallback(
    (actionId: ChatMessageMenuActionId) => {
      const target = messageMenuTarget?.message;
      setMessageMenuTarget(null);
      if (!target) return;

      if (actionId === "copy") {
        const plain = formatMessageForCopy(target.text);
        if (plain) {
          Clipboard.setString(plain);
          showSuccess("Copied to clipboard");
        }
        return;
      }

      if (actionId === "edit" && target.role === "user") {
        if (isSending) return;
        const targetImageUris = getMessageImageUris(target);
        const isDefaultPlaceholder =
          targetImageUris.length > 0 &&
          (target.text.trim() === "Photo attachment" ||
            /^\d+ photo attachments$/i.test(target.text.trim()));
        const editableText = isDefaultPlaceholder ? "" : target.text;
        setEditingMessageId(target.id);
        setInputText(editableText);
        setAttachedImages((prev) => {
          const deletable = prev
            .map((item) => item.localUri)
            .filter((uri) => uri && !existingImageUrisRef.current.has(uri));
          if (deletable.length > 0) {
            deleteChatImageFiles(deletable).catch(() => {});
          }
          return targetImageUris.map((uri, idx) => ({
            localUri: uri,
            mimeType: "image/jpeg" as const,
            width: idx === 0 ? target.imageWidth || 0 : 0,
            height: idx === 0 ? target.imageHeight || 0 : 0,
            sizeBytes: 0,
            base64: "",
          }));
        });
        existingImageUrisRef.current = new Set(targetImageUris);
        // Eagerly hydrate existing images' base64 from disk in the background so
        // editing + adding a new image keeps every photo ready for upload.
        for (const uri of targetImageUris) {
          loadChatImageForUpload(uri)
            .then((loaded) => {
              if (!isMountedRef.current) return;
              setAttachedImages((prev) =>
                prev.map((item) =>
                  item.localUri === uri && !item.base64
                    ? { ...item, base64: loaded.base64, mimeType: "image/jpeg" as const }
                    : item,
                ),
              );
            })
            .catch(() => {
              // Handled honestly at submit time via resolveChatImagesForUpload
            });
        }
        return;
      }

      if (actionId === "retry") {
        handleRetryMessage(target);
      }
    },
    [messageMenuTarget, isSending, handleRetryMessage, showSuccess],
  );

  // Native AAC Voice Recording (sends the REAL recording directly to Gemini!)
  const stopRecordingTimer = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  };

  const handleToggleVoiceRecording = useCallback(async () => {
    if (isSending) return;

    if (isRecording) {
      stopRecordingTimer();
      setIsRecording(false);
      setRecordingSeconds(0);
      try {
        const recorded = await stopVoiceRecording();
        sendMessage("", {
          userAudioUri: recorded.uri,
          userAudioDurationMs: recorded.durationMs,
        }).catch(() => {});
      } catch (err: any) {
        showError(
          err?.message || "Recording was too short. Please try again.",
        );
      }
      return;
    }

    await handleStopSpeaking();
    const granted = await requestMicPermission();
    if (!granted) {
      showError("Microphone permission is required for voice messages.");
      return;
    }

    try {
      await startVoiceRecording();
      setIsRecording(true);
      setRecordingSeconds(0);
      stopRecordingTimer();
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err: any) {
      setIsRecording(false);
      showError(err?.message || "Could not start voice recording.");
    }
  }, [isSending, isRecording, handleStopSpeaking, sendMessage, showError]);

  const handleCancelVoiceRecording = useCallback(async () => {
    stopRecordingTimer();
    setIsRecording(false);
    setRecordingSeconds(0);
    await cancelVoiceRecording();
  }, []);

  const clearComposerDraftState = useCallback(() => {
    setEditingMessageId(null);
    setMessageMenuTarget(null);
    setShowImageSourceModal(false);
    setInputText("");
    setAttachedImages((prev) => {
      const deletable = prev
        .map((item) => item.localUri)
        .filter((uri) => uri && !existingImageUrisRef.current.has(uri));
      if (deletable.length > 0) {
        deleteChatImageFiles(deletable).catch(() => {});
      }
      return [];
    });
    existingImageUrisRef.current = new Set();
  }, []);

  // Multi-session actions
  const handleNewChat = useCallback(() => {
    if (isSending) return;
    handleStopSpeaking().catch(() => {});
    if (liveVoice.isActive) {
      liveVoice.endLiveSession().catch(() => {});
    }
    clearComposerDraftState();
    const fresh = createEmptyChatSession(periodFilter, language);
    activeSessionRef.current = fresh;
    setActiveSession(fresh);
  }, [isSending, handleStopSpeaking, liveVoice, clearComposerDraftState, periodFilter, language]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      if (isSending) return;
      handleStopSpeaking().catch(() => {});
      const target = sessions.find((s) => s.id === sessionId);
      if (target) {
        clearComposerDraftState();
        activeSessionRef.current = target;
        setActiveSession(target);
        setPeriodFilter(target.periodFilter);
      }
    },
    [isSending, handleStopSpeaking, sessions, clearComposerDraftState],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (isSending) return;
      const deletingActive = activeSessionRef.current.id === sessionId;
      if (deletingActive) {
        await handleStopSpeaking();
        clearComposerDraftState();
      }
      const remaining = await deleteAiChatSession(sessionId);
      setSessions(remaining);
      if (deletingActive) {
        const nextSession =
          remaining[0] ?? createEmptyChatSession(periodFilter, language);
        activeSessionRef.current = nextSession;
        setActiveSession(nextSession);
      }
    },
    [isSending, handleStopSpeaking, clearComposerDraftState, periodFilter, language],
  );

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeAiCloudSync(() => {
      Promise.all([
        getAiChatSessions().catch(() => []),
        getAiMemories().catch(() => []),
      ])
        .then(([freshSessions, freshMemories]) => {
          if (!active) return;
          setMemories(freshMemories);
          setSessions(freshSessions);
          if (
            activeSessionRef.current.messages.length === 0 &&
            freshSessions.length > 0 &&
            !params.initialPrompt
          ) {
            activeSessionRef.current = freshSessions[0];
            setActiveSession(freshSessions[0]);
          }
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [params.initialPrompt]);

  const handleClearAllSessions = useCallback(async () => {
    if (isSending) return;
    await handleStopSpeaking();
    clearComposerDraftState();
    try {
      await clearAllAiChatSessions({ syncToCloud: true });
    } catch {
      // Error already surfaced; conversations were kept, do not claim cleared.
      setSessions(await getAiChatSessions().catch(() => sessions));
      return;
    }
    setSessions([]);
    const fresh = createEmptyChatSession(periodFilter, language);
    activeSessionRef.current = fresh;
    setActiveSession(fresh);
    setShowDrawer(false);
  }, [isSending, handleStopSpeaking, clearComposerDraftState, periodFilter, language, sessions]);

  const handleResetQuota = useCallback(async () => {
    await resetDailyGeminiUsage();
    await refreshQuotaSummary();
    showSuccess("Daily Gemini counters reset.");
  }, [refreshQuotaSummary, showSuccess]);

  const handleAddManualMemory = useCallback(
    async (content: string) => {
      const res = await addAiMemory(content, "preference", "user");
      setMemories(res.memories);
      if (res.added) {
        showSuccess("Saved to AI Memory.");
      } else {
        showError("Could not save that memory (duplicate or not allowed).");
      }
    },
    [showSuccess, showError],
  );

  const handleDeleteMemory = useCallback(async (id: string) => {
    const remaining = await deleteAiMemory(id);
    setMemories(remaining);
  }, []);

  const handleClearAllMemories = useCallback(async () => {
    try {
      await clearAllAiMemories({ syncToCloud: true });
    } catch {
      setMemories(await getAiMemories().catch(() => memories));
      return;
    }
    setMemories([]);
    showSuccess("AI Memory cleared.");
  }, [showSuccess, memories]);

  const handleConfirmProposedActions = useCallback(
    async (messageId: string, selectedActionIds: string[]) => {
      if (
        isSendingRef.current ||
        isSending ||
        confirmingProposalRef.current ||
        confirmingProposalMessageId
      ) {
        return;
      }
      const session = activeSessionRef.current;
      const targetMsg = session.messages.find((m) => m.id === messageId);
      if (
        !targetMsg ||
        !targetMsg.proposedActions?.length ||
        targetMsg.proposalStatus === "confirmed"
      ) {
        return;
      }

      const selectedSet = new Set(selectedActionIds);
      const actionsToRun = targetMsg.proposedActions.filter((a) =>
        selectedSet.has(a.id),
      );
      if (actionsToRun.length === 0) return;

      confirmingProposalRef.current = true;
      setConfirmingProposalMessageId(messageId);
      let savedCount = 0;
      let didTransfer = false;

      try {
        for (const action of actionsToRun) {
          // This handler runs ONLY from the card's explicit Confirm tap;
          // Cancel never reaches here, so nothing (delete included) is
          // applied without the owner's approval.
          const applied = await applyAiProposalOnConfirm(
            action,
            true,
            {
              deleteTransaction: async (act) => {
                if (!act.transactionId) {
                  throw new Error("Missing transaction ID for deletion.");
                }
                try {
                  await dispatch(deleteTransaction(act.transactionId)).unwrap();
                } catch (delErr: any) {
                  // Already gone (e.g. retry after partial failure) = done,
                  // not a blocker for the remaining actions.
                  if (!/not found|no such|missing/i.test(String(delErr?.message || delErr))) throw delErr;
                }
              },
              updateTransaction: async (act) => {
                if (!act.transactionId) {
                  throw new Error("Missing transaction ID for update.");
                }
                const existingTx = transactions.find(
                  (t) => t.id === act.transactionId,
                );
                const existingDateObj = existingTx ? new Date(existingTx.date) : null;
                const existingDateKey =
                  existingDateObj && !Number.isNaN(existingDateObj.getTime())
                    ? `${existingDateObj.getFullYear()}-${String(existingDateObj.getMonth() + 1).padStart(2, "0")}-${String(existingDateObj.getDate()).padStart(2, "0")}`
                    : null;
                const dateChanged = !existingDateKey || act.date !== existingDateKey;
                const shouldUpdateDate = dateChanged || Boolean(act.time);
                const safeDate = shouldUpdateDate
                  ? parseTransactionDate(act.date, act.time)
                  : undefined;

                // Learned rules were already applied when the proposal card
                // was created; save exactly what the card shows (including any
                // user edit) instead of silently swapping the category here.
                const effectiveCategoryId = act.categoryId;
                learnFromUserCorrection({
                  merchant: act.description,
                  categoryId: effectiveCategoryId,
                  walletId: act.accountId,
                  categoryName: act.categoryName,
                }).catch(() => {});
                await dispatch(
                  updateTransaction({
                    id: act.transactionId,
                    updates: {
                      amount: String(act.amount),
                      type: act.type,
                      categoryId: effectiveCategoryId || "",
                      budgetId: act.budgetId ?? "",
                      accountId: act.accountId,
                      description: act.description,
                      ...(safeDate ? { date: safeDate } : {}),
                      ...(act.note !== undefined ? { note: act.note } : {}),
                    },
                  }),
                ).unwrap();
              },
              transfer: async (act, idempotencyKey) => {
                if (!act.toAccountId) {
                  throw new Error("Missing destination wallet for transfer.");
                }
                await walletService.transferBetweenWallets(
                  act.accountId,
                  act.toAccountId,
                  act.amount,
                  {
                    description: act.description,
                    note: act.note,
                    date: parseTransactionDate(act.date, act.time),
                    idempotencyKey,
                  },
                );
                didTransfer = true;
              },
              addTransaction: async (act, idempotencyKey) => {
                const safeDate = parseTransactionDate(act.date, act.time);
                // Learned rules were already applied when the proposal card
                // was created; save exactly what the card shows (including any
                // user edit) instead of silently swapping the category here.
                const effectiveCategoryId = act.categoryId;
                learnFromUserCorrection({
                  merchant: act.description,
                  categoryId: effectiveCategoryId,
                  walletId: act.accountId,
                  categoryName: act.categoryName,
                }).catch(() => {});
                if (act.type === "expense" && effectiveCategoryId) {
                  recordCapturePattern({
                    categoryId: effectiveCategoryId,
                    amount: act.amount,
                    date: safeDate,
                  }).catch(() => {});
                }
                await dispatch(
                  addTransaction({
                    amount: String(act.amount),
                    type: act.type,
                    categoryId: effectiveCategoryId || "",
                    budgetId: act.budgetId,
                    accountId: act.accountId,
                    description: act.description,
                    date: safeDate,
                    note: act.note,
                    idempotencyKey,
                  }),
                ).unwrap();
              },
              createBudget: async (data) => {
                await dispatch(addBudget(data)).unwrap();
              },
              updateBudget: async (id, updates) => {
                await dispatch(updateBudget({ id, updates })).unwrap();
              },
            },
            action.id.startsWith("live_prop_")
              ? `ai_live_${action.id}`
              : `ai_${messageId}_${action.id}`,
          );
          if (applied) savedCount += 1;
        }

        if (didTransfer) {
          dispatch(invalidateTransactions());
        }
        db.transactions
          .getAllTransactions()
          .then((freshTxs) => setTransactions(freshTxs))
          .catch(() => {});
        walletService
          .refreshCache()
          .then((freshWallets) => setWallets(freshWallets))
          .catch(() => {});

        updateSessionMessage(
          session.id,
          messageId,
          (m) => ({
            ...m,
            proposalStatus: "confirmed",
            savedCount,
          }),
          true,
        );
        const budgetCount = actionsToRun.filter(isBudgetProposal).length;
        showSuccess(
          budgetCount === savedCount && savedCount === 1
            ? "Budget saved to Financy."
            : savedCount === 1
              ? "Transaction saved to Financy."
              : `Saved ${savedCount} changes to Financy.`,
        );
      } catch (err: any) {
        console.error("[AiChat] Proposal save failed:", err);
        const rawErr = String(err?.message || "");
        const causedByMatch = rawErr.match(/Caused by:\s*(.+)/i);
        const cleanErr = causedByMatch
          ? causedByMatch[1].trim()
          : rawErr || "Could not save transaction. Please try again.";
        showError(cleanErr);
      } finally {
        confirmingProposalRef.current = false;
        setConfirmingProposalMessageId(null);
      }
    },
    [
      isSending,
      confirmingProposalMessageId,
      transactions,
      dispatch,
      updateSessionMessage,
      showSuccess,
      showError,
    ],
  );

  const handleCancelProposedActions = useCallback(
    (messageId: string) => {
      if (isSendingRef.current || isSending) return;
      const session = activeSessionRef.current;
      updateSessionMessage(
        session.id,
        messageId,
        (m) => ({
          ...m,
          proposalStatus: "cancelled",
        }),
        true,
      );
    },
    [isSending, updateSessionMessage],
  );

  const visibleEditorWallets = useMemo(
    () =>
      wallets.filter(
        (w) =>
          !w.deleted &&
          !w.archived &&
          (includeSecretVaults || !isSecretWallet(w)),
      ),
    [wallets, includeSecretVaults],
  );

  const handleEditProposedAction = useCallback(
    (messageId: string, actionId: string) => {
      if (isSendingRef.current || isSending) return;
      const msg = activeSessionRef.current.messages.find(
        (m) => m.id === messageId,
      );
      if (!msg?.proposedActions?.length) return;
      const idx = msg.proposedActions.findIndex((a) => a.id === actionId);
      if (idx < 0) return;
      const act = msg.proposedActions[idx];
      // The row editor is transaction-shaped; budget/delete/transfer cards
      // show exact values and are confirm/cancel only.
      if (
        act.type === "transfer" ||
        act.kind === "delete_transaction" ||
        isBudgetProposal(act)
      ) {
        return;
      }

      setProposalEditData({
        description: act.description || "",
        amount: String(act.amount ?? ""),
        type: act.type === "income" ? "income" : "expense",
        categoryId: act.categoryId || "",
        budgetId: act.budgetId,
        accountId: act.accountId,
      });
      setEditingProposalTarget({ messageId, actionId, index: idx });
    },
    [isSending],
  );

  const handleSetProposalEditorIndex = useCallback((idx: number | null) => {
    if (idx === null) {
      setEditingProposalTarget(null);
    }
  }, []);

  const handleSaveProposedActionEdit = useCallback(() => {
    if (!editingProposalTarget) return;
    const numericAmount = parseMoneyInput(proposalEditData.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      showError("Enter a valid amount greater than 0.");
      return;
    }

    const safeProposalType: "income" | "expense" =
      proposalEditData.type === "income" ? "income" : "expense";
    const chosenCat = proposalEditData.categoryId
      ? categoriesMap[proposalEditData.categoryId]
      : undefined;
    const chosenBudget =
      safeProposalType === "expense" && proposalEditData.budgetId
        ? budgetsMap[proposalEditData.budgetId]
        : undefined;
    const chosenWallet = proposalEditData.accountId
      ? wallets.find((w) => w.id === proposalEditData.accountId)
      : undefined;

    const cleanDesc =
      proposalEditData.description.trim() ||
      chosenCat?.name ||
      (safeProposalType === "income" ? "Income" : "Expense");

    const session = activeSessionRef.current;
    updateSessionMessage(
      session.id,
      editingProposalTarget.messageId,
      (m) => ({
        ...m,
        proposedActions: (m.proposedActions || []).map((a) =>
          a.id === editingProposalTarget.actionId
            ? {
                ...a,
                type: safeProposalType,
                amount: Math.round(numericAmount * 100) / 100,
                description: cleanDesc,
                categoryId: chosenCat?.id || undefined,
                categoryName: chosenCat?.name || undefined,
                budgetId: chosenBudget?.id || undefined,
                budgetName: chosenBudget?.name || undefined,
                accountId: chosenWallet?.id || a.accountId,
                accountName: chosenWallet?.name || a.accountName,
              }
            : a,
        ),
      }),
      true,
    );
    setEditingProposalTarget(null);
  }, [
    editingProposalTarget,
    proposalEditData,
    categoriesMap,
    budgetsMap,
    wallets,
    updateSessionMessage,
    showError,
  ]);

  const handleQuickCreateCategory = useCallback(
    async (data: {
      name: string;
      type: "income" | "expense";
      color?: string;
      icon?: string;
    }) => {
      try {
        const created = await dispatch(
          addCategory({
            name: data.name,
            type: data.type || "expense",
            color: data.color || "#14B8A6",
            icon: data.icon || "pricetag",
          }),
        ).unwrap();
        setProposalEditData((prev) => ({ ...prev, categoryId: created.id }));
        setShowCreateCategoryModal(false);
        showSuccess(`Created "${created.name}"`);
      } catch {
        showError("Could not create category");
      }
    },
    [dispatch, showSuccess, showError],
  );

  const editingProposalItems = useMemo(() => {
    if (!editingProposalTarget) return [];
    const msg = activeSession.messages.find(
      (m) => m.id === editingProposalTarget.messageId,
    );
    return msg?.proposedActions || [];
  }, [editingProposalTarget, activeSession.messages]);

  useEffect(() => {
    if (
      canUseAi &&
      historyLoaded &&
      params.initialPrompt &&
      !initialPromptHandledRef.current
    ) {
      initialPromptHandledRef.current = true;
      sendMessage(params.initialPrompt);
    }
  }, [canUseAi, historyLoaded, params.initialPrompt, sendMessage]);

  const liveVoiceSupported = liveVoice.isSupported;

  const startLiveVoiceSession = useCallback(async () => {
    if (!canUseAi) {
      showError(
        isGuest
          ? "Sign in with an account to use Financy AI Live Voice. Guest mode does not include AI."
          : "Financy AI is not available for this session.",
      );
      return;
    }
    const targetSession = activeSessionRef.current;

    if (liveVoice.isActive) {
      if (liveVoice.activeChatSessionId === targetSession.id) {
        liveVoice.expandLiveSession();
        return;
      }
      // User switched to a different/new chat while an older voice call was minimized:
      // finish the old call first so its transcript stays on its own chat and never leaks here.
      await liveVoice.endLiveSession().catch(() => {});
    }

    await handleStopSpeaking().catch(() => {});
    await cancelVoiceRecording().catch(() => {});

    // Carry ONLY the currently open chat's messages as context; a new (empty) chat starts with empty context.
    const contextTurns: LiveTranscriptTurn[] = targetSession.messages
      .filter((m) => !m.isError && typeof m.text === "string" && m.text.trim().length > 0)
      .slice(-24)
      .map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text.trim(),
        createdAt: Date.parse(m.createdAt) || Date.now(),
      }));

    const targetSessionId = targetSession.id;

    await liveVoice.startLiveSession({
      voiceName: selectedVoiceName,
      language,
      periodFilter,
      includeSecretVaults,
      userDisplayName: authDisplayName,
      chatSessionId: targetSessionId,
      contextTurns,
      onMemorySaved: () => {
        if (!isMountedRef.current) return;
        getAiMemories()
          .then((list) => {
            if (isMountedRef.current) setMemories(list);
          })
          .catch(() => {});
      },
      onSessionEnded: (turns: LiveTranscriptTurn[], resolvedModel: string) => {
        if (turns.length === 0) return;
        const converted: AiChatMessage[] = turns.map((t) => ({
          id: t.id,
          role: t.role,
          text: t.text,
          createdAt: new Date(t.createdAt).toISOString(),
          modelUsed: t.role === "assistant" ? resolvedModel || "gemini-live" : undefined,
        }));
        const firstUserText = turns.find((t) => t.role === "user")?.text;

        const appendToSession = (base: AiChatSession): AiChatSession => ({
          ...base,
          title:
            base.messages.length === 0 && firstUserText
              ? firstUserText.slice(0, 42)
              : base.title,
          updatedAt: new Date().toISOString(),
          messages: [...base.messages, ...converted],
        });

        if (activeSessionRef.current.id === targetSessionId) {
          const updatedSession = appendToSession(activeSessionRef.current);
          if (isMountedRef.current) {
            activeSessionRef.current = updatedSession;
            setActiveSession(updatedSession);
          }
          saveAiChatSession(updatedSession)
            .then((list) => {
              if (isMountedRef.current) setSessions(list);
            })
            .catch(() => {});
          return;
        }

        // If the user switched to another chat while the call was minimized, persist the
        // transcript strictly to the chat that started this call without touching the open chat.
        getAiChatSessions()
          .then((all) => {
            const base = all.find((s) => s.id === targetSessionId) || targetSession;
            const updatedSession = appendToSession(base);
            return saveAiChatSession(updatedSession).then((list) => {
              if (isMountedRef.current) setSessions(list);
            });
          })
          .catch(() => {});
      },
    });
  }, [
    canUseAi,
    isGuest,
    handleStopSpeaking,
    includeSecretVaults,
    language,
    liveVoice,
    periodFilter,
    selectedVoiceName,
    authDisplayName,
    showError,
  ]);

  const handleGoBack = useCallback(() => {
    // Do NOT stop an active Live Voice call when navigating back — keep it floating!
    handleStopSpeaking().catch(() => {});
    cancelVoiceRecording().catch(() => {});
    if (navigation.canGoBack()) {
      navigation.goBack();
    }
  }, [handleStopSpeaking, navigation]);

  return {
    canUseAi,
    isGuest,
    periodFilter,
    setPeriodFilter,
    language,
    setLanguage,
    includeSecretVaults,
    toggleIncludeSecretVaults,
    hasSecretWallets,
    sessions,
    activeSessionId: activeSession.id,
    messages: activeSession.messages,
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
    editingProposalIndex: editingProposalTarget?.index ?? null,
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
    attachedImage: attachedImages[0] ?? null,
    attachedImages,
    maxImagesPerMessage: MAX_CHAT_IMAGES_PER_MESSAGE,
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
    handleStopSpeaking,
    handleNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleClearAllSessions,
    handleResetQuota,
    handleGoBack,
  };
}

export type AiChatScreenController = ReturnType<typeof useAiChatScreen>;

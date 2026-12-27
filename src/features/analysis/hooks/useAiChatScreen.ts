import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PermissionsAndroid, Platform } from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import { useDispatch, useSelector } from "react-redux";
import { createSelector } from "@reduxjs/toolkit";
import type { AppDispatch, RootState } from "../../../app/store";
import type {
  Budget,
  Category,
  Debt,
  DebtPayment,
  Transaction,
  WalletAccount,
} from "../../../shared/types";
import { getActiveCurrency, parseMoneyInput, parseTransactionDate } from "../../../shared/utils";
import { useToast } from "../../../shared/ui";
import { getAIConfigStatus } from "../../../infrastructure/ai/aiConfigService";
import {
  GEMINI_MODEL_METADATA,
  getDailyGeminiUsage,
  resetDailyGeminiUsage,
  type GeminiDailyUsage,
} from "../../../infrastructure/ai/geminiQuotaService";
import { useIsOwner } from "../../auth/hooks/useIsOwner";
import { addCategory } from "../../categories/store/categoriesSlice";
import {
  addTransaction,
  deleteTransaction,
  invalidateTransactions,
  updateTransaction,
} from "../../transactions/store/transactionsSlice";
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
import { db } from "../../../infrastructure/database/repositories";
import { useLiveVoice } from "../providers/LiveVoiceProvider";
import type { LiveTranscriptTurn } from "../services/aiLiveVoiceService";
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
  { name: "gemini-3.8-flash", shortLabel: "3.8 Flash" },
  { name: "gemini-3.5-flash-lite", shortLabel: "3.5 Lite" },
  { name: "gemini-3.1-flash-lite", shortLabel: "3.1 Lite" },
  { name: "gemma-4-31b", shortLabel: "Gemma 4" },
];

const CHAT_MODEL_CATALOG: Omit<AiChatModelChoice, "used" | "rpd" | "isRateLimited">[] = [
  {
    id: "auto",
    label: "Auto",
    shortLabel: "Auto",
    tagline: "Automatic routing across high-quota models (500/day, 14.4K fallback)",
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
    tagline: "Massive 14,400/day quota — practically unlimited chat",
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
  const isOwner = useIsOwner();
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
  const [historyLoaded, setHistoryLoaded] = useState(false);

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
      const models = KEY_DRAWER_MODELS.map((m) => {
        const meta = GEMINI_MODEL_METADATA[m.name];
        const rec = daily.models?.[m.name];
        return {
          name: m.name,
          shortLabel: m.shortLabel,
          used: rec?.requestCount || 0,
          rpd: meta?.rpd || 20,
          isRateLimited: Boolean(rec?.isRateLimited),
        };
      });
      setQuotaSummary({
        isOwner,
        provider: status.provider,
        hasCustomKey: status.hasCustomKey,
        activeModel: status.activeModel,
        availableModelsCount: status.availableGeminiModelsCount ?? 7,
        totalModelsCount: status.totalGeminiModelsCount ?? 7,
        totalRequestsToday: totalToday,
        models,
      });
    } catch {
      // Ignore quota refresh errors
    }
  }, [isOwner]);

  useEffect(() => {
    refreshQuotaSummary().catch(() => {});
  }, [refreshQuotaSummary, showDrawer]);

  useEffect(() => {
    let active = true;
    walletService
      .getWallets()
      .then((list) => {
        if (active) setWallets(list);
      })
      .catch(() => {});

    Promise.all([
      getAiAnalysisPreferences(),
      getAiChatSessions(),
      getVoiceReplyPreference(),
      getSelectedVoiceName(),
      getSelectedChatModel(),
      getCachedVoiceOptions(),
      getCachedVoiceSampleKeys(),
      getAiMemories(),
    ])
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
    return CHAT_MODEL_CATALOG.map((item) => {
      if (item.id === "auto") return item;
      const meta = GEMINI_MODEL_METADATA[item.id];
      const rec = dailyUsageSnapshot?.models?.[item.id];
      return {
        ...item,
        used: rec?.requestCount || 0,
        rpd: meta?.rpd,
        isRateLimited: Boolean(rec?.isRateLimited),
      };
    });
  }, [dailyUsageSnapshot]);

  const selectedModelLabel = useMemo(() => {
    return (
      CHAT_MODEL_CATALOG.find((m) => m.id === selectedModelId)?.shortLabel ||
      "Auto"
    );
  }, [selectedModelId]);

  // Play / Pause / Progressive TTS on any voice note or text bubble
  const handleTogglePlayVoice = useCallback(
    async (message: AiChatMessage) => {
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

  const sendMessage = useCallback(
    async (
      rawText?: string,
      options?: {
        userAudioUri?: string;
        userAudioDurationMs?: number;
        replaceErrorMessageId?: string;
        reuseExistingUserMessage?: boolean;
      },
    ) => {
      const hasAudio = Boolean(options?.userAudioUri);
      const textToSend = (rawText ?? inputText).trim();
      if ((!textToSend && !hasAudio) || isSending) return;

      await handleStopSpeaking();

      const currentSession = activeSessionRef.current;
      let baseMessages = currentSession.messages;
      if (options?.replaceErrorMessageId) {
        baseMessages = baseMessages.filter(
          (m) => m.id !== options.replaceErrorMessageId,
        );
      }

      const historyBeforeSend = options?.reuseExistingUserMessage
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
            text: textToSend || "Voice message",
            createdAt: new Date().toISOString(),
            audioUri: options?.userAudioUri,
            audioDurationMs: options?.userAudioDurationMs,
            isVoiceMessage: hasAudio,
          };

      const draftAssistantId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const wantVoiceReply = voiceRepliesEnabledRef.current;

      const messagesWithUser: AiChatMessage[] = options?.reuseExistingUserMessage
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
      if (!rawText && !hasAudio) {
        setInputText("");
      }
      setIsSending(true);
      setStatusText(hasAudio ? "Listening to your voice note..." : "Thinking...");
      saveAiChatSession(sessionWithUser)
        .then((updatedList) => setSessions(updatedList))
        .catch(() => {});

      let draftInserted = false;
      let latestUserTranscript: string | undefined;

      const detectedTurnLang: AiAnalysisLanguage = textToSend
        ? detectMessageLanguage(textToSend, languageRef.current)
        : languageRef.current;

      // Progressive live voice streamer when Voice Reply mode is ON
      let liveVoiceStreamer: ReturnType<typeof createLiveVoiceStreamer> | null =
        null;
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
        const result = await sendAiChatMessage({
          history: historyBeforeSend,
          userText: textToSend,
          userAudioUri: options?.userAudioUri,
          snapshot,
          dataset,
          memories: memoriesRef.current,
          language: "auto",
          preferredModel: selectedModelIdRef.current,
          onStatusChange: setStatusText,
          onResetDraft: () => {
            if (draftInserted && activeSessionRef.current.id === currentSession.id) {
              draftInserted = false;
              setStreamingMessageId(null);
              setActiveSession({
                ...activeSessionRef.current,
                messages: activeSessionRef.current.messages.filter(
                  (m) => m.id !== draftAssistantId,
                ),
              });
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

        const finalAssistant: AiChatMessage = {
          ...result.assistantMessage,
          id: draftAssistantId,
          isVoiceMessage: wantVoiceReply || result.assistantMessage.isVoiceMessage,
          ...(newlySavedMemoryTexts ? { memoriesSaved: newlySavedMemoryTexts } : {}),
        };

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
                    audioUri: m.audioUri || finalAssistant.audioUri,
                    audioDurationMs:
                      m.audioDurationMs || finalAssistant.audioDurationMs,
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
        saveAiChatSession(completedSession)
          .then((updatedList) => setSessions(updatedList))
          .catch(() => {});

        if (liveVoiceStreamer && finalAssistant.text) {
          liveVoiceStreamer.finish(finalAssistant.text).catch(() => {});
        }
      } catch (err: any) {
        liveVoiceStreamer?.cancel();
        setStreamingMessageId(null);
        setStreamingVoiceMessageId(null);
        setLoadingSpeechMessageId(null);

        const errorMsg: AiChatMessage = {
          id: `err_${Date.now()}`,
          role: "assistant",
          text: formatChatErrorMessage(err),
          language: "en",
          createdAt: new Date().toISOString(),
          isError: true,
          retryPrompt: textToSend || latestUserTranscript,
        };

        const baseMessagesForError =
          activeSessionRef.current.id === currentSession.id
            ? activeSessionRef.current.messages
            : sessionWithUser.messages;
        const withoutDraft = baseMessagesForError.filter(
          (m) => m.id !== draftAssistantId,
        );
        const failedSession: AiChatSession = {
          ...sessionWithUser,
          updatedAt: new Date().toISOString(),
          messages: [...withoutDraft, errorMsg],
        };
        if (activeSessionRef.current.id === failedSession.id) {
          activeSessionRef.current = failedSession;
          setActiveSession(failedSession);
        }
        saveAiChatSession(failedSession)
          .then((updatedList) => setSessions(updatedList))
          .catch(() => {});
      } finally {
        setIsSending(false);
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
      updateSessionMessage,
      refreshQuotaSummary,
    ],
  );

  const handleRetryMessage = useCallback(
    (errorMessage: AiChatMessage) => {
      if (isSending) return;
      const msgs = activeSessionRef.current.messages;
      const errIdx = msgs.findIndex((m) => m.id === errorMessage.id);
      if (errIdx !== msgs.length - 1) return; // Only retry if it's the latest message

      const prevUserMsg = errIdx > 0 && msgs[errIdx - 1]?.role === "user"
        ? msgs[errIdx - 1]
        : null;

      const promptToRetry =
        errorMessage.retryPrompt?.trim() || prevUserMsg?.text?.trim() || "";
      const audioToRetry = prevUserMsg?.audioUri;

      if (!promptToRetry && !audioToRetry) return;
      sendMessage(promptToRetry, {
        userAudioUri: audioToRetry,
        userAudioDurationMs: prevUserMsg?.audioDurationMs,
        replaceErrorMessageId: errorMessage.id,
        reuseExistingUserMessage: Boolean(prevUserMsg),
      }).catch(() => {});
    },
    [isSending, sendMessage],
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

  // Multi-session actions
  const handleNewChat = useCallback(() => {
    if (isSending) return;
    handleStopSpeaking().catch(() => {});
    if (liveVoice.isActive) {
      liveVoice.endLiveSession().catch(() => {});
    }
    const fresh = createEmptyChatSession(periodFilter, language);
    activeSessionRef.current = fresh;
    setActiveSession(fresh);
    setInputText("");
  }, [isSending, handleStopSpeaking, liveVoice, periodFilter, language]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      if (isSending) return;
      handleStopSpeaking().catch(() => {});
      const target = sessions.find((s) => s.id === sessionId);
      if (target) {
        activeSessionRef.current = target;
        setActiveSession(target);
        setPeriodFilter(target.periodFilter);
      }
    },
    [isSending, handleStopSpeaking, sessions],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (isSending) return;
      if (activeSessionRef.current.id === sessionId) {
        await handleStopSpeaking();
      }
      const remaining = await deleteAiChatSession(sessionId);
      setSessions(remaining);
      if (activeSessionRef.current.id === sessionId) {
        const nextSession =
          remaining[0] ?? createEmptyChatSession(periodFilter, language);
        activeSessionRef.current = nextSession;
        setActiveSession(nextSession);
      }
    },
    [isSending, handleStopSpeaking, periodFilter, language],
  );

  const handleClearAllSessions = useCallback(async () => {
    if (isSending) return;
    await handleStopSpeaking();
    await clearAllAiChatSessions();
    setSessions([]);
    const fresh = createEmptyChatSession(periodFilter, language);
    activeSessionRef.current = fresh;
    setActiveSession(fresh);
    setShowDrawer(false);
  }, [isSending, handleStopSpeaking, periodFilter, language]);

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
    await clearAllAiMemories();
    setMemories([]);
    showSuccess("AI Memory cleared.");
  }, [showSuccess]);

  const handleConfirmProposedActions = useCallback(
    async (messageId: string, selectedActionIds: string[]) => {
      if (confirmingProposalMessageId) return;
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

      setConfirmingProposalMessageId(messageId);
      let savedCount = 0;
      let didTransfer = false;

      try {
        for (const action of actionsToRun) {
          if (action.kind === "delete_transaction" && action.transactionId) {
            await dispatch(deleteTransaction(action.transactionId)).unwrap();
            savedCount += 1;
          } else if (
            action.kind === "update_transaction" &&
            action.transactionId
          ) {
            const existingTx = transactions.find(
              (t) => t.id === action.transactionId,
            );
            const existingDateObj = existingTx ? new Date(existingTx.date) : null;
            const existingDateKey =
              existingDateObj && !Number.isNaN(existingDateObj.getTime())
                ? `${existingDateObj.getFullYear()}-${String(existingDateObj.getMonth() + 1).padStart(2, "0")}-${String(existingDateObj.getDate()).padStart(2, "0")}`
                : null;
            const dateChanged = !existingDateKey || action.date !== existingDateKey;
            const shouldUpdateDate = dateChanged || Boolean(action.time);
            const safeDate = shouldUpdateDate
              ? parseTransactionDate(action.date, action.time)
              : undefined;

            await dispatch(
              updateTransaction({
                id: action.transactionId,
                updates: {
                  amount: String(action.amount),
                  type: action.type,
                  categoryId: action.categoryId || "",
                  budgetId: action.budgetId ?? "",
                  accountId: action.accountId,
                  description: action.description,
                  ...(safeDate ? { date: safeDate } : {}),
                  ...(action.note !== undefined ? { note: action.note } : {}),
                },
              }),
            ).unwrap();
            savedCount += 1;
          } else if (action.type === "transfer" && action.toAccountId) {
            await walletService.transferBetweenWallets(
              action.accountId,
              action.toAccountId,
              action.amount,
              {
                description: action.description,
                note: action.note,
                date: parseTransactionDate(action.date, action.time),
              },
            );
            didTransfer = true;
            savedCount += 1;
          } else {
            const safeDate = parseTransactionDate(action.date, action.time);
            await dispatch(
              addTransaction({
                amount: String(action.amount),
                type: action.type,
                categoryId: action.categoryId || "",
                budgetId: action.budgetId,
                accountId: action.accountId,
                description: action.description,
                date: safeDate,
                note: action.note,
              }),
            ).unwrap();
            savedCount += 1;
          }
        }

        if (didTransfer) {
          dispatch(invalidateTransactions());
        }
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
        showSuccess(
          savedCount === 1
            ? "Transaction saved to Financy."
            : `Saved ${savedCount} transactions to Financy.`,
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
        setConfirmingProposalMessageId(null);
      }
    },
    [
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
    [updateSessionMessage],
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
      const msg = activeSessionRef.current.messages.find(
        (m) => m.id === messageId,
      );
      if (!msg?.proposedActions?.length) return;
      const idx = msg.proposedActions.findIndex((a) => a.id === actionId);
      if (idx < 0) return;
      const act = msg.proposedActions[idx];
      if (act.type === "transfer" || act.kind === "delete_transaction") return;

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
    [],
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

    const chosenCat = proposalEditData.categoryId
      ? categoriesMap[proposalEditData.categoryId]
      : undefined;
    const chosenBudget =
      proposalEditData.type === "expense" && proposalEditData.budgetId
        ? budgetsMap[proposalEditData.budgetId]
        : undefined;
    const chosenWallet = proposalEditData.accountId
      ? wallets.find((w) => w.id === proposalEditData.accountId)
      : undefined;

    const cleanDesc =
      proposalEditData.description.trim() ||
      chosenCat?.name ||
      (proposalEditData.type === "income" ? "Income" : "Expense");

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
                type: proposalEditData.type,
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
      historyLoaded &&
      params.initialPrompt &&
      !initialPromptHandledRef.current
    ) {
      initialPromptHandledRef.current = true;
      sendMessage(params.initialPrompt);
    }
  }, [historyLoaded, params.initialPrompt, sendMessage]);

  const liveVoiceSupported = liveVoice.isSupported;

  const startLiveVoiceSession = useCallback(async () => {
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
    handleStopSpeaking,
    includeSecretVaults,
    language,
    liveVoice,
    periodFilter,
    selectedVoiceName,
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

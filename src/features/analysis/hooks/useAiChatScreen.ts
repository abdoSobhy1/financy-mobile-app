import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigation, useRoute } from "@react-navigation/native";
import { useSelector } from "react-redux";
import { createSelector } from "@reduxjs/toolkit";
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from "@jamsch/expo-speech-recognition";
import type { RootState } from "../../../app/store";
import type {
  Budget,
  Category,
  Debt,
  DebtPayment,
  Transaction,
  WalletAccount,
} from "../../../shared/types";
import { getActiveCurrency } from "../../../shared/utils";
import { useToast } from "../../../shared/ui";
import { transcribeChatAudioWithAI } from "../../../infrastructure/ai/aiService";
import { walletService } from "../../wallets/services/walletService";
import { isSecretWallet } from "../../wallets/model/walletVisibility";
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
  getAiChatSessions,
  getAiChatStarterPrompts,
  saveAiChatSession,
  sendAiChatMessage,
  type AiChatMessage,
  type AiChatSession,
} from "../services/aiChatService";
import {
  getVoiceReplyPreference,
  saveVoiceReplyPreference,
  speakAiReply,
  stopAiSpeech,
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
    raw || "Could not reach Financy AI right now. Check your connection and tap Retry."
  );
}

function supportsAudioRecording(): boolean {
  try {
    const mod = ExpoSpeechRecognitionModule as any;
    return (
      typeof mod?.supportsRecording === "function" &&
      Boolean(mod.supportsRecording())
    );
  } catch {
    return false;
  }
}

export function useAiChatScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { showError } = useToast();
  const params = (route.params || {}) as AiChatRouteParams;

  const [periodFilter, setPeriodFilter] = useState<AnalysisPeriodFilter>(
    params.initialPeriod || "This Month",
  );
  const transactions = useSelector(selectTransactionsArray);
  const categories = useSelector(selectCategoriesArray);
  const budgets = useSelector(selectBudgetsArray);
  const debts = useSelector(selectDebtsArray);
  const debtPayments = useSelector(selectDebtPaymentsArray);
  const settingsData = useSelector((state: RootState) => state.settings?.data);

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );
  const [language, setLanguageState] = useState<AiAnalysisLanguage>("ar");
  const [includeSecretVaults, setIncludeSecretVaultsState] = useState(false);

  // Multi-session chat history
  const [sessions, setSessions] = useState<AiChatSession[]>([]);
  const [activeSession, setActiveSession] = useState<AiChatSession>(() =>
    createEmptyChatSession(params.initialPeriod || "This Month", "ar"),
  );
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  // Composer & sending state
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [statusText, setStatusText] = useState("Thinking...");
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // Voice chat state (input + output)
  const [isRecording, setIsRecording] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [voiceRepliesEnabled, setVoiceRepliesEnabledState] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [loadingSpeechMessageId, setLoadingSpeechMessageId] = useState<string | null>(null);

  const activeSessionRef = useRef<AiChatSession>(activeSession);
  activeSessionRef.current = activeSession;
  const languageRef = useRef<AiAnalysisLanguage>(language);
  languageRef.current = language;
  const voiceRepliesEnabledRef = useRef<boolean>(voiceRepliesEnabled);
  voiceRepliesEnabledRef.current = voiceRepliesEnabled;

  const initialPromptHandledRef = useRef(false);
  const speechTokenRef = useRef(0);

  // Voice recording refs
  const isRecordingRef = useRef(false);
  const voiceCancelledRef = useRef(false);
  const voiceTranscriptRef = useRef("");
  const voiceAudioUriRef = useRef<string | null>(null);
  const voiceFinalizedRef = useRef(false);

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
    ])
      .then(([prefs, savedSessions, voicePref]) => {
        if (!active) return;
        setLanguageState(prefs.language);
        setIncludeSecretVaultsState(prefs.includeSecretVaults);
        setVoiceRepliesEnabledState(voicePref);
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
      })
      .catch(() => {
        if (active) setHistoryLoaded(true);
      });

    return () => {
      active = false;
      speechTokenRef.current += 1;
      stopAiSpeech().catch(() => {});
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        // Ignore abort errors on unmount
      }
    };
  }, []);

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

  const handleStopSpeaking = useCallback(async () => {
    speechTokenRef.current += 1;
    setSpeakingMessageId(null);
    setLoadingSpeechMessageId(null);
    await stopAiSpeech();
  }, []);

  const speakMessage = useCallback(
    async (message: AiChatMessage) => {
      const myToken = ++speechTokenRef.current;
      await stopAiSpeech();
      if (speechTokenRef.current !== myToken) return;

      setLoadingSpeechMessageId(message.id);
      setSpeakingMessageId(null);

      try {
        await speakAiReply(
          message.text,
          message.language || languageRef.current,
          {
            isCancelled: () => speechTokenRef.current !== myToken,
            onPlaybackStarted: () => {
              if (speechTokenRef.current === myToken) {
                setLoadingSpeechMessageId(null);
                setSpeakingMessageId(message.id);
              }
            },
          },
        );
      } finally {
        if (speechTokenRef.current === myToken) {
          setLoadingSpeechMessageId(null);
          setSpeakingMessageId(null);
        }
      }
    },
    [],
  );

  const handleToggleSpeakMessage = useCallback(
    (message: AiChatMessage) => {
      if (
        speakingMessageId === message.id ||
        loadingSpeechMessageId === message.id
      ) {
        handleStopSpeaking().catch(() => {});
        return;
      }
      speakMessage(message).catch(() => {});
    },
    [
      speakingMessageId,
      loadingSpeechMessageId,
      handleStopSpeaking,
      speakMessage,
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
        fromVoice?: boolean;
        replaceErrorMessageId?: string;
        reuseExistingUserMessage?: boolean;
      },
    ) => {
      const textToSend = (rawText ?? inputText).trim();
      if (!textToSend || isSending) return;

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

      const nextMessages: AiChatMessage[] = options?.reuseExistingUserMessage
        ? baseMessages
        : [
            ...baseMessages,
            {
              id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              role: "user",
              text: textToSend,
              createdAt: new Date().toISOString(),
            },
          ];

      const sessionWithUser: AiChatSession = {
        ...currentSession,
        periodFilter,
        language,
        updatedAt: new Date().toISOString(),
        messages: nextMessages,
      };

      setActiveSession(sessionWithUser);
      if (!rawText) {
        setInputText("");
      }
      setIsSending(true);
      setStatusText("Thinking...");
      saveAiChatSession(sessionWithUser)
        .then((updatedList) => setSessions(updatedList))
        .catch(() => {});

      try {
        const assistantMsg = await sendAiChatMessage({
          history: historyBeforeSend,
          userText: textToSend,
          snapshot,
          dataset,
          language,
          onStatusChange: setStatusText,
        });

        const completedSession: AiChatSession = {
          ...sessionWithUser,
          updatedAt: new Date().toISOString(),
          messages: [...nextMessages, assistantMsg],
        };

        if (activeSessionRef.current.id === completedSession.id) {
          setActiveSession(completedSession);
        }
        saveAiChatSession(completedSession)
          .then((updatedList) => setSessions(updatedList))
          .catch(() => {});

        if (
          (voiceRepliesEnabledRef.current || options?.fromVoice) &&
          !assistantMsg.isError &&
          activeSessionRef.current.id === completedSession.id
        ) {
          speakMessage(assistantMsg).catch(() => {});
        }
      } catch (err: any) {
        const errorMsg: AiChatMessage = {
          id: `err_${Date.now()}`,
          role: "assistant",
          text: formatChatErrorMessage(err),
          language: "en",
          createdAt: new Date().toISOString(),
          isError: true,
          retryPrompt: textToSend,
        };
        const failedSession: AiChatSession = {
          ...sessionWithUser,
          updatedAt: new Date().toISOString(),
          messages: [...nextMessages, errorMsg],
        };
        if (activeSessionRef.current.id === failedSession.id) {
          setActiveSession(failedSession);
        }
        saveAiChatSession(failedSession)
          .then((updatedList) => setSessions(updatedList))
          .catch(() => {});
      } finally {
        setIsSending(false);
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
      speakMessage,
    ],
  );

  const handleRetryMessage = useCallback(
    (errorMessage: AiChatMessage) => {
      if (isSending) return;
      const messages = activeSessionRef.current.messages;
      const errIdx = messages.findIndex((m) => m.id === errorMessage.id);
      let promptToRetry = errorMessage.retryPrompt?.trim() || "";
      let precedingUserMatches = false;

      if (errIdx > 0) {
        for (let i = errIdx - 1; i >= 0; i -= 1) {
          if (messages[i].role === "user") {
            if (!promptToRetry) {
              promptToRetry = messages[i].text.trim();
            }
            precedingUserMatches =
              errIdx === messages.length - 1 && i === errIdx - 1;
            break;
          }
        }
      }

      if (!promptToRetry) return;
      sendMessage(promptToRetry, {
        replaceErrorMessageId: errorMessage.id,
        reuseExistingUserMessage: precedingUserMatches,
      }).catch(() => {});
    },
    [isSending, sendMessage],
  );

  // Voice recording completion handler
  const finalizeVoiceInput = useCallback(async () => {
    if (voiceFinalizedRef.current) return;
    voiceFinalizedRef.current = true;
    isRecordingRef.current = false;
    setIsRecording(false);

    if (voiceCancelledRef.current) {
      setLiveTranscript("");
      voiceTranscriptRef.current = "";
      voiceAudioUriRef.current = null;
      return;
    }

    const capturedText = voiceTranscriptRef.current.trim();
    const capturedAudioUri = voiceAudioUriRef.current;
    setLiveTranscript("");
    voiceTranscriptRef.current = "";
    voiceAudioUriRef.current = null;

    if (capturedText) {
      sendMessage(capturedText, { fromVoice: true }).catch(() => {});
      return;
    }

    if (capturedAudioUri) {
      setIsSending(true);
      setStatusText("Transcribing your voice...");
      try {
        const transcribed = await transcribeChatAudioWithAI(
          capturedAudioUri,
          languageRef.current,
        );
        setIsSending(false);
        if (transcribed) {
          sendMessage(transcribed, { fromVoice: true }).catch(() => {});
        } else {
          showError("Couldn't catch that. Please try speaking again.");
        }
      } catch (err: any) {
        setIsSending(false);
        showError(
          err?.message || "Could not transcribe voice message. Please retry.",
        );
      }
    }
  }, [sendMessage, showError]);

  useSpeechRecognitionEvent("start", () => {
    isRecordingRef.current = true;
    setIsRecording(true);
  });

  useSpeechRecognitionEvent("audiostart", (event: any) => {
    if (event?.uri) {
      voiceAudioUriRef.current = event.uri;
    }
  });

  useSpeechRecognitionEvent("audioend", (event: any) => {
    if (event?.uri) {
      voiceAudioUriRef.current = event.uri;
    }
  });

  useSpeechRecognitionEvent("result", (event) => {
    if (!isRecordingRef.current) return;
    const incoming = (event.results?.[0]?.transcript || "").trim();
    if (incoming) {
      voiceTranscriptRef.current = incoming;
      setLiveTranscript(incoming);
    }
  });

  useSpeechRecognitionEvent("end", () => {
    if (!isRecordingRef.current && voiceFinalizedRef.current) return;
    setTimeout(() => {
      finalizeVoiceInput().catch(() => {});
    }, 220);
  });

  useSpeechRecognitionEvent("error", (event) => {
    if (!isRecordingRef.current) return;
    console.warn("[AiChatVoice] Speech error:", event.error, event.message);
    if (voiceTranscriptRef.current.trim() || voiceAudioUriRef.current) {
      finalizeVoiceInput().catch(() => {});
      return;
    }
    isRecordingRef.current = false;
    voiceFinalizedRef.current = true;
    setIsRecording(false);
    setLiveTranscript("");
    if (event.error !== "aborted" && event.error !== "no-speech") {
      showError("Voice capture failed. Check microphone permission and retry.");
    }
  });

  const handleToggleVoiceRecording = useCallback(async () => {
    if (isSending) return;

    if (isRecordingRef.current) {
      try {
        ExpoSpeechRecognitionModule.stop();
      } catch {
        finalizeVoiceInput().catch(() => {});
      }
      return;
    }

    await handleStopSpeaking();

    try {
      const permission =
        await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) {
        showError("Microphone permission is required for voice chat.");
        return;
      }

      voiceCancelledRef.current = false;
      voiceFinalizedRef.current = false;
      voiceTranscriptRef.current = "";
      voiceAudioUriRef.current = null;
      setLiveTranscript("");

      const canRecord = supportsAudioRecording();
      isRecordingRef.current = true;
      setIsRecording(true);

      ExpoSpeechRecognitionModule.start({
        lang: languageRef.current === "ar" ? "ar-EG" : "en-US",
        interimResults: true,
        maxAlternatives: 1,
        continuous: false,
        addsPunctuation: true,
        ...(canRecord ? { recordingOptions: { persist: true } } : {}),
      } as any);
    } catch (err: any) {
      isRecordingRef.current = false;
      setIsRecording(false);
      showError(err?.message || "Could not start voice recording.");
    }
  }, [isSending, handleStopSpeaking, finalizeVoiceInput, showError]);

  const handleCancelVoiceRecording = useCallback(() => {
    voiceCancelledRef.current = true;
    voiceFinalizedRef.current = true;
    isRecordingRef.current = false;
    setIsRecording(false);
    setLiveTranscript("");
    voiceTranscriptRef.current = "";
    voiceAudioUriRef.current = null;
    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {
      // Ignore abort errors
    }
  }, []);

  // Multi-session actions
  const handleNewChat = useCallback(() => {
    if (isSending) return;
    handleStopSpeaking().catch(() => {});
    const fresh = createEmptyChatSession(periodFilter, language);
    setActiveSession(fresh);
    setInputText("");
  }, [isSending, handleStopSpeaking, periodFilter, language]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      if (isSending) return;
      handleStopSpeaking().catch(() => {});
      const target = sessions.find((s) => s.id === sessionId);
      if (target) {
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
        setActiveSession(
          remaining[0] ?? createEmptyChatSession(periodFilter, language),
        );
      }
    },
    [isSending, handleStopSpeaking, periodFilter, language],
  );

  const handleClearAllSessions = useCallback(async () => {
    if (isSending) return;
    await handleStopSpeaking();
    await clearAllAiChatSessions();
    setSessions([]);
    setActiveSession(createEmptyChatSession(periodFilter, language));
    setShowHistoryModal(false);
  }, [isSending, handleStopSpeaking, periodFilter, language]);

  // Support deep-linking with an initial prompt once preferences & history load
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

  const handleGoBack = useCallback(() => {
    handleStopSpeaking().catch(() => {});
    if (navigation.canGoBack()) {
      navigation.goBack();
    }
  }, [handleStopSpeaking, navigation]);

  return {
    periodFilter,
    language,
    setLanguage,
    includeSecretVaults,
    toggleIncludeSecretVaults,
    hasSecretWallets,
    sessions,
    activeSessionId: activeSession.id,
    messages: activeSession.messages,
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
    handleStopSpeaking,
    handleNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleClearAllSessions,
    handleGoBack,
  };
}

export type AiChatScreenController = ReturnType<typeof useAiChatScreen>;

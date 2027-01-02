import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  DeviceEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from "react-native";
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
import { getActiveCurrency, parseTransactionDate } from "../../../shared/utils";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { useToast } from "../../../shared/ui";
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
import { walletService } from "../../wallets/services/walletService";
import { addBudget, updateBudget } from "../../budgets/store/budgetsSlice";
import { applyAiProposalOnConfirm } from "../services/aiProposalActions";
import { AiLiveFloatingBubble } from "../components/AiLiveFloatingBubble";
import { AiLiveVoiceModal } from "../components/AiLiveVoiceModal";
import {
  buildFinancialContext,
  getBillingCycleRangeForFilter,
  type AnalysisPeriodFilter,
} from "../model/financialContextBuilder";
import type { AiAnalysisLanguage } from "../services/aiAnalysisService";
import {
  createEmptyChatSession,
  saveAiChatSession,
  type AiChatMessage,
  type AiProposedTransactionAction,
} from "../services/aiChatService";
import {
  AiLiveVoiceController,
  clearLiveVoiceRecoveryState,
  isLiveVoiceSupported,
  recoverInterruptedLiveSessionIntoChat,
  saveLiveVoiceRecoveryState,
  type LiveContextRefreshReason,
  type LiveTranscriptTurn,
  type LiveVoiceStatus,
} from "../services/aiLiveVoiceService";
import { getAiMemories, type AiMemoryItem } from "../services/aiMemoryService";
import { loadFreshAiDataset } from "../services/freshAiDataset";
import { cancelVoiceRecording, stopAiSpeech } from "../services/aiVoiceService";
import { evaluateAiAccessAsync } from "../services/aiAccessPolicy";

const { LiveOverlayModule } = NativeModules;

const IDLE_PAUSE_MS = 30_000;
const VOICE_ACTIVITY_LEVEL_THRESHOLD = 0.085;
const OVERLAY_UPDATE_THROTTLE_MS = 90;

const EMPTY_RECORD: Record<string, never> = {};

const selectTransactions = createSelector(
  [(state: RootState) => state.transactions?.items || EMPTY_RECORD],
  (items): Transaction[] => Object.values(items || {}),
);
const selectCategories = createSelector(
  [(state: RootState) => state.categories?.items || EMPTY_RECORD],
  (items): Category[] => Object.values(items || {}),
);
const selectBudgets = createSelector(
  [(state: RootState) => state.budgets?.items || EMPTY_RECORD],
  (items): Budget[] => Object.values(items || {}),
);
const selectDebts = createSelector(
  [(state: RootState) => state.debts?.items || EMPTY_RECORD],
  (items): Debt[] => Object.values(items || {}),
);
const selectDebtPayments = createSelector(
  [(state: RootState) => state.debts?.payments || EMPTY_RECORD],
  (items): DebtPayment[] => Object.values(items || {}),
);

import { db } from "../../../infrastructure/database/repositories";
import {
  LiveVoiceContext,
  type LiveVoiceContextValue,
  type LiveVoiceControllerHostProps,
  type StartLiveSessionParams,
} from "./DeferredLiveVoiceProvider";
export { useLiveVoice, type StartLiveSessionParams } from "./DeferredLiveVoiceProvider";

async function requestMicPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  try {
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      {
        title: "Microphone Permission",
        message: "Financy AI Live needs microphone access for real-time voice conversations.",
        buttonPositive: "Allow",
        buttonNegative: "Cancel",
      },
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

function parseLocalDateForTx(dateStr?: string, timeStr?: string): Date {
  return parseTransactionDate(dateStr, timeStr);
}

function useLiveVoiceControllerState() {
  const dispatch = useDispatch<AppDispatch>();
  const { showSuccess, showError } = useToast();
  const { colors, glow, isDark } = useAppTheme();

  const overlayThemePayload = useMemo(
    () => ({
      primary: glow.accentVibrant,
      onPrimary: glow.onAccentVibrant,
      primaryContainer: colors.primaryContainer,
      tertiary: glow.accentVibrantEnd,
      surface: colors.surface,
      surfaceVariant: colors.surfaceVariant,
      onSurface: colors.onSurface,
      onSurfaceVariant: colors.onSurfaceVariant,
      background: glow.canvasBase,
      outlineVariant: colors.outlineVariant,
      error: colors.error,
      onError: colors.onError,
      errorContainer: colors.errorContainer,
      onErrorContainer: colors.onErrorContainer,
      isDark,
    }),
    [colors, glow, isDark],
  );
  const overlayThemeRef = useRef(overlayThemePayload);
  overlayThemeRef.current = overlayThemePayload;

  const dataVersion = useSelector((state: RootState) => state.transactions?.dataVersion ?? 0);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const categories = useSelector(selectCategories);
  const budgets = useSelector(selectBudgets);
  const debts = useSelector(selectDebts);
  const debtPayments = useSelector(selectDebtPayments);
  const settingsData = useSelector((state: RootState) => state.settings?.data);
  const authDisplayName = useSelector((state: RootState) => state.auth?.user?.displayName);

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

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );

  const [isActive, setIsActive] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [status, setStatus] = useState<LiveVoiceStatus>("idle");
  const [activeChatSessionId, setActiveChatSessionId] = useState<string | null>(null);
  const [modelName, setModelName] = useState("");
  const [voiceName, setVoiceName] = useState("Kore");
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [transcriptTurns, setTranscriptTurns] = useState<LiveTranscriptTurn[]>([]);
  const [pendingProposals, setPendingProposals] = useState<AiProposedTransactionAction[]>([]);
  const [confirmingProposalId, setConfirmingProposalId] = useState<string | null>(null);
  const [canDrawOutsideOverlay, setCanDrawOutsideOverlay] = useState(true);

  const controllerRef = useRef<AiLiveVoiceController | null>(null);
  const lastParamsRef = useRef<StartLiveSessionParams | null>(null);
  const modelNameRef = useRef("");
  const isActiveRef = useRef(false);
  isActiveRef.current = isActive;
  const isMinimizedRef = useRef(false);
  isMinimizedRef.current = isMinimized;
  const statusRef = useRef<LiveVoiceStatus>("idle");
  statusRef.current = status;
  const isMutedRef = useRef(false);
  isMutedRef.current = isMuted;
  const micLevelRef = useRef(0);
  micLevelRef.current = micLevel;
  const pendingCountRef = useRef(0);
  pendingCountRef.current = pendingProposals.length;
  const transcriptTurnsRef = useRef<LiveTranscriptTurn[]>([]);
  transcriptTurnsRef.current = transcriptTurns;
  const appStateRef = useRef<string>(AppState.currentState || "active");
  const lastActivityAtRef = useRef<number>(Date.now());
  const lastOverlaySyncMsRef = useRef<number>(0);
  const autoReconnectTimestampsRef = useRef<number[]>([]);
  const sessionSeqRef = useRef<number>(0);
  const confirmingProposalRef = useRef<boolean>(false);

  const [includeSecretVaults, setIncludeSecretVaults] = useState(false);

  const currency = settingsData?.currency || getActiveCurrency();
  const billingPeriodStartDay = settingsData?.billingPeriodStartDay || 1;

  const touchActivity = useCallback(() => {
    lastActivityAtRef.current = Date.now();
  }, []);

  const refreshOverlayPermission = useCallback(async () => {
    if (Platform.OS !== "android" || !LiveOverlayModule?.canDrawOverlays) {
      setCanDrawOutsideOverlay(true);
      return;
    }
    try {
      const allowed = Boolean(await LiveOverlayModule.canDrawOverlays());
      setCanDrawOutsideOverlay(allowed);
    } catch {
      setCanDrawOutsideOverlay(false);
    }
  }, []);

  const handleRequestOverlayPermission = useCallback(async () => {
    if (Platform.OS !== "android" || !LiveOverlayModule?.requestOverlayPermission) return;
    try {
      await LiveOverlayModule.requestOverlayPermission();
    } catch {
      showError("Could not open overlay permission settings.");
    }
  }, [showError]);

  const liveDataset = useMemo(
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

  useEffect(() => {
    refreshOverlayPermission();
  }, [refreshOverlayPermission]);

  // Keep the active Live Voice controller synced with the freshest local data
  useEffect(() => {
    if (isActive && controllerRef.current) {
      controllerRef.current.updateDataset(liveDataset);
    }
  }, [isActive, liveDataset]);

  // Persist live call transcript + unconfirmed proposals incrementally so OS
  // process death mid-call never silently loses conversation or pending cards.
  useEffect(() => {
    if (!isActive) return;
    if (transcriptTurns.length === 0 && pendingProposals.length === 0) return;
    const params = lastParamsRef.current;
    saveLiveVoiceRecoveryState({
      chatSessionId: params?.chatSessionId || activeChatSessionId || null,
      periodFilter: params?.periodFilter || "This Month",
      language: params?.language || "ar",
      modelName: modelNameRef.current || "gemini-live",
      turns: transcriptTurns,
      pendingProposals,
      updatedAt: Date.now(),
    }).catch(() => {});
  }, [isActive, transcriptTurns, pendingProposals, activeChatSessionId]);

  // Recover any previously interrupted live session if the OS killed the app mid-call.
  useEffect(() => {
    recoverInterruptedLiveSessionIntoChat()
      .then((res) => {
        if (res.recovered && res.notice) {
          showSuccess(
            res.recoveredProposalCount > 0
              ? `Recovered interrupted live call and ${res.recoveredProposalCount} unconfirmed card${res.recoveredProposalCount === 1 ? "" : "s"} in AI Chat.`
              : "Recovered interrupted live voice transcript in AI Chat.",
          );
        }
      })
      .catch(() => {});
  }, [showSuccess]);

  const refreshLiveSessionContext = useCallback(
    async (reason: LiveContextRefreshReason) => {
      if (!isActiveRef.current || !controllerRef.current) return;
      const params = lastParamsRef.current;
      try {
        const fresh = await loadFreshAiDataset(liveDataset);
        setTransactions(fresh.transactions);
        setWallets(fresh.wallets);
        controllerRef.current?.updateDataset(fresh);

        const now = new Date();
        const periodFilter = params?.periodFilter || "This Month";
        const range = getBillingCycleRangeForFilter(
          periodFilter,
          fresh.billingPeriodStartDay,
          now,
        );
        const freshSnapshot = buildFinancialContext({
          periodLabel: periodFilter,
          startDate: range.startDate,
          endDate: range.endDate,
          transactions: fresh.transactions,
          categories: fresh.categories,
          budgets: fresh.budgets,
          debts: fresh.debts,
          debtPayments: fresh.debtPayments,
          wallets: fresh.wallets,
          currency: fresh.currency,
          billingPeriodStartDay: fresh.billingPeriodStartDay,
          includeSecretVaults: fresh.includeSecretVaults,
          referenceDate: now,
        });
        controllerRef.current?.sendContextRefresh(freshSnapshot, reason);
      } catch {
        walletService
          .getWallets({ includeArchived: true, includeDeleted: true })
          .then(setWallets)
          .catch(() => {});
      }
    },
    [liveDataset],
  );

  const lastDataVersionSentRef = useRef<number>(dataVersion);
  useEffect(() => {
    if (!isActive || !controllerRef.current) {
      lastDataVersionSentRef.current = dataVersion;
      return;
    }
    if (dataVersion === lastDataVersionSentRef.current) return;
    lastDataVersionSentRef.current = dataVersion;
    if (statusRef.current === "connecting" || statusRef.current === "paused") return;
    const timer = setTimeout(() => {
      if (isActiveRef.current && statusRef.current !== "paused" && !confirmingProposalRef.current) {
        void refreshLiveSessionContext("data_changed");
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [isActive, dataVersion, refreshLiveSessionContext]);

  const connectSession = useCallback(
    async (params: StartLiveSessionParams, previousTurns: LiveTranscriptTurn[] = []) => {
      const mySeq = ++sessionSeqRef.current;
      const isFreshSession = previousTurns.length === 0;

      const access = await evaluateAiAccessAsync();
      if (sessionSeqRef.current !== mySeq) return;
      if (!access.canUseAi) {
        showError(
          access.isGuest
            ? "Sign in with an account to use Financy AI Live Voice. Guest mode does not include AI."
            : "Financy AI is not available for this session.",
        );
        return;
      }

      const granted = await requestMicPermission();
      if (sessionSeqRef.current !== mySeq) return;
      if (!granted) {
        showError("Microphone permission is needed for Gemini Live voice.");
        return;
      }

      await stopAiSpeech().catch(() => {});
      await cancelVoiceRecording().catch(() => {});
      if (sessionSeqRef.current !== mySeq) return;

      lastParamsRef.current = params;
      setIncludeSecretVaults(Boolean(params.includeSecretVaults));
      touchActivity();
      setVoiceName(params.voiceName || "Kore");
      setActiveChatSessionId(params.chatSessionId || null);
      setIsActive(true);
      isActiveRef.current = true;
      setErrorMessage(null);
      setIsMuted(false);
      isMutedRef.current = false;
      setMicLevel(0);
      micLevelRef.current = 0;
      if (isFreshSession) {
        setIsMinimized(false);
        isMinimizedRef.current = false;
        transcriptTurnsRef.current = [];
        setTranscriptTurns([]);
        pendingCountRef.current = 0;
        setPendingProposals([]);
        setConfirmingProposalId(null);
        autoReconnectTimestampsRef.current = [];
        modelNameRef.current = "";
        setModelName("");
        const prevController = controllerRef.current;
        controllerRef.current = null;
        if (prevController) {
          await prevController.stop(false).catch(() => {});
          if (sessionSeqRef.current !== mySeq) return;
        }
      }
      setStatus("connecting");
      statusRef.current = "connecting";

      if (Platform.OS === "android") {
        LiveOverlayModule?.startForegroundSession?.(
          "connecting",
          false,
          pendingCountRef.current,
          overlayThemeRef.current,
        );
      }

      // Await a fresh dataset before building context. On the first
      // session after launch this lazily mounted host's transactions state
      // is still [] while the async load is in flight; connecting then
      // gave the model an empty financial context.
      const [sessionDataset, memories] = await Promise.all([
        loadFreshAiDataset({
          transactions,
          categories,
          budgets,
          debts,
          debtPayments,
          wallets,
          currency,
          billingPeriodStartDay,
          includeSecretVaults: params.includeSecretVaults,
        }),
        getAiMemories().catch(() => [] as AiMemoryItem[]),
      ]);
      if (sessionSeqRef.current !== mySeq) return;
      setTransactions(sessionDataset.transactions);
      setWallets(sessionDataset.wallets);

      const sessionCurrency = sessionDataset.currency || currency;
      const sessionBillingDay =
        sessionDataset.billingPeriodStartDay || billingPeriodStartDay;
      const dateRange = getBillingCycleRangeForFilter(
        params.periodFilter,
        sessionBillingDay,
      );
      const snapshot = buildFinancialContext({
        periodLabel: params.periodFilter,
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        transactions: sessionDataset.transactions,
        categories: sessionDataset.categories,
        budgets: sessionDataset.budgets,
        debts: sessionDataset.debts,
        debtPayments: sessionDataset.debtPayments,
        wallets: sessionDataset.wallets,
        currency: sessionCurrency,
        billingPeriodStartDay: sessionBillingDay,
        includeSecretVaults: params.includeSecretVaults,
      });

      const controller =
        isFreshSession || !controllerRef.current
          ? new AiLiveVoiceController()
          : controllerRef.current;
      controllerRef.current = controller;

      try {
        await controller.start({
          voiceName: params.voiceName || "Kore",
          language: params.language,
          context: snapshot,
          dataset: sessionDataset,
          memories,
          contextTurns: params.contextTurns,
          previousTurns,
          userDisplayName: params.userDisplayName ?? authDisplayName,
          callbacks: {
            onStatusChange: (nextStatus) => {
              if (sessionSeqRef.current !== mySeq) return;
              statusRef.current = nextStatus;
              setStatus(nextStatus);
              if (
                nextStatus === "speaking" ||
                nextStatus === "thinking" ||
                nextStatus === "listening"
              ) {
                touchActivity();
              }
              if (Platform.OS === "android" && isActiveRef.current) {
                LiveOverlayModule?.updateFloatingOverlay?.(
                  nextStatus,
                  isMutedRef.current,
                  micLevelRef.current,
                  pendingCountRef.current,
                  overlayThemeRef.current,
                );
              }
            },
            onModelReady: (resolved) => {
              if (sessionSeqRef.current !== mySeq) return;
              modelNameRef.current = resolved;
              setModelName(resolved);
              touchActivity();
            },
            onMicLevel: (lvl) => {
              if (sessionSeqRef.current !== mySeq) return;
              micLevelRef.current = lvl;
              setMicLevel(lvl);
              if (lvl >= VOICE_ACTIVITY_LEVEL_THRESHOLD && !isMutedRef.current) {
                touchActivity();
              }
              if (Platform.OS === "android" && appStateRef.current !== "active" && isActiveRef.current) {
                const now = Date.now();
                if (now - lastOverlaySyncMsRef.current >= OVERLAY_UPDATE_THROTTLE_MS) {
                  lastOverlaySyncMsRef.current = now;
                  LiveOverlayModule?.updateFloatingOverlay?.(
                    statusRef.current,
                    isMutedRef.current,
                    lvl,
                    pendingCountRef.current,
                    overlayThemeRef.current,
                  );
                }
              }
            },
            onTranscriptUpdate: (turns) => {
              if (sessionSeqRef.current !== mySeq) return;
              touchActivity();
              transcriptTurnsRef.current = turns;
              setTranscriptTurns(turns);
            },
            onProposalCreated: (proposal) => {
              if (sessionSeqRef.current !== mySeq) return;
              touchActivity();
              setPendingProposals((prev) => {
                const next = [...prev, proposal];
                pendingCountRef.current = next.length;
                if (Platform.OS === "android" && isActiveRef.current) {
                  LiveOverlayModule?.updateFloatingOverlay?.(
                    statusRef.current,
                    isMutedRef.current,
                    micLevelRef.current,
                    next.length,
                    overlayThemeRef.current,
                  );
                }
                return next;
              });
              if (isMinimizedRef.current) {
                showSuccess("Action card ready — tap AI Live bubble to confirm");
              }
            },
            onMemorySaved: (savedMemory) => {
              if (sessionSeqRef.current !== mySeq) return;
              touchActivity();
              params.onMemorySaved?.(savedMemory);
              showSuccess("Saved to AI Memory");
            },
            onUnexpectedClose: () => {
              if (sessionSeqRef.current !== mySeq) return;
              if (!isActiveRef.current || statusRef.current === "paused") return;
              const now = Date.now();
              autoReconnectTimestampsRef.current = autoReconnectTimestampsRef.current.filter(
                (ts) => now - ts < 60_000,
              );
              if (autoReconnectTimestampsRef.current.length < 2 && lastParamsRef.current) {
                autoReconnectTimestampsRef.current.push(now);
                void connectSession(lastParamsRef.current, transcriptTurnsRef.current);
              } else {
                setStatus("error");
                setErrorMessage("Live connection dropped. Tap Retry to resume with full context.");
              }
            },
            onError: (msg) => {
              if (sessionSeqRef.current !== mySeq) return;
              setErrorMessage(msg);
            },
          },
        });
      } catch (err: any) {
        if (sessionSeqRef.current !== mySeq) return;
        setStatus("error");
        setErrorMessage(err?.message || "Could not start Gemini Live voice.");
      }
    },
    [
      authDisplayName,
      billingPeriodStartDay,
      budgets,
      categories,
      currency,
      debtPayments,
      debts,
      showError,
      showSuccess,
      touchActivity,
      transactions,
      wallets,
    ],
  );

  const startLiveSession = useCallback(
    async (params: StartLiveSessionParams) => {
      await refreshOverlayPermission();
      await connectSession(params, []);
    },
    [connectSession, refreshOverlayPermission],
  );

  const pauseLiveSession = useCallback(async () => {
    if (!isActiveRef.current || statusRef.current === "paused") return;
    await controllerRef.current?.pause();
    setStatus("paused");
    setMicLevel(0);
    setErrorMessage(null);
    if (Platform.OS === "android") {
      LiveOverlayModule?.updateFloatingOverlay?.(
        "paused",
        false,
        0,
        pendingCountRef.current,
        overlayThemeRef.current,
      );
    }
  }, []);

  const resumeLiveSession = useCallback(async () => {
    if (!lastParamsRef.current) return;
    touchActivity();
    await connectSession(lastParamsRef.current, transcriptTurnsRef.current);
  }, [connectSession, touchActivity]);

  const handleRetry = useCallback(() => {
    if (lastParamsRef.current) {
      void connectSession(lastParamsRef.current, transcriptTurnsRef.current);
    }
  }, [connectSession]);

  const minimizeLiveSession = useCallback(() => {
    setIsMinimized(true);
  }, []);

  const expandLiveSession = useCallback(() => {
    setIsMinimized(false);
  }, []);

  const toggleMute = useCallback(() => {
    touchActivity();
    setIsMuted((prev) => {
      const next = !prev;
      controllerRef.current?.setMuted(next);
      if (Platform.OS === "android" && isActiveRef.current) {
        LiveOverlayModule?.updateFloatingOverlay?.(
          statusRef.current,
          next,
          0,
          pendingCountRef.current,
          overlayThemeRef.current,
        );
      }
      return next;
    });
  }, [touchActivity]);

  const interruptAi = useCallback(() => {
    touchActivity();
    controllerRef.current?.interruptAi();
  }, [touchActivity]);

  const handleDismissProposal = useCallback((proposalId: string) => {
    touchActivity();
    setPendingProposals((prev) => {
      const next = prev.filter((p) => p.id !== proposalId);
      if (Platform.OS === "android" && isActiveRef.current) {
        LiveOverlayModule?.updateFloatingOverlay?.(
          statusRef.current,
          isMutedRef.current,
          micLevelRef.current,
          next.length,
          overlayThemeRef.current,
        );
      }
      return next;
    });
  }, [touchActivity]);

  const handleConfirmProposal = useCallback(
    async (proposalId: string) => {
      const proposal = pendingProposals.find((p) => p.id === proposalId);
      if (!proposal || confirmingProposalId || confirmingProposalRef.current) return;

      confirmingProposalRef.current = true;
      touchActivity();
      setConfirmingProposalId(proposalId);
      try {
        // This handler runs ONLY from the card's explicit Confirm tap;
        // dismissing the card applies nothing (delete included).
        await applyAiProposalOnConfirm(
          proposal,
          true,
          {
            deleteTransaction: async (act) => {
              if (!act.transactionId) {
                throw new Error("Missing transaction ID for deletion.");
              }
              await dispatch(deleteTransaction(act.transactionId)).unwrap();
              showSuccess(`Deleted "${act.description}"`);
            },
            updateTransaction: async (act) => {
              if (!act.transactionId) {
                throw new Error("Missing transaction ID for update.");
              }
              const existingTx = transactions.find((t) => t.id === act.transactionId);
              const existingDateObj = existingTx ? new Date(existingTx.date) : null;
              const existingDateKey =
                existingDateObj && !Number.isNaN(existingDateObj.getTime())
                  ? `${existingDateObj.getFullYear()}-${String(existingDateObj.getMonth() + 1).padStart(2, "0")}-${String(existingDateObj.getDate()).padStart(2, "0")}`
                  : null;
              const dateChanged = !existingDateKey || act.date !== existingDateKey;
              const shouldUpdateDate = dateChanged || Boolean(act.time);

              // Learned rules were already applied when the proposal card was
              // created; save exactly what the card shows.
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
                    accountId: act.accountId || "default_cash",
                    description: act.description,
                    note: act.note,
                    ...(shouldUpdateDate
                      ? { date: parseLocalDateForTx(act.date, act.time) }
                      : {}),
                  },
                }),
              ).unwrap();
              showSuccess(`Updated "${act.description}"`);
            },
            transfer: async (act, idempotencyKey) => {
              if (!act.accountId || !act.toAccountId) {
                throw new Error("Both source and destination wallets are required.");
              }
              await walletService.transferBetweenWallets(
                act.accountId,
                act.toAccountId,
                act.amount,
                {
                  description: act.description,
                  note: act.note,
                  date: parseLocalDateForTx(act.date, act.time),
                  idempotencyKey,
                },
              );
              dispatch(invalidateTransactions());
              showSuccess("Transfer recorded");
            },
            addTransaction: async (act, idempotencyKey) => {
              const fallbackCategory = categories.find(
                (c) => c && !c.deleted && c.type === act.type,
              );
              // See update branch: card values are what saves; the fallback
              // only fills a category the card itself did not have.
              const effectiveCategoryId =
                act.categoryId || fallbackCategory?.id;
              learnFromUserCorrection({
                merchant: act.description,
                categoryId: effectiveCategoryId,
                walletId: act.accountId || "default_cash",
                categoryName: act.categoryName || fallbackCategory?.name,
              }).catch(() => {});
              if (act.type === "expense" && effectiveCategoryId) {
                recordCapturePattern({
                  categoryId: effectiveCategoryId,
                  amount: act.amount,
                  date: parseLocalDateForTx(act.date, act.time),
                }).catch(() => {});
              }
              await dispatch(
                addTransaction({
                  amount: String(act.amount),
                  type: act.type,
                  categoryId: effectiveCategoryId || "",
                  budgetId: act.budgetId || undefined,
                  accountId: act.accountId || "default_cash",
                  description: act.description,
                  note: act.note,
                  date: parseLocalDateForTx(act.date, act.time),
                  idempotencyKey,
                }),
              ).unwrap();
              showSuccess(`Saved "${act.description}"`);
            },
            createBudget: async (data) => {
              await dispatch(addBudget(data)).unwrap();
              showSuccess(`Budget "${data.name}" saved`);
            },
            updateBudget: async (id, updates) => {
              await dispatch(updateBudget({ id, updates })).unwrap();
              showSuccess(`Budget "${updates.name || proposal.description}" updated`);
            },
          },
          `ai_live_${proposal.id}`,
        );

        setPendingProposals((prev) => prev.filter((p) => p.id !== proposalId));
        // Immediately refresh the live controller's dataset AND push a silent
        // context snapshot refresh into the active live session so in-session
        // confirmed edits are visible on the very next voice turn.
        void refreshLiveSessionContext("proposal_confirmed");
      } catch (err: any) {
        showError(err?.message || "Could not apply change.");
      } finally {
        confirmingProposalRef.current = false;
        setConfirmingProposalId(null);
      }
    },
    [
      categories,
      confirmingProposalId,
      dispatch,
      pendingProposals,
      refreshLiveSessionContext,
      showError,
      showSuccess,
      touchActivity,
      transactions,
    ],
  );

  const endLiveSession = useCallback(async () => {
    sessionSeqRef.current += 1;
    const controller = controllerRef.current;
    controllerRef.current = null;
    const cachedTurns = transcriptTurnsRef.current;
    const resolvedModel = modelNameRef.current || "gemini-live";
    const activeParams = lastParamsRef.current;

    lastParamsRef.current = null;
    modelNameRef.current = "";
    transcriptTurnsRef.current = [];
    pendingCountRef.current = 0;
    autoReconnectTimestampsRef.current = [];
    isActiveRef.current = false;
    isMinimizedRef.current = false;
    statusRef.current = "idle";
    isMutedRef.current = false;
    micLevelRef.current = 0;

    setIsActive(false);
    setIsMinimized(false);
    setStatus("idle");
    setActiveChatSessionId(null);
    setModelName("");
    setMicLevel(0);
    setIsMuted(false);
    setErrorMessage(null);
    setTranscriptTurns([]);
    setPendingProposals([]);
    setConfirmingProposalId(null);

    const controllerTurns = controller ? await controller.stop(false) : [];
    const turns = controllerTurns.length > 0 ? controllerTurns : cachedTurns;
    await clearLiveVoiceRecoveryState();

    if (Platform.OS === "android") {
      LiveOverlayModule?.stopForegroundSession?.();
    }

    if (turns.length > 0) {
      if (activeParams?.onSessionEnded) {
        activeParams.onSessionEnded(turns, resolvedModel);
      } else {
        try {
          const target = createEmptyChatSession(
            activeParams?.periodFilter || "This Month",
            activeParams?.language || "ar",
          );
          const converted: AiChatMessage[] = turns.map((t) => ({
            id: t.id,
            role: t.role,
            text: t.text,
            createdAt: new Date(t.createdAt).toISOString(),
            modelUsed: t.role === "assistant" ? resolvedModel : undefined,
          }));
          const firstUserText = turns.find((t) => t.role === "user")?.text;
          await saveAiChatSession({
            ...target,
            title: firstUserText ? firstUserText.slice(0, 42) : target.title,
            updatedAt: new Date().toISOString(),
            messages: converted,
          });
        } catch {
          // Non-fatal
        }
      }
    }
  }, []);

  // 30-second Idle Auto-Pause watchdog
  useEffect(() => {
    if (!isActive || status !== "listening") return;
    const timer = setInterval(() => {
      if (!isActiveRef.current || statusRef.current !== "listening") return;
      if (Date.now() - lastActivityAtRef.current >= IDLE_PAUSE_MS) {
        void pauseLiveSession();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isActive, status, pauseLiveSession]);

  // Sync dynamic Material You theme changes to the native overlay if active
  useEffect(() => {
    if (Platform.OS === "android" && isActive) {
      LiveOverlayModule?.updateFloatingOverlay?.(
        statusRef.current,
        isMutedRef.current,
        micLevelRef.current,
        pendingCountRef.current,
        overlayThemePayload,
      );
    }
  }, [isActive, overlayThemePayload]);

  // Background / Foreground handoff for outside-app native Material You floating orb
  // AND live context refresh whenever the user returns to foreground mid-call.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;
      if (nextState === "active") {
        refreshOverlayPermission();
        if (Platform.OS === "android") {
          LiveOverlayModule?.hideFloatingOverlay?.();
        }
        if (isActiveRef.current && prevState !== "active") {
          void refreshLiveSessionContext("foreground_return");
        }
      } else if (isActiveRef.current && Platform.OS === "android") {
        LiveOverlayModule?.showFloatingOverlay?.(
          statusRef.current,
          isMutedRef.current,
          micLevelRef.current,
          pendingCountRef.current,
          overlayThemeRef.current,
        );
      }
    });
    return () => sub.remove();
  }, [refreshOverlayPermission, refreshLiveSessionContext]);

  // Native outside-app overlay button actions
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = DeviceEventEmitter.addListener(
      "onLiveOverlayAction",
      (payload: { action?: string }) => {
        switch (payload?.action) {
          case "expand":
            expandLiveSession();
            break;
          case "toggleMute":
            toggleMute();
            break;
          case "pause":
            void pauseLiveSession();
            break;
          case "resume":
            void resumeLiveSession();
            break;
          case "interrupt":
            interruptAi();
            break;
          case "end":
            void endLiveSession();
            break;
        }
      },
    );
    return () => sub.remove();
  }, [endLiveSession, expandLiveSession, interruptAi, pauseLiveSession, resumeLiveSession, toggleMute]);

  useEffect(() => {
    return () => {
      controllerRef.current?.stop(false).catch(() => {});
      if (Platform.OS === "android") {
        LiveOverlayModule?.stopForegroundSession?.();
      }
    };
  }, []);

  const contextValue = useMemo<LiveVoiceContextValue>(
    () => ({
      isSupported: isLiveVoiceSupported(),
      isActive,
      isMinimized,
      status,
      activeChatSessionId,
      startLiveSession,
      minimizeLiveSession,
      expandLiveSession,
      pauseLiveSession,
      resumeLiveSession,
      endLiveSession,
    }),
    [
      activeChatSessionId,
      endLiveSession,
      expandLiveSession,
      isActive,
      isMinimized,
      minimizeLiveSession,
      pauseLiveSession,
      resumeLiveSession,
      startLiveSession,
      status,
    ],
  );

  const overlays = (
    <>
      {isActive && !isMinimized ? (
        <AiLiveVoiceModal
          visible={true}
          status={status}
          modelName={modelName}
          voiceName={voiceName}
          isMuted={isMuted}
          micLevel={micLevel}
          errorMessage={errorMessage}
          transcriptTurns={transcriptTurns}
          pendingProposals={pendingProposals}
          confirmingProposalId={confirmingProposalId}
          canDrawOutsideOverlay={canDrawOutsideOverlay}
          onRequestOverlayPermission={handleRequestOverlayPermission}
          onConfirmProposal={handleConfirmProposal}
          onDismissProposal={handleDismissProposal}
          onMinimize={minimizeLiveSession}
          onToggleMute={toggleMute}
          onPause={pauseLiveSession}
          onResume={resumeLiveSession}
          onInterrupt={interruptAi}
          onRetry={handleRetry}
          onEndCall={endLiveSession}
        />
      ) : null}

      {isActive && isMinimized ? (
        <AiLiveFloatingBubble
          status={status}
          isMuted={isMuted}
          micLevel={micLevel}
          pendingProposalCount={pendingProposals.length}
          onExpand={expandLiveSession}
          onToggleMute={toggleMute}
          onPause={pauseLiveSession}
          onResume={resumeLiveSession}
          onInterrupt={interruptAi}
          onEndCall={endLiveSession}
        />
      ) : null}
    </>
  );

  return { contextValue, overlays };
}

/** Sibling host mounted lazily by DeferredLiveVoiceProvider without remounting app children. */
export const LiveVoiceControllerHost: React.FC<LiveVoiceControllerHostProps> = ({
  onContextChange,
  pendingRequest,
  onPendingConsumed,
}) => {
  const { contextValue, overlays } = useLiveVoiceControllerState();
  const consumedRef = useRef<typeof pendingRequest>(null);

  useEffect(() => {
    onContextChange(contextValue);
  }, [contextValue, onContextChange]);

  useEffect(() => {
    if (!pendingRequest || consumedRef.current === pendingRequest) return;
    consumedRef.current = pendingRequest;
    contextValue
      .startLiveSession(pendingRequest.params)
      .then(pendingRequest.resolve)
      .catch(pendingRequest.reject)
      .finally(onPendingConsumed);
  }, [pendingRequest, contextValue, onPendingConsumed]);

  return overlays;
};

export const LiveVoiceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { contextValue, overlays } = useLiveVoiceControllerState();

  return (
    <LiveVoiceContext.Provider value={contextValue}>
      {children}
      {overlays}
    </LiveVoiceContext.Provider>
  );
};

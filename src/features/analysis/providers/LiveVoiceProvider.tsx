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
  fetchTransactions,
  updateTransaction,
} from "../../transactions/store/transactionsSlice";
import { walletService } from "../../wallets/services/walletService";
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
  getAiChatSessions,
  saveAiChatSession,
  type AiChatMessage,
  type AiProposedTransactionAction,
} from "../services/aiChatService";
import {
  AiLiveVoiceController,
  isLiveVoiceSupported,
  type LiveTranscriptTurn,
  type LiveVoiceStatus,
} from "../services/aiLiveVoiceService";
import { getAiMemories, type AiMemoryItem } from "../services/aiMemoryService";
import { cancelVoiceRecording, stopAiSpeech } from "../services/aiVoiceService";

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

export interface StartLiveSessionParams {
  voiceName: string;
  language: AiAnalysisLanguage;
  periodFilter: AnalysisPeriodFilter;
  includeSecretVaults: boolean;
  onSessionEnded?: (turns: LiveTranscriptTurn[], modelName: string) => void;
  onMemorySaved?: (memory: AiMemoryItem) => void;
}

interface LiveVoiceContextValue {
  isSupported: boolean;
  isActive: boolean;
  isMinimized: boolean;
  status: LiveVoiceStatus;
  startLiveSession: (params: StartLiveSessionParams) => Promise<void>;
  minimizeLiveSession: () => void;
  expandLiveSession: () => void;
  pauseLiveSession: () => Promise<void>;
  resumeLiveSession: () => Promise<void>;
  endLiveSession: () => Promise<void>;
}

const LiveVoiceContext = createContext<LiveVoiceContextValue | null>(null);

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

export const LiveVoiceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const dispatch = useDispatch<AppDispatch>();
  const { showSuccess, showError } = useToast();
  const { colors, isDark } = useAppTheme();

  const overlayThemePayload = useMemo(
    () => ({
      primary: colors.primary,
      onPrimary: colors.onPrimary,
      primaryContainer: colors.primaryContainer,
      tertiary: colors.tertiary || colors.secondary || colors.primary,
      surface: colors.surface,
      surfaceVariant: colors.surfaceVariant,
      onSurface: colors.onSurface,
      onSurfaceVariant: colors.onSurfaceVariant,
      background: colors.background,
      outlineVariant: colors.outlineVariant,
      error: colors.error,
      onError: colors.onError,
      errorContainer: colors.errorContainer,
      onErrorContainer: colors.onErrorContainer,
      isDark,
    }),
    [colors, isDark],
  );
  const overlayThemeRef = useRef(overlayThemePayload);
  overlayThemeRef.current = overlayThemePayload;

  const transactions = useSelector(selectTransactions);
  const categories = useSelector(selectCategories);
  const budgets = useSelector(selectBudgets);
  const debts = useSelector(selectDebts);
  const debtPayments = useSelector(selectDebtPayments);
  const settingsData = useSelector((state: RootState) => state.settings?.data);

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );

  const [isActive, setIsActive] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [status, setStatus] = useState<LiveVoiceStatus>("idle");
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

  const currency = settingsData?.currency || getActiveCurrency();
  const billingPeriodStartDay = settingsData?.billingPeriodStartDay || 1;
  const includeSecretVaults = lastParamsRef.current?.includeSecretVaults ?? false;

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

  const connectSession = useCallback(
    async (params: StartLiveSessionParams, previousTurns: LiveTranscriptTurn[] = []) => {
      const granted = await requestMicPermission();
      if (!granted) {
        showError("Microphone permission is needed for Gemini Live voice.");
        return;
      }

      await stopAiSpeech().catch(() => {});
      await cancelVoiceRecording().catch(() => {});

      lastParamsRef.current = params;
      touchActivity();
      setVoiceName(params.voiceName || "Kore");
      setIsActive(true);
      setErrorMessage(null);
      setIsMuted(false);
      setMicLevel(0);
      if (previousTurns.length === 0) {
        setIsMinimized(false);
        setTranscriptTurns([]);
        setPendingProposals([]);
        setConfirmingProposalId(null);
      }
      setStatus("connecting");

      if (Platform.OS === "android") {
        LiveOverlayModule?.startForegroundSession?.(
          "connecting",
          false,
          pendingCountRef.current,
          overlayThemeRef.current,
        );
      }

      const [freshWallets, memories] = await Promise.all([
        walletService.getWallets().catch(() => wallets),
        getAiMemories().catch(() => [] as AiMemoryItem[]),
      ]);
      setWallets(freshWallets);

      const dateRange = getBillingCycleRangeForFilter(
        params.periodFilter,
        billingPeriodStartDay,
      );
      const snapshot = buildFinancialContext({
        periodLabel: params.periodFilter,
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        transactions,
        categories,
        budgets,
        debts,
        debtPayments,
        wallets: freshWallets,
        currency,
        billingPeriodStartDay,
        includeSecretVaults: params.includeSecretVaults,
      });

      const sessionDataset = {
        transactions,
        categories,
        budgets,
        debts,
        debtPayments,
        wallets: freshWallets,
        currency,
        billingPeriodStartDay,
        includeSecretVaults: params.includeSecretVaults,
      };

      if (!controllerRef.current) {
        controllerRef.current = new AiLiveVoiceController();
      }

      try {
        await controllerRef.current.start({
          voiceName: params.voiceName || "Kore",
          language: params.language,
          context: snapshot,
          dataset: sessionDataset,
          memories,
          previousTurns,
          callbacks: {
            onStatusChange: (nextStatus) => {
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
              modelNameRef.current = resolved;
              setModelName(resolved);
              touchActivity();
            },
            onMicLevel: (lvl) => {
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
              touchActivity();
              setTranscriptTurns(turns);
            },
            onProposalCreated: (proposal) => {
              touchActivity();
              setPendingProposals((prev) => {
                const next = [...prev, proposal];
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
              touchActivity();
              params.onMemorySaved?.(savedMemory);
              showSuccess("Saved to AI Memory");
            },
            onUnexpectedClose: () => {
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
            onError: (msg) => setErrorMessage(msg),
          },
        });
      } catch (err: any) {
        setStatus("error");
        setErrorMessage(err?.message || "Could not start Gemini Live voice.");
      }
    },
    [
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
      if (!proposal || confirmingProposalId) return;

      touchActivity();
      setConfirmingProposalId(proposalId);
      try {
        if (proposal.kind === "delete_transaction") {
          if (!proposal.transactionId) {
            throw new Error("Missing transaction ID for deletion.");
          }
          await dispatch(deleteTransaction(proposal.transactionId)).unwrap();
          showSuccess(`Deleted "${proposal.description}"`);
        } else if (proposal.kind === "update_transaction") {
          if (!proposal.transactionId) {
            throw new Error("Missing transaction ID for update.");
          }
          const existingTx = transactions.find((t) => t.id === proposal.transactionId);
          const existingDateObj = existingTx ? new Date(existingTx.date) : null;
          const existingDateKey =
            existingDateObj && !Number.isNaN(existingDateObj.getTime())
              ? `${existingDateObj.getFullYear()}-${String(existingDateObj.getMonth() + 1).padStart(2, "0")}-${String(existingDateObj.getDate()).padStart(2, "0")}`
              : null;
          const dateChanged = !existingDateKey || proposal.date !== existingDateKey;
          const shouldUpdateDate = dateChanged || Boolean(proposal.time);

          await dispatch(
            updateTransaction({
              id: proposal.transactionId,
              updates: {
                amount: String(proposal.amount),
                type: proposal.type,
                categoryId: proposal.categoryId || "",
                budgetId: proposal.budgetId || undefined,
                accountId: proposal.accountId || "default_cash",
                description: proposal.description,
                note: proposal.note,
                ...(shouldUpdateDate
                  ? { date: parseLocalDateForTx(proposal.date, proposal.time) }
                  : {}),
              },
            }),
          ).unwrap();
          showSuccess(`Updated "${proposal.description}"`);
        } else if (proposal.type === "transfer") {
          if (!proposal.accountId || !proposal.toAccountId) {
            throw new Error("Both source and destination wallets are required.");
          }
          await walletService.transferBetweenWallets(
            proposal.accountId,
            proposal.toAccountId,
            proposal.amount,
            {
              description: proposal.description,
              note: proposal.note,
              date: parseLocalDateForTx(proposal.date, proposal.time),
            },
          );
          await dispatch(fetchTransactions()).unwrap();
          showSuccess("Transfer recorded");
        } else {
          const fallbackCategory = categories.find(
            (c) => c && !c.deleted && c.type === proposal.type,
          );
          await dispatch(
            addTransaction({
              amount: String(proposal.amount),
              type: proposal.type,
              categoryId: proposal.categoryId || fallbackCategory?.id || "",
              budgetId: proposal.budgetId || undefined,
              accountId: proposal.accountId || "default_cash",
              description: proposal.description,
              note: proposal.note,
              date: parseLocalDateForTx(proposal.date, proposal.time),
            }),
          ).unwrap();
          showSuccess(`Saved "${proposal.description}"`);
        }

        setPendingProposals((prev) => prev.filter((p) => p.id !== proposalId));
        walletService.getWallets().then(setWallets).catch(() => {});
      } catch (err: any) {
        showError(err?.message || "Could not apply change.");
      } finally {
        setConfirmingProposalId(null);
      }
    },
    [
      categories,
      confirmingProposalId,
      dispatch,
      pendingProposals,
      showError,
      showSuccess,
      touchActivity,
      transactions,
    ],
  );

  const endLiveSession = useCallback(async () => {
    const controller = controllerRef.current;
    const controllerTurns = controller ? await controller.stop(false) : [];
    const turns = controllerTurns.length > 0 ? controllerTurns : transcriptTurnsRef.current;
    const resolvedModel = modelNameRef.current || "gemini-live";
    const activeParams = lastParamsRef.current;

    if (Platform.OS === "android") {
      LiveOverlayModule?.stopForegroundSession?.();
    }

    setIsActive(false);
    setIsMinimized(false);
    setStatus("idle");
    setMicLevel(0);
    setIsMuted(false);
    setErrorMessage(null);
    setPendingProposals([]);
    setConfirmingProposalId(null);

    if (turns.length > 0) {
      if (activeParams?.onSessionEnded) {
        activeParams.onSessionEnded(turns, resolvedModel);
      } else {
        try {
          const existing = await getAiChatSessions();
          const target =
            existing[0] ||
            createEmptyChatSession(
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
            title:
              target.messages.length === 0 && firstUserText
                ? firstUserText.slice(0, 42)
                : target.title,
            updatedAt: new Date().toISOString(),
            messages: [...target.messages, ...converted],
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
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") {
        refreshOverlayPermission();
        if (Platform.OS === "android") {
          LiveOverlayModule?.hideFloatingOverlay?.();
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
  }, [refreshOverlayPermission]);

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
      startLiveSession,
      minimizeLiveSession,
      expandLiveSession,
      pauseLiveSession,
      resumeLiveSession,
      endLiveSession,
    }),
    [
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

  return (
    <LiveVoiceContext.Provider value={contextValue}>
      {children}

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
    </LiveVoiceContext.Provider>
  );
};

export function useLiveVoice(): LiveVoiceContextValue {
  const ctx = useContext(LiveVoiceContext);
  if (!ctx) {
    return {
      isSupported: false,
      isActive: false,
      isMinimized: false,
      status: "idle",
      startLiveSession: async () => {},
      minimizeLiveSession: () => {},
      expandLiveSession: () => {},
      pauseLiveSession: async () => {},
      resumeLiveSession: async () => {},
      endLiveSession: async () => {},
    };
  }
  return ctx;
}

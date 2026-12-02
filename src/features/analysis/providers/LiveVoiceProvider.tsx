import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PermissionsAndroid, Platform } from "react-native";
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
import { getActiveCurrency } from "../../../shared/utils";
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

function parseLocalDateForTx(dateStr?: string): Date {
  const now = new Date();
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    const [y, m, d] = dateStr.trim().split("-").map(Number);
    const local = new Date(
      y,
      m - 1,
      d,
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
      now.getMilliseconds(),
    );
    if (!Number.isNaN(local.getTime())) return local;
  }
  return now;
}

export const LiveVoiceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const dispatch = useDispatch<AppDispatch>();
  const { showSuccess, showError } = useToast();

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

  const controllerRef = useRef<AiLiveVoiceController | null>(null);
  const lastParamsRef = useRef<StartLiveSessionParams | null>(null);
  const modelNameRef = useRef("");
  const isMinimizedRef = useRef(false);
  isMinimizedRef.current = isMinimized;

  const currency = settingsData?.currency || getActiveCurrency();
  const billingPeriodStartDay = settingsData?.billingPeriodStartDay || 1;
  const includeSecretVaults = lastParamsRef.current?.includeSecretVaults ?? false;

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

  // Keep the active Live Voice controller synced with the freshest local data
  useEffect(() => {
    if (isActive && controllerRef.current) {
      controllerRef.current.updateDataset(liveDataset);
    }
  }, [isActive, liveDataset]);

  useEffect(() => {
    return () => {
      controllerRef.current?.stop(false).catch(() => {});
    };
  }, []);

  const startLiveSession = useCallback(
    async (params: StartLiveSessionParams) => {
      const granted = await requestMicPermission();
      if (!granted) {
        showError("Microphone permission is needed for Gemini Live voice.");
        return;
      }

      await stopAiSpeech().catch(() => {});
      await cancelVoiceRecording().catch(() => {});

      lastParamsRef.current = params;
      setVoiceName(params.voiceName || "Kore");
      setIsActive(true);
      setIsMinimized(false);
      setErrorMessage(null);
      setIsMuted(false);
      setMicLevel(0);
      setTranscriptTurns([]);
      setPendingProposals([]);
      setConfirmingProposalId(null);
      setStatus("connecting");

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
          callbacks: {
            onStatusChange: (nextStatus) => setStatus(nextStatus),
            onModelReady: (resolved) => {
              modelNameRef.current = resolved;
              setModelName(resolved);
            },
            onMicLevel: (lvl) => setMicLevel(lvl),
            onTranscriptUpdate: (turns) => setTranscriptTurns(turns),
            onProposalCreated: (proposal) => {
              setPendingProposals((prev) => [...prev, proposal]);
              if (isMinimizedRef.current) {
                showSuccess("Action card ready — tap AI Live bubble to confirm");
              }
            },
            onMemorySaved: (savedMemory) => {
              params.onMemorySaved?.(savedMemory);
              showSuccess("Saved to AI Memory");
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
      transactions,
      wallets,
    ],
  );

  const handleRetry = useCallback(() => {
    if (lastParamsRef.current) {
      void startLiveSession(lastParamsRef.current);
    }
  }, [startLiveSession]);

  const minimizeLiveSession = useCallback(() => {
    setIsMinimized(true);
  }, []);

  const expandLiveSession = useCallback(() => {
    setIsMinimized(false);
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      controllerRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const interruptAi = useCallback(() => {
    controllerRef.current?.interruptAi();
  }, []);

  const handleDismissProposal = useCallback((proposalId: string) => {
    setPendingProposals((prev) => prev.filter((p) => p.id !== proposalId));
  }, []);

  const handleConfirmProposal = useCallback(
    async (proposalId: string) => {
      const proposal = pendingProposals.find((p) => p.id === proposalId);
      if (!proposal || confirmingProposalId) return;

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
                date: parseLocalDateForTx(proposal.date),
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
              date: parseLocalDateForTx(proposal.date),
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
              date: parseLocalDateForTx(proposal.date),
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
    [categories, confirmingProposalId, dispatch, pendingProposals, showError, showSuccess],
  );

  const endLiveSession = useCallback(async () => {
    const controller = controllerRef.current;
    const turns = controller ? await controller.stop(false) : [];
    const resolvedModel = modelNameRef.current || "gemini-live";
    const activeParams = lastParamsRef.current;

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
        // Fallback: persist turns to the most recent chat session if user closed from outside Chat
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

  const contextValue = useMemo<LiveVoiceContextValue>(
    () => ({
      isSupported: isLiveVoiceSupported(),
      isActive,
      isMinimized,
      status,
      startLiveSession,
      minimizeLiveSession,
      expandLiveSession,
      endLiveSession,
    }),
    [
      endLiveSession,
      expandLiveSession,
      isActive,
      isMinimized,
      minimizeLiveSession,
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
          onConfirmProposal={handleConfirmProposal}
          onDismissProposal={handleDismissProposal}
          onMinimize={minimizeLiveSession}
          onToggleMute={toggleMute}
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
      endLiveSession: async () => {},
    };
  }
  return ctx;
}

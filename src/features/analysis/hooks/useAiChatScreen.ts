import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigation, useRoute } from "@react-navigation/native";
import { endOfMonth, startOfMonth, subMonths } from "date-fns";
import { useSelector } from "react-redux";
import { createSelector } from "@reduxjs/toolkit";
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
import { walletService } from "../../wallets/services/walletService";
import { isSecretWallet } from "../../wallets/model/walletVisibility";
import {
  buildFinancialContext,
  type AnalysisPeriodFilter,
} from "../model/financialContextBuilder";
import {
  getAiAnalysisPreferences,
  saveAiAnalysisPreferences,
  type AiAnalysisLanguage,
} from "../services/aiAnalysisService";
import {
  clearAiChatHistory,
  getAiChatHistory,
  getAiChatStarterPrompts,
  saveAiChatHistory,
  sendAiChatMessage,
  type AiChatMessage,
} from "../services/aiChatService";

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

function getDateRangeForFilter(filter: AnalysisPeriodFilter) {
  const now = new Date();
  if (filter === "Last Month") {
    const last = subMonths(now, 1);
    return { startDate: startOfMonth(last), endDate: endOfMonth(last) };
  }
  if (filter === "3 Months") {
    return { startDate: startOfMonth(subMonths(now, 2)), endDate: endOfMonth(now) };
  }
  return { startDate: startOfMonth(now), endDate: endOfMonth(now) };
}

export function useAiChatScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const params = (route.params || {}) as AiChatRouteParams;

  const periodFilter: AnalysisPeriodFilter = params.initialPeriod || "This Month";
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
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [statusText, setStatusText] = useState("Thinking...");
  const [historyLoaded, setHistoryLoaded] = useState(false);

  const messagesRef = useRef<AiChatMessage[]>([]);
  messagesRef.current = messages;
  const initialPromptHandledRef = useRef(false);

  useEffect(() => {
    let active = true;
    walletService
      .getWallets()
      .then((list) => {
        if (active) setWallets(list);
      })
      .catch(() => {});

    Promise.all([getAiAnalysisPreferences(), getAiChatHistory()])
      .then(([prefs, savedHistory]) => {
        if (!active) return;
        setLanguageState(prefs.language);
        setIncludeSecretVaultsState(prefs.includeSecretVaults);
        setMessages(savedHistory);
        setHistoryLoaded(true);
      })
      .catch(() => {
        if (active) setHistoryLoaded(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const hasSecretWallets = useMemo(
    () => wallets.some((w) => !w.deleted && !w.archived && isSecretWallet(w)),
    [wallets],
  );

  const currency = settingsData?.currency || getActiveCurrency();
  const billingPeriodStartDay = settingsData?.billingPeriodStartDay || 1;

  const dateRange = useMemo(
    () => getDateRangeForFilter(periodFilter),
    [periodFilter],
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
      includeSecretVaults,
    ],
  );

  const starterPrompts = useMemo(
    () => getAiChatStarterPrompts(language, periodFilter),
    [language, periodFilter],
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

  const sendMessage = useCallback(
    async (rawText?: string) => {
      const textToSend = (rawText ?? inputText).trim();
      if (!textToSend || isSending) return;

      const userMsg: AiChatMessage = {
        id: `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: "user",
        text: textToSend,
        createdAt: new Date().toISOString(),
      };

      const historyBeforeSend = messagesRef.current;
      const nextMessages = [...historyBeforeSend, userMsg];
      setMessages(nextMessages);
      if (!rawText) {
        setInputText("");
      }
      setIsSending(true);
      setStatusText("Thinking...");
      saveAiChatHistory(nextMessages).catch(() => {});

      try {
        const assistantMsg = await sendAiChatMessage({
          history: historyBeforeSend,
          userText: textToSend,
          snapshot,
          dataset,
          language,
          onStatusChange: setStatusText,
        });
        const updated = [...nextMessages, assistantMsg];
        setMessages(updated);
        saveAiChatHistory(updated).catch(() => {});
      } catch (err: any) {
        const errorMsg: AiChatMessage = {
          id: `err_${Date.now()}`,
          role: "assistant",
          text:
            err?.message ||
            "Could not reach Financy AI right now. Check your connection and retry.",
          language: "en",
          createdAt: new Date().toISOString(),
          isError: true,
        };
        const updated = [...nextMessages, errorMsg];
        setMessages(updated);
        saveAiChatHistory(updated).catch(() => {});
      } finally {
        setIsSending(false);
      }
    },
    [inputText, isSending, snapshot, dataset, language],
  );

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

  const handleClearChat = useCallback(async () => {
    if (isSending) return;
    setMessages([]);
    await clearAiChatHistory();
  }, [isSending]);

  const handleGoBack = useCallback(() => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    }
  }, [navigation]);

  return {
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
  };
}

export type AiChatScreenController = ReturnType<typeof useAiChatScreen>;

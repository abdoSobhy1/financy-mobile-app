import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InteractionManager } from "react-native";
import { format } from "date-fns";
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
import { useAiAccess } from "./useAiAccess";
import { walletService } from "../../wallets/services/walletService";
import { isSecretWallet } from "../../wallets/model/walletVisibility";
import {
  buildFinancialContext,
  type AnalysisPeriodFilter,
} from "../model/financialContextBuilder";
import { db } from "../../../infrastructure/database/repositories";
import { loadFreshAiDataset } from "../services/freshAiDataset";
import {
  generateAiFinancialAnalysis,
  getAiAnalysisPreferences,
  getCachedAiAnalysis,
  saveAiAnalysisPreferences,
  type AiAnalysisLanguage,
  type AiFinancialAnalysis,
} from "../services/aiAnalysisService";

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

export interface UseAiAnalysisOptions {
  filter: AnalysisPeriodFilter;
  startDate: Date;
  endDate: Date;
}

export function useAiAnalysis({
  filter,
  startDate,
  endDate,
}: UseAiAnalysisOptions) {
  const { canUseAi: isAvailable } = useAiAccess();

  const dataVersion = useSelector((state: RootState) => state.transactions?.dataVersion ?? 0);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const categories = useSelector(selectCategoriesArray);
  const budgets = useSelector(selectBudgetsArray);
  const debts = useSelector(selectDebtsArray);
  const debtPayments = useSelector(selectDebtPaymentsArray);
  const settingsData = useSelector((state: RootState) => state.settings?.data);

  useEffect(() => {
    if (!isAvailable) return;
    let active = true;
    // Defer full-table load until tab transition finishes so switching to
    // Analytics stays smooth at 60-120fps.
    const handle = InteractionManager.runAfterInteractions(() => {
      if (!active) return;
      db.transactions
        .getAllTransactions()
        .then((all) => {
          if (active) setTransactions(all);
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      handle?.cancel?.();
    };
  }, [dataVersion, isAvailable]);

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );
  const [language, setLanguageState] = useState<AiAnalysisLanguage>("ar");
  const [includeSecretVaults, setIncludeSecretVaultsState] = useState(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  const [analysis, setAnalysis] = useState<AiFinancialAnalysis | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeScopeKeyRef = useRef("");
  const requestSeqRef = useRef(0);

  useEffect(() => {
    let active = true;
    walletService
      .getWallets({ includeArchived: true, includeDeleted: true })
      .then((list) => {
        if (active) setWallets(list);
      })
      .catch(() => {});

    getAiAnalysisPreferences()
      .then((prefs) => {
        if (active) {
          setLanguageState(prefs.language);
          setIncludeSecretVaultsState(prefs.includeSecretVaults);
          setPrefsLoaded(true);
        }
      })
      .catch(() => {
        if (active) setPrefsLoaded(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const hasSecretWallets = useMemo(
    () => wallets.some((w) => !w.deleted && !w.archived && isSecretWallet(w)),
    [wallets],
  );

  const snapshot = useMemo(
    () =>
      buildFinancialContext({
        periodLabel: filter,
        startDate,
        endDate,
        transactions,
        categories,
        budgets,
        debts,
        debtPayments,
        wallets,
        currency: settingsData?.currency || getActiveCurrency(),
        billingPeriodStartDay: settingsData?.billingPeriodStartDay || 1,
        includeSecretVaults,
      }),
    [
      filter,
      startDate.getTime(),
      endDate.getTime(),
      transactions,
      categories,
      budgets,
      debts,
      debtPayments,
      wallets,
      settingsData?.currency,
      settingsData?.billingPeriodStartDay,
      includeSecretVaults,
    ],
  );

  const scopeKey = `${filter}::${language}::${includeSecretVaults ? "sec1" : "sec0"}`;
  activeScopeKeyRef.current = scopeKey;

  const periodRangeText = useMemo(
    () => `${format(startDate, "MMM d")} – ${format(endDate, "MMM d")}`,
    [startDate.getTime(), endDate.getTime()],
  );

  // Hydrate offline cache whenever period, language, or privacy scope changes
  useEffect(() => {
    if (!prefsLoaded || !isAvailable) return;
    let active = true;
    setIsGenerating(false);
    setError(null);
    getCachedAiAnalysis(filter, language, includeSecretVaults)
      .then((cached) => {
        if (active) {
          setAnalysis(cached);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [filter, language, includeSecretVaults, prefsLoaded, isAvailable]);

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

  const generate = useCallback(async () => {
    if (isGenerating || !isAvailable) return;
    const mySeq = ++requestSeqRef.current;
    const myScopeKey = scopeKey;
    setIsGenerating(true);
    setError(null);
    try {
      // Fresh dataset at generate time: in-memory transactions start []
      // and load async, so a fast tap could analyze an empty context.
      const fresh = await loadFreshAiDataset({
        transactions,
        categories,
        budgets,
        debts,
        debtPayments,
        wallets,
        currency: settingsData?.currency || getActiveCurrency(),
        billingPeriodStartDay: settingsData?.billingPeriodStartDay || 1,
        includeSecretVaults,
      });
      setTransactions(fresh.transactions);
      setWallets(fresh.wallets);
      const freshSnapshot = buildFinancialContext({
        periodLabel: filter,
        startDate,
        endDate,
        transactions: fresh.transactions,
        categories: fresh.categories,
        budgets: fresh.budgets,
        debts: fresh.debts,
        debtPayments: fresh.debtPayments,
        wallets: fresh.wallets,
        currency: fresh.currency,
        billingPeriodStartDay: fresh.billingPeriodStartDay,
        includeSecretVaults,
      });
      const result = await generateAiFinancialAnalysis(freshSnapshot, language);
      if (
        requestSeqRef.current === mySeq &&
        activeScopeKeyRef.current === myScopeKey
      ) {
        setAnalysis(result);
      }
    } catch (err: any) {
      if (
        requestSeqRef.current === mySeq &&
        activeScopeKeyRef.current === myScopeKey
      ) {
        setError(
          err?.message || "Could not generate AI insights right now. Please retry.",
        );
      }
    } finally {
      if (
        requestSeqRef.current === mySeq &&
        activeScopeKeyRef.current === myScopeKey
      ) {
        setIsGenerating(false);
      }
    }
  }, [
    isGenerating,
    scopeKey,
    snapshot,
    language,
    transactions,
    categories,
    budgets,
    debts,
    debtPayments,
    wallets,
    settingsData?.currency,
    settingsData?.billingPeriodStartDay,
    includeSecretVaults,
    filter,
    startDate,
    endDate,
  ]);

  const clearError = useCallback(() => setError(null), []);

  const isStale = Boolean(
    analysis && analysis.dataFingerprint !== snapshot.dataFingerprint,
  );

  return {
    isAvailable,
    periodLabel: filter,
    periodRangeText,
    analysis,
    isGenerating,
    isStale,
    error,
    language,
    includeSecretVaults,
    hasSecretWallets,
    transactionCount: snapshot.summary.transactionCount,
    generate,
    setLanguage,
    toggleIncludeSecretVaults,
    clearError,
  };
}

export type AiAnalysisController = ReturnType<typeof useAiAnalysis>;

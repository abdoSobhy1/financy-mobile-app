import { AlertService } from "../../../shared/services/AlertService";
import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { LayoutAnimation } from "react-native";

import { useDispatch, useSelector } from "react-redux";
import { useNavigation, useFocusEffect } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { RootState, AppDispatch } from "../../../app/store";
import {
  fetchTransactionsPage,
  deleteMultipleTransactions,
} from "../store/transactionsSlice";
import { fetchCategories } from "../../categories/store/categoriesSlice";
import { fetchBudgets } from "../../budgets/store/budgetsSlice";
import { fetchDebts } from "../../debts/store/debtsSlice";
import { fetchSettings } from "../../settings/store/settingsSlice";
import {
  Transaction,
  TransactionStackParamList,
  TransactionType,
  WalletAccount,
} from "../../../shared/types";
import { walletService } from "../../wallets/services/walletService";
import { useToast } from "../../../shared/ui";
import { useTransactionActions } from "./useTransactionActions";
import { getDateRangeForBillingPeriod, sumMoney } from "../../../shared/utils";
import {
  format,
  isToday,
  isYesterday,
  startOfDay,
  endOfDay,
  subDays,
  startOfYear,
  endOfYear,
} from "date-fns";

type NavigationProp = StackNavigationProp<
  TransactionStackParamList,
  "TransactionList"
>;

type TimeFilter =
  | "Today"
  | "This Month"
  | "Last Month"
  | "Year"
  | "All Time"
  | "custom";

type TypeFilter = "All" | "Income" | "Expense" | "Transfer";

export interface TransactionRowModel {
  tx: Transaction;
  timeLabel: string;
  isAdjustment: boolean;
  isSecret: boolean;
}

export interface TransactionDaySection {
  title: string;
  dailyTotal: number;
  data: TransactionRowModel[];
}

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 200;

function isWalletReconciliationTx(t: Transaction): boolean {
  return (
    t.description === "Balance adjustment" ||
    Boolean(t.description?.toLowerCase().includes("balance adjustment")) ||
    Boolean(t.description?.toLowerCase().includes("reconcil")) ||
    (t as any).category === "Adjustment"
  );
}

/** Owns screen state and actions; rendering stays in TransactionListScreen. */
export function useTransactionListScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigation = useNavigation<NavigationProp>();
  const { handleTransactionPress } = useTransactionActions();

  // Granular selectors avoid re-rendering TransactionListScreen when unrelated
  // dashboardSnapshot/dashboardLoading fields update in state.transactions.
  const transactionsMap = useSelector((state: RootState) => state.transactions.items);
  const transactionIds = useSelector((state: RootState) => state.transactions.ids);
  const loading = useSelector((state: RootState) => state.transactions.loading);
  const loadingMore = useSelector((state: RootState) => state.transactions.loadingMore);
  const hasMore = useSelector((state: RootState) => state.transactions.hasMore);
  const nextCursor = useSelector((state: RootState) => state.transactions.nextCursor);
  const filteredNetTotal = useSelector((state: RootState) => state.transactions.filteredNetTotal);
  const dataVersion = useSelector((state: RootState) => state.transactions.dataVersion);
  const categories = useSelector((state: RootState) => state.categories.items);
  const settingsData = useSelector((state: RootState) => state.settings.data);
  const { showSuccess, showError, showInfo } = useToast();

  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("This Month");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("All");
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<Set<string>>(
    new Set(),
  );
  const [selectedBudgetIds, setSelectedBudgetIds] = useState<Set<string>>(
    new Set(),
  );
  const [selectedWalletIds, setSelectedWalletIds] = useState<Set<string>>(
    new Set(),
  );

  // Multi-select state
  const [isSelectionMode, setIsSelectionMode] = useState<boolean>(false);
  const [selectedTxIds, setSelectedTxIds] = useState<Set<string>>(new Set());
  const [isDeletingBulk, setIsDeletingBulk] = useState<boolean>(false);

  // Filter Modal state
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [tempTimeFilter, setTempTimeFilter] = useState<TimeFilter>(timeFilter);
  const [tempTypeFilter, setTempTypeFilter] = useState<TypeFilter>(typeFilter);
  const [tempCategoryIds, setTempCategoryIds] = useState<Set<string>>(new Set());
  const [tempBudgetIds, setTempBudgetIds] = useState<Set<string>>(new Set());
  const [tempWalletIds, setTempWalletIds] = useState<Set<string>>(new Set());

  // Custom Date Modal state
  const [showCustomDateModal, setShowCustomDateModal] = useState(false);
  const [customStartDate, setCustomStartDate] = useState<Date>(
    new Date(new Date().setMonth(new Date().getMonth() - 1)),
  );
  const [customEndDate, setCustomEndDate] = useState<Date>(new Date());
  const [tempCustomStartDate, setTempCustomStartDate] = useState<Date>(customStartDate);
  const [tempCustomEndDate, setTempCustomEndDate] = useState<Date>(customEndDate);

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );
  const [secretWalletIds, setSecretWalletIds] = useState<Set<string>>(() =>
    walletService.getSecretWalletIds(walletService.getCachedWallets()),
  );

  // 200ms debounce for SQL search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const walletsMap = useMemo(() => {
    const map: Record<string, WalletAccount> = {};
    wallets.forEach((w) => {
      map[w.id] = w;
    });
    return map;
  }, [wallets]);

  const loadWallets = useCallback(async () => {
    try {
      // B2: secret-ID set is built from ALL wallets (incl. deleted/archived
      // tombstones) so a deleted secret wallet's history stays hidden.
      const loadedWallets = await walletService.getWallets({
        includeArchived: true,
        includeDeleted: true,
      });
      setWallets(loadedWallets.filter((w) => !w.deleted && !w.archived));
      setSecretWalletIds(walletService.getSecretWalletIds(loadedWallets));
    } catch {
      // ignore
    }
  }, []);

  const activeQuery = useMemo(() => {
    const now = new Date();
    const billingStartDay = settingsData?.billingPeriodStartDay ?? 1;
    let dateRange: { start: string; end: string } | undefined;

    if (timeFilter === "Today") {
      dateRange = {
        start: startOfDay(now).toISOString(),
        end: endOfDay(now).toISOString(),
      };
    } else if (timeFilter === "This Month") {
      const currentPeriod = getDateRangeForBillingPeriod(billingStartDay, now);
      dateRange = {
        start: currentPeriod.start.toISOString(),
        end: currentPeriod.end.toISOString(),
      };
    } else if (timeFilter === "Last Month") {
      const currentPeriod = getDateRangeForBillingPeriod(billingStartDay, now);
      const prevPeriodEnd = subDays(currentPeriod.start, 1);
      const prevPeriod = getDateRangeForBillingPeriod(billingStartDay, prevPeriodEnd);
      dateRange = {
        start: prevPeriod.start.toISOString(),
        end: prevPeriod.end.toISOString(),
      };
    } else if (timeFilter === "Year") {
      dateRange = {
        start: startOfYear(now).toISOString(),
        end: endOfYear(now).toISOString(),
      };
    } else if (timeFilter === "custom") {
      const s = new Date(customStartDate);
      s.setHours(0, 0, 0, 0);
      const e = new Date(customEndDate);
      e.setHours(23, 59, 59, 999);
      dateRange = { start: s.toISOString(), end: e.toISOString() };
    }

    const type: TransactionType | undefined =
      typeFilter === "All"
        ? undefined
        : (typeFilter.toLowerCase() as TransactionType);
    const categoryIds = Array.from(selectedCategoryIds).sort();
    const budgetIds = Array.from(selectedBudgetIds).sort();
    const walletIds = Array.from(selectedWalletIds).sort();

    const queryKey = JSON.stringify({
      timeFilter,
      dateRange: timeFilter === "custom" ? dateRange : billingStartDay,
      type,
      categoryIds,
      budgetIds,
      walletIds,
      search: debouncedSearchQuery,
    });

    return {
      limit: PAGE_SIZE,
      dateRange,
      type,
      categoryIds: categoryIds.length > 0 ? categoryIds : undefined,
      budgetIds: budgetIds.length > 0 ? budgetIds : undefined,
      walletIds: walletIds.length > 0 ? walletIds : undefined,
      searchQuery: debouncedSearchQuery || undefined,
      excludeSecretWallets: walletIds.length === 0,
      excludeArchivedWallets: false,
      queryKey,
    };
  }, [
    timeFilter,
    typeFilter,
    selectedCategoryIds,
    selectedBudgetIds,
    selectedWalletIds,
    debouncedSearchQuery,
    settingsData?.billingPeriodStartDay,
    customStartDate,
    customEndDate,
  ]);

  const activeQueryRef = useRef(activeQuery);
  activeQueryRef.current = activeQuery;

  const lastInitialFetchAtRef = useRef(0);

  // Initial & filter-change SQL page fetch
  useEffect(() => {
    lastInitialFetchAtRef.current = Date.now();
    dispatch(fetchTransactionsPage({ ...activeQuery, append: false, force: true }));
  }, [dispatch, activeQuery, dataVersion]);

  useEffect(() => {
    dispatch(fetchCategories());
    dispatch(fetchBudgets());
    dispatch(fetchSettings());
    loadWallets();
  }, [dispatch, loadWallets]);

  // Tab focus uses staleness guard — skip immediate duplicate after mount fetch
  useFocusEffect(
    useCallback(() => {
      if (Date.now() - lastInitialFetchAtRef.current < 400) return;
      dispatch(fetchTransactionsPage({ ...activeQueryRef.current, append: false }));
      dispatch(fetchBudgets());
      dispatch(fetchSettings());
      loadWallets();
    }, [dispatch, loadWallets]),
  );

  const handleLoadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore || !nextCursor) return;
    dispatch(
      fetchTransactionsPage({
        ...activeQueryRef.current,
        cursor: nextCursor,
        append: true,
        force: true,
      }),
    );
  }, [dispatch, loading, loadingMore, hasMore, nextCursor]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([
      dispatch(fetchTransactionsPage({ ...activeQueryRef.current, append: false, force: true })),
      dispatch(fetchBudgets({ force: true })),
      dispatch(fetchSettings({ force: true })),
      loadWallets(),
    ]);
    setRefreshing(false);
  }, [dispatch, loadWallets]);

  const openFilterModal = useCallback(() => {
    setTempTimeFilter(timeFilter);
    setTempTypeFilter(typeFilter);
    setTempCategoryIds(new Set(selectedCategoryIds));
    setTempBudgetIds(new Set(selectedBudgetIds));
    setTempWalletIds(new Set(selectedWalletIds));
    setShowFilterModal(true);
  }, [timeFilter, typeFilter, selectedCategoryIds, selectedBudgetIds, selectedWalletIds]);

  const applyModalFilters = useCallback(() => {
    setTimeFilter(tempTimeFilter);
    setTypeFilter(tempTypeFilter);
    setSelectedCategoryIds(new Set(tempCategoryIds));
    setSelectedBudgetIds(new Set(tempBudgetIds));
    setSelectedWalletIds(new Set(tempWalletIds));
    setShowFilterModal(false);
  }, [tempTimeFilter, tempTypeFilter, tempCategoryIds, tempBudgetIds, tempWalletIds]);

  const resetModalFilters = useCallback(() => {
    setTempTimeFilter("This Month");
    setTempTypeFilter("All");
    setTempCategoryIds(new Set());
    setTempBudgetIds(new Set());
    setTempWalletIds(new Set());
  }, []);

  const toggleCategorySelection = useCallback((catId: string) => {
    setTempCategoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      return next;
    });
  }, []);

  const toggleBudgetSelection = useCallback((budgetId: string) => {
    setTempBudgetIds((prev) => {
      const next = new Set(prev);
      if (next.has(budgetId)) next.delete(budgetId);
      else next.add(budgetId);
      return next;
    });
  }, []);

  const toggleWalletSelection = useCallback((walletId: string) => {
    setTempWalletIds((prev) => {
      const next = new Set(prev);
      if (next.has(walletId)) next.delete(walletId);
      else next.add(walletId);
      return next;
    });
  }, []);

  const filteredTransactions = useMemo(() => {
    const list: Transaction[] = [];
    for (const id of transactionIds) {
      const tx = transactionsMap[id];
      if (tx && !tx.deleted) list.push(tx);
    }
    return list;
  }, [transactionIds, transactionsMap]);

  const isExcludedFromCalculations = useCallback(
    (t: Transaction) => {
      if (walletService.isSecretTransactionExcluded(t, secretWalletIds)) return true;
      if (isWalletReconciliationTx(t)) return true;
      if (t.type === "transfer") return true;
      return false;
    },
    [secretWalletIds],
  );

  const toggleSelectTx = useCallback((id: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setSelectedTxIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const isSelectionModeRef = useRef(isSelectionMode);
  isSelectionModeRef.current = isSelectionMode;

  const handleRowPress = useCallback(
    (tx: Transaction) => {
      if (isSelectionModeRef.current) {
        toggleSelectTx(tx.id);
      } else {
        handleTransactionPress(tx);
      }
    },
    [toggleSelectTx, handleTransactionPress],
  );

  const handleSelectAll = useCallback(() => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    if (selectedTxIds.size === filteredTransactions.length && filteredTransactions.length > 0) {
      setSelectedTxIds(new Set());
    } else {
      setSelectedTxIds(new Set(filteredTransactions.map((t) => t.id)));
    }
  }, [selectedTxIds.size, filteredTransactions]);

  const handleLongPressTx = useCallback((tx: Transaction) => {
    if (!isSelectionModeRef.current) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
      setIsSelectionMode(true);
      setSelectedTxIds(new Set([tx.id]));
    }
  }, []);

  const exitSelectionMode = useCallback(() => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setIsSelectionMode(false);
    setSelectedTxIds(new Set());
  }, []);

  const handleMassDelete = useCallback(() => {
    if (selectedTxIds.size === 0) {
      showInfo("No transactions selected");
      return;
    }

    const count = selectedTxIds.size;
    AlertService.alert(
      "Delete Transactions",
      `Are you sure you want to delete ${count} selected ${count === 1 ? "transaction" : "transactions"}? This action cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              setIsDeletingBulk(true);
              const idsArray = Array.from(selectedTxIds);
              await dispatch(deleteMultipleTransactions(idsArray)).unwrap();
              dispatch(fetchBudgets({ force: true }));
              dispatch(fetchDebts());
              LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
              setSelectedTxIds(new Set());
              setIsSelectionMode(false);
              showSuccess(`Deleted ${count} ${count === 1 ? "transaction" : "transactions"}`);
            } catch (err: any) {
              console.error("Failed to delete transactions:", err);
              showError("Failed to delete selected transactions");
            } finally {
              setIsDeletingBulk(false);
            }
          },
        },
      ],
    );
  }, [selectedTxIds, dispatch, showSuccess, showError, showInfo]);

  // One SectionList item per transaction with precomputed timeLabel (no date-fns inside row render)
  const groupedTransactions = useMemo<TransactionDaySection[]>(() => {
    const groups = new Map<string, TransactionRowModel[]>();
    for (const t of filteredTransactions) {
      const d = new Date(t.date);
      let title = "";
      if (isToday(d)) title = `TODAY, ${format(d, "MMM d").toUpperCase()}`;
      else if (isYesterday(d)) title = `YESTERDAY, ${format(d, "MMM d").toUpperCase()}`;
      else title = format(d, "MMM d, yyyy").toUpperCase();

      let arr = groups.get(title);
      if (!arr) {
        arr = [];
        groups.set(title, arr);
      }
      arr.push({
        tx: t,
        timeLabel: format(d, "hh:mm a"),
        isAdjustment: isWalletReconciliationTx(t),
        isSecret: walletService.isSecretTransaction(t, secretWalletIds),
      });
    }

    const sections: TransactionDaySection[] = [];
    groups.forEach((rows, title) => {
      const dailyTotal = sumMoney(rows, (r) => {
        if (isExcludedFromCalculations(r.tx)) return 0;
        if (r.tx.type === "income") return r.tx.amount;
        if (r.tx.type === "expense") return -r.tx.amount;
        return 0;
      });
      sections.push({
        title,
        dailyTotal,
        data: rows,
      });
    });
    return sections;
  }, [filteredTransactions, secretWalletIds, isExcludedFromCalculations]);

  return {
    navigation,
    handleTransactionPress,
    handleRowPress,
    loading,
    loadingMore,
    hasMore,
    handleLoadMore,
    categories,
    refreshing,
    searchQuery,
    setSearchQuery,
    timeFilter,
    setTimeFilter,
    typeFilter,
    setTypeFilter,
    selectedCategoryIds,
    selectedBudgetIds,
    selectedWalletIds,
    isSelectionMode,
    selectedTxIds,
    isDeletingBulk,
    showFilterModal,
    setShowFilterModal,
    tempTimeFilter,
    setTempTimeFilter,
    tempTypeFilter,
    setTempTypeFilter,
    tempCategoryIds,
    tempBudgetIds,
    tempWalletIds,
    showCustomDateModal,
    setShowCustomDateModal,
    setCustomStartDate,
    setCustomEndDate,
    tempCustomStartDate,
    setTempCustomStartDate,
    tempCustomEndDate,
    setTempCustomEndDate,
    wallets,
    secretWalletIds,
    walletsMap,
    handleRefresh,
    openFilterModal,
    applyModalFilters,
    resetModalFilters,
    toggleCategorySelection,
    toggleBudgetSelection,
    toggleWalletSelection,
    isWalletReconciliation: isWalletReconciliationTx,
    toggleSelectTx,
    filteredTransactions,
    handleSelectAll,
    handleLongPressTx,
    exitSelectionMode,
    handleMassDelete,
    groupedTransactions,
    totalAmount: filteredNetTotal,
  };
}

export type TransactionListScreenController = ReturnType<typeof useTransactionListScreen>;

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useNavigation, useFocusEffect, useRoute } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { useSelector, useDispatch } from "react-redux";
import { Dimensions } from "react-native";
import { endOfDay, startOfDay, subDays } from "date-fns";

import { RootState, AppDispatch } from "../../../app/store";
import { WalletAccount, ParsedTransaction } from "../../../shared/types";
import {
  formatCurrency,
  getDateRangeForBillingPeriod,
  parseMoneyInput,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import { useToast } from "../../../shared/ui";

import type { WalletEditorFormValues } from "../../wallets/components/WalletEditorModal";
import { addCategory, fetchCategories } from "../../categories/store/categoriesSlice";
import {
  fetchDashboardAggregates,
  invalidateTransactions,
} from "../../transactions/store/transactionsSlice";
import { fetchBudgets } from "../../budgets/store/budgetsSlice";
import { useTransactionActions } from "../../transactions/hooks/useTransactionActions";
import { walletService } from "../../wallets/services/walletService";
import { getVisibleWallets } from "../../wallets/model/walletVisibility";
import { OcrReceiptResult } from "../../receipts/services/ocrService";
import { prefetchOcrQuota } from "../../receipts/services/ocrRateLimitService";
import { useAiAccess } from "../../analysis/hooks/useAiAccess";
import { useLiveVoice } from "../../analysis/providers/DeferredLiveVoiceProvider";
import {
  DEFAULT_AI_VOICE_NAME,
  getSelectedVoiceName,
} from "../../analysis/services/aiVoiceService";
import { OverspentBudgetAlert, QuickAddSlot } from "../model/dashboardMetrics";
import {
  listPendingProposals,
  PendingProposal,
} from "../../transactions/services/learningRulesService";
import { mapPendingProposalsToVerifyEntries } from "../../transactions/services/pendingCaptureService";
import {
  computeDailyProactiveInsight,
  dismissInsightForToday,
  dismissInsightForever,
  restoreInsight,
  ProactiveInsight,
  ProactiveInsightType,
} from "../../analysis/services/proactiveInsightService";
import {
  dismissAiSlotForToday,
  getHomeAiInsightForNow,
} from "../../analysis/services/aiDailyMessagesService";
import { db } from "../../../infrastructure/database/repositories";

type DashboardNavigationProp = StackNavigationProp<any, "Dashboard">;

interface BillingRangeState {
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  todayStart: Date;
  todayEnd: Date;
  rangeKey: string;
}

function getLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function computeBillingRange(billingStartDay: number): BillingRangeState {
  const now = new Date();
  const current = getDateRangeForBillingPeriod(billingStartDay, now);
  const previous = getDateRangeForBillingPeriod(billingStartDay, subDays(current.start, 1));
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);
  return {
    start: current.start,
    end: current.end,
    prevStart: previous.start,
    prevEnd: previous.end,
    todayStart,
    todayEnd,
    rangeKey: `${billingStartDay}:${getLocalDateKey(now)}`,
  };
}

/** Owns screen state and actions; rendering stays in DashboardScreen. */
export function useDashboardScreen() {
  const navigation = useNavigation<DashboardNavigationProp>();
  const route = useRoute<any>();
  const dispatch = useDispatch<AppDispatch>();
  const { handleTransactionPress } = useTransactionActions();
  const { showSuccess, showError, showInfo } = useToast();

  const dashboardSnapshot = useSelector(
    (state: RootState) => state.transactions.dashboardSnapshot,
  );
  const dataVersion = useSelector(
    (state: RootState) => state.transactions.dataVersion,
  );
  const categoriesMap = useSelector((state: RootState) => state.categories.items);
  const budgetsMap = useSelector((state: RootState) => state.budgets.items);
  const billingPeriodStartDay = useSelector(
    (state: RootState) => state.settings.data?.billingPeriodStartDay ?? 1,
  );

  const billingRange = useMemo(
    () => computeBillingRange(billingPeriodStartDay),
    [billingPeriodStartDay],
  );
  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets(),
  );
  const [dismissedAlertIds, setDismissedAlertIds] = useState<string[]>([]);
  const [alertsHydrated, setAlertsHydrated] = useState(false);
  const persistedAlertIdsRef = useRef<Set<string>>(new Set());
  const [hideBalances, setHideBalances] = useState(false);
  const [activeCardIndex, setActiveCardIndex] = useState<number>(0);

  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showAddWalletModal, setShowAddWalletModal] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [pendingProposals, setPendingProposals] = useState<PendingProposal[]>([]);
  const [dailyInsight, setDailyInsight] = useState<ProactiveInsight | null>(null);

  useEffect(() => {
    if (route.params?.openScanReceipt) {
      setShowScanModal(true);
      (navigation as any).setParams?.({ openScanReceipt: undefined });
    }
  }, [route.params?.openScanReceipt, navigation]);
  const [fromWalletId, setFromWalletId] = useState<string>("default_cash");
  const [toWalletId, setToWalletId] = useState<string>("default_bank");
  const { canUseAi: showAiChat, isGuest } = useAiAccess();
  const liveVoice = useLiveVoice();

  const handleOpenAiChat = useCallback(() => {
    if (!showAiChat) {
      showInfo(
        isGuest
          ? "Sign in with an account to use Financy AI. Guest mode does not include AI."
          : "Configure an AI API key in Settings to use AI Chat.",
      );
      return;
    }
    navigation.navigate("AiChat", { initialPeriod: "This Month" });
  }, [navigation, showAiChat, isGuest, showInfo]);

  const handleOpenLiveVoice = useCallback(async () => {
    if (!showAiChat) {
      showInfo(
        isGuest
          ? "Sign in with an account to use Financy AI Live Voice. Guest mode does not include AI."
          : "Configure an AI API key in Settings to use Live Voice.",
      );
      return;
    }
    if (liveVoice.isActive) {
      liveVoice.expandLiveSession();
      return;
    }
    if (!liveVoice.isSupported) {
      navigation.navigate("AiChat", { initialPeriod: "This Month" });
      return;
    }
    try {
      const savedVoice = await getSelectedVoiceName().catch(
        () => DEFAULT_AI_VOICE_NAME,
      );
      await liveVoice.startLiveSession({
        voiceName: savedVoice || DEFAULT_AI_VOICE_NAME,
        language: "ar",
        periodFilter: "This Month",
        includeSecretVaults: false,
      });
    } catch (error) {
      console.error("[DashboardScreen] Failed to start Live Voice:", error);
      showError("Could not start AI Live Voice session.");
    }
  }, [liveVoice, navigation, showAiChat, isGuest, showError, showInfo]);

  const visibleWallets = useMemo(
    () => getVisibleWallets(wallets.length > 0 ? wallets : walletService.getCachedWallets()),
    [wallets],
  );

  const walletBalances = useMemo(
    () => dashboardSnapshot?.walletBalances || {},
    [dashboardSnapshot],
  );

  const daysLeftInPeriod = useMemo(
    () => Math.max(1, Math.ceil((billingRange.end.getTime() - Date.now()) / (1000 * 60 * 60 * 24))),
    [billingRange.end],
  );

  const activeBudgets = useMemo(
    () => Object.values(budgetsMap).filter((b) => b && !b.deleted),
    [budgetsMap],
  );

  const totalBudget = useMemo(
    () => sumMoney(activeBudgets, (b) => b.amount),
    [activeBudgets],
  );

  const overspentBudgets = useMemo<OverspentBudgetAlert[]>(() => {
    const spentMap = dashboardSnapshot?.budgetSpentById || {};
    const alerts: OverspentBudgetAlert[] = [];
    for (const b of activeBudgets) {
      if (b.alertsEnabled !== false && b.amount > 0) {
        const spent = spentMap[b.id] || 0;
        if (spent > b.amount) {
          alerts.push({
            id: b.id,
            name: b.name,
            excess: subtractMoney(spent, b.amount),
            spent,
            amount: b.amount,
          });
        }
      }
    }
    return alerts;
  }, [activeBudgets, dashboardSnapshot?.budgetSpentById]);

  const quickAddSlots = useMemo<QuickAddSlot[]>(() => {
    const slots: QuickAddSlot[] = [];
    const pickedIds = new Set<string>();
    for (const row of dashboardSnapshot?.topCategoryIds || []) {
      if (slots.length >= 10) break;
      const cat = categoriesMap[row.categoryId];
      if (cat && cat.type === "expense" && !cat.deleted) {
        slots.push({
          id: cat.id,
          name: cat.name,
          colorName: cat.color || "bluegrey",
          isFallback: false,
          iconName: cat.icon || "receipt-outline",
        });
        pickedIds.add(cat.id);
      }
    }
    if (slots.length < 10) {
      for (const cat of Object.values(categoriesMap)) {
        if (slots.length >= 10) break;
        if (cat && cat.type === "expense" && !cat.deleted && !pickedIds.has(cat.id)) {
          slots.push({
            id: cat.id,
            name: cat.name,
            colorName: cat.color || "bluegrey",
            isFallback: false,
            iconName: cat.icon || "cart",
          });
          pickedIds.add(cat.id);
        }
      }
    }
    return slots;
  }, [dashboardSnapshot?.topCategoryIds, categoriesMap]);

  const syncDefaultTransferPair = useCallback((walletList: WalletAccount[]) => {
    const nextVisible = walletService.getVisibleWallets(walletList);
    if (nextVisible.length >= 2) {
      setFromWalletId((prev) =>
        nextVisible.some((w) => w.id === prev) ? prev : nextVisible[0].id,
      );
      setToWalletId((prev) =>
        nextVisible.some((w) => w.id === prev) ? prev : nextVisible[1].id,
      );
    } else if (nextVisible.length === 1) {
      setFromWalletId(nextVisible[0].id);
      setToWalletId(nextVisible[0].id);
    }
  }, []);

  const budgetsMapRef = useRef(budgetsMap);
  budgetsMapRef.current = budgetsMap;
  const dataVersionRef = useRef(dataVersion);
  dataVersionRef.current = dataVersion;
  const lastDashboardLoadRef = useRef<{ at: number; version: number }>({
    at: 0,
    version: -1,
  });
  const lastInsightRefreshRef = useRef<{ at: number; version: number; showAi: boolean }>({
    at: 0,
    version: -1,
    showAi: false,
  });

  const loadDashboardAggregates = useCallback(
    async (force = false) => {
      const currentVersion = dataVersionRef.current;
      const nowCheck = Date.now();
      // Coalesce back-to-back mount/focus/dataVersion triggers within 400ms
      if (
        !force &&
        lastDashboardLoadRef.current.version === currentVersion &&
        nowCheck - lastDashboardLoadRef.current.at < 400
      ) {
        return;
      }
      lastDashboardLoadRef.current = { at: nowCheck, version: currentVersion };
      try {
        dispatch(fetchCategories());
        dispatch(fetchBudgets());
        const loadedWallets = await walletService.getWallets({ includeArchived: true });
        setWallets(loadedWallets);
        syncDefaultTransferPair(loadedWallets);

        const budgetInputs = Object.values(budgetsMapRef.current).map((b) => ({
          id: b.id,
          categoryId: b.categoryId,
          deleted: b.deleted,
        }));
        const budgetFingerprint = budgetInputs
          .map((b) => `${b.id}:${b.categoryId || ""}:${b.deleted ? 1 : 0}`)
          .sort()
          .join("|");
        const walletFingerprint = loadedWallets
          .map(
            (w) =>
              `${w.id}:${w.archived ? 1 : 0}:${w.isSecret ? 1 : 0}:${w.initialBalance ?? 0}`,
          )
          .sort()
          .join("|");

        await dispatch(
          fetchDashboardAggregates({
            startIso: billingRange.start.toISOString(),
            endIso: billingRange.end.toISOString(),
            prevStartIso: billingRange.prevStart.toISOString(),
            prevEndIso: billingRange.prevEnd.toISOString(),
            todayStartIso: billingRange.todayStart.toISOString(),
            todayEndIso: billingRange.todayEnd.toISOString(),
            wallets: loadedWallets,
            budgets: budgetInputs,
            rangeKey: `${billingRange.rangeKey}:b[${budgetFingerprint}]:w[${walletFingerprint}]`,
            force,
          }),
        );

        // Refresh Review Inbox proposals (C1) and daily proactive / spaced AI
        // Arabic insight — skip redundant recalculation on quick tab switches
        // when dataVersion has not changed within 15s.
        listPendingProposals()
          .then((items) => setPendingProposals(items))
          .catch(() => {});
        const nowMs = Date.now();
        const prevInsight = lastInsightRefreshRef.current;
        if (
          force ||
          prevInsight.version !== currentVersion ||
          prevInsight.showAi !== showAiChat ||
          nowMs - prevInsight.at >= 15_000
        ) {
          lastInsightRefreshRef.current = {
            at: nowMs,
            version: currentVersion,
            showAi: showAiChat,
          };
          Promise.all([
            computeDailyProactiveInsight().catch(() => null),
            showAiChat ? getHomeAiInsightForNow().catch(() => null) : Promise.resolve(null),
          ])
            .then(([localInsight, aiInsight]) => {
              // Keep urgent 48h payment obligations first; otherwise prefer current time-of-day Arabic AI brief
              if (localInsight?.type === "upcoming_obligation") {
                setDailyInsight(localInsight);
              } else if (aiInsight) {
                setDailyInsight(aiInsight);
              } else if (localInsight) {
                setDailyInsight(localInsight);
              } else {
                setDailyInsight(null);
              }
            })
            .catch(() => {});
        }
      } catch (error) {
        console.error("Failed to load dashboard aggregates:", error);
      }
    },
    [dispatch, billingRange, syncDefaultTransferPair, showAiChat],
  );

  useEffect(() => {
    AsyncStorage.getItem("dashboardHideBalances")
      .then((val) => {
        if (val === "true") setHideBalances(true);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const checkDismissedAlerts = async () => {
      try {
        const stored = await AsyncStorage.getItem("overspendingAlertDismissed");
        const todayKey = getLocalDateKey();
        const legacyToday = new Date().toDateString();
        if (stored) {
          const parsed = JSON.parse(stored);
          if (
            (parsed?.date === todayKey || parsed?.date === legacyToday) &&
            Array.isArray(parsed.ids)
          ) {
            persistedAlertIdsRef.current = new Set(parsed.ids);
            setDismissedAlertIds(parsed.ids);
          }
        }
      } catch (e) {
        console.error(e);
      } finally {
        setAlertsHydrated(true);
      }
    };
    checkDismissedAlerts();
    prefetchOcrQuota();
  }, []);

  useEffect(() => {
    if (!alertsHydrated || overspentBudgets.length === 0) return;
    const todayKey = getLocalDateKey();
    let changed = false;
    for (const ob of overspentBudgets) {
      if (!persistedAlertIdsRef.current.has(ob.id)) {
        persistedAlertIdsRef.current.add(ob.id);
        changed = true;
      }
    }
    if (changed) {
      AsyncStorage.setItem(
        "overspendingAlertDismissed",
        JSON.stringify({
          date: todayKey,
          ids: Array.from(persistedAlertIdsRef.current),
        }),
      ).catch(() => {});
    }
  }, [alertsHydrated, overspentBudgets]);

  // Refresh when writes invalidate dataVersion or billing cycle changes (guarded by staleness check)
  useEffect(() => {
    loadDashboardAggregates(false);
  }, [dataVersion, billingRange.rangeKey, activeBudgets.length]);

  useFocusEffect(
    useCallback(() => {
      loadDashboardAggregates(false);
    }, [loadDashboardAggregates]),
  );

  const toggleHideBalances = useCallback(async () => {
    setHideBalances((prev) => {
      const next = !prev;
      AsyncStorage.setItem("dashboardHideBalances", next ? "true" : "false")
        .then(() => {
          // Keep the home-screen widget masking in sync with the dashboard.
          const { syncWidgetSnapshot } = require("../../wallets/services/widgetDataService");
          return syncWidgetSnapshot();
        })
        .catch(() => {});
      return next;
    });
  }, []);

  const maskCurrency = useCallback(
    (amount: number, prefix: string = "") => {
      if (hideBalances) return "••••••";
      return `${prefix}${formatCurrency(amount)}`;
    },
    [hideBalances],
  );

  const handleDismissAlert = useCallback(async (budgetId: string) => {
    try {
      persistedAlertIdsRef.current.add(budgetId);
      setDismissedAlertIds((prev) => {
        const nextIds = Array.from(new Set([...prev, budgetId]));
        AsyncStorage.setItem(
          "overspendingAlertDismissed",
          JSON.stringify({
            date: getLocalDateKey(),
            ids: Array.from(persistedAlertIdsRef.current),
          }),
        ).catch(() => {});
        return nextIds;
      });
    } catch (e) {
      console.error(e);
    }
  }, []);

  const handleDismissAllAlerts = useCallback(async () => {
    try {
      const allIds = overspentBudgets.map((ob) => ob.id);
      allIds.forEach((id) => persistedAlertIdsRef.current.add(id));
      setDismissedAlertIds((prev) => Array.from(new Set([...prev, ...allIds])));
      AsyncStorage.setItem(
        "overspendingAlertDismissed",
        JSON.stringify({
          date: getLocalDateKey(),
          ids: Array.from(persistedAlertIdsRef.current),
        }),
      ).catch(() => {});
    } catch (e) {
      console.error(e);
    }
  }, [overspentBudgets]);

  const handleScanComplete = useCallback(
    (ocrResult: OcrReceiptResult, assetUri: string) => {
      const now = new Date();
      const parsedItems: ParsedTransaction[] =
        ocrResult.items && ocrResult.items.length > 0
          ? ocrResult.items.map((it) => ({
              amount: it.price,
              type: ocrResult.type || "expense",
              description:
                it.quantity && it.quantity > 1
                  ? `${it.quantity}x ${it.name}`
                  : it.name,
              date: now,
              note: ocrResult.description
                ? `From: ${ocrResult.description}`
                : undefined,
              confidence: 0.9,
              rawText: `${it.name} ${it.price}`,
              categoryId: it.categoryId || ocrResult.categoryId,
              quantity: it.quantity,
              unitPrice: it.unitPrice,
            }))
          : ocrResult.amount
            ? [
                {
                  amount: ocrResult.amount,
                  type: ocrResult.type || "expense",
                  description: ocrResult.description || "",
                  date: now,
                  confidence: ocrResult.confidence || 0.8,
                  rawText: ocrResult.rawText?.slice(0, 50) || "",
                  categoryId: ocrResult.categoryId,
                },
              ]
            : [];

      navigation.navigate("VoiceVerify", {
        parsedTransactions: parsedItems.map((item) => ({
          ...item,
          date: now.toISOString(),
        })),
        source: "ocr",
        receiptSummary: {
          merchant: ocrResult.description,
          type: ocrResult.type || "expense",
          totalAmount: ocrResult.amount,
          itemsSum: ocrResult.itemsSum,
          discount: ocrResult.discount,
          date: now.toISOString(),
          unrecognizedLines: ocrResult.debugReport?.unrecognizedLines,
        },
        rawText: ocrResult.rawText,
        imageUri: assetUri,
        parsedByAI: Boolean(ocrResult.parsedByAI),
      });
    },
    [navigation],
  );

  const handleQuickAddPress = useCallback(
    async (slot: QuickAddSlot) => {
      try {
        let categoryId = slot.id;

        if (slot.isFallback) {
          const created = await dispatch(
            addCategory({
              name: slot.name,
              type: "expense",
              color: "#FF6B6B",
            }),
          ).unwrap();
          categoryId = created.id;
        }

        navigation.navigate("AddTransaction", {
          categoryId,
          autoFocusAmount: true,
        });
      } catch (error) {
        console.error("Failed to quick-add category:", error);
        navigation.navigate("AddTransaction", {});
      }
    },
    [dispatch, navigation],
  );

  const handleMorePress = useCallback(() => {
    navigation.navigate("AddTransaction", {});
  }, [navigation]);

  const openAddWalletModal = useCallback(() => {
    setShowAddWalletModal(true);
  }, []);

  const isCreatingWalletRef = useRef(false);

  const handleCreateWalletSubmit = useCallback(
    async (values: WalletEditorFormValues) => {
      if (isCreatingWalletRef.current) return;
      const trimmedName = values.name.trim();
      if (!trimmedName) {
        showError("Please enter an account name");
        return;
      }
      isCreatingWalletRef.current = true;
      const initBal = parseMoneyInput(values.initialBalance);
      try {
        const updatedWallets = await walletService.addWallet({
          name: trimmedName,
          type: values.type,
          icon: values.icon,
          color: values.color,
          initialBalance: initBal,
          isSecret: values.isSecret,
        });
        dispatch(invalidateTransactions());
        setWallets(updatedWallets);
        syncDefaultTransferPair(updatedWallets);
        setShowAddWalletModal(false);
        await loadDashboardAggregates(true);
        showSuccess(`Created "${trimmedName}"`);
      } catch (error) {
        console.error("[DashboardScreen] Failed to create account:", error);
        showError("Failed to create account");
      } finally {
        isCreatingWalletRef.current = false;
      }
    },
    [dispatch, showError, showSuccess, syncDefaultTransferPair, loadDashboardAggregates],
  );

  const handleOpenTransferModal = useCallback(
    (initialFrom?: string) => {
      const currentVisibleWallets = walletService.getVisibleWallets(wallets);
      if (currentVisibleWallets.length < 2) {
        showInfo("Please create another account first to make transfers.");
        return;
      }
      if (initialFrom) setFromWalletId(initialFrom);
      setShowTransferModal(true);
    },
    [wallets, showInfo],
  );

  const handleTransferSuccess = useCallback(async () => {
    dispatch(invalidateTransactions());
    await loadDashboardAggregates(true);
  }, [dispatch, loadDashboardAggregates]);

  const handleOpenPendingReview = useCallback(() => {
    if (pendingProposals.length === 0) return;
    const entries = mapPendingProposalsToVerifyEntries(
      pendingProposals,
      activeBudgets,
    );
    navigation.navigate("VoiceVerify", {
      source: "pending",
      parsedTransactions: entries,
    });
  }, [navigation, pendingProposals, activeBudgets]);

  const handleDismissDailyInsightForToday = useCallback(async () => {
    const current = dailyInsight;
    setDailyInsight(null);
    if (current?.isAiGenerated && current.slot) {
      await dismissAiSlotForToday(current.slot).catch(() => {});
    } else {
      await dismissInsightForToday().catch(() => {});
    }
  }, [dailyInsight]);

  const handleDismissDailyInsight = useCallback(
    async (type: ProactiveInsightType) => {
      const previousInsight = dailyInsight;
      setDailyInsight(null);
      await dismissInsightForever(type).catch(() => {});
      showInfo("Insight hidden", 5000, undefined, "dismiss-insight", {
        label: "Undo",
        onPress: () => {
          void restoreInsight(type)
            .then(() => {
              if (previousInsight && previousInsight.type === type) {
                setDailyInsight(previousInsight);
              } else {
                computeDailyProactiveInsight(new Date(), { ignoreDailyCap: true })
                  .then((restored) => {
                    if (restored) setDailyInsight(restored);
                  })
                  .catch(() => {});
              }
            })
            .catch(() => {});
        },
      });
    },
    [dailyInsight, showInfo],
  );

  const { width: SCREEN_WIDTH } = Dimensions.get("window");

  return {
    handleTransferSuccess,
    navigation,
    handleTransactionPress,
    categoriesMap,
    todayExpenses: dashboardSnapshot?.todayExpenses ?? 0,
    totalIncome: dashboardSnapshot?.totalIncome ?? 0,
    totalExpenses: dashboardSnapshot?.totalExpenses ?? 0,
    budgetedExpenses: dashboardSnapshot?.budgetedExpenses ?? 0,
    balance: dashboardSnapshot?.balance ?? 0,
    balanceChangePct: dashboardSnapshot?.balanceChangePct ?? 0,
    totalBudget,
    daysLeftInPeriod,
    balanceHistory: dashboardSnapshot?.balanceHistory ?? [0, 0],
    quickAddSlots,
    recentTransactions: dashboardSnapshot?.recentTransactions ?? [],
    overspentBudgets,
    dismissedAlertIds,
    alertsHydrated,
    hideBalances,
    activeCardIndex,
    setActiveCardIndex,
    wallets,
    visibleWallets,
    walletBalances,
    showTransferModal,
    setShowTransferModal,
    showAddWalletModal,
    setShowAddWalletModal,
    showScanModal,
    setShowScanModal,
    pendingProposals,
    dailyInsight,
    handleOpenPendingReview,
    handleDismissDailyInsightForToday,
    handleDismissDailyInsight,
    fromWalletId,
    toWalletId,
    toggleHideBalances,
    maskCurrency,
    handleDismissAlert,
    handleDismissAllAlerts,
    handleScanComplete,
    handleQuickAddPress,
    handleMorePress,
    openAddWalletModal,
    handleCreateWalletSubmit,
    handleOpenTransferModal,
    handleOpenLiveVoice,
    isLiveVoiceActive: liveVoice.isActive,
    showAiChat,
    handleOpenAiChat,
    SCREEN_WIDTH,
  };
}

export type DashboardScreenController = ReturnType<typeof useDashboardScreen>;

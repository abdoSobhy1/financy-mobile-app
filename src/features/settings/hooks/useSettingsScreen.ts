import React, { useEffect, useState } from "react";
import { Platform } from "react-native";

import { useNavigation } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { SettingsStackParamList } from "../../../shared/types";
import { useDispatch, useSelector } from "react-redux";
import { RootState, AppDispatch, store } from "../../../app/store";
import { useCustomAlert, useToast } from "../../../shared/ui";

import NotificationService, { NotificationSettings } from "../../../infrastructure/notifications/notificationService";

import { fetchSettings, updateBillingPeriodStartDay, updateCurrency, updateTheme } from "../store/settingsSlice";
import {
  formatRelativeTime,
  getDateRangeForBillingPeriod,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import { fetchCategories } from "../../categories/store/categoriesSlice";
import { walletService } from "../../wallets/services/walletService";
import { syncWithFirebase } from "../../../infrastructure/sync/store/syncSlice";

import { exportToExcel, exportToCSV, ExportData } from "../../import/utils/exportUtils";
import { exportDatabaseToJSON, exportSQLiteDatabase } from "../../import/utils/databaseExport";
import { db } from "../../../infrastructure/database/repositories";
import { useAuth } from "../../auth/providers/AuthContext";
import { useSync } from "../../../infrastructure/sync/providers/SyncProvider";
import { signOut, setUser } from "../../auth/store/authSlice";
import { authService } from "../../auth/services/authService";
import { getSmsDetectionEnabled, setSmsDetectionEnabled, smsService } from "../../sms/services/smsService";
import { subscribeSmsConfig } from "../../sms/services/smsConfigService";
import {
  getDismissedInsightCount,
  restoreAllDismissedInsights,
} from "../../analysis/services/proactiveInsightService";
import { useAiSettings } from "./useAiSettings";
import { offlineFirstSync } from "../../../infrastructure/sync/OfflineFirstSync";
import { getUnsyncedAiSummary } from "../../analysis/services/aiCloudSyncService";
import {
  confirmPermissionPriming,
  NOTIFICATION_PERMISSION_PRIMING,
  SMS_PERMISSION_PRIMING,
} from "../../../shared/services/permissionPriming";

type SettingsScreenNavigationProp = StackNavigationProp<SettingsStackParamList>;

/** Owns screen state and actions; rendering stays in SettingsScreen. */
export function useSettingsScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigation = useNavigation<SettingsScreenNavigationProp>();
  const { items: categories } = useSelector((state: RootState) => state.categories);
  const { items: budgets } = useSelector((state: RootState) => state.budgets);
  const settings = useSelector((state: RootState) => state.settings);
  const syncState = useSelector((state: RootState) => state.sync);
  const { user, isAuthenticated } = useAuth();
  const { syncState: newSyncState } = useSync();

  const [showBillingDayPicker, setShowBillingDayPicker] = useState(false);
  const [showCurrencyPicker, setShowCurrencyPicker] = useState(false);
  const [billingDayInput, setBillingDayInput] = useState<string>("1");
  const [showFirebaseCleanup, setShowFirebaseCleanup] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { showAlert, AlertComponent } = useCustomAlert();
  const { showSuccess, showError } = useToast();
  const [smsEnabled, setSmsEnabled] = useState(true);

  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  const [notifSettings, setNotifSettings] = useState<NotificationSettings>({
    transactionReminders: true,
  });
  const [dismissedInsightsCount, setDismissedInsightsCount] = useState(0);

  const aiSettings = useAiSettings();

  const isGuest = Boolean(user?.isGuest || user?.uid === "guest");
  const currentBillingDay = settings.data?.billingPeriodStartDay || 1;

  useEffect(
    () =>
      subscribeSmsConfig(() => {
        getSmsDetectionEnabled().then(setSmsEnabled);
      }),
    [],
  );

  useEffect(() => {
    if (settings.data) {
      setBillingDayInput(String(settings.data.billingPeriodStartDay));
    }
  }, [settings.data]);

  useEffect(() => {
    dispatch(fetchCategories());
    dispatch(fetchSettings());
    if (Platform.OS === "android") {
      getSmsDetectionEnabled().then(setSmsEnabled);
    }
    NotificationService.getInstance()
      .getNotificationSettings()
      .then(setNotifSettings)
      .catch(() => {});
    getDismissedInsightCount()
      .then(setDismissedInsightsCount)
      .catch(() => {});
  }, [dispatch]);

  useEffect(() => {
    const unsub = navigation.addListener?.("focus", () => {
      getDismissedInsightCount()
        .then(setDismissedInsightsCount)
        .catch(() => {});
    });
    return unsub;
  }, [navigation]);

  const handleRestoreDismissedInsights = async () => {
    try {
      const restored = await restoreAllDismissedInsights();
      setDismissedInsightsCount(0);
      if (restored > 0) {
        showSuccess(
          restored === 1
            ? "Restored 1 hidden insight"
            : `Restored ${restored} hidden insights`,
        );
      }
    } catch {
      showError("Could not restore hidden insights");
    }
  };

  const handleSaveProfile = async () => {
    const trimmedName = profileNameInput.trim();
    if (!trimmedName) {
      showError("Please enter a display name");
      return;
    }
    try {
      setSavingProfile(true);
      const updatedUser = await authService.updateUserProfile(trimmedName);
      dispatch(setUser(updatedUser));
      setShowProfileModal(false);
      showSuccess("Profile updated");
    } catch {
      showError("Failed to update profile");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleReminderToggle = async (value: boolean) => {
    try {
      if (value) {
        const svc = NotificationService.getInstance();
        if (!(await svc.hasNotificationPermission())) {
          const proceed = await confirmPermissionPriming(NOTIFICATION_PERMISSION_PRIMING);
          if (!proceed || !(await svc.requestPermissions())) {
            // Toggle reflects the real grant state; no success toast.
            setNotifSettings((prev) => ({ ...prev, transactionReminders: false }));
            showError("Notifications are off. Allow them in device settings to enable reminders.");
            return;
          }
        }
      }
      setNotifSettings((prev) => ({
        ...prev,
        transactionReminders: value,
      }));
      await NotificationService.getInstance().saveSettings({
        transactionReminders: value,
      });
      showSuccess(
        value ? "Daily reminders enabled" : "Daily reminders disabled",
        3500,
        undefined,
        "settings-reminders",
      );
    } catch {
      showError("Failed to update reminder settings");
    }
  };

  const handleSmsToggle = async (value: boolean) => {
    if (value) {
      let granted = await smsService.hasPermissions();
      if (!granted) {
        const proceed = await confirmPermissionPriming(SMS_PERMISSION_PRIMING);
        granted = proceed ? await smsService.requestPermissions() : false;
      }
      if (!granted) {
        // Toggle reflects the real grant state; no success toast.
        setSmsEnabled(false);
        await setSmsDetectionEnabled(false);
        showError("SMS permission was not granted, so SMS detection stays off.");
        return;
      }
      setSmsEnabled(true);
      await setSmsDetectionEnabled(true);
      const state = store.getState();
      const cats = Object.values(state.categories?.items || {});
      const currentBudgets = state.budgets?.items || {};
      smsService.stopListening();
      smsService.startListening(
        cats.map((c) => ({ id: c.id, name: c.name })),
        currentBudgets,
      );
      showSuccess("SMS detection enabled");
    } else {
      setSmsEnabled(false);
      await setSmsDetectionEnabled(false);
      smsService.stopListening();
      showSuccess("SMS detection disabled");
    }
  };

  const parsedBillingDay = parseInt(billingDayInput.trim(), 10);
  const isBillingDayNumeric = /^\d+$/.test(billingDayInput.trim());
  const isBillingDayValid =
    isBillingDayNumeric && parsedBillingDay >= 1 && parsedBillingDay <= 30;

  const getBillingDayError = (): string | null => {
    const trimmed = billingDayInput.trim();
    if (!trimmed) return "Please enter a day number.";
    if (!isBillingDayNumeric) return "Day must be a whole number.";
    if (parsedBillingDay < 1) return "Day must be at least 1 (valid range: 1–30).";
    if (parsedBillingDay > 30) return "Day cannot exceed 30 (valid range: 1–30).";
    return null;
  };

  const saveBillingDay = async () => {
    const error = getBillingDayError();
    if (error) {
      showError(error);
      return;
    }
    try {
      await dispatch(updateBillingPeriodStartDay(parsedBillingDay)).unwrap();
      setShowBillingDayPicker(false);
      showSuccess(`Billing cycle starts on day ${parsedBillingDay}`);
    } catch {
      showError("Failed to update billing period");
    }
  };

  const handleSelectCurrency = async (code: string) => {
    try {
      await dispatch(updateCurrency(code)).unwrap();
      setShowCurrencyPicker(false);
      showSuccess(`Currency updated to ${code}`);
    } catch {
      showError("Failed to update currency");
    }
  };

  const handleToggleTheme = async (enableDark: boolean) => {
    const themeMode = enableDark ? "dark" : "light";
    try {
      await dispatch(updateTheme(themeMode)).unwrap();
      showSuccess(`Switched to ${themeMode === "dark" ? "Dark" : "Light"} mode`);
    } catch {
      showError("Failed to update theme");
    }
  };

  const handleRefreshWidgetTheme = () => {
    try {
      const { scheduleWidgetSnapshotRefresh } = require("../../wallets/services/widgetDataService");
      scheduleWidgetSnapshotRefresh();
    } catch {
      // Non-fatal
    }
  };

  const lastSyncSubtitle = React.useMemo(() => {
    if (isGuest) return "Disabled in Guest Mode — Sign in to enable cloud sync";
    if (syncing || newSyncState?.isSyncing) return "Syncing with cloud…";
    if (!isAuthenticated) return "Sign in to enable cloud backup";
    if (syncState.lastSync) {
      return `Last synced: ${formatRelativeTime(new Date(syncState.lastSync).toISOString())}`;
    }
    return "Tap to sync your data with cloud";
  }, [isGuest, syncing, newSyncState?.isSyncing, isAuthenticated, syncState.lastSync]);

  const executeSignOut = async () => {
    try {
      await dispatch(signOut()).unwrap();
    } catch (e: any) {
      showError(e?.message || "Failed to sign out cleanly. Please try again.");
    }
  };

  const confirmLeaveGuestMode = () => {
    showAlert(
      "Leave Guest Mode?",
      "Leaving Guest Mode permanently deletes all local guest transactions, wallets, budgets, and settings on this device before signing in. Export a backup from Settings first if you want to keep a copy.",
      [
        { text: "Stay as Guest", style: "cancel" },
        {
          text: "Delete & Continue",
          style: "destructive",
          onPress: () => {
            void executeSignOut();
          },
        },
      ],
    );
  };

  const handleSyncNow = async () => {
    if (!isAuthenticated || isGuest) {
      confirmLeaveGuestMode();
      return;
    }
    if (syncing || newSyncState.isSyncing) {
      showError("Sync already in progress");
      return;
    }
    setSyncing(true);
    try {
      showSuccess("Syncing…");
      await dispatch(syncWithFirebase({ showToast: false, silent: false, automatic: false })).unwrap();
      showSuccess("Synced with cloud!");
    } catch (e: any) {
      showError(
        e?.message?.includes("authenticated")
          ? "Please sign in first"
          : `Sync failed: ${e?.message || "Unknown"}`,
      );
    } finally {
      setSyncing(false);
    }
  };

  const doExport = async (period: string, format: "excel" | "csv") => {
    try {
      const cats = categories || {};
      const buds = budgets || {};
      const now = new Date();

      let dateRange: { start: string; end: string } | undefined;
      if (period === "month") {
        const { start, end } = getDateRangeForBillingPeriod(currentBillingDay, now);
        dateRange = { start: start.toISOString(), end: end.toISOString() };
      } else if (period === "quarter") {
        const { start: currentStart, end: currentEnd } = getDateRangeForBillingPeriod(
          currentBillingDay,
          now,
        );
        const quarterStart = new Date(currentStart);
        quarterStart.setMonth(quarterStart.getMonth() - 2);
        dateRange = { start: quarterStart.toISOString(), end: currentEnd.toISOString() };
      }

      // Fetch scoped transactions, wallets, debts, and payments directly from SQLite.
      // Secret wallets and their transactions are excluded from exports by default.
      const [allTransactions, walletsList, debtsList, debtPaymentsList] = await Promise.all([
        db.transactions.getAllTransactions(dateRange ? { dateRange } : undefined),
        db.wallets
          .getAllWallets({ includeArchived: true, includeDeleted: true })
          .catch(() => []),
        db.debts.getAllDebts().catch(() => []),
        db.debts.getPaymentHistory().catch(() => []),
      ]);

      const secretWalletIds = walletService.getSecretWalletIds(walletsList);
      const filtered = allTransactions.filter(
        (t) => !t.deleted && !walletService.isSecretTransactionExcluded(t, secretWalletIds),
      );
      const publicWallets = walletsList.filter(
        (w) => !w.deleted && !walletService.isSecretWallet(w),
      );

      const walletsMap = publicWallets.reduce((acc, w) => {
        acc[w.id] = w;
        return acc;
      }, {} as Record<string, any>);

      const totalIncome = sumMoney(
        filtered.filter((t) => t.type === "income"),
        (t) => t.amount,
      );
      const totalExpenses = sumMoney(
        filtered.filter((t) => t.type === "expense"),
        (t) => t.amount,
      );
      const totalTransfers = sumMoney(
        filtered.filter((t) => t.type === "transfer"),
        (t) => t.amount,
      );

      const data: ExportData = {
        exportDate: new Date().toISOString(),
        period,
        transactions: filtered,
        categories: cats,
        budgets: buds,
        wallets: walletsMap,
        debts: debtsList,
        debtPayments: debtPaymentsList,
        summary: {
          totalTransactions: filtered.length,
          totalIncome,
          totalExpenses,
          totalTransfers,
          netSavings: subtractMoney(totalIncome, totalExpenses),
        },
      };

      if (format === "excel") {
        await exportToExcel(data);
      } else {
        await exportToCSV(data);
      }
      showSuccess(
        `Exported ${filtered.length} transactions as ${format.toUpperCase()}`,
      );
    } catch (e: any) {
      showError(`Export failed: ${e?.message || "Unknown"}`);
    }
  };

  const pickFormat = (period: string) => {
    setTimeout(() => {
      showAlert("Export Format", "Choose file format:", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Excel (.xlsx)",
          onPress: () => doExport(period, "excel"),
        },
        {
          text: "CSV (.csv)",
          onPress: () => doExport(period, "csv"),
        },
        {
          text: "JSON Backup (.json)",
          onPress: async () => {
            try {
              await exportDatabaseToJSON();
              showSuccess("Database backup exported successfully");
            } catch (err: any) {
              showError(`Backup failed: ${err?.message || "Unknown"}`);
            }
          },
        },
        {
          text: "SQLite Database (.db)",
          onPress: async () => {
            try {
              await exportSQLiteDatabase();
              showSuccess("SQLite database backup created successfully");
            } catch (err: any) {
              showError(`SQLite backup failed: ${err?.message || "Unknown"}`);
            }
          },
        },
      ]);
    }, 500);
  };

  const handleExportData = () => {
    showAlert("Export Data", "Choose export period:", [
      { text: "Cancel", style: "cancel" },
      { text: "Current Month", onPress: () => pickFormat("month") },
      { text: "Last 3 Months", onPress: () => pickFormat("quarter") },
      { text: "All Time", onPress: () => pickFormat("all") },
    ]);
  };

  const handleSignOut = async () => {
    if (isGuest) {
      confirmLeaveGuestMode();
      return;
    }
    // Warn before sign-out wipes local data while work is still unsynced.
    // Owner-bound AI uploads/deletes are preserved on device for the same
    // account; other pending sync operations are discarded by the wipe.
    try {
      const uid = user?.uid;
      const [aiSummary, pendingOps] = await Promise.all([
        uid ? getUnsyncedAiSummary(uid) : Promise.resolve({ pendingUploads: 0, pendingDeletes: 0 }),
        offlineFirstSync.getPendingOperationsCount().catch(() => 0),
      ]);
      const aiPending = aiSummary.pendingUploads + aiSummary.pendingDeletes;
      if (aiPending > 0 || pendingOps > 0) {
        const parts: string[] = [];
        if (aiSummary.pendingUploads > 0) {
          parts.push(`${aiSummary.pendingUploads} AI upload(s)`);
        }
        if (aiSummary.pendingDeletes > 0) {
          parts.push(`${aiSummary.pendingDeletes} AI delete(s)`);
        }
        if (pendingOps > 0) {
          parts.push(`${pendingOps} pending sync operation(s)`);
        }
        showAlert(
          "Unsynced changes",
          `You have ${parts.join(", ")} that have not reached the cloud yet. ` +
            "AI uploads and deletes stay preserved on this device for your account and will retry when you sign back in. " +
            "Other pending sync operations will be discarded if you sign out now.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Sync Now",
              onPress: () => {
                void handleSyncNow();
              },
            },
            {
              text: "Sign Out Anyway",
              style: "destructive",
              onPress: () => {
                void executeSignOut();
              },
            },
          ],
        );
        return;
      }
    } catch {
      showAlert(
        "Unsynced changes unknown",
        "Financy could not check for unsynced changes. Signing out now may discard work that has not reached the cloud yet.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Sign Out Anyway",
            style: "destructive",
            onPress: () => {
              void executeSignOut();
            },
          },
        ],
      );
      return;
    }
    void executeSignOut();
  };

  return {
    ...aiSettings,
    handleSignOut,
    navigation,
    user,
    showBillingDayPicker,
    setShowBillingDayPicker,
    showCurrencyPicker,
    setShowCurrencyPicker,
    billingDayInput,
    setBillingDayInput,
    showFirebaseCleanup,
    setShowFirebaseCleanup,
    AlertComponent,
    smsEnabled,
    showProfileModal,
    setShowProfileModal,
    profileNameInput,
    setProfileNameInput,
    savingProfile,
    notifSettings,
    dismissedInsightsCount,
    handleRestoreDismissedInsights,
    isGuest,
    currentBillingDay,
    handleSaveProfile,
    handleReminderToggle,
    handleSmsToggle,
    parsedBillingDay,
    isBillingDayValid,
    getBillingDayError,
    saveBillingDay,
    handleSelectCurrency,
    handleToggleTheme,
    handleRefreshWidgetTheme,
    lastSyncSubtitle,
    handleSyncNow,
    handleExportData,
  };
}

export type SettingsScreenController = ReturnType<typeof useSettingsScreen>;

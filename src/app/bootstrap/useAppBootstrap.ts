import { useEffect, useState } from "react";
import { AppState, DeviceEventEmitter, InteractionManager, NativeModules, Platform } from "react-native";

import * as Font from "expo-font";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
} from "@expo-google-fonts/plus-jakarta-sans";
import {
  IBMPlexSansArabic_400Regular,
  IBMPlexSansArabic_600SemiBold,
  IBMPlexSansArabic_700Bold,
} from "@expo-google-fonts/ibm-plex-sans-arabic";
import { endOfDay, startOfDay, subDays } from "date-fns";

import { DatabaseManager } from "../../infrastructure/database";
import { navigationRef } from "../navigation/AppNavigator";
import { store } from "../store";

import { initializeFirebase } from "../../infrastructure/firebase/client";
import {
  fetchBudgets,
  markManySynced as markManyBudgetsSynced,
  markSynced as markBudgetSynced,
} from "../../features/budgets/store/budgetsSlice";
import {
  fetchCategories,
  markManySynced as markManyCategoriesSynced,
  markSynced as markCategorySynced,
} from "../../features/categories/store/categoriesSlice";
import {
  markManySynced as markManyDebtsSynced,
  markSynced as markDebtSynced,
} from "../../features/debts/store/debtsSlice";
import {
  fetchDashboardAggregates,
  invalidateTransactions,
  markManySynced as markManyTransactionsSynced,
  markSynced as markTransactionSynced,
} from "../../features/transactions/store/transactionsSlice";
import { walletService } from "../../features/wallets/services/walletService";
import { syncWidgetSnapshot } from "../../features/wallets/services/widgetDataService";
import { parseAndValidateFinancyDeepLink } from "./deepLinkValidator";
import { handlePendingOrSmsNotificationTap } from "./pendingNotificationTap";
import { parseSharedText, processSharedImage } from "../../features/transactions/services/shareIntakeService";
import {
  deleteCaptureDedupeByTransactionId,
  runHistoryLearningBackfill,
} from "../../features/transactions/services/learningRulesService";
import {
  offlineFirstSync,
  registerSyncDispatchListener,
} from "../../infrastructure/sync/OfflineFirstSync";
import { setLastSync } from "../../infrastructure/sync/store/syncSlice";
import { registerDeltaSyncListener } from "../../infrastructure/sync/syncService";
import { fetchSettings } from "../../features/settings/store/settingsSlice";
import {
  clearSmsTransaction,
  registerSmsActionCategory,
  SMS_ACTION_UNDO,
  smsService,
  getSmsDetectionEnabled,
} from "../../features/sms/services/smsService";
import { db } from "../../infrastructure/database/repositories";
import { subscribeSmsConfig } from "../../features/sms/services/smsConfigService";
import NotificationService from "../../infrastructure/notifications/notificationService";
import { authService } from "../../features/auth/services/authService";
import {
  completeNotificationResponseKey,
  drainPendingJsNudgeActions,
  releaseNotificationResponseKey,
  tryBeginNotificationResponseKey,
} from "../../infrastructure/notifications/nudgeBackgroundTask";
import { getDateRangeForBillingPeriod } from "../../shared/utils";
import { AlertService } from "../../shared/services/AlertService";

SplashScreen.preventAutoHideAsync();

registerSyncDispatchListener((tableName, recordId, batchRecordIds) => {
  const ids = batchRecordIds && batchRecordIds.length > 0 ? batchRecordIds : null;
  switch (tableName) {
    case "transactions":
      store.dispatch(ids ? markManyTransactionsSynced(ids) : markTransactionSynced(recordId));
      break;
    case "budgets":
      store.dispatch(ids ? markManyBudgetsSynced(ids) : markBudgetSynced(recordId));
      break;
    case "categories":
      store.dispatch(ids ? markManyCategoriesSynced(ids) : markCategorySynced(recordId));
      break;
    case "debts":
    case "debt_payments":
      store.dispatch(ids ? markManyDebtsSynced(ids) : markDebtSynced(recordId));
      break;
    default:
      break;
  }
});

registerDeltaSyncListener((timestamp) => {
  store.dispatch(setLastSync(timestamp));
});

function getLocalDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function useAppBootstrap() {
  const [isLoading, setIsLoading] = useState(true);
  const [dbError, setDbError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    let networkUnsubscribe: (() => void) | null = null;
    let appStateListener: any = null;
    let deferredHandle: { cancel?: () => void } | null = null;

    const smsConfigUnsubscribe = subscribeSmsConfig(() => {
      (async () => {
        if (!(await getSmsDetectionEnabled())) {
          smsService.stopListening();
        } else if (await smsService.hasPermissions()) {
          const state = store.getState();
          smsService.startListening(
            Object.values(state.categories.items),
            state.budgets.items,
          );
        }
      })().catch((error) =>
        console.warn("Could not apply synced SMS toggle:", error),
      );
    });

    const startDeferredServices = () => {
      // Fonts (already embedded via expo-font config plugin; loadAsync is a fast safety fallback)
      Font.loadAsync({
        PlusJakartaSans_400Regular,
        PlusJakartaSans_600SemiBold,
        PlusJakartaSans_700Bold,
        IBMPlexSansArabic_400Regular,
        IBMPlexSansArabic_600SemiBold,
        IBMPlexSansArabic_700Bold,
      }).catch(() => {});

      // Firebase & Sync (deferred after first frame)
      try {
        initializeFirebase();
        networkUnsubscribe = offlineFirstSync.initialize();
      } catch (e) {
        console.warn("Deferred Firebase/sync init warning:", e);
      }

      // Reschedule local notifications & refresh home-screen widget on genuine
      // background -> foreground resume (avoid thrashing SQLite/Redux on quick
      // system dialogs or notification-shade pulls).
      let lastAppState = AppState.currentState;
      let lastForegroundRefreshAt = 0;
      appStateListener = AppState.addEventListener("change", (nextAppState) => {
        const wasBackground = lastAppState === "background";
        lastAppState = nextAppState;
        if (nextAppState === "active" && wasBackground) {
          const nowMs = Date.now();
          if (nowMs - lastForegroundRefreshAt < 4_000) return;
          lastForegroundRefreshAt = nowMs;
          NotificationService.getInstance()
            .checkAndRescheduleIfNeeded()
            .catch(() => {});
          drainPendingJsNudgeActions()
            .then((res) => {
              if (res.processed > 0) store.dispatch(invalidateTransactions());
            })
            .catch(() => {});
          if (Platform.OS === "android") {
            drainPendingWidgetLog()
              .then((drained) => {
                if (drained) store.dispatch(invalidateTransactions());
              })
              .catch(() => {});
            syncWidgetSnapshot().catch(() => {});
          }
        }
      });

      // Drain any interrupted JS-only background Quick Log / nudge actions on startup
      drainPendingJsNudgeActions()
        .then((res) => {
          if (res.processed > 0) store.dispatch(invalidateTransactions());
        })
        .catch(() => {});

      // Drain any interrupted headless widget quick-log and push fresh widget snapshot
      if (Platform.OS === "android") {
        drainPendingWidgetLog()
          .then(() => syncWidgetSnapshot())
          .catch(() => {});
      }

      // One-time post-upgrade history learning backfill (runs after first frame, guarded by versioned flag)
      runHistoryLearningBackfill({ force: false }).catch((e) => {
        console.warn("Deferred history learning backfill warning:", e);
      });

      // Notification service init (checks status only; NEVER shows permission prompt during bootstrap)
      NotificationService.getInstance()
        .initialize()
        .catch((error) => {
          console.warn("Deferred notification init failed:", error);
        });

      // SMS Detection listener (Android only — checks already-granted permission only, NEVER prompts during bootstrap!)
      if (Platform.OS === "android") {
        registerSmsActionCategory().catch(() => {});
        (async () => {
          if (!(await getSmsDetectionEnabled())) return;
          const hasPerms = await smsService.hasPermissions();
          if (hasPerms) {
            const state = store.getState() as any;
            const cats = Object.values(state.categories?.items || {}) as any[];
            const budgets = state.budgets?.items || {};
            smsService.startListening(
              cats.map((c: any) => ({ id: c.id, name: c.name })),
              budgets,
            );
          }
        })().catch((e) => {
          console.warn("Deferred SMS listener check failed (non-critical):", e);
        });
      }
    };

    const initApp = async () => {
      try {
        setIsLoading(true);

        // Critical path BEFORE hiding splash: DB open + finish any unfinished sign-out wipe + first-screen aggregates
        const dbManager = DatabaseManager.getInstance();
        await dbManager.init();
        try {
          await authService.completePendingAuthWipeIfNeeded();
        } catch (wipeErr: any) {
          console.error("[Bootstrap] Pending auth wipe retry failed:", wipeErr);
          AlertService.alert(
            "Local cleanup incomplete",
            `Previous sign-out cleanup could not finish (${wipeErr?.message || "storage error"}). Cloud sync is paused until cleanup succeeds — try signing out again.`,
            [{ text: "OK" }],
          );
        }

        try {
          const [settingsAction, , budgetsAction, wallets] = await Promise.all([
            store.dispatch(fetchSettings()),
            store.dispatch(fetchCategories()),
            store.dispatch(fetchBudgets()),
            walletService.getWallets(),
          ]);

          const settingsData = (settingsAction as any)?.payload;
          const billingStartDay = settingsData?.billingPeriodStartDay ?? 1;
          const budgetsList = Array.isArray((budgetsAction as any)?.payload)
            ? (budgetsAction as any).payload
            : [];

          const now = new Date();
          const current = getDateRangeForBillingPeriod(billingStartDay, now);
          const previous = getDateRangeForBillingPeriod(
            billingStartDay,
            subDays(current.start, 1),
          );

          await store.dispatch(
            fetchDashboardAggregates({
              startIso: current.start.toISOString(),
              endIso: current.end.toISOString(),
              prevStartIso: previous.start.toISOString(),
              prevEndIso: previous.end.toISOString(),
              todayStartIso: startOfDay(now).toISOString(),
              todayEndIso: endOfDay(now).toISOString(),
              wallets,
              budgets: budgetsList.map((b: any) => ({
                id: b.id,
                categoryId: b.categoryId,
                deleted: b.deleted,
              })),
              rangeKey: `${billingStartDay}:${getLocalDateKey(now)}:b${budgetsList.length}:w${wallets.length}`,
              force: true,
            }),
          );
        } catch (e) {
          console.warn("Could not pre-fetch initial dashboard aggregates:", e);
        }

        if (mounted) {
          setIsLoading(false);
        }
      } catch (error) {
        console.error("App initialization failed:", error);
        const errorMessage =
          error instanceof Error
            ? `Initialization failed: ${error.message}`
            : "Failed to initialize app. Please restart.";
        if (mounted) {
          setDbError(errorMessage);
          setIsLoading(false);
        }
      } finally {
        await SplashScreen.hideAsync();
        if (mounted) {
          deferredHandle = InteractionManager.runAfterInteractions(() => {
            if (mounted) startDeferredServices();
          });
        }
      }
    };

    const drainPendingWidgetLog = async (): Promise<boolean> => {
      if (Platform.OS !== "android") return false;
      let hadWork = false;
      try {
        const { drainPendingNativeNudgeActions } = require("../../infrastructure/notifications/nudgeActionBackground");
        const nudgeRes = await drainPendingNativeNudgeActions().catch(() => null);
        if (nudgeRes && Number(nudgeRes.processed || 0) > 0) hadWork = true;
      } catch {}
      try {
        const { drainPendingWidgetLogs } = require("../../features/wallets/services/widgetDataService");
        const drainResult = await drainPendingWidgetLogs();
        if (drainResult && Number(drainResult.processed || drainResult.queued || 0) > 0) {
          hadWork = true;
        }
        if (drainResult?.noCashWallet > 0) {
          AlertService.alert(
            "Add a Cash wallet first",
            "Your widget tap could not be queued for confirmation because there is no Cash wallet yet. Add one, then tap the widget again.",
            [{ text: "OK" }],
          );
        }
      } catch (e) {
        console.warn("[Bootstrap] Could not recover pending widget logs:", e);
      }
      return hadWork;
    };

    const initReadyPromise = initApp();

    const handledNotifKeys = new Set<string>();

    const navigateWhenReady = (action: () => void) => {
      let attempts = 0;
      const run = () => {
        if (!mounted) return;
        const rootState = navigationRef.isReady()
          ? navigationRef.getRootState()
          : undefined;
        if (navigationRef.isReady() && rootState?.routeNames?.includes("Main")) {
          action();
        } else if (attempts < 50) {
          attempts += 1;
          setTimeout(run, 200);
        }
      };
      run();
    };

    const handleNotificationResponse = async (
      response: Notifications.NotificationResponse | null,
    ) => {
      if (!response) return;
      const responseKey = `${response.notification.request.identifier}::${response.actionIdentifier}`;
      if (handledNotifKeys.has(responseKey)) return;
      handledNotifKeys.add(responseKey);

      const data = response.notification.request.content.data as any;

      // Smart Nudge actions (Quick Log direct reply, Voice, Clean Day, Snooze) & body tap
      if (data?.type === "smart_nudge") {
        const began = await tryBeginNotificationResponseKey(responseKey);
        if (!began) return;
        const userText =
          typeof (response as any).userText === "string"
            ? (response as any).userText
            : undefined;
        let result: Awaited<ReturnType<NotificationService["handleNudgeResponse"]>>;
        try {
          result = await NotificationService.getInstance().handleNudgeResponse(
            response.actionIdentifier,
            { ...data, responseKey },
            new Date(),
            userText,
          );
          await completeNotificationResponseKey(responseKey);
          await Notifications.clearLastNotificationResponseAsync?.().catch(() => {});
        } catch (err) {
          handledNotifKeys.delete(responseKey);
          await releaseNotificationResponseKey(responseKey);
          console.warn("[Bootstrap] Smart nudge handling failed; kept for retry:", err);
          return;
        }
        if (result.pendingAdded && result.pendingAdded > 0) {
          store.dispatch(invalidateTransactions());
          return;
        }
        if (result.route === "quick_add") {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "AddTransaction",
                params: { initialWalletId: "cash", focusAmount: true },
              },
            });
          });
        } else if (result.route === "voice_capture") {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "VoiceInput",
                params: { autoStart: true },
              },
            });
          });
        }
        return;
      }

      const began = await tryBeginNotificationResponseKey(responseKey);
      if (!began) return;

      try {
        // Pending Review & SMS notifications (including stale-notification dismissal
        // after in-app confirmation and fallback manual-add prefill on DB failure).
        if (data?.type === "pending-review" || data?.type === "sms-transaction") {
          await handlePendingOrSmsNotificationTap({
            requestNotifId: response.notification.request.identifier,
            data,
            navigateToPendingVerify: (entries) => {
              navigateWhenReady(() => {
                (navigationRef as any).navigate("Main", {
                  screen: "Transactions",
                  params: {
                    screen: "VoiceVerify",
                    params: {
                      source: "pending",
                      parsedTransactions: entries,
                    },
                  },
                });
              });
            },
            navigateToManualAdd: (tx) => {
              navigateWhenReady(() => {
                (navigationRef as any).navigate("Main", {
                  screen: "Transactions",
                  params: {
                    screen: "AddTransaction",
                    params: { prefilledData: tx },
                  },
                });
              });
            },
          });
          await completeNotificationResponseKey(responseKey);
          await Notifications.clearLastNotificationResponseAsync?.().catch(() => {});
          return;
        }

        // Legacy auto-saved SMS notifications from pre-confirm-rule builds:
        // Undo deletes, Change Category opens the saved row for editing.
        // No new sms-autosave notification is created (all captures pending).
        if (data?.type === "sms-autosave" && data?.transactionId) {
          const txId = String(data.transactionId);
          const payloadNotifId = data?.smsNotifId ? String(data.smsNotifId) : null;
          if (response.actionIdentifier === SMS_ACTION_UNDO) {
            await db.transactions.deleteTransaction(txId).catch(() => {});
            // C4: release the dedupe claim so the same SMS can re-deliver.
            await deleteCaptureDedupeByTransactionId(txId).catch(() => {});
            if (payloadNotifId) await clearSmsTransaction(payloadNotifId);
            store.dispatch(invalidateTransactions());
            await completeNotificationResponseKey(responseKey);
            await Notifications.clearLastNotificationResponseAsync?.().catch(() => {});
            return;
          }
          const savedTx = await db.transactions.getTransactionById(txId).catch(() => null);
          if (!savedTx) {
            await completeNotificationResponseKey(responseKey);
            await Notifications.clearLastNotificationResponseAsync?.().catch(() => {});
            return;
          }
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "AddTransaction",
                params: { editTransaction: savedTx },
              },
            });
          });
          await completeNotificationResponseKey(responseKey);
          await Notifications.clearLastNotificationResponseAsync?.().catch(() => {});
          return;
        }

        await completeNotificationResponseKey(responseKey);
        await Notifications.clearLastNotificationResponseAsync?.().catch(() => {});
      } catch (err) {
        handledNotifKeys.delete(responseKey);
        await releaseNotificationResponseKey(responseKey);
        console.warn("[Bootstrap] Notification tap handling failed; kept for retry:", err);
      }
    };

    Notifications.getLastNotificationResponseAsync()
      .then(handleNotificationResponse)
      .catch(() => {});

    const notifSubscription =
      Notifications.addNotificationResponseReceivedListener(
        handleNotificationResponse,
      );

    // Handle financy:// deep links (from widget & app shortcuts) and ACTION_SEND share intents
    const handleExternalIntent = async (payload: any) => {
      if (!payload || typeof payload !== "object") return;
      // Wait for SQLite + categories/budgets/wallets hydration on cold start
      await initReadyPromise.catch(() => {});
      if (!mounted) return;

      if (payload.kind === "deeplink" && typeof payload.url === "string") {
        const state = store.getState() as any;
        const cats = Object.values(state.categories?.items || {}) as any[];
        const wallets = await walletService.getWallets().catch(() => walletService.getCachedWallets());
        const validated = parseAndValidateFinancyDeepLink(payload.url, {
          wallets,
          categories: cats,
        });
        if (!validated) return;

        if (validated.route === "quick-add") {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "AddTransaction",
                params: {
                  initialWalletId: validated.walletId,
                  categoryId: validated.categoryId,
                  prefilledData:
                    validated.amount !== undefined
                      ? { amount: validated.amount, type: "expense" }
                      : undefined,
                  focusAmount: validated.focusAmount,
                  focusCategory: validated.focusCategory,
                },
              },
            });
          });
        } else if (validated.route === "voice-capture") {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "VoiceInput",
                params: { autoStart: validated.autoStart },
              },
            });
          });
        } else if (validated.route === "scan-receipt") {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "Dashboard",
                params: { openScanReceipt: true },
              },
            });
          });
        } else if (validated.route === "wallets") {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Settings", {
              screen: "WalletManagement",
              params: validated.createCash ? { createCash: true } : undefined,
            });
          });
        } else if (validated.route === "pending-review") {
          try {
            const { listPendingProposals } = require("../../features/transactions/services/learningRulesService");
            const { mapPendingProposalsToVerifyEntries } = require("../../features/transactions/services/pendingCaptureService");
            const proposals = await listPendingProposals();
            if (proposals.length > 0) {
              const budgets = Object.values((store.getState() as any).budgets?.items || {}) as any[];
              const entries = mapPendingProposalsToVerifyEntries(proposals, budgets);
              navigateWhenReady(() => {
                (navigationRef as any).navigate("Main", {
                  screen: "Transactions",
                  params: {
                    screen: "VoiceVerify",
                    params: {
                      source: "pending",
                      parsedTransactions: entries,
                    },
                  },
                });
              });
            }
          } catch {}
        }
        return;
      }

      if (payload.kind === "text" || payload.kind === "image") {
        const state = store.getState() as any;
        const cats = Object.values(state.categories?.items || {}) as any[];
        const budgets = state.budgets?.items || {};
        const wallets = await walletService.getWallets().catch(() => walletService.getCachedWallets());

        const result =
          payload.kind === "text"
            ? parseSharedText(payload.text, { categories: cats, budgets, wallets })
            : await processSharedImage(payload.uri, { categories: cats, budgets });

        if (result.status === "invalid" || result.transactions.length === 0) {
          AlertService.alert(
            "Could not read shared item",
            payload.kind === "image"
              ? "Financy could not find an amount in that image. Try a clearer receipt or InstaPay screenshot."
              : "Financy could not find an amount in that text. Share a bank message or a phrase like \"Coffee 50\".",
            [{ text: "OK" }],
          );
          return;
        }

        if (result.transactions.length > 1) {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "VoiceVerify",
                params: {
                  parsedTransactions: result.transactions,
                  source: payload.kind === "image" ? "ocr" : "voice",
                },
              },
            });
          });
        } else {
          navigateWhenReady(() => {
            (navigationRef as any).navigate("Main", {
              screen: "Transactions",
              params: {
                screen: "AddTransaction",
                params: {
                  prefilledData: result.transactions[0],
                  focusAmount: false,
                },
              },
            });
          });
        }
      }
    };

    const shareSub =
      Platform.OS === "android"
        ? DeviceEventEmitter.addListener("onFinancyExternalIntent", handleExternalIntent)
        : null;
    if (Platform.OS === "android") {
      initReadyPromise
        .then(() => NativeModules.ShareIntentModule?.consumeInitialIntent?.())
        .then((initial: any) => {
          NativeModules.ShareIntentModule?.markListenerReady?.();
          if (initial) handleExternalIntent(initial);
        })
        .catch(() => {
          NativeModules.ShareIntentModule?.markListenerReady?.();
        });
    }

    return () => {
      mounted = false;
      deferredHandle?.cancel?.();
      if (networkUnsubscribe) networkUnsubscribe();
      if (appStateListener) appStateListener.remove();
      notifSubscription.remove();
      shareSub?.remove();
      smsService.stopListening();
      smsConfigUnsubscribe();
    };
  }, []);

  return { isLoading, dbError };
}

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
  markSynced as markBudgetSynced,
} from "../../features/budgets/store/budgetsSlice";
import {
  fetchCategories,
  markSynced as markCategorySynced,
} from "../../features/categories/store/categoriesSlice";
import { markSynced as markDebtSynced } from "../../features/debts/store/debtsSlice";
import {
  fetchDashboardAggregates,
  invalidateTransactions,
  markSynced as markTransactionSynced,
} from "../../features/transactions/store/transactionsSlice";
import { walletService } from "../../features/wallets/services/walletService";
import { syncWidgetSnapshot } from "../../features/wallets/services/widgetDataService";
import { parseSharedText, processSharedImage } from "../../features/transactions/services/shareIntakeService";
import {
  offlineFirstSync,
  registerSyncDispatchListener,
} from "../../infrastructure/sync/OfflineFirstSync";
import { setLastSync } from "../../infrastructure/sync/store/syncSlice";
import { registerDeltaSyncListener } from "../../infrastructure/sync/syncService";
import { fetchSettings } from "../../features/settings/store/settingsSlice";
import {
  clearSmsTransaction,
  retrieveSmsTransaction,
  smsService,
  getSmsDetectionEnabled,
} from "../../features/sms/services/smsService";
import { subscribeSmsConfig } from "../../features/sms/services/smsConfigService";
import NotificationService from "../../infrastructure/notifications/notificationService";
import { getDateRangeForBillingPeriod } from "../../shared/utils";

SplashScreen.preventAutoHideAsync();

registerSyncDispatchListener((tableName, recordId) => {
  switch (tableName) {
    case "transactions":
      store.dispatch(markTransactionSynced(recordId));
      break;
    case "budgets":
      store.dispatch(markBudgetSynced(recordId));
      break;
    case "categories":
      store.dispatch(markCategorySynced(recordId));
      break;
    case "debts":
    case "debt_payments":
      store.dispatch(markDebtSynced(recordId));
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

      // Reschedule local notifications & refresh home-screen widget on foreground resume
      appStateListener = AppState.addEventListener("change", (nextAppState) => {
        if (nextAppState === "active") {
          store.dispatch(invalidateTransactions());
          NotificationService.getInstance()
            .checkAndRescheduleIfNeeded()
            .catch(() => {});
          if (Platform.OS === "android") {
            drainPendingWidgetLog().catch(() => {});
            syncWidgetSnapshot().catch(() => {});
          }
        }
      });

      // Drain any interrupted headless widget quick-log and push fresh widget snapshot
      if (Platform.OS === "android") {
        drainPendingWidgetLog()
          .then(() => syncWidgetSnapshot())
          .catch(() => {});
      }

      // Notification service init (checks status only; NEVER shows permission prompt during bootstrap)
      NotificationService.getInstance()
        .initialize()
        .catch((error) => {
          console.warn("Deferred notification init failed:", error);
        });

      // SMS Detection listener (Android only — checks already-granted permission only, NEVER prompts during bootstrap!)
      if (Platform.OS === "android") {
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

        // Critical path BEFORE hiding splash: DB open + settings + first-screen SQL aggregates ONLY
        const dbManager = DatabaseManager.getInstance();
        await dbManager.init();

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

    const drainPendingWidgetLog = async () => {
      if (Platform.OS !== "android") return;
      const raw = await NativeModules.WidgetBridgeModule?.consumePendingWidgetLog?.();
      if (!raw || typeof raw !== "string") return;
      try {
        const parsed = JSON.parse(raw);
        const amount = Number(parsed?.amount || 0);
        if (amount > 0) {
          const { handleWidgetQuickLog } = require("../../features/wallets/services/widgetDataService");
          await handleWidgetQuickLog({
            amount,
            categoryId: parsed?.categoryId,
            categoryName: parsed?.categoryName,
          });
        }
      } catch (e) {
        console.warn("[Bootstrap] Could not recover pending widget log:", e);
      }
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

      // Smart Nudge actions ("Log Cash", "Voice", "Clean Day") & body tap
      if (data?.type === "smart_nudge") {
        const result = await NotificationService.getInstance().handleNudgeResponse(
          response.actionIdentifier,
          data,
        );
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

      if (data?.type !== "sms-transaction") return;

      const requestNotifId = response.notification.request.identifier;
      const payloadNotifId =
        data?.smsNotifId && data.smsNotifId !== "pending"
          ? String(data.smsNotifId)
          : null;

      let tx = payloadNotifId ? await retrieveSmsTransaction(payloadNotifId) : null;
      if (!tx && requestNotifId) {
        tx = await retrieveSmsTransaction(requestNotifId);
      }
      if (!tx) return;

      let attempts = 0;
      const navigate = async () => {
        const rootState = navigationRef.isReady()
          ? navigationRef.getRootState()
          : undefined;
        const hasMainRoute = rootState?.routeNames?.includes("Main");

        if (navigationRef.isReady() && hasMainRoute) {
          if (payloadNotifId) await clearSmsTransaction(payloadNotifId);
          if (requestNotifId) await clearSmsTransaction(requestNotifId);
          (navigationRef as any).navigate("Main", {
            screen: "Transactions",
            params: {
              screen: "AddTransaction",
              params: { prefilledData: tx },
            },
          });
        } else if (attempts < 50) {
          attempts += 1;
          setTimeout(navigate, 200);
        }
      };
      navigate();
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
        try {
          const parsedUrl = new URL(payload.url);
          const host = (parsedUrl.hostname || "").toLowerCase();
          const walletParam = parsedUrl.searchParams.get("wallet") || undefined;
          const categoryParam = parsedUrl.searchParams.get("categoryId") || undefined;
          const amountParamRaw = parsedUrl.searchParams.get("amount");
          const amountNum = amountParamRaw ? Number(amountParamRaw) : NaN;
          const hasAmount = Number.isFinite(amountNum) && amountNum > 0;
          const createCashParam = parsedUrl.searchParams.get("createCash") === "true";

          if (host === "quick-add") {
            navigateWhenReady(() => {
              (navigationRef as any).navigate("Main", {
                screen: "Transactions",
                params: {
                  screen: "AddTransaction",
                  params: {
                    initialWalletId: walletParam || "cash",
                    categoryId: categoryParam,
                    prefilledData: hasAmount
                      ? { amount: amountNum, type: "expense" }
                      : undefined,
                    focusAmount: !hasAmount,
                  },
                },
              });
            });
          } else if (host === "voice-capture") {
            navigateWhenReady(() => {
              (navigationRef as any).navigate("Main", {
                screen: "Transactions",
                params: {
                  screen: "VoiceInput",
                  params: { autoStart: true },
                },
              });
            });
          } else if (host === "scan-receipt") {
            navigateWhenReady(() => {
              (navigationRef as any).navigate("Main", {
                screen: "Transactions",
                params: {
                  screen: "Dashboard",
                  params: { openScanReceipt: true },
                },
              });
            });
          } else if (host === "wallets") {
            navigateWhenReady(() => {
              (navigationRef as any).navigate("Settings", {
                screen: "WalletManagement",
                params: createCashParam ? { createCash: true } : undefined,
              });
            });
          }
        } catch {
          // Ignore malformed deep link URL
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

        if (result.status === "invalid" || result.transactions.length === 0) return;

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

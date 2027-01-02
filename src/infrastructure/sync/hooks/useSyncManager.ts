import { useEffect, useCallback, useMemo, useState, useRef } from "react";
import { useDispatch } from "react-redux";
import { AppState, AppStateStatus } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import { AppDispatch } from "../../../app/store";
import { offlineFirstSync } from "../OfflineFirstSync";
import { syncService } from "../syncService";
import { syncWithFirebase } from "../store/syncSlice";

interface SyncState {
  isOnline: boolean;
  isSyncing: boolean;
  lastSyncTime: Date | null;
  syncError: string | null;
}

interface SyncNotification {
  type: "info" | "success" | "error";
  message: string;
}

const SYNC_DEBOUNCE_MS = 15_000;

export const useSyncManager = () => {
  const dispatch = useDispatch<AppDispatch>();
  const [syncState, setSyncState] = useState<SyncState>({
    isOnline: true,
    isSyncing: false,
    lastSyncTime: null,
    syncError: null,
  });

  // Track mutable flags in refs so callbacks stay referentially stable and
  // NetInfo / AppState listeners never tear down & re-subscribe mid-sync.
  const isSyncingRef = useRef(false);
  const isOnlineRef = useRef(true);
  const lastSyncAttemptRef = useRef(0);
  const lastAppStateRef = useRef<AppStateStatus>(AppState.currentState);

  // Notification callback (will be set by SyncProvider)
  const notificationCallbackRef = useRef<((notification: SyncNotification) => void) | null>(null);
  const setNotificationCallback = useCallback((callback: ((notification: SyncNotification) => void) | null) => {
    notificationCallbackRef.current = callback;
  }, []);

  // Unified sync function - smart sync that avoids redundant work when idle
  const performSync = useCallback(
    async (showFeedback: boolean = true, forceFullSync: boolean = false) => {
      if (isSyncingRef.current) return;

      // Debounce silent background triggers unless forced
      const now = Date.now();
      if (!forceFullSync && !showFeedback && now - lastSyncAttemptRef.current < SYNC_DEBOUNCE_MS) {
        return;
      }

      // Silent foreground/reconnect trigger with zero queued ops: avoid full
      // reconciliation + AsyncStorage scans when listeners are already armed.
      if (!forceFullSync && !showFeedback) {
        const pending = await offlineFirstSync.getPendingOperationsCount().catch(() => 0);
        if (pending === 0) {
          lastSyncAttemptRef.current = now;
          await syncService.initializeSync().catch(() => {});
          return;
        }
      }

      lastSyncAttemptRef.current = now;
      isSyncingRef.current = true;
      setSyncState((prev) => ({ ...prev, isSyncing: true, syncError: null }));

      if (showFeedback && notificationCallbackRef.current) {
        notificationCallbackRef.current({ type: "info", message: "Syncing data..." });
      }

      try {
        if (forceFullSync) {
          // Perform full bidirectional sync with Firebase database
          await dispatch(syncWithFirebase({ showToast: false, silent: false, automatic: false })).unwrap();
        } else {
          // Only process pending local operations (smart sync)
          await offlineFirstSync.forceSyncAll();
          // Ensure real-time listeners are armed (idempotent when already active)
          await syncService.initializeSync();
        }

        isSyncingRef.current = false;
        setSyncState((prev) => ({
          ...prev,
          isSyncing: false,
          lastSyncTime: new Date(),
          syncError: null,
        }));

        if (showFeedback && notificationCallbackRef.current) {
          notificationCallbackRef.current({ type: "success", message: "Data synced successfully" });
        }
      } catch (error) {
        isSyncingRef.current = false;
        const errorMessage = error && typeof error === "object" && "message" in error ? (error as Error).message : "Unknown sync error";
        setSyncState((prev) => ({
          ...prev,
          isSyncing: false,
          syncError: errorMessage,
        }));

        if (showFeedback && notificationCallbackRef.current) {
          const safeErrorMessage = errorMessage || "Unknown error";
          notificationCallbackRef.current({ type: "error", message: `Sync failed: ${safeErrorMessage}` });
        }
        console.error("Sync error:", error);
      }
    },
    [dispatch]
  );

  // Manual refresh trigger - smart sync by default
  const refresh = useCallback(() => {
    return performSync(true, false);
  }, [performSync]);

  // Full refresh trigger - for when user explicitly wants to sync everything
  const fullRefresh = useCallback(() => {
    return performSync(true, true);
  }, [performSync]);

  // Instant change check - manually check for remote changes immediately
  const checkForChanges = useCallback(async () => {
    if (isSyncingRef.current) return;

    try {
      isSyncingRef.current = true;
      setSyncState((prev) => ({ ...prev, isSyncing: true }));
      await syncService.checkForChanges();

      isSyncingRef.current = false;
      setSyncState((prev) => ({
        ...prev,
        isSyncing: false,
        lastSyncTime: new Date(),
        syncError: null,
      }));

      if (notificationCallbackRef.current) {
        notificationCallbackRef.current({ type: "success", message: "Change check completed" });
      }
    } catch (error) {
      isSyncingRef.current = false;
      const errorMessage = error && typeof error === "object" && "message" in error ? (error as Error).message : "Change check failed";

      setSyncState((prev) => ({
        ...prev,
        isSyncing: false,
        syncError: errorMessage,
      }));

      if (notificationCallbackRef.current) {
        notificationCallbackRef.current({ type: "error", message: `Change check failed: ${errorMessage}` });
      }
    }
  }, []);

  // Network state monitoring (subscribed once; never torn down on sync ticks)
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const wasOffline = !isOnlineRef.current;
      const isNowOnline = state.isConnected ?? false;

      if (isOnlineRef.current !== isNowOnline) {
        isOnlineRef.current = isNowOnline;
        setSyncState((prev) =>
          prev.isOnline === isNowOnline ? prev : { ...prev, isOnline: isNowOnline },
        );
      }

      // Auto-sync when coming back online
      if (wasOffline && isNowOnline) {
        void performSync(false, false);
      }
    });

    return unsubscribe;
  }, [performSync]);

  // App state monitoring (only react to real background -> active transitions)
  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      const prev = lastAppStateRef.current;
      lastAppStateRef.current = nextAppState;
      if (prev === "background" && nextAppState === "active" && isOnlineRef.current) {
        void performSync(false, false);
      }
    };

    const subscription = AppState.addEventListener("change", handleAppStateChange);

    return () => {
      subscription?.remove();
    };
  }, [performSync]);

  // Initial sync on mount - coalesces with bootstrap/AuthContext via automaticSyncOnOpen
  useEffect(() => {
    let cancelled = false;
    const initializeSync = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (cancelled || !isOnlineRef.current) return;

      try {
        const dbManager = require("../../database").DatabaseManager.getInstance();
        if (!dbManager.isReady()) {
          let retries = 0;
          while (!dbManager.isReady() && retries < 10 && !cancelled) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            retries++;
          }
          if (cancelled || !dbManager.isReady()) return;
        }
        await offlineFirstSync.automaticSyncOnOpen();
        if (!cancelled) {
          setSyncState((prev) => ({
            ...prev,
            isSyncing: false,
            lastSyncTime: new Date(),
            syncError: null,
          }));
        }
      } catch (error) {
        console.error("❌ Initial sync setup failed:", error);
      }
    };

    const timeoutId = setTimeout(initializeSync, 100);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, []);

  return useMemo(
    () => ({
      syncState,
      refresh,
      fullRefresh,
      checkForChanges,
      performSync,
      setNotificationCallback,
    }),
    [syncState, refresh, fullRefresh, checkForChanges, performSync, setNotificationCallback],
  );
};

export default useSyncManager;

// Redux slice for sync state management
import { createSlice, createAsyncThunk, PayloadAction } from "@reduxjs/toolkit";
import { SyncState } from "../../../shared/types";
import {
  offlineFirstSync,
  syncConflictsOnly as syncConflictsOnlyService,
} from "../OfflineFirstSync";
import { invalidateTransactions } from "../../../features/transactions/store/transactionsSlice";
import { fetchBudgets } from "../../../features/budgets/store/budgetsSlice";
import { fetchCategories } from "../../../features/categories/store/categoriesSlice";
import { fetchDebts } from "../../../features/debts/store/debtsSlice";
import { fetchSettings } from "../../../features/settings/store/settingsSlice";
import { walletService } from "../../../features/wallets/services/walletService";
import { ToastService } from "../../../shared/ui/ToastProvider";
import { syncService } from "../syncService";

// Initial state
const initialState: SyncState = {
  isOnline: true,
  lastSync: null,
  pendingOperations: 0,
  syncInProgress: false,
  error: null,
};

let lastSyncToastTimestamp = 0;

// Full bidirectional sync with Firebase database
export const syncWithFirebase = createAsyncThunk(
  "sync/syncWithFirebase",
  async (
    options:
      | { showToast?: boolean; silent?: boolean; automatic?: boolean }
      | undefined,
    { dispatch },
  ) => {
    try {
      const result = await offlineFirstSync.syncWithFirebase(true, {
        silent: options?.silent,
        automatic: options?.automatic,
      });

      // Refresh wallet cache and all Redux slices so UI updates immediately with restored cloud data
      walletService.clearCache();
      await walletService.getWallets({ includeArchived: true }).catch(() => {});
      dispatch(invalidateTransactions());
      await Promise.all([
        dispatch(fetchCategories({ force: true })),
        dispatch(fetchBudgets({ force: true })),
        dispatch(fetchDebts()),
        dispatch(fetchSettings({ force: true })),
      ]);

      const now = Date.now();
      dispatch(setLastSync(now));

      const pushErrors = Array.isArray(result?.push?.errors) ? result.push.errors : [];
      if (pushErrors.length > 0) {
        const errMsg = `Sync completed with errors: ${pushErrors[0]}`;
        dispatch(setSyncError(errMsg));
        if (options?.showToast && now - lastSyncToastTimestamp > 3000) {
          lastSyncToastTimestamp = now;
          ToastService.showError(errMsg);
        }
        throw new Error(errMsg);
      }

      if (options?.showToast && now - lastSyncToastTimestamp > 3000) {
        lastSyncToastTimestamp = now;
        const pulledCount = (result?.pull?.itemsCreated || 0) + (result?.pull?.itemsUpdated || 0);
        const pushedCount = result?.push?.totalUploaded || 0;
        if (pulledCount > 0 || pushedCount > 0) {
          ToastService.showSuccess(
            `Synced with cloud (${pulledCount} fetched, ${pushedCount} uploaded)`
          );
        } else {
          ToastService.showSuccess("Synced with Firebase database");
        }
      }

      return await offlineFirstSync.getSyncStatus();
    } catch (error: any) {
      console.error("❌ syncWithFirebase failed:", error);
      const now = Date.now();
      if (options?.showToast && now - lastSyncToastTimestamp > 3000) {
        lastSyncToastTimestamp = now;
        ToastService.showError(error?.message || "Sync with Firebase failed");
      }
      throw error;
    }
  }
);

// Async thunks for sync operations
export const initializeSync = createAsyncThunk("sync/initialize", async (_, { dispatch }) => {
  // Master startup behavior: light pending+listeners sync, escalating to
  // silent full restore only when ownership/restore state requires it
  // (first login, account switch, mismatch). Never a full-collection
  // re-read on ordinary open.
  const mode = await offlineFirstSync.automaticSyncOnOpen();
  if (mode === "full") {
    walletService.clearCache();
    await walletService.getWallets({ includeArchived: true }).catch(() => {});
    dispatch(invalidateTransactions());
    await Promise.all([
      dispatch(fetchCategories({ force: true })),
      dispatch(fetchBudgets({ force: true })),
      dispatch(fetchDebts()),
      dispatch(fetchSettings({ force: true })),
    ]);
    dispatch(setLastSync(Date.now()));
  }
  return await offlineFirstSync.getSyncStatus();
});

export const stopSync = createAsyncThunk("sync/stop", async () => {
  // Really stop the polling timers + queued work of the previous user
  syncService.stopSync();
  offlineFirstSync.cancelScheduledRetry();
  return await offlineFirstSync.getSyncStatus();
});

export const refreshSyncStatus = createAsyncThunk("sync/refreshStatus", async () => {
  return await offlineFirstSync.getSyncStatus();
});

export const forceSyncAll = createAsyncThunk("sync/forceSync", async (_, { dispatch }) => {
  return await dispatch(
    syncWithFirebase({ showToast: false, silent: true, automatic: true }),
  ).unwrap();
});

export const initialCloudRestore = createAsyncThunk("sync/initialCloudRestore", async (_, { dispatch }) => {
  return await dispatch(
    syncWithFirebase({ showToast: false, silent: true, automatic: true }),
  ).unwrap();
});

export const syncConflictsOnly = createAsyncThunk("sync/conflictsOnly", async () => {
  await syncConflictsOnlyService();
  return await offlineFirstSync.getSyncStatus();
});

// Sync slice
const syncSlice = createSlice({
  name: "sync",
  initialState,
  reducers: {
    // Update online status
    setOnlineStatus: (state, action: PayloadAction<boolean>) => {
      state.isOnline = action.payload;
      if (!action.payload) {
        state.error = "Device is offline";
      } else if (state.error === "Device is offline") {
        state.error = null;
      }
    },

    // Update last sync timestamp
    setLastSync: (state, action: PayloadAction<number>) => {
      state.lastSync = action.payload;
    },

    // Update pending operations count
    setPendingOperations: (state, action: PayloadAction<number>) => {
      state.pendingOperations = action.payload;
    },

    // Set sync in progress
    setSyncInProgress: (state, action: PayloadAction<boolean>) => {
      state.syncInProgress = action.payload;
    },

    // Set sync error
    setSyncError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },

    // Clear sync error
    clearSyncError: (state) => {
      state.error = null;
    },

    // Update full sync status
    updateSyncStatus: (
      state,
      action: PayloadAction<{
        isOnline: boolean;
        syncInProgress: boolean;
        pendingOperations: number;
      }>
    ) => {
      const { isOnline, syncInProgress, pendingOperations } = action.payload;
      state.isOnline = isOnline;
      state.syncInProgress = syncInProgress;
      state.pendingOperations = pendingOperations;
    },
  },
  extraReducers: (builder) => {
    // Sync With Firebase
    builder.addCase(syncWithFirebase.pending, (state) => {
      state.syncInProgress = true;
      state.error = null;
    });
    builder.addCase(syncWithFirebase.fulfilled, (state, action) => {
      const status = action.payload;
      state.syncInProgress = false;
      state.isOnline = status.isOnline;
      state.pendingOperations = status.pendingOperations;
      state.lastSync = Date.now();
      state.error = status.failedOperations > 0 ? `${status.failedOperations} operations failed` : null;
    });
    builder.addCase(syncWithFirebase.rejected, (state, action) => {
      state.syncInProgress = false;
      state.error = action.error.message || "Firebase sync failed";
    });

    // Initialize Sync
    builder.addCase(initializeSync.pending, (state) => {
      state.syncInProgress = true;
      state.error = null;
    });
    builder.addCase(initializeSync.fulfilled, (state, action) => {
      const status = action.payload;
      state.syncInProgress = status.isProcessing;
      state.isOnline = status.isOnline;
      state.pendingOperations = status.pendingOperations;
      state.lastSync = status.lastSyncAttempt || Date.now();
      state.error = status.failedOperations > 0 ? `${status.failedOperations} operations failed` : null;
    });
    builder.addCase(initializeSync.rejected, (state, action) => {
      state.syncInProgress = false;
      state.error = action.error.message || "Failed to initialize sync";
    });

    // Stop Sync
    builder.addCase(stopSync.fulfilled, (state, action) => {
      const status = action.payload;
      state.syncInProgress = status.isProcessing;
      state.pendingOperations = status.pendingOperations;
      state.isOnline = status.isOnline;
    });

    // Refresh Status
    builder.addCase(refreshSyncStatus.fulfilled, (state, action) => {
      const status = action.payload;
      state.isOnline = status.isOnline;
      state.syncInProgress = status.isProcessing;
      state.pendingOperations = status.pendingOperations;
      state.lastSync = status.lastSyncAttempt || state.lastSync;
      state.error = status.failedOperations > 0 ? `${status.failedOperations} operations failed` : null;
    });

    // Force Sync All
    builder.addCase(forceSyncAll.pending, (state) => {
      state.syncInProgress = true;
      state.error = null;
    });
    builder.addCase(forceSyncAll.fulfilled, (state, action) => {
      const status = action.payload;
      state.syncInProgress = false;
      state.isOnline = status.isOnline;
      state.pendingOperations = status.pendingOperations;
      state.lastSync = Date.now();
      state.error = status.failedOperations > 0 ? `${status.failedOperations} operations failed` : null;
    });
    builder.addCase(forceSyncAll.rejected, (state, action) => {
      state.syncInProgress = false;
      state.error = action.error.message || "Force sync failed";
    });

    // Conflicts-only sync
    builder.addCase(syncConflictsOnly.pending, (state) => {
      state.syncInProgress = true;
      state.error = null;
    });

    builder.addCase(syncConflictsOnly.fulfilled, (state, action) => {
      state.syncInProgress = false;
      state.lastSync = action.payload.lastSyncAttempt || Date.now();
      state.pendingOperations = action.payload.pendingOperations;
      state.error = null;
    });

    builder.addCase(syncConflictsOnly.rejected, (state, action) => {
      state.syncInProgress = false;
      state.error = action.error.message || "Conflicts sync failed";
    });
  },
});

export const {
  setOnlineStatus,
  setLastSync,
  setPendingOperations,
  setSyncInProgress,
  setSyncError,
  clearSyncError,
  updateSyncStatus,
} = syncSlice.actions;

export default syncSlice.reducer;

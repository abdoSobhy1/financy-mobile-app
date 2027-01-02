import { DatabaseManager } from "../database";
import { syncService } from "./syncService";
import { authService } from "../../features/auth/services/authService";
import { COLLECTIONS, CollectionName, FirestoreDocument } from "../../shared/types";
import NetInfo from "@react-native-community/netinfo";
import { addDeviceTracking } from "../device/deviceTracking";
import NotificationService from "../notifications/notificationService";
import { normalizeSyncTimestamp } from "../../shared/utils/syncTimestamp";
import {
  hasRestoredCloudData,
  markCloudDataRestored,
  invalidateCloudRestore,
  clearAllSyncMetadata,
  hasFutureSyncMarkers,
  clampFutureSyncMarkers,
} from "./cloudRestoreState";
import { applyRestoreBatches, RestoreWrite, RestoreWriter } from "./restoreBatches";
import { SmsSettingsRepository, validateSmsPreferences } from "../../features/sms/services/smsSettingsRepository";
import { cleanDebtData } from "../../shared/utils/validation";
import { debounce, SerialQueue } from "./syncGuards";

export type SyncDispatchListener = (
  tableName: string,
  recordId: string,
  batchRecordIds?: string[],
) => void;
let syncDispatchListener: SyncDispatchListener | null = null;

export function registerSyncDispatchListener(listener: SyncDispatchListener | null): void {
  syncDispatchListener = listener;
}

export interface FullSyncOptions {
  /** Automatic bootstrap/login sync must never post a system notification. */
  silent?: boolean;
  /** Automatic triggers for the same account/session coalesce instead of repeating a full sync. */
  automatic?: boolean;
}

export interface SyncLogEntry {
  log_id?: number;
  table_name: string;
  record_id: string;
  operation: "insert" | "update" | "delete";
  payload: string; // JSON string
  created_at: number;
  is_processed: boolean;
  retry_count: number;
  error_message?: string;
  owner_uid?: string | null;
}

class OfflineFirstSync {
  private db = DatabaseManager.getInstance();
  private isProcessing = false;
  private fullSyncPromise: Promise<{
    push: { totalUploaded: number; totalSkipped: number; errors: string[] };
    pull: { itemsCreated: number; itemsUpdated: number; errors: string[] };
  }> | null = null;
  private automaticSyncPromise: Promise<"light" | "full" | "skipped"> | null =
    null;
  private retryTimeout: ReturnType<typeof setTimeout> | null = null;
  private attemptSyncFailures = 0;
  private lastAutomaticFullSync: { key: string; at: number; failures: number } | null = null;
  private pendingSyncedDispatch = new Map<string, Set<string>>();
  private syncedDispatchTimer: ReturnType<typeof setTimeout> | null = null;
  private logOpQueue = new SerialQueue();
  private periodicSyncInterval: ReturnType<typeof setInterval> | null = null;
  private isInitialized = false;
  // Incremented on sign-out / account transition to cancel any in-flight restore or upload
  private syncCancelEpoch = 0;
  private lastFullSync: {
    key: string;
    finishedAt: number;
    result: {
      push: { totalUploaded: number; totalSkipped: number; errors: string[] };
      pull: { itemsCreated: number; itemsUpdated: number; errors: string[] };
    };
  } | null = null;

  // Mapping from database table names to Firestore collection names
  private readonly TABLE_TO_COLLECTION: Record<string, CollectionName> = {
    transactions: COLLECTIONS.TRANSACTIONS,
    categories: COLLECTIONS.CATEGORIES,
    budgets: COLLECTIONS.BUDGETS,
    debts: COLLECTIONS.DEBTS,
    debt_payments: COLLECTIONS.DEBT_PAYMENTS,
    settings: COLLECTIONS.SETTINGS,
    wallets: COLLECTIONS.WALLETS,
    sms_settings: COLLECTIONS.SMS_SETTINGS,
  };

  private async resolveSyncLogOwnerUid(): Promise<string> {
    try {
      const localOwner = await this.db.getLocalOwnerUid?.();
      if (localOwner) return localOwner;
    } catch {}
    try {
      const user = await authService.getCurrentAuthenticatedUser?.();
      if (user) {
        return user.isGuest || user.uid === "guest" ? "guest" : user.uid;
      }
    } catch {}
    return "guest";
  }

  private async assertPendingWipeCleared(): Promise<void> {
    if (await authService.hasPendingAuthWipe?.()) {
      try {
        await authService.completePendingAuthWipeIfNeeded?.();
      } catch (err: any) {
        throw new Error(
          `Local sign-out wipe failed and must finish before cloud sync can run: ${err?.message || "storage error"}`,
        );
      }
      if (await authService.hasPendingAuthWipe?.()) {
        throw new Error(
          "Pending local wipe is still incomplete; cloud sync is blocked until cleanup succeeds.",
        );
      }
    }
  }

  /** Synchronous owner guard for per-document hot loops (restore transaction
   * writes, push loops, outbox items) after the batch/phase entry already ran
   * the full async `assertActiveSyncOwner`. Zero AsyncStorage bridge reads. */
  private assertActiveSyncOwnerFast(
    expectedUserId: string,
    capturedAuthGen: number,
    capturedEpoch?: number,
  ): void {
    if (capturedEpoch !== undefined && this.syncCancelEpoch !== capturedEpoch) {
      throw new Error("Sync cancelled: invalidated by account transition");
    }
    if (authService.isAuthTransitionInProgress?.()) {
      throw new Error("Sync cancelled: authentication transition in progress");
    }
    if (authService.hasPendingAuthWipeSync?.() === true) {
      throw new Error("Sync blocked: pending local wipe must complete first");
    }
    const currentGen = authService.getAuthGeneration?.() ?? 0;
    if (currentGen !== capturedAuthGen) {
      throw new Error("Sync cancelled: account session changed mid-sync");
    }
    const actualUserId = authService.getCurrentFirebaseUidSync?.() ?? null;
    if (actualUserId && actualUserId !== expectedUserId) {
      throw new Error("Sync cancelled: active user changed mid-sync");
    }
  }

  private async assertActiveSyncOwner(
    expectedUserId: string,
    capturedAuthGen: number,
    capturedEpoch?: number,
  ): Promise<void> {
    if (capturedEpoch !== undefined && this.syncCancelEpoch !== capturedEpoch) {
      throw new Error("Sync cancelled: invalidated by account transition");
    }
    if (authService.isAuthTransitionInProgress?.()) {
      throw new Error("Sync cancelled: authentication transition in progress");
    }
    if (await authService.hasPendingAuthWipe?.()) {
      throw new Error("Sync blocked: pending local wipe must complete first");
    }
    const currentGen = authService.getAuthGeneration?.() ?? 0;
    if (currentGen !== capturedAuthGen) {
      throw new Error("Sync cancelled: account session changed mid-sync");
    }
    const actualUserId = await authService.requireUserIdAsync();
    if (actualUserId !== expectedUserId) {
      throw new Error("Sync cancelled: active user changed mid-sync");
    }
  }

  /**
   * Reconciles local SQLite ownership (`app_meta.owner_uid`), `sync_log` outbox rows,
   * and sync metadata markers against `userId`.
   * - If `owner_uid` mismatches `userId` (e.g. leftover guest data) or future-dated sync
   *   markers exist, invalidates owner flag + all sync markers + last-sync + verified flags,
   *   drops foreign/guest outbox rows (and resets DB on foreign owner), and forces a full
   *   cloud restore before any upload can run.
   * - If `owner_uid` is NULL (unstamped legacy DB or failed stamp) and local DB has
   *   unclaimed rows or outbox entries (and has NOT already been restored for `userId`),
   *   quarantines/wipes unstamped data so guest/legacy rows NEVER upload under whoever logs in.
   */
  public async reconcileLocalOwnerForUser(userId: string): Promise<{
    needsFullRestore: boolean;
    ownerMismatch: boolean;
    clearedFutureMarkers: boolean;
    quarantinedUnstamped: boolean;
  }> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();
    const localOwnerUid = (await this.db.getLocalOwnerUid?.()) ?? null;
    const ownerMismatch = Boolean(localOwnerUid && localOwnerUid !== userId);
    const futureMarkers = await hasFutureSyncMarkers();

    if (ownerMismatch) {
      await clearAllSyncMetadata();
      if (typeof this.db.resetDatabase === "function") {
        await this.db.resetDatabase();
      } else {
        await database
          .runAsync(`DELETE FROM sync_log WHERE owner_uid IS NULL OR owner_uid != ?`, [
            userId,
          ])
          .catch(() => {});
      }
      await this.db.setLocalOwnerUid?.(userId);
      return {
        needsFullRestore: true,
        ownerMismatch: true,
        clearedFutureMarkers: futureMarkers,
        quarantinedUnstamped: false,
      };
    }

    const restored = await hasRestoredCloudData(userId);

    // Unstamped legacy DB (owner_uid IS NULL): never claim or upload its rows under
    // whoever logs in next. Check ALL uploaded collections (wallets, categories, settings,
    // transactions, budgets, debts, debt_payments, sms_settings, sync_log) and FAIL CLOSED
    // if DB is not ready or any query fails. The restored flag is only AsyncStorage
    // metadata: it must NEVER bypass this check, because it can survive a DB
    // recreation / failed owner stamp while unstamped rows are present.
    if (!localOwnerUid) {
      if (typeof this.db.isReady === "function" && !this.db.isReady()) {
        throw new Error(
          "Local database is not ready for ownership check; refusing to stamp or sync.",
        );
      }

      let hasUnstampedData = false;
      if (typeof this.db.inspectUnstampedLocalData === "function") {
        const inspection = await this.db.inspectUnstampedLocalData();
        if (!inspection.ready) {
          throw new Error(
            `Ownership check failed closed (${inspection.error || "db_not_ready"}); refusing to stamp or sync.`,
          );
        }
        hasUnstampedData = inspection.hasData;
      } else {
        try {
          const [
            txRow,
            walletRow,
            catRow,
            budRow,
            debtRow,
            debtPayRow,
            smsRow,
            settingsRow,
            outboxRow,
          ] = await Promise.all([
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM transactions`),
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM wallets`),
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM categories`),
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM budgets`),
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM debts`),
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM debt_payments`),
            database.getFirstAsync<{ count: number }>(`SELECT COUNT(*) as count FROM sms_settings`),
            database.getFirstAsync<{ count: number }>(
              `SELECT COUNT(*) as count FROM settings
               WHERE id != 'default'
                  OR billing_period_start_day != 1
                  OR currency != 'USD'
                  OR theme != 'dark'
                  OR firebase_sync != 0
                  OR COALESCE(sync_updated_at, 0) > 0
                  OR sync_status = 'pending'`,
            ),
            database.getFirstAsync<{ count: number }>(
              `SELECT COUNT(*) as count FROM sync_log WHERE is_processed = 0 AND (owner_uid IS NULL OR owner_uid != ?)`,
              [userId],
            ),
          ]);
          hasUnstampedData =
            Number(txRow?.count || 0) > 0 ||
            Number(walletRow?.count || 0) > 0 ||
            Number(catRow?.count || 0) > 0 ||
            Number(budRow?.count || 0) > 0 ||
            Number(debtRow?.count || 0) > 0 ||
            Number(debtPayRow?.count || 0) > 0 ||
            Number(smsRow?.count || 0) > 0 ||
            Number(settingsRow?.count || 0) > 0 ||
            Number(outboxRow?.count || 0) > 0;
        } catch (inspectErr: any) {
          throw new Error(
            `Ownership check failed closed (${inspectErr?.message || String(inspectErr)}); refusing to stamp or sync.`,
          );
        }
      }

      if (hasUnstampedData) {
        await clearAllSyncMetadata();
        if (typeof this.db.resetDatabase === "function") {
          await this.db.resetDatabase();
        } else {
          await database
            .runAsync(`DELETE FROM sync_log WHERE owner_uid IS NULL OR owner_uid != ?`, [userId])
            .catch(() => {});
        }
        return {
          needsFullRestore: true,
          ownerMismatch: false,
          clearedFutureMarkers: futureMarkers,
          quarantinedUnstamped: true,
        };
      }
    }

    if (!localOwnerUid && restored) {
      // Empty unstamped DB (inspection above found no rows) that was already
      // restored for this account: repair the missing owner stamp instead of
      // leaving pushCollectionToCloud to silently skip every future push.
      await this.db.setLocalOwnerUid?.(userId);
    }

    // Even if app_meta.owner_uid matches, never allow guest, unstamped, or foreign
    // sync_log rows to upload to this userId. Check first so clean accounts incur zero SQLite writes.
    const foreignRow = await database
      .getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) as count FROM sync_log WHERE owner_uid IS NULL OR owner_uid != ?`,
        [userId],
      )
      .catch(() => null);
    if (foreignRow && Number(foreignRow.count) > 0) {
      await database
        .runAsync(
          `DELETE FROM sync_log WHERE owner_uid IS NULL OR owner_uid != ?`,
          [userId],
        )
        .catch(() => {});
    }

    if (futureMarkers) {
      // One future-dated doc must not force a full restore every open:
      // clamp markers to now; delta listeners re-deliver from there.
      await clampFutureSyncMarkers();
      return {
        needsFullRestore: !restored,
        ownerMismatch: false,
        clearedFutureMarkers: true,
        quarantinedUnstamped: false,
      };
    }

    return {
      needsFullRestore: !restored,
      ownerMismatch: false,
      clearedFutureMarkers: false,
      quarantinedUnstamped: false,
    };
  }

  /**
   * Writes a sync_log outbox entry and marks the entity row pending using the caller's
   * active SQLite transaction (so entity mutation + outbox write commit/rollback atomically).
   * Call `triggerBackgroundSync()` after COMMIT.
   */
  public async writeSyncLogInTransaction(
    database: any,
    tableName: string,
    recordId: string,
    operation: "insert" | "update" | "delete",
    data: any,
  ): Promise<void> {
    const enhancedData = await addDeviceTracking(data);
    const ownerUid = await this.resolveSyncLogOwnerUid();
    await database.runAsync(
      `INSERT INTO sync_log (table_name, record_id, operation, payload, created_at, is_processed, retry_count, owner_uid)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
      [
        tableName,
        recordId,
        operation,
        JSON.stringify(enhancedData),
        Date.now(),
        ownerUid,
      ],
    );

    if (operation !== "delete" && this.TABLE_TO_COLLECTION[tableName]) {
      await database.runAsync(
        `UPDATE ${tableName} SET sync_status = 'pending' WHERE id = ?`,
        [recordId],
      );
    }
  }

  /** Kicks off non-blocking background sync after an atomic local transaction commits. */
  public triggerBackgroundSync(): void {
    this.attemptSync();
  }

  /**
   * Log an operation for later sync - this never fails the main database operation
   * @param tableName - The table name
   * @param recordId - The record ID
   * @param operation - The operation type
   * @param data - The data
   * @param skipSyncLog - Whether to skip logging this operation (used when applying remote changes)
   */
  async logOperation(
    tableName: string,
    recordId: string,
    operation: "insert" | "update" | "delete",
    data: any,
    skipSyncLog: boolean = false,
  ): Promise<boolean> {
    // Don't log sync operations when applying remote changes to prevent loops
    if (skipSyncLog) {
      return true;
    }
    try {
      // Check if database is ready before proceeding
      if (!this.db.isReady()) {
        console.warn(`[Sync] logOperation dropped (${tableName}:${recordId}): database not ready`);
        return false;
      }

      const database = this.db.getDatabase();

      // Add device tracking to prevent sync loops
      const enhancedData = await addDeviceTracking(data);
      const ownerUid = await this.resolveSyncLogOwnerUid();

      const logEntry = {
        table_name: tableName,
        record_id: recordId,
        operation,
        payload: JSON.stringify(enhancedData),
        created_at: Date.now(),
        is_processed: 0,
        retry_count: 0,
        owner_uid: ownerUid,
      };

      // Outbox insert + pending flag commit together, serialized through
      // logOpQueue so concurrent local writes cannot collide on BEGIN IMMEDIATE.
      await this.logOpQueue.enqueue(async () => {
        await database.execAsync("BEGIN IMMEDIATE;");
        try {
          await database.runAsync(
            `INSERT INTO sync_log (table_name, record_id, operation, payload, created_at, is_processed, retry_count, owner_uid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              logEntry.table_name,
              logEntry.record_id,
              logEntry.operation,
              logEntry.payload,
              logEntry.created_at,
              logEntry.is_processed,
              logEntry.retry_count,
              logEntry.owner_uid,
            ],
          );
          if (operation !== "delete" && this.TABLE_TO_COLLECTION[tableName]) {
            await database.runAsync(
              `UPDATE ${tableName} SET sync_status = 'pending' WHERE id = ?`,
              [recordId],
            );
          }
          await database.execAsync("COMMIT;");
        } catch (txError) {
          await database.execAsync("ROLLBACK;").catch(() => {});
          throw txError;
        }
      });

      // Try to sync immediately if online (but don't block the operation)
      this.attemptSync();
      return true;
    } catch (error) {
      // Still never fail the main database operation, but surface the loss
      // instead of swallowing it silently.
      console.warn(`[Sync] logOperation failed (${tableName}:${recordId}):`, error);
      return false;
    }
  }

  /**
   * Attempt to sync all pending operations - runs in background
   */
  private attemptSync = async (): Promise<void> => {
    if (this.isProcessing || authService.isAuthTransitionInProgress?.()) {
      return;
    }

    try {
      const canSync = await authService.isCloudSyncAllowedAsync();
      if (!canSync) {
        return;
      }

      const netInfo = await NetInfo.fetch();
      if (!netInfo.isConnected) {
        return;
      }

      await this.processUnSyncedOperations();
      this.attemptSyncFailures = 0;
    } catch (error) {
      // Exponential backoff across consecutive failures (was a flat 5s
      // retry forever when restore kept failing, saturating the JS thread).
      this.attemptSyncFailures += 1;
      this.scheduleRetry(this.attemptSyncFailures);
    }
  };

  /**
   * Process all unsynced operations from the log
   */
  private async processUnSyncedOperations(
    afterRestore = false,
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
  ): Promise<void> {
    if (authService.isAuthTransitionInProgress?.()) {
      return;
    }
    await this.assertPendingWipeCleared();
    const mismatchErr = await authService.getCloudSyncMismatchError?.();
    if (mismatchErr) {
      throw new Error(mismatchErr);
    }

    const userId = expectedOwnerContext?.userId ?? (await authService.requireUserIdAsync());
    const capturedAuthGen =
      expectedOwnerContext?.authGen ?? (authService.getAuthGeneration?.() ?? 0);
    const capturedEpoch = expectedOwnerContext?.epoch ?? this.syncCancelEpoch;
    await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);

    if (!afterRestore) {
      if (this.fullSyncPromise) return;
      const reconciliation = await this.reconcileLocalOwnerForUser(userId);
      if (reconciliation.needsFullRestore || !(await hasRestoredCloudData(userId))) {
        await this.syncWithFirebase(true, { silent: true, automatic: true });
        return;
      }
    }
    if (this.isProcessing) {
      return;
    }

    this.isProcessing = true;

    try {
      await this.db.ensureInitialized();
      const database = this.db.getDatabase();

      // Get all unprocessed operations ordered by creation time
      const sql = `SELECT * FROM sync_log 
         WHERE is_processed = 0 
         ORDER BY created_at ASC 
         LIMIT 50`;

      const result = (await database.getAllAsync(sql)) as SyncLogEntry[];

      for (const logEntry of result) {
        this.assertActiveSyncOwnerFast(userId, capturedAuthGen, capturedEpoch);
        await this.processSingleOperation(logEntry, userId, capturedAuthGen, capturedEpoch);
      }

      // If we hit the 50-row batch limit, continue processing remaining queued operations
      if (result.length === 50) {
        const attemptedLogIds = new Set<number>(
          result.map((r) => r.log_id).filter((id): id is number => id !== undefined),
        );
        while (true) {
          await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);
          const nextBatch = ((await database.getAllAsync(sql)) as SyncLogEntry[]).filter(
            (entry) => entry.log_id === undefined || !attemptedLogIds.has(entry.log_id),
          );
          if (nextBatch.length === 0) break;
          for (const logEntry of nextBatch) {
            this.assertActiveSyncOwnerFast(userId, capturedAuthGen, capturedEpoch);
            if (logEntry.log_id !== undefined) attemptedLogIds.add(logEntry.log_id);
            await this.processSingleOperation(logEntry, userId, capturedAuthGen, capturedEpoch);
          }
          if (nextBatch.length < 50) break;
        }
      }

    } catch (error) {
      console.error("Error processing sync operations:", error);
      throw error;
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Process a single sync operation
   */
  private async processSingleOperation(
    logEntry: SyncLogEntry,
    expectedUserId?: string,
    capturedAuthGen?: number,
    capturedEpoch?: number,
  ): Promise<void> {
    try {
      // Never upload guest, unstamped (when expectedUserId is known and owner_uid is
      // explicitly null/empty on a DB with owner tracking), or foreign-account outbox rows.
      if (
        logEntry.owner_uid === "guest" ||
        (expectedUserId &&
          (logEntry.owner_uid === null ||
            logEntry.owner_uid === "" ||
            (typeof logEntry.owner_uid === "string" &&
              logEntry.owner_uid !== expectedUserId)))
      ) {
        console.warn(
          `[Sync] Blocking cross-account/unstamped outbox upload (${logEntry.table_name}:${logEntry.record_id}, owner=${String(logEntry.owner_uid)}, active=${expectedUserId || "unknown"})`,
        );
        if (logEntry.log_id !== undefined) {
          await this.markOperationAsProcessed(logEntry.log_id);
        }
        return;
      }

      if (expectedUserId && capturedAuthGen !== undefined) {
        this.assertActiveSyncOwnerFast(expectedUserId, capturedAuthGen, capturedEpoch);
      }

      let data = JSON.parse(logEntry.payload);
      const collectionName = this.TABLE_TO_COLLECTION[logEntry.table_name];

      if (!collectionName) {
        throw new Error(`Unknown table name: ${logEntry.table_name}`);
      }

      // A successful restore may have superseded an older queued payload.
      if (logEntry.operation !== "delete") {
        const row = await this.db.getDatabase().getFirstAsync<any>(
          `SELECT * FROM ${logEntry.table_name} WHERE id = ?`,
          [logEntry.record_id],
        );
        if (!row || row.sync_status === "synced") {
          await this.markOperationAsProcessed(logEntry.log_id!);
          return;
        }
        // Several edits can be queued for one row. Upload its current value so
        // marking it synced cannot cause later edits to be skipped accidentally.
        data = this.convertLocalToCloudFormat(logEntry.table_name, row);
      }

      // Re-check active owner & generation right before the cloud write.
      if (expectedUserId && capturedAuthGen !== undefined) {
        this.assertActiveSyncOwnerFast(expectedUserId, capturedAuthGen, capturedEpoch);
      }

      // Map operation names from database style to sync service style
      const syncOperation =
        logEntry.operation === "insert" ? "create" : logEntry.operation;

      // Use the existing sync service to perform the actual sync
      await syncService.syncLocalChanges(
        collectionName,
        syncOperation,
        logEntry.record_id,
        data,
        expectedUserId,
      );

      // Update the entity row's sync_status to 'synced' in SQLite ONLY if no
      // newer edit was queued while this network upload was in flight.
      await this.markRecordSynced(logEntry.table_name, logEntry.record_id, logEntry.log_id);

      // Mark as processed
      await this.markOperationAsProcessed(logEntry.log_id!);

      // Sync operation completed successfully
    } catch (error) {
      // Sync operation failed - marked for retry

      // Increment retry count and update error message
      await this.markOperationAsFailed(
        logEntry.log_id!,
        error instanceof Error ? error.message : "Unknown error",
      );
      // Keep the entry pending no matter how many retries: marking it
      // processed here destroyed delete tombstones (cloud copy resurrects
      // on restore) and silently abandoned unsynced writes. Backoff via
      // scheduleRetry bounds the retry rate instead.
      this.scheduleRetry(Math.min((logEntry.retry_count || 0) + 1, 4));
    }
  }

  /**
   * Update the entity row's sync_status column to 'synced' after a successful
   * Firebase push. tableName is validated against TABLE_TO_COLLECTION keys to
   * prevent SQL injection from an arbitrary string.
   */
  private async markRecordSynced(
    tableName: string,
    recordId: string,
    completedLogId?: number,
  ): Promise<void> {
    // Whitelist check — only interpolate known table names
    if (!this.TABLE_TO_COLLECTION[tableName]) {
      console.warn(
        `markRecordSynced: unknown table "${tableName}", skipping SQL update`,
      );
      return;
    }
    try {
      const database = this.db.getDatabase();
      if (completedLogId !== undefined) {
        // Prevent lost-update race: if the user edited this record while the
        // upload was in flight, a newer unprocessed sync_log entry exists;
        // keep sync_status = 'pending' so that edit is NOT skipped.
        const newerEdit = await database.getFirstAsync<{ log_id: number }>(
          `SELECT log_id FROM sync_log
           WHERE table_name = ? AND record_id = ? AND is_processed = 0 AND log_id > ?
           LIMIT 1`,
          [tableName, recordId, completedLogId],
        );
        if (newerEdit) {
          return;
        }
      }
      await database.runAsync(
        `UPDATE ${tableName} SET sync_status = 'synced' WHERE id = ?`,
        [recordId],
      );
    } catch (error) {
      // Non-fatal: the sync_log entry is already processed; log and continue
      console.warn(
        `⚠️ Could not update sync_status for ${tableName}:${recordId}:`,
        error,
      );
      return;
    }

    // Dispatch to Redux so in-memory state reflects the change immediately
    // without requiring a full data re-fetch from SQLite
    try {
      if (syncDispatchListener) {
        // Coalesce per table preserving EVERY synced recordId: a full push
        // marks thousands of records; dispatching per record re-rendered the
        // whole app thousands of times, while keeping only the last ID would
        // leave the rest stuck as 'pending' in Redux.
        let idSet = this.pendingSyncedDispatch.get(tableName);
        if (!idSet) {
          idSet = new Set<string>();
          this.pendingSyncedDispatch.set(tableName, idSet);
        }
        idSet.add(recordId);
        if (!this.syncedDispatchTimer) {
          this.syncedDispatchTimer = setTimeout(() => {
            this.syncedDispatchTimer = null;
            const pending = Array.from(this.pendingSyncedDispatch.entries());
            this.pendingSyncedDispatch.clear();
            for (const [t, ids] of pending) {
              const idList = Array.from(ids);
              if (idList.length === 0) continue;
              try {
                syncDispatchListener?.(t, idList[idList.length - 1], idList);
              } catch {}
            }
          }, 300);
          (this.syncedDispatchTimer as any)?.unref?.();
        }
      }
    } catch (dispatchError) {
      // Non-fatal: SQLite is already updated; Redux will catch up on next fetch
      console.warn(
        `⚠️ Redux dispatch for markSynced failed (${tableName}:${recordId}):`,
        dispatchError,
      );
    }
  }

  /**
   * Mark an operation as successfully processed
   */
  private async markOperationAsProcessed(logId: number): Promise<void> {
    const database = this.db.getDatabase();
    await database.runAsync(
      `UPDATE sync_log SET is_processed = 1 WHERE log_id = ?`,
      [logId],
    );
  }

  /**
   * Mark an operation as failed and increment retry count
   */
  private async markOperationAsFailed(
    logId: number,
    errorMessage: string,
  ): Promise<void> {
    const database = this.db.getDatabase();
    await database.runAsync(
      `UPDATE sync_log 
       SET retry_count = retry_count + 1, error_message = ? 
       WHERE log_id = ?`,
      [errorMessage, logId],
    );
  }

  /**
   * Cancel any in-flight restore/upload cycle and scheduled retry (called on sign-out / account transition)
   */
  public cancelActiveSync(): void {
    this.syncCancelEpoch += 1;
    this.lastFullSync = null;
    this.lastAutomaticFullSync = null;
    this.attemptSyncFailures = 0;
    this.pendingSyncedDispatch.clear();
    if (this.syncedDispatchTimer) {
      clearTimeout(this.syncedDispatchTimer);
      this.syncedDispatchTimer = null;
    }
    this.cancelScheduledRetry();
  }

  /**
   * Cancel any scheduled retry (called on sign-out so the old user's queue isn't pushed later)
   */
  public cancelScheduledRetry(): void {
    if (this.retryTimeout) {
      clearTimeout(this.retryTimeout);
      this.retryTimeout = null;
    }
  }

  /**
   * Schedule a retry after a delay
   */
  private scheduleRetry(retryCount: number = 0): void {
    if (this.retryTimeout) {
      clearTimeout(this.retryTimeout);
    }

    // Exponential backoff: 5s, 10s, 20s, 40s, 60s max
    const retryDelay = Math.min(5000 * Math.pow(2, retryCount), 60000);


    this.retryTimeout = setTimeout(() => {
      this.attemptSync();
    }, retryDelay);
    (this.retryTimeout as any)?.unref?.();
  }

  /**
   * Force sync all pending operations (called when coming online)
   */
  public async forceSyncAll(): Promise<void> {
    if (!(await authService.isCloudSyncAllowedAsync())) {
      return;
    }
    await this.processUnSyncedOperations();
  }

  /**
   * Alias for forceSyncAll
   */
  public async processUnSyncedOperationsOnly(): Promise<void> {
    return this.forceSyncAll();
  }

  /**
   * Get count of pending sync operations
   */
  public async getPendingOperationsCount(): Promise<number> {
    try {
      await this.db.ensureInitialized();
      const database = this.db.getDatabase();

      const result = (await database.getFirstAsync(
        `SELECT COUNT(*) as count FROM sync_log WHERE is_processed = 0`,
      )) as { count: number };

      return result?.count || 0;
    } catch (error) {
      console.error("Error getting pending operations count:", error);
      return 0;
    }
  }

  /**
   * Get sync status information
   */
  public async getSyncStatus(): Promise<{
    isOnline: boolean;
    pendingOperations: number;
    isProcessing: boolean;
    failedOperations: number;
    lastSyncAttempt: number | null;
  }> {
    try {
      await this.db.ensureInitialized();
      const database = this.db.getDatabase();
      const netInfo = await NetInfo.fetch();

      const pendingResult = (await database.getFirstAsync(
        `SELECT COUNT(*) as count FROM sync_log WHERE is_processed = 0`,
      )) as { count: number };

      const failedResult = (await database.getFirstAsync(
        `SELECT COUNT(*) as count FROM sync_log WHERE is_processed = 0 AND retry_count > 0`,
      )) as {
        count: number;
      };

      const lastAttemptResult = (await database.getFirstAsync(
        `SELECT MAX(created_at) as last_attempt FROM sync_log`,
      )) as {
        last_attempt: number | null;
      };

      return {
        isOnline: netInfo.isConnected || false,
        pendingOperations: pendingResult?.count || 0,
        isProcessing: this.isProcessing,
        failedOperations: failedResult?.count || 0,
        lastSyncAttempt: lastAttemptResult?.last_attempt || null,
      };
    } catch (error) {
      console.error("Error getting sync status:", error);
      return {
        isOnline: false,
        pendingOperations: 0,
        isProcessing: false,
        failedOperations: 0,
        lastSyncAttempt: null,
      };
    }
  }

  /**
   * Clean up old processed operations (housekeeping)
   */
  public async cleanupOldOperations(): Promise<void> {
    try {
      await this.db.ensureInitialized();
      const database = this.db.getDatabase();

      // Remove processed operations older than 7 days
      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

      const result = await database.runAsync(
        `DELETE FROM sync_log 
         WHERE is_processed = 1 AND created_at < ?`,
        [sevenDaysAgo],
      );

    } catch (error) {
      console.error("Error cleaning up old operations:", error);
    }
  }

  /**
   * Initialize Firebase real-time listeners for detecting remote changes
   */
  private async initializeFirebaseListeners(): Promise<void> {
    try {
      // Single automatic-open path (coalesces with AuthContext): light
      // pending+listeners when already restored for this owner, silent
      // full restore only when ownership/restore state requires it.
      // Marker listeners deliver remote changes; no extra delta query
      // round on ordinary open.
      await this.automaticSyncOnOpen();
    } catch (error) {
      console.error("❌ Failed to start Firebase listeners:", error);
      // Don't throw - app should still work without real-time sync
    }
  }


  /**
   * Initialize the sync service (call once at app startup)
   */
  public initialize(): () => void {
    if (this.isInitialized) {
      return () => {}; // Return empty cleanup function if already initialized
    }

    this.isInitialized = true;

    // Setup network listener
    const networkUnsubscribe = this.setupNetworkListener();

    // Initialize real-time Firebase listeners from syncService
    // This is crucial for detecting Firebase changes and triggering Redux updates
    // Run async without blocking initialization
    this.initializeFirebaseListeners().catch((error) => {
      console.error("Failed to initialize Firebase listeners:", error);
    });

    // Pending-driven maintenance: flush queued writes only if pending rows exist;
    // remote changes are delivered via real-time Firestore onSnapshot listeners (0 idle reads).
    this.periodicSyncInterval = setInterval(
      async () => {
        try {
          if (!(await authService.isCloudSyncAllowedAsync())) return;
          const pendingCount = await this.getPendingOperationsCount();
          if (pendingCount === 0) return;
          const netInfo = await NetInfo.fetch();
          if (netInfo.isConnected) {
            await this.forceSyncAll();
          }
        } catch (error) {
          console.error("Pending queue flush failed:", error);
        }
      },
      15 * 60 * 1000,
    );
    (this.periodicSyncInterval as any)?.unref?.();

    // Cleanup old processed sync_log operations periodically (every hour)
    const cleanupInterval = setInterval(
      () => {
        this.cleanupOldOperations().catch((error) => {
          console.error("Cleanup failed:", error);
        });
      },
      60 * 60 * 1000,
    );
    (cleanupInterval as any)?.unref?.();

    // Return cleanup function
    return () => {
      this.isInitialized = false;
      networkUnsubscribe();

      // Stop Firebase listeners
      syncService.stopSync();

      if (this.periodicSyncInterval) {
        clearInterval(this.periodicSyncInterval);
        this.periodicSyncInterval = null;
      }
      if (cleanupInterval) {
        clearInterval(cleanupInterval);
      }
      if (this.retryTimeout) {
        clearTimeout(this.retryTimeout);
        this.retryTimeout = null;
      }
    };
  }

  /**
   * Setup network listener to auto-sync when coming online
   */
  public setupNetworkListener(): () => void {
    // Debounce flapping connectivity and run push then pull sequentially
    // so they cannot race each other on every reconnect event.
    const onNetworkRestored = debounce(() => {
      void (async () => {
        if (!(await authService.isCloudSyncAllowedAsync())) return;
        try {
          await this.forceSyncAll();
        } catch (error) {
          console.error("Auto-sync on network restore failed:", error);
        }
        try {
          await syncService.performDeltaSync();
        } catch (error) {
          console.error("Delta sync on network restore failed:", error);
        }
      })();
    }, 1500);
    const unsubscribe = NetInfo.addEventListener((state) => {
      if (state.isConnected) {
        onNetworkRestored();
      }
    });
    return unsubscribe;
  }

  /**
   * Normalize any timestamp value (number, numeric string, ISO string, or Firestore Timestamp) to epoch ms
   */
  private parseTimestampMs(val: any): number {
    return normalizeSyncTimestamp(val);
  }

  /**
   * Automatic sync on app open / restored session — master behavior,
   * adapted to branch ownership security.
   *
   * Master never ran a full sync on ordinary open: AuthContext dispatched
   * initializeSync (conflicts/pending only), useSyncManager flushed pending
   * ops and started marker-based onSnapshot listeners, and full sync ran
   * only on explicit sign-in or manual settings sync. That keeps ordinary
   * opens at ~0 full-collection reads instead of re-reading every document
   * twice (restore + push comparison) plus all AI chat/memory docs.
   *
   * Here the light path is taken only when local ownership reconciles
   * cleanly for this account AND a cloud restore already completed for it.
   * First login, account switch, owner mismatch, unstamped/quarantined
   * data, future markers, or a missing restore escalate to the silent
   * automatic full sync, so guest->account self-heal is unchanged.
   * Concurrent automatic triggers (bootstrap + AuthContext) coalesce.
   */
  public automaticSyncOnOpen(): Promise<"light" | "full" | "skipped"> {
    if (this.automaticSyncPromise) return this.automaticSyncPromise;
    this.automaticSyncPromise = (async () => {
      try {
        if (authService.isAuthTransitionInProgress?.()) return "skipped";
        await this.assertPendingWipeCleared();
        const mismatchErr = await authService.getCloudSyncMismatchError?.();
        if (mismatchErr) {
          console.error("❌ Sync session mismatch:", mismatchErr);
          return "skipped";
        }
        if (!(await authService.isCloudSyncAllowedAsync())) return "skipped";
        const netInfo = await NetInfo.fetch();
        if (!netInfo.isConnected) return "skipped";

        const capturedAuthGen = authService.getAuthGeneration?.() ?? 0;
        const capturedEpoch = this.syncCancelEpoch;
        const userId = await authService.requireUserIdAsync();
        const ownerCtx = {
          userId,
          authGen: capturedAuthGen,
          epoch: capturedEpoch,
        };
        const reconciliation = await this.reconcileLocalOwnerForUser(userId);
        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);

        if (
          reconciliation.needsFullRestore ||
          !(await hasRestoredCloudData(userId))
        ) {
          await this.syncWithFirebase(true, {
            silent: true,
            automatic: true,
          });
          return "full";
        }

        // Light open (master): flush pending outbox only, then marker-based
        // listeners deliver remote changes since the per-collection marker.
        // No full-collection restore/push comparison, no AI cloud sync.
        await this.processUnSyncedOperations(false, ownerCtx);
        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);
        await syncService.initializeSync(reconciliation.clearedFutureMarkers);
        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);
        return "light";
      } finally {
        this.automaticSyncPromise = null;
      }
    })();
    return this.automaticSyncPromise;
  }

  /**
   * Complete bidirectional sync with Firebase database:
   * 1. Validates auth & internet connection
   * 2. Restores cloud data down to local SQLite
   * 3. Flushes pending local sync operations after successful restore
   * 5. Pushes local data (categories, settings, wallets, budgets, transactions, debts, debt_payments) to cloud
   * 6. Records the sync cursor separately from settings edits and starts polling
   */
  public async syncWithFirebase(
    forceFullPush: boolean = true,
    options: FullSyncOptions = {},
  ): Promise<{
    push: { totalUploaded: number; totalSkipped: number; errors: string[] };
    pull: { itemsCreated: number; itemsUpdated: number; errors: string[] };
  }> {
    if (this.fullSyncPromise) {
      return await this.fullSyncPromise;
    }

    let cooldownShortCircuited = false;
    this.fullSyncPromise = (async () => {
      try {
        if (authService.isAuthTransitionInProgress?.()) {
          throw new Error(
            "Authentication transition is still finishing. Please wait a moment and try again.",
          );
        }

        // Never sync over an unfinished/failed sign-out wipe: retry wipe first and surface error if it still fails.
        await this.assertPendingWipeCleared();

        const mismatchErr = await authService.getCloudSyncMismatchError?.();
        if (mismatchErr) {
          throw new Error(mismatchErr);
        }

        await this.db.ensureInitialized();

        const canSync = await authService.isCloudSyncAllowedAsync();
        if (!canSync) {
          return {
            push: { totalUploaded: 0, totalSkipped: 0, errors: [] },
            pull: { itemsCreated: 0, itemsUpdated: 0, errors: [] },
          };
        }

        const netInfo = await NetInfo.fetch();
        if (!netInfo.isConnected) {
          throw new Error("No internet connection");
        }

        const capturedAuthGen = authService.getAuthGeneration?.() ?? 0;
        const capturedEpoch = this.syncCancelEpoch;
        const userId = await authService.requireUserIdAsync();
        const ownerCtx = { userId, authGen: capturedAuthGen, epoch: capturedEpoch };

        // Bootstrap, AuthContext, the auth listener, and the sign-in screen can
        // all fire for one app open/login. Concurrent calls already share
        // fullSyncPromise; sequential automatic calls for the same account and
        // auth generation within 30s reuse the completed full sync instead of
        // restoring/pushing everything again. Manual sync always runs fresh.
        const fullSyncKey = `${userId}:${capturedAuthGen}:${capturedEpoch}`;
        const reconciliation = await this.reconcileLocalOwnerForUser(userId);
        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);
        if (
          options.automatic &&
          !reconciliation.needsFullRestore &&
          (await hasRestoredCloudData(userId)) &&
          this.lastFullSync?.key === fullSyncKey &&
          Date.now() - this.lastFullSync.finishedAt < 30_000
        ) {
          return this.lastFullSync.result;
        }
        // Automatic full-sync cooldown: even when a full restore is needed,
        // do not re-run it on every trigger. Manual sync always runs.
        if (options.automatic) {
          const last = this.lastAutomaticFullSync;
          const backoff = Math.min(30_000 * Math.pow(2, last?.failures ?? 0), 600_000);
          if (last && last.key === fullSyncKey && Date.now() - last.at < backoff) {
            cooldownShortCircuited = true;
            return {
              push: { totalUploaded: 0, totalSkipped: 0, errors: [] },
              pull: { itemsCreated: 0, itemsUpdated: 0, errors: [] },
            };
          }
          this.lastAutomaticFullSync = {
            key: fullSyncKey,
            at: Date.now(),
            failures: last?.key === fullSyncKey ? last.failures : 0,
          };
        }
        // Clear stale/future sync markers + verified flags before restore,
        // but KEEP the owner/restored flag until restore succeeds: clearing
        // it first meant one failed restore turned every later trigger
        // (every save, every foreground) into another full sync.
        await clearAllSyncMetadata(true);

        // Restore must succeed before any queued writes can reach cloud.
        const pullResult = await this.performComprehensiveCloudRestore(ownerCtx, {
          silent: options.silent,
        });
        if (pullResult.errors.length > 0) {
          throw new Error(`Cloud restore failed: ${pullResult.errors.join("; ")}`);
        }
        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);
        await this.db.setLocalOwnerUid?.(userId);
        await markCloudDataRestored(userId);
        await this.processUnSyncedOperations(true, ownerCtx);

        // Recalculate category entry counts after cloud restore
        try {
          await this.db.recalculateEntryCounts();
        } catch (recalcErr) {
          console.warn("Could not recalculate entry counts after restore:", recalcErr);
        }

        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);

        // 5. Push local data to cloud (categories, settings, wallets, budgets, transactions, debts, debt_payments)
        let pushResult = {
          totalUploaded: 0,
          totalSkipped: 0,
          collections: {},
          errors: [] as string[],
        };
        try {
          pushResult = await this.pushAllDataToCloud(forceFullPush, ownerCtx, {
            silent: options.silent,
          });
        } catch (pushErr: any) {
          console.warn("⚠️ Push to cloud encountered an issue:", pushErr);
          pushResult.errors.push(pushErr?.message || String(pushErr));
        }

        // 6. Sync AI memories & AI chat sessions bidirectionally so they survive clean installs
        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);
        try {
          const { syncAiStateWithCloud } = require("../../features/analysis/services/aiCloudSyncService");
          const aiRes = await syncAiStateWithCloud({ expectedUserId: userId, authGen: capturedAuthGen });
          if (aiRes && Array.isArray(aiRes.errors) && aiRes.errors.length > 0) {
            pushResult.errors.push(...aiRes.errors);
          }
        } catch (aiSyncErr: any) {
          console.warn("Could not sync AI memories/chats with cloud:", aiSyncErr);
          if (aiSyncErr?.message) {
            pushResult.errors.push(`AI sync: ${aiSyncErr.message}`);
          }
        }

        await this.assertActiveSyncOwner(userId, capturedAuthGen, capturedEpoch);

        // Sync progress is metadata, not an edit to the user's preferences.
        // Re-arm real-time listeners cleanly after every full sync.
        try {
          const { SettingsRepository } = require("../../features/settings/repositories/settingsRepository");
          const settingsRepo = new SettingsRepository();
          const now = Date.now();
          await settingsRepo.setLastSyncAttempt(now);
        } catch (e) {
          console.warn("Could not update lastSyncAttempt metadata:", e);
        }
        await syncService.initializeSync(true);

        const fullResult = {
          push: {
            totalUploaded: pushResult.totalUploaded,
            totalSkipped: pushResult.totalSkipped,
            errors: pushResult.errors,
          },
          pull: pullResult,
        };
        this.lastFullSync = {
          key: fullSyncKey,
          finishedAt: Date.now(),
          result: fullResult,
        };
        return fullResult;
      } finally {
        this.fullSyncPromise = null;
      }
    })();

    try {
      const result = await this.fullSyncPromise;
      if (this.lastAutomaticFullSync && !cooldownShortCircuited) {
        this.lastAutomaticFullSync.failures = 0;
      }
      return result;
    } catch (e) {
      if (this.lastAutomaticFullSync) this.lastAutomaticFullSync.failures += 1;
      throw e;
    }
  }

  /**
   * Sync only conflicts and pending operations (no full data pull)
   */
  async syncConflictsOnly(): Promise<void> {
    try {

      // Guests have a Firebase anonymous identity for hosted AI, but their data stays local.
      const canSync = await authService.isCloudSyncAllowedAsync();
      if (!canSync) {
        return;
      }

      // Check network connectivity
      const netInfo = await NetInfo.fetch();
      if (!netInfo.isConnected) {
        return;
      }

      // Sync pending operations first
      await this.processUnSyncedOperations();

      // Sync conflicts in Firebase
      await syncService.syncConflictsOnly();

    } catch (error) {
      console.error("❌ Conflicts-only sync failed:", error);
      throw error;
    }
  }

  /**
   * Internal multi-phase restore helper executed in dependency order:
   * Phase 1: Independent collections (categories, settings, wallets)
   * Phase 2: Dependent collections (budgets, transactions, debts, debt_payments)
   * Phase 3: Retry failed inserts (foreign key constraints)
   * Followed by debt balance reconciliation.
   */
  private async executePhasedCloudRestore(
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
  ): Promise<{
    itemsUpdated: number;
    itemsCreated: number;
    errors: string[];
  }> {
    const ownerCtx = expectedOwnerContext ?? {
      userId: await authService.requireUserIdAsync(),
      authGen: authService.getAuthGeneration?.() ?? 0,
      epoch: this.syncCancelEpoch,
    };
    const epoch = ownerCtx.epoch ?? this.syncCancelEpoch;
    await this.assertActiveSyncOwner(ownerCtx.userId, ownerCtx.authGen, epoch);

    // Clear any existing failed inserts from previous attempts
    syncService.clearFailedInserts();

    const result = {
      itemsUpdated: 0,
      itemsCreated: 0,
      errors: [] as string[],
    };

    const independentCollections = ["categories", "settings", "wallets", "sms_settings"];
    const dependentCollections = [
      "budgets",
      "transactions",
      "debts",
      "debt_payments",
    ];

    for (const tableName of independentCollections) {
      await this.assertActiveSyncOwner(ownerCtx.userId, ownerCtx.authGen, epoch);
      const collectionName = this.TABLE_TO_COLLECTION[tableName];
      if (collectionName) {
        try {
          const stats = await this.syncCollectionWithIdComparison(
            collectionName,
            tableName,
            { userId: ownerCtx.userId, authGen: ownerCtx.authGen, epoch },
          );
          result.itemsUpdated += stats.updated;
          result.itemsCreated += stats.created;
        } catch (error) {
          const errorMsg = `Failed to sync ${tableName}: ${error instanceof Error ? error.message : error}`;
          result.errors.push(errorMsg);
          console.error(`❌ ${errorMsg}`);
          // Stop before dependent records can be restored with missing links.
          return result;
        }
      }
    }

    for (const tableName of dependentCollections) {
      await this.assertActiveSyncOwner(ownerCtx.userId, ownerCtx.authGen, epoch);
      const collectionName = this.TABLE_TO_COLLECTION[tableName];
      if (collectionName) {
        try {
          const stats = await this.syncCollectionWithIdComparison(
            collectionName,
            tableName,
            { userId: ownerCtx.userId, authGen: ownerCtx.authGen, epoch },
          );
          result.itemsUpdated += stats.updated;
          result.itemsCreated += stats.created;
        } catch (error) {
          const errorMsg = `Failed to sync ${tableName}: ${error instanceof Error ? error.message : error}`;
          result.errors.push(errorMsg);
          console.error(`❌ ${errorMsg}`);
          return result;
        }
      }
    }

    // Phase 3: Retry failed inserts (foreign key constraints)
    await this.assertActiveSyncOwner(ownerCtx.userId, ownerCtx.authGen, epoch);
    const retryCount = await this.retryFailedInserts({
      userId: ownerCtx.userId,
      authGen: ownerCtx.authGen,
      epoch,
    });
    if (retryCount > 0) {
      result.itemsCreated += retryCount;
    }

    await this.assertActiveSyncOwner(ownerCtx.userId, ownerCtx.authGen, epoch);
    try {
      const { DebtRepository } = require("../../features/debts/repositories/debtsRepository");
      await new DebtRepository().reconcileDebtBalances(undefined, { skipSync: true });
    } catch (recalcErr) {
      console.warn("Could not reconcile debt balances after cloud restore:", recalcErr);
    }

    return result;
  }

  /**
   * Initial cloud pull - downloads all user data from Firebase on fresh install
   */
  async performInitialCloudPull(): Promise<boolean> {
    try {

      const canSync = await authService.isCloudSyncAllowedAsync();
      if (!canSync) {
        return false;
      }

      // Check if we have any local data (indicates not a fresh install)
      const hasLocalData = await this.checkForLocalData();
      if (hasLocalData) {
        await this.syncConflictsOnly();
        return true; // Return true to indicate sync was performed
      }

      // Check network connectivity
      const netInfo = await NetInfo.fetch();
      if (!netInfo.isConnected) {
        return false;
      }

      const result = await this.executePhasedCloudRestore();
      const totalPulled = result.itemsCreated + result.itemsUpdated;

      return totalPulled > 0;
    } catch (error) {
      console.error("❌ Initial cloud pull failed:", error);
      return false;
    }
  }

  /**
   * Comprehensive cloud data restore - pulls all cloud data and compares by ID to avoid duplicates
   * This is used by the "Restore Cloud Data" button to sync all data regardless of local data state
   */
  async performComprehensiveCloudRestore(
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
    options: { silent?: boolean } = {},
  ): Promise<{
    itemsUpdated: number;
    itemsCreated: number;
    errors: string[];
  }> {
    if (!(await authService.isCloudSyncAllowedAsync())) {
      return { itemsUpdated: 0, itemsCreated: 0, errors: [] };
    }

    const ownerCtx = expectedOwnerContext ?? {
      userId: await authService.requireUserIdAsync(),
      authGen: authService.getAuthGeneration?.() ?? 0,
      epoch: this.syncCancelEpoch,
    };
    const epoch = ownerCtx.epoch ?? this.syncCancelEpoch;
    await this.assertActiveSyncOwner(ownerCtx.userId, ownerCtx.authGen, epoch);

    const notificationService = NotificationService.getInstance();
    let notificationId: string | null = null;

    try {

      // System notification only for explicit/manual sync. Automatic
      // bootstrap/login sync is silent (in-app state/toast still update).
      if (!options.silent) {
        notificationId = await notificationService.showSyncNotification(
          "Restoring data from cloud...",
        );
      }

      // Check network connectivity
      const netInfo = await NetInfo.fetch();
      if (!netInfo.isConnected) {
        throw new Error("No internet connection");
      }

      const result = await this.executePhasedCloudRestore({
        userId: ownerCtx.userId,
        authGen: ownerCtx.authGen,
        epoch,
      });


      // Dismiss sync notification
      if (notificationId) {
        await notificationService.dismissSyncNotification(notificationId);
      }

      return result;
    } catch (error) {
      console.error("❌ Comprehensive cloud restore failed:", error);

      // Dismiss sync notification on error
      if (notificationId) {
        await notificationService.dismissSyncNotification(notificationId);
      }

      throw error;
    }
  }

  /**
   * Sync a collection by comparing cloud data with local data by ID.
   * Re-verifies active UID, auth generation, and cancel epoch before & after cloud fetch,
   * before applying any local SQLite writes, and before every remote delete.
   */
  private async syncCollectionWithIdComparison(
    collectionName: CollectionName,
    tableName: string,
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
  ): Promise<{ created: number; updated: number }> {

    const canSync = await authService.isCloudSyncAllowedAsync();
    if (!canSync) {
      return { created: 0, updated: 0 };
    }

    const expectedUserId =
      expectedOwnerContext?.userId ?? (await authService.requireUserIdAsync());
    const capturedAuthGen =
      expectedOwnerContext?.authGen ?? (authService.getAuthGeneration?.() ?? 0);
    const capturedEpoch = expectedOwnerContext?.epoch ?? this.syncCancelEpoch;
    await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);

    const result = { created: 0, updated: 0 };

    try {
      // Get all cloud documents (guarded by expectedUserId)
      const cloudDocuments =
        await syncService.getAllDocumentsFromCollection(collectionName, expectedUserId);

      // Abort immediately if account switched or sync was cancelled while waiting on Firestore
      await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);

      if (cloudDocuments.length === 0) {
        return result;
      }

      // Get all local documents and any pending deletes in sync_log so hard-deleted items are never resurrected
      const localDocuments = await this.getLocalDocumentsByTable(tableName, true);
      const localById = new Map(localDocuments.map((doc) => [doc.id, doc]));

      await this.db.ensureInitialized();
      const database = this.db.getDatabase();
      const pendingDeleteRows = await database.getAllAsync<{ record_id: string }>(
        `SELECT record_id FROM sync_log WHERE table_name = ? AND operation = 'delete' AND is_processed = 0`,
        [tableName],
      );
      const pendingDeleteIds = new Set(pendingDeleteRows.map((r) => r.record_id));
      const pendingWriteRows = await database.getAllAsync<{ record_id: string; max_created_at: number }>(
        `SELECT record_id, MAX(created_at) as max_created_at FROM sync_log WHERE table_name = ? AND operation IN ('insert', 'update') AND is_processed = 0 GROUP BY record_id`,
        [tableName],
      );
      const pendingWriteTimeById = new Map(
        pendingWriteRows.map((r) => [r.record_id, Number(r.max_created_at) || 0]),
      );
      const localWrites: RestoreWrite[] = [];
      const remoteDeletes: Array<() => Promise<void>> = [];


      // Process each cloud document
      for (const cloudDoc of cloudDocuments) {
        try {
          if (!cloudDoc?.id) {
            console.warn(`⚠️ Skipping invalid ${tableName} document (no ID)`);
            continue;
          }
          const docData = cloudDoc.data || cloudDoc;
          const isDeleted =
            cloudDoc.deleted === true ||
            cloudDoc.deleted === 1 ||
            docData?.deleted === true ||
            docData?.deleted === 1;

          // Special handling for deleted cloud documents: hard-delete from local DB and remove from Firebase
          // EXCEPT deleted secret wallets, which MUST stay as soft-deleted local & cloud tombstones
          // so their historical transactions never leak as public on clean installs / other devices.
          if (isDeleted) {
            const isDeletedSecretWallet =
              tableName === "wallets" &&
              Boolean(
                cloudDoc.isSecret ||
                  cloudDoc.is_secret ||
                  docData?.isSecret ||
                  docData?.is_secret ||
                  String(docData?.type || cloudDoc.type || "").toLowerCase() === "secret",
              );
            if (isDeletedSecretWallet) {
              localWrites.push((writer) =>
                this.insertCloudDocumentToLocal(
                  tableName,
                  { ...cloudDoc, deleted: true, isSecret: true },
                  writer,
                ),
              );
              result.updated++;
              continue;
            }
            const localDoc = localById.get(cloudDoc.id);
            if (localDoc) {
              localWrites.push(async (writer) => {
                await writer.runAsync(`DELETE FROM ${tableName} WHERE id = ?`, [cloudDoc.id]);
              });
              result.updated++;
            }
            remoteDeletes.push(async () => {
              await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
              try {
                await syncService.syncLocalChanges(
                  collectionName,
                  "delete",
                  cloudDoc.id,
                  undefined,
                  expectedUserId,
                );
              } catch (delErr: any) {
                if (/cancelled|blocked|changed|transition/i.test(String(delErr?.message || ""))) {
                  throw delErr;
                }
                // Keep the tombstone in cloud so a later restore can retry.
              }
            });
            continue;
          }

          // If this item was hard-deleted locally and is waiting in sync_log, delete it from Firebase instead of re-inserting
          if (pendingDeleteIds.has(cloudDoc.id)) {
            remoteDeletes.push(async () => {
              await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
              try {
                await syncService.syncLocalChanges(
                  collectionName,
                  "delete",
                  cloudDoc.id,
                  undefined,
                  expectedUserId,
                );
                await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
                await database.runAsync(
                  `UPDATE sync_log SET is_processed = 1 WHERE table_name = ? AND record_id = ? AND operation = 'delete'`,
                  [tableName, cloudDoc.id],
                );
              } catch (delErr: any) {
                if (/cancelled|blocked|changed|transition/i.test(String(delErr?.message || ""))) {
                  throw delErr;
                }
                console.warn(`Could not delete ${tableName}:${cloudDoc.id} from Firebase:`, delErr);
              }
            });
            continue;
          }

          const localDoc = localById.get(cloudDoc.id);
          const cloudUpdatedAt = this.parseTimestampMs(
            cloudDoc.updatedAt ??
              docData?.updatedAt ??
              cloudDoc.sync_updated_at ??
              docData?.sync_updated_at,
          );

          if (!localDoc) {
            // Document doesn't exist locally - create it
            localWrites.push((writer) => this.insertCloudDocumentToLocal(tableName, cloudDoc, writer));
            result.created++;
          } else {
            // If locally deleted, do not resurrect from cloud — delete from Firebase instead
            if (
              (localDoc as any).deleted === 1 ||
              (localDoc as any).deleted === true
            ) {
              remoteDeletes.push(async () => {
                await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
                try {
                  await syncService.syncLocalChanges(
                    collectionName,
                    "delete",
                    cloudDoc.id,
                    undefined,
                    expectedUserId,
                  );
                  await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
                  await this.markRecordSynced(tableName, cloudDoc.id);
                } catch (delErr: any) {
                  if (/cancelled|blocked|changed|transition/i.test(String(delErr?.message || ""))) {
                    throw delErr;
                  }
                  console.warn(
                    `Could not delete ${tableName}:${cloudDoc.id} from Firebase:`,
                    delErr,
                  );
                }
              });
              continue;
            }

            // Document exists locally - check if cloud version is newer
            const pendingWriteTime = pendingWriteTimeById.get(cloudDoc.id) || 0;
            const localUpdatedAt = Math.max(
              this.parseTimestampMs(
                (localDoc as any).sync_updated_at ?? (localDoc as any).updated_at,
              ),
              pendingWriteTime,
            );

            // Special rule for settings: if local is an untouched default placeholder, cloud settings ALWAYS win
            const isSettingsTable = tableName === "settings";
            const localIsUntouchedDefault =
              isSettingsTable &&
              pendingWriteTime === 0 &&
              (!(localDoc as any).sync_updated_at ||
                (localDoc as any).sync_updated_at === 0 ||
                (localDoc as any).sync_status === "synced");

            if (cloudUpdatedAt > localUpdatedAt || localUpdatedAt === 0 || localIsUntouchedDefault) {
              localWrites.push((writer) => this.updateLocalDocumentFromCloud(tableName, cloudDoc, writer));
              result.updated++;
            } else {
              if (pendingWriteTime > 0 && (localDoc as any).sync_status === "synced") {
                localWrites.push(async (writer) => {
                  await writer.runAsync(
                    `UPDATE ${tableName} SET sync_status = 'pending', sync_updated_at = ? WHERE id = ?`,
                    [localUpdatedAt, cloudDoc.id],
                  );
                });
              }
            }
          }
        } catch (error) {
          console.error(
            `❌ Failed to process ${tableName}:${cloudDoc.id}:`,
            error,
          );
          throw error;
        }
      }

      // Final owner & cancel-epoch check immediately before mutating local SQLite or issuing remote deletes!
      await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
      const guardedWrites: RestoreWrite[] = localWrites.map((writeFn) => async (writer) => {
        // Synchronous hot-path guard inside the SQLite transaction: avoids
        // thousands of AsyncStorage reads while holding the DB write lock.
        this.assertActiveSyncOwnerFast(expectedUserId, capturedAuthGen, capturedEpoch);
        await writeFn(writer);
      });
      await applyRestoreBatches(database, guardedWrites);

      await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
      if (tableName === "sms_settings") {
        await new SmsSettingsRepository().refreshCache();
      }
      for (const removeRemote of remoteDeletes) {
        await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
        await removeRemote();
      }


      if (tableName === "settings" && result.updated + result.created > 0) {
        try {
          const { store } = require("../../app/store");
          const { fetchSettings } = require("../../features/settings/store/settingsSlice");
          store.dispatch(fetchSettings());
        } catch (e) {
          console.warn("Could not dispatch fetchSettings after cloud restore:", e);
        }
      }

      return result;
    } catch (error) {
      console.error(`❌ Failed to sync ${collectionName}:`, error);
      throw error;
    }
  }

  /**
   * Get all local documents from a specific table
   */
  private async getLocalDocumentsByTable(
    tableName: string,
    includeDeleted: boolean = false,
  ): Promise<any[]> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();
    if (tableName === "sms_settings") {
      await new SmsSettingsRepository().migrateLegacy();
    }
    const whereClause = includeDeleted
      ? ""
      : " WHERE deleted = 0 OR deleted IS NULL";

    switch (tableName) {
      case "transactions":
      case "categories":
      case "budgets":
      case "debts":
      case "debt_payments":
      case "settings":
      case "wallets":
      case "sms_settings":
        return await database.getAllAsync(
          `SELECT * FROM ${tableName}${whereClause}`,
        );
      default:
        return [];
    }
  }

  /**
   * Update a local document with data from the cloud
   */
  private async updateLocalDocumentFromCloud(
    tableName: string,
    cloudDocument: any,
    writer?: RestoreWriter,
  ): Promise<void> {
    await this.db.ensureInitialized();
    const database = writer ?? this.db.getDatabase();

    // Convert cloud document to local format
    const localData = this.convertCloudToLocalFormat(tableName, cloudDocument);

    switch (tableName) {
      case "transactions":
      case "categories":
      case "budgets":
      case "debts":
      case "debt_payments":
      case "wallets":
      case "sms_settings":
        await this.insertCloudDocumentToLocal(tableName, cloudDocument, writer);
        break;

      case "settings":
        // Handle both legacy key-value format and new structured format
        if (localData.key && localData.value) {
          // Legacy key-value format is not stored in the structured SQLite settings table
          console.warn(`⏭️ Skipping legacy key-value settings document: ${localData.id}`);
        } else {
          // New structured format with billing period and other settings
          const updates: string[] = ["updated_at = ?", "sync_updated_at = ?", "sync_status = ?"];
          const params: any[] = [
            localData.updatedAt || new Date().toISOString(),
            this.parseTimestampMs(localData.updatedAt),
            "synced",
          ];

          if (
            localData.billingPeriodStartDay !== undefined ||
            localData.billing_period_start_day !== undefined
          ) {
            updates.push("billing_period_start_day = ?");
            params.push(
              localData.billingPeriodStartDay ||
                localData.billing_period_start_day,
            );
          }
          if (localData.currency !== undefined) {
            updates.push("currency = ?");
            params.push(localData.currency);
          }
          if (
            localData.firebaseSync !== undefined ||
            localData.firebase_sync !== undefined
          ) {
            updates.push("firebase_sync = ?");
            params.push(
              localData.firebaseSync !== undefined
                ? localData.firebaseSync
                  ? 1
                  : 0
                : localData.firebase_sync,
            );
          }
          if (localData.theme !== undefined) {
            updates.push("theme = ?");
            params.push(localData.theme === "light" ? "light" : "dark");
          }

          params.push(localData.id);

          await database.runAsync(
            `UPDATE settings SET ${updates.join(", ")} WHERE id = ?`,
            params,
          );
        }
        break;
    }
  }

  /**
   * Push all local data to Firebase cloud - ensures complete backup without duplicates
   * @param forceAll If true, ignores last sync timestamp and evaluates all local documents
   */
  public async pushAllDataToCloud(
    forceAll: boolean = false,
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
    options: { silent?: boolean } = {},
  ): Promise<{
    totalUploaded: number;
    totalSkipped: number;
    collections: Record<
      string,
      { uploaded: number; skipped: number; errors: number }
    >;
    errors: string[];
  }> {
    await this.assertPendingWipeCleared();
    if (!(await authService.isCloudSyncAllowedAsync())) {
      return {
        totalUploaded: 0,
        totalSkipped: 0,
        collections: {},
        errors: [],
      };
    }

    const expectedUserId =
      expectedOwnerContext?.userId ?? (await authService.requireUserIdAsync());
    const capturedAuthGen =
      expectedOwnerContext?.authGen ?? (authService.getAuthGeneration?.() ?? 0);
    const capturedEpoch = expectedOwnerContext?.epoch ?? this.syncCancelEpoch;
    await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);

    const notificationService = NotificationService.getInstance();
    let notificationId: string | null = null;

    try {

      if (!options.silent) {
        notificationId = await notificationService.showSyncNotification(
          "Pushing local data to cloud...",
        );
      }

      // Check network connectivity
      const netInfo = await NetInfo.fetch();
      if (!netInfo.isConnected) {
        throw new Error("No internet connection");
      }

      const result = {
        totalUploaded: 0,
        totalSkipped: 0,
        collections: {} as Record<
          string,
          { uploaded: number; skipped: number; errors: number }
        >,
        errors: [] as string[],
      };

      // Read last sync attempt marker so we only push local items updated since then
      let since = 0;
      if (!forceAll) {
        try {
          await this.db.ensureInitialized();
          const database = this.db.getDatabase();
          const row = await database.getFirstAsync<{ sync_updated_at: number }>(
            "SELECT sync_updated_at FROM settings WHERE id = 'default' LIMIT 1",
          );
          since = row?.sync_updated_at || 0;
        } catch (err) {
          console.warn(
            "Could not read settings.syncUpdatedAt, falling back to full push:",
            err,
          );
          since = 0;
        }
      } else {
      }

      // Process all collections (independent first, then dependent)
      const allCollections = [
        "categories",
        "settings",
        "wallets",
        "sms_settings",
        "budgets",
        "transactions",
        "debts",
        "debt_payments",
      ];

      for (const tableName of allCollections) {
        await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
        const collectionName = this.TABLE_TO_COLLECTION[tableName];
        if (collectionName) {
          try {
            const stats = await this.pushCollectionToCloud(
              collectionName,
              tableName,
              since,
              { userId: expectedUserId, authGen: capturedAuthGen, epoch: capturedEpoch },
            );

            result.collections[tableName] = stats;
            result.totalUploaded += stats.uploaded;
            result.totalSkipped += stats.skipped;

          } catch (error) {
            const errorMsg = `Failed to push ${tableName}: ${error instanceof Error ? error.message : error}`;
            result.errors.push(errorMsg);
            result.collections[tableName] = {
              uploaded: 0,
              skipped: 0,
              errors: 1,
            };
            console.error(`❌ ${errorMsg}`);
          }
        }
      }


      // Dismiss sync notification
      if (notificationId) {
        await notificationService.dismissSyncNotification(notificationId);
      }

      return result;
    } catch (error) {
      console.error("❌ Comprehensive data push failed:", error);

      // Dismiss sync notification on error
      if (notificationId) {
        await notificationService.dismissSyncNotification(notificationId);
      }

      throw error;
    }
  }

  /**
   * Push a specific collection to cloud with duplicate prevention
   */
  private async pushCollectionToCloud(
    collectionName: CollectionName,
    tableName: string,
    since: number = 0,
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
  ): Promise<{ uploaded: number; skipped: number; errors: number }> {
    await this.assertPendingWipeCleared();
    // Check if user is authenticated first
    const canSync = await authService.isCloudSyncAllowedAsync();
    if (!canSync) {
      return { uploaded: 0, skipped: 0, errors: 0 };
    }

    const expectedUserId =
      expectedOwnerContext?.userId ?? (await authService.requireUserIdAsync());
    const capturedAuthGen =
      expectedOwnerContext?.authGen ?? (authService.getAuthGeneration?.() ?? 0);
    const capturedEpoch = expectedOwnerContext?.epoch ?? this.syncCancelEpoch;
    await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);

    // If SQLite tracks owner_uid and it does NOT match expectedUserId (including unstamped null
    // when this DB hasn't been stamped for expectedUserId), refuse to push any local rows!
    if (typeof this.db.getLocalOwnerUid === "function") {
      const localOwner = await this.db.getLocalOwnerUid();
      if (localOwner !== expectedUserId) {
        return { uploaded: 0, skipped: 0, errors: 0 };
      }
    }

    const result = { uploaded: 0, skipped: 0, errors: 0 };

    try {
      // Get all local documents for this table (including soft-deleted rows so deletions propagate to cloud)
      let localDocuments = await this.getLocalDocumentsByTable(tableName, true);

      // If a since timestamp is provided, filter to only items updated after that time
      if (since && since > 0) {
        localDocuments = localDocuments.filter((d: any) => {
          const updatedAt = this.parseTimestampMs(d.sync_updated_at || d.updated_at || 0);
          return updatedAt > since;
        });
      }

      if (localDocuments.length === 0) {
        return result;
      }

      // Get all cloud documents for comparison
      const cloudDocuments =
        await syncService.getAllDocumentsFromCollection(collectionName, expectedUserId);
      const cloudById = new Map(cloudDocuments.map((doc) => [doc.id, doc]));


      // Process each local document
      for (const localDoc of localDocuments) {
        // Re-verify active UID & auth generation BEFORE EVERY single upload
        // using the synchronous hot-path guard (full async check already ran
        // at collection entry).
        this.assertActiveSyncOwnerFast(expectedUserId, capturedAuthGen, capturedEpoch);
        try {
          // Handle locally deleted items: preserve soft-deleted secret wallets
          // as cloud tombstones (so clean installs keep hiding their historical
          // transactions); hard-delete all other items from cloud.
          if (
            (localDoc as any).deleted === 1 ||
            (localDoc as any).deleted === true
          ) {
            const isSecretWalletRow =
              tableName === "wallets" &&
              Boolean(
                (localDoc as any).is_secret === 1 ||
                  (localDoc as any).isSecret === true ||
                  String((localDoc as any).type || "").toLowerCase() === "secret",
              );
            if (isSecretWalletRow) {
              if ((localDoc as any).sync_status !== "synced" || !cloudById.has((localDoc as any).id)) {
                const tombstoneDoc = {
                  ...this.convertLocalToCloudFormat(tableName, localDoc),
                  deleted: true,
                  isSecret: true,
                };
                await syncService.syncLocalChanges(
                  collectionName,
                  "update",
                  (localDoc as any).id,
                  tombstoneDoc,
                  expectedUserId,
                );
                await this.markRecordSynced(tableName, (localDoc as any).id);
                result.uploaded++;
              } else {
                result.skipped++;
              }
              continue;
            }
            if (cloudById.has((localDoc as any).id)) {
              await syncService.syncLocalChanges(
                collectionName,
                "delete",
                (localDoc as any).id,
                undefined,
                expectedUserId,
              );
              await this.markRecordSynced(tableName, (localDoc as any).id);
              result.uploaded++;
            } else {
              result.skipped++;
            }
            continue;
          }

          const cloudDoc = cloudById.get((localDoc as any).id);
          const localUpdatedAt = this.parseTimestampMs(
            (localDoc as any).sync_updated_at ?? (localDoc as any).updated_at,
          );

          // Convert local database format to cloud format
          const cloudFormatDoc = this.convertLocalToCloudFormat(
            tableName,
            localDoc,
          );

          if (!cloudDoc) {
            // A synced row missing remotely may have been deleted on another
            // device (or is an untouched default settings placeholder). Only
            // locally pending / modified records may create cloud documents.
            const isUntouchedDefaultSettings =
              tableName === "settings" &&
              (!localDoc.sync_updated_at || localDoc.sync_updated_at === 0) &&
              localDoc.sync_status === "synced";
            if (
              (localDoc.sync_status === "synced" && tableName !== "settings") ||
              isUntouchedDefaultSettings
            ) {
              result.skipped++;
              continue;
            }
            // Document doesn't exist in cloud - upload it
            await syncService.syncLocalChanges(
              collectionName,
              "create",
              (localDoc as any).id,
              cloudFormatDoc,
              expectedUserId,
            );
            await this.markRecordSynced(tableName, localDoc.id);
            result.uploaded++;
          } else {
            // Document exists in cloud - check if local is newer
            const cloudDocData = cloudDoc.data || cloudDoc;
            const cloudUpdatedAt = this.parseTimestampMs(
              cloudDoc.updatedAt ??
                cloudDocData?.updatedAt ??
                cloudDoc.sync_updated_at ??
                cloudDocData?.sync_updated_at,
            );

            if (localUpdatedAt > cloudUpdatedAt) {
              // Special rule for settings: NEVER overwrite existing cloud settings with an untouched local default
              if (
                tableName === "settings" &&
                (!(localDoc as any).sync_updated_at ||
                  (localDoc as any).sync_updated_at === 0 ||
                  (localDoc as any).sync_status === "synced")
              ) {
                result.skipped++;
                continue;
              }

              await syncService.syncLocalChanges(
                collectionName,
                "update",
                (localDoc as any).id,
                cloudFormatDoc,
                expectedUserId,
              );
              await this.markRecordSynced(tableName, localDoc.id);
              result.uploaded++;
            } else {
              if ((localDoc as any).sync_status !== "synced") {
                await this.markRecordSynced(tableName, (localDoc as any).id);
              }
              result.skipped++;
            }
          }
        } catch (error) {
          console.error(
            `❌ Failed to push ${tableName}:${(localDoc as any).id}:`,
            error,
          );
          result.errors++;
        }
      }

      return result;
    } catch (error) {
      console.error(`❌ Failed to push ${collectionName}:`, error);
      throw error;
    }
  }

  /**
   * Check if local database has any user data
   */
  private async checkForLocalData(): Promise<boolean> {
    try {
      await this.db.ensureInitialized();
      const database = this.db.getDatabase();

      // Check for any transactions (main indicator of user data)
      const result = (await database.getFirstAsync(
        "SELECT COUNT(*) as count FROM transactions LIMIT 1",
      )) as { count: number } | null;

      return result ? result.count > 0 : false;
    } catch (error) {
      console.error("Error checking for local data:", error);
      return false;
    }
  }

  /**
   * Retry failed inserts after all dependencies have been synced
   */
  private async retryFailedInserts(
    expectedOwnerContext?: { userId: string; authGen: number; epoch?: number },
  ): Promise<number> {
    const failedInserts = syncService.getFailedInserts();

    if (failedInserts.length === 0) {
      return 0;
    }

    const expectedUserId =
      expectedOwnerContext?.userId ?? (await authService.requireUserIdAsync());
    const capturedAuthGen =
      expectedOwnerContext?.authGen ?? (authService.getAuthGeneration?.() ?? 0);
    const capturedEpoch = expectedOwnerContext?.epoch ?? this.syncCancelEpoch;

    let successCount = 0;
    const stillFailed: Array<{
      collectionName: CollectionName;
      doc: FirestoreDocument<any>;
    }> = [];

    for (const { collectionName, doc } of failedInserts) {
      await this.assertActiveSyncOwner(expectedUserId, capturedAuthGen, capturedEpoch);
      try {
        const tableName = this.getTableNameFromCollection(collectionName);
        if (tableName) {
          await this.insertCloudDocumentToLocal(tableName, doc);
          successCount++;
        }
      } catch (error) {
        console.error(
          `❌ Retry failed for ${collectionName}:${doc.id}:`,
          error,
        );
        stillFailed.push({ collectionName, doc });
      }
    }

    // Update the failed inserts array with any that still failed
    syncService.clearFailedInserts();
    for (const failedItem of stillFailed) {
      console.warn(
        `⚠️ Document ${failedItem.collectionName}:${failedItem.doc.id} still failing after retry`,
      );
    }

    return successCount;
  }

  /**
   * Get table name from collection name (reverse mapping)
   */
  private getTableNameFromCollection(
    collectionName: CollectionName,
  ): string | null {
    for (const [tableName, colName] of Object.entries(
      this.TABLE_TO_COLLECTION,
    )) {
      if (colName === collectionName) {
        return tableName;
      }
    }
    return null;
  }

  /**
   * Insert a cloud document into the appropriate local table
   */
  private async insertCloudDocumentToLocal(
    tableName: string,
    document: any,
    writer?: RestoreWriter,
  ): Promise<void> {
    await this.db.ensureInitialized();
    const database = writer ?? this.db.getDatabase();

    // Convert Firebase document to local format
    const localData = this.convertCloudToLocalFormat(tableName, document);

    switch (tableName) {
      case "sms_settings": {
        const preferences = validateSmsPreferences(document.data || document);
        const timestamp = this.parseTimestampMs(document.updatedAt ?? document.data?.updatedAt);
        await database.runAsync(`INSERT OR REPLACE INTO sms_settings
          (id, config, enabled, updated_at, sync_updated_at, sync_status)
          VALUES (?, ?, ?, ?, ?, 'synced')`,
        [document.id, JSON.stringify(preferences.config), preferences.enabled ? 1 : 0, timestamp, timestamp]);
        break;
      }
      case "transactions": {
        let validCategoryId = localData.categoryId || null;
        if (validCategoryId) {
          const catRow = await database.getFirstAsync(
            "SELECT id FROM categories WHERE id = ?",
            [validCategoryId],
          );
          if (!catRow) validCategoryId = null;
        }
        let validBudgetId = localData.budgetId || null;
        if (validBudgetId) {
          const budRow = await database.getFirstAsync(
            "SELECT id FROM budgets WHERE id = ?",
            [validBudgetId],
          );
          if (!budRow) validBudgetId = null;
        }
        await database.runAsync(
          `INSERT OR REPLACE INTO transactions (id, amount, type, category_id, budget_id, account_id, to_account_id, linked_debt_payment_id, description, date, note, updated_at, sync_updated_at, deleted, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'synced')`,
          [
            localData.id,
            localData.amount,
            localData.type,
            validCategoryId,
            validBudgetId,
            localData.accountId || "default_cash",
            localData.toAccountId || null,
            localData.linkedDebtPaymentId || localData.linked_debt_payment_id || null,
            localData.description,
            localData.date,
            localData.note,
            localData.updatedAt,
            this.parseTimestampMs(localData.updatedAt) || Date.now(),
          ],
        );
        break;
      }

      case "categories":
        await database.runAsync(
          `INSERT OR REPLACE INTO categories (id, name, type, color, icon, updated_at, sync_updated_at, deleted, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'synced')`,
          [
            localData.id,
            localData.name,
            localData.type,
            localData.color,
            localData.icon,
            localData.updatedAt,
            this.parseTimestampMs(localData.updatedAt) || Date.now(),
          ],
        );
        break;

      case "budgets": {
        let validCategoryId = localData.categoryId || null;
        if (validCategoryId) {
          const catRow = await database.getFirstAsync(
            "SELECT id FROM categories WHERE id = ?",
            [validCategoryId],
          );
          if (!catRow) validCategoryId = null;
        }
        await database.runAsync(
          `INSERT OR REPLACE INTO budgets (id, name, amount, period_type, period_start, category_id, reset_day, updated_at, sync_updated_at, deleted, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'synced')`,
          [
            localData.id,
            localData.name,
            localData.amount,
            localData.periodType,
            localData.periodStart,
            validCategoryId,
            localData.resetDay,
            localData.updatedAt,
            this.parseTimestampMs(localData.updatedAt) || Date.now(),
          ],
        );
        break;
      }

      case "debts": {
        // Use validation to ensure all required fields are present and valid
        const cleanedDebt = cleanDebtData(localData);
        let validCategoryId = cleanedDebt.categoryId || null;
        if (validCategoryId) {
          const catRow = await database.getFirstAsync(
            "SELECT id FROM categories WHERE id = ?",
            [validCategoryId],
          );
          if (!catRow) validCategoryId = null;
        }
        let validBudgetId = cleanedDebt.budgetId || null;
        if (validBudgetId) {
          const budRow = await database.getFirstAsync(
            "SELECT id FROM budgets WHERE id = ?",
            [validBudgetId],
          );
          if (!budRow) validBudgetId = null;
        }

        const existingDebt = await database.getFirstAsync<{ id: string }>(
          "SELECT id FROM debts WHERE id = ?",
          [cleanedDebt.id],
        );
        const debtSyncUpdatedAt =
          this.parseTimestampMs(cleanedDebt.updatedAt) || Date.now();

        if (existingDebt) {
          await database.runAsync(
            `UPDATE debts SET
              name = ?, debt_type = ?, amount = ?, total_amount = ?, current_balance = ?,
              monthly_payment = ?, interest_rate = ?, minimum_payment = ?, due_date = ?,
              creditor = ?, description = ?, category_id = ?, budget_id = ?,
              updated_at = ?, sync_updated_at = ?, deleted = 0, sync_status = 'synced'
             WHERE id = ?`,
            [
              cleanedDebt.name,
              cleanedDebt.type || "i_owe",
              cleanedDebt.totalAmount,
              cleanedDebt.totalAmount,
              cleanedDebt.currentBalance,
              cleanedDebt.minimumPayment,
              cleanedDebt.interestRate,
              cleanedDebt.minimumPayment,
              cleanedDebt.dueDate,
              cleanedDebt.creditor,
              cleanedDebt.description,
              validCategoryId,
              validBudgetId,
              cleanedDebt.updatedAt,
              debtSyncUpdatedAt,
              cleanedDebt.id,
            ],
          );
        } else {
          await database.runAsync(
            `INSERT INTO debts (id, name, debt_type, amount, total_amount, current_balance, monthly_payment, interest_rate, minimum_payment, due_date, creditor, description, category_id, budget_id, created_at, updated_at, sync_updated_at, deleted, sync_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'synced')`,
            [
              cleanedDebt.id,
              cleanedDebt.name,
              cleanedDebt.type || "i_owe",
              cleanedDebt.totalAmount,
              cleanedDebt.totalAmount,
              cleanedDebt.currentBalance,
              cleanedDebt.minimumPayment,
              cleanedDebt.interestRate,
              cleanedDebt.minimumPayment,
              cleanedDebt.dueDate,
              cleanedDebt.creditor,
              cleanedDebt.description,
              validCategoryId,
              validBudgetId,
              cleanedDebt.createdAt,
              cleanedDebt.updatedAt,
              debtSyncUpdatedAt,
            ],
          );
        }
        break;
      }

      case "debt_payments": {
        const paymentSyncUpdatedAt =
          this.parseTimestampMs(localData.updatedAt) || Date.now();
        await database.runAsync(
          `INSERT OR REPLACE INTO debt_payments (id, debt_id, amount, date, payment_date, principal, interest, note, created_at, updated_at, sync_updated_at, deleted, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'synced')`,
          [
            localData.id,
            localData.debtId,
            localData.amount,
            localData.date,
            localData.paymentDate || localData.date,
            localData.principal || 0,
            localData.interest || 0,
            localData.note,
            localData.createdAt || localData.updatedAt || new Date().toISOString(),
            localData.updatedAt || new Date().toISOString(),
            paymentSyncUpdatedAt,
          ],
        );
        break;
      }

      case "settings":
        // Handle both legacy key-value format and new structured format
        if (localData.key && localData.value) {
          // Legacy key-value format is not stored in the structured SQLite settings table
          console.warn(`⏭️ Skipping legacy key-value settings document: ${localData.id}`);
        } else {
          // New structured format with billing period and other settings
          await database.runAsync(
            `INSERT OR REPLACE INTO settings (id, billing_period_start_day, currency, firebase_sync, theme, created_at, updated_at, sync_updated_at, sync_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              localData.id,
              localData.billingPeriodStartDay ||
                localData.billing_period_start_day ||
                1,
              localData.currency || "USD",
              localData.firebaseSync !== undefined
                ? localData.firebaseSync
                  ? 1
                  : 0
                : localData.firebase_sync || 0,
              localData.theme === "light" ? "light" : "dark",
              localData.createdAt ||
                localData.created_at ||
                new Date().toISOString(),
              localData.updatedAt ||
                localData.updated_at ||
                new Date().toISOString(),
              this.parseTimestampMs(localData.updatedAt),
              "synced",
            ],
          );
        }
        break;

      case "wallets":
        await database.runAsync(
          `INSERT OR REPLACE INTO wallets (id, name, type, icon, color, initial_balance, is_secret, archived, created_at, updated_at, sync_updated_at, deleted, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            localData.id,
            localData.name,
            localData.type,
            localData.icon || null,
            localData.color || null,
            localData.initialBalance ?? localData.initial_balance ?? 0,
            localData.isSecret || localData.is_secret ? 1 : 0,
            localData.archived ? 1 : 0,
            localData.createdAt || new Date().toISOString(),
            localData.updatedAt || localData.updated_at || Date.now(),
            localData.updatedAt || localData.updated_at || Date.now(),
            localData.deleted ? 1 : 0,
            "synced",
          ],
        );
        break;
    }
  }

  /**
   * Convert local database format to cloud format for Firebase storage
   */
  public convertLocalToCloudFormat(tableName: string, document: any): any {
    // Convert database snake_case to Firebase camelCase and clean up fields
    const baseFields = {
      id: document.id,
      updatedAt: document.updated_at || document.updatedAt || Date.now(),
      createdAt: document.created_at || document.createdAt || Date.now(),
    };

    switch (tableName) {
      case "sms_settings":
        return {
          ...baseFields,
          config: typeof document.config === "string" ? JSON.parse(document.config) : document.config,
          enabled: Boolean(document.enabled),
        };
      case "settings":
        return {
          ...baseFields,
          // Convert snake_case database fields to camelCase for cloud storage
          billingPeriodStartDay:
            document.billing_period_start_day ||
            document.billingPeriodStartDay ||
            1,
          currency: document.currency || "USD",
          firebaseSync:
            document.firebase_sync !== undefined
              ? Boolean(document.firebase_sync)
              : document.firebaseSync || false,
          theme: document.theme === "light" ? "light" : "dark",
          // Remove legacy key-value fields if they exist
          key: undefined,
          value: undefined,
        };

      case "transactions":
        return {
          ...baseFields,
          amount: document.amount,
          description: document.description || document.note || "",
          categoryId: document.category_id || document.categoryId || null,
          budgetId: document.budget_id || document.budgetId || null,
          accountId: document.account_id || document.accountId || "default_cash",
          toAccountId: document.to_account_id || document.toAccountId || null,
          linkedDebtPaymentId:
            document.linked_debt_payment_id || document.linkedDebtPaymentId || null,
          type: document.type,
          date: document.date,
          note: document.note || null,
        };

      case "categories":
        return {
          ...baseFields,
          name: document.name,
          type: document.type || "expense",
          color: document.color || "#007AFF",
          icon: document.icon || "folder",
          isDefault:
            document.is_default !== undefined
              ? Boolean(document.is_default)
              : document.isDefault || false,
        };

      case "budgets": {
        const resolvedPeriod =
          document.period_type || document.periodType || document.period || "monthly";
        return {
          ...baseFields,
          categoryId: document.category_id || document.categoryId || null,
          amount: document.amount,
          currentBalance:
            document.current_balance !== undefined
              ? document.current_balance
              : document.currentBalance ?? document.amount,
          period: resolvedPeriod,
          periodType: resolvedPeriod,
          periodStart: document.period_start || document.periodStart || null,
          resetDay: document.reset_day || document.resetDay || 1,
          alertsEnabled:
            document.alerts_enabled !== undefined
              ? Boolean(document.alerts_enabled)
              : document.alertsEnabled ?? true,
          name: document.name || "",
        };
      }

      case "debts": {
        const totalAmount =
          document.total_amount !== undefined && document.total_amount !== null
            ? Number(document.total_amount)
            : document.totalAmount !== undefined && document.totalAmount !== null
            ? Number(document.totalAmount)
            : Number(document.amount || 0);
        const currentBalance =
          document.current_balance !== undefined && document.current_balance !== null
            ? Number(document.current_balance)
            : document.currentBalance !== undefined && document.currentBalance !== null
            ? Number(document.currentBalance)
            : totalAmount;
        return {
          ...baseFields,
          name: document.name || "Unnamed Debt",
          type: document.debt_type || document.type || "i_owe",
          totalAmount,
          currentBalance,
          interestRate: document.interest_rate || document.interestRate || 0,
          minimumPayment:
            document.minimum_payment || document.minimumPayment || 0,
          dueDate: document.due_date || document.dueDate || null,
          creditor: document.creditor || null,
          description: document.description || null,
          categoryId: document.category_id || document.categoryId || null,
          budgetId: document.budget_id || document.budgetId || null,
        };
      }

      case "debt_payments":
        return {
          ...baseFields,
          debtId: document.debt_id || document.debtId,
          amount: document.amount,
          date: document.date,
          paymentDate:
            document.payment_date || document.paymentDate || document.date,
          principal: document.principal || 0,
          interest: document.interest || 0,
          note: document.note || null,
        };

      case "wallets":
        return {
          ...baseFields,
          name: document.name || "Wallet",
          type: document.type || "cash",
          icon: document.icon || "wallet-outline",
          color: document.color || "teal",
          initialBalance:
            document.initial_balance !== undefined
              ? document.initial_balance
              : document.initialBalance || 0,
          isSecret:
            document.is_secret !== undefined
              ? Boolean(document.is_secret)
              : Boolean(document.isSecret),
          archived:
            document.archived !== undefined
              ? Boolean(document.archived)
              : Boolean(document.archived),
        };

      default:
        // For unknown tables, return as-is but ensure basic fields
        return {
          ...document,
          updatedAt: document.updated_at || document.updatedAt || Date.now(),
          createdAt: document.created_at || document.createdAt || Date.now(),
        };
    }
  }

  /**
   * Convert cloud document format to local database format
   */
  private convertCloudToLocalFormat(tableName: string, document: any): any {
    // Firebase documents often have nested data structure
    const data = document.data || document;

    // Handle different field name mappings between cloud and local
    const baseFields = {
      id: document.id || data.id || `unknown-${Date.now()}`,
      updatedAt:
        document.updatedAt ||
        data.updatedAt ||
        document.sync_updated_at ||
        data.sync_updated_at ||
        Date.now(),
    };

    // Helper function to ensure required fields have values
    const ensureValue = (value: any, defaultValue: any) => {
      return value !== null && value !== undefined && value !== ""
        ? value
        : defaultValue;
    };

    // Helper function to get value from either document or data (preserving 0 and false)
    const getValue = (field: string, ...alternativeFields: string[]) => {
      let value =
        data[field] !== undefined && data[field] !== null
          ? data[field]
          : document[field];

      // Try alternative field names if primary is not found
      for (const altField of alternativeFields) {
        if (
          (value === undefined || value === null || value === "") &&
          (data[altField] !== undefined || document[altField] !== undefined)
        ) {
          value =
            data[altField] !== undefined && data[altField] !== null
              ? data[altField]
              : document[altField];
        }
      }

      return value;
    };

    switch (tableName) {
      case "transactions":
        return {
          ...baseFields,
          amount: Math.max(ensureValue(getValue("amount"), 1), 0.01), // Must be > 0 due to CHECK constraint
          type: ensureValue(getValue("type"), "expense"),
          categoryId: getValue("categoryId", "category_id") || null, // Allow null since no default categories
          budgetId: getValue("budgetId", "budget_id") || null,
          accountId: getValue("accountId", "account_id") || "default_cash",
          toAccountId: getValue("toAccountId", "to_account_id") || null,
          description: ensureValue(
            getValue("description"),
            "Imported transaction",
          ),
          date: ensureValue(getValue("date"), new Date().toISOString()),
          note: getValue("note") || null,
        };

      case "categories":
        return {
          ...baseFields,
          name: ensureValue(getValue("name"), "Imported Category"),
          type: ensureValue(getValue("type"), "expense"),
          color: getValue("color") || "#6B7280",
          icon: getValue("icon") || null,
        };

      case "budgets":
        return {
          ...baseFields,
          name: ensureValue(getValue("name"), "Imported Budget"),
          amount: ensureValue(getValue("amount"), 1), // Must be >= 0
          periodType: ensureValue(
            getValue("periodType", "period_type"),
            "monthly",
          ),
          periodStart: getValue("periodStart", "period_start") || null,
          categoryId: getValue("categoryId", "category_id") || null,
          resetDay: ensureValue(getValue("resetDay", "reset_day"), 1), // Required NOT NULL field
        };

      case "debts": {
        const totalAmount = Math.max(
          Number(ensureValue(getValue("totalAmount", "total_amount", "amount"), 1)),
          0.01,
        );
        const rawCurrentBalance = getValue("currentBalance", "current_balance");
        const currentBalance =
          rawCurrentBalance !== undefined &&
          rawCurrentBalance !== null &&
          rawCurrentBalance !== "" &&
          !isNaN(Number(rawCurrentBalance))
            ? Math.max(Number(rawCurrentBalance), 0)
            : totalAmount;
        const debtType =
          getValue("type", "debt_type") === "owed_to_me" ? "owed_to_me" : "i_owe";
        return {
          ...baseFields,
          name: ensureValue(getValue("name"), "Imported Debt"),
          type: debtType,
          debt_type: debtType,
          // Map to database snake_case fields for proper storage
          amount: totalAmount, // amount field for compatibility
          total_amount: totalAmount, // total_amount field
          current_balance: currentBalance,
          monthly_payment:
            getValue(
              "monthlyPayment",
              "monthly_payment",
              "minimumPayment",
              "minimum_payment",
            ) || null,
          interest_rate: getValue("interestRate", "interest_rate") || null,
          minimum_payment:
            getValue("minimumPayment", "minimum_payment") || null,
          due_date: getValue("dueDate", "due_date") || null,
          creditor: getValue("creditor") || null,
          description: getValue("description") || null,
          category_id: getValue("categoryId", "category_id") || null,
          budget_id: getValue("budgetId", "budget_id") || null,
          created_at: ensureValue(
            getValue("createdAt", "created_at"),
            new Date().toISOString(),
          ),
          updated_at: ensureValue(
            getValue("updatedAt", "updated_at"),
            new Date().toISOString(),
          ),
        };
      }

      case "debt_payments":
        return {
          ...baseFields,
          debtId: ensureValue(getValue("debtId", "debt_id"), ""),
          amount: Math.max(ensureValue(getValue("amount"), 1), 0.01), // Must be > 0
          date: ensureValue(getValue("date"), new Date().toISOString()),
          paymentDate: ensureValue(
            getValue("paymentDate", "payment_date", "date"),
            new Date().toISOString(),
          ),
          principal: Math.max(getValue("principal") || 0, 0), // Default to 0 if not provided
          interest: Math.max(getValue("interest") || 0, 0), // Default to 0 if not provided
          note: getValue("note") || null,
        };

      case "settings":
        // Handle both legacy key-value format and new structured format
        const hasKeyValue = getValue("key") || getValue("value");

        if (hasKeyValue) {
          // Legacy key-value format
          return {
            ...baseFields,
            key: getValue("key") || "imported_setting",
            value: getValue("value") || "",
          };
        } else {
          // New structured format with proper field mapping
          return {
            ...baseFields,
            // Map cloud camelCase to local snake_case and vice versa
            billing_period_start_day: ensureValue(
              getValue("billingPeriodStartDay", "billing_period_start_day"),
              1,
            ),
            currency: ensureValue(getValue("currency"), "USD"),
            firebase_sync:
              getValue("firebaseSync", "firebase_sync") !== undefined
                ? getValue("firebaseSync", "firebase_sync")
                  ? 1
                  : 0
                : 0,
            theme: getValue("theme") === "light" ? "light" : "dark",
            created_at: ensureValue(
              getValue("createdAt", "created_at"),
              new Date().toISOString(),
            ),
            updated_at: ensureValue(
              getValue("updatedAt", "updated_at"),
              new Date().toISOString(),
            ),
          };
        }

      case "wallets":
        return {
          ...baseFields,
          name: ensureValue(getValue("name"), "Wallet"),
          type: ensureValue(getValue("type"), "cash"),
          icon: getValue("icon") || "wallet-outline",
          color: getValue("color") || "teal",
          initialBalance:
            Number(getValue("initialBalance", "initial_balance")) || 0,
          isSecret: Boolean(getValue("isSecret", "is_secret")),
          archived: Boolean(getValue("archived")),
        };

      default:
        return document;
    }
  }
}

export const offlineFirstSync = new OfflineFirstSync();

// Export conflicts-only sync for external use
export const syncConflictsOnly = () => offlineFirstSync.syncConflictsOnly();

/**
 * Behavioral tests for the sync-holes + sync-notification fixes:
 * 1. Automatic bootstrap/login sync is silent (no system notification) and
 *    duplicate automatic triggers coalesce; manual sync still notifies.
 * 2. AI quarantine is owner-bound; adoption validates uid + ownership.
 * 3. Delta sync generation/uid guard runs before local writes/deletes.
 * 4. Restored flag cannot bypass the unstamped-data quarantine.
 * 5. Secret redaction pages past 500 tx, redacts all proposal fields, cloud
 *    redacted copies never overwrite local subfields, newly-secret wallets
 *    clean old cloud copies.
 * 6. Tombstones are atomic before local delete, locked, errors surfaced;
 *    delete during sync and partial chunk deletes cannot resurrect.
 * 7. Direct upload offline fails honestly with a durable owner-bound retry
 *    queue (payload preserved across sign-out wipe).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";

import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { authService } from "../../src/features/auth/services/authService";
import { AUTH_SESSION_KEY } from "../../src/features/auth/services/authSessionStorage";
import { offlineFirstSync } from "../../src/infrastructure/sync/OfflineFirstSync";
import { syncService } from "../../src/infrastructure/sync/syncService";
import {
  hasRestoredCloudData,
  markCloudDataRestored,
} from "../../src/infrastructure/sync/cloudRestoreState";
import NotificationService from "../../src/infrastructure/notifications/notificationService";
import {
  AI_CHAT_SESSIONS_COLLECTION,
  AI_CHAT_TOMBSTONES_KEY,
  AI_LEGACY_CHATS_QUARANTINE_KEY,
  AI_LEGACY_MEMORIES_QUARANTINE_KEY,
  AI_MEMORIES_COLLECTION,
  AI_MEMORY_TOMBSTONES_KEY,
  SECRET_REDACTION_PLACEHOLDER,
  adoptLocalAiDataForUser,
  buildSessionCloudDocs,
  deleteAiChatSessionFromCloud,
  getPendingAiUploadRetries,
  getQuarantinedAiData,
  getUnsyncedAiSummary,
  hasPendingUnstampedAiAdoption,
  loadLocalTombstones,
  loadSecretWalletRedactionContext,
  mergeAiChatSessions,
  reassembleCloudSessions,
  recordLocalTombstone,
  recordPendingAiUploadRetry,
  retryPendingAiUploads,
  sanitizeSessionForCloud,
  subscribeAiCloudSyncError,
  syncAiStateWithCloud,
  type SecretWalletRedactionContext,
} from "../../src/features/analysis/services/aiCloudSyncService";
import {
  AI_CHAT_OWNER_KEY,
  CHAT_SESSIONS_KEY,
  deleteAiChatSession,
  getAiChatSessions,
  saveAiChatSession,
  type AiChatSession,
} from "../../src/features/analysis/services/aiChatService";
import {
  AI_MEMORIES_OWNER_KEY,
  AI_MEMORY_STORAGE_KEY,
  getAiMemories,
  type AiMemoryItem,
} from "../../src/features/analysis/services/aiMemoryService";

function wrapNodeSqlite(raw: DatabaseSync): SqliteLikeDatabase {
  const flatten = (params: any[]) =>
    params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async getFirstAsync<T = any>(sql: string, ...params: any[]): Promise<T | null> {
      const row = raw.prepare(sql).get(...flatten(params));
      return (row as T) ?? null;
    },
    async getAllAsync<T = any>(sql: string, ...params: any[]): Promise<T[]> {
      return raw.prepare(sql).all(...flatten(params)) as T[];
    },
    async runAsync(sql: string, ...params: any[]) {
      return raw.prepare(sql).run(...flatten(params));
    },
  };
}

function setActiveMockUser(uid: string | null, isGuest = false, isAnonymous = false) {
  (authService as any).getAuth = () => ({
    currentUser: uid
      ? {
          uid,
          email: isGuest ? null : `${uid}@financy.app`,
          displayName: uid,
          emailVerified: !isGuest,
          isAnonymous,
        }
      : null,
  });
}

async function seedStoredUser(uid: string, isGuest = false) {
  await AsyncStorage.setItem(
    AUTH_SESSION_KEY,
    JSON.stringify({
      user: {
        uid,
        email: isGuest ? null : `${uid}@financy.app`,
        displayName: uid,
        emailVerified: !isGuest,
        isGuest,
      },
      lastActivity: Date.now(),
      expiresAt: Date.now() + 60_000,
    }),
  );
}

const emptySecretCtx: SecretWalletRedactionContext = {
  secretWalletIds: new Set(),
  secretWalletNames: [],
  secretSnippets: [],
  secretAmounts: [],
  secretTransactionIds: new Set(),
};

function makeSession(id: string, updatedAt: string, text = "Hello"): AiChatSession {
  return {
    id,
    title: `Chat ${id}`,
    periodFilter: "This Month",
    language: "en",
    createdAt: updatedAt,
    updatedAt,
    messages: [{ id: `${id}_m1`, role: "user", text, createdAt: updatedAt }],
  };
}

export async function runSyncHolesAndNotificationTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);
  await runDatabaseMigrations(adapter);
  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  const origGetAuth = (authService as any).getAuth;
  const origNetFetch = (NetInfo as any).fetch;

  try {
    dbManager.db = adapter;
    dbManager.isInitialized = true;

    // ── 1. Silent automatic sync + duplicate coalescing; manual notifies ──
    {
      await AsyncStorage.clear();
      await dbManager.resetDatabase();
      const uid = "user_silent_sync";
      setActiveMockUser(uid);
      await seedStoredUser(uid);
      await dbManager.setLocalOwnerUid(uid);
      await markCloudDataRestored(uid);
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, uid);

      const notif = NotificationService.getInstance() as any;
      const origShow = notif.showSyncNotification;
      const origDismiss = notif.dismissSyncNotification;
      let shown = 0;
      notif.showSyncNotification = async () => {
        shown += 1;
        return "notif_id";
      };
      notif.dismissSyncNotification = async () => {};

      const origGetAll = (syncService as any).getAllDocumentsFromCollection;
      const origSyncLocal = (syncService as any).syncLocalChanges;
      (syncService as any).getAllDocumentsFromCollection = async () => [];
      (syncService as any).syncLocalChanges = async () => {};
      try {
        const ownerCtx = {
          userId: uid,
          authGen: authService.getAuthGeneration(),
          epoch: (offlineFirstSync as any).syncCancelEpoch,
        };
        shown = 0;
        await offlineFirstSync.performComprehensiveCloudRestore(ownerCtx, {
          silent: true,
        });
        assert.equal(shown, 0, "Automatic restore must not post a system notification");
        await offlineFirstSync.performComprehensiveCloudRestore(ownerCtx, {
          silent: false,
        });
        assert.equal(shown, 1, "Manual restore keeps its system notification");

        shown = 0;
        await offlineFirstSync.pushAllDataToCloud(true, ownerCtx, { silent: true });
        assert.equal(shown, 0, "Automatic push must not post a system notification");
        await offlineFirstSync.pushAllDataToCloud(true, ownerCtx, { silent: false });
        assert.equal(shown, 1, "Manual push keeps its system notification");
      } finally {
        (syncService as any).getAllDocumentsFromCollection = origGetAll;
        (syncService as any).syncLocalChanges = origSyncLocal;
        notif.showSyncNotification = origShow;
        notif.dismissSyncNotification = origDismiss;
      }

      // Duplicate automatic triggers coalesce; manual always runs fresh.
      const syncAny = offlineFirstSync as any;
      const origRestore = syncAny.performComprehensiveCloudRestore;
      const origPush = syncAny.pushAllDataToCloud;
      const origProcess = syncAny.processUnSyncedOperations;
      const origInitSync = (syncService as any).initializeSync;
      let restoreCalls = 0;
      let pushCalls = 0;
      syncAny.performComprehensiveCloudRestore = async () => {
        restoreCalls += 1;
        return { itemsCreated: 0, itemsUpdated: 0, errors: [] };
      };
      syncAny.pushAllDataToCloud = async () => {
        pushCalls += 1;
        return { totalUploaded: 0, totalSkipped: 0, collections: {}, errors: [] };
      };
      syncAny.processUnSyncedOperations = async () => {};
      (syncService as any).initializeSync = async () => {};
      offlineFirstSync.cancelActiveSync();
      try {
        await offlineFirstSync.syncWithFirebase(true, {
          silent: true,
          automatic: true,
        });
        await offlineFirstSync.syncWithFirebase(true, {
          silent: true,
          automatic: true,
        });
        assert.equal(restoreCalls, 1, "Duplicate automatic full sync must coalesce");
        assert.equal(pushCalls, 1);
        await offlineFirstSync.syncWithFirebase(true, {
          silent: false,
          automatic: false,
        });
        assert.equal(restoreCalls, 2, "Manual full sync always runs fresh");
      } finally {
        syncAny.performComprehensiveCloudRestore = origRestore;
        syncAny.pushAllDataToCloud = origPush;
        syncAny.processUnSyncedOperations = origProcess;
        (syncService as any).initializeSync = origInitSync;
        offlineFirstSync.cancelActiveSync();
      }

      // Master open behavior: restored owner -> light (no full restore/push),
      // not-yet-restored account -> silent full.
      {
        let lightRestore = 0;
        let lightPush = 0;
        let initListeners = 0;
        syncAny.performComprehensiveCloudRestore = async () => {
          lightRestore += 1;
          return { itemsCreated: 0, itemsUpdated: 0, errors: [] };
        };
        syncAny.pushAllDataToCloud = async () => {
          lightPush += 1;
          return { totalUploaded: 0, totalSkipped: 0, collections: {}, errors: [] };
        };
        syncAny.processUnSyncedOperations = async () => {};
        (syncService as any).initializeSync = async () => {
          initListeners += 1;
        };
        try {
          const mode = await offlineFirstSync.automaticSyncOnOpen();
          assert.equal(mode, "light", "Ordinary open for restored owner must be light");
          assert.equal(lightRestore, 0, "Light open must not full-restore all collections");
          assert.equal(lightPush, 0, "Light open must not push-compare all collections");
          assert.equal(initListeners, 1, "Light open starts marker listeners");

          await AsyncStorage.clear();
          await dbManager.resetDatabase();
          const uid2 = "user_first_login_full";
          setActiveMockUser(uid2);
          await seedStoredUser(uid2);
          const mode2 = await offlineFirstSync.automaticSyncOnOpen();
          assert.equal(mode2, "full", "First login / not restored must full-sync");
          assert.equal(lightRestore, 1);
          assert.equal(lightPush, 1);
        } finally {
          syncAny.performComprehensiveCloudRestore = origRestore;
          syncAny.pushAllDataToCloud = origPush;
          syncAny.processUnSyncedOperations = origProcess;
          (syncService as any).initializeSync = origInitSync;
          offlineFirstSync.cancelActiveSync();
        }
      }

      // Wiring: automatic callers pass silent, settings manual keeps toast path.
      const authCtxSrc = fs.readFileSync(
        path.join(repoRoot, "src/features/auth/providers/AuthContext.tsx"),
        "utf8",
      );
      assert.equal(
        (authCtxSrc.match(/syncWithFirebase\(/g) || []).length,
        0,
        "AuthContext ordinary open must not trigger full sync (master behavior)",
      );
      assert.ok(authCtxSrc.includes("dispatch(initializeSync())"));
      const settingsSrc = fs.readFileSync(
        path.join(repoRoot, "src/features/settings/hooks/useSettingsScreen.ts"),
        "utf8",
      );
      assert.ok(settingsSrc.includes("silent: false, automatic: false"));
      assert.ok(settingsSrc.includes('showSuccess("Synced with cloud!")'));
    }

    // ── 2. Quarantine owner-bound + adoption validation ──
    {
      await AsyncStorage.clear();
      const uidA = "user_quarantine_a";
      const uidB = "user_quarantine_b";
      const legacyMem: AiMemoryItem = {
        id: "mem_legacy_q",
        content: "Legacy memory only for A",
        category: "preference",
        source: "user",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
      };
      const legacyChat = makeSession(
        "chat_legacy_q",
        "2026-12-20T10:00:00.000Z",
        "Legacy chat only for A",
      );
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([legacyMem]));
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([legacyChat]));
      // No owner keys: unstamped legacy data.

      setActiveMockUser(uidA);
      await seedStoredUser(uidA);
      const cloudMem: AiMemoryItem = {
        id: "mem_cloud_a",
        content: "Cloud memory A",
        category: "habit",
        source: "user",
        createdAt: "2026-12-21T10:00:00.000Z",
        updatedAt: "2026-12-21T10:00:00.000Z",
      };
      const cloudChat = makeSession("chat_cloud_a", "2026-12-21T10:00:00.000Z", "Cloud A");
      await syncAiStateWithCloud({
        deps: {
          readCollection: async (_uid, col) =>
            col === AI_MEMORIES_COLLECTION
              ? [{ ...cloudMem, updatedAtMs: Date.parse(cloudMem.updatedAt), deleted: false }]
              : [sanitizeSessionForCloud(cloudChat)],
          writeDoc: async () => {},
          getSecretContext: async () => emptySecretCtx,
        },
      });
      const quarantinedA = await getQuarantinedAiData(uidA);
      assert.equal(quarantinedA.memories.length, 1, "Unstamped memory quarantined for A");
      assert.equal(quarantinedA.sessions.length, 1, "Unstamped chat quarantined for A");
      assert.equal((await hasPendingUnstampedAiAdoption(uidA)).hasPending, true);

      // Switch to B: A's quarantine is invisible and unadoptable.
      setActiveMockUser(uidB);
      await seedStoredUser(uidB);
      assert.equal(
        (await hasPendingUnstampedAiAdoption(uidB)).hasPending,
        false,
        "B must not see A's quarantined data",
      );
      assert.equal((await getQuarantinedAiData(uidB)).memories.length, 0);
      const writesForB: string[] = [];
      await adoptLocalAiDataForUser(uidB, {
        readCollection: async () => [],
        writeDoc: async (_uid, _col, docId, data) => {
          writesForB.push(`${docId}:${JSON.stringify(data)}`);
        },
        getSecretContext: async () => emptySecretCtx,
      });
      assert.ok(
        !writesForB.join(" ").includes("Legacy memory only for A"),
        "B adoption must never upload A's quarantined memory",
      );
      assert.ok(
        (await getAiMemories()).some((m) => m.id === "mem_cloud_a"),
        "B adoption must not overwrite A's owned active data",
      );
      assert.equal(
        (await getQuarantinedAiData(uidA)).memories.length,
        1,
        "A quarantine survives B's adoption attempt",
      );

      // Back to A: explicit adoption merges and uploads the legacy data.
      setActiveMockUser(uidA);
      await seedStoredUser(uidA);
      const adoptedWrites: string[] = [];
      await adoptLocalAiDataForUser(uidA, {
        readCollection: async (_uid, col) =>
          col === AI_MEMORIES_COLLECTION
            ? [{ ...cloudMem, updatedAtMs: Date.parse(cloudMem.updatedAt), deleted: false }]
            : [sanitizeSessionForCloud(cloudChat)],
        writeDoc: async (_uid, _col, docId) => {
          adoptedWrites.push(docId);
        },
        getSecretContext: async () => emptySecretCtx,
      });
      assert.ok(adoptedWrites.includes("mem_legacy_q"), "A adoption uploads legacy memory");
      assert.ok(adoptedWrites.includes("chat_legacy_q"), "A adoption uploads legacy chat");
      assert.equal((await getQuarantinedAiData(uidA)).memories.length, 0);
      assert.equal(await AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY), uidA);

      // Foreign-owned active data blocks adoption and is left untouched.
      await AsyncStorage.clear();
      setActiveMockUser(uidA);
      await seedStoredUser(uidA);
      await AsyncStorage.setItem(
        `${AI_LEGACY_MEMORIES_QUARANTINE_KEY}:${uidA}`,
        JSON.stringify({ version: 2, ownerUid: uidA, items: [legacyMem] }),
      );
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([cloudMem]));
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, uidB);
      await assert.rejects(
        adoptLocalAiDataForUser(uidA, {
          readCollection: async () => [],
          writeDoc: async () => {},
          getSecretContext: async () => emptySecretCtx,
        }),
        /different account/,
      );
      assert.equal((await getAiMemories())[0].id, "mem_cloud_a");
      assert.equal(
        (await getQuarantinedAiData(uidA)).memories.length,
        1,
        "Refused adoption preserves quarantine",
      );
      void AI_LEGACY_CHATS_QUARANTINE_KEY;
    }

    // ── 3. Delta generation/uid guard before local write/delete ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_delta_b");
      await seedStoredUser("user_delta_b");
      const svc = syncService as any;
      const guard = {
        userId: "user_delta_a",
        authGen: authService.getAuthGeneration(),
        generation: svc.syncGeneration,
      };
      const origInsert = svc.insertLocalDocument;
      const origDelete = svc.deleteLocalDocument;
      let localWrites = 0;
      svc.insertLocalDocument = async () => {
        localWrites += 1;
      };
      svc.deleteLocalDocument = async () => {
        localWrites += 1;
      };
      try {
        await assert.rejects(
          svc.handleRemoteUpdate(
            "transactions",
            "tx_delta_1",
            { id: "tx_delta_1", data: { amount: 10 }, updatedAt: Date.now() },
            guard,
          ),
          /Delta sync cancelled/,
        );
        const deleteOutcome = await svc
          .handleRemoteDelete("transactions", "tx_delta_1", guard)
          .then(() => "resolved", (e: any) => `rejected:${e.message}`);
        assert.match(deleteOutcome, /Delta sync cancelled/);
        assert.equal(localWrites, 0, "Stale delta batch must write/delete nothing locally");
      } finally {
        svc.insertLocalDocument = origInsert;
        svc.deleteLocalDocument = origDelete;
      }
      const deltaSrc = fs
        .readFileSync(
          path.join(repoRoot, "src/infrastructure/sync/syncService.ts"),
          "utf8",
        )
        .replace(/\r\n/g, "\n");
      const deltaBody = deltaSrc.slice(deltaSrc.indexOf("performDeltaSync"));
      assert.ok(
        deltaBody.indexOf("assertSyncGuard(guard)") <
          deltaBody.indexOf("handleRemoteDelete"),
        "Delta guard runs before remote delete handling",
      );
      assert.ok(deltaBody.includes("await this.assertSyncGuard(guard);\n          await this.markers.advance"));
    }

    // ── 4. Restored flag cannot bypass unstamped quarantine ──
    {
      await AsyncStorage.clear();
      await dbManager.resetDatabase();
      const uid = "user_restored_bypass";
      setActiveMockUser(uid);
      await seedStoredUser(uid);
      rawDb.exec("DELETE FROM app_meta;");
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date, sync_status) VALUES ('tx_unstamped_restored', 99, 'expense', 'Unstamped despite restored flag', '2026-12-20T10:00:00.000Z', 'pending');",
      );
      await markCloudDataRestored(uid);
      assert.equal(await hasRestoredCloudData(uid), true);
      const recon = await offlineFirstSync.reconcileLocalOwnerForUser(uid);
      assert.equal(recon.quarantinedUnstamped, true, "Restored flag must not bypass quarantine");
      assert.equal(recon.needsFullRestore, true);
      const row = rawDb
        .prepare("SELECT COUNT(*) AS c FROM transactions WHERE id = 'tx_unstamped_restored'")
        .get() as any;
      assert.equal(Number(row.c), 0, "Unstamped row quarantined/wiped despite restored flag");
      assert.equal(await hasRestoredCloudData(uid), false);
    }

    // ── 5. Secret redaction: pagination, proposal fields, preserve, cleanup ──
    {
      await AsyncStorage.clear();
      await dbManager.resetDatabase();
      rawDb.exec(
        "INSERT INTO wallets (id, name, type, icon, color, initial_balance, is_secret) VALUES ('w_secret_page', 'Hidden Vault Page', 'cash', 'lock', '#000', 1000, 1);",
      );
      const insertTx = rawDb.prepare(
        "INSERT INTO transactions (id, amount, type, account_id, description, note, date) VALUES (?, ?, 'expense', 'w_secret_page', ?, ?, '2026-12-28T10:00:00.000Z')",
      );
      rawDb.exec("BEGIN");
      for (let i = 0; i < 501; i += 1) {
        insertTx.run(
          `tx_secret_page_${i}`,
          100 + i,
          i === 500 ? "Final page secret counterparty" : `Secret spend ${i}`,
          i === 500 ? "Final page secret note" : `note ${i}`,
        );
      }
      rawDb.exec("COMMIT");
      const ctx = await loadSecretWalletRedactionContext();
      assert.ok(
        ctx.secretSnippets.includes("Final page secret counterparty"),
        "Secret context must page past the first 500 transactions",
      );
      assert.equal(ctx.secretTransactionIds?.size, 501, "all secret tx ids paged");

      const secretCtx: SecretWalletRedactionContext = {
        secretWalletIds: new Set(["w_secret_page"]),
        secretWalletNames: ["Hidden Vault Page"],
        secretSnippets: ["Final page secret counterparty"],
        secretAmounts: ["600", "601"],
        secretTransactionIds: new Set(["tx_secret_page_500"]),
      };
      const localSession: AiChatSession = {
        id: "sess_secret_fields",
        title: "Budget review",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:05:00.000Z",
        messages: [
          {
            id: "msg_secret_fields",
            role: "assistant",
            text: "Review ready",
            createdAt: "2026-12-30T10:05:00.000Z",
            proposedActions: [
              {
                id: "prop_fields",
                kind: "update_transaction",
                transactionId: "tx_public_1",
                previousAmount: 600,
                previousDescription: "Final page secret counterparty",
                type: "expense",
                amount: 250,
                description: "Pay Final page secret counterparty",
                categoryId: "cat_1",
                categoryName: "Hidden Vault Page fees",
                budgetId: "bud_1",
                budgetName: "Hidden Vault Page budget",
                accountId: "w_public",
                accountName: "Cash mirror",
                toAccountName: "Final page secret counterparty account",
                date: "2026-12-30",
                note: "via Hidden Vault Page",
              },
              {
                id: "prop_secret_tx",
                kind: "delete_transaction",
                transactionId: "tx_secret_page_500",
                type: "expense",
                amount: 250,
                description: "Delete it",
                accountId: "w_public",
                accountName: "Cash",
                date: "2026-12-30",
              },
            ],
          },
        ],
      };
      const sanitized = sanitizeSessionForCloud(localSession, secretCtx);
      const serialized = JSON.stringify(sanitized);
      for (const secretValue of [
        "Hidden Vault Page",
        "Final page secret counterparty",
        "tx_secret_page_500",
        '"previousAmount":600',
      ]) {
        assert.ok(!serialized.includes(secretValue), `Cloud payload must not contain ${secretValue}`);
      }
      assert.equal(sanitized.messages?.[0].proposedActions?.length, 1, "one cleaned proposal remains");

      // Redacted cloud copy must not overwrite local proposal subfields.
      const remoteRedacted = {
        ...sanitized,
        updatedAt: "2026-12-30T10:10:00.000Z",
        updatedAtMs: Date.parse("2026-12-30T10:10:00.000Z"),
      };
      const mergedBack = mergeAiChatSessions([localSession], [remoteRedacted]);
      const mergedProposal = mergedBack.merged[0].messages[0].proposedActions?.[0] as any;
      assert.equal(mergedProposal.previousDescription, "Final page secret counterparty");
      assert.equal(mergedProposal.previousAmount, 600);
      assert.equal(mergedProposal.categoryName, "Hidden Vault Page fees");
      assert.equal(mergedBack.merged[0].messages[0].proposedActions?.length, 2);

      // Newly-secret: old cloud copies cleaned even when local is not newer.
      await AsyncStorage.clear();
      const uid = "user_secret_cleanup";
      setActiveMockUser(uid);
      await seedStoredUser(uid);
      const mem: AiMemoryItem = {
        id: "mem_now_secret",
        content: "Hidden Vault Page holds the reserve",
        category: "preference",
        source: "user",
        createdAt: "2026-12-29T10:00:00.000Z",
        updatedAt: "2026-12-29T10:00:00.000Z",
      };
      const chat = makeSession(
        "sess_now_secret",
        "2026-12-29T10:00:00.000Z",
        "Hidden Vault Page balance review",
      );
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([mem]));
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, uid);
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([chat]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
      const cloudStore = new Map<string, any>();
      cloudStore.set(`mem:${mem.id}`, {
        ...mem,
        updatedAtMs: Date.parse(mem.updatedAt),
        deleted: false,
      });
      cloudStore.set(`chat:${chat.id}`, sanitizeSessionForCloud(chat));
      const res = await syncAiStateWithCloud({
        deps: {
          readCollection: async (_uid, col) =>
            Array.from(cloudStore.entries())
              .filter(([key]) => key.startsWith(col === AI_MEMORIES_COLLECTION ? "mem:" : "chat:"))
              .map(([, value]) => value),
          writeDoc: async (_uid, col, docId, data) => {
            cloudStore.set(`${col === AI_MEMORIES_COLLECTION ? "mem" : "chat"}:${docId}`, data);
          },
          getSecretContext: async () => secretCtx,
        },
      });
      assert.equal(res?.errors.length, 0, JSON.stringify(res?.errors));
      const cloudJson = JSON.stringify(Array.from(cloudStore.values()));
      assert.ok(!cloudJson.includes("Hidden Vault Page"), "Old secret cloud copies must be cleaned");
      assert.ok(cloudJson.includes(SECRET_REDACTION_PLACEHOLDER));
      assert.equal((await getAiMemories())[0].content, mem.content, "Local memory stays intact");
      assert.ok(
        (await getAiChatSessions())[0].messages[0].text.includes("Hidden Vault Page"),
        "Local chat stays intact",
      );
    }

    // ── 6. Tombstone atomicity, locking, partial chunks, delete during sync ──
    {
      await AsyncStorage.clear();
      const uid = "user_tombstone_atomic";
      setActiveMockUser(uid);
      await seedStoredUser(uid);

      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, `sess_lock_${i}`, uid, Date.now() + i),
        ),
      );
      assert.equal(
        Object.keys(await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY)).length,
        20,
        "Concurrent tombstone records must not lose entries",
      );
      await AsyncStorage.removeItem(AI_CHAT_TOMBSTONES_KEY);

      // Tombstone storage failure keeps the local session and surfaces error.
      const sess = makeSession("sess_atomic_delete", "2026-12-30T10:00:00.000Z");
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([sess]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
      const errors: string[] = [];
      const unsub = subscribeAiCloudSyncError((msg) => errors.push(msg));
      const storageAny = AsyncStorage as any;
      const origSetItem = storageAny.setItem;
      storageAny.setItem = async (key: string, value: string) => {
        if (key === AI_CHAT_TOMBSTONES_KEY) throw new Error("STORAGE_FULL");
        return origSetItem(key, value);
      };
      try {
        const remaining = await deleteAiChatSession(sess.id);
        assert.equal(remaining.length, 1, "Failed tombstone must keep local session");
        assert.equal((await getAiChatSessions()).length, 1);
        assert.ok(errors.some((msg) => msg.includes("STORAGE_FULL")));
      } finally {
        storageAny.setItem = origSetItem;
        unsub();
      }

      // Partial chunk delete: parent first, surviving chunks cannot resurrect.
      const chunked: AiChatSession = {
        ...makeSession("sess_partial_chunk", "2026-12-30T10:00:00.000Z"),
        messages: Array.from({ length: 12 }, (_, i) => ({
          id: `pc_${i}`,
          role: "user" as const,
          text: `Chunk ${i} ${"X".repeat(2500)}`,
          createdAt: "2026-12-30T10:00:00.000Z",
        })),
      };
      const chunkDocs = buildSessionCloudDocs(sanitizeSessionForCloud(chunked), 18_000);
      assert.ok(chunkDocs.length >= 3);
      const partial = reassembleCloudSessions([
        ...chunkDocs.map((d) => d.data as Record<string, any>),
        {
          id: "sess_partial_chunk__chunk_1",
          isChunk: true,
          parentSessionId: "sess_partial_chunk",
          chunkIndex: 1,
          messages: [],
          deleted: true,
          updatedAtMs: Date.now(),
        },
      ]);
      assert.equal(partial[0].deleted, true);
      assert.equal(partial[0].messages?.length, 0, "Partial chunk delete must not resurrect");

      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([chunked]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
      const writeOrder: string[] = [];
      const cloudStore = new Map<string, any>(chunkDocs.map((d) => [d.docId, { ...d.data }]));
      const deleteResult = await deleteAiChatSessionFromCloud(chunked.id, {
        readCollection: async () => Array.from(cloudStore.values()),
        writeDoc: async (_uid, _col, docId, data) => {
          writeOrder.push(docId);
          if (docId.includes("__chunk_")) throw new Error("CHUNK_WRITE_FAIL");
          cloudStore.set(docId, data);
        },
      });
      assert.equal(writeOrder[0], chunked.id, "Parent tombstone is written first");
      assert.equal(deleteResult.cloudDeleted, false);
      assert.ok(
        (await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY))[chunked.id],
        "Partial cloud delete keeps local tombstone for retry",
      );
      const reassembledAfter = reassembleCloudSessions(Array.from(cloudStore.values()));
      assert.equal(reassembledAfter[0].messages?.length, 0);

      // Delete during sync: victim is queued for upload after keep; deleting
      // it during keep's upload must win locally and in cloud.
      await AsyncStorage.clear();
      setActiveMockUser(uid);
      await seedStoredUser(uid);
      const keep = makeSession("sess_keep_sync", "2026-12-30T12:00:00.000Z", "Keep me");
      const victim = makeSession("sess_victim_sync", "2026-12-30T11:00:00.000Z", "Delete me");
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([keep, victim]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
      const syncCloud = new Map<string, any>();
      let deletedDuringSync = false;
      await syncAiStateWithCloud({
        deps: {
          readCollection: async (_uid, col) =>
            col === AI_CHAT_SESSIONS_COLLECTION
              ? [
                  sanitizeSessionForCloud({
                    ...keep,
                    updatedAt: "2026-12-30T10:00:00.000Z",
                  }),
                  sanitizeSessionForCloud({
                    ...victim,
                    updatedAt: "2026-12-30T10:00:00.000Z",
                  }),
                ]
              : [],
          writeDoc: async (_uid, col, docId, data) => {
            syncCloud.set(`${col}:${docId}`, data);
            if (docId === keep.id && !deletedDuringSync) {
              deletedDuringSync = true;
              await deleteAiChatSessionFromCloud(victim.id, {
                readCollection: async () => [],
                writeDoc: async () => {
                  throw new Error("OFFLINE_DELETE_DURING_SYNC");
                },
              });
              await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([keep]));
            }
          },
          getSecretContext: async () => emptySecretCtx,
        },
      });
      assert.ok(deletedDuringSync);
      assert.ok(
        !(await getAiChatSessions()).some((session) => session.id === victim.id),
        "Delete during sync must not resurrect locally",
      );
      const victimCloud = syncCloud.get(`${AI_CHAT_SESSIONS_COLLECTION}:${victim.id}`);
      assert.ok(
        !victimCloud || victimCloud.deleted === true,
        "Delete during sync must not be overwritten by a live upload",
      );
    }

    // ── 7. Direct upload offline: honest failure, durable queue, sign-out ──
    {
      await AsyncStorage.clear();
      const uid = "user_direct_offline";
      setActiveMockUser(uid);
      await seedStoredUser(uid);
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([]));

      const errors: string[] = [];
      const unsub = subscribeAiCloudSyncError((msg) => errors.push(msg));
      (NetInfo as any).fetch = async () => ({ isConnected: false });
      try {
        const sess = makeSession("sess_offline_direct", new Date().toISOString(), "Offline note");
        await saveAiChatSession(sess);
        // Direct upload is fire-and-forget from save; wait for the queue entry.
        let pending = await getPendingAiUploadRetries();
        for (let i = 0; i < 50 && pending.length === 0; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          pending = await getPendingAiUploadRetries();
        }
        assert.equal(pending.length, 1, "Offline direct upload must queue durably");
        assert.equal(pending[0].ownerUid, uid);
        assert.equal((pending[0].payload as AiChatSession)?.id, sess.id);
        assert.ok(
          errors.some((msg) => /offline/i.test(msg) && msg.includes("queued for retry")),
          `Offline failure must surface honestly: ${JSON.stringify(errors)}`,
        );

        const offlineRetry = await retryPendingAiUploads({
          writeDoc: async () => {},
          getSecretContext: async () => emptySecretCtx,
        });
        assert.equal(offlineRetry.succeeded, 0, "Offline retry must not fake success");
        assert.equal(offlineRetry.failed, 1);
        assert.equal((await getPendingAiUploadRetries()).length, 1);

        (NetInfo as any).fetch = async () => ({ isConnected: true });
        const writes: string[] = [];
        const onlineRetry = await retryPendingAiUploads({
          writeDoc: async (_uid, _col, docId) => {
            writes.push(docId);
          },
          getSecretContext: async () => emptySecretCtx,
        });
        assert.equal(onlineRetry.succeeded, 1);
        assert.ok(writes.includes(sess.id));
        assert.equal((await getPendingAiUploadRetries()).length, 0);
      } finally {
        (NetInfo as any).fetch = origNetFetch;
        unsub();
      }

      // Sign-out wipe preserves owner-bound queue/quarantine/tombstones.
      const preserved = makeSession("sess_preserved_signout", "2026-12-30T10:00:00.000Z");
      await recordPendingAiUploadRetry("chat", preserved.id, "offline", {
        ownerUid: uid,
        payload: preserved,
      });
      await AsyncStorage.setItem(
        `${AI_LEGACY_CHATS_QUARANTINE_KEY}:${uid}`,
        JSON.stringify({ version: 2, ownerUid: uid, items: [preserved] }),
      );
      await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, "sess_tomb_signout", uid);
      await (authService as any).wipeUserScopedLocalState();
      assert.equal((await getPendingAiUploadRetries()).length, 1, "Retry queue survives sign-out wipe");
      assert.equal((await getQuarantinedAiData(uid)).sessions.length, 1);
      assert.ok((await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY))["sess_tomb_signout"]);
      const summary = await getUnsyncedAiSummary(uid);
      assert.equal(summary.pendingUploads, 1);
      assert.equal(summary.pendingDeletes, 1);
      const otherSummary = await getUnsyncedAiSummary("someone_else");
      assert.equal(otherSummary.pendingUploads, 0);
      assert.equal(otherSummary.pendingDeletes, 0);

      const settingsSrc = fs.readFileSync(
        path.join(repoRoot, "src/features/settings/hooks/useSettingsScreen.ts"),
        "utf8",
      );
      assert.ok(settingsSrc.includes('"Unsynced changes"'));
      assert.ok(settingsSrc.includes('"Sync Now"'));
      assert.ok(settingsSrc.includes('"Sign Out Anyway"'));
      assert.ok(settingsSrc.includes("preserved on this device for your account"));
    }

    console.log("PASS: Sync holes and notification tests passed");
  } finally {
    (NetInfo as any).fetch = origNetFetch;
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    (authService as any).getAuth = origGetAuth;
    rawDb.close();
  }
}

if (require.main === module) {
  runSyncHolesAndNotificationTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

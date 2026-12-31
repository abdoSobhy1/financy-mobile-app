/**
 * Behavioral regression tests for:
 * 1. Security / Sync Holes:
 *    - Unstamped legacy DB + login uploads nothing without explicit adoption
 *    - Account switch mid-sync produces zero cross-account writes (financial + AI)
 *    - Pending failed wipe blocks sync until wipe retry succeeds
 *    - Client cannot self-grant owner via Firestore rules or Worker users/{uid}
 * 2. Chat / Memory Cloud Sync:
 *    - Offline delete persists durable tombstone until cloud ack; never resurrects
 *    - Unstamped legacy chat/memory never uploads to next login without adoption
 *    - 30 sessions survive sync (local & cloud limits aligned; sessions 26-30 kept)
 *    - 80-message long chat chunks cleanly & upload failure surfaces as sync error (never fake success)
 *    - Secret-wallet content excluded/redacted from cloud payload while local stays unchanged
 *    - Guest: zero chat/memory cloud sync, nothing under anonymous UID
 * 3. Light Liquid Glass:
 *    - Light drawer uses opaque readable surface (no bleed-through)
 *    - Light surface opacity tiers are consistent and readable per surface type
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { authService } from "../../src/features/auth/services/authService";
import {
  AUTH_PENDING_WIPE_KEY,
  AUTH_SESSION_KEY,
} from "../../src/features/auth/services/authSessionStorage";
import { offlineFirstSync } from "../../src/infrastructure/sync/OfflineFirstSync";
import { syncService } from "../../src/infrastructure/sync/syncService";
import {
  AI_CHAT_SESSIONS_COLLECTION,
  AI_CHAT_TOMBSTONES_KEY,
  AI_MEMORIES_COLLECTION,
  AI_MEMORY_TOMBSTONES_KEY,
  SECRET_REDACTION_PLACEHOLDER,
  adoptLocalAiDataForUser,
  buildSessionCloudDocs,
  deleteAiChatSessionFromCloud,
  deleteAiMemoryFromCloud,
  getPendingAiUploadRetries,
  getQuarantinedAiData,
  hasPendingUnstampedAiAdoption,
  loadLocalTombstones,
  loadSecretWalletRedactionContext,
  mergeAiChatSessions,
  mergeAiMemories,
  reassembleCloudSessions,
  reportDirectAiUploadFailure,
  retryPendingAiUploads,
  sanitizeSessionForCloud,
  subscribeAiCloudSyncError,
  syncAiStateWithCloud,
  type SecretWalletRedactionContext,
} from "../../src/features/analysis/services/aiCloudSyncService";
import {
  AI_CHAT_OWNER_KEY,
  CHAT_SESSIONS_KEY,
  getAiChatSessions,
  MAX_STORED_SESSIONS,
  saveAiChatSession,
  type AiChatSession,
} from "../../src/features/analysis/services/aiChatService";
import {
  AI_MEMORIES_OWNER_KEY,
  AI_MEMORY_STORAGE_KEY,
  addAiMemory,
  getAiMemories,
  type AiMemoryItem,
} from "../../src/features/analysis/services/aiMemoryService";
import { deriveAccentDesignTokens } from "../../src/shared/utils/colors";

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

export async function runSecurityAiSyncLightGlassTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);
  await runDatabaseMigrations(adapter);

  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  const origGetAuth = (authService as any).getAuth;

  try {
    dbManager.db = adapter;
    dbManager.isInitialized = true;

    // ── TEST 1: Unstamped legacy DB + login uploads NOTHING without explicit adoption ──
    {
      await AsyncStorage.clear();
      await runDatabaseMigrations(adapter);
      // Leave app_meta.owner_uid UNSTAMPED (null), seed pending local tx + unstamped sync_log
      rawDb.exec("DELETE FROM app_meta;");
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date, sync_status) VALUES ('legacy_tx_1', 250, 'expense', 'Legacy Guest Spend', '2026-12-20T10:00:00.000Z', 'pending');",
      );
      rawDb.exec(
        "INSERT INTO sync_log (table_name, record_id, operation, payload, created_at, is_processed, retry_count, owner_uid) VALUES ('transactions', 'legacy_tx_1', 'insert', '{\"amount\":250}', 1700000000000, 0, 0, NULL);",
      );

      setActiveMockUser("real_user_A", false, false);
      await seedStoredUser("real_user_A", false);

      const uploadedDocs: any[] = [];
      const origSyncLocal = (syncService as any).syncLocalChanges;
      const origGetAllDocs = (syncService as any).getAllDocumentsFromCollection;
      const origInitSync = (syncService as any).initializeSync;
      (syncService as any).syncLocalChanges = async (...args: any[]) => {
        uploadedDocs.push(args);
      };
      (syncService as any).getAllDocumentsFromCollection = async () => [];
      (syncService as any).initializeSync = async () => {};

      try {
        // Login via saveSession -> must quarantine/wipe unstamped DB before claiming it
        await (authService as any).saveSession({
          uid: "real_user_A",
          email: "real_user_A@financy.app",
          displayName: "A",
          emailVerified: true,
          isGuest: false,
        });
        await offlineFirstSync.syncWithFirebase(true);
      } finally {
        (syncService as any).syncLocalChanges = origSyncLocal;
        (syncService as any).getAllDocumentsFromCollection = origGetAllDocs;
        (syncService as any).initializeSync = origInitSync;
      }

      assert.equal(
        uploadedDocs.length,
        0,
        "Unstamped legacy DB + login must upload ZERO un-adopted rows to the real account",
      );
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions WHERE id='legacy_tx_1'").get() as any).c,
        0,
        "Unstamped legacy row must be wiped/quarantined on real account login",
      );

      // Also directly test reconcileLocalOwnerForUser when DB was NOT wiped by saveSession
      rawDb.exec("DELETE FROM app_meta;");
      await AsyncStorage.removeItem("financy_local_cloud_owner_v1");
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date, sync_status) VALUES ('legacy_tx_2', 99, 'expense', 'Direct Unstamped', '2026-12-20T10:00:00.000Z', 'pending');",
      );
      const recon = await offlineFirstSync.reconcileLocalOwnerForUser("real_user_A");
      assert.equal(recon.quarantinedUnstamped, true, "reconcileLocalOwnerForUser must quarantine unstamped DB");
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions WHERE id='legacy_tx_2'").get() as any).c,
        0,
        "Quarantined unstamped DB must have zero leftover rows",
      );

      // Directly test processSingleOperation refuses unstamped (owner_uid: null) outbox row
      const directUploads: any[] = [];
      (syncService as any).syncLocalChanges = async (...args: any[]) => {
        directUploads.push(args);
      };
      try {
        await (offlineFirstSync as any).processSingleOperation(
          {
            log_id: 777,
            table_name: "transactions",
            record_id: "unstamped_row",
            operation: "insert",
            payload: JSON.stringify({ amount: 50 }),
            created_at: Date.now(),
            is_processed: false,
            retry_count: 0,
            owner_uid: null,
          },
          "real_user_A",
        );
      } finally {
        (syncService as any).syncLocalChanges = origSyncLocal;
      }
      assert.equal(directUploads.length, 0, "Unstamped sync_log row (owner_uid=null) must never upload");
    }

    // ── TEST 2: Account switch mid-sync writes ZERO cross-account data (financial + AI) ──
    {
      await AsyncStorage.clear();
      await runDatabaseMigrations(adapter);
      await dbManager.setLocalOwnerUid("user_A");
      setActiveMockUser("user_A", false, false);
      await seedStoredUser("user_A", false);

      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date, sync_status) VALUES ('tx_A1', 100, 'expense', 'User A Spend 1', '2026-12-28T10:00:00.000Z', 'pending');",
      );
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date, sync_status) VALUES ('tx_A2', 200, 'expense', 'User A Spend 2', '2026-12-28T11:00:00.000Z', 'pending');",
      );

      const writesByUid: Array<{ uid: string; docId: string }> = [];
      const origSyncLocal = (syncService as any).syncLocalChanges;
      const origGetAllDocs = (syncService as any).getAllDocumentsFromCollection;
      (syncService as any).getAllDocumentsFromCollection = async () => [];
      (syncService as any).syncLocalChanges = async (
        _col: any,
        _op: any,
        docId: string,
        _data: any,
        expectedUid?: string,
      ) => {
        const currentUid = await authService.requireUserIdAsync();
        if (expectedUid && currentUid !== expectedUid) {
          throw new Error("Sync aborted: active account changed before upload");
        }
        writesByUid.push({ uid: currentUid, docId });
        // Simulate account switching from user_A -> user_B right after the first doc upload!
        setActiveMockUser("user_B", false, false);
        await seedStoredUser("user_B", false);
        (authService as any).authGeneration += 1;
      };

      try {
        await assert.rejects(
          () => offlineFirstSync.pushAllDataToCloud(true),
          /Sync cancelled|account/i,
          "Account switch mid-sync must cancel remaining uploads",
        );
      } finally {
        (syncService as any).syncLocalChanges = origSyncLocal;
        (syncService as any).getAllDocumentsFromCollection = origGetAllDocs;
      }

      assert.ok(
        writesByUid.every((w) => w.uid === "user_A"),
        `ZERO writes may ever target user_B during user_A sync: ${JSON.stringify(writesByUid)}`,
      );
      assert.equal(writesByUid.length, 1, "Second item from user_A must NOT upload under user_B");

      // Same mid-sync switch test for AI Chat/Memory sync!
      await AsyncStorage.clear();
      setActiveMockUser("user_A", false, false);
      await seedStoredUser("user_A", false);
      const userAMemories: AiMemoryItem[] = [
        { id: "mA1", content: "Memory A1", category: "preference", source: "user", createdAt: "2026-12-28T10:00:00.000Z", updatedAt: "2026-12-28T10:00:00.000Z" },
        { id: "mA2", content: "Memory A2", category: "preference", source: "user", createdAt: "2026-12-28T11:00:00.000Z", updatedAt: "2026-12-28T11:00:00.000Z" },
      ];
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify(userAMemories));
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, "user_A");

      const aiWrites: Array<{ targetUid: string; activeUid: string; docId: string }> = [];
      await assert.rejects(
        () =>
          syncAiStateWithCloud({
            deps: {
              readCollection: async () => [],
              getSecretContext: async () => ({
                secretWalletIds: new Set(),
                secretWalletNames: [],
                secretSnippets: [],
              }),
              writeDoc: async (uid, _col, docId) => {
                const activeUid = await authService.requireUserIdAsync();
                aiWrites.push({ targetUid: uid, activeUid, docId });
                // Switch account mid-sync after first write
                setActiveMockUser("user_B", false, false);
                await seedStoredUser("user_B", false);
                (authService as any).authGeneration += 1;
              },
            },
          }),
        /AI sync cancelled/i,
      );
      assert.ok(
        aiWrites.every((w) => w.targetUid === "user_A" && w.activeUid === "user_A"),
        "Mid-sync account switch must write ZERO AI docs cross-account",
      );
      assert.equal(aiWrites.length, 1);
    }

    // ── TEST 3: Pending failed wipe blocks sync until wipe retry succeeds ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_wipe_test", false, false);
      await seedStoredUser("user_wipe_test", false);
      await AsyncStorage.setItem(
        AUTH_PENDING_WIPE_KEY,
        JSON.stringify({ reason: "sign_out", createdAt: Date.now() }),
      );

      assert.equal(
        await authService.isCloudSyncAllowedAsync(),
        false,
        "isCloudSyncAllowedAsync must return false while pending wipe exists",
      );

      const origResetDb = dbManager.resetDatabase.bind(dbManager);
      let wipeFails = true;
      dbManager.resetDatabase = async () => {
        if (wipeFails) throw new Error("LOCKED_DB_WIPE_FAIL");
        await origResetDb();
      };

      const origRestore = (offlineFirstSync as any).performComprehensiveCloudRestore;
      let restoreCalls = 0;
      (offlineFirstSync as any).performComprehensiveCloudRestore = async () => {
        restoreCalls += 1;
        return { itemsCreated: 0, itemsUpdated: 0, errors: [] };
      };

      try {
        await assert.rejects(
          () => offlineFirstSync.syncWithFirebase(true),
          /LOCKED_DB_WIPE_FAIL/,
          "syncWithFirebase must retry pending wipe first and surface error instead of syncing over it",
        );
        assert.equal(restoreCalls, 0, "Cloud restore/sync must NOT run while wipe retry fails");

        // Also AI cloud sync must be blocked while pending wipe exists
        let aiReadCalls = 0;
        const aiBlocked = await syncAiStateWithCloud({
          deps: {
            readCollection: async () => {
              aiReadCalls += 1;
              return [];
            },
            writeDoc: async () => {},
          },
        });
        assert.equal(aiBlocked, null, "AI sync must not run while pending wipe exists");
        assert.equal(aiReadCalls, 0);

        // Once wipe succeeds on retry, pending marker clears!
        wipeFails = false;
        const retried = await authService.completePendingAuthWipeIfNeeded();
        assert.equal(retried, true);
        assert.equal(await authService.hasPendingAuthWipe(), false);
      } finally {
        dbManager.resetDatabase = origResetDb;
        (offlineFirstSync as any).performComprehensiveCloudRestore = origRestore;
      }
    }

    // ── TEST 4: Unconditional Firestore rules & client security test (zero worker dependency) ──
    {
      const rulesSrc = fs.readFileSync(path.join(repoRoot, "firestore-rules.txt"), "utf8");

      // 4a. entitlements/{userId} MUST deny ALL client writes unconditionally (no UID allowlist!)
      const entMatch = rulesSrc.match(/match\s+\/entitlements\/\{userId\}\s*\{([\s\S]*?)\}/);
      assert.ok(entMatch, "entitlements/{userId} rule must exist in firestore-rules.txt");
      assert.ok(
        /allow\s+read\s*:\s*if\s+isOwner\(userId\)\s*;/.test(entMatch[1]),
        "entitlements/{userId} must allow read only for own userId",
      );
      assert.ok(
        /allow\s+write\s*:\s*if\s+false\s*;/.test(entMatch[1]),
        "entitlements/{userId} MUST strictly set `allow write: if false;`",
      );
      assert.ok(
        !/allow\s+(?:create|update|delete)\s*:/i.test(entMatch[1]),
        "entitlements/{userId} must not contain any create/update/delete allowance",
      );
      assert.ok(
        !rulesSrc.includes("C8hK8G3O6JNzGzeTz0NwXqXnEMW2"),
        "Removed fixed admin/ledger UID must NOT appear anywhere in firestore-rules.txt",
      );

      // 4b. users/{userId} MUST block client create/update of ALL 7 privileged fields & block delete
      const usersMatch = rulesSrc.match(/match\s+\/users\/\{userId\}\s*\{([\s\S]*?)\}/);
      assert.ok(usersMatch, "users/{userId} rule must exist");
      assert.ok(
        /allow\s+create\s*:\s*if\s+isOwner\(userId\)\s*&&\s*hasNoPrivilegedFields\(request\.resource\.data\)\s*;/.test(
          usersMatch[1],
        ),
        "users/{userId} create must enforce hasNoPrivilegedFields",
      );
      assert.ok(
        /allow\s+update\s*:\s*if\s+isOwner\(userId\)\s*&&\s*doesNotTouchPrivilegedFields\(\)\s*;/.test(
          usersMatch[1],
        ),
        "users/{userId} update must enforce doesNotTouchPrivilegedFields",
      );
      assert.ok(
        /allow\s+delete\s*:\s*if\s+false\s*;/.test(usersMatch[1]),
        "users/{userId} must deny delete to prevent delete+recreate privilege bypass",
      );
      assert.ok(
        !usersMatch[1].includes("match /{document=**}"),
        "users/{userId} must NOT contain a nested recursive wildcard (rules v2 zero-segment bypass)",
      );

      for (const privField of [
        "role",
        "tier",
        "unlimitedOcr",
        "isUnlimited",
        "entitlements",
        "quota",
        "dailyLimit",
      ]) {
        assert.ok(
          rulesSrc.includes(`'${privField}'`),
          `firestore-rules.txt must explicitly protect privileged field '${privField}'`,
        );
      }

      // 4c. Subcollection allowlist is strictly 2 segments below users/{userId} and excludes entitlements
      const subcolMatch = rulesSrc.match(
        /match\s+\/users\/\{userId\}\/\{collectionName\}\/\{docId\}\s*\{([\s\S]*?)\}/,
      );
      assert.ok(subcolMatch, "Explicit 2-segment subcollection rule must exist");
      assert.ok(
        !subcolMatch[1].includes("'entitlements'"),
        "Subcollection allowlist must NOT include 'entitlements'",
      );

      // 4d. Default catch-all denies read & write
      const catchAllMatch = rulesSrc.match(/match\s+\/\{document=\*\*\}\s*\{([\s\S]*?)\}/);
      assert.ok(catchAllMatch, "Default catch-all deny rule must exist");
      assert.ok(
        /allow\s+read,\s*write\s*:\s*if\s+false\s*;/.test(catchAllMatch[1]),
        "Default catch-all must deny all unmatched reads and writes",
      );

      // 4e. Client entitlement service NEVER attempts to write Firestore entitlements/{uid} directly
      const ocrEntitlementSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "receipts", "services", "ocrRateLimitService.ts"),
        "utf8",
      );
      assert.ok(
        !/setDoc\([^)]*entitlements/i.test(ocrEntitlementSrc) &&
          !/updateDoc\([^)]*entitlements/i.test(ocrEntitlementSrc),
        "Client ocrRateLimitService must NEVER directly write Firestore entitlements/{uid}",
      );
    }

    // ── TEST 5: Offline delete persists durable tombstone until cloud ack & never resurrects ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_tomb", false, false);
      await seedStoredUser("user_tomb", false);

      const mem1: AiMemoryItem = {
        id: "mem_del_offline",
        content: "Offline deleted memory",
        category: "preference",
        source: "user",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
      };
      const sess1: AiChatSession = {
        id: "chat_del_offline",
        title: "Offline deleted chat",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
        messages: [
          { id: "u1", role: "user", text: "Delete me offline", createdAt: "2026-12-20T10:00:00.000Z" },
        ],
      };

      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([mem1]));
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, "user_tomb");
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([sess1]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, "user_tomb");

      // Simulate offline delete (writeDoc fails)
      await deleteAiMemoryFromCloud("mem_del_offline", {
        writeDoc: async () => {
          throw new Error("OFFLINE");
        },
      });
      await deleteAiChatSessionFromCloud("chat_del_offline", {
        writeDoc: async () => {
          throw new Error("OFFLINE");
        },
      });

      const memTombs = await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY);
      const chatTombs = await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY);
      assert.ok(memTombs["mem_del_offline"], "Offline memory delete must persist local tombstone");
      assert.ok(chatTombs["chat_del_offline"], "Offline chat delete must persist local tombstone");

      // Remove from local lists as deleteAiMemory/deleteAiChatSession does
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, "[]");
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, "[]");

      // Now come back online: cloud STILL has the old non-deleted copies!
      const cloudTombstoneWrites: Array<{ col: string; id: string; deleted?: boolean }> = [];
      const res = await syncAiStateWithCloud({
        deps: {
          readCollection: async (_uid, col) => {
            if (col === AI_MEMORIES_COLLECTION) {
              return [{ ...mem1, updatedAtMs: Date.parse(mem1.updatedAt), deleted: false }];
            }
            return [{ ...sess1, updatedAtMs: Date.parse(sess1.updatedAt), deleted: false }];
          },
          writeDoc: async (_uid, col, docId, data) => {
            cloudTombstoneWrites.push({ col, id: docId, deleted: data.deleted });
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
          }),
        },
      });

      assert.equal(res?.errors.length, 0);
      assert.equal((await getAiMemories()).length, 0, "Offline-deleted memory must NEVER resurrect on sync");
      assert.equal((await getAiChatSessions()).length, 0, "Offline-deleted chat must NEVER resurrect on sync");
      assert.ok(
        cloudTombstoneWrites.some((w) => w.col === AI_MEMORIES_COLLECTION && w.id === "mem_del_offline" && w.deleted === true),
        "Sync must propagate memory tombstone to cloud",
      );
      assert.ok(
        cloudTombstoneWrites.some((w) => w.col === AI_CHAT_SESSIONS_COLLECTION && w.id === "chat_del_offline" && w.deleted === true),
        "Sync must propagate chat tombstone to cloud",
      );
      assert.equal(
        Object.keys(await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY)).length,
        0,
        "Memory tombstone cleared ONLY after cloud ack",
      );
      assert.equal(
        Object.keys(await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY)).length,
        0,
        "Chat tombstone cleared ONLY after cloud ack",
      );
    }

    // ── TEST 6: Unstamped legacy chat/memory never uploads to next login + Guest syncs nothing ──
    {
      await AsyncStorage.clear();
      // Seed unstamped legacy chats & memories (NO owner keys set)
      const unstampedMem: AiMemoryItem = {
        id: "mem_unstamped",
        content: "Unstamped legacy memory",
        category: "preference",
        source: "user",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
      };
      const unstampedChat: AiChatSession = {
        id: "chat_unstamped",
        title: "Unstamped legacy chat",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
        messages: [{ id: "m1", role: "user", text: "Hello", createdAt: "2026-12-20T10:00:00.000Z" }],
      };
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([unstampedMem]));
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([unstampedChat]));

      setActiveMockUser("new_login_uid", false, false);
      await seedStoredUser("new_login_uid", false);

      const uploaded: any[] = [];
      await syncAiStateWithCloud({
        deps: {
          readCollection: async () => [],
          writeDoc: async (uid, col, docId) => {
            uploaded.push({ uid, col, docId });
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
          }),
        },
      });
      assert.equal(uploaded.length, 0, "Unstamped legacy chat/memory must NEVER upload to next login");

      // Guest / anonymous user must NEVER read or write AI cloud sync
      setActiveMockUser("anon_uid_123", true, true);
      await seedStoredUser("guest", true);
      let guestCloudCalls = 0;
      const guestRes = await syncAiStateWithCloud({
        deps: {
          readCollection: async () => {
            guestCloudCalls += 1;
            return [];
          },
          writeDoc: async () => {
            guestCloudCalls += 1;
          },
        },
      });
      assert.equal(guestRes, null);
      assert.equal(guestCloudCalls, 0, "Guest/anonymous user must never trigger AI cloud sync");
    }

    // ── TEST 7: 30 sessions survive sync (sessions 26-30 are never silently dropped) ──
    {
      assert.equal(MAX_STORED_SESSIONS, 30);
      const thirtySessions: AiChatSession[] = Array.from({ length: 30 }, (_, i) => {
        const ts = new Date(Date.parse("2026-12-01T00:00:00.000Z") + i * 3600_000).toISOString();
        return {
          id: `sess_${i + 1}`,
          title: `Session ${i + 1}`,
          periodFilter: "This Month",
          language: "en",
          createdAt: ts,
          updatedAt: ts,
          messages: [{ id: `m_${i + 1}`, role: "user", text: `Msg ${i + 1}`, createdAt: ts }],
        };
      });
      const remote30 = thirtySessions.map((s) => sanitizeSessionForCloud(s));
      const merged30 = mergeAiChatSessions([], remote30);
      assert.equal(merged30.merged.length, 30, "All 30 chat sessions (including 26-30) must survive sync");
      assert.ok(merged30.merged.some((s) => s.id === "sess_1"), "Oldest session (#30) must not be dropped");
    }

    // ── TEST 8: 80-message long chat chunks cleanly & upload failure surfaces as sync error ──
    {
      const longMessages = Array.from({ length: 80 }, (_, i) => ({
        id: `long_m_${i}`,
        role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        text: `Message ${i}: ${"A".repeat(1200)}`,
        createdAt: new Date(Date.parse("2026-12-30T10:00:00.000Z") + i * 1000).toISOString(),
      }));
      const longSession: AiChatSession = {
        id: "sess_long_80",
        title: "Long 80-message chat",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T11:00:00.000Z",
        messages: longMessages,
      };
      const sanitizedLong = sanitizeSessionForCloud(longSession);
      assert.equal(sanitizedLong.messages?.length, 80, "All 80 messages preserved in cloud sanitization");

      // Chunking with tight doc budget splits and reassembles all 80 messages faithfully
      const docs = buildSessionCloudDocs(sanitizedLong, 32_000);
      assert.ok(docs.length > 2, `Oversized 80-message chat must chunk into multiple docs, got ${docs.length}`);
      const reassembled = reassembleCloudSessions(docs.map((d) => d.data));
      assert.equal(reassembled.length, 1);
      assert.equal(reassembled[0].messages?.length, 80, "Reassembled chunked chat must restore all 80 messages");
      assert.equal(reassembled[0].messages?.[79].id, "long_m_79");

      // Upload failure MUST surface in `result.errors` (never fake success!)
      await AsyncStorage.clear();
      setActiveMockUser("user_long_err", false, false);
      await seedStoredUser("user_long_err", false);
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([longSession]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, "user_long_err");

      const failedSync = await syncAiStateWithCloud({
        deps: {
          maxDocBytes: 32_000,
          readCollection: async () => [],
          writeDoc: async (_uid, _col, docId) => {
            if (docId.includes("__chunk_1")) {
              throw new Error("FIRESTORE_QUOTA_OR_SIZE_ERR");
            }
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
          }),
        },
      });
      assert.ok(
        failedSync && failedSync.errors.length > 0 && failedSync.errors.some((e) => e.includes("FIRESTORE_QUOTA_OR_SIZE_ERR")),
        "Long-chat upload failure MUST surface as a sync error, never fake success",
      );
    }

    // ── TEST 9: Secret-wallet content absent from cloud payload while local stays unchanged ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_secret_test", false, false);
      await seedStoredUser("user_secret_test", false);

      const secretCtx: SecretWalletRedactionContext = {
        secretWalletIds: new Set(["w_secret_vault"]),
        secretWalletNames: ["Gold Reserve Vault"],
        secretSnippets: ["Swiss bullion deposit"],
      };

      const localSecretMemory: AiMemoryItem = {
        id: "mem_secret_1",
        content: "Keep savings in Gold Reserve Vault",
        category: "wallet_rule",
        source: "user",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:00:00.000Z",
      };
      const localPublicMemory: AiMemoryItem = {
        id: "mem_public_1",
        content: "Link coffee expenses to Food budget",
        category: "budget_rule",
        source: "user",
        createdAt: "2026-12-30T10:01:00.000Z",
        updatedAt: "2026-12-30T10:01:00.000Z",
      };

      const localSecretChat: AiChatSession = {
        id: "sess_with_secret",
        title: "Gold Reserve Vault balance check",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:05:00.000Z",
        messages: [
          {
            id: "sm1",
            role: "user",
            text: "How much is in Gold Reserve Vault after Swiss bullion deposit?",
            createdAt: "2026-12-30T10:00:00.000Z",
          },
          {
            id: "sm2",
            role: "assistant",
            text: "Your Gold Reserve Vault has your Swiss bullion deposit recorded.",
            highlights: [{ label: "Gold Reserve Vault", value: "50,000 EGP" }],
            proposedActions: [
              {
                id: "prop_secret",
                kind: "add_transaction",
                type: "expense",
                amount: 1000,
                description: "Swiss bullion deposit",
                accountId: "w_secret_vault",
                accountName: "Gold Reserve Vault",
                date: "2026-12-30",
              },
            ],
            createdAt: "2026-12-30T10:05:00.000Z",
          },
        ],
      };

      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([localSecretMemory, localPublicMemory]));
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, "user_secret_test");
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([localSecretChat]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, "user_secret_test");

      const cloudWrites: Array<{ col: string; docId: string; payload: string }> = [];
      await syncAiStateWithCloud({
        deps: {
          readCollection: async () => [],
          writeDoc: async (_uid, col, docId, data) => {
            cloudWrites.push({ col, docId, payload: JSON.stringify(data) });
          },
          getSecretContext: async () => secretCtx,
        },
      });

      const allCloudJson = cloudWrites.map((w) => w.payload).join("\n");
      assert.ok(!allCloudJson.includes("Gold Reserve Vault"), "Secret wallet name must NEVER appear in cloud payload");
      assert.ok(!allCloudJson.includes("Swiss bullion deposit"), "Secret transaction snippet must NEVER appear in cloud payload");
      assert.ok(!allCloudJson.includes("w_secret_vault"), "Secret wallet ID must NEVER appear in cloud payload");
      assert.ok(allCloudJson.includes("Link coffee expenses to Food budget"), "Non-secret memory still syncs normally");

      // Local AsyncStorage must stay 100% unchanged!
      const localChatsAfter = await getAiChatSessions();
      assert.ok(
        localChatsAfter[0].title.includes("Gold Reserve Vault") &&
          localChatsAfter[0].messages[0].text.includes("Swiss bullion deposit"),
        "Local chat content must stay completely unchanged after cloud redaction",
      );
      const localMemsAfter = await getAiMemories();
      assert.ok(
        localMemsAfter.some((m) => m.id === "mem_secret_1"),
        "Local secret memory must stay intact on device",
      );
    }

    // ── TEST 10: Light Liquid Glass drawer & surfaces are readable and consistent ──
    {
      const light = deriveAccentDesignTokens("#0D7A55", false);
      const extractAlpha = (rgba: string): number => {
        const m = rgba.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
        return m ? Number(m[1]) : 1;
      };

      assert.ok(extractAlpha(light.glass.regularVeil) >= 0.70, `Light regularVeil must be readable (>=0.70), got ${light.glass.regularVeil}`);
      assert.equal(light.glass.dockOverlay, light.glass.regularVeil, "Dock overlay and regularVeil must match for same floating surface type");
      assert.ok(extractAlpha(light.glass.contentSurface) >= 0.85, `Light contentSurface must be readable (>=0.85), got ${light.glass.contentSurface}`);
      assert.ok(extractAlpha(light.glass.contentSurfaceElevated) >= 0.90, `Light contentSurfaceElevated must be readable (>=0.90), got ${light.glass.contentSurfaceElevated}`);
      assert.ok(extractAlpha(light.glass.modalSurface) >= 0.95, `Light modalSurface must be readable (>=0.95), got ${light.glass.modalSurface}`);

      const themeSrc = fs.readFileSync(path.join(repoRoot, "src", "shared", "theme", "ThemeProvider.tsx"), "utf8");
      assert.ok(
        !themeSrc.includes("colors.surfaceVariant = glass.inset;"),
        "ThemeProvider Light Mode must NOT assign near-transparent glass.inset to colors.surfaceVariant (breaks AiChatDrawer readability)",
      );

      const drawerSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "analysis", "components", "AiChatDrawer.tsx"),
        "utf8",
      );
      assert.ok(
        drawerSrc.includes('!colors.surfaceVariant.startsWith("rgba(")'),
        "AiChatDrawer must enforce an opaque background in Light Mode so background never bleeds through text",
      );
    }

    // ── TEST 11: Unstamped wallet (with balance), category, and modified settings + login upload NOTHING ──
    {
      const cases: Array<{ label: string; seedSql: string; checkSql: string }> = [
        {
          label: "wallet with balance",
          seedSql:
            "INSERT INTO wallets (id, name, type, icon, color, initial_balance, sync_status) VALUES ('w_old', 'Old Savings', 'bank', 'wallet', '#000', 15000, 'pending');",
          checkSql: "SELECT COUNT(*) AS c FROM wallets WHERE id='w_old'",
        },
        {
          label: "custom category",
          seedSql:
            "INSERT INTO categories (id, name, type, color, icon, sync_status) VALUES ('cat_old', 'Old Cat', 'expense', '#111', 'tag', 'pending');",
          checkSql: "SELECT COUNT(*) AS c FROM categories WHERE id='cat_old'",
        },
        {
          label: "modified settings",
          seedSql:
            "UPDATE settings SET currency = 'EGP', billing_period_start_day = 25, sync_updated_at = 1700000000000, sync_status = 'pending' WHERE id = 'default';",
          checkSql:
            "SELECT COUNT(*) AS c FROM settings WHERE id='default' AND currency='EGP'",
        },
      ];

      for (const tc of cases) {
        await AsyncStorage.clear();
        await dbManager.resetDatabase();
        rawDb.exec("DELETE FROM app_meta;");
        rawDb.exec(tc.seedSql);

        const inspect = await dbManager.inspectUnstampedLocalData();
        assert.equal(inspect.ready, true, `${tc.label}: DB should be ready`);
        assert.equal(inspect.hasData, true, `${tc.label}: inspectUnstampedLocalData must detect unstamped row`);

        setActiveMockUser("user_first_login", false, false);
        await seedStoredUser("user_first_login", false);

        const uploaded: any[] = [];
        const origSyncLocal = (syncService as any).syncLocalChanges;
        const origGetAllDocs = (syncService as any).getAllDocumentsFromCollection;
        const origInitSync = (syncService as any).initializeSync;
        (syncService as any).syncLocalChanges = async (...args: any[]) => {
          uploaded.push(args);
        };
        (syncService as any).getAllDocumentsFromCollection = async () => [];
        (syncService as any).initializeSync = async () => {};

        try {
          await (authService as any).saveSession({
            uid: "user_first_login",
            email: "user_first_login@financy.app",
            displayName: "First Login",
            emailVerified: true,
            isGuest: false,
          });
          await offlineFirstSync.syncWithFirebase(true);
        } finally {
          (syncService as any).syncLocalChanges = origSyncLocal;
          (syncService as any).getAllDocumentsFromCollection = origGetAllDocs;
          (syncService as any).initializeSync = origInitSync;
        }

        assert.equal(
          uploaded.length,
          0,
          `Unstamped ${tc.label} + login must upload ZERO rows without explicit adoption`,
        );
        assert.equal(
          (rawDb.prepare(tc.checkSql).get() as any).c,
          0,
          `Unstamped ${tc.label} must not survive into the newly signed-in account DB`,
        );
      }
    }

    // ── TEST 12: DB-not-ready & query error check FAILS CLOSED and stamps NOTHING ──
    {
      await AsyncStorage.clear();
      await dbManager.resetDatabase();
      rawDb.exec("DELETE FROM app_meta;");
      rawDb.exec(
        "INSERT INTO wallets (id, name, type, icon, color, initial_balance, sync_status) VALUES ('w_unready', 'Keep Safe', 'cash', 'wallet', '#000', 8000, 'pending');",
      );

      // Simulate DB not ready during login saveSession
      dbManager.isInitialized = false;
      try {
        const inspectNotReady = await dbManager.inspectUnstampedLocalData();
        assert.equal(inspectNotReady.ready, false, "DB-not-ready inspection must report ready=false");
        assert.equal(inspectNotReady.hasData, true, "DB-not-ready inspection must fail closed (hasData=true)");

        setActiveMockUser("user_not_ready", false, false);
        await (authService as any).saveSession({
          uid: "user_not_ready",
          email: "user_not_ready@financy.app",
          displayName: "Not Ready",
          emailVerified: true,
          isGuest: false,
        });

        // Re-enable handle to check app_meta: owner_uid MUST STILL BE NULL!
        dbManager.isInitialized = true;
        assert.equal(
          await dbManager.getLocalOwnerUid(),
          null,
          "DB-not-ready login MUST NOT stamp owner_uid!",
        );
        assert.equal(
          (rawDb.prepare("SELECT COUNT(*) AS c FROM wallets WHERE id='w_unready'").get() as any).c,
          1,
          "Unready fail-closed path must neither stamp nor corrupt existing rows before DB is ready",
        );

        // Also test reconcileLocalOwnerForUser fails closed when DB is not ready
        dbManager.isInitialized = false;
        const origEnsureInit = dbManager.ensureInitialized;
        dbManager.ensureInitialized = async () => {};
        try {
          await assert.rejects(
            () => offlineFirstSync.reconcileLocalOwnerForUser("user_not_ready"),
            /not ready|not initialized|failed closed/i,
            "reconcileLocalOwnerForUser must fail closed when DB is not ready",
          );
        } finally {
          dbManager.ensureInitialized = origEnsureInit;
          dbManager.isInitialized = true;
        }
      } finally {
        dbManager.isInitialized = true;
      }

      // Query error fail-closed test
      const origGetFirst = adapter.getFirstAsync;
      adapter.getFirstAsync = async () => {
        throw new Error("SQLITE_BUSY_ERROR");
      };
      try {
        const errInspect = await dbManager.inspectUnstampedLocalData();
        assert.equal(errInspect.ready, false, "Query failure must fail closed (ready=false)");
        assert.equal(errInspect.hasData, true, "Query failure must fail closed (hasData=true)");
      } finally {
        adapter.getFirstAsync = origGetFirst;
      }
    }

    // ── TEST 13: Continuing legacy unstamped chat uploads NOTHING pre-adoption; non-empty cloud preserves in quarantine; explicit adoption works ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_adopt_ai", false, false);
      await seedStoredUser("user_adopt_ai", false);

      const legacyChat: AiChatSession = {
        id: "chat_legacy_1",
        title: "Old Pre-Login Chat",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-10T10:00:00.000Z",
        updatedAt: "2026-12-10T10:00:00.000Z",
        messages: [
          { id: "lm1", role: "user", text: "Old question", createdAt: "2026-12-10T10:00:00.000Z" },
        ],
      };
      const legacyMem: AiMemoryItem = {
        id: "mem_legacy_1",
        content: "Old local rule before login",
        category: "preference",
        source: "user",
        createdAt: "2026-12-10T10:00:00.000Z",
        updatedAt: "2026-12-10T10:00:00.000Z",
      };
      // Store WITHOUT owner keys (unstamped legacy AI data)
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([legacyChat]));
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([legacyMem]));

      // Continuing the old conversation via saveAiChatSession MUST NOT stamp owner or push to cloud!
      const continuedChat: AiChatSession = {
        ...legacyChat,
        messages: [
          ...legacyChat.messages,
          { id: "lm2", role: "user", text: "Follow up message", createdAt: "2026-12-30T10:00:00.000Z" },
        ],
      };
      await saveAiChatSession(continuedChat);
      assert.equal(
        await AsyncStorage.getItem(AI_CHAT_OWNER_KEY),
        null,
        "Continuing a legacy unstamped chat MUST NOT implicitly stamp AI_CHAT_OWNER_KEY",
      );

      // Adding a memory while unstamped legacy memories exist MUST NOT stamp AI_MEMORIES_OWNER_KEY!
      await addAiMemory("Another local note before adoption", "preference", "user");
      assert.equal(
        await AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY),
        null,
        "Adding memory onto unstamped legacy memories MUST NOT implicitly stamp AI_MEMORIES_OWNER_KEY",
      );

      // Now sync with a NON-EMPTY cloud account: unstamped data MUST NOT upload AND MUST be preserved in quarantine (never lost)!
      const preAdoptCloudWrites: any[] = [];
      const cloudChat: AiChatSession = {
        id: "chat_cloud_existing",
        title: "Account Cloud Chat",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
        messages: [{ id: "cm1", role: "user", text: "From cloud", createdAt: "2026-12-25T10:00:00.000Z" }],
      };
      const cloudMem: AiMemoryItem = {
        id: "mem_cloud_existing",
        content: "Cloud account memory",
        category: "preference",
        source: "user",
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
      };
      await syncAiStateWithCloud({
        deps: {
          readCollection: async (_uid, col) =>
            col === AI_MEMORIES_COLLECTION
              ? [{ ...cloudMem, updatedAtMs: Date.parse(cloudMem.updatedAt), deleted: false }]
              : [{ ...cloudChat, updatedAtMs: Date.parse(cloudChat.updatedAt), deleted: false }],
          writeDoc: async (_uid, col, docId, data) => {
            preAdoptCloudWrites.push({ col, docId, data });
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
            secretAmounts: [],
          }),
        },
      });

      assert.equal(preAdoptCloudWrites.length, 0, "Unstamped legacy AI data MUST upload ZERO docs pre-adoption");
      const quarantined = await getQuarantinedAiData();
      assert.equal(quarantined.sessions.length, 1, "Unstamped legacy chat MUST be preserved in quarantine when cloud is non-empty");
      assert.equal(quarantined.sessions[0].messages.length, 2, "Continued legacy messages preserved intact in quarantine");
      assert.ok(quarantined.memories.length >= 2, "Unstamped legacy memories MUST be preserved in quarantine");

      const pendingAdopt = await hasPendingUnstampedAiAdoption("user_adopt_ai");
      assert.equal(pendingAdopt.hasPending, true, "hasPendingUnstampedAiAdoption must detect quarantined legacy AI data");

      // Explicit adoption merges quarantined + cloud and uploads cleanly!
      const adoptedWrites: string[] = [];
      await adoptLocalAiDataForUser("user_adopt_ai", {
        readCollection: async (_uid, col) =>
          col === AI_MEMORIES_COLLECTION
            ? [{ ...cloudMem, updatedAtMs: Date.parse(cloudMem.updatedAt), deleted: false }]
            : [{ ...cloudChat, updatedAtMs: Date.parse(cloudChat.updatedAt), deleted: false }],
        writeDoc: async (_uid, _col, docId) => {
          adoptedWrites.push(docId);
        },
        getSecretContext: async () => ({
          secretWalletIds: new Set(),
          secretWalletNames: [],
          secretSnippets: [],
          secretAmounts: [],
        }),
      });
      assert.ok(adoptedWrites.includes("chat_legacy_1"), "Explicit adoption uploads adopted legacy chat");
      assert.ok(adoptedWrites.includes("mem_legacy_1"), "Explicit adoption uploads adopted legacy memory");
      assert.equal((await hasPendingUnstampedAiAdoption("user_adopt_ai")).hasPending, false);

      // Verify UI wires explicit adoption dialog directly to adoptLocalAiDataForUser (no unreachable adoption)
      const aiHookSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "analysis", "hooks", "useAiChatScreen.ts"),
        "utf8",
      );
      assert.ok(
        aiHookSrc.includes("hasPendingUnstampedAiAdoption") &&
          aiHookSrc.includes("adoptLocalAiDataForUser") &&
          aiHookSrc.includes("Keep local AI data?"),
        "useAiChatScreen must wire explicit adoption confirm dialog to adoptLocalAiDataForUser",
      );
    }

    // ── TEST 14: Restore for Account A finishing after switch to Account B writes & deletes NOTHING ──
    {
      await AsyncStorage.clear();
      await dbManager.resetDatabase();
      await dbManager.setLocalOwnerUid("user_A");
      setActiveMockUser("user_A", false, false);
      await seedStoredUser("user_A", false);

      // Seed a pending local delete for Account A to also test remoteDeletes guard!
      rawDb.exec(
        "INSERT INTO sync_log (table_name, record_id, operation, payload, created_at, is_processed, retry_count, owner_uid) VALUES ('transactions', 'tx_A_deleted', 'delete', '{}', 1700000000000, 0, 0, 'user_A');",
      );

      let resolveCloudFetch!: (docs: any[]) => void;
      const remoteDeleteCalls: Array<{ col: string; op: string; id: string; expectedUid?: string }> = [];
      const origGetAllDocs = (syncService as any).getAllDocumentsFromCollection;
      const origSyncLocal = (syncService as any).syncLocalChanges;
      const origClearFailed = (syncService as any).clearFailedInserts;
      const origGetFailed = (syncService as any).getFailedInserts;

      (syncService as any).clearFailedInserts = () => {};
      (syncService as any).getFailedInserts = () => [];
      (syncService as any).syncLocalChanges = async (
        col: string,
        op: string,
        id: string,
        _data: any,
        expectedUid?: string,
      ) => {
        remoteDeleteCalls.push({ col, op, id, expectedUid });
      };
      (syncService as any).getAllDocumentsFromCollection = (col: string) => {
        if (col === "categories") {
          return new Promise<any[]>((resolve) => {
            resolveCloudFetch = resolve;
          });
        }
        return Promise.resolve([]);
      };

      try {
        // Start Account A restore (pauses mid-flight waiting on cloud fetch)
        const restoreAPromise = offlineFirstSync.performComprehensiveCloudRestore();

        // Wait a tick so performComprehensiveCloudRestore enters getAllDocumentsFromCollection
        await new Promise((r) => setTimeout(r, 10));

        // Account switches from A -> B + wipe + cancelActiveSync WHILE A's restore is in-flight!
        offlineFirstSync.cancelActiveSync();
        await dbManager.resetDatabase();
        await dbManager.setLocalOwnerUid("user_B");
        setActiveMockUser("user_B", false, false);
        await seedStoredUser("user_B", false);
        (authService as any).authGeneration += 1;

        // Now Account A's stale cloud fetch finally resolves with Account A's rows + deleted row!
        resolveCloudFetch([
          {
            id: "cat_from_A",
            updatedAt: Date.now(),
            data: { id: "cat_from_A", name: "Account A Secret Cat", type: "expense", color: "#f00", icon: "tag" },
          },
          {
            id: "cat_A_tomb",
            deleted: true,
            updatedAt: Date.now(),
          },
        ]);

        const restoreRes = await restoreAPromise;
        assert.ok(
          restoreRes.errors.length > 0 && /cancelled|changed|transition/i.test(restoreRes.errors[0]),
          `Stale restore for Account A must cancel cleanly, got ${JSON.stringify(restoreRes)}`,
        );

        // Account B's SQLite MUST have ZERO rows from Account A!
        assert.equal(
          (rawDb.prepare("SELECT COUNT(*) AS c FROM categories WHERE id='cat_from_A'").get() as any).c,
          0,
          "Restore A finishing after switch to B MUST write ZERO rows into B's local DB",
        );
        assert.equal(
          remoteDeleteCalls.length,
          0,
          "Restore A finishing after switch to B MUST execute ZERO remote deletes against B with A's IDs",
        );
      } finally {
        (syncService as any).getAllDocumentsFromCollection = origGetAllDocs;
        (syncService as any).syncLocalChanges = origSyncLocal;
        (syncService as any).clearFailedInserts = origClearFailed;
        (syncService as any).getFailedInserts = origGetFailed;
      }
    }

    // ── TEST 15: Offline delete + sign-out + login stays deleted incl. chunks + concurrent delete during sync ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_chunk_del", false, false);
      await seedStoredUser("user_chunk_del", false);

      const chunkedSession: AiChatSession = {
        id: "sess_chunked_del",
        title: "Chunked chat to delete",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
        messages: Array.from({ length: 12 }, (_, i) => ({
          id: `cm_${i}`,
          role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
          text: `Chunk message ${i}: ${"X".repeat(2500)}`,
          createdAt: new Date(Date.parse("2026-12-20T10:00:00.000Z") + i * 1000).toISOString(),
        })),
      };
      const cloudDocs = buildSessionCloudDocs(sanitizeSessionForCloud(chunkedSession), 18_000);
      assert.ok(cloudDocs.length >= 3, `Expected >=2 chunks + parent, got ${cloudDocs.length}`);

      // Simulate cloud state containing parent + all chunks
      const cloudStore = new Map<string, Record<string, any>>(
        cloudDocs.map((d) => [d.docId, { ...d.data }]),
      );

      // Delete offline (writeDoc fails)
      await deleteAiChatSessionFromCloud("sess_chunked_del", {
        readCollection: async () => Array.from(cloudStore.values()),
        writeDoc: async () => {
          throw new Error("OFFLINE");
        },
      });

      // Sign out! Tombstones MUST survive sign-out until cloud ack!
      await (authService as any).wipeUserScopedLocalState();
      const tombAfterSignOut = await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY);
      assert.ok(
        tombAfterSignOut["sess_chunked_del"],
        "Offline delete tombstone MUST survive sign-out until cloud ack",
      );

      // Log back in as same user and sync -> parent AND ALL chunks MUST be tombstoned in cloud!
      setActiveMockUser("user_chunk_del", false, false);
      await seedStoredUser("user_chunk_del", false);
      await syncAiStateWithCloud({
        deps: {
          readCollection: async () => Array.from(cloudStore.values()),
          writeDoc: async (_uid, _col, docId, data) => {
            cloudStore.set(docId, data);
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
            secretAmounts: [],
          }),
        },
      });

      assert.equal((await getAiChatSessions()).length, 0, "Deleted chunked chat must stay deleted after sign-out + login");
      for (const [docId, docVal] of cloudStore.entries()) {
        assert.equal(
          docVal.deleted,
          true,
          `Cloud doc ${docId} (parent or chunk) MUST be tombstoned deleted=true`,
        );
      }

      // Even if a stale/orphaned chunk somehow remained undeleted, reassembleCloudSessions must NEVER resurrect it!
      const staleChunkAttempt = reassembleCloudSessions([
        ...Array.from(cloudStore.values()),
        {
          id: "sess_chunked_del__chunk_99",
          isChunk: true,
          parentSessionId: "sess_chunked_del",
          chunkIndex: 99,
          messages: [{ id: "zombie", role: "user", text: "Zombie msg", createdAt: "2026-12-20T10:00:00.000Z" }],
          deleted: false,
        },
      ]);
      const parentAfter = staleChunkAttempt.find((s) => s.id === "sess_chunked_del");
      assert.equal(parentAfter?.messages?.length || 0, 0, "Old/stale chunks must NEVER resurrect deleted chat messages");

      // Delete during running sync cannot be overwritten by that running sync!
      await AsyncStorage.clear();
      setActiveMockUser("user_conc_del", false, false);
      await seedStoredUser("user_conc_del", false);
      const liveSess: AiChatSession = {
        id: "sess_deleted_mid_sync",
        title: "Deleted mid sync",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-28T10:00:00.000Z",
        updatedAt: "2026-12-28T10:00:00.000Z",
        messages: [{ id: "u1", role: "user", text: "Hi", createdAt: "2026-12-28T10:00:00.000Z" }],
      };
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([liveSess]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, "user_conc_del");

      const midSyncCloud = new Map<string, any>();
      await syncAiStateWithCloud({
        deps: {
          readCollection: async (_uid, col) => {
            if (col === AI_CHAT_SESSIONS_COLLECTION) {
              // User deletes the chat WHILE sync is waiting for cloud read!
              await deleteAiChatSessionFromCloud("sess_deleted_mid_sync", {
                writeDoc: async () => {
                  throw new Error("OFFLINE_DURING_SYNC");
                },
              });
              await AsyncStorage.setItem(CHAT_SESSIONS_KEY, "[]");
            }
            return [];
          },
          writeDoc: async (_uid, _col, docId, data) => {
            midSyncCloud.set(docId, data);
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
            secretAmounts: [],
          }),
        },
      });
      assert.equal(
        (await getAiChatSessions()).length,
        0,
        "Concurrent delete during running sync must NOT be resurrected locally",
      );
      const cloudEntry = midSyncCloud.get("sess_deleted_mid_sync");
      assert.ok(
        !cloudEntry || cloudEntry.deleted === true,
        "Concurrent delete during running sync must NEVER be overwritten by a live upload",
      );
    }

    // ── TEST 16: Secret redaction query failure FAILS CLOSED = ZERO upload ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_redact_fail", false, false);
      await seedStoredUser("user_redact_fail", false);

      const mem: AiMemoryItem = {
        id: "mem_fail_closed",
        content: "Private note",
        category: "preference",
        source: "user",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:00:00.000Z",
      };
      const chat: AiChatSession = {
        id: "chat_fail_closed",
        title: "Private chat",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:00:00.000Z",
        messages: [{ id: "m1", role: "user", text: "Hello", createdAt: "2026-12-30T10:00:00.000Z" }],
      };
      await AsyncStorage.setItem(AI_MEMORY_STORAGE_KEY, JSON.stringify([mem]));
      await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, "user_redact_fail");
      await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([chat]));
      await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, "user_redact_fail");

      // 16a. Real loadSecretWalletRedactionContext throws when DB is not ready
      dbManager.isInitialized = false;
      const origEnsure = dbManager.ensureInitialized;
      dbManager.ensureInitialized = async () => {};
      try {
        await assert.rejects(
          () => loadSecretWalletRedactionContext(),
          /failed closed|not ready/i,
          "loadSecretWalletRedactionContext MUST throw (fail closed) when DB is not ready",
        );
      } finally {
        dbManager.ensureInitialized = origEnsure;
        dbManager.isInitialized = true;
      }

      // 16b. syncAiStateWithCloud uploads ZERO memories & ZERO chats when secret check throws!
      const leakedWrites: any[] = [];
      const failClosedRes = await syncAiStateWithCloud({
        deps: {
          readCollection: async () => [],
          writeDoc: async (_uid, col, docId) => {
            leakedWrites.push({ col, docId });
          },
          getSecretContext: async () => {
            throw new Error("SQLITE_SECRET_QUERY_FAILED");
          },
        },
      });
      assert.equal(leakedWrites.length, 0, "Redaction query failure MUST upload ZERO chat/memory docs");
      assert.ok(
        failClosedRes && failClosedRes.errors.some((e) => e.includes("SQLITE_SECRET_QUERY_FAILED")),
        "Redaction query failure MUST surface an explicit sync error",
      );
    }

    // ── TEST 17: Secret amounts, retryPrompt, memoriesSaved absent from cloud; local originals intact even after merge ──
    {
      await AsyncStorage.clear();
      await dbManager.resetDatabase();
      rawDb.exec(
        "INSERT INTO wallets (id, name, type, icon, color, initial_balance, is_secret) VALUES ('w_sec_amt', 'Hidden Stash', 'cash', 'lock', '#000', 75000, 1);",
      );
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, account_id, description, note, date) VALUES ('tx_sec_1', 12500, 'income', 'w_sec_amt', 'Secret bonus payout', 'Wire ref 9944', '2026-12-28T10:00:00.000Z');",
      );

      // Computed secret balance = 75000 + 12500 = 87500!
      const loadedSecretCtx = await loadSecretWalletRedactionContext();
      assert.ok(loadedSecretCtx.secretWalletNames.includes("Hidden Stash"));
      assert.ok(loadedSecretCtx.secretAmounts?.includes("75,000"), "Initial secret balance extracted");
      assert.ok(loadedSecretCtx.secretAmounts?.includes("87,500"), "Computed net secret balance extracted");
      assert.ok(loadedSecretCtx.secretAmounts?.includes("12,500"), "Secret tx amount extracted");

      const localOriginalChat: AiChatSession = {
        id: "sess_secret_all_fields",
        title: "Hidden Stash 87,500 EGP",
        periodFilter: "This Month",
        language: "en",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:05:00.000Z",
        messages: [
          {
            id: "smsg_1",
            role: "assistant",
            text: "Your Hidden Stash has 87,500 EGP after 12,500 EGP Secret bonus payout.",
            retryPrompt: "Check Hidden Stash balance 87,500 EGP again",
            memoriesSaved: [
              "Always check Hidden Stash 75000 balance",
              "User prefers Egyptian Arabic summaries",
            ],
            highlights: [{ label: "Balance", value: "87,500 EGP" }],
            followUps: ["Compare 12,500 EGP Secret bonus payout"],
            versions: [
              {
                text: "Version 1: Hidden Stash is 87,500 EGP",
                memoriesSaved: ["Hidden Stash holds 75,000"],
                createdAt: "2026-12-30T10:04:00.000Z",
              },
            ],
            createdAt: "2026-12-30T10:05:00.000Z",
          },
        ],
      };

      const sanitized = sanitizeSessionForCloud(localOriginalChat, loadedSecretCtx);
      const serializedCloud = JSON.stringify(sanitized);
      for (const secretVal of [
        "Hidden Stash",
        "87,500",
        "75,000",
        "75000",
        "12,500",
        "Secret bonus payout",
      ]) {
        assert.ok(
          !serializedCloud.includes(secretVal),
          `Secret value "${secretVal}" MUST NOT appear anywhere in cloud payload: ${serializedCloud}`,
        );
      }
      assert.ok(
        serializedCloud.includes("User prefers Egyptian Arabic summaries"),
        "Non-secret memoriesSaved entry must still be preserved",
      );

      // Merging a newer cloud redacted copy back MUST NEVER overwrite local unredacted originals!
      const newerRedactedRemote = {
        ...sanitized,
        updatedAt: "2026-12-30T10:10:00.000Z",
        updatedAtMs: Date.parse("2026-12-30T10:10:00.000Z"),
      };
      const mergedBack = mergeAiChatSessions([localOriginalChat], [newerRedactedRemote]);
      assert.equal(mergedBack.merged.length, 1);
      assert.equal(
        mergedBack.merged[0].title,
        "Hidden Stash 87,500 EGP",
        "Redacted cloud title MUST NEVER overwrite local original title",
      );
      assert.equal(
        mergedBack.merged[0].messages[0].text,
        localOriginalChat.messages[0].text,
        "Redacted cloud message MUST NEVER overwrite local original message",
      );
      assert.equal(
        mergedBack.merged[0].messages[0].retryPrompt,
        localOriginalChat.messages[0].retryPrompt,
        "Redacted cloud retryPrompt MUST NEVER overwrite local original retryPrompt",
      );
      assert.ok(
        !mergedBack.merged[0].messages[0].text.includes(SECRET_REDACTION_PLACEHOLDER),
        "Local original must remain completely unredacted",
      );
    }

    // ── TEST 18: Direct conversation upload failure surfaces error + durable retry succeeds ──
    {
      await AsyncStorage.clear();
      setActiveMockUser("user_retry_test", false, false);
      await seedStoredUser("user_retry_test", false);

      const surfacedErrors: string[] = [];
      const unsub = subscribeAiCloudSyncError((msg) => surfacedErrors.push(msg));
      try {
        const sess: AiChatSession = {
          id: "sess_direct_fail",
          title: "Direct fail chat",
          periodFilter: "This Month",
          language: "en",
          createdAt: "2026-12-30T10:00:00.000Z",
          updatedAt: "2026-12-30T10:00:00.000Z",
          messages: [{ id: "df1", role: "user", text: "Retry me", createdAt: "2026-12-30T10:00:00.000Z" }],
        };
        await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify([sess]));
        await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, "user_retry_test");

        await reportDirectAiUploadFailure("chat", "sess_direct_fail", new Error("NETWORK_DROP"));
        assert.equal(surfacedErrors.length, 1, "Direct upload failure must notify UI subscribers");
        assert.ok(surfacedErrors[0].includes("NETWORK_DROP"));

        const pendingBefore = await getPendingAiUploadRetries();
        assert.equal(pendingBefore.length, 1, "Failed direct upload must persist in durable retry queue");
        assert.equal(pendingBefore[0].id, "sess_direct_fail");

        // Retry succeeds and clears retry queue
        const retriedWrites: string[] = [];
        const retryRes = await retryPendingAiUploads({
          writeDoc: async (_uid, _col, docId) => {
            retriedWrites.push(docId);
          },
          getSecretContext: async () => ({
            secretWalletIds: new Set(),
            secretWalletNames: [],
            secretSnippets: [],
            secretAmounts: [],
          }),
        });
        assert.equal(retryRes.succeeded, 1);
        assert.equal(retryRes.failed, 0);
        assert.ok(retriedWrites.includes("sess_direct_fail"));
        assert.equal((await getPendingAiUploadRetries()).length, 0, "Retry queue cleared after success");
      } finally {
        unsub();
      }
    }

    console.log("PASS: Security/sync holes, AI chat/memory cloud sync, and Light Liquid Glass tests passed");
  } finally {
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    (authService as any).getAuth = origGetAuth;
    rawDb.close();
  }
}

if (require.main === module) {
  runSecurityAiSyncLightGlassTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

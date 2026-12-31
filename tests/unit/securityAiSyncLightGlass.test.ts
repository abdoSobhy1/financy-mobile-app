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
  buildSessionCloudDocs,
  deleteAiChatSessionFromCloud,
  deleteAiMemoryFromCloud,
  loadLocalTombstones,
  mergeAiChatSessions,
  mergeAiMemories,
  reassembleCloudSessions,
  sanitizeSessionForCloud,
  syncAiStateWithCloud,
  type SecretWalletRedactionContext,
} from "../../src/features/analysis/services/aiCloudSyncService";
import {
  AI_CHAT_OWNER_KEY,
  CHAT_SESSIONS_KEY,
  getAiChatSessions,
  MAX_STORED_SESSIONS,
  type AiChatSession,
} from "../../src/features/analysis/services/aiChatService";
import {
  AI_MEMORIES_OWNER_KEY,
  AI_MEMORY_STORAGE_KEY,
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

    // ── TEST 4: Client cannot self-grant owner (Firestore rules + Worker check) ──
    {
      const rulesSrc = fs.readFileSync(path.join(repoRoot, "firestore-rules.txt"), "utf8");
      const entMatch = rulesSrc.match(/match\s+\/entitlements\/\{userId\}\s*\{([\s\S]*?)\}/);
      assert.ok(entMatch, "entitlements/{userId} rule must exist");
      assert.ok(
        /allow\s+write\s*:\s*if\s+false\s*;/.test(entMatch[1]),
        "entitlements/{userId} MUST strictly set `allow write: if false;` (no client or old leaked account UID allowed)",
      );
      assert.ok(
        !entMatch[1].includes("C8hK8G3O6JNzGzeTz0NwXqXnEMW2"),
        "Old potentially-leaked ledger UID must NOT be granted client write access in Firestore rules",
      );

      const workerPath = path.join(repoRoot, "workers", "gemini", "src", "index.js");
      if (fs.existsSync(workerPath)) {
        const workerSrc = fs.readFileSync(workerPath, "utf8");
        const isOwnerMatch = workerSrc.match(/async function isOwnerUser\([\s\S]*?\n\}/);
        assert.ok(isOwnerMatch, "Worker must define isOwnerUser");
        assert.ok(
          !isOwnerMatch[0].includes("`users/${encodeURIComponent(user.uid)}`"),
          "Worker isOwnerUser must NEVER trust client-owned users/{uid} fields",
        );
        assert.ok(
          workerSrc.includes("FIREBASE_SERVICE_ACCOUNT_JSON") &&
            workerSrc.includes("getFirebaseAdminAccessToken"),
          "Worker entitlement backfill must use server-only Admin Service Account, not client password rules",
        );
      }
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

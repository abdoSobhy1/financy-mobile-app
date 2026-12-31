/**
 * Behavioral regression tests for:
 * 1. Single AI Gate (`canUseAi`) across AppHeader, Dashboard, Analysis, AiChat, Live Voice,
 *    Daily AI Messages, and Worker/Gateway + Owner Entitlement auto-create/backfill & non-poisoning.
 * 2. Guest -> Account sync self-heal: serialized auth transitions, SQLite owner_uid stamping,
 *    stale flag & future sync marker clearing, resetDatabase without db handle, pending wipe
 *    crash recovery, Firebase-anonymous vs stored-real explicit mismatch error, and guest outbox
 *    isolation (never uploads to a different UID).
 * 3. Guest data honesty (wipe + honest UI copy, no unreachable adoption).
 * 4. Minors: Arabic spelled numbers 1–9 + compounds ("خمسة جنيه", "خمسة وعشرين جنيه"),
 *    durable JS-only background QuickLog retry queue, and non-nudge bootstrap claim-after-handle.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  evaluateAiAccess,
} from "../../src/features/analysis/services/aiAccessPolicy";
import {
  getHeaderAiAccess,
  resolveAppHeaderActions,
  setHeaderAiAccess,
  triggerHeaderAiChatNavigation,
} from "../../src/shared/ui/appHeaderActions";
import {
  clearOcrQuotaCache,
  getCachedOcrQuotaSync,
  refreshOwnerEntitlementOnLogin,
  syncOcrQuotaFromCloud,
} from "../../src/features/receipts/services/ocrRateLimitService";
import {
  getHomeAiInsightForNow,
  getOrGenerateDailyAiMessages,
} from "../../src/features/analysis/services/aiDailyMessagesService";
import {
  AiLiveVoiceController,
} from "../../src/features/analysis/services/aiLiveVoiceService";
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import {
  clearAllSyncMetadata,
  hasFutureSyncMarkers,
  hasRestoredCloudData,
  LOCAL_CLOUD_OWNER_KEY,
  markCloudDataRestored,
} from "../../src/infrastructure/sync/cloudRestoreState";
import { authService } from "../../src/features/auth/services/authService";
import {
  AUTH_LAST_USER_KEY,
  AUTH_PENDING_WIPE_KEY,
  AUTH_SESSION_KEY,
} from "../../src/features/auth/services/authSessionStorage";
import { offlineFirstSync } from "../../src/infrastructure/sync/OfflineFirstSync";
import { syncService } from "../../src/infrastructure/sync/syncService";
import {
  parseSimpleArabicSpelledNumber,
  validateGroundedNumbers,
} from "../../src/features/analysis/model/aiMathAndVerification";
import {
  drainPendingJsNudgeActions,
  enqueuePendingJsNudgeAction,
  isNotificationResponseCompleted,
  loadPendingJsNudgeActions,
  PENDING_JS_NUDGE_ACTIONS_KEY,
} from "../../src/infrastructure/notifications/nudgeBackgroundTask";
import {
  mergeAiChatSessions,
  mergeAiMemories,
  sanitizeSessionForCloud,
} from "../../src/features/analysis/services/aiCloudSyncService";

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

export async function runAiGateAndSyncSelfHealTests(): Promise<void> {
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

    // ── 1A. Single AI Gate: guest cannot open AI from ANY entry; owner/real account reaches everywhere ──
    {
      const guestDecision = evaluateAiAccess({
        user: { uid: "guest", isGuest: true },
        hasCustomKey: true,
        hasHostedGateway: true,
        isOwner: false,
      });
      assert.equal(guestDecision.canUseAi, false, "Guest must never get canUseAi=true");
      assert.equal(guestDecision.reason, "guest");

      const anonDecision = evaluateAiAccess({
        user: { uid: "anon_fb_uid", isGuest: false },
        hasCustomKey: true,
        hasHostedGateway: true,
        firebaseIsAnonymous: true,
      });
      assert.equal(anonDecision.canUseAi, false, "Anonymous Firebase user must never get canUseAi=true");

      const realAccountWithoutOwnerDecision = evaluateAiAccess({
        user: { uid: "real_user_1", isGuest: false },
        hasCustomKey: false,
        hasHostedGateway: true,
        isOwner: false,
      });
      assert.equal(
        realAccountWithoutOwnerDecision.canUseAi,
        true,
        "Real signed-in account with hosted gateway must have canUseAi=true decoupled from OCR owner entitlement",
      );

      // AppHeader global gate blocks guest AI button & navigation even if showAiChat=true was passed
      setHeaderAiAccess(false);
      assert.equal(getHeaderAiAccess(), false);
      const guestHeader = resolveAppHeaderActions({ showSettings: true, showAiChat: true });
      assert.equal(guestHeader.renderAiChatButton, false, "Guest must not see AI button in AppHeader");
      assert.equal(guestHeader.renderSettingsButton, true);

      let navigated = false;
      const didNav = triggerHeaderAiChatNavigation({
        navigate: () => {
          navigated = true;
        },
      });
      assert.equal(didNav, false, "triggerHeaderAiChatNavigation must refuse when canUseAi=false");
      assert.equal(navigated, false);

      // Restore header access for real user
      setHeaderAiAccess(true);
      const ownerHeader = resolveAppHeaderActions({ showSettings: true });
      assert.equal(ownerHeader.renderAiChatButton, true, "Owner/signed-in account sees AI button in AppHeader");

      // Daily AI messages: guest must never trigger generation or receive Home AI brief
      await AsyncStorage.clear();
      await AsyncStorage.setItem(
        AUTH_SESSION_KEY,
        JSON.stringify({
          user: { uid: "guest", email: null, displayName: "Guest User", emailVerified: false, isGuest: true },
          lastActivity: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
      );
      (authService as any).getAuth = () => ({ currentUser: null });
      let generatorCalls = 0;
      const guestBundle = await getOrGenerateDailyAiMessages(new Date("2026-12-31T10:00:00"), {
        force: true,
        generator: async () => {
          generatorCalls += 1;
          return "{}";
        },
      });
      assert.equal(guestBundle, null, "Guest must never generate daily AI messages");
      assert.equal(generatorCalls, 0, "Generator must not be invoked for guest");

      const guestHomeBrief = await getHomeAiInsightForNow(new Date("2026-12-31T10:00:00"), {
        force: true,
        generator: async () => {
          generatorCalls += 1;
          return "{}";
        },
      });
      assert.equal(guestHomeBrief, null, "Guest must never receive Home AI brief");
      assert.equal(generatorCalls, 0);

      // Live voice start rejects guest cleanly
      const liveController = new AiLiveVoiceController();
      const origVoiceModule = require("react-native").NativeModules.VoicePlayerModule;
      require("react-native").NativeModules.VoicePlayerModule = {
        startLiveAudioPlayback: async () => {},
        stopLiveAudioPlayback: async () => {},
        startLiveMicCapture: async () => {},
        stopLiveMicCapture: async () => {},
      };
      try {
        await assert.rejects(
          () =>
            liveController.start({
              voiceName: "Kore",
              language: "ar",
              context: {} as any,
              dataset: {} as any,
              callbacks: { onStatusChange: () => {} },
            }),
          /Guest mode does not include AI/i,
        );
      } finally {
        require("react-native").NativeModules.VoicePlayerModule = origVoiceModule;
      }

      // Worker rejects anonymous tokens (checked in local worker source when present)
      const workerSrcPath = path.join(repoRoot, "workers", "gemini", "src", "index.js");
      if (fs.existsSync(workerSrcPath)) {
        const workerSrc = fs.readFileSync(workerSrcPath, "utf8");
        assert.ok(
          workerSrc.includes("sign_in_provider") &&
            workerSrc.includes('signInProvider === "anonymous"'),
          "Worker verifyFirebaseToken must explicitly reject anonymous tokens",
        );
        assert.ok(
          workerSrc.includes('"entitlement"') &&
            workerSrc.includes("upsertOwnerEntitlementDocument"),
          "Worker must expose action='entitlement' with idempotent owner entitlement backfill",
        );
      }

      // Verify AiChatScreen, AnalysisScreen, and DashboardScreen all enforce single AI gate
      const aiChatScreenSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "analysis", "screens", "AiChatScreen.tsx"),
        "utf8",
      );
      assert.ok(aiChatScreenSrc.includes("if (!canUseAi)"), "AiChatScreen must render sign-in guard when !canUseAi");
      const analysisScreenSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "analysis", "screens", "AnalysisScreen.tsx"),
        "utf8",
      );
      assert.ok(
        analysisScreenSrc.includes("showAiChat={aiAnalysis.isAvailable}"),
        "AnalysisScreen header AI button must be gated on aiAnalysis.isAvailable",
      );
      const dashboardScreenSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "dashboard", "screens", "DashboardScreen.tsx"),
        "utf8",
      );
      assert.ok(
        dashboardScreenSrc.includes("showAiChat={showAiChat}"),
        "DashboardScreen must pass showAiChat to AppHeader and DashboardQuickAddSection",
      );
    }

    // ── 1B. Owner entitlement auto-created on login & NOT poisoned when doc temporarily missing ──
    {
      await AsyncStorage.clear();
      await clearOcrQuotaCache();
      await AsyncStorage.setItem(
        AUTH_SESSION_KEY,
        JSON.stringify({
          user: {
            uid: "owner_uid_1",
            email: "owner@financy.app",
            displayName: "AbdelRahman",
            emailVerified: true,
            isGuest: false,
          },
          lastActivity: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
      );
      (authService as any).getAuth = () => ({ currentUser: null });

      let workerBackfillCalled = 0;
      const loginStatus = await refreshOwnerEntitlementOnLogin({
        // Firestore doc missing initially (root cause of Analysis card hiding!)
        readFirestoreEntitlement: async () => ({ exists: false }),
        fetchServerEntitlement: async () => {
          workerBackfillCalled += 1;
          return {
            uid: "owner_uid_1",
            isOwner: true,
            tier: "owner",
            unlimitedOcr: true,
            dailyLimit: 999999,
            entitlementDocSynced: true,
            reason: "owner_entitlement_synced",
          };
        },
      });
      assert.equal(workerBackfillCalled, 1, "Missing entitlements/{uid} must trigger worker backfill");
      assert.equal(loginStatus.isUnlimited, true, "Owner must be recognized immediately on login");
      assert.equal(getCachedOcrQuotaSync("owner_uid_1")?.isUnlimited, true);

      // Now simulate Firestore doc STILL temporarily missing AND worker offline/unavailable:
      // MUST treat as inconclusive and NEVER poison cached isOwner=true!
      const offlineStatus = await syncOcrQuotaFromCloud({
        readFirestoreEntitlement: async () => ({ exists: false }),
        fetchServerEntitlement: async () => null,
      });
      assert.equal(
        offlineStatus.isUnlimited,
        true,
        "Missing entitlements/{uid} + unavailable worker must NEVER overwrite cached isOwner=true with false",
      );
      const persistedRaw = await AsyncStorage.getItem("@financy_owner_status_v1");
      assert.ok(persistedRaw && JSON.parse(persistedRaw).isOwner === true, "Cached owner status stays unpoisoned");
    }

    // ── 2A. resetDatabase invalidates owner & future sync markers even when db handle is null ──
    {
      await AsyncStorage.setItem(LOCAL_CLOUD_OWNER_KEY, "stale_uid");
      await AsyncStorage.setItem("financy_sync_marker_transactions", String(Date.now() + 86_400_000));
      await AsyncStorage.setItem("financy_user_doc_verified_stale_uid", "true");

      dbManager.db = null;
      await dbManager.resetDatabase();
      dbManager.db = adapter;

      assert.equal(
        await AsyncStorage.getItem(LOCAL_CLOUD_OWNER_KEY),
        null,
        "resetDatabase must invalidate owner flag even when db is null",
      );
      assert.equal(
        await AsyncStorage.getItem("financy_sync_marker_transactions"),
        null,
        "resetDatabase must clear sync markers even when db is null",
      );
      assert.equal(
        await AsyncStorage.getItem("financy_user_doc_verified_stale_uid"),
        null,
        "resetDatabase must clear user-doc verified flags even when db is null",
      );
    }

    // ── 2B. Guest -> logout -> real login restores cloud despite stale flag / future markers without clear-data ──
    {
      await AsyncStorage.clear();
      await runDatabaseMigrations(adapter);
      await dbManager.setLocalOwnerUid("guest");
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date) VALUES ('guest_tx_stale', 42, 'expense', 'guest coffee', '2026-12-30T10:00:00.000Z');",
      );
      rawDb.exec(
        "INSERT INTO sync_log (table_name, record_id, operation, payload, created_at, is_processed, retry_count, owner_uid) VALUES ('transactions', 'guest_tx_stale', 'insert', '{\"amount\":42}', 1700000000000, 0, 0, 'guest');",
      );

      // Poison AsyncStorage with stale owner flag matching real user + future-dated sync markers
      const realUid = "real_account_uid";
      await markCloudDataRestored(realUid);
      await AsyncStorage.setItem("financy_sync_marker_transactions", String(Date.now() + 7 * 86_400_000));
      await AsyncStorage.setItem(`financy_last_sync_attempt_v1_${realUid}`, String(Date.now() + 7 * 86_400_000));
      await AsyncStorage.setItem(`financy_user_doc_verified_${realUid}`, "true");
      await AsyncStorage.setItem(
        AUTH_SESSION_KEY,
        JSON.stringify({
          user: { uid: realUid, email: "real@financy.app", displayName: "Real", emailVerified: true, isGuest: false },
          lastActivity: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
      );
      (authService as any).getAuth = () => ({
        currentUser: { uid: realUid, email: "real@financy.app", displayName: "Real", emailVerified: true, isAnonymous: false },
      });

      assert.equal(await hasFutureSyncMarkers(), true, "Sanity: future marker seeded");

      const syncOrder: string[] = [];
      const origRestore = (offlineFirstSync as any).performComprehensiveCloudRestore;
      const origPushAll = (offlineFirstSync as any).pushAllDataToCloud;
      const origInitSync = (syncService as any).initializeSync;
      (offlineFirstSync as any).performComprehensiveCloudRestore = async () => {
        syncOrder.push("restore");
        return { itemsCreated: 3, itemsUpdated: 0, errors: [] };
      };
      (offlineFirstSync as any).pushAllDataToCloud = async () => {
        syncOrder.push("push");
        return { totalUploaded: 0, totalSkipped: 0, collections: {}, errors: [] };
      };
      (syncService as any).initializeSync = async () => {
        syncOrder.push("listeners");
      };

      try {
        // Even calling forceSyncAll() (which normally skips restore if hasRestoredCloudData === true!)
        // MUST detect app_meta.owner_uid mismatch + future markers, wipe guest data, and force full restore!
        await offlineFirstSync.forceSyncAll();
      } finally {
        (offlineFirstSync as any).performComprehensiveCloudRestore = origRestore;
        (offlineFirstSync as any).pushAllDataToCloud = origPushAll;
        (syncService as any).initializeSync = origInitSync;
      }

      assert.deepEqual(
        syncOrder,
        ["restore", "push", "listeners"],
        "Owner mismatch + future markers must force full restore before upload and re-arm listeners",
      );
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions WHERE id='guest_tx_stale'").get() as any).c,
        0,
        "Leftover guest transaction must be wiped on owner mismatch",
      );
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM sync_log WHERE owner_uid='guest'").get() as any).c,
        0,
        "Leftover guest sync_log must be wiped on owner mismatch",
      );
      assert.equal(await dbManager.getLocalOwnerUid(), realUid, "SQLite owner_uid updated to real user");
      assert.equal(await hasRestoredCloudData(realUid), true);
      assert.equal(await hasFutureSyncMarkers(), false, "Future sync markers cleared");
    }

    // ── 2C. Guest outbox NEVER uploads to a different UID ──
    {
      const uploadedToCloud: any[] = [];
      const origSyncLocal = (syncService as any).syncLocalChanges;
      (syncService as any).syncLocalChanges = async (...args: any[]) => {
        uploadedToCloud.push(args);
      };
      try {
        await (offlineFirstSync as any).processSingleOperation(
          {
            log_id: 999,
            table_name: "transactions",
            record_id: "guest_tx_1",
            operation: "insert",
            payload: JSON.stringify({ id: "guest_tx_1", amount: 50 }),
            created_at: Date.now(),
            is_processed: false,
            retry_count: 0,
            owner_uid: "guest",
          },
          "real_account_uid",
        );
        await (offlineFirstSync as any).processSingleOperation(
          {
            log_id: 1000,
            table_name: "transactions",
            record_id: "other_user_tx",
            operation: "delete",
            payload: JSON.stringify({ id: "other_user_tx" }),
            created_at: Date.now(),
            is_processed: false,
            retry_count: 0,
            owner_uid: "another_uid",
          },
          "real_account_uid",
        );
      } finally {
        (syncService as any).syncLocalChanges = origSyncLocal;
      }
      assert.equal(
        uploadedToCloud.length,
        0,
        "Guest or foreign-UID sync_log rows must NEVER upload to a different account",
      );
    }

    // ── 2D. Sign-in during sign-out is strictly serialized & sync blocked during transition ──
    {
      await AsyncStorage.clear();
      const events: string[] = [];
      let releaseWipe!: () => void;
      const wipeGate = new Promise<void>((resolve) => {
        releaseWipe = resolve;
      });
      const origResetDb = dbManager.resetDatabase.bind(dbManager);
      dbManager.resetDatabase = async () => {
        events.push("signout:wipe_start");
        await wipeGate;
        await origResetDb();
        events.push("signout:wipe_done");
      };

      const fakeSignIn = async () => {
        events.push("signin:firebase_call");
        return {
          user: {
            uid: "serialized_uid",
            email: "ser@financy.app",
            displayName: "Ser",
            emailVerified: true,
            isAnonymous: false,
          },
        };
      };
      (authService as any).getAuth = () => ({ currentUser: null });

      try {
        const signOutPromise = authService.signOut().then(() => events.push("signout:done"));
        // Give signOut a microtask to enter transition & pause on wipeGate
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(authService.isAuthTransitionInProgress(), true, "Transition flag active during sign-out");
        assert.equal(
          await authService.isCloudSyncAllowedAsync(),
          false,
          "Cloud sync must be blocked during auth transition",
        );

        const signInPromise = (authService as any)
          .runSerializedAuthTransition(async () => {
            events.push("signin:start");
            const cred = await fakeSignIn();
            await (authService as any).saveSession({
              uid: cred.user.uid,
              email: cred.user.email,
              displayName: cred.user.displayName,
              emailVerified: true,
              isGuest: false,
            });
            events.push("signin:done");
          });

        // Confirm signIn has NOT started before wipe finishes
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(
          !events.includes("signin:start"),
          "Sign-in must stay blocked until sign-out wipe finishes",
        );

        releaseWipe();
        await Promise.all([signOutPromise, signInPromise]);
        assert.ok(
          events.indexOf("signout:wipe_start") >= 0 &&
            events.indexOf("signout:wipe_done") > events.indexOf("signout:wipe_start") &&
            events.indexOf("signin:start") > events.indexOf("signout:wipe_done") &&
            events.indexOf("signin:firebase_call") > events.indexOf("signin:start") &&
            events.indexOf("signin:done") > events.indexOf("signin:firebase_call"),
          `Auth transitions must execute strictly serialized after sign-out wipe finishes: ${JSON.stringify(events)}`,
        );
      } finally {
        dbManager.resetDatabase = origResetDb;
      }
    }

    // ── 2E. Wipe failure persists pending-transition marker & retries on next launch + surfaces error ──
    {
      await AsyncStorage.clear();
      const origResetDb = dbManager.resetDatabase.bind(dbManager);
      let failReset = true;
      dbManager.resetDatabase = async () => {
        if (failReset) throw new Error("DISK_FULL_WIPE_ERR");
        await origResetDb();
      };
      (authService as any).getAuth = () => ({ currentUser: null });
      try {
        await assert.rejects(
          () => authService.signOut(),
          /DISK_FULL_WIPE_ERR/,
          "Sign-out must surface wipe failure instead of swallowing it",
        );
        assert.ok(
          await AsyncStorage.getItem(AUTH_PENDING_WIPE_KEY),
          "Pending wipe key must remain persisted after wipe failure",
        );

        failReset = false;
        const retried = await authService.completePendingAuthWipeIfNeeded();
        assert.equal(retried, true, "Next launch must detect and retry pending wipe");
        assert.equal(
          await AsyncStorage.getItem(AUTH_PENDING_WIPE_KEY),
          null,
          "Pending wipe key cleared only after recovery succeeds",
        );
      } finally {
        dbManager.resetDatabase = origResetDb;
      }
    }

    // ── 2F. Firebase-anonymous vs stored-real mismatch = explicit error, never silent zero-sync ──
    {
      await AsyncStorage.clear();
      await AsyncStorage.setItem(
        AUTH_SESSION_KEY,
        JSON.stringify({
          user: { uid: "real_uid_mismatch", email: "m@financy.app", displayName: "M", emailVerified: true, isGuest: false },
          lastActivity: Date.now(),
          expiresAt: Date.now() + 60_000,
        }),
      );
      (authService as any).getAuth = () => ({
        currentUser: { uid: "anon_leftover_uid", isAnonymous: true },
      });

      await assert.rejects(
        () => offlineFirstSync.syncWithFirebase(),
        /Session mismatch.*anonymously/i,
        "Firebase-anonymous vs stored-real mismatch must throw an explicit error, never silent zero-sync",
      );
    }

    // ── 3. Guest data honesty copy matches wipe behavior ──
    {
      const signInHookSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "auth", "hooks", "useSignInScreen.ts"),
        "utf8",
      );
      assert.ok(
        signInHookSrc.includes("permanently deleted"),
        "Guest prompt must honestly state guest data is permanently deleted on sign-out/sign-in",
      );
      assert.ok(
        !signInHookSrc.includes("keep this data and enable sync"),
        "False promise to keep guest data must be removed",
      );
      const settingsSectionsSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "settings", "components", "SettingsSections.tsx"),
        "utf8",
      );
      assert.ok(
        settingsSectionsSrc.includes("deletes local guest data"),
        "Settings guest sign-in row must honestly state local guest data is deleted",
      );
    }

    // ── 4A. Minors: Arabic spelled numbers 1-9 + compounds ("خمسة جنيه", "خمسة وعشرين جنيه") ──
    {
      assert.equal(parseSimpleArabicSpelledNumber("خمسة"), 5);
      assert.equal(parseSimpleArabicSpelledNumber("خمسة وعشرين"), 25);
      assert.equal(parseSimpleArabicSpelledNumber("مية وخمسين"), 150);
      assert.equal(parseSimpleArabicSpelledNumber("ألف وخمسمية"), 1500);
      assert.equal(parseSimpleArabicSpelledNumber("خمسة وعشرين ألف"), 25000);

      const groundedFive = validateGroundedNumbers("دفعت خمسة جنيه بس النهاردة.", {
        snapshot: { todayExpenses: 5 },
      });
      assert.equal(groundedFive.valid, true, 'Spelled "خمسة جنيه" grounded in snapshot must pass');

      const groundedCompound = validateGroundedNumbers("صرفت خمسة وعشرين جنيه على القهوة.", {
        snapshot: { todayExpenses: 25 },
      });
      assert.equal(groundedCompound.valid, true, 'Spelled "خمسة وعشرين جنيه" grounded in snapshot must pass');

      const ungroundedFive = validateGroundedNumbers("دفعت خمسة جنيه بس النهاردة.", {
        snapshot: { todayExpenses: 880 },
      });
      assert.equal(ungroundedFive.valid, false, 'Ungrounded "خمسة جنيه" must still be caught');
    }

    // ── 4B. Minors: Durable retry queue for JS-only background QuickLog ──
    {
      await AsyncStorage.clear();
      const NotificationService = require("../../src/infrastructure/notifications/notificationService").default;
      const svc = NotificationService.getInstance();
      const origHandle = svc.handleNudgeResponse.bind(svc);
      let shouldFail = true;
      let calls = 0;
      svc.handleNudgeResponse = async () => {
        calls += 1;
        if (shouldFail) throw new Error("SIMULATED_JS_BG_DB_FAIL");
        return { pendingAdded: 1 };
      };

      try {
        await enqueuePendingJsNudgeAction({
          responseKey: "nudge_js_1::NUDGE_QUICK_REPLY",
          notificationId: "nudge_js_1",
          actionId: "NUDGE_QUICK_REPLY",
          payload: { type: "smart_nudge", nudgeId: "nudge_js_1" },
          userText: "coffee 45",
          receivedAtMs: Date.now(),
        });

        const firstAttempt = await drainPendingJsNudgeActions();
        assert.equal(firstAttempt.failed, 1);
        assert.equal(firstAttempt.processed, 0);
        assert.equal(
          await isNotificationResponseCompleted("nudge_js_1::NUDGE_QUICK_REPLY"),
          false,
          "Failed JS QuickLog must NOT be marked completed",
        );
        assert.equal(
          (await loadPendingJsNudgeActions()).length,
          1,
          "Failed JS QuickLog must stay persisted in durable queue for retry",
        );

        shouldFail = false;
        const secondAttempt = await drainPendingJsNudgeActions();
        assert.equal(secondAttempt.processed, 1);
        assert.equal(calls, 2);
        assert.equal(
          await isNotificationResponseCompleted("nudge_js_1::NUDGE_QUICK_REPLY"),
          true,
          "Retried JS QuickLog marked completed after success",
        );
        assert.equal(
          await AsyncStorage.getItem(PENDING_JS_NUDGE_ACTIONS_KEY),
          null,
          "Durable JS retry queue cleared after success",
        );
      } finally {
        svc.handleNudgeResponse = origHandle;
      }
    }

    // ── 4C. Minors: Non-nudge bootstrap uses two-phase claim-after-handle ──
    {
      const bootstrapSrc = fs.readFileSync(
        path.join(repoRoot, "src", "app", "bootstrap", "useAppBootstrap.ts"),
        "utf8",
      );
      assert.ok(
        !bootstrapSrc.includes("claimNotificationResponseKey("),
        "useAppBootstrap must not pre-claim non-nudge notifications before handling",
      );
      const handleIdx = bootstrapSrc.indexOf("handlePendingOrSmsNotificationTap");
      const completeAfterIdx = bootstrapSrc.indexOf("completeNotificationResponseKey(responseKey)", handleIdx);
      assert.ok(
        handleIdx > 0 && completeAfterIdx > handleIdx,
        "Non-nudge bootstrap notification must persist claim AFTER handlePendingOrSmsNotificationTap succeeds",
      );
    }

    // ── 5. Light Mode Liquid Glass + AI Cloud Sync (Memories & Chats survive clean install) ──
    {
      const cardSrc = fs.readFileSync(
        path.join(repoRoot, "src", "shared", "ui", "Card.tsx"),
        "utf8",
      );
      assert.ok(
        !cardSrc.includes("elevation: 1") && !cardSrc.includes("elevation: isDark ? 0 : 2"),
        "Card.tsx must NOT set Android elevation > 0 on translucent light-mode glass cards",
      );
      assert.ok(
        cardSrc.includes("lightSpecularTopEdge"),
        "Card.tsx must render light-mode Liquid Glass specular highlight",
      );

      const rulesSrc = fs.readFileSync(path.join(repoRoot, "firestore-rules.txt"), "utf8");
      assert.ok(
        rulesSrc.includes("'ai_memories'") && rulesSrc.includes("'ai_chat_sessions'"),
        "Firestore rules must allow user-owned ai_memories and ai_chat_sessions subcollections",
      );

      // Clean install restore: local is empty -> cloud memories & chats restore completely
      const restoredMem = mergeAiMemories([], [
        {
          id: "mem_cloud_1",
          content: "Always link coffee expenses to Food budget",
          category: "budget_rule",
          source: "user",
          createdAt: "2026-12-20T10:00:00.000Z",
          updatedAt: "2026-12-20T10:00:00.000Z",
          updatedAtMs: Date.parse("2026-12-20T10:00:00.000Z"),
        },
        {
          id: "mem_cloud_deleted",
          deleted: true,
          updatedAtMs: Date.parse("2026-12-21T10:00:00.000Z"),
        },
      ]);
      assert.equal(restoredMem.merged.length, 1);
      assert.equal(restoredMem.merged[0].id, "mem_cloud_1");

      // Offline local memory merges and queues for upload; remote tombstone removes older local memory
      const mergedMem = mergeAiMemories(
        [
          {
            id: "mem_local_new",
            content: "Prefer Cash wallet for daily snacks",
            category: "wallet_rule",
            source: "user",
            createdAt: "2026-12-25T10:00:00.000Z",
            updatedAt: "2026-12-25T10:00:00.000Z",
          },
          {
            id: "mem_cloud_deleted",
            content: "Old memory deleted on another device",
            category: "preference",
            source: "ai",
            createdAt: "2026-12-19T10:00:00.000Z",
            updatedAt: "2026-12-19T10:00:00.000Z",
          },
        ],
        [
          {
            id: "mem_cloud_deleted",
            deleted: true,
            updatedAtMs: Date.parse("2026-12-21T10:00:00.000Z"),
          },
        ],
      );
      assert.equal(mergedMem.merged.length, 1);
      assert.equal(mergedMem.merged[0].id, "mem_local_new");
      assert.equal(mergedMem.toUpload.length, 1);

      // Cloud sanitization strips device-local file URIs while keeping full messages
      const sanitizedSession = sanitizeSessionForCloud({
        id: "sess_1",
        title: "December spending",
        periodFilter: "This Month",
        language: "ar",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:05:00.000Z",
        messages: [
          {
            id: "m1",
            role: "user",
            text: "صرفت كام النهاردة؟",
            imageUri: "file:///data/user/0/com.sobhy.financy/files/img.jpg",
            imageUris: ["file:///data/user/0/com.sobhy.financy/files/img.jpg"],
            audioUri: "file:///data/user/0/com.sobhy.financy/files/voice.m4a",
            createdAt: "2026-12-30T10:00:00.000Z",
          },
          {
            id: "m2",
            role: "assistant",
            text: "صرفت 120 جنيه النهاردة.",
            createdAt: "2026-12-30T10:00:05.000Z",
          },
        ],
      });
      assert.equal((sanitizedSession.messages?.[0] as any)?.imageUri, undefined);
      assert.equal((sanitizedSession.messages?.[0] as any)?.audioUri, undefined);
      assert.equal(sanitizedSession.messages?.length, 2);

      // Clean install restore of chat sessions from cloud
      const restoredChats = mergeAiChatSessions([], [sanitizedSession]);
      assert.equal(restoredChats.merged.length, 1);
      assert.equal(restoredChats.merged[0].id, "sess_1");
      assert.equal(restoredChats.merged[0].messages[1].text, "صرفت 120 جنيه النهاردة.");
    }

    // Clean up global header access back to default true
    setHeaderAiAccess(true);
    await clearAllSyncMetadata();
    console.log("PASS: AI gate, owner entitlement backfill, sync self-heal, guest honesty & minors tests passed");
  } finally {
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    (authService as any).getAuth = origGetAuth;
    setHeaderAiAccess(true);
    rawDb.close();
  }
}

if (require.main === module) {
  runAiGateAndSyncSelfHealTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

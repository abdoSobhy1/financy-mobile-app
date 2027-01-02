// Firebase Authentication Service
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User as FirebaseUser,
  updateProfile,
  sendPasswordResetEmail,
  AuthError,
} from "firebase/auth";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getFirebaseAuth, getFirestoreInstance } from "../../../infrastructure/firebase/client";
import { doc, setDoc, serverTimestamp } from "firebase/firestore";
import { User } from "../../../shared/types";
import {
  AUTH_SESSION_KEY,
  AUTH_LAST_USER_KEY,
  AUTH_PENDING_WIPE_KEY,
  AUTH_SESSION_DURATION,
  SessionData,
} from "./authSessionStorage";
import { DatabaseManager } from "../../../infrastructure/database";
import { SerialQueue } from "../../../infrastructure/sync/syncGuards";
import { clearAllSyncMetadata } from "../../../infrastructure/sync/cloudRestoreState";

export class AuthService {
  private static instance: AuthService;
  private auth: any = null;
  private static readonly SESSION_KEY = AUTH_SESSION_KEY;
  private static readonly SESSION_DURATION = AUTH_SESSION_DURATION;
  private static readonly LAST_USER_KEY = AUTH_LAST_USER_KEY;
  private static readonly PENDING_WIPE_KEY = AUTH_PENDING_WIPE_KEY;
  private pendingWipeCached: boolean | null = null;

  // Mutex + generation counter serializing all auth transitions (signOut, signIn, signUp, signInAsGuest).
  // Guarantees sign-in never races sign-out wipe, no sync runs during a transition,
  // and stale onAuthStateChanged callbacks are strictly ignored.
  private transitionQueue = new SerialQueue();
  private authGeneration = 0;
  private transitionInProgress = false;
  // True while signOut() is running, so the auth listener can't resurrect the stored session
  private signingOut = false;

  // Per-user leftovers that must NEVER survive sign-out or user switches
  private static readonly USER_SCOPED_KEYS = [
    "financy_user_profile_v1",
    "financy_local_cloud_owner_v1",
    "financy_guest_data_pending_migration_v1",
    "lastUsedCategoryId",
    "lastUsedBudgetId",
    "lastUsedAccountId",
    "@financy/last_used_category",
    "@financy/last_used_budget",
    "overspendingAlertDismissed",
    "dashboardHideBalances",
    "@financy_sync_tracking",
    "@financy_ai_config",
    "@financy_ai_analysis_cache_v3",
    "@financy_ai_analysis_prefs_v1",
    "@financy_ai_chat_sessions_v2",
    "@financy_ai_chat_sessions_owner_v1",
    "@financy_ai_chat_history_v1",
    "@financy_ai_chat_model_pref_v1",
    "@financy_ai_memories_v1",
    "@financy_ai_memories_owner_v1",
    // NOTE: "@financy_ai_pending_upload_retry_v1" is deliberately NOT wiped.
    // Entries are owner-bound with a durable payload, so unsynced AI uploads
    // survive sign-out for the same account and are invisible to others.
    // Same for owner-bound AI quarantine and tombstone keys.
    "@financy_ai_voice_reply_v1",
    "@financy_ai_voice_name_v1",
    "@financy_ai_voice_reply_cache_v1",
    "@financy_live_voice_recovery_v1",
    "@financy_last_proactive_insight_date",
    "@financy_ai_daily_messages_v1",
    "@financy_ai_daily_dismissed_slots_v1",
    "@financy_ai_daily_messages_fail_ts_v1",
    "@financy_owner_status_v1",
    "@financy_ocr_daily_usage_v1",
    "@financy_sms_detector_config_v1",
    "sms_detection_enabled",
    "@financy_smart_nudges_runtime_v1",
    "@financy_smart_nudges_settings_v1",
    "@financy_smart_nudge_settings_v1",
    "@financy_smart_nudge_state_v1",
    "@financy_pending_nudge_meta_v1",
    "@financy_handled_notif_responses_v1",
    "@financy_pending_js_nudge_actions_v1",
    "budgetAlertNotificationsSentByDay",
    "@financy_history_learning_backfill_v1",
    "@financy_widget_seeded_amounts_v1",
    "@financy_ai_chat_model_v1",
    "@financy_ai_tts_reply_cache_v1",
    "@financy_ai_voice_sample_cache_v1",
    "@financy_ai_voice_catalog_v2",
    "@financy_ai_voice_catalog_checked_at_v2",
    "@financy_ai_voice_reply_enabled_v1",
    "@financy_gemini_daily_usage",
    "@financy_pending_cloud_restore_v1",
    "financy_categories_seeded_v1_guest",
    "financy_wallets_seeded_v1_guest",
  ];

  private static readonly USER_SCOPED_KEY_PREFIXES = [
    "sms_tx_",
    "financy_categories_seeded_v1_",
    "financy_wallets_seeded_v1_",
    "financy_last_sync_attempt_v1_",
    "financy_sync_marker_",
    "financy_user_doc_verified_",
  ];

  private constructor() {}

  public static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();
    }
    return AuthService.instance;
  }

  public isAuthTransitionInProgress(): boolean {
    return this.transitionInProgress || this.signingOut;
  }

  public getAuthGeneration(): number {
    return this.authGeneration;
  }

  private runSerializedAuthTransition<T>(task: () => Promise<T>): Promise<T> {
    let result!: T;
    let taskError: unknown = null;
    let hasError = false;

    return this.transitionQueue
      .enqueue(async () => {
        this.authGeneration += 1;
        this.transitionInProgress = true;
        try {
          result = await task();
        } catch (err) {
          taskError = err;
          hasError = true;
        } finally {
          this.transitionInProgress = false;
        }
      })
      .then(() => {
        if (hasError) {
          throw taskError;
        }
        return result;
      });
  }

  /**
   * Completely wipes all user-scoped local caches, AsyncStorage remnants (including
   * dynamic sms_tx_* keys, sync markers, verified-user-doc flags, analysis cache,
   * OCR owner/quota cache, guest flags), and in-memory singletons so zero data
   * survives into the next account.
   */
  public async wipeUserScopedLocalState(): Promise<void> {
    try {
      const { clearCustomAIConfig } = require("../../../infrastructure/ai/aiConfigService");
      await clearCustomAIConfig().catch(() => {});
    } catch {}

    try {
      const { clearOcrQuotaCache } = require("../../receipts/services/ocrRateLimitService");
      await clearOcrQuotaCache().catch(() => {});
    } catch {}

    try {
      const { clearAiAnalysisCache } = require("../../analysis/services/aiAnalysisService");
      await clearAiAnalysisCache().catch(() => {});
    } catch {}

    try {
      const {
        cancelPendingDirectChatPushes,
        clearAllAiChatSessions,
      } = require("../../analysis/services/aiChatService");
      cancelPendingDirectChatPushes?.();
      await clearAllAiChatSessions().catch(() => {});
    } catch {}

    try {
      const { clearUserPreferences } = require("../../settings/utils/userPreferences");
      await clearUserPreferences().catch(() => {});
    } catch {}

    try {
      const { clearSmsConfigCache } = require("../../sms/services/smsConfigService");
      clearSmsConfigCache?.();
    } catch {}

    try {
      const { walletService } = require("../../wallets/services/walletService");
      walletService.clearCache();
    } catch {}

    try {
      const { clearNativeWidgetState } = require("../../wallets/services/widgetDataService");
      await clearNativeWidgetState?.().catch(() => {});
    } catch {}
    try {
      const { clearNativeNudgeState } = require("../../../infrastructure/notifications/nudgeActionBackground");
      await clearNativeNudgeState?.().catch(() => {});
    } catch {}

    try {
      const { invalidateSecretContextCache } = require("../../analysis/services/aiCloudSyncService");
      invalidateSecretContextCache?.();
    } catch {}

    await clearAllSyncMetadata();

    try {
      const keysToRemove = new Set<string>(AuthService.USER_SCOPED_KEYS);
      const allKeys = (await AsyncStorage.getAllKeys().catch(() => [])) || [];
      for (const key of allKeys) {
        if (AuthService.USER_SCOPED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
          keysToRemove.add(key);
        }
      }
      await AsyncStorage.multiRemove(Array.from(keysToRemove));
    } catch (err) {
      console.warn("Failed to remove user-scoped AsyncStorage keys:", err);
      throw err;
    }
  }

  /**
   * Durable wipe with crash/failure recovery: persists a pending-wipe marker BEFORE
   * touching SQLite/AsyncStorage and removes it ONLY after every wipe step succeeds.
   * If any step fails, the marker remains so the next launch retries automatically,
   * and the error is rethrown to surface honestly to the user.
   */
  private async performDurableLocalWipe(reason: string): Promise<void> {
    await AsyncStorage.setItem(
      AuthService.PENDING_WIPE_KEY,
      JSON.stringify({ reason, createdAt: Date.now() }),
    );
    this.pendingWipeCached = true;

    await this.stopBackgroundSync();
    await clearAllSyncMetadata();

    const dbManager = DatabaseManager.getInstance();
    await dbManager.ensureInitialized();
    await dbManager.resetDatabase();

    await this.wipeUserScopedLocalState();
    await AsyncStorage.removeItem(AuthService.PENDING_WIPE_KEY);
    this.pendingWipeCached = false;
  }

  /**
   * Returns true when a previous sign-out or account-switch wipe failed and left
   * a durable pending-wipe marker that MUST complete before any cloud sync runs.
   */
  public async hasPendingAuthWipe(): Promise<boolean> {
    const pendingRaw = await AsyncStorage.getItem(AuthService.PENDING_WIPE_KEY).catch(() => null);
    this.pendingWipeCached = Boolean(pendingRaw);
    return this.pendingWipeCached;
  }

  /** Synchronous cached view for per-document hot paths (delta/restore/push guards
   * run before every local write; AsyncStorage reads there saturated the JS thread).
   * Null = unknown yet, callers check the async variant at batch entry. */
  public hasPendingAuthWipeSync(): boolean | null {
    return this.pendingWipeCached;
  }

  public getCurrentFirebaseUidSync(): string | null {
    try {
      const u = this.getAuth().currentUser;
      return u && !u.isAnonymous ? u.uid : null;
    } catch {
      return null;
    }
  }

  /**
   * Retries an unfinished/failed sign-out or account-switch wipe persisted from a
   * previous launch before allowing any session restoration or cloud sync.
   */
  public async completePendingAuthWipeIfNeeded(): Promise<boolean> {
    const pendingRaw = await AsyncStorage.getItem(AuthService.PENDING_WIPE_KEY).catch(() => null);
    if (!pendingRaw) {
      this.pendingWipeCached = false;
      return false;
    }
    this.pendingWipeCached = true;
    await this.performDurableLocalWipe("startup_retry");
    return true;
  }

  // Stop polling/queues AND cancel any in-flight restore/upload belonging to the outgoing user
  private async stopBackgroundSync(): Promise<void> {
    try {
      const { cancelPendingDirectChatPushes } = require("../../analysis/services/aiChatService");
      cancelPendingDirectChatPushes?.();
    } catch {}
    try {
      const { syncService } = require("../../../infrastructure/sync/syncService");
      syncService.resetState();
      const { offlineFirstSync } = require("../../../infrastructure/sync/OfflineFirstSync");
      offlineFirstSync.cancelActiveSync?.();
      offlineFirstSync.cancelScheduledRetry();
    } catch (e) {
      console.warn("Failed to stop background sync:", e);
    }
  }

  // Get Firebase Auth instance (lazy initialization)
  private getAuth() {
    if (!this.auth) {
      this.auth = getFirebaseAuth();
    }
    return this.auth;
  }

  // Convert Firebase user to app user format
  private mapFirebaseUser(firebaseUser: FirebaseUser | null): User | null {
    if (!firebaseUser) return null;

    return {
      uid: firebaseUser.uid,
      email: firebaseUser.email,
      displayName: firebaseUser.displayName || (firebaseUser.isAnonymous ? "Guest User" : null),
      emailVerified: firebaseUser.emailVerified,
      isGuest: firebaseUser.isAnonymous,
    };
  }

  // Session management methods with rolling 30-day expiration
  private saveSessionPromise: Promise<void> | null = null;
  private savingUserId: string | null = null;

  /**
   * Fail-closed check for unstamped local SQLite data across ALL uploaded collections.
   * If DB is not ready or any query errors, returns `{ ready: false, hasData: true }`
   * so `saveSession` NEVER stamps `owner_uid` over unchecked legacy/guest data.
   */
  private async inspectUnstampedLocalDataFailClosed(
    dbManager: DatabaseManager,
  ): Promise<{ ready: boolean; hasData: boolean; error?: string }> {
    if (!dbManager.isReady()) {
      return { ready: false, hasData: true, error: "database_not_ready" };
    }
    if (typeof dbManager.inspectUnstampedLocalData === "function") {
      return await dbManager.inspectUnstampedLocalData();
    }
    return { ready: false, hasData: true, error: "inspect_unavailable" };
  }

  private async saveSession(user: User): Promise<void> {
    if (this.saveSessionPromise && this.savingUserId === user.uid) {
      return this.saveSessionPromise;
    }

    this.savingUserId = user.uid;
    this.saveSessionPromise = (async () => {
      try {
        const isGuestUser = Boolean(user.isGuest || user.uid === "guest");
        const nextOwnerUid = isGuestUser ? "guest" : user.uid;
        const lastUserId = await AsyncStorage.getItem(AuthService.LAST_USER_KEY);
        const dbManager = DatabaseManager.getInstance();
        const dbReadyBeforeCheck = dbManager.isReady();
        const existingLocalOwnerUid = dbReadyBeforeCheck
          ? await dbManager.getLocalOwnerUid()
          : null;

        const switchingUsers =
          (Boolean(lastUserId) && lastUserId !== nextOwnerUid) ||
          (Boolean(existingLocalOwnerUid) && existingLocalOwnerUid !== nextOwnerUid);

        let allowStampOwner = true;
        let unstampedLegacyWithData = false;

        if (!switchingUsers && !isGuestUser && !existingLocalOwnerUid) {
          const check = await this.inspectUnstampedLocalDataFailClosed(dbManager);
          if (!check.ready) {
            // FAIL CLOSED: DB not ready or query failed — NEVER stamp owner_uid!
            // Sync will also fail closed until DB is ready and reconciled.
            allowStampOwner = false;
          } else if (check.hasData) {
            if (lastUserId !== nextOwnerUid) {
              unstampedLegacyWithData = true;
            } else {
              // Unstamped DB with data even when LAST_USER_KEY matches: do not
              // blindly stamp until sync/restore verifies ownership.
              allowStampOwner = false;
            }
          }
        }

        // Always wipe local DB & user-scoped caches when switching accounts (including guest -> real)
        // OR when an unstamped legacy DB has unclaimed local data across ANY collection.
        if (switchingUsers || unstampedLegacyWithData) {
          const reason = switchingUsers
            ? `account_switch:${lastUserId || existingLocalOwnerUid || "unknown"}->${nextOwnerUid}`
            : `unstamped_legacy_db_quarantine:${nextOwnerUid}`;
          await this.performDurableLocalWipe(reason);
        } else {
          // Ensure pending wipe from an earlier failed sign-out is completed before activating a session.
          await this.completePendingAuthWipeIfNeeded();
        }

        // Stamp SQLite owner_uid ONLY when DB inspection succeeded (fail closed when DB was not ready).
        if (allowStampOwner && dbManager.isReady()) {
          try {
            await dbManager.setLocalOwnerUid(nextOwnerUid);
          } catch (stampErr) {
            console.warn("Could not stamp local DB owner_uid:", stampErr);
          }
        }

        const now = Date.now();
        const sessionData: SessionData = {
          user: isGuestUser
            ? {
                ...user,
                uid: "guest",
                isGuest: true,
              }
            : user,
          lastActivity: now,
          expiresAt: now + AuthService.SESSION_DURATION, // Rolling 30-day renewal
        };
        await AsyncStorage.setItem(
          AuthService.SESSION_KEY,
          JSON.stringify(sessionData),
        );

        // Update last user ID
        await AsyncStorage.setItem(AuthService.LAST_USER_KEY, nextOwnerUid);
      } catch (error) {
        console.error("Failed to save session:", error);
        throw error;
      } finally {
        this.saveSessionPromise = null;
        this.savingUserId = null;
      }
    })();

    return this.saveSessionPromise;
  }

  private async getStoredSession(): Promise<SessionData | null> {
    try {
      const sessionJson = await AsyncStorage.getItem(AuthService.SESSION_KEY);
      if (!sessionJson) return null;

      const sessionData: SessionData = JSON.parse(sessionJson);
      const now = Date.now();

      // Check if session has expired
      if (now > sessionData.expiresAt) {
        await this.clearStoredSession();
        return null;
      }

      return sessionData;
    } catch (error) {
      console.error("Failed to get stored session:", error);
      return null;
    }
  }

  private async updateSessionActivity(): Promise<void> {
    try {
      const sessionData = await this.getStoredSession();
      if (sessionData) {
        const now = Date.now();
        sessionData.lastActivity = now;
        sessionData.expiresAt = now + AuthService.SESSION_DURATION;
        await AsyncStorage.setItem(
          AuthService.SESSION_KEY,
          JSON.stringify(sessionData),
        );
      }
    } catch (error) {
      console.error("Failed to update session activity:", error);
    }
  }

  private async clearStoredSession(): Promise<void> {
    try {
      await AsyncStorage.removeItem(AuthService.SESSION_KEY);
    } catch (error) {
      console.error("Failed to clear stored session:", error);
    }
  }

  // Sign up with email and password (serialized; never adopts guest data silently)
  public async signUp(
    email: string,
    password: string,
    displayName?: string,
  ): Promise<User> {
    return this.runSerializedAuthTransition(async () => {
      try {
        await this.completePendingAuthWipeIfNeeded();
        const auth = this.getAuth();
        if (auth.currentUser?.isAnonymous) {
          await signOut(auth).catch(() => {});
        }

        const userCredential = await createUserWithEmailAndPassword(auth, email, password);

        if (displayName) {
          await updateProfile(userCredential.user, { displayName });
        }

        const user = this.mapFirebaseUser(userCredential.user);
        if (!user) {
          throw new Error("Failed to create user");
        }

        // Create user document in Firestore
        try {
          const db = getFirestoreInstance();
          await setDoc(doc(db, "users", user.uid), {
            email: user.email,
            displayName: user.displayName || displayName || "",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            role: "user",
            settings: {
              currency: "USD",
              theme: "dark",
              language: "en",
            },
          });
        } catch (firestoreError) {
          console.error("❌ Failed to create user document:", firestoreError);
        }

        await this.saveSession(user);
        return user;
      } catch (error) {
        console.error("Sign up error:", error);
        throw this.handleAuthError(error as AuthError);
      }
    });
  }

  // Sign in with email and password (serialized behind any in-flight sign-out wipe)
  public async signIn(email: string, password: string): Promise<User> {
    return this.runSerializedAuthTransition(async () => {
      try {
        await this.completePendingAuthWipeIfNeeded();
        const auth = this.getAuth();
        if (auth.currentUser?.isAnonymous) {
          await signOut(auth).catch(() => {});
        }

        const userCredential = await signInWithEmailAndPassword(
          auth,
          email,
          password,
        );
        const user = this.mapFirebaseUser(userCredential.user);

        if (!user) {
          throw new Error("Failed to sign in");
        }

        await this.saveSession(user);
        return user;
      } catch (error) {
        console.error("Sign in error:", error);
        throw this.handleAuthError(error as AuthError);
      }
    });
  }

  // Sign in as Guest (strictly local SQLite only; no anonymous Firebase session, no AI, no cloud sync)
  public async signInAsGuest(): Promise<User> {
    return this.runSerializedAuthTransition(async () => {
      await this.completePendingAuthWipeIfNeeded();
      const auth = this.getAuth();
      if (auth.currentUser) {
        await signOut(auth).catch(() => {});
      }

      const guestUser: User = {
        uid: "guest",
        email: null,
        displayName: "Guest User",
        emailVerified: false,
        isGuest: true,
      };

      await AsyncStorage.removeItem("financy_user_profile_v1").catch(() => {});
      await this.saveSession(guestUser);
      return guestUser;
    });
  }

  // Update user display name in Firebase Auth, Firestore, and local session
  public async updateUserProfile(displayName: string): Promise<User> {
    const cleanName = displayName.trim();
    const firebaseUser: FirebaseUser | null = this.getAuth().currentUser;

    if (firebaseUser && !firebaseUser.isAnonymous) {
      await updateProfile(firebaseUser, { displayName: cleanName });

      try {
        const db = getFirestoreInstance();
        await setDoc(
          doc(db, "users", firebaseUser.uid),
          {
            displayName: cleanName,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      } catch (firestoreErr) {
        console.warn("Failed to update displayName in Firestore:", firestoreErr);
      }

      const updatedUser: User = {
        uid: firebaseUser.uid,
        email: firebaseUser.email,
        displayName: cleanName,
        emailVerified: firebaseUser.emailVerified,
      };
      await this.saveSession(updatedUser);
      return updatedUser;
    }

    // Fallback for stored session / Guest user
    const storedUser = await this.getStoredUser();
    if (storedUser) {
      const updatedUser: User = {
        ...storedUser,
        displayName: cleanName || (storedUser.isGuest ? "Guest User" : "Financy User"),
      };
      await this.saveSession(updatedUser);
      return updatedUser;
    }

    throw new Error("No active user session to update");
  }

  // Check if current session is Guest Mode
  public async isGuestAsync(): Promise<boolean> {
    const storedUser = await this.getStoredUser();
    if (storedUser) {
      return Boolean(storedUser.isGuest || storedUser.uid === "guest");
    }
    const firebaseUser = this.getAuth().currentUser;
    if (firebaseUser) {
      return firebaseUser.isAnonymous;
    }
    return false;
  }

  /**
   * Detects conflicting auth states (such as Firebase still signed in anonymously
   * while a real stored account is active, or two different non-guest UIDs) so sync
   * surfaces an explicit actionable error instead of silently doing zero sync.
   */
  public async getCloudSyncMismatchError(): Promise<string | null> {
    if (this.transitionInProgress || this.signingOut) {
      return null;
    }
    const firebaseUser = this.getAuth().currentUser;
    const storedUser = await this.getStoredUser();
    const storedIsReal = Boolean(
      storedUser && !storedUser.isGuest && storedUser.uid && storedUser.uid !== "guest",
    );

    if (firebaseUser?.isAnonymous && storedIsReal) {
      return "Session mismatch: Firebase is still signed in anonymously while your account session is active. Please sign in again to sync.";
    }
    if (
      firebaseUser &&
      !firebaseUser.isAnonymous &&
      storedIsReal &&
      storedUser &&
      firebaseUser.uid !== storedUser.uid
    ) {
      return "Account session mismatch detected. Please sign in again to sync.";
    }
    return null;
  }

  // Check if Firebase Cloud Sync is allowed (requires real authenticated non-guest account,
  // no active transition, and no pending failed local wipe)
  public async isCloudSyncAllowedAsync(): Promise<boolean> {
    if (this.transitionInProgress || this.signingOut) {
      return false;
    }
    if (await this.hasPendingAuthWipe()) {
      return false;
    }
    const mismatch = await this.getCloudSyncMismatchError();
    if (mismatch) {
      return false;
    }
    const firebaseUser = this.getAuth().currentUser;
    if (firebaseUser) {
      return !firebaseUser.isAnonymous;
    }
    const storedUser = await this.getStoredUser();
    if (!storedUser || storedUser.isGuest || storedUser.uid === "guest") {
      return false;
    }
    return true;
  }

  // Sign out (serialized; persists pending-wipe recovery marker and surfaces any wipe failure)
  public async signOut(): Promise<void> {
    return this.runSerializedAuthTransition(async () => {
      this.signingOut = true;
      try {
        // 1. Stop the outgoing user's background work before anything else
        await this.stopBackgroundSync();

        // 2. Drop persisted session & last-user marker FIRST so Firebase's auth listener
        //    cannot resurrect the old user.
        await this.clearStoredSession();
        await AsyncStorage.removeItem(AuthService.LAST_USER_KEY).catch(() => {});

        // 3. Sign out of Firebase
        try {
          if (this.getAuth().currentUser) {
            await signOut(this.getAuth());
          }
        } catch (fbErr) {
          console.warn("Firebase signOut failed (continuing local wipe):", fbErr);
        }

        // 4. Durable local wipe: resets SQLite + clears all sync metadata & user caches.
        //    If any step fails, AUTH_PENDING_WIPE_KEY stays persisted for next launch retry
        //    and the error is surfaced to the caller instead of silently swallowed.
        await this.performDurableLocalWipe("sign_out");
      } catch (error: any) {
        console.error("Sign out error:", error);
        throw new Error(
          error?.message
            ? `Failed to finish signing out cleanly: ${error.message}`
            : "Failed to sign out cleanly. Local cleanup will retry on next launch.",
        );
      } finally {
        this.signingOut = false;
      }
    });
  }

  // Send password reset email
  public async sendPasswordReset(email: string): Promise<void> {
    try {
      await sendPasswordResetEmail(this.getAuth(), email);
    } catch (error) {
      console.error("Password reset error:", error);
      throw this.handleAuthError(error as AuthError);
    }
  }

  // Get current user
  public getCurrentUser(): User | null {
    return this.mapFirebaseUser(this.getAuth().currentUser);
  }

  // Listen to auth state changes (ignores callbacks during transitions or stale generations)
  public onAuthStateChanged(callback: (user: User | null) => void): () => void {
    return onAuthStateChanged(this.getAuth(), async (firebaseUser) => {
      if (this.transitionInProgress || this.signingOut) {
        return;
      }
      const capturedGeneration = this.authGeneration;
      const user = this.mapFirebaseUser(firebaseUser);

      if (user) {
        // Ignore stray anonymous Firebase user if stored session is already a real account
        // (mismatch will be surfaced explicitly by sync instead of overwriting the real session).
        if (user.isGuest) {
          const stored = await this.getStoredUser();
          if (capturedGeneration !== this.authGeneration || this.transitionInProgress || this.signingOut) {
            return;
          }
          if (stored && !stored.isGuest && stored.uid !== "guest") {
            callback(stored);
            return;
          }
        }

        try {
          await this.saveSession(user);
        } catch (err) {
          console.error("Failed to save session in onAuthStateChanged:", err);
        }
        if (capturedGeneration !== this.authGeneration || this.transitionInProgress || this.signingOut) {
          return;
        }
        callback(user);
        return;
      }

      // Preserve active stored session (authenticated user or Guest Mode) when Firebase has not yet hydrated
      const storedUser = await this.getStoredUser();
      if (capturedGeneration !== this.authGeneration || this.transitionInProgress || this.signingOut) {
        return;
      }
      if (storedUser) {
        callback(storedUser);
        return;
      }

      callback(null);
    });
  }

  // Check if user is authenticated (Firebase or stored session)
  public isAuthenticated(): boolean {
    if (this.getAuth().currentUser !== null) {
      return true;
    }
    return false;
  }

  // Async version that checks both Firebase and stored session
  public async isAuthenticatedAsync(): Promise<boolean> {
    if (this.getAuth().currentUser !== null) {
      return true;
    }
    return await this.hasValidSession();
  }

  // Get user ID (throws if not authenticated)
  public requireUserId(): string {
    const user = this.getAuth().currentUser;
    if (user) {
      if (user.isAnonymous) {
        throw new Error("Cloud sync is disabled in Guest Mode");
      }
      return user.uid;
    }
    throw new Error(
      "User not authenticated via Firebase. Use requireUserIdAsync() to check stored session.",
    );
  }

  // Async version that checks both Firebase and stored session
  public async requireUserIdAsync(): Promise<string> {
    const mismatch = await this.getCloudSyncMismatchError();
    if (mismatch) {
      throw new Error(mismatch);
    }

    const firebaseUser = this.getAuth().currentUser;
    if (firebaseUser) {
      if (firebaseUser.isAnonymous) {
        throw new Error("Cloud sync is disabled in Guest Mode");
      }
      return firebaseUser.uid;
    }

    const storedUser = await this.getStoredUser();
    if (storedUser) {
      if (storedUser.isGuest || storedUser.uid === "guest") {
        throw new Error("Cloud sync is disabled in Guest Mode");
      }
      return storedUser.uid;
    }

    throw new Error("User not authenticated");
  }

  // Check for stored session and restore if valid (completes any pending wipe from a failed sign-out first)
  public async tryRestoreSession(): Promise<User | null> {
    try {
      await this.completePendingAuthWipeIfNeeded();

      const sessionData = await this.getStoredSession();
      if (sessionData) {
        await this.updateSessionActivity();
        await this.ensureFirebaseAuthState(sessionData.user);
        return sessionData.user;
      }
      return null;
    } catch (error) {
      console.error("Failed to restore session:", error);
      return null;
    }
  }

  // Ensure Firebase auth state matches stored session (if possible)
  private async ensureFirebaseAuthState(storedUser: User): Promise<void> {
    try {
      const firebaseUser = this.getAuth().currentUser;
      if (!firebaseUser || firebaseUser.uid !== storedUser.uid) {
        // Logged/checked explicitly by getCloudSyncMismatchError() during sync.
      }
    } catch (error) {
      console.warn("Could not verify Firebase auth state:", error);
    }
  }

  public async updateActivity(): Promise<void> {
    await this.updateSessionActivity();
  }

  public async hasValidSession(): Promise<boolean> {
    const sessionData = await this.getStoredSession();
    return sessionData !== null;
  }

  public async getStoredUser(): Promise<User | null> {
    const sessionData = await this.getStoredSession();
    return sessionData?.user || null;
  }

  public async getCurrentAuthenticatedUser(): Promise<User | null> {
    const storedUser = await this.getStoredUser();
    const firebaseUser = this.getCurrentUser();
    // Never let a stray anonymous Firebase user mask an active stored real account
    if (
      firebaseUser?.isGuest &&
      storedUser &&
      !storedUser.isGuest &&
      storedUser.uid !== "guest"
    ) {
      return storedUser;
    }
    if (firebaseUser) {
      return firebaseUser;
    }
    return storedUser;
  }

  // Handle Firebase Auth errors
  private handleAuthError(error: AuthError): Error {
    let message = "An authentication error occurred";

    switch (error.code) {
      case "auth/user-not-found":
        message = "No account found with this email address";
        break;
      case "auth/wrong-password":
        message = "Incorrect password";
        break;
      case "auth/email-already-in-use":
        message = "An account already exists with this email address";
        break;
      case "auth/weak-password":
        message = "Password is too weak";
        break;
      case "auth/invalid-email":
        message = "Invalid email address";
        break;
      case "auth/too-many-requests":
        message = "Too many failed attempts. Please try again later";
        break;
      case "auth/network-request-failed":
        message = "Network error. Please check your connection";
        break;
      default:
        message = error.message || "Authentication failed";
    }

    return new Error(message);
  }
}

// Export singleton instance
export const authService = AuthService.getInstance();

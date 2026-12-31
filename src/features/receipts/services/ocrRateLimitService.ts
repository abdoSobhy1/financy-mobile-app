import AsyncStorage from "@react-native-async-storage/async-storage";
import { doc, getDoc } from "firebase/firestore";
import { authService } from "../../auth/services/authService";
import { getFirestoreInstance } from "../../../infrastructure/firebase/client";
import {
  fetchHostedGeminiEntitlement,
  type HostedGeminiEntitlementResponse,
} from "../../../infrastructure/ai/geminiGateway";

export interface OcrQuotaStatus {
  isUnlimited: boolean;
  usedToday: number;
  dailyLimit: number;
  remainingToday: number;
  canScan: boolean;
  reason?: string;
}

const DEFAULT_DAILY_LIMIT = 3;
const LOCAL_USAGE_STORAGE_KEY = "@financy_ocr_daily_usage_v1";
const OWNER_STATUS_STORAGE_KEY = "@financy_owner_status_v1";
const OWNER_CLOUD_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;
const OWNER_PERSISTED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const NON_OWNER_CLOUD_REFRESH_TTL_MS = 10 * 60 * 1000;

/**
 * Security note (Phase 3 audit):
 * - No shared account credentials (`EXPO_PUBLIC_OCR_LEDGER_EMAIL`/`PASS`) are ever bundled in client code.
 * - Client-writable `users/{uid}` fields (`role`, `unlimitedOcr`) are NEVER trusted for entitlements.
 * - Cloud entitlements are read strictly from server-managed, read-only `entitlements/{uid}`
 *   (write: false in firestore-rules.txt), while hosted Worker endpoints enforce server-side quotas.
 * - Offline / guest scans fall back cleanly to the local daily counter.
 */

function getTodayDateString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

interface LocalQuotaCache {
  date: string;
  count: number;
  dailyLimit?: number;
  isUnlimited?: boolean;
  uid?: string;
  reason?: string;
  updatedAt: number;
}

interface PersistedOwnerCache {
  uid: string;
  isOwner: boolean;
  reason?: string;
  verifiedAt: number;
}

let memoryOwnerCache: PersistedOwnerCache | null = null;
let ownerHydrationPromise: Promise<PersistedOwnerCache | null> | null = null;

let memoryQuotaCache: {
  date: string;
  uid: string;
  status: OcrQuotaStatus;
  syncedAt: number;
} | null = null;

let backgroundSyncPromise: Promise<OcrQuotaStatus> | null = null;
let backgroundSyncUid: string | null = null;
const quotaListeners = new Set<(status: OcrQuotaStatus) => void>();

async function readPersistedOwnerCache(): Promise<PersistedOwnerCache | null> {
  if (memoryOwnerCache) return memoryOwnerCache;
  if (ownerHydrationPromise) return ownerHydrationPromise;

  ownerHydrationPromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(OWNER_STATUS_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.uid === "string" &&
        typeof parsed.isOwner === "boolean" &&
        typeof parsed.verifiedAt === "number" &&
        Date.now() - parsed.verifiedAt <= OWNER_PERSISTED_MAX_AGE_MS
      ) {
        memoryOwnerCache = parsed as PersistedOwnerCache;
        return memoryOwnerCache;
      }
    } catch {
      // Ignore storage read errors
    } finally {
      ownerHydrationPromise = null;
    }
    return null;
  })();

  return ownerHydrationPromise;
}

async function writePersistedOwnerCache(entry: PersistedOwnerCache | null): Promise<void> {
  memoryOwnerCache = entry;
  try {
    if (!entry) {
      await AsyncStorage.removeItem(OWNER_STATUS_STORAGE_KEY);
    } else {
      await AsyncStorage.setItem(OWNER_STATUS_STORAGE_KEY, JSON.stringify(entry));
    }
  } catch {
    // Ignore storage write errors
  }
}

void readPersistedOwnerCache();

function notifyQuotaListeners(status: OcrQuotaStatus) {
  quotaListeners.forEach((listener) => {
    try {
      listener(status);
    } catch {
      // Ignore listener errors
    }
  });
}

export function subscribeOcrQuota(
  listener: (status: OcrQuotaStatus) => void,
): () => void {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

export function getCachedOcrQuotaSync(expectedUid?: string): OcrQuotaStatus | null {
  const today = getTodayDateString();
  if (
    memoryQuotaCache &&
    memoryQuotaCache.date === today &&
    (!expectedUid || memoryQuotaCache.uid === expectedUid)
  ) {
    return memoryQuotaCache.status;
  }
  if (
    expectedUid &&
    expectedUid !== "guest" &&
    memoryOwnerCache &&
    memoryOwnerCache.uid === expectedUid &&
    memoryOwnerCache.isOwner &&
    Date.now() - memoryOwnerCache.verifiedAt <= OWNER_PERSISTED_MAX_AGE_MS
  ) {
    return buildQuotaStatus(0, DEFAULT_DAILY_LIMIT, true, memoryOwnerCache.reason);
  }
  return null;
}

export function isInfiniteOcrUserSync(): boolean {
  return Boolean(getCachedOcrQuotaSync()?.isUnlimited);
}

export async function isInfiniteOcrUser(): Promise<boolean> {
  const status = await getOcrQuotaStatus({ fast: true });
  return Boolean(status.isUnlimited);
}

export function prefetchOcrQuota(): void {
  getOcrQuotaStatus({ fast: true }).catch(() => {});
}

async function getLocalQuotaCache(today: string): Promise<LocalQuotaCache | null> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_USAGE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.date === today && typeof parsed.count === "number") {
      return parsed as LocalQuotaCache;
    }
  } catch {
    // Ignore local read errors
  }
  return null;
}

async function setLocalQuotaCache(cache: LocalQuotaCache): Promise<void> {
  try {
    await AsyncStorage.setItem(LOCAL_USAGE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore local write errors
  }
}

function buildQuotaStatus(
  usedToday: number,
  dailyLimit: number,
  isUnlimited: boolean,
  reason?: string,
): OcrQuotaStatus {
  if (isUnlimited) {
    return {
      isUnlimited: true,
      usedToday: 0,
      dailyLimit,
      remainingToday: 999,
      canScan: true,
      reason,
    };
  }
  const remainingToday = Math.max(0, dailyLimit - usedToday);
  return {
    isUnlimited: false,
    usedToday,
    dailyLimit,
    remainingToday,
    canScan: remainingToday > 0,
    reason,
  };
}

export interface OcrEntitlementResolverDeps {
  readFirestoreEntitlement?: (uid: string) => Promise<{
    exists: boolean;
    data?: Record<string, unknown>;
  } | null>;
  fetchServerEntitlement?: () => Promise<HostedGeminiEntitlementResponse | null>;
}

async function defaultReadFirestoreEntitlement(uid: string): Promise<{
  exists: boolean;
  data?: Record<string, unknown>;
} | null> {
  const snap = await getDoc(doc(getFirestoreInstance(), "entitlements", uid)).catch(() => null);
  if (!snap) return null;
  if (!snap.exists()) return { exists: false };
  return {
    exists: true,
    data: (snap.data() || {}) as Record<string, unknown>,
  };
}

async function defaultFetchServerEntitlement(): Promise<HostedGeminiEntitlementResponse | null> {
  try {
    return await fetchHostedGeminiEntitlement();
  } catch {
    return null;
  }
}

export async function syncOcrQuotaFromCloud(
  deps?: OcrEntitlementResolverDeps,
): Promise<OcrQuotaStatus> {
  const currentUser = await authService.getCurrentAuthenticatedUser();
  const isSignedInAccount = Boolean(
    currentUser && !currentUser.isGuest && currentUser.uid !== "guest",
  );
  const activeUid = isSignedInAccount && currentUser ? currentUser.uid : "guest";

  if (!deps && backgroundSyncPromise && backgroundSyncUid === activeUid) {
    return backgroundSyncPromise;
  }

  const readFirestoreEntitlement =
    deps?.readFirestoreEntitlement ?? defaultReadFirestoreEntitlement;
  const fetchServerEntitlement =
    deps?.fetchServerEntitlement ?? defaultFetchServerEntitlement;

  const syncPromise = (async () => {
    const today = getTodayDateString();
    const [localCache, persistedOwner] = await Promise.all([
      getLocalQuotaCache(today),
      readPersistedOwnerCache(),
    ]);
    const hasCachedOwnerForUid = Boolean(
      isSignedInAccount &&
      persistedOwner &&
      persistedOwner.uid === activeUid &&
      persistedOwner.isOwner &&
      Date.now() - persistedOwner.verifiedAt <= OWNER_PERSISTED_MAX_AGE_MS,
    );

    let dailyLimit = localCache?.dailyLimit || DEFAULT_DAILY_LIMIT;
    const maxUsedToday = localCache?.count || 0;
    let isUnlimited = false;
    let reason: string | undefined;
    // Only set true when we receive an AUTHORITATIVE server verdict.
    // A missing `entitlements/{uid}` doc alone is INCONCLUSIVE (e.g., before
    // backfill runs) and MUST NEVER overwrite a valid cached `isOwner: true`.
    let authoritativeCloudVerdict = false;

    if (isSignedInAccount && currentUser) {
      try {
        const entitlementDoc = await readFirestoreEntitlement(currentUser.uid);

        if (entitlementDoc?.exists) {
          const data = entitlementDoc.data || {};
          dailyLimit =
            typeof data.dailyLimit === "number" && data.dailyLimit > 0
              ? data.dailyLimit
              : DEFAULT_DAILY_LIMIT;
          if (data.unlimitedOcr === true || data.tier === "owner") {
            isUnlimited = true;
            reason = "server_entitlement";
            authoritativeCloudVerdict = true;
          }
        }

        // If the Firestore entitlement doc is missing OR does not yet grant owner,
        // ask the Worker entitlement endpoint, which verifies owner server-side and
        // idempotently backfills `entitlements/{uid}` on first login.
        if (!isUnlimited) {
          const serverEntitlement = await fetchServerEntitlement();
          if (
            serverEntitlement &&
            typeof serverEntitlement.isOwner === "boolean" &&
            (!serverEntitlement.uid || serverEntitlement.uid === currentUser.uid)
          ) {
            authoritativeCloudVerdict = true;
            if (
              typeof serverEntitlement.dailyLimit === "number" &&
              serverEntitlement.dailyLimit > 0
            ) {
              dailyLimit = serverEntitlement.dailyLimit;
            }
            if (serverEntitlement.isOwner || serverEntitlement.unlimitedOcr) {
              isUnlimited = true;
              reason = serverEntitlement.reason || "worker_entitlement_backfill";
            } else {
              isUnlimited = false;
              reason = serverEntitlement.reason;
            }
          } else if (entitlementDoc?.exists) {
            // Existing doc explicitly says non-owner and worker was unreachable;
            // trust existing doc ONLY when it does not conflict with cached owner,
            // or if there is no cached owner.
            if (!hasCachedOwnerForUid) {
              authoritativeCloudVerdict = true;
            }
          }
        }
      } catch (err) {
        console.warn("[OcrRateLimit] Server entitlement read unavailable, using local quota:", err);
      }
    }

    if (!authoritativeCloudVerdict && hasCachedOwnerForUid) {
      isUnlimited = true;
      reason = persistedOwner?.reason || "owner_cached";
    }

    const status = buildQuotaStatus(maxUsedToday, dailyLimit, isUnlimited, reason);
    const nowMs = Date.now();
    memoryQuotaCache = {
      date: today,
      uid: activeUid,
      status,
      syncedAt: authoritativeCloudVerdict ? nowMs : 0,
    };

    if (authoritativeCloudVerdict && isSignedInAccount) {
      await writePersistedOwnerCache({
        uid: activeUid,
        isOwner: isUnlimited,
        reason,
        verifiedAt: nowMs,
      });
    }

    await setLocalQuotaCache({
      date: today,
      count: maxUsedToday,
      dailyLimit,
      isUnlimited,
      uid: activeUid,
      reason,
      updatedAt: nowMs,
    });

    notifyQuotaListeners(status);
    return status;
  })();

  if (!deps) {
    backgroundSyncUid = activeUid;
    backgroundSyncPromise = syncPromise;
  }
  try {
    return await syncPromise;
  } finally {
    if (!deps && backgroundSyncPromise === syncPromise) {
      backgroundSyncPromise = null;
      backgroundSyncUid = null;
    }
  }
}

/**
 * Triggers automatic owner entitlement verification & idempotent Firestore
 * `entitlements/{uid}` backfill upon real account login.
 */
export async function refreshOwnerEntitlementOnLogin(
  deps?: OcrEntitlementResolverDeps,
): Promise<OcrQuotaStatus> {
  return syncOcrQuotaFromCloud(deps);
}

export async function getOcrQuotaStatus(options?: {
  fast?: boolean;
}): Promise<OcrQuotaStatus> {
  const today = getTodayDateString();
  const currentUser = await authService.getCurrentAuthenticatedUser();
  const isSignedInAccount = Boolean(
    currentUser && !currentUser.isGuest && currentUser.uid !== "guest",
  );
  const activeUid = isSignedInAccount && currentUser ? currentUser.uid : "guest";

  if (options?.fast) {
    const nowMs = Date.now();
    if (isSignedInAccount) {
      const persistedOwner = await readPersistedOwnerCache();
      if (
        persistedOwner &&
        persistedOwner.uid === activeUid &&
        persistedOwner.isOwner &&
        nowMs - persistedOwner.verifiedAt <= OWNER_PERSISTED_MAX_AGE_MS
      ) {
        const ownerStatus = buildQuotaStatus(0, DEFAULT_DAILY_LIMIT, true, persistedOwner.reason);
        memoryQuotaCache = {
          date: today,
          uid: activeUid,
          status: ownerStatus,
          syncedAt: persistedOwner.verifiedAt,
        };
        if (nowMs - persistedOwner.verifiedAt >= OWNER_CLOUD_REFRESH_TTL_MS) {
          syncOcrQuotaFromCloud().catch(() => {});
        }
        return ownerStatus;
      }
    }

    if (
      memoryQuotaCache &&
      memoryQuotaCache.date === today &&
      memoryQuotaCache.uid === activeUid
    ) {
      const ttl = memoryQuotaCache.status.isUnlimited
        ? OWNER_CLOUD_REFRESH_TTL_MS
        : NON_OWNER_CLOUD_REFRESH_TTL_MS;
      if (nowMs - memoryQuotaCache.syncedAt >= ttl) {
        syncOcrQuotaFromCloud().catch(() => {});
      }
      return memoryQuotaCache.status;
    }

    const localCache = await getLocalQuotaCache(today);
    if (localCache) {
      const canTrustUnlimited =
        isSignedInAccount &&
        localCache.uid === activeUid &&
        Boolean(localCache.isUnlimited);
      const fastStatus = buildQuotaStatus(
        localCache.count || 0,
        localCache.dailyLimit || DEFAULT_DAILY_LIMIT,
        canTrustUnlimited,
        canTrustUnlimited ? localCache.reason : undefined,
      );
      memoryQuotaCache = {
        date: today,
        uid: activeUid,
        status: fastStatus,
        syncedAt: localCache.updatedAt || 0,
      };
      const ttl = canTrustUnlimited
        ? OWNER_CLOUD_REFRESH_TTL_MS
        : NON_OWNER_CLOUD_REFRESH_TTL_MS;
      if (nowMs - (localCache.updatedAt || 0) >= ttl) {
        syncOcrQuotaFromCloud().catch(() => {});
      }
      return fastStatus;
    }

    const optimisticStatus = buildQuotaStatus(0, DEFAULT_DAILY_LIMIT, false);
    memoryQuotaCache = {
      date: today,
      uid: activeUid,
      status: optimisticStatus,
      syncedAt: 0,
    };
    syncOcrQuotaFromCloud().catch(() => {});
    return optimisticStatus;
  }

  return syncOcrQuotaFromCloud();
}

export async function consumeOcrQuota(): Promise<OcrQuotaStatus> {
  const status = await getOcrQuotaStatus({ fast: true });
  if (status.isUnlimited) {
    return status;
  }

  const today = getTodayDateString();
  const nextCount = status.usedToday + 1;
  const currentUser = await authService.getCurrentAuthenticatedUser();
  const isSignedInAccount = Boolean(
    currentUser && !currentUser.isGuest && currentUser.uid !== "guest",
  );
  const activeUid = isSignedInAccount && currentUser ? currentUser.uid : "guest";

  const nextStatus = buildQuotaStatus(
    nextCount,
    status.dailyLimit,
    false,
    status.reason,
  );

  memoryQuotaCache = {
    date: today,
    uid: activeUid,
    status: nextStatus,
    syncedAt: memoryQuotaCache?.syncedAt || 0,
  };
  notifyQuotaListeners(nextStatus);

  await setLocalQuotaCache({
    date: today,
    count: nextCount,
    dailyLimit: status.dailyLimit,
    isUnlimited: false,
    uid: activeUid,
    updatedAt: Date.now(),
  });

  return nextStatus;
}

/**
 * Clears all in-memory and persisted OCR owner/quota caches on sign-out or user switch
 * so one account's owner status or daily quota never leaks into the next account.
 */
export async function clearOcrQuotaCache(): Promise<void> {
  memoryOwnerCache = null;
  ownerHydrationPromise = null;
  memoryQuotaCache = null;
  backgroundSyncPromise = null;
  backgroundSyncUid = null;
  try {
    await AsyncStorage.multiRemove([
      OWNER_STATUS_STORAGE_KEY,
      LOCAL_USAGE_STORAGE_KEY,
    ]);
  } catch {
    // Ignore storage removal errors
  }
}

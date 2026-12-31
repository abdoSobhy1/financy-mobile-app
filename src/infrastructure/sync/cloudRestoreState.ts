import AsyncStorage from "@react-native-async-storage/async-storage";

// Describes the owner of the current local database, not just a past login.
export const LOCAL_CLOUD_OWNER_KEY = "financy_local_cloud_owner_v1";
export const SYNC_MARKER_PREFIX = "financy_sync_marker_";
export const LAST_SYNC_ATTEMPT_PREFIX = "financy_last_sync_attempt_v1_";
export const USER_DOC_VERIFIED_PREFIX = "financy_user_doc_verified_";
const FUTURE_MARKER_SKEW_MS = 5 * 60 * 1000;

export async function hasRestoredCloudData(userId: string): Promise<boolean> {
  return (await AsyncStorage.getItem(LOCAL_CLOUD_OWNER_KEY)) === userId;
}

export async function markCloudDataRestored(userId: string): Promise<void> {
  await AsyncStorage.setItem(LOCAL_CLOUD_OWNER_KEY, userId);
}

export async function invalidateCloudRestore(): Promise<void> {
  await AsyncStorage.removeItem(LOCAL_CLOUD_OWNER_KEY);
}

/**
 * Clears the local cloud owner flag alongside ALL per-collection delta markers,
 * last-sync timestamps, and verified-user-doc markers so a subsequent login
 * always performs a clean authoritative restore without needing Android Clear Data.
 */
export async function clearAllSyncMetadata(): Promise<void> {
  try {
    const keysToRemove = new Set<string>([LOCAL_CLOUD_OWNER_KEY]);
    const allKeys = (await AsyncStorage.getAllKeys().catch(() => [])) || [];
    for (const key of allKeys) {
      if (
        key.startsWith(SYNC_MARKER_PREFIX) ||
        key.startsWith(LAST_SYNC_ATTEMPT_PREFIX) ||
        key.startsWith(USER_DOC_VERIFIED_PREFIX)
      ) {
        keysToRemove.add(key);
      }
    }
    await AsyncStorage.multiRemove(Array.from(keysToRemove));
  } catch {
    await AsyncStorage.removeItem(LOCAL_CLOUD_OWNER_KEY).catch(() => {});
  }
}

/**
 * Detects future-dated sync markers (e.g., from device clock skew or stale guest/other
 * account timestamps) that would otherwise cause delta queries (`updatedAt > marker`)
 * to silently skip cloud documents.
 */
export async function hasFutureSyncMarkers(nowMs: number = Date.now()): Promise<boolean> {
  try {
    const allKeys = (await AsyncStorage.getAllKeys().catch(() => [])) || [];
    const markerKeys = allKeys.filter(
      (k) => k.startsWith(SYNC_MARKER_PREFIX) || k.startsWith(LAST_SYNC_ATTEMPT_PREFIX),
    );
    if (markerKeys.length === 0) return false;
    const cutoff = nowMs + FUTURE_MARKER_SKEW_MS;
    for (const key of markerKeys) {
      const raw = await AsyncStorage.getItem(key);
      const val = raw ? Number(raw) : NaN;
      if (Number.isFinite(val) && val > cutoff) {
        return true;
      }
    }
  } catch {
    // Ignore storage inspection failures
  }
  return false;
}

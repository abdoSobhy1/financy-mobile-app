import NetInfo from "@react-native-community/netinfo";
import { collection, doc, getDocsFromServer, setDoc } from "firebase/firestore";
import { getFirestoreInstance } from "../../../infrastructure/firebase/client";
import { authService } from "../../auth/services/authService";
import {
  getAiMemories,
  isSafeMemoryContent,
  replaceLocalAiMemories,
  sanitizeMemoryCategory,
  type AiMemoryItem,
} from "./aiMemoryService";
import {
  getAiChatSessions,
  replaceLocalAiChatSessions,
  type AiChatMessage,
  type AiChatSession,
} from "./aiChatService";

export const AI_MEMORIES_COLLECTION = "ai_memories";
export const AI_CHAT_SESSIONS_COLLECTION = "ai_chat_sessions";

const MAX_CLOUD_MEMORIES = 30;
const MAX_CLOUD_SESSIONS = 25;
const MAX_CLOUD_MESSAGES_PER_SESSION = 80;
const MAX_CLOUD_MESSAGE_TEXT_LEN = 8000;

export interface CloudAiMemoryDoc {
  id: string;
  content?: string;
  category?: string;
  source?: "ai" | "user";
  createdAt?: string;
  updatedAt?: string;
  updatedAtMs: number;
  deleted?: boolean;
}

export interface CloudAiChatSessionDoc {
  id: string;
  title?: string;
  periodFilter?: "This Month" | "Last Month" | "3 Months";
  language?: "ar" | "en";
  createdAt?: string;
  updatedAt?: string;
  updatedAtMs: number;
  messages?: AiChatMessage[];
  deleted?: boolean;
}

function toEpochMs(isoOrMs?: string | number | null): number {
  if (typeof isoOrMs === "number" && Number.isFinite(isoOrMs)) return isoOrMs;
  if (typeof isoOrMs === "string" && isoOrMs.trim()) {
    const parsed = Date.parse(isoOrMs);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function normalizeMemoryTextKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips device-local file URIs (`audioUri`, `imageUri`, `imageUris`, etc.) that
 * cannot exist across clean installs or devices, while preserving full text,
 * proposals, versions, highlights, follow-ups, and timestamps.
 */
export function sanitizeMessageForCloud(msg: AiChatMessage): AiChatMessage {
  const {
    audioUri: _audioUri,
    imageUri: _imageUri,
    imageUris: _imageUris,
    retryImageUri: _retryImageUri,
    retryImageUris: _retryImageUris,
    versions,
    ...rest
  } = msg;

  const cleanedVersions = Array.isArray(versions)
    ? versions.slice(-6).map((v) => {
        const { audioUri: _vAudio, ...vRest } = v;
        return {
          ...vRest,
          text: String(vRest.text || "").slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN),
        };
      })
    : undefined;

  return stripUndefinedDeep({
    ...rest,
    text: String(rest.text || "").slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN),
    ...(cleanedVersions ? { versions: cleanedVersions } : {}),
  });
}

export function sanitizeSessionForCloud(session: AiChatSession): CloudAiChatSessionDoc {
  const messages = (session.messages || [])
    .slice(-MAX_CLOUD_MESSAGES_PER_SESSION)
    .map(sanitizeMessageForCloud);
  const updatedAt = session.updatedAt || new Date().toISOString();
  return stripUndefinedDeep({
    id: session.id,
    title: String(session.title || "New Chat").slice(0, 120),
    periodFilter:
      session.periodFilter === "Last Month" || session.periodFilter === "3 Months"
        ? session.periodFilter
        : "This Month",
    language: session.language === "en" ? "en" : "ar",
    createdAt: session.createdAt || updatedAt,
    updatedAt,
    updatedAtMs: toEpochMs(updatedAt) || Date.now(),
    messages,
    deleted: false,
  });
}

export function sanitizeMemoryForCloud(item: AiMemoryItem): CloudAiMemoryDoc {
  const updatedAt = item.updatedAt || item.createdAt || new Date().toISOString();
  return stripUndefinedDeep({
    id: item.id,
    content: item.content.trim().slice(0, 160),
    category: sanitizeMemoryCategory(item.category),
    source: item.source === "user" ? "user" : "ai",
    createdAt: item.createdAt || updatedAt,
    updatedAt,
    updatedAtMs: toEpochMs(updatedAt) || Date.now(),
    deleted: false,
  });
}

export function mergeAiMemories(
  local: AiMemoryItem[],
  remoteDocs: CloudAiMemoryDoc[],
): { merged: AiMemoryItem[]; toUpload: AiMemoryItem[] } {
  const localById = new Map<string, AiMemoryItem>(local.map((m) => [m.id, m]));
  const remoteById = new Map<string, CloudAiMemoryDoc>(
    remoteDocs.filter((d) => d && typeof d.id === "string").map((d) => [d.id, d]),
  );

  const allIds = new Set<string>([...localById.keys(), ...remoteById.keys()]);
  const winners: AiMemoryItem[] = [];
  const toUpload: AiMemoryItem[] = [];

  for (const id of allIds) {
    const loc = localById.get(id);
    const rem = remoteById.get(id);
    const locMs = loc ? toEpochMs(loc.updatedAt || loc.createdAt) : 0;
    const remMs = rem ? (rem.updatedAtMs || toEpochMs(rem.updatedAt || rem.createdAt)) : 0;

    if (rem?.deleted) {
      if (loc && locMs > remMs) {
        winners.push(loc);
        toUpload.push(loc);
      }
      continue;
    }

    if (loc && (!rem || locMs > remMs)) {
      winners.push(loc);
      toUpload.push(loc);
      continue;
    }

    if (rem && typeof rem.content === "string" && isSafeMemoryContent(rem.content)) {
      const iso = rem.updatedAt || (remMs > 0 ? new Date(remMs).toISOString() : new Date().toISOString());
      winners.push({
        id: rem.id,
        content: rem.content.trim().slice(0, 160),
        category: sanitizeMemoryCategory(rem.category),
        source: rem.source === "user" ? "user" : "ai",
        createdAt: rem.createdAt || iso,
        updatedAt: iso,
      });
    } else if (loc) {
      winners.push(loc);
      toUpload.push(loc);
    }
  }

  winners.sort((a, b) => toEpochMs(b.updatedAt || b.createdAt) - toEpochMs(a.updatedAt || a.createdAt));

  // Deduplicate identical memory text while preserving newest
  const seenText = new Set<string>();
  const deduped: AiMemoryItem[] = [];
  for (const item of winners) {
    const key = normalizeMemoryTextKey(item.content);
    if (!key || seenText.has(key)) continue;
    seenText.add(key);
    deduped.push(item);
    if (deduped.length >= MAX_CLOUD_MEMORIES) break;
  }

  return { merged: deduped, toUpload };
}

function preserveLocalMediaUris(
  remoteMessages: AiChatMessage[],
  localSession?: AiChatSession,
): AiChatMessage[] {
  if (!localSession?.messages?.length) return remoteMessages;
  const localById = new Map(localSession.messages.map((m) => [m.id, m]));
  return remoteMessages.map((msg) => {
    const loc = localById.get(msg.id);
    if (!loc) return msg;
    return {
      ...msg,
      ...(loc.audioUri ? { audioUri: loc.audioUri } : {}),
      ...(loc.imageUri ? { imageUri: loc.imageUri } : {}),
      ...(loc.imageUris ? { imageUris: loc.imageUris } : {}),
      ...(loc.retryImageUri ? { retryImageUri: loc.retryImageUri } : {}),
      ...(loc.retryImageUris ? { retryImageUris: loc.retryImageUris } : {}),
    };
  });
}

export function mergeAiChatSessions(
  local: AiChatSession[],
  remoteDocs: CloudAiChatSessionDoc[],
): { merged: AiChatSession[]; toUpload: AiChatSession[] } {
  const localById = new Map<string, AiChatSession>(local.map((s) => [s.id, s]));
  const remoteById = new Map<string, CloudAiChatSessionDoc>(
    remoteDocs.filter((d) => d && typeof d.id === "string").map((d) => [d.id, d]),
  );

  const allIds = new Set<string>([...localById.keys(), ...remoteById.keys()]);
  const winners: AiChatSession[] = [];
  const toUpload: AiChatSession[] = [];

  for (const id of allIds) {
    const loc = localById.get(id);
    const rem = remoteById.get(id);
    const locMs = loc ? toEpochMs(loc.updatedAt || loc.createdAt) : 0;
    const remMs = rem ? (rem.updatedAtMs || toEpochMs(rem.updatedAt || rem.createdAt)) : 0;

    if (rem?.deleted) {
      if (loc && locMs > remMs) {
        winners.push(loc);
        toUpload.push(loc);
      }
      continue;
    }

    if (loc && (!rem || locMs > remMs)) {
      if (loc.messages.length > 0) {
        winners.push(loc);
        toUpload.push(loc);
      }
      continue;
    }

    if (rem && Array.isArray(rem.messages) && rem.messages.length > 0) {
      const iso = rem.updatedAt || (remMs > 0 ? new Date(remMs).toISOString() : new Date().toISOString());
      winners.push({
        id: rem.id,
        title: typeof rem.title === "string" && rem.title.trim() ? rem.title.trim() : "New Chat",
        periodFilter:
          rem.periodFilter === "Last Month" || rem.periodFilter === "3 Months"
            ? rem.periodFilter
            : "This Month",
        language: rem.language === "en" ? "en" : "ar",
        createdAt: rem.createdAt || iso,
        updatedAt: iso,
        messages: preserveLocalMediaUris(rem.messages, loc),
      });
    } else if (loc && loc.messages.length > 0) {
      winners.push(loc);
      toUpload.push(loc);
    }
  }

  winners.sort((a, b) => toEpochMs(b.updatedAt || b.createdAt) - toEpochMs(a.updatedAt || a.createdAt));
  return {
    merged: winners.slice(0, MAX_CLOUD_SESSIONS),
    toUpload,
  };
}

async function getCloudSyncUserIdIfReady(): Promise<string | null> {
  try {
    if (authService.isAuthTransitionInProgress?.()) return null;
    const canSync = await authService.isCloudSyncAllowedAsync();
    if (!canSync) return null;
    const netInfo = await NetInfo.fetch().catch(() => ({ isConnected: true }));
    if (!netInfo?.isConnected) return null;
    return await authService.requireUserIdAsync();
  } catch {
    return null;
  }
}

export async function pushAiMemoryToCloud(item: AiMemoryItem): Promise<void> {
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid || !isSafeMemoryContent(item.content)) return;
  try {
    const db = getFirestoreInstance();
    await setDoc(
      doc(db, "users", uid, AI_MEMORIES_COLLECTION, item.id),
      sanitizeMemoryForCloud(item),
    );
  } catch (err) {
    console.warn("[AiCloudSync] Failed to push memory:", err);
  }
}

export async function pushAiMemoriesBatchToCloud(items: AiMemoryItem[]): Promise<void> {
  if (items.length === 0) return;
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid) return;
  const db = getFirestoreInstance();
  await Promise.all(
    items
      .filter((item) => isSafeMemoryContent(item.content))
      .map((item) =>
        setDoc(
          doc(db, "users", uid, AI_MEMORIES_COLLECTION, item.id),
          sanitizeMemoryForCloud(item),
        ).catch((err) => {
          console.warn("[AiCloudSync] Failed to push batch memory:", err);
        }),
      ),
  );
}

export async function deleteAiMemoryFromCloud(id: string): Promise<void> {
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid || !id) return;
  try {
    const db = getFirestoreInstance();
    const now = Date.now();
    await setDoc(doc(db, "users", uid, AI_MEMORIES_COLLECTION, id), {
      id,
      deleted: true,
      updatedAt: new Date(now).toISOString(),
      updatedAtMs: now,
    });
  } catch (err) {
    console.warn("[AiCloudSync] Failed to tombstone memory:", err);
  }
}

export async function clearAllAiMemoriesInCloud(existingIds: string[]): Promise<void> {
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid) return;
  try {
    const db = getFirestoreInstance();
    const ids = new Set(existingIds);
    const snap = await getDocsFromServer(
      collection(db, "users", uid, AI_MEMORIES_COLLECTION),
    ).catch(() => null);
    snap?.forEach((d) => ids.add(d.id));
    const now = Date.now();
    const iso = new Date(now).toISOString();
    await Promise.all(
      Array.from(ids).map((id) =>
        setDoc(doc(db, "users", uid, AI_MEMORIES_COLLECTION, id), {
          id,
          deleted: true,
          updatedAt: iso,
          updatedAtMs: now,
        }).catch(() => {}),
      ),
    );
  } catch (err) {
    console.warn("[AiCloudSync] Failed to clear cloud memories:", err);
  }
}

export async function pushAiChatSessionToCloud(session: AiChatSession): Promise<void> {
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid || !session?.id || !session.messages?.length) return;
  try {
    const db = getFirestoreInstance();
    await setDoc(
      doc(db, "users", uid, AI_CHAT_SESSIONS_COLLECTION, session.id),
      sanitizeSessionForCloud(session),
    );
  } catch (err) {
    console.warn("[AiCloudSync] Failed to push chat session:", err);
  }
}

export async function deleteAiChatSessionFromCloud(sessionId: string): Promise<void> {
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid || !sessionId) return;
  try {
    const db = getFirestoreInstance();
    const now = Date.now();
    await setDoc(doc(db, "users", uid, AI_CHAT_SESSIONS_COLLECTION, sessionId), {
      id: sessionId,
      deleted: true,
      updatedAt: new Date(now).toISOString(),
      updatedAtMs: now,
    });
  } catch (err) {
    console.warn("[AiCloudSync] Failed to tombstone chat session:", err);
  }
}

export async function clearAllAiChatSessionsInCloud(existingIds: string[]): Promise<void> {
  const uid = await getCloudSyncUserIdIfReady();
  if (!uid) return;
  try {
    const db = getFirestoreInstance();
    const ids = new Set(existingIds);
    const snap = await getDocsFromServer(
      collection(db, "users", uid, AI_CHAT_SESSIONS_COLLECTION),
    ).catch(() => null);
    snap?.forEach((d) => ids.add(d.id));
    const now = Date.now();
    const iso = new Date(now).toISOString();
    await Promise.all(
      Array.from(ids).map((id) =>
        setDoc(doc(db, "users", uid, AI_CHAT_SESSIONS_COLLECTION, id), {
          id,
          deleted: true,
          updatedAt: iso,
          updatedAtMs: now,
        }).catch(() => {}),
      ),
    );
  } catch (err) {
    console.warn("[AiCloudSync] Failed to clear cloud chat sessions:", err);
  }
}

let inFlightAiSync: Promise<{ memoriesCount: number; sessionsCount: number } | null> | null = null;
const aiSyncListeners = new Set<() => void>();

export function subscribeAiCloudSync(listener: () => void): () => void {
  aiSyncListeners.add(listener);
  return () => {
    aiSyncListeners.delete(listener);
  };
}

function notifyAiCloudSyncListeners(): void {
  aiSyncListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  });
}

/**
 * Bidirectional cloud sync for AI Memories and AI Chat Sessions.
 * Restores both collections on clean installs and merges offline edits safely.
 */
export async function syncAiStateWithCloud(): Promise<{
  memoriesCount: number;
  sessionsCount: number;
} | null> {
  if (inFlightAiSync) {
    return inFlightAiSync;
  }

  inFlightAiSync = (async () => {
    const uid = await getCloudSyncUserIdIfReady();
    if (!uid) return null;

    const db = getFirestoreInstance();
    const [localMemories, localSessions, memSnap, sessSnap] = await Promise.all([
      getAiMemories().catch(() => [] as AiMemoryItem[]),
      getAiChatSessions().catch(() => [] as AiChatSession[]),
      getDocsFromServer(collection(db, "users", uid, AI_MEMORIES_COLLECTION)).catch(() => null),
      getDocsFromServer(collection(db, "users", uid, AI_CHAT_SESSIONS_COLLECTION)).catch(() => null),
    ]);

    let changed = false;
    let finalMemoriesCount = localMemories.length;
    let finalSessionsCount = localSessions.length;

    if (memSnap) {
      const remoteMemories: CloudAiMemoryDoc[] = [];
      memSnap.forEach((d) => {
        remoteMemories.push({ id: d.id, ...(d.data() as any) });
      });
      const { merged, toUpload } = mergeAiMemories(localMemories, remoteMemories);
      await replaceLocalAiMemories(merged);
      finalMemoriesCount = merged.length;
      changed = true;
      if (toUpload.length > 0) {
        await pushAiMemoriesBatchToCloud(toUpload);
      }
    }

    if (sessSnap) {
      const remoteSessions: CloudAiChatSessionDoc[] = [];
      sessSnap.forEach((d) => {
        remoteSessions.push({ id: d.id, ...(d.data() as any) });
      });
      const { merged, toUpload } = mergeAiChatSessions(localSessions, remoteSessions);
      await replaceLocalAiChatSessions(merged);
      finalSessionsCount = merged.length;
      changed = true;
      for (const sess of toUpload) {
        await pushAiChatSessionToCloud(sess);
      }
    }

    if (changed) {
      notifyAiCloudSyncListeners();
    }

    return {
      memoriesCount: finalMemoriesCount,
      sessionsCount: finalSessionsCount,
    };
  })()
    .catch((err) => {
      console.warn("[AiCloudSync] Cloud sync failed (continuing with local AI data):", err);
      return null;
    })
    .finally(() => {
      inFlightAiSync = null;
    });

  return inFlightAiSync;
}

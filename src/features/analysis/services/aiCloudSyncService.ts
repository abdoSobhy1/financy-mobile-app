import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { collection, doc, getDocsFromServer, setDoc } from "firebase/firestore";
import { getFirestoreInstance, getFirebaseAuth } from "../../../infrastructure/firebase/client";
import { DatabaseManager } from "../../../infrastructure/database";
import { authService } from "../../auth/services/authService";
import { isSecretWallet } from "../../wallets/model/walletVisibility";
import {
  AI_MEMORIES_OWNER_KEY,
  filterMemoriesForPrivacy,
  getAiMemories,
  isSafeMemoryContent,
  MAX_STORED_MEMORIES,
  replaceLocalAiMemories,
  sanitizeMemoryCategory,
  type AiMemoryItem,
} from "./aiMemoryService";
import {
  AI_CHAT_OWNER_KEY,
  getAiChatSessions,
  MAX_STORED_MESSAGES,
  MAX_STORED_SESSIONS,
  replaceLocalAiChatSessions,
  type AiChatMessage,
  type AiChatSession,
} from "./aiChatService";

export const AI_MEMORIES_COLLECTION = "ai_memories";
export const AI_CHAT_SESSIONS_COLLECTION = "ai_chat_sessions";
export const AI_MEMORY_TOMBSTONES_KEY = "@financy_ai_memory_tombstones_v1";
export const AI_CHAT_TOMBSTONES_KEY = "@financy_ai_chat_tombstones_v1";

// Stay safely below Firestore's 1 MiB document size limit; larger 80-message
// sessions are automatically split into deterministic chunk documents.
export const MAX_CLOUD_DOC_BYTES = 700_000;
const MAX_CLOUD_MESSAGE_TEXT_LEN = 12_000;
const SECRET_REDACTION_PLACEHOLDER = "[Private vault detail kept on device]";

export interface LocalTombstoneEntry {
  deletedAtMs: number;
  ownerUid: string;
}

export type LocalTombstoneMap = Record<string, LocalTombstoneEntry>;

export interface SecretWalletRedactionContext {
  secretWalletIds: Set<string>;
  secretWalletNames: string[];
  secretSnippets: string[];
}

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
  chunkCount?: number;
  isChunk?: boolean;
  parentSessionId?: string;
  chunkIndex?: number;
  deleted?: boolean;
}

export interface AiCloudSyncDeps {
  readCollection?: (uid: string, collectionName: string) => Promise<Array<Record<string, any>>>;
  writeDoc?: (uid: string, collectionName: string, docId: string, data: Record<string, any>) => Promise<void>;
  getSecretContext?: () => Promise<SecretWalletRedactionContext>;
  maxDocBytes?: number;
}

export interface AiCloudSyncResult {
  memoriesCount: number;
  sessionsCount: number;
  errors: string[];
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

function normalizeTextKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function estimateUtf8Bytes(value: unknown): number {
  const str = typeof value === "string" ? value : JSON.stringify(value);
  if (!str) return 0;
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── Local durable tombstone storage (persists offline deletes until cloud ack) ──

export async function loadLocalTombstones(storageKey: string): Promise<LocalTombstoneMap> {
  try {
    const raw = await AsyncStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as LocalTombstoneMap;
  } catch {
    return {};
  }
}

async function saveLocalTombstones(storageKey: string, map: LocalTombstoneMap): Promise<void> {
  const keys = Object.keys(map);
  if (keys.length === 0) {
    await AsyncStorage.removeItem(storageKey).catch(() => {});
    return;
  }
  await AsyncStorage.setItem(storageKey, JSON.stringify(map)).catch(() => {});
}

export async function recordLocalTombstone(
  storageKey: string,
  id: string,
  ownerUid: string,
  deletedAtMs: number = Date.now(),
): Promise<void> {
  if (!id || !ownerUid || ownerUid === "guest") return;
  const current = await loadLocalTombstones(storageKey);
  current[id] = { deletedAtMs, ownerUid };
  await saveLocalTombstones(storageKey, current);
}

export async function clearLocalTombstone(storageKey: string, id: string): Promise<void> {
  const current = await loadLocalTombstones(storageKey);
  if (!(id in current)) return;
  delete current[id];
  await saveLocalTombstones(storageKey, current);
}

// ── Secret-wallet redaction for cloud payloads (local AsyncStorage stays unchanged) ──

export async function loadSecretWalletRedactionContext(): Promise<SecretWalletRedactionContext> {
  const empty: SecretWalletRedactionContext = {
    secretWalletIds: new Set<string>(),
    secretWalletNames: [],
    secretSnippets: [],
  };
  try {
    const dbManager = DatabaseManager.getInstance();
    if (!dbManager.isReady()) return empty;
    const database = dbManager.getDatabase();
    const walletRows = await database
      .getAllAsync<{ id: string; name: string; type?: string; is_secret?: number }>(
        "SELECT id, name, type, is_secret FROM wallets",
      )
      .catch(() => []);
    const secretWallets = walletRows.filter((w) =>
      isSecretWallet({
        id: w.id,
        name: w.name,
        isSecret: w.is_secret === 1,
        type: (w.type || "cash") as any,
        icon: "",
        color: "",
        initialBalance: 0,
        createdAt: "",
      }),
    );
    if (secretWallets.length === 0) return empty;

    const secretWalletIds = new Set(secretWallets.map((w) => w.id));
    const secretWalletNames = secretWallets
      .map((w) => (w.name || "").trim())
      .filter((name) => name.length >= 2);

    const placeholders = Array.from(secretWalletIds).map(() => "?").join(", ");
    const idParams = Array.from(secretWalletIds);
    const txRows = await database
      .getAllAsync<{ description?: string; note?: string }>(
        `SELECT description, note FROM transactions WHERE account_id IN (${placeholders}) OR to_account_id IN (${placeholders}) LIMIT 200`,
        ...idParams,
        ...idParams,
      )
      .catch(() => []);

    const snippetSet = new Set<string>();
    for (const row of txRows) {
      const desc = (row.description || "").trim();
      const note = (row.note || "").trim();
      if (desc.length >= 4) snippetSet.add(desc);
      if (note.length >= 4) snippetSet.add(note);
    }

    return {
      secretWalletIds,
      secretWalletNames,
      secretSnippets: Array.from(snippetSet),
    };
  } catch {
    return empty;
  }
}

function redactSecretTermsInText(
  raw: string,
  secretCtx: SecretWalletRedactionContext,
): string {
  if (!raw) return raw;
  const terms = [...secretCtx.secretWalletNames, ...secretCtx.secretSnippets]
    .filter((t) => t.trim().length >= 2)
    .sort((a, b) => b.length - a.length);
  if (terms.length === 0) return raw;

  let result = raw;
  let redactedAny = false;
  for (const term of terms) {
    const rx = new RegExp(escapeRegexLiteral(term), "gi");
    if (rx.test(result)) {
      result = result.replace(rx, SECRET_REDACTION_PLACEHOLDER);
      redactedAny = true;
    }
  }
  if (!redactedAny) {
    const normRaw = normalizeTextKey(result);
    for (const name of secretCtx.secretWalletNames) {
      const normName = normalizeTextKey(name);
      if (normName.length >= 2 && normRaw.includes(normName)) {
        return SECRET_REDACTION_PLACEHOLDER;
      }
    }
  }
  return result;
}

export function filterSecretMemoriesForCloud(
  memories: AiMemoryItem[],
  secretCtx: SecretWalletRedactionContext,
): AiMemoryItem[] {
  if (secretCtx.secretWalletNames.length === 0) return memories;
  const fakeWallets = secretCtx.secretWalletNames.map((name) => ({
    name,
    isSecret: true,
  }));
  return filterMemoriesForPrivacy(memories, fakeWallets, false);
}

/**
 * Strips device-local file URIs AND redacts/excludes any secret-wallet content
 * strictly on the cloud payload while leaving local AsyncStorage completely unchanged.
 */
export function sanitizeMessageForCloud(
  msg: AiChatMessage,
  secretCtx?: SecretWalletRedactionContext,
): AiChatMessage {
  const {
    audioUri: _audioUri,
    imageUri: _imageUri,
    imageUris: _imageUris,
    retryImageUri: _retryImageUri,
    retryImageUris: _retryImageUris,
    versions,
    proposedActions,
    highlights,
    followUps,
    ...rest
  } = msg;

  const hasSecret = Boolean(
    secretCtx &&
      (secretCtx.secretWalletIds.size > 0 ||
        secretCtx.secretWalletNames.length > 0 ||
        secretCtx.secretSnippets.length > 0),
  );

  const redact = (s: string) =>
    hasSecret && secretCtx ? redactSecretTermsInText(s, secretCtx) : s;

  const isSecretProposal = (act: any): boolean => {
    if (!hasSecret || !secretCtx || !act) return false;
    if (act.accountId && secretCtx.secretWalletIds.has(String(act.accountId))) return true;
    if (act.toAccountId && secretCtx.secretWalletIds.has(String(act.toAccountId))) return true;
    const accName = normalizeTextKey(String(act.accountName || ""));
    const toName = normalizeTextKey(String(act.toAccountName || ""));
    return secretCtx.secretWalletNames.some((n) => {
      const nn = normalizeTextKey(n);
      return nn.length >= 2 && (accName.includes(nn) || toName.includes(nn));
    });
  };

  const cleanedProposals = Array.isArray(proposedActions)
    ? proposedActions
        .filter((act) => !isSecretProposal(act))
        .map((act) => ({
          ...act,
          description: redact(String(act.description || "")),
          ...(act.note ? { note: redact(String(act.note)) } : {}),
        }))
    : undefined;

  const cleanedHighlights = Array.isArray(highlights)
    ? highlights.map((h) => ({
        label: redact(String(h.label || "")),
        value: redact(String(h.value || "")),
      }))
    : undefined;

  const cleanedFollowUps = Array.isArray(followUps)
    ? followUps.map((f) => redact(String(f || "")))
    : undefined;

  const cleanedVersions = Array.isArray(versions)
    ? versions.slice(-6).map((v) => {
        const { audioUri: _vAudio, proposedActions: vProps, highlights: vHi, followUps: vFo, ...vRest } = v;
        return {
          ...vRest,
          text: redact(String(vRest.text || "")).slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN),
          ...(Array.isArray(vProps)
            ? { proposedActions: vProps.filter((a) => !isSecretProposal(a)) }
            : {}),
          ...(Array.isArray(vHi)
            ? { highlights: vHi.map((h) => ({ label: redact(h.label), value: redact(h.value) })) }
            : {}),
          ...(Array.isArray(vFo) ? { followUps: vFo.map((f) => redact(f)) } : {}),
        };
      })
    : undefined;

  return stripUndefinedDeep({
    ...rest,
    text: redact(String(rest.text || "")).slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN),
    ...(cleanedProposals && cleanedProposals.length > 0
      ? { proposedActions: cleanedProposals }
      : {}),
    ...(cleanedHighlights ? { highlights: cleanedHighlights } : {}),
    ...(cleanedFollowUps ? { followUps: cleanedFollowUps } : {}),
    ...(cleanedVersions ? { versions: cleanedVersions } : {}),
  });
}

export function sanitizeSessionForCloud(
  session: AiChatSession,
  secretCtx?: SecretWalletRedactionContext,
): CloudAiChatSessionDoc {
  const messages = (session.messages || [])
    .slice(-MAX_STORED_MESSAGES)
    .map((m) => sanitizeMessageForCloud(m, secretCtx));
  const updatedAt = session.updatedAt || new Date().toISOString();
  const rawTitle = String(session.title || "New Chat").slice(0, 120);
  const safeTitle = secretCtx ? redactSecretTermsInText(rawTitle, secretCtx) : rawTitle;
  return stripUndefinedDeep({
    id: session.id,
    title: safeTitle,
    periodFilter:
      session.periodFilter === "Last Month" || session.periodFilter === "3 Months"
        ? session.periodFilter
        : "This Month",
    language: session.language === "en" ? "en" : "ar",
    createdAt: session.createdAt || updatedAt,
    updatedAt,
    updatedAtMs: toEpochMs(updatedAt) || Date.now(),
    messages,
    chunkCount: 0,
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

/**
 * Splits large (e.g. 80-message) chat sessions into deterministic Firestore-safe
 * chunk documents (`<sessionId>__chunk_0`, ...) whenever serialized size exceeds
 * `maxDocBytes`, and keeps compact sessions as a single document.
 */
export function buildSessionCloudDocs(
  sanitized: CloudAiChatSessionDoc,
  maxDocBytes: number = MAX_CLOUD_DOC_BYTES,
): Array<{ docId: string; data: CloudAiChatSessionDoc }> {
  if (estimateUtf8Bytes(sanitized) <= maxDocBytes) {
    return [{ docId: sanitized.id, data: { ...sanitized, chunkCount: 0 } }];
  }

  const allMessages = sanitized.messages || [];
  const chunks: AiChatMessage[][] = [];
  let currentChunk: AiChatMessage[] = [];
  // Leave generous headroom for chunk metadata envelope
  const chunkBudget = Math.max(16_384, maxDocBytes - 4_096);

  for (const msg of allMessages) {
    const candidate = [...currentChunk, msg];
    if (currentChunk.length > 0 && estimateUtf8Bytes(candidate) > chunkBudget) {
      chunks.push(currentChunk);
      currentChunk = [msg];
    } else {
      currentChunk = candidate;
    }
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  const docs: Array<{ docId: string; data: CloudAiChatSessionDoc }> = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const chunkId = `${sanitized.id}__chunk_${i}`;
    docs.push({
      docId: chunkId,
      data: stripUndefinedDeep({
        id: chunkId,
        isChunk: true,
        parentSessionId: sanitized.id,
        chunkIndex: i,
        updatedAt: sanitized.updatedAt,
        updatedAtMs: sanitized.updatedAtMs,
        messages: chunks[i],
        deleted: false,
      }),
    });
  }

  // Parent manifest doc written LAST so a partial failure never leaves a broken manifest
  docs.push({
    docId: sanitized.id,
    data: stripUndefinedDeep({
      ...sanitized,
      messages: [],
      chunkCount: chunks.length,
    }),
  });

  return docs;
}

/**
 * Reassembles chunked session documents back into full `CloudAiChatSessionDoc` entries.
 */
export function reassembleCloudSessions(
  rawDocs: Array<Record<string, any>>,
): CloudAiChatSessionDoc[] {
  const parents: CloudAiChatSessionDoc[] = [];
  const chunksByParent = new Map<string, Array<{ index: number; messages: AiChatMessage[] }>>();

  for (const raw of rawDocs) {
    if (!raw || typeof raw.id !== "string") continue;
    if (raw.isChunk === true && typeof raw.parentSessionId === "string") {
      const list = chunksByParent.get(raw.parentSessionId) || [];
      list.push({
        index: typeof raw.chunkIndex === "number" ? raw.chunkIndex : 0,
        messages: Array.isArray(raw.messages) ? raw.messages : [],
      });
      chunksByParent.set(raw.parentSessionId, list);
    } else {
      parents.push(raw as CloudAiChatSessionDoc);
    }
  }

  return parents.map((parent) => {
    const expectedChunks = typeof parent.chunkCount === "number" ? parent.chunkCount : 0;
    if (expectedChunks > 0 && !parent.deleted) {
      const chunkList = (chunksByParent.get(parent.id) || []).sort(
        (a, b) => a.index - b.index,
      );
      const mergedMessages: AiChatMessage[] = [];
      for (const ch of chunkList) {
        mergedMessages.push(...ch.messages);
      }
      return {
        ...parent,
        messages: mergedMessages.length > 0 ? mergedMessages : (parent.messages || []),
      };
    }
    return parent;
  });
}

export function mergeAiMemories(
  local: AiMemoryItem[],
  remoteDocs: CloudAiMemoryDoc[],
  localTombstones: LocalTombstoneMap = {},
): {
  merged: AiMemoryItem[];
  toUpload: AiMemoryItem[];
  toDeleteInCloud: Array<{ id: string; deletedAtMs: number }>;
  staleTombstoneIds: string[];
} {
  const localById = new Map<string, AiMemoryItem>(local.map((m) => [m.id, m]));
  const remoteById = new Map<string, CloudAiMemoryDoc>(
    remoteDocs.filter((d) => d && typeof d.id === "string").map((d) => [d.id, d]),
  );

  const allIds = new Set<string>([
    ...localById.keys(),
    ...remoteById.keys(),
    ...Object.keys(localTombstones),
  ]);
  const winners: AiMemoryItem[] = [];
  const toUpload: AiMemoryItem[] = [];
  const toDeleteInCloud: Array<{ id: string; deletedAtMs: number }> = [];
  const staleTombstoneIds: string[] = [];

  for (const id of allIds) {
    const loc = localById.get(id);
    const rem = remoteById.get(id);
    const tomb = localTombstones[id];
    const locMs = loc ? toEpochMs(loc.updatedAt || loc.createdAt) : 0;
    const remMs = rem ? (rem.updatedAtMs || toEpochMs(rem.updatedAt || rem.createdAt)) : 0;
    const tombMs = tomb ? tomb.deletedAtMs : 0;

    // Durable offline delete beats equal-or-older remote docs and queues cloud tombstone write
    if (tomb && tombMs >= Math.max(locMs, remMs)) {
      if (rem?.deleted && remMs >= tombMs) {
        staleTombstoneIds.push(id);
      } else {
        toDeleteInCloud.push({ id, deletedAtMs: tombMs });
      }
      continue;
    }

    if (tomb && Math.max(locMs, remMs) > tombMs) {
      staleTombstoneIds.push(id);
    }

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
      const iso =
        rem.updatedAt || (remMs > 0 ? new Date(remMs).toISOString() : new Date().toISOString());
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

  winners.sort(
    (a, b) => toEpochMs(b.updatedAt || b.createdAt) - toEpochMs(a.updatedAt || a.createdAt),
  );

  // Deduplicate identical memory text while preserving newest
  const seenText = new Set<string>();
  const deduped: AiMemoryItem[] = [];
  for (const item of winners) {
    const key = normalizeTextKey(item.content);
    if (!key || seenText.has(key)) continue;
    seenText.add(key);
    deduped.push(item);
    if (deduped.length >= MAX_STORED_MEMORIES) break;
  }

  return { merged: deduped, toUpload, toDeleteInCloud, staleTombstoneIds };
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
  localTombstones: LocalTombstoneMap = {},
): {
  merged: AiChatSession[];
  toUpload: AiChatSession[];
  toDeleteInCloud: Array<{ id: string; deletedAtMs: number }>;
  staleTombstoneIds: string[];
} {
  const localById = new Map<string, AiChatSession>(local.map((s) => [s.id, s]));
  const remoteById = new Map<string, CloudAiChatSessionDoc>(
    remoteDocs
      .filter((d) => d && typeof d.id === "string" && !d.isChunk)
      .map((d) => [d.id, d]),
  );

  const allIds = new Set<string>([
    ...localById.keys(),
    ...remoteById.keys(),
    ...Object.keys(localTombstones),
  ]);
  const winners: AiChatSession[] = [];
  const toUpload: AiChatSession[] = [];
  const toDeleteInCloud: Array<{ id: string; deletedAtMs: number }> = [];
  const staleTombstoneIds: string[] = [];

  for (const id of allIds) {
    const loc = localById.get(id);
    const rem = remoteById.get(id);
    const tomb = localTombstones[id];
    const locMs = loc ? toEpochMs(loc.updatedAt || loc.createdAt) : 0;
    const remMs = rem ? (rem.updatedAtMs || toEpochMs(rem.updatedAt || rem.createdAt)) : 0;
    const tombMs = tomb ? tomb.deletedAtMs : 0;

    if (tomb && tombMs >= Math.max(locMs, remMs)) {
      if (rem?.deleted && remMs >= tombMs) {
        staleTombstoneIds.push(id);
      } else {
        toDeleteInCloud.push({ id, deletedAtMs: tombMs });
      }
      continue;
    }

    if (tomb && Math.max(locMs, remMs) > tombMs) {
      staleTombstoneIds.push(id);
    }

    if (rem?.deleted) {
      if (loc && locMs > remMs && loc.messages.length > 0) {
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
      const iso =
        rem.updatedAt || (remMs > 0 ? new Date(remMs).toISOString() : new Date().toISOString());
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

  winners.sort(
    (a, b) => toEpochMs(b.updatedAt || b.createdAt) - toEpochMs(a.updatedAt || a.createdAt),
  );
  // Strictly aligned with local MAX_STORED_SESSIONS (30) so sessions 26-30 are never dropped
  return {
    merged: winners.slice(0, MAX_STORED_SESSIONS),
    toUpload,
    toDeleteInCloud,
    staleTombstoneIds,
  };
}

// ── Auth & Ownership Verification (checked before EVERY cloud write) ──

async function getCloudSyncUserIdIfReady(): Promise<{ uid: string; authGen: number } | null> {
  try {
    if (authService.isAuthTransitionInProgress?.()) return null;
    if (await authService.hasPendingAuthWipe?.()) return null;
    if (await authService.isGuestAsync?.()) return null;
    const canSync = await authService.isCloudSyncAllowedAsync();
    if (!canSync) return null;
    try {
      const fbUser = getFirebaseAuth().currentUser;
      if (fbUser?.isAnonymous) return null;
    } catch {
      // Ignore Firebase init errors in offline/test environments
    }
    const netInfo = await NetInfo.fetch().catch(() => ({ isConnected: true }));
    if (!netInfo?.isConnected) return null;
    const authGen = authService.getAuthGeneration?.() ?? 0;
    const uid = await authService.requireUserIdAsync();
    if (!uid || uid === "guest") return null;
    return { uid, authGen };
  } catch {
    return null;
  }
}

async function assertAiSyncOwner(
  expectedUid: string,
  capturedAuthGen: number,
): Promise<void> {
  if (authService.isAuthTransitionInProgress?.()) {
    throw new Error("AI sync cancelled: authentication transition in progress");
  }
  if (await authService.hasPendingAuthWipe?.()) {
    throw new Error("AI sync blocked: pending local wipe must complete first");
  }
  if (await authService.isGuestAsync?.()) {
    throw new Error("AI sync blocked: guest sessions cannot sync to cloud");
  }
  const currentGen = authService.getAuthGeneration?.() ?? 0;
  if (currentGen !== capturedAuthGen) {
    throw new Error("AI sync cancelled: account changed mid-sync");
  }
  const currentUid = await authService.requireUserIdAsync();
  if (!currentUid || currentUid === "guest" || currentUid !== expectedUid) {
    throw new Error("AI sync cancelled: active UID changed mid-sync");
  }
}

async function defaultReadCollection(
  uid: string,
  collectionName: string,
): Promise<Array<Record<string, any>>> {
  const db = getFirestoreInstance();
  const snap = await getDocsFromServer(collection(db, "users", uid, collectionName));
  const rows: Array<Record<string, any>> = [];
  snap.forEach((d) => {
    rows.push({ id: d.id, ...(d.data() as any) });
  });
  return rows;
}

async function defaultWriteDoc(
  uid: string,
  collectionName: string,
  docId: string,
  data: Record<string, any>,
): Promise<void> {
  const db = getFirestoreInstance();
  await setDoc(doc(db, "users", uid, collectionName, docId), data);
}

/**
 * Explicit adoption helper if a caller explicitly confirms adopting unstamped
 * local AI memories/chats into `uid`. Without calling this, unstamped legacy
 * AI data is NEVER uploaded to any newly signed-in account.
 */
export async function adoptLocalAiDataForUser(uid: string): Promise<void> {
  if (!uid || uid === "guest") return;
  await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, uid);
  await AsyncStorage.setItem(AI_CHAT_OWNER_KEY, uid);
}

export async function pushAiMemoryToCloud(
  item: AiMemoryItem,
  deps?: AiCloudSyncDeps,
): Promise<void> {
  const ready = await getCloudSyncUserIdIfReady();
  if (!ready || !isSafeMemoryContent(item.content)) return;
  const { uid, authGen } = ready;

  const secretCtx = await (deps?.getSecretContext ?? loadSecretWalletRedactionContext)();
  if (filterSecretMemoriesForCloud([item], secretCtx).length === 0) {
    // Secret-wallet memory stays strictly local-only; never upload plaintext to cloud.
    return;
  }

  await assertAiSyncOwner(uid, authGen);
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, sanitizeMemoryForCloud(item));
}

export async function pushAiMemoriesBatchToCloud(
  items: AiMemoryItem[],
  deps?: AiCloudSyncDeps,
): Promise<void> {
  if (items.length === 0) return;
  const ready = await getCloudSyncUserIdIfReady();
  if (!ready) return;
  const { uid, authGen } = ready;

  const secretCtx = await (deps?.getSecretContext ?? loadSecretWalletRedactionContext)();
  const cloudSafe = filterSecretMemoriesForCloud(
    items.filter((item) => isSafeMemoryContent(item.content)),
    secretCtx,
  );
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;

  for (const item of cloudSafe) {
    await assertAiSyncOwner(uid, authGen);
    await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, sanitizeMemoryForCloud(item));
  }
}

export async function deleteAiMemoryFromCloud(
  id: string,
  deps?: AiCloudSyncDeps,
): Promise<void> {
  if (!id) return;
  // Determine owning UID (even while offline!) so offline delete persists durable tombstone
  let ownerUid: string | null = null;
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") {
      ownerUid = user.uid;
    }
  } catch {}
  if (!ownerUid) return;

  const now = Date.now();
  await recordLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id, ownerUid, now);

  const ready = await getCloudSyncUserIdIfReady();
  if (!ready || ready.uid !== ownerUid) return;

  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  try {
    await assertAiSyncOwner(ready.uid, ready.authGen);
    await writeDoc(ready.uid, AI_MEMORIES_COLLECTION, id, {
      id,
      deleted: true,
      updatedAt: new Date(now).toISOString(),
      updatedAtMs: now,
    });
    await assertAiSyncOwner(ready.uid, ready.authGen);
    await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id);
  } catch (err) {
    // Keep local tombstone persisted so next sync retries delete and never resurrects item
    console.warn("[AiCloudSync] Offline/failed memory delete retained as tombstone:", err);
  }
}

export async function clearAllAiMemoriesInCloud(
  existingIds: string[],
  deps?: AiCloudSyncDeps,
): Promise<void> {
  let ownerUid: string | null = null;
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") {
      ownerUid = user.uid;
    }
  } catch {}
  if (!ownerUid) return;

  const now = Date.now();
  const ids = new Set(existingIds);
  for (const id of ids) {
    await recordLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id, ownerUid, now);
  }

  const ready = await getCloudSyncUserIdIfReady();
  if (!ready || ready.uid !== ownerUid) return;

  const readCollection = deps?.readCollection ?? defaultReadCollection;
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  try {
    const remoteRows = await readCollection(ready.uid, AI_MEMORIES_COLLECTION).catch(() => []);
    for (const r of remoteRows) {
      if (r?.id) {
        ids.add(r.id);
        await recordLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, r.id, ownerUid, now);
      }
    }
    const iso = new Date(now).toISOString();
    for (const id of ids) {
      await assertAiSyncOwner(ready.uid, ready.authGen);
      await writeDoc(ready.uid, AI_MEMORIES_COLLECTION, id, {
        id,
        deleted: true,
        updatedAt: iso,
        updatedAtMs: now,
      });
      await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id);
    }
  } catch (err) {
    console.warn("[AiCloudSync] Cloud memory clear incomplete; tombstones retained:", err);
  }
}

export async function pushAiChatSessionToCloud(
  session: AiChatSession,
  deps?: AiCloudSyncDeps,
): Promise<void> {
  if (!session?.id || !session.messages?.length) return;
  const ready = await getCloudSyncUserIdIfReady();
  if (!ready) return;
  const { uid, authGen } = ready;

  const secretCtx = await (deps?.getSecretContext ?? loadSecretWalletRedactionContext)();
  const sanitized = sanitizeSessionForCloud(session, secretCtx);
  const docsToWrite = buildSessionCloudDocs(
    sanitized,
    deps?.maxDocBytes ?? MAX_CLOUD_DOC_BYTES,
  );
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;

  for (const entry of docsToWrite) {
    await assertAiSyncOwner(uid, authGen);
    await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, entry.docId, entry.data);
  }
}

export async function deleteAiChatSessionFromCloud(
  sessionId: string,
  deps?: AiCloudSyncDeps,
): Promise<void> {
  if (!sessionId) return;
  let ownerUid: string | null = null;
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") {
      ownerUid = user.uid;
    }
  } catch {}
  if (!ownerUid) return;

  const now = Date.now();
  await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, sessionId, ownerUid, now);

  const ready = await getCloudSyncUserIdIfReady();
  if (!ready || ready.uid !== ownerUid) return;

  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  try {
    await assertAiSyncOwner(ready.uid, ready.authGen);
    await writeDoc(ready.uid, AI_CHAT_SESSIONS_COLLECTION, sessionId, {
      id: sessionId,
      deleted: true,
      updatedAt: new Date(now).toISOString(),
      updatedAtMs: now,
    });
    await assertAiSyncOwner(ready.uid, ready.authGen);
    await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, sessionId);
  } catch (err) {
    console.warn("[AiCloudSync] Offline/failed chat delete retained as tombstone:", err);
  }
}

export async function clearAllAiChatSessionsInCloud(
  existingIds: string[],
  deps?: AiCloudSyncDeps,
): Promise<void> {
  let ownerUid: string | null = null;
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") {
      ownerUid = user.uid;
    }
  } catch {}
  if (!ownerUid) return;

  const now = Date.now();
  const ids = new Set(existingIds);
  for (const id of ids) {
    await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, id, ownerUid, now);
  }

  const ready = await getCloudSyncUserIdIfReady();
  if (!ready || ready.uid !== ownerUid) return;

  const readCollection = deps?.readCollection ?? defaultReadCollection;
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  try {
    const remoteRows = await readCollection(ready.uid, AI_CHAT_SESSIONS_COLLECTION).catch(
      () => [],
    );
    for (const r of remoteRows) {
      if (r?.id && !r.isChunk) {
        ids.add(r.id);
        await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, r.id, ownerUid, now);
      }
    }
    const iso = new Date(now).toISOString();
    for (const id of ids) {
      await assertAiSyncOwner(ready.uid, ready.authGen);
      await writeDoc(ready.uid, AI_CHAT_SESSIONS_COLLECTION, id, {
        id,
        deleted: true,
        updatedAt: iso,
        updatedAtMs: now,
      });
      await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, id);
    }
  } catch (err) {
    console.warn("[AiCloudSync] Cloud chat clear incomplete; tombstones retained:", err);
  }
}

let inFlightAiSync: Promise<AiCloudSyncResult | null> | null = null;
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
 * - Restores both collections on clean installs (all 30 sessions, chunked long chats).
 * - Preserves offline delete tombstones until Firestore acks.
 * - Never uploads unstamped/guest/foreign local AI data to a newly logged-in account.
 * - Re-checks active UID & auth generation before EVERY cloud/local write.
 * - Redacts/excludes secret-wallet details in cloud payloads (local unchanged).
 * - Surfaces upload failures honestly in `result.errors` (never fake success).
 */
export async function syncAiStateWithCloud(options?: {
  expectedUserId?: string;
  authGen?: number;
  deps?: AiCloudSyncDeps;
}): Promise<AiCloudSyncResult | null> {
  if (!options?.deps && inFlightAiSync) {
    return inFlightAiSync;
  }

  const run = (async (): Promise<AiCloudSyncResult | null> => {
    const ready = await getCloudSyncUserIdIfReady();
    if (!ready) return null;

    const uid = options?.expectedUserId ?? ready.uid;
    const authGen = options?.authGen ?? ready.authGen;
    await assertAiSyncOwner(uid, authGen);

    const readCollection = options?.deps?.readCollection ?? defaultReadCollection;
    const writeDoc = options?.deps?.writeDoc ?? defaultWriteDoc;
    const getSecretContext =
      options?.deps?.getSecretContext ?? loadSecretWalletRedactionContext;
    const maxDocBytes = options?.deps?.maxDocBytes ?? MAX_CLOUD_DOC_BYTES;

    const [
      localMemories,
      localSessions,
      memOwner,
      chatOwner,
      memTombstonesAll,
      chatTombstonesAll,
      secretCtx,
    ] = await Promise.all([
      getAiMemories().catch(() => [] as AiMemoryItem[]),
      getAiChatSessions().catch(() => [] as AiChatSession[]),
      AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null),
      AsyncStorage.getItem(AI_CHAT_OWNER_KEY).catch(() => null),
      loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
      loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
      getSecretContext().catch(() => ({
        secretWalletIds: new Set<string>(),
        secretWalletNames: [],
        secretSnippets: [],
      })),
    ]);

    // Filter tombstones strictly to this account so foreign tombstones never touch uid's cloud
    const memTombstones: LocalTombstoneMap = {};
    for (const [id, entry] of Object.entries(memTombstonesAll)) {
      if (entry?.ownerUid === uid) memTombstones[id] = entry;
    }
    const chatTombstones: LocalTombstoneMap = {};
    for (const [id, entry] of Object.entries(chatTombstonesAll)) {
      if (entry?.ownerUid === uid) chatTombstones[id] = entry;
    }

    // Unstamped legacy (owner === null) or foreign/guest local AI data NEVER uploads to uid!
    const localMemoriesEligible =
      localMemories.length === 0 || memOwner === uid ? localMemories : [];
    const localSessionsEligible =
      localSessions.length === 0 || chatOwner === uid ? localSessions : [];

    const errors: string[] = [];
    let remoteMemoriesRaw: Array<Record<string, any>> | null = null;
    let remoteSessionsRaw: Array<Record<string, any>> | null = null;

    try {
      remoteMemoriesRaw = await readCollection(uid, AI_MEMORIES_COLLECTION);
    } catch (err: any) {
      errors.push(`AI memories download failed: ${err?.message || String(err)}`);
    }

    try {
      remoteSessionsRaw = await readCollection(uid, AI_CHAT_SESSIONS_COLLECTION);
    } catch (err: any) {
      errors.push(`AI chats download failed: ${err?.message || String(err)}`);
    }

    await assertAiSyncOwner(uid, authGen);

    let changed = false;
    let finalMemoriesCount = localMemories.length;
    let finalSessionsCount = localSessions.length;

    if (remoteMemoriesRaw !== null) {
      const remoteMemories = remoteMemoriesRaw as CloudAiMemoryDoc[];
      const { merged, toUpload, toDeleteInCloud, staleTombstoneIds } = mergeAiMemories(
        localMemoriesEligible,
        remoteMemories,
        memTombstones,
      );

      await assertAiSyncOwner(uid, authGen);
      // If unstamped local memories existed without adoption, preserve them local-only
      // alongside cloud memories? Better: keep local-only if cloud is empty and never upload them;
      // only stamp owner=uid when eligible or adopting.
      if (localMemories.length > 0 && memOwner !== uid && merged.length === 0) {
        finalMemoriesCount = localMemories.length;
      } else {
        await replaceLocalAiMemories(merged, uid);
        finalMemoriesCount = merged.length;
        changed = true;
      }

      for (const staleId of staleTombstoneIds) {
        await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, staleId);
      }

      for (const del of toDeleteInCloud) {
        try {
          await assertAiSyncOwner(uid, authGen);
          await writeDoc(uid, AI_MEMORIES_COLLECTION, del.id, {
            id: del.id,
            deleted: true,
            updatedAt: new Date(del.deletedAtMs).toISOString(),
            updatedAtMs: del.deletedAtMs,
          });
          await assertAiSyncOwner(uid, authGen);
          await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, del.id);
        } catch (err: any) {
          errors.push(`AI memory delete failed (${del.id}): ${err?.message || String(err)}`);
          if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
        }
      }

      const cloudSafeUploads = filterSecretMemoriesForCloud(toUpload, secretCtx);
      for (const item of cloudSafeUploads) {
        try {
          await assertAiSyncOwner(uid, authGen);
          await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, sanitizeMemoryForCloud(item));
        } catch (err: any) {
          errors.push(`AI memory upload failed (${item.id}): ${err?.message || String(err)}`);
          if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
        }
      }
    }

    if (remoteSessionsRaw !== null) {
      const remoteSessions = reassembleCloudSessions(remoteSessionsRaw);
      const { merged, toUpload, toDeleteInCloud, staleTombstoneIds } = mergeAiChatSessions(
        localSessionsEligible,
        remoteSessions,
        chatTombstones,
      );

      await assertAiSyncOwner(uid, authGen);
      if (localSessions.length > 0 && chatOwner !== uid && merged.length === 0) {
        finalSessionsCount = localSessions.length;
      } else {
        await replaceLocalAiChatSessions(merged, uid);
        finalSessionsCount = merged.length;
        changed = true;
      }

      for (const staleId of staleTombstoneIds) {
        await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, staleId);
      }

      for (const del of toDeleteInCloud) {
        try {
          await assertAiSyncOwner(uid, authGen);
          await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, del.id, {
            id: del.id,
            deleted: true,
            updatedAt: new Date(del.deletedAtMs).toISOString(),
            updatedAtMs: del.deletedAtMs,
          });
          await assertAiSyncOwner(uid, authGen);
          await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, del.id);
        } catch (err: any) {
          errors.push(`AI chat delete failed (${del.id}): ${err?.message || String(err)}`);
          if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
        }
      }

      for (const sess of toUpload) {
        try {
          const sanitized = sanitizeSessionForCloud(sess, secretCtx);
          const docsToWrite = buildSessionCloudDocs(sanitized, maxDocBytes);
          for (const entry of docsToWrite) {
            await assertAiSyncOwner(uid, authGen);
            await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, entry.docId, entry.data);
          }
        } catch (err: any) {
          errors.push(`AI chat upload failed (${sess.id}): ${err?.message || String(err)}`);
          if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
        }
      }
    }

    if (changed) {
      notifyAiCloudSyncListeners();
    }

    return {
      memoriesCount: finalMemoriesCount,
      sessionsCount: finalSessionsCount,
      errors,
    };
  })();

  if (options?.deps) {
    return run;
  }

  inFlightAiSync = run.finally(() => {
    inFlightAiSync = null;
  });
  return inFlightAiSync;
}

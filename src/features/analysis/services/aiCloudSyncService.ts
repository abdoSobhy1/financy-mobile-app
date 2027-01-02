import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { collection, doc, getDocsFromServer, query, setDoc, where } from "firebase/firestore";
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
export const AI_LEGACY_MEMORIES_QUARANTINE_KEY = "@financy_ai_legacy_memories_quarantine_v1";
export const AI_LEGACY_CHATS_QUARANTINE_KEY = "@financy_ai_legacy_chats_quarantine_v1";
export const AI_PENDING_UPLOAD_RETRY_KEY = "@financy_ai_pending_upload_retry_v1";

// Stay safely below Firestore's 1 MiB document size limit; larger 80-message
// sessions are automatically split into deterministic chunk documents.
export const MAX_CLOUD_DOC_BYTES = 700_000;
const MAX_CLOUD_MESSAGE_TEXT_LEN = 12_000;
export const SECRET_REDACTION_PLACEHOLDER = "[Private vault detail kept on device]";

export interface LocalTombstoneEntry {
  deletedAtMs: number;
  ownerUid: string;
  chunkCount?: number;
}

export type LocalTombstoneMap = Record<string, LocalTombstoneEntry>;

export interface PendingAiUploadRetry {
  kind: "chat" | "memory" | "secret_cleanup";
  id: string;
  failedAtMs: number;
  error: string;
  /** Account that owns this queued upload. Other accounts must never run or clear it. */
  ownerUid?: string;
  /** Durable copy of the unsynced item so sign-out wipe cannot lose it.
   * Restored only for the same ownerUid on a later retry. */
  payload?: AiChatSession | AiMemoryItem;
  payloadUpdatedAtMs?: number;
}

export interface SecretWalletRedactionContext {
  secretWalletIds: Set<string>;
  secretWalletNames: string[];
  secretSnippets: string[];
  secretAmounts?: string[];
  secretTransactionIds?: Set<string>;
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
  /** Cloud copy was replaced with a placeholder after the wallet became
   * secret. The local original stays on device and must not be deleted. */
  secretRedacted?: boolean;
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
  /** Parent manifest exists but expected chunks are missing/ambiguous: never
   * apply partial messages and never delete the local copy for this alone. */
  incompleteChunks?: boolean;
  secretRedacted?: boolean;
  isChunk?: boolean;
  parentSessionId?: string;
  parentUpdatedAtMs?: number;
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

// Serializes every AsyncStorage read-modify-write below (tombstones, retry
// queue, quarantine). Without it, two concurrent deletes (or a delete racing
// a sync that clears tombstones) read the same map and the later write
// silently drops the earlier entry, resurrecting the deleted item.
let aiStorageQueue: Promise<unknown> = Promise.resolve();
function withAiStorageLock<T>(task: () => Promise<T>): Promise<T> {
  const run = aiStorageQueue.then(task, task);
  aiStorageQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function loadLocalTombstones(storageKey: string): Promise<LocalTombstoneMap> {
  // Fail closed: a storage/parse failure must surface, never masquerade as
  // "no tombstones" (which would resurrect every offline delete).
  const raw = await AsyncStorage.getItem(storageKey);
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Corrupt local tombstone store (${storageKey}); refusing to sync deletes blindly`);
  }
  return parsed as LocalTombstoneMap;
}

async function saveLocalTombstones(storageKey: string, map: LocalTombstoneMap): Promise<void> {
  const keys = Object.keys(map);
  if (keys.length === 0) {
    await AsyncStorage.removeItem(storageKey);
    return;
  }
  await AsyncStorage.setItem(storageKey, JSON.stringify(map));
}

export async function recordLocalTombstone(
  storageKey: string,
  id: string,
  ownerUid: string,
  deletedAtMs: number = Date.now(),
  chunkCount?: number,
): Promise<void> {
  if (!id || !ownerUid || ownerUid === "guest") {
    throw new Error("Cannot record a cloud tombstone without a real account owner");
  }
  await withAiStorageLock(async () => {
    const current = await loadLocalTombstones(storageKey);
    const existing = current[id];
    current[id] = {
      deletedAtMs: Math.max(deletedAtMs, existing?.deletedAtMs || 0),
      ownerUid,
      ...(chunkCount !== undefined
        ? { chunkCount }
        : existing?.chunkCount !== undefined
          ? { chunkCount: existing.chunkCount }
          : {}),
    };
    // Errors propagate: callers must not delete locally until this resolves.
    await saveLocalTombstones(storageKey, current);
  });
}

export async function clearLocalTombstone(
  storageKey: string,
  id: string,
  expectedDeletedAtMs?: number,
): Promise<void> {
  await withAiStorageLock(async () => {
    const current = await loadLocalTombstones(storageKey);
    if (!(id in current)) return;
    // Never clear a newer tombstone recorded after the cloud ack we just got.
    if (
      expectedDeletedAtMs !== undefined &&
      current[id].deletedAtMs > expectedDeletedAtMs
    ) {
      return;
    }
    delete current[id];
    await saveLocalTombstones(storageKey, current);
  });
}

// ── Direct upload error notifications & durable retry queue ──

const aiSyncErrorListeners = new Set<(message: string) => void>();

export function subscribeAiCloudSyncError(
  listener: (message: string) => void,
): () => void {
  aiSyncErrorListeners.add(listener);
  return () => {
    aiSyncErrorListeners.delete(listener);
  };
}

export function notifyAiCloudSyncError(message: string): void {
  aiSyncErrorListeners.forEach((listener) => {
    try {
      listener(message);
    } catch {
      // Ignore UI listener failures
    }
  });
}

export async function getPendingAiUploadRetries(): Promise<PendingAiUploadRetry[]> {
  const raw = await AsyncStorage.getItem(AI_PENDING_UPLOAD_RETRY_KEY);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Corrupt pending AI upload queue; refusing to pretend nothing is unsynced");
  }
  return parsed;
}

async function savePendingAiUploadRetries(items: PendingAiUploadRetry[]): Promise<void> {
  if (items.length === 0) {
    await AsyncStorage.removeItem(AI_PENDING_UPLOAD_RETRY_KEY);
    return;
  }
  // No silent truncation of the oldest unsynced items: the queue is bounded
  // by the local stores (30 chats / 30 memories) plus cleanup entries.
  await AsyncStorage.setItem(AI_PENDING_UPLOAD_RETRY_KEY, JSON.stringify(items));
}

async function resolveRetryOwnerUid(
  kind: PendingAiUploadRetry["kind"],
  explicitOwnerUid?: string,
): Promise<string | null> {
  if (explicitOwnerUid && explicitOwnerUid !== "guest") return explicitOwnerUid;
  try {
    const ownerKey = kind === "memory" ? AI_MEMORIES_OWNER_KEY : AI_CHAT_OWNER_KEY;
    const storeOwner = await AsyncStorage.getItem(ownerKey);
    if (storeOwner && storeOwner !== "guest") return storeOwner;
  } catch {}
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") return user.uid;
  } catch {}
  return null;
}

export async function recordPendingAiUploadRetry(
  kind: PendingAiUploadRetry["kind"],
  id: string,
  error: string,
  options?: {
    ownerUid?: string;
    payload?: AiChatSession | AiMemoryItem;
  },
): Promise<boolean> {
  if (!id) return false;
  const ownerUid = await resolveRetryOwnerUid(kind, options?.ownerUid);
  if (!ownerUid) return false;
  const payloadUpdatedAtMs = options?.payload
    ? toEpochMs((options.payload as any).updatedAt || (options.payload as any).createdAt)
    : undefined;
  await withAiStorageLock(async () => {
    const current = await getPendingAiUploadRetries();
    const existing = current.find(
      (item) => item.kind === kind && item.id === id && item.ownerUid === ownerUid,
    );
    // Keep the newest payload: an older in-flight failure must not replace a
    // newer queued edit.
    const keepExistingPayload =
      existing?.payload &&
      (existing.payloadUpdatedAtMs || 0) > (payloadUpdatedAtMs || 0);
    const next = [
      ...current.filter(
        (item) => !(item.kind === kind && item.id === id && item.ownerUid === ownerUid),
      ),
      {
        kind,
        id,
        failedAtMs: Date.now(),
        error,
        ownerUid,
        ...(keepExistingPayload
          ? { payload: existing.payload, payloadUpdatedAtMs: existing.payloadUpdatedAtMs }
          : options?.payload
            ? { payload: options.payload, payloadUpdatedAtMs }
            : existing?.payload
              ? { payload: existing.payload, payloadUpdatedAtMs: existing.payloadUpdatedAtMs }
              : {}),
      } as PendingAiUploadRetry,
    ];
    await savePendingAiUploadRetries(next);
  });
  return true;
}

export async function clearPendingAiUploadRetry(
  kind: PendingAiUploadRetry["kind"],
  id: string,
  options?: { ownerUid?: string; payloadUpdatedAtMs?: number },
): Promise<void> {
  await withAiStorageLock(async () => {
    const current = await getPendingAiUploadRetries();
    const next = current.filter((item) => {
      if (item.kind !== kind || item.id !== id) return true;
      if (options?.ownerUid && item.ownerUid && item.ownerUid !== options.ownerUid) {
        return true;
      }
      // A success for an older payload must not clear a newer queued edit.
      if (
        options?.payloadUpdatedAtMs !== undefined &&
        (item.payloadUpdatedAtMs || 0) > options.payloadUpdatedAtMs
      ) {
        return true;
      }
      return false;
    });
    if (next.length !== current.length) {
      await savePendingAiUploadRetries(next);
    }
  });
}

export async function reportDirectAiUploadFailure(
  kind: "chat" | "memory",
  id: string,
  err: unknown,
  payload?: AiChatSession | AiMemoryItem,
): Promise<void> {
  const detail = err instanceof Error ? err.message : String(err || "Upload failed");
  if (/cancelled/i.test(detail)) return;
  let recorded = false;
  try {
    recorded = await recordPendingAiUploadRetry(kind, id, detail, { payload });
  } catch (queueErr: any) {
    const label = kind === "chat" ? "AI conversation" : "AI memory";
    notifyAiCloudSyncError(
      `${label} sync failed (${detail}) and could not be queued for retry (${queueErr?.message || "storage error"}). It is saved on this device only.`,
    );
    return;
  }
  if (!recorded) return;
  const label = kind === "chat" ? "AI conversation" : "AI memory";
  notifyAiCloudSyncError(`${label} sync failed (${detail}). Saved on device and queued for retry.`);
}

/** Queue a cloud secret-cleanup pass (wallet newly marked secret). */
export async function queueSecretCloudCleanup(walletId: string): Promise<void> {
  const recorded = await recordPendingAiUploadRetry(
    "secret_cleanup",
    walletId || "secret_cleanup",
    "Secret cloud cleanup pending",
  ).catch(() => false);
  if (recorded) {
    notifyAiCloudSyncError(
      "A wallet was marked secret. Old AI cloud copies will be cleaned on the next sync.",
    );
  }
}

/** Counts used by the sign-out warning. Owner-scoped: another account's
 * preserved queue/tombstones are never shown to or cleared by this user. */
export async function getUnsyncedAiSummary(ownerUid: string): Promise<{
  pendingUploads: number;
  pendingDeletes: number;
}> {
  if (!ownerUid || ownerUid === "guest") {
    return { pendingUploads: 0, pendingDeletes: 0 };
  }
  const [retries, memTombs, chatTombs] = await Promise.all([
    getPendingAiUploadRetries(),
    loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
    loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
  ]);
  const pendingUploads = retries.filter(
    (item) => !item.ownerUid || item.ownerUid === ownerUid,
  ).length;
  const pendingDeletes = [...Object.values(memTombs), ...Object.values(chatTombs)].filter(
    (entry) => entry?.ownerUid === ownerUid,
  ).length;
  return { pendingUploads, pendingDeletes };
}

// ── Secret-wallet redaction for cloud payloads (FAILS CLOSED; local stays unchanged) ──

const ARABIC_INDIC_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];

function toArabicIndicDigits(value: string): string {
  return value.replace(/[0-9]/g, (d) => ARABIC_INDIC_DIGITS[Number(d)] ?? d);
}

function addFormattedSecretAmount(set: Set<string>, rawAmount: number): void {
  if (!Number.isFinite(rawAmount)) return;
  const abs = Math.abs(rawAmount);
  if (abs < 10 && Number.isInteger(abs)) return; // Avoid redacting generic 0..9 digits
  if (abs === 0) return;

  const variants = new Set<string>();
  const rounded2 = Math.round(abs * 100) / 100;
  const isInt = Math.abs(rounded2 - Math.round(rounded2)) < 1e-6;
  const plain = isInt ? String(Math.round(rounded2)) : rounded2.toFixed(2);
  variants.add(plain);
  if (!isInt) {
    variants.add(String(rounded2));
  } else {
    variants.add(`${plain}.00`);
  }
  const withCommas = plain.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  variants.add(withCommas);
  if (isInt) {
    variants.add(`${withCommas}.00`);
  }

  for (const v of variants) {
    set.add(v);
    const ar = toArabicIndicDigits(v);
    if (ar !== v) set.add(ar);
    const arComma = ar.replace(/,/g, "٬");
    if (arComma !== ar) set.add(arComma);
  }
}

let secretCtxInFlight: Promise<SecretWalletRedactionContext> | null = null;
let cachedSecretCtx: {
  fingerprint: string;
  ctx: SecretWalletRedactionContext;
} | null = null;

/** Call when a wallet becomes/stops being secret or on local wipe so
 * redaction never reuses a stale context. */
export function invalidateSecretContextCache(): void {
  secretCtxInFlight = null;
  cachedSecretCtx = null;
  lastAiCloudSyncByUid.clear();
}

export async function loadSecretWalletRedactionContext(): Promise<SecretWalletRedactionContext> {
  // Single-flight: concurrent pushes share one scan instead of paginating
  // all secret transactions in parallel.
  if (secretCtxInFlight) return secretCtxInFlight;
  secretCtxInFlight = loadSecretWalletRedactionContextWithFingerprint().finally(() => {
    secretCtxInFlight = null;
  });
  return secretCtxInFlight;
}

async function loadSecretWalletRedactionContextWithFingerprint(): Promise<SecretWalletRedactionContext> {
  const dbManager = DatabaseManager.getInstance();
  if (!dbManager.isReady()) {
    await dbManager.ensureInitialized();
  }
  if (!dbManager.isReady()) {
    throw new Error("Secret wallet redaction check failed closed: database not ready");
  }

  const database = dbManager.getDatabase();
  const walletRows = await database.getAllAsync<{
    id: string;
    name: string;
    type?: string;
    is_secret?: number;
    initial_balance?: number;
  }>("SELECT id, name, type, is_secret, initial_balance FROM wallets");

  const secretWallets = walletRows.filter((w) =>
    isSecretWallet({
      id: w.id,
      name: w.name,
      isSecret: w.is_secret === 1,
      type: (w.type || "cash") as any,
      icon: "",
      color: "",
      initialBalance: Number(w.initial_balance || 0),
      createdAt: "",
    }),
  );

  if (secretWallets.length === 0) {
    const emptyFingerprint = "empty";
    if (cachedSecretCtx?.fingerprint === emptyFingerprint) {
      return cachedSecretCtx.ctx;
    }
    const emptyCtx: SecretWalletRedactionContext = {
      secretWalletIds: new Set<string>(),
      secretWalletNames: [],
      secretSnippets: [],
      secretAmounts: [],
      secretTransactionIds: new Set<string>(),
    };
    cachedSecretCtx = { fingerprint: emptyFingerprint, ctx: emptyCtx };
    return emptyCtx;
  }

  const secretWalletIds = new Set(secretWallets.map((w) => w.id));
  const placeholders = Array.from(secretWalletIds)
    .map(() => "?")
    .join(", ");
  const idParams = Array.from(secretWalletIds);

  // Fast SQLite fingerprint check (~0.3ms): catches any wallet or transaction
  // mutation immediately (zero staleness) while letting repeated chat turns
  // reuse the exact same SecretWalletRedactionContext + compiled RegExps.
  const walletFp = secretWallets
    .map((w) => `${w.id}:${w.name}:${w.is_secret}:${w.initial_balance ?? 0}`)
    .sort()
    .join("|");
  const txAgg = await database
    .getFirstAsync<{
      cnt: number;
      max_rowid: number;
      sum_amt: number;
      max_upd: number;
      text_len: number;
      del_cnt: number;
    }>(
      `SELECT
         COUNT(*) AS cnt,
         COALESCE(MAX(rowid), 0) AS max_rowid,
         COALESCE(SUM(amount), 0) AS sum_amt,
         COALESCE(MAX(COALESCE(sync_updated_at, 0)), 0) AS max_upd,
         COALESCE(SUM(LENGTH(COALESCE(description, '')) + LENGTH(COALESCE(note, ''))), 0) AS text_len,
         COALESCE(SUM(CASE WHEN deleted = 1 THEN 1 ELSE 0 END), 0) AS del_cnt
       FROM transactions
       WHERE account_id IN (${placeholders}) OR to_account_id IN (${placeholders})`,
      ...idParams,
      ...idParams,
    )
    .catch(() => null);
  const fingerprint = txAgg
    ? `${walletFp}#${txAgg.cnt}:${txAgg.max_rowid}:${txAgg.sum_amt}:${txAgg.max_upd}:${txAgg.text_len}:${txAgg.del_cnt}`
    : null;
  if (fingerprint && cachedSecretCtx?.fingerprint === fingerprint) {
    return cachedSecretCtx.ctx;
  }

  const secretWalletNames = secretWallets
    .map((w) => (w.name || "").trim())
    .filter((name) => name.length >= 2);
  // Page through ALL secret transactions (keyset on rowid). A flat LIMIT 500
  // silently missed descriptions/amounts/balances past the first page, and
  // those exact values then leaked into cloud chat/memory payloads.
  type SecretTxRow = {
    _rowid: number;
    id?: string;
    account_id?: string;
    to_account_id?: string;
    type?: string;
    amount?: number;
    description?: string;
    note?: string;
    deleted?: number;
  };
  const txRows: SecretTxRow[] = [];
  const PAGE_SIZE = 500;
  let lastRowId = 0;
  for (;;) {
    const page = await database.getAllAsync<SecretTxRow>(
      `SELECT rowid AS _rowid, id, account_id, to_account_id, type, amount, description, note, deleted
       FROM transactions
       WHERE (account_id IN (${placeholders}) OR to_account_id IN (${placeholders}))
         AND rowid > ?
       ORDER BY rowid ASC
       LIMIT ?`,
      ...idParams,
      ...idParams,
      lastRowId,
      PAGE_SIZE,
    );
    if (!page || page.length === 0) break;
    txRows.push(...page);
    lastRowId = Number(page[page.length - 1]._rowid) || lastRowId;
    if (page.length < PAGE_SIZE) break;
  }

  const snippetSet = new Set<string>();
  const amountSet = new Set<string>();
  const secretTransactionIds = new Set<string>();
  const balanceByWallet = new Map<string, number>();

  for (const w of secretWallets) {
    const initial = Number(w.initial_balance || 0);
    balanceByWallet.set(w.id, initial);
    addFormattedSecretAmount(amountSet, initial);
  }

  for (const row of txRows) {
    if (row.id) secretTransactionIds.add(String(row.id));
    const desc = (row.description || "").trim();
    const note = (row.note || "").trim();
    if (desc.length >= 4) snippetSet.add(desc);
    if (note.length >= 4) snippetSet.add(note);

    const amt = Number(row.amount || 0);
    addFormattedSecretAmount(amountSet, amt);

    if (row.deleted !== 1 && Number.isFinite(amt)) {
      if (row.account_id && balanceByWallet.has(row.account_id)) {
        const cur = balanceByWallet.get(row.account_id) || 0;
        if (row.type === "income") {
          balanceByWallet.set(row.account_id, cur + amt);
        } else {
          balanceByWallet.set(row.account_id, cur - amt);
        }
      }
      if (row.type === "transfer" && row.to_account_id && balanceByWallet.has(row.to_account_id)) {
        const cur = balanceByWallet.get(row.to_account_id) || 0;
        balanceByWallet.set(row.to_account_id, cur + amt);
      }
    }
  }

  let totalSecretBalance = 0;
  for (const bal of balanceByWallet.values()) {
    addFormattedSecretAmount(amountSet, bal);
    totalSecretBalance += bal;
  }
  addFormattedSecretAmount(amountSet, totalSecretBalance);

  const ctx: SecretWalletRedactionContext = {
    secretWalletIds,
    secretWalletNames,
    secretSnippets: Array.from(snippetSet),
    secretAmounts: Array.from(amountSet),
    secretTransactionIds,
  };
  if (fingerprint) {
    cachedSecretCtx = { fingerprint, ctx };
  }
  return ctx;
}

const compiledRedactionCache = new WeakMap<
  SecretWalletRedactionContext,
  { termRegexes: RegExp[]; amountRegexes: RegExp[]; normalizedWalletNames: string[] }
>();

function redactSecretTermsInText(
  raw: string,
  secretCtx: SecretWalletRedactionContext,
): string {
  if (!raw) return raw;
  // Compile once per context: previously every text field re-sorted all
  // terms/amounts and built a RegExp per term (fields x terms cost).
  let compiled = compiledRedactionCache.get(secretCtx);
  if (!compiled) {
    const terms = [...secretCtx.secretWalletNames, ...secretCtx.secretSnippets]
      .filter((t) => t.trim().length >= 2)
      .sort((a, b) => b.length - a.length);
    const amounts = [...(secretCtx.secretAmounts || [])]
      .filter((a) => a.trim().length >= 2)
      .sort((a, b) => b.length - a.length);
    const normalizedWalletNames = secretCtx.secretWalletNames
      .map((name) => normalizeTextKey(name))
      .filter((n) => n.length >= 2);
    compiled = {
      termRegexes: terms.map((t) => new RegExp(escapeRegexLiteral(t), "gi")),
      amountRegexes: amounts.map(
        (a) => new RegExp(`(?<![0-9٠-٩.,٬])${escapeRegexLiteral(a)}(?![0-9٠-٩.,٬])`, "g"),
      ),
      normalizedWalletNames,
    };
    compiledRedactionCache.set(secretCtx, compiled);
  }
  if (
    compiled.termRegexes.length === 0 &&
    compiled.amountRegexes.length === 0 &&
    compiled.normalizedWalletNames.length === 0
  ) {
    return raw;
  }

  let result = raw;
  let redactedAny = false;
  for (const rx of compiled.termRegexes) {
    rx.lastIndex = 0;
    if (rx.test(result)) {
      rx.lastIndex = 0;
      result = result.replace(rx, SECRET_REDACTION_PLACEHOLDER);
      redactedAny = true;
    }
  }
  for (const rx of compiled.amountRegexes) {
    rx.lastIndex = 0;
    if (rx.test(result)) {
      rx.lastIndex = 0;
      result = result.replace(rx, SECRET_REDACTION_PLACEHOLDER);
      redactedAny = true;
    }
  }
  if (!redactedAny && compiled.normalizedWalletNames.length > 0) {
    const normRaw = normalizeTextKey(result);
    for (const normName of compiled.normalizedWalletNames) {
      if (normRaw.includes(normName)) {
        return SECRET_REDACTION_PLACEHOLDER;
      }
    }
  }
  return result;
}

/** True when any string/number/id inside `value` carries secret-wallet
 * content. Used to detect old cloud copies that predate a wallet becoming
 * secret so they can be cleaned, not just future uploads redacted. */
export function containsSecretContent(
  value: unknown,
  secretCtx: SecretWalletRedactionContext,
): boolean {
  if (!secretCtx) return false;
  const hasTerms =
    secretCtx.secretWalletIds.size > 0 ||
    secretCtx.secretWalletNames.length > 0 ||
    secretCtx.secretSnippets.length > 0 ||
    (secretCtx.secretAmounts?.length || 0) > 0 ||
    (secretCtx.secretTransactionIds?.size || 0) > 0;
  if (!hasTerms) return false;
  if (typeof value === "string") {
    if (secretCtx.secretWalletIds.has(value)) return true;
    if (secretCtx.secretTransactionIds?.has(value)) return true;
    return redactSecretTermsInText(value, secretCtx) !== value;
  }
  if (typeof value === "number") {
    const asText = String(value);
    return redactSecretTermsInText(asText, secretCtx) !== asText;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSecretContent(item, secretCtx));
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) =>
      containsSecretContent(item, secretCtx),
    );
  }
  return false;
}

export function filterSecretMemoriesForCloud(
  memories: AiMemoryItem[],
  secretCtx: SecretWalletRedactionContext,
): AiMemoryItem[] {
  const hasTerms =
    secretCtx.secretWalletNames.length > 0 ||
    secretCtx.secretSnippets.length > 0 ||
    (secretCtx.secretAmounts?.length || 0) > 0;
  if (!hasTerms) return memories;

  const fakeWallets = secretCtx.secretWalletNames.map((name) => ({
    name,
    isSecret: true,
  }));
  const afterWalletFilter =
    fakeWallets.length > 0 ? filterMemoriesForPrivacy(memories, fakeWallets, false) : memories;

  return afterWalletFilter.filter((m) => {
    const redacted = redactSecretTermsInText(m.content, secretCtx);
    return redacted === m.content;
  });
}

/**
 * Strips device-local file URIs AND redacts/excludes any secret-wallet content
 * (including retryPrompt, memoriesSaved, secret amounts, proposals, highlights,
 * followUps, and reply versions) strictly on the cloud payload while leaving
 * local AsyncStorage completely unchanged.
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
    retryPrompt,
    memoriesSaved,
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
        secretCtx.secretSnippets.length > 0 ||
        (secretCtx.secretAmounts?.length || 0) > 0),
  );

  const redact = (s: string) =>
    hasSecret && secretCtx ? redactSecretTermsInText(s, secretCtx) : s;

  const isSecretProposal = (act: any): boolean => {
    if (!hasSecret || !secretCtx || !act) return false;
    if (act.accountId && secretCtx.secretWalletIds.has(String(act.accountId))) return true;
    if (act.toAccountId && secretCtx.secretWalletIds.has(String(act.toAccountId))) return true;
    if (act.transactionId && secretCtx.secretTransactionIds?.has(String(act.transactionId))) {
      return true;
    }
    const accName = normalizeTextKey(String(act.accountName || ""));
    const toName = normalizeTextKey(String(act.toAccountName || ""));
    if (
      secretCtx.secretWalletNames.some((n) => {
        const nn = normalizeTextKey(n);
        return nn.length >= 2 && (accName.includes(nn) || toName.includes(nn));
      })
    ) {
      return true;
    }
    if (act.amount !== undefined && act.amount !== null) {
      const amtStr = String(act.amount);
      if (redact(amtStr) !== amtStr) return true;
    }
    return false;
  };

  // Redact EVERY proposal field, not just description/note: previous
  // description/amount, category/budget/account/counterparty names, and any
  // future string field must not carry secret content into the cloud copy.
  const cleanProposal = (act: any): any => {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(act || {})) {
      if (key === "previousAmount") {
        if (
          value !== undefined &&
          value !== null &&
          redact(String(value)) !== String(value)
        ) {
          continue; // Secret previous amount: drop the field entirely.
        }
        out[key] = value;
        continue;
      }
      if (typeof value === "string") {
        if (
          ["id", "kind", "type", "date", "time", "budgetPeriod", "previousBudgetPeriod"].includes(key)
        ) {
          out[key] = value;
        } else if (
          ["accountId", "toAccountId", "transactionId", "categoryId", "budgetId"].includes(key)
        ) {
          // An id that itself contains secret terms cannot be placeholder-
          // redacted without breaking it; the proposal is dropped upstream
          // for secret wallet/transaction ids, so keep other ids verbatim.
          out[key] = value;
        } else {
          out[key] = redact(value);
        }
        continue;
      }
      out[key] = value;
    }
    return out;
  };

  const cleanedProposals = Array.isArray(proposedActions)
    ? proposedActions.filter((act) => !isSecretProposal(act)).map(cleanProposal)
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

  const cleanedMemoriesSaved = Array.isArray(memoriesSaved)
    ? memoriesSaved
        .map((m) => redact(String(m || "")))
        .filter((m) => m.length > 0 && !m.includes(SECRET_REDACTION_PLACEHOLDER))
    : undefined;

  const cleanedRetryPrompt =
    typeof retryPrompt === "string"
      ? redact(retryPrompt).slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN)
      : undefined;

  const cleanedVersions = Array.isArray(versions)
    ? versions.slice(-6).map((v) => {
        const {
          audioUri: _vAudio,
          proposedActions: vProps,
          highlights: vHi,
          followUps: vFo,
          memoriesSaved: vMem,
          ...vRest
        } = v;
        const vCleanedMem = Array.isArray(vMem)
          ? vMem
              .map((m) => redact(String(m || "")))
              .filter((m) => m.length > 0 && !m.includes(SECRET_REDACTION_PLACEHOLDER))
          : undefined;
        return {
          ...vRest,
          text: redact(String(vRest.text || "")).slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN),
          ...(Array.isArray(vProps)
            ? {
                proposedActions: vProps
                  .filter((a) => !isSecretProposal(a))
                  .map(cleanProposal),
              }
            : {}),
          ...(Array.isArray(vHi)
            ? { highlights: vHi.map((h) => ({ label: redact(h.label), value: redact(h.value) })) }
            : {}),
          ...(Array.isArray(vFo) ? { followUps: vFo.map((f) => redact(f)) } : {}),
          ...(vCleanedMem && vCleanedMem.length > 0 ? { memoriesSaved: vCleanedMem } : {}),
        };
      })
    : undefined;

  return stripUndefinedDeep({
    ...rest,
    text: redact(String(rest.text || "")).slice(0, MAX_CLOUD_MESSAGE_TEXT_LEN),
    ...(cleanedRetryPrompt !== undefined ? { retryPrompt: cleanedRetryPrompt } : {}),
    ...(cleanedMemoriesSaved && cleanedMemoriesSaved.length > 0
      ? { memoriesSaved: cleanedMemoriesSaved }
      : {}),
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
        parentUpdatedAtMs: sanitized.updatedAtMs,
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
 * Deleted chunks, orphaned chunks, out-of-range chunk indices, and stale-version chunks
 * can NEVER resurrect deleted or truncated messages.
 */
export function reassembleCloudSessions(
  rawDocs: Array<Record<string, any>>,
): CloudAiChatSessionDoc[] {
  const parents: CloudAiChatSessionDoc[] = [];
  const chunksByParent = new Map<
    string,
    Array<{ index: number; parentUpdatedAtMs?: number; messages: AiChatMessage[] }>
  >();
  const deletedChunkParents = new Set<string>();

  for (const raw of rawDocs) {
    if (!raw || typeof raw.id !== "string") continue;
    if (raw.isChunk === true && typeof raw.parentSessionId === "string") {
      if (raw.deleted === true) {
        // A tombstoned chunk means a delete started (parent is tombstoned
        // first now, but older/partial deletes wrote chunks first). The
        // surviving chunks must never resurrect a partial conversation on
        // another device.
        deletedChunkParents.add(raw.parentSessionId);
        continue;
      }
      const list = chunksByParent.get(raw.parentSessionId) || [];
      list.push({
        index: typeof raw.chunkIndex === "number" ? raw.chunkIndex : 0,
        parentUpdatedAtMs:
          typeof raw.parentUpdatedAtMs === "number" ? raw.parentUpdatedAtMs : undefined,
        messages: Array.isArray(raw.messages) ? raw.messages : [],
      });
      chunksByParent.set(raw.parentSessionId, list);
    } else {
      parents.push(raw as CloudAiChatSessionDoc);
    }
  }

  return parents.map((parent) => {
    if (parent.deleted === true || deletedChunkParents.has(parent.id)) {
      return { ...parent, deleted: true, messages: [] };
    }
    const expectedChunks = typeof parent.chunkCount === "number" ? parent.chunkCount : 0;
    if (expectedChunks > 0) {
      const parentMs =
        typeof parent.updatedAtMs === "number" ? parent.updatedAtMs : toEpochMs(parent.updatedAt);
      const chunkList = (chunksByParent.get(parent.id) || [])
        .filter((ch) => {
          if (ch.index < 0 || ch.index >= expectedChunks) return false;
          if (ch.parentUpdatedAtMs && parentMs && ch.parentUpdatedAtMs !== parentMs) {
            return false;
          }
          return true;
        })
        .sort((a, b) => a.index - b.index);
      const uniqueIndices = new Set(chunkList.map((ch) => ch.index));
      const complete =
        uniqueIndices.size === expectedChunks &&
        chunkList.length === expectedChunks;
      if (!complete) {
        // Missing/ambiguous chunks: applying the survivors would resurrect a
        // truncated conversation. Fail closed and let merge keep any local
        // copy instead of overwriting it with a partial one.
        return { ...parent, incompleteChunks: true, messages: [] };
      }
      const mergedMessages: AiChatMessage[] = [];
      for (const ch of chunkList) {
        mergedMessages.push(...ch.messages);
      }
      return {
        ...parent,
        messages: mergedMessages,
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

    // Cloud copy replaced with a secret placeholder after the wallet became
    // secret: keep the local original, never import the placeholder, and
    // offer it for re-upload only if it is no longer secret (the upload
    // filter decides). With no local copy, drop the placeholder entirely.
    if (
      rem &&
      (rem.secretRedacted === true ||
        (typeof rem.content === "string" &&
          rem.content.includes(SECRET_REDACTION_PLACEHOLDER)))
    ) {
      if (loc) {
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

function messageHasRedactionPlaceholder(msg: AiChatMessage): boolean {
  if (!msg) return false;
  // Deep check: a placeholder in ANY subfield (proposal previous
  // description, counterparty/category/budget names, version proposals,
  // highlights, follow-ups, memories, retry prompt) means the cloud copy was
  // redacted and must not overwrite the local original.
  try {
    return JSON.stringify(msg).includes(SECRET_REDACTION_PLACEHOLDER);
  } catch {
    return false;
  }
}

function localSubfieldsStrippedInCloud(
  loc: AiChatMessage,
  msg: AiChatMessage,
): boolean {
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  if (count(loc.proposedActions) > count(msg.proposedActions)) return true;
  if (count(loc.memoriesSaved) > count(msg.memoriesSaved)) return true;
  if (count(loc.highlights) > count(msg.highlights)) return true;
  if (count(loc.followUps) > count(msg.followUps)) return true;
  if (count(loc.versions) > count(msg.versions)) return true;

  const cloudProposalsById = new Map(
    (msg.proposedActions || []).map((a: any) => [a.id, a]),
  );
  for (const localProposal of loc.proposedActions || []) {
    const cloudProposal: any = cloudProposalsById.get(localProposal.id);
    if (!cloudProposal) return true;
    for (const field of [
      "description",
      "previousDescription",
      "previousAmount",
      "note",
      "categoryName",
      "previousCategoryName",
      "budgetName",
      "accountName",
      "toAccountName",
      "amount",
    ] as const) {
      const localValue = (localProposal as any)[field];
      if (
        localValue !== undefined &&
        localValue !== null &&
        localValue !== "" &&
        (cloudProposal[field] === undefined ||
          cloudProposal[field] === null ||
          cloudProposal[field] === "")
      ) {
        return true;
      }
    }
  }

  const localVersions = loc.versions || [];
  const cloudVersions = msg.versions || [];
  for (let i = 0; i < localVersions.length; i += 1) {
    const lv: any = localVersions[i];
    const cv: any = cloudVersions[i];
    if (!cv) return true;
    if (count(lv.proposedActions) > count(cv.proposedActions)) return true;
    if (count(lv.memoriesSaved) > count(cv.memoriesSaved)) return true;
    if (count(lv.highlights) > count(cv.highlights)) return true;
    if (count(lv.followUps) > count(cv.followUps)) return true;
  }
  return false;
}

function preserveLocalOriginalsAndMedia(
  remoteMessages: AiChatMessage[],
  localSession?: AiChatSession,
): AiChatMessage[] {
  if (!localSession?.messages?.length) return remoteMessages;
  const localById = new Map(localSession.messages.map((m) => [m.id, m]));
  return remoteMessages.map((msg) => {
    const loc = localById.get(msg.id);
    if (!loc) return msg;

    // A redacted cloud copy must NEVER overwrite an unredacted local
    // original, in whole or in any subfield.
    const strippedSecretFields =
      messageHasRedactionPlaceholder(msg) || localSubfieldsStrippedInCloud(loc, msg);

    if (strippedSecretFields && !messageHasRedactionPlaceholder(loc)) {
      return loc;
    }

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

    if (rem?.incompleteChunks) {
      // Partial cloud chunks must not overwrite or delete the local copy.
      if (loc && loc.messages.length > 0) {
        winners.push(loc);
      }
      continue;
    }

    if (rem && Array.isArray(rem.messages) && rem.messages.length > 0) {
      const iso =
        rem.updatedAt || (remMs > 0 ? new Date(remMs).toISOString() : new Date().toISOString());
      const rawRemTitle =
        typeof rem.title === "string" && rem.title.trim() ? rem.title.trim() : "New Chat";
      const safeTitle =
        rawRemTitle.includes(SECRET_REDACTION_PLACEHOLDER) &&
        loc?.title &&
        !loc.title.includes(SECRET_REDACTION_PLACEHOLDER)
          ? loc.title
          : rawRemTitle;
      winners.push({
        id: rem.id,
        title: safeTitle,
        periodFilter:
          rem.periodFilter === "Last Month" || rem.periodFilter === "3 Months"
            ? rem.periodFilter
            : "This Month",
        language: rem.language === "en" ? "en" : "ar",
        createdAt: rem.createdAt || iso,
        updatedAt: iso,
        messages: preserveLocalOriginalsAndMedia(rem.messages, loc),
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

type CloudSyncReadiness =
  | { ready: true; uid: string; authGen: number }
  | { ready: false; reason: string; uid: string | null };

async function assessCloudSyncReadiness(): Promise<CloudSyncReadiness> {
  let uid: string | null = null;
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") {
      uid = user.uid;
    }
  } catch {}
  if (authService.isAuthTransitionInProgress?.()) {
    return { ready: false, reason: "authentication transition in progress", uid };
  }
  if (await authService.hasPendingAuthWipe?.().catch(() => false)) {
    return { ready: false, reason: "pending local wipe must complete first", uid };
  }
  if (!uid) {
    return { ready: false, reason: "no signed-in cloud account", uid: null };
  }
  if (await authService.isGuestAsync?.().catch(() => false)) {
    return { ready: false, reason: "guest sessions cannot sync to cloud", uid: null };
  }
  const canSync = await authService.isCloudSyncAllowedAsync().catch(() => false);
  if (!canSync) {
    return { ready: false, reason: "cloud sync is not available for this account", uid };
  }
  try {
    const fbUser = getFirebaseAuth().currentUser;
    if (fbUser?.isAnonymous) {
      return { ready: false, reason: "guest sessions cannot sync to cloud", uid: null };
    }
    if (fbUser && fbUser.uid !== uid) {
      return { ready: false, reason: "account session mismatch", uid };
    }
  } catch {
    // Ignore Firebase init errors in offline/test environments; the stored
    // session + canSync checks above are the gate, writeDoc will surface
    // any real Firebase failure honestly.
  }
  const netInfo = await NetInfo.fetch().catch(() => ({ isConnected: false }));
  if (!netInfo?.isConnected) {
    return { ready: false, reason: "device is offline", uid };
  }
  return { ready: true, uid, authGen: authService.getAuthGeneration?.() ?? 0 };
}

async function getCloudSyncUserIdIfReady(): Promise<{ uid: string; authGen: number } | null> {
  const readiness = await assessCloudSyncReadiness();
  return readiness.ready ? { uid: readiness.uid, authGen: readiness.authGen } : null;
}

export type DirectAiUploadStatus =
  | "uploaded"
  | "local-only"
  | "secret-cleaned"
  | "deleted";

/** For an owned item, not-ready (offline etc.) is an honest failure the
 * caller queues for retry. Guest/unstamped/foreign-owned items are
 * local-only by design and return without queueing or notifying. */
async function requireDirectUploadReady(
  ownerUid: string | null,
): Promise<{ uid: string; authGen: number } | null> {
  if (!ownerUid || ownerUid === "guest") return null;
  const readiness = await assessCloudSyncReadiness();
  if (!readiness.ready) {
    if (!readiness.uid) return null; // Signed out / guest: local-only.
    if (readiness.uid !== ownerUid) return null; // Foreign-owned: local-only.
    throw new Error(`AI cloud upload unavailable: ${readiness.reason}`);
  }
  if (readiness.uid !== ownerUid) return null;
  return { uid: readiness.uid, authGen: readiness.authGen };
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

async function defaultReadSessionChunks(
  uid: string,
  sessionId: string,
): Promise<Array<Record<string, any>>> {
  const db = getFirestoreInstance();
  const q = query(
    collection(db, "users", uid, AI_CHAT_SESSIONS_COLLECTION),
    where("parentSessionId", "==", sessionId),
  );
  const snap = await getDocsFromServer(q);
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

// ── Legacy unstamped AI data quarantine & explicit user adoption ──
//
// Quarantine is owner-bound: items quarantined while account A was syncing
// are stored under A's key and are invisible/unadoptable to account B, even
// after sign-out (the keys deliberately survive the user-scoped wipe).
// Pre-patch global (unbound) quarantine is legacy unstamped data: the first
// real account to encounter it binds it to itself, after which the same
// owner-bound rules apply. Adoption is the explicit user confirmation for
// unstamped data; it never merges another account's owned active data.

function quarantineKey(baseKey: string, uid: string): string {
  return `${baseKey}:${uid}`;
}

async function readQuarantineEnvelope<T>(
  baseKey: string,
  uid: string,
): Promise<T[]> {
  const raw = await AsyncStorage.getItem(quarantineKey(baseKey, uid));
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed as T[];
  if (parsed && parsed.ownerUid === uid && Array.isArray(parsed.items)) {
    return parsed.items as T[];
  }
  // Bound to someone else or corrupt: fail closed, expose nothing.
  return [];
}

async function writeQuarantineEnvelope<T>(
  baseKey: string,
  uid: string,
  items: T[],
): Promise<void> {
  if (items.length === 0) {
    await AsyncStorage.removeItem(quarantineKey(baseKey, uid));
    return;
  }
  await AsyncStorage.setItem(
    quarantineKey(baseKey, uid),
    JSON.stringify({ version: 2, ownerUid: uid, items }),
  );
}

async function readLegacyGlobalQuarantine<T>(baseKey: string): Promise<T[]> {
  const raw = await AsyncStorage.getItem(baseKey);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

/** Moves any pre-patch unbound quarantine under `uid` (first real account to
 * encounter it) and returns uid's bound items. Caller must hold no lock;
 * this serializes internally. */
async function bindLegacyQuarantineForUid(uid: string): Promise<{
  memories: AiMemoryItem[];
  sessions: AiChatSession[];
}> {
  return withAiStorageLock(async () => {
    const [boundMemories, boundChats, legacyMemories, legacyChats] =
      await Promise.all([
        readQuarantineEnvelope<AiMemoryItem>(AI_LEGACY_MEMORIES_QUARANTINE_KEY, uid),
        readQuarantineEnvelope<AiChatSession>(AI_LEGACY_CHATS_QUARANTINE_KEY, uid),
        readLegacyGlobalQuarantine<AiMemoryItem>(AI_LEGACY_MEMORIES_QUARANTINE_KEY),
        readLegacyGlobalQuarantine<AiChatSession>(AI_LEGACY_CHATS_QUARANTINE_KEY),
      ]);

    const memById = new Map<string, AiMemoryItem>();
    for (const m of [...legacyMemories, ...boundMemories]) {
      if (m?.id) memById.set(m.id, m);
    }
    const chatById = new Map<string, AiChatSession>();
    for (const session of [...legacyChats, ...boundChats]) {
      if (session?.id && session.messages?.length > 0) {
        chatById.set(session.id, session);
      }
    }
    const memories = Array.from(memById.values()).slice(0, MAX_STORED_MEMORIES);
    const sessions = Array.from(chatById.values()).slice(0, MAX_STORED_SESSIONS);

    if (legacyMemories.length > 0 || legacyChats.length > 0) {
      await writeQuarantineEnvelope(AI_LEGACY_MEMORIES_QUARANTINE_KEY, uid, memories);
      await writeQuarantineEnvelope(AI_LEGACY_CHATS_QUARANTINE_KEY, uid, sessions);
      await AsyncStorage.removeItem(AI_LEGACY_MEMORIES_QUARANTINE_KEY);
      await AsyncStorage.removeItem(AI_LEGACY_CHATS_QUARANTINE_KEY);
    }
    return { memories, sessions };
  });
}

async function saveQuarantinedMemories(
  items: AiMemoryItem[],
  ownerUid: string,
): Promise<void> {
  if (items.length === 0) return;
  if (!ownerUid || ownerUid === "guest") {
    throw new Error("Cannot quarantine AI memories without a real account owner");
  }
  await withAiStorageLock(async () => {
    const existing = await readQuarantineEnvelope<AiMemoryItem>(
      AI_LEGACY_MEMORIES_QUARANTINE_KEY,
      ownerUid,
    );
    const byId = new Map<string, AiMemoryItem>();
    for (const m of [...existing, ...items]) {
      if (m?.id) byId.set(m.id, m);
    }
    await writeQuarantineEnvelope(
      AI_LEGACY_MEMORIES_QUARANTINE_KEY,
      ownerUid,
      Array.from(byId.values()).slice(0, MAX_STORED_MEMORIES),
    );
  });
}

async function saveQuarantinedChats(
  sessions: AiChatSession[],
  ownerUid: string,
): Promise<void> {
  if (sessions.length === 0) return;
  if (!ownerUid || ownerUid === "guest") {
    throw new Error("Cannot quarantine AI chats without a real account owner");
  }
  await withAiStorageLock(async () => {
    const existing = await readQuarantineEnvelope<AiChatSession>(
      AI_LEGACY_CHATS_QUARANTINE_KEY,
      ownerUid,
    );
    const byId = new Map<string, AiChatSession>();
    for (const session of [...existing, ...sessions]) {
      if (session?.id && session.messages?.length > 0) {
        byId.set(session.id, session);
      }
    }
    await writeQuarantineEnvelope(
      AI_LEGACY_CHATS_QUARANTINE_KEY,
      ownerUid,
      Array.from(byId.values()).slice(0, MAX_STORED_SESSIONS),
    );
  });
}

export async function getQuarantinedAiData(uid?: string): Promise<{
  memories: AiMemoryItem[];
  sessions: AiChatSession[];
}> {
  let ownerUid = uid;
  if (!ownerUid) {
    try {
      const user = await authService.getCurrentAuthenticatedUser?.();
      if (user && !user.isGuest && user.uid && user.uid !== "guest") {
        ownerUid = user.uid;
      }
    } catch {}
  }
  if (!ownerUid || ownerUid === "guest") {
    return { memories: [], sessions: [] };
  }
  return bindLegacyQuarantineForUid(ownerUid);
}

export async function hasPendingUnstampedAiAdoption(uid: string): Promise<{
  hasPending: boolean;
  memoryCount: number;
  chatCount: number;
}> {
  if (!uid || uid === "guest") {
    return { hasPending: false, memoryCount: 0, chatCount: 0 };
  }
  const [localMemories, localSessions, memOwner, chatOwner, quarantined] =
    await Promise.all([
      getAiMemories().catch(() => [] as AiMemoryItem[]),
      getAiChatSessions().catch(() => [] as AiChatSession[]),
      AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null),
      AsyncStorage.getItem(AI_CHAT_OWNER_KEY).catch(() => null),
      getQuarantinedAiData(uid),
    ]);

  // Only unstamped active data is adoptable. Another account's owned active
  // data is never counted, prompted for, or merged into this account.
  const unstampedActiveMemIds = new Set(
    !memOwner ? localMemories.map((m) => m.id) : [],
  );
  for (const qm of quarantined.memories) unstampedActiveMemIds.add(qm.id);

  const unstampedActiveChatIds = new Set(
    !chatOwner ? localSessions.map((session) => session.id) : [],
  );
  for (const qs of quarantined.sessions) unstampedActiveChatIds.add(qs.id);

  const memoryCount = unstampedActiveMemIds.size;
  const chatCount = unstampedActiveChatIds.size;
  return {
    hasPending: memoryCount > 0 || chatCount > 0,
    memoryCount,
    chatCount,
  };
}

/**
 * Explicit adoption flow invoked ONLY after the user explicitly confirms
 * adopting unstamped legacy local AI memories/chats into `uid`.
 * Validates that `uid` is still the active account, merges only data owned
 * by `uid` or unstamped-confirmed data (quarantine bound to `uid` plus
 * unstamped active stores), refuses to touch another account's owned active
 * data, stamps ownership only after validation, then syncs.
 */
export async function adoptLocalAiDataForUser(
  uid: string,
  deps?: AiCloudSyncDeps,
): Promise<AiCloudSyncResult | null> {
  if (!uid || uid === "guest") return null;

  const authGen = authService.getAuthGeneration?.() ?? 0;
  await assertAiSyncOwner(uid, authGen);

  const [activeMemories, activeSessions, memOwner, chatOwner, quarantined] =
    await Promise.all([
      getAiMemories(),
      getAiChatSessions(),
      AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY),
      AsyncStorage.getItem(AI_CHAT_OWNER_KEY),
      getQuarantinedAiData(uid),
    ]);

  const memOwnedByOther = Boolean(memOwner && memOwner !== uid);
  const chatOwnedByOther = Boolean(chatOwner && chatOwner !== uid);
  if (
    (memOwnedByOther && quarantined.memories.length > 0) ||
    (chatOwnedByOther && quarantined.sessions.length > 0)
  ) {
    throw new Error(
      "Local AI data belongs to a different account. Sign in to that account to adopt or clear it; nothing was merged.",
    );
  }

  const [memTombstones, chatTombstones] = await Promise.all([
    loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
    loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
  ]);
  const isTombstoned = (
    tombs: LocalTombstoneMap,
    id: string,
    updatedAt?: string,
  ) => {
    const tomb = tombs[id];
    return Boolean(
      tomb && tomb.ownerUid === uid && tomb.deletedAtMs >= toEpochMs(updatedAt),
    );
  };

  const memById = new Map<string, AiMemoryItem>();
  const eligibleActiveMemories = memOwnedByOther ? [] : activeMemories;
  for (const m of [...quarantined.memories, ...eligibleActiveMemories]) {
    if (m?.id && !isTombstoned(memTombstones, m.id, m.updatedAt || m.createdAt)) {
      memById.set(m.id, m);
    }
  }
  const chatById = new Map<string, AiChatSession>();
  const eligibleActiveSessions = chatOwnedByOther ? [] : activeSessions;
  for (const session of [...quarantined.sessions, ...eligibleActiveSessions]) {
    if (
      session?.id &&
      session.messages?.length > 0 &&
      !isTombstoned(chatTombstones, session.id, session.updatedAt || session.createdAt)
    ) {
      chatById.set(session.id, session);
    }
  }

  // Re-validate immediately before stamping ownership on either store.
  await assertAiSyncOwner(uid, authGen);
  if (!memOwnedByOther) {
    await replaceLocalAiMemories(Array.from(memById.values()), uid);
  }
  await assertAiSyncOwner(uid, authGen);
  if (!chatOwnedByOther) {
    await replaceLocalAiChatSessions(Array.from(chatById.values()), uid);
  }

  // Clear only this account's quarantine, only after both stores are stamped.
  await withAiStorageLock(async () => {
    await writeQuarantineEnvelope(AI_LEGACY_MEMORIES_QUARANTINE_KEY, uid, []);
    await writeQuarantineEnvelope(AI_LEGACY_CHATS_QUARANTINE_KEY, uid, []);
  });

  return syncAiStateWithCloud({ expectedUserId: uid, authGen, deps });
}

async function writeSecretMemoryPlaceholder(params: {
  uid: string;
  authGen: number;
  item: AiMemoryItem;
  writeDoc: NonNullable<AiCloudSyncDeps["writeDoc"]>;
}): Promise<void> {
  const { uid, authGen, item, writeDoc } = params;
  const now = Date.now();
  await assertAiSyncOwner(uid, authGen);
  await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
    id: item.id,
    content: SECRET_REDACTION_PLACEHOLDER,
    category: sanitizeMemoryCategory(item.category),
    source: item.source === "user" ? "user" : "ai",
    createdAt: item.createdAt,
    updatedAt: new Date(now).toISOString(),
    updatedAtMs: now,
    deleted: false,
    secretRedacted: true,
  });
  await assertAiSyncOwner(uid, authGen);
}

export async function pushAiMemoryToCloud(
  item: AiMemoryItem,
  deps?: AiCloudSyncDeps,
): Promise<DirectAiUploadStatus> {
  if (!isSafeMemoryContent(item.content)) return "local-only";
  const memOwner = await AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null);
  const ready = await requireDirectUploadReady(memOwner);
  if (!ready) return "local-only";
  const { uid, authGen } = ready;

  // A durable delete for this id wins over a stale direct upload.
  const tombs = await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY);
  const tomb = tombs[item.id];
  const itemMs = toEpochMs(item.updatedAt || item.createdAt);
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  if (tomb && tomb.ownerUid === uid && tomb.deletedAtMs >= itemMs) {
    await assertAiSyncOwner(uid, authGen);
    await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
      id: item.id,
      deleted: true,
      updatedAt: new Date(tomb.deletedAtMs).toISOString(),
      updatedAtMs: tomb.deletedAtMs,
    });
    await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, item.id, tomb.deletedAtMs);
    await clearPendingAiUploadRetry("memory", item.id, {
      ownerUid: uid,
      payloadUpdatedAtMs: itemMs,
    });
    return "deleted";
  }
  if (tomb && tomb.ownerUid === uid && itemMs > tomb.deletedAtMs) {
    await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, item.id, tomb.deletedAtMs);
  }

  // Secret redaction FAILS CLOSED: if DB is not ready or query fails, throws and uploads ZERO docs.
  const secretCtx = await (deps?.getSecretContext ?? loadSecretWalletRedactionContext)();
  if (filterSecretMemoriesForCloud([item], secretCtx).length === 0) {
    // Newly-secret memory: replace any old cloud copy with a placeholder
    // instead of silently leaving the secret text in Firestore.
    await writeSecretMemoryPlaceholder({ uid, authGen, item, writeDoc });
    await clearPendingAiUploadRetry("memory", item.id, {
      ownerUid: uid,
      payloadUpdatedAtMs: itemMs,
    });
    return "secret-cleaned";
  }

  await assertAiSyncOwner(uid, authGen);
  await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, sanitizeMemoryForCloud(item));
  // Delete that landed during the upload wins: re-tombstone the cloud copy.
  const liveTombs = await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY);
  const liveTomb = liveTombs[item.id];
  if (liveTomb && liveTomb.ownerUid === uid && liveTomb.deletedAtMs >= itemMs) {
    await assertAiSyncOwner(uid, authGen);
    await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
      id: item.id,
      deleted: true,
      updatedAt: new Date(liveTomb.deletedAtMs).toISOString(),
      updatedAtMs: liveTomb.deletedAtMs,
    });
    await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, item.id, liveTomb.deletedAtMs);
    return "deleted";
  }
  await clearPendingAiUploadRetry("memory", item.id, {
    ownerUid: uid,
    payloadUpdatedAtMs: itemMs,
  });
  return "uploaded";
}

export async function pushAiMemoriesBatchToCloud(
  items: AiMemoryItem[],
  deps?: AiCloudSyncDeps,
): Promise<DirectAiUploadStatus> {
  if (items.length === 0) return "local-only";
  const memOwner = await AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null);
  const ready = await requireDirectUploadReady(memOwner);
  if (!ready) return "local-only";
  const { uid, authGen } = ready;

  // Secret redaction FAILS CLOSED.
  const secretCtx = await (deps?.getSecretContext ?? loadSecretWalletRedactionContext)();
  const safeItems = items.filter((item) => isSafeMemoryContent(item.content));
  const cloudSafe = filterSecretMemoriesForCloud(safeItems, secretCtx);
  const cloudSafeIds = new Set(cloudSafe.map((item) => item.id));
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;

  for (const item of safeItems) {
    const itemMs = toEpochMs(item.updatedAt || item.createdAt);
    // Durable delete wins over a batch upload.
    const tombs = await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY);
    const tomb = tombs[item.id];
    if (tomb && tomb.ownerUid === uid && tomb.deletedAtMs >= itemMs) {
      await assertAiSyncOwner(uid, authGen);
      await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
        id: item.id,
        deleted: true,
        updatedAt: new Date(tomb.deletedAtMs).toISOString(),
        updatedAtMs: tomb.deletedAtMs,
      });
      await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, item.id, tomb.deletedAtMs);
      await clearPendingAiUploadRetry("memory", item.id, {
        ownerUid: uid,
        payloadUpdatedAtMs: itemMs,
      });
      continue;
    }
    if (!cloudSafeIds.has(item.id)) {
      await writeSecretMemoryPlaceholder({ uid, authGen, item, writeDoc });
    } else {
      await assertAiSyncOwner(uid, authGen);
      await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, sanitizeMemoryForCloud(item));
    }
    // Delete that landed while the write was in flight wins.
    const liveTombs = await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY);
    const liveTomb = liveTombs[item.id];
    if (liveTomb && liveTomb.ownerUid === uid && liveTomb.deletedAtMs >= itemMs) {
      await assertAiSyncOwner(uid, authGen);
      await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
        id: item.id,
        deleted: true,
        updatedAt: new Date(liveTomb.deletedAtMs).toISOString(),
        updatedAtMs: liveTomb.deletedAtMs,
      });
      await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, item.id, liveTomb.deletedAtMs);
      continue;
    }
    await clearPendingAiUploadRetry("memory", item.id, {
      ownerUid: uid,
      payloadUpdatedAtMs: itemMs,
    });
  }
  return "uploaded";
}

export interface AiCloudDeleteResult {
  /** Durable local tombstone was recorded (or none was needed). Local
   * deletion may proceed only when this is true. */
  tombstoneRecorded: boolean;
  cloudDeleted: boolean;
  ownerUid: string | null;
  error?: string;
}

async function resolveDeleteOwnerUid(
  ownerKey: string,
): Promise<string | null> {
  const storeOwner = await AsyncStorage.getItem(ownerKey).catch(() => null);
  if (storeOwner && storeOwner !== "guest") return storeOwner;
  if (storeOwner === "guest") return null;
  // Unstamped store deleted explicitly while signed in: bind the tombstone
  // to the active account so its cloud copy (if any) cannot resurrect the
  // item on the next sync/login. Guest deletes stay local-only.
  try {
    const user = await authService.getCurrentAuthenticatedUser?.();
    if (user && !user.isGuest && user.uid && user.uid !== "guest") {
      return user.uid;
    }
  } catch {}
  return null;
}

export async function deleteAiMemoryFromCloud(
  id: string,
  deps?: AiCloudSyncDeps,
): Promise<AiCloudDeleteResult> {
  if (!id) return { tombstoneRecorded: true, cloudDeleted: true, ownerUid: null };
  const ownerUid = await resolveDeleteOwnerUid(AI_MEMORIES_OWNER_KEY);
  if (!ownerUid) {
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid: null };
  }

  const now = Date.now();
  // Tombstone FIRST, durably. If this throws, the caller must keep the
  // local item: deleting locally without a tombstone resurrects from cloud.
  await recordLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id, ownerUid, now);

  const readiness = await assessCloudSyncReadiness();
  if (!readiness.ready || readiness.uid !== ownerUid) {
    return {
      tombstoneRecorded: true,
      cloudDeleted: false,
      ownerUid,
      error: readiness.ready ? "different account active" : readiness.reason,
    };
  }

  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  try {
    await assertAiSyncOwner(readiness.uid, readiness.authGen);
    await writeDoc(readiness.uid, AI_MEMORIES_COLLECTION, id, {
      id,
      deleted: true,
      updatedAt: new Date(now).toISOString(),
      updatedAtMs: now,
    });
    await assertAiSyncOwner(readiness.uid, readiness.authGen);
    await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id, now);
    await clearPendingAiUploadRetry("memory", id, { ownerUid });
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid };
  } catch (err: any) {
    // Keep the tombstone; surface honestly instead of swallowing.
    const detail = err?.message || String(err);
    notifyAiCloudSyncError(
      `AI memory cloud delete failed (${detail}). The delete is saved on this device and will retry on the next sync.`,
    );
    return { tombstoneRecorded: true, cloudDeleted: false, ownerUid, error: detail };
  }
}

export async function clearAllAiMemoriesInCloud(
  existingIds: string[],
  deps?: AiCloudSyncDeps,
): Promise<AiCloudDeleteResult> {
  const ownerUid = await resolveDeleteOwnerUid(AI_MEMORIES_OWNER_KEY);
  if (!ownerUid) {
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid: null };
  }

  const now = Date.now();
  const ids = new Set(existingIds);
  // All tombstones durably recorded before any local/cloud deletion. A
  // storage failure throws here so the caller keeps the local memories.
  for (const id of ids) {
    await recordLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id, ownerUid, now);
  }

  const readiness = await assessCloudSyncReadiness();
  if (!readiness.ready || readiness.uid !== ownerUid) {
    return {
      tombstoneRecorded: true,
      cloudDeleted: false,
      ownerUid,
      error: readiness.ready ? "different account active" : readiness.reason,
    };
  }

  const readCollection = deps?.readCollection ?? defaultReadCollection;
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  let firstError: string | undefined;
  try {
    const remoteRows = await readCollection(readiness.uid, AI_MEMORIES_COLLECTION);
    for (const r of remoteRows) {
      if (r?.id && !ids.has(r.id)) {
        ids.add(r.id);
        await recordLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, r.id, ownerUid, now);
      }
    }
  } catch (err: any) {
    firstError = err?.message || String(err);
  }
  const iso = new Date(now).toISOString();
  for (const id of ids) {
    try {
      await assertAiSyncOwner(readiness.uid, readiness.authGen);
      await writeDoc(readiness.uid, AI_MEMORIES_COLLECTION, id, {
        id,
        deleted: true,
        updatedAt: iso,
        updatedAtMs: now,
      });
      await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, id, now);
      await clearPendingAiUploadRetry("memory", id, { ownerUid });
    } catch (err: any) {
      firstError = firstError || err?.message || String(err);
    }
  }
  if (firstError) {
    notifyAiCloudSyncError(
      `AI memory cloud clear incomplete (${firstError}). Deletes are saved on this device and will retry on the next sync.`,
    );
  }
  return {
    tombstoneRecorded: true,
    cloudDeleted: !firstError,
    ownerUid,
    ...(firstError ? { error: firstError } : {}),
  };
}

function collectCloudChunkDocIdsForSession(
  sessionId: string,
  remoteRows: Array<Record<string, any>>,
  knownChunkCount = 0,
): Array<{ docId: string; chunkIndex: number }> {
  const byId = new Map<string, number>();
  const prefix = `${sessionId}__chunk_`;
  for (const row of remoteRows) {
    if (!row || typeof row.id !== "string") continue;
    if (
      (row.isChunk === true && row.parentSessionId === sessionId) ||
      row.id.startsWith(prefix)
    ) {
      const parsedIndex =
        typeof row.chunkIndex === "number"
          ? row.chunkIndex
          : Number.parseInt(row.id.slice(prefix.length), 10) || 0;
      byId.set(row.id, parsedIndex);
    } else if (row.id === sessionId && typeof row.chunkCount === "number" && row.chunkCount > 0) {
      for (let i = 0; i < row.chunkCount; i += 1) {
        const cid = `${prefix}${i}`;
        if (!byId.has(cid)) byId.set(cid, i);
      }
    }
  }
  for (let i = 0; i < knownChunkCount; i += 1) {
    const cid = `${prefix}${i}`;
    if (!byId.has(cid)) byId.set(cid, i);
  }
  return Array.from(byId.entries()).map(([docId, chunkIndex]) => ({ docId, chunkIndex }));
}

async function tombstoneSessionAndChunksInCloud(params: {
  uid: string;
  authGen: number;
  sessionId: string;
  deletedAtMs: number;
  remoteRows: Array<Record<string, any>>;
  knownChunkCount?: number;
  writeDoc: (
    uid: string,
    collectionName: string,
    docId: string,
    data: Record<string, any>,
  ) => Promise<void>;
}): Promise<void> {
  const { uid, authGen, sessionId, deletedAtMs, remoteRows, knownChunkCount = 0, writeDoc } = params;
  const iso = new Date(deletedAtMs).toISOString();
  const chunkDocs = collectCloudChunkDocIdsForSession(sessionId, remoteRows, knownChunkCount);

  // Parent tombstone FIRST: if the process dies or a chunk write fails
  // partway, another device sees a deleted parent and can never reassemble
  // a partial conversation from the surviving chunks.
  await assertAiSyncOwner(uid, authGen);
  await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, sessionId, {
    id: sessionId,
    messages: [],
    chunkCount: 0,
    deleted: true,
    updatedAt: iso,
    updatedAtMs: deletedAtMs,
  });

  for (const ch of chunkDocs) {
    await assertAiSyncOwner(uid, authGen);
    await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, ch.docId, {
      id: ch.docId,
      isChunk: true,
      parentSessionId: sessionId,
      chunkIndex: ch.chunkIndex,
      messages: [],
      deleted: true,
      updatedAt: iso,
      updatedAtMs: deletedAtMs,
    });
  }
}

export async function pushAiChatSessionToCloud(
  session: AiChatSession,
  deps?: AiCloudSyncDeps,
): Promise<DirectAiUploadStatus> {
  if (!session?.id || !session.messages?.length) return "local-only";
  const chatOwner = await AsyncStorage.getItem(AI_CHAT_OWNER_KEY).catch(() => null);
  const ready = await requireDirectUploadReady(chatOwner);
  if (!ready) return "local-only";
  const { uid, authGen } = ready;
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  const readCollection = deps?.readCollection ?? defaultReadCollection;
  const sessionMs = toEpochMs(session.updatedAt || session.createdAt);

  // A durable delete wins over a stale direct upload.
  const tombs = await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY);
  const tomb = tombs[session.id];
  if (tomb && tomb.ownerUid === uid && tomb.deletedAtMs >= sessionMs) {
    const remoteRows = await readCollection(uid, AI_CHAT_SESSIONS_COLLECTION).catch(
      () => [] as Array<Record<string, any>>,
    );
    await tombstoneSessionAndChunksInCloud({
      uid,
      authGen,
      sessionId: session.id,
      deletedAtMs: tomb.deletedAtMs,
      remoteRows,
      knownChunkCount: tomb.chunkCount ?? 0,
      writeDoc,
    });
    await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, session.id, tomb.deletedAtMs);
    await clearPendingAiUploadRetry("chat", session.id, {
      ownerUid: uid,
      payloadUpdatedAtMs: sessionMs,
    });
    return "deleted";
  }
  if (tomb && tomb.ownerUid === uid && sessionMs > tomb.deletedAtMs) {
    await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, session.id, tomb.deletedAtMs);
  }

  // Secret redaction FAILS CLOSED: if DB is not ready or query fails, throws and uploads ZERO docs.
  const secretCtx = await (deps?.getSecretContext ?? loadSecretWalletRedactionContext)();
  const sanitized = sanitizeSessionForCloud(session, secretCtx);
  const docsToWrite = buildSessionCloudDocs(
    sanitized,
    deps?.maxDocBytes ?? MAX_CLOUD_DOC_BYTES,
  );
  const newChunkCount = docsToWrite.length > 1 ? docsToWrite.length - 1 : 0;
  const hasSecretTerms =
    secretCtx.secretWalletIds.size > 0 ||
    secretCtx.secretWalletNames.length > 0 ||
    secretCtx.secretSnippets.length > 0 ||
    (secretCtx.secretAmounts?.length || 0) > 0;

  // When secret content is in play, old cloud chunks from a larger or
  // pre-secret version must be cleaned too, not just overwritten in part.
  // In production Firestore, query ONLY chunks for this session instead of
  // downloading the entire ai_chat_sessions collection on every message save.
  let remoteRows: Array<Record<string, any>> = [];
  if (hasSecretTerms) {
    remoteRows = deps?.readCollection
      ? await deps.readCollection(uid, AI_CHAT_SESSIONS_COLLECTION)
      : await defaultReadSessionChunks(uid, session.id);
  }

  for (const entry of docsToWrite) {
    await assertAiSyncOwner(uid, authGen);
    await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, entry.docId, entry.data);
  }

  if (hasSecretTerms) {
    const staleChunks = collectCloudChunkDocIdsForSession(
      session.id,
      remoteRows,
    ).filter((ch) => ch.chunkIndex >= newChunkCount);
    for (const ch of staleChunks) {
      await assertAiSyncOwner(uid, authGen);
      await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, ch.docId, {
        id: ch.docId,
        isChunk: true,
        parentSessionId: session.id,
        chunkIndex: ch.chunkIndex,
        messages: [],
        deleted: true,
        updatedAt: sanitized.updatedAt,
        updatedAtMs: sanitized.updatedAtMs,
      });
    }
  }

  // Delete that landed during the upload wins.
  const liveTombs = await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY);
  const liveTomb = liveTombs[session.id];
  if (liveTomb && liveTomb.ownerUid === uid && liveTomb.deletedAtMs >= sessionMs) {
    const rowsForDelete = hasSecretTerms
      ? remoteRows
      : await readCollection(uid, AI_CHAT_SESSIONS_COLLECTION).catch(
          () => [] as Array<Record<string, any>>,
        );
    await tombstoneSessionAndChunksInCloud({
      uid,
      authGen,
      sessionId: session.id,
      deletedAtMs: liveTomb.deletedAtMs,
      remoteRows: rowsForDelete,
      knownChunkCount: Math.max(liveTomb.chunkCount ?? 0, newChunkCount),
      writeDoc,
    });
    await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, session.id, liveTomb.deletedAtMs);
    return "deleted";
  }

  await clearPendingAiUploadRetry("chat", session.id, {
    ownerUid: uid,
    payloadUpdatedAtMs: sessionMs,
  });
  return "uploaded";
}

export async function deleteAiChatSessionFromCloud(
  sessionId: string,
  deps?: AiCloudSyncDeps,
): Promise<AiCloudDeleteResult> {
  if (!sessionId) {
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid: null };
  }
  const ownerUid = await resolveDeleteOwnerUid(AI_CHAT_OWNER_KEY);
  if (!ownerUid) {
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid: null };
  }

  const now = Date.now();
  // Tombstone FIRST, durably, before the caller deletes anything locally.
  await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, sessionId, ownerUid, now);

  const readiness = await assessCloudSyncReadiness();
  if (!readiness.ready || readiness.uid !== ownerUid) {
    return {
      tombstoneRecorded: true,
      cloudDeleted: false,
      ownerUid,
      error: readiness.ready ? "different account active" : readiness.reason,
    };
  }

  const readCollection = deps?.readCollection ?? defaultReadCollection;
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  try {
    const remoteRows = await readCollection(readiness.uid, AI_CHAT_SESSIONS_COLLECTION);
    await tombstoneSessionAndChunksInCloud({
      uid: readiness.uid,
      authGen: readiness.authGen,
      sessionId,
      deletedAtMs: now,
      remoteRows,
      writeDoc,
    });
    await assertAiSyncOwner(readiness.uid, readiness.authGen);
    await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, sessionId, now);
    await clearPendingAiUploadRetry("chat", sessionId, { ownerUid });
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid };
  } catch (err: any) {
    const detail = err?.message || String(err);
    notifyAiCloudSyncError(
      `AI conversation cloud delete failed (${detail}). The delete is saved on this device and will retry on the next sync.`,
    );
    return { tombstoneRecorded: true, cloudDeleted: false, ownerUid, error: detail };
  }
}

export async function clearAllAiChatSessionsInCloud(
  existingIds: string[],
  deps?: AiCloudSyncDeps,
): Promise<AiCloudDeleteResult> {
  const ownerUid = await resolveDeleteOwnerUid(AI_CHAT_OWNER_KEY);
  if (!ownerUid) {
    return { tombstoneRecorded: true, cloudDeleted: true, ownerUid: null };
  }

  const now = Date.now();
  const ids = new Set(existingIds);
  for (const id of ids) {
    await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, id, ownerUid, now);
  }

  const readiness = await assessCloudSyncReadiness();
  if (!readiness.ready || readiness.uid !== ownerUid) {
    return {
      tombstoneRecorded: true,
      cloudDeleted: false,
      ownerUid,
      error: readiness.ready ? "different account active" : readiness.reason,
    };
  }

  const readCollection = deps?.readCollection ?? defaultReadCollection;
  const writeDoc = deps?.writeDoc ?? defaultWriteDoc;
  let remoteRows: Array<Record<string, any>> = [];
  let firstError: string | undefined;
  try {
    remoteRows = await readCollection(readiness.uid, AI_CHAT_SESSIONS_COLLECTION);
    for (const r of remoteRows) {
      if (r?.id && !r.isChunk && !ids.has(r.id)) {
        ids.add(r.id);
        await recordLocalTombstone(AI_CHAT_TOMBSTONES_KEY, r.id, ownerUid, now);
      }
    }
  } catch (err: any) {
    firstError = err?.message || String(err);
  }
  for (const id of ids) {
    try {
      await tombstoneSessionAndChunksInCloud({
        uid: readiness.uid,
        authGen: readiness.authGen,
        sessionId: id,
        deletedAtMs: now,
        remoteRows,
        writeDoc,
      });
      await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, id, now);
      await clearPendingAiUploadRetry("chat", id, { ownerUid });
    } catch (err: any) {
      firstError = firstError || err?.message || String(err);
    }
  }
  if (firstError) {
    notifyAiCloudSyncError(
      `AI conversation cloud clear incomplete (${firstError}). Deletes are saved on this device and will retry on the next sync.`,
    );
  }
  return {
    tombstoneRecorded: true,
    cloudDeleted: !firstError,
    ownerUid,
    ...(firstError ? { error: firstError } : {}),
  };
}

export async function retryPendingAiUploads(deps?: AiCloudSyncDeps): Promise<{
  succeeded: number;
  failed: number;
  errors: string[];
}> {
  const pending = await getPendingAiUploadRetries();
  if (pending.length === 0) return { succeeded: 0, failed: 0, errors: [] };

  const readiness = await assessCloudSyncReadiness();
  const currentUid = readiness.uid;
  const [sessions, memories, memOwner, chatOwner] = await Promise.all([
    getAiChatSessions().catch(() => [] as AiChatSession[]),
    getAiMemories().catch(() => [] as AiMemoryItem[]),
    AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null),
    AsyncStorage.getItem(AI_CHAT_OWNER_KEY).catch(() => null),
  ]);
  const sessById = new Map(sessions.map((session) => [session.id, session]));
  const memById = new Map(memories.map((m) => [m.id, m]));

  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const item of pending) {
    // Owner-bound: another account's preserved queue is neither run, counted
    // as success, nor cleared here. Legacy unbound entries run only when the
    // local store is owned by the current account.
    const storeOwner = item.kind === "memory" ? memOwner : chatOwner;
    const itemOwner = item.ownerUid || (storeOwner === currentUid ? currentUid : null);
    if (!currentUid || !itemOwner || itemOwner !== currentUid) {
      continue;
    }
    try {
      if (item.kind === "secret_cleanup") {
        const res = await syncAiStateWithCloud({
          expectedUserId: currentUid,
          deps,
        });
        if (!res) {
          throw new Error("AI cloud sync unavailable");
        }
        if (res.errors.length > 0) {
          throw new Error(res.errors[0]);
        }
        await clearPendingAiUploadRetry("secret_cleanup", item.id, {
          ownerUid: currentUid,
        });
        succeeded += 1;
        continue;
      }

      if (item.kind === "chat") {
        let sess = sessById.get(item.id);
        const payload = item.payload as AiChatSession | undefined;
        if (
          payload &&
          (!sess ||
            toEpochMs(payload.updatedAt) > toEpochMs(sess.updatedAt))
        ) {
          // Restore the preserved unsynced copy (e.g. after sign-out wipe)
          // for the same owner before uploading it.
          const tombs = await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY);
          const tomb = tombs[item.id];
          if (
            tomb &&
            tomb.ownerUid === currentUid &&
            tomb.deletedAtMs >= toEpochMs(payload.updatedAt)
          ) {
            await clearPendingAiUploadRetry("chat", item.id, {
              ownerUid: currentUid,
            });
            succeeded += 1;
            continue;
          }
          sess = payload;
          const merged = [
            payload,
            ...sessions.filter((session) => session.id !== payload.id),
          ];
          await replaceLocalAiChatSessions(merged, currentUid);
          sessById.set(payload.id, payload);
        }
        if (!sess) {
          await clearPendingAiUploadRetry("chat", item.id, {
            ownerUid: currentUid,
          });
          continue;
        }
        const status = await pushAiChatSessionToCloud(sess, deps);
        if (status === "local-only") {
          throw new Error("AI conversation is not owned by the active account");
        }
        succeeded += 1;
      } else {
        let mem = memById.get(item.id);
        const payload = item.payload as AiMemoryItem | undefined;
        if (
          payload &&
          (!mem || toEpochMs(payload.updatedAt) > toEpochMs(mem.updatedAt))
        ) {
          const tombs = await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY);
          const tomb = tombs[item.id];
          if (
            tomb &&
            tomb.ownerUid === currentUid &&
            tomb.deletedAtMs >= toEpochMs(payload.updatedAt)
          ) {
            await clearPendingAiUploadRetry("memory", item.id, {
              ownerUid: currentUid,
            });
            succeeded += 1;
            continue;
          }
          mem = payload;
          const merged = [
            payload,
            ...memories.filter((m) => m.id !== payload.id),
          ];
          await replaceLocalAiMemories(merged, currentUid);
          memById.set(payload.id, payload);
        }
        if (!mem) {
          await clearPendingAiUploadRetry("memory", item.id, {
            ownerUid: currentUid,
          });
          continue;
        }
        const status = await pushAiMemoryToCloud(mem, deps);
        if (status === "local-only") {
          throw new Error("AI memory is not owned by the active account");
        }
        succeeded += 1;
      }
    } catch (err: any) {
      failed += 1;
      const detail = err?.message || String(err);
      errors.push(`${item.kind}:${item.id}: ${detail}`);
      // Refresh the queued error while preserving owner + payload.
      await recordPendingAiUploadRetry(item.kind, item.id, detail, {
        ownerUid: currentUid,
        payload: item.payload,
      }).catch(() => {});
    }
  }
  return { succeeded, failed, errors };
}

let inFlightAiSync: Promise<AiCloudSyncResult | null> | null = null;
const lastAiCloudSyncByUid = new Map<string, { at: number; result: AiCloudSyncResult }>();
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
  /** Optional cooldown for opportunistic screen-open syncs (manual/full sync
   * and secret-wallet cleanup omit this so they always run fresh). */
  minIntervalMs?: number;
  /** Wait for any in-flight sync (which may hold a pre-secret snapshot) and
   * run a fresh pass instead of coalescing onto the stale in-flight promise. */
  forceFresh?: boolean;
}): Promise<AiCloudSyncResult | null> {
  if (!options?.deps && inFlightAiSync) {
    if (!options?.forceFresh) {
      return inFlightAiSync;
    }
    await inFlightAiSync.catch(() => null);
  }

  const run = (async (): Promise<AiCloudSyncResult | null> => {
    const ready = await getCloudSyncUserIdIfReady();
    if (!ready) return null;

    const uid = options?.expectedUserId ?? ready.uid;
    const authGen = options?.authGen ?? ready.authGen;
    if (
      !options?.deps &&
      !options?.forceFresh &&
      options?.minIntervalMs &&
      options.minIntervalMs > 0
    ) {
      const recent = lastAiCloudSyncByUid.get(uid);
      if (recent && Date.now() - recent.at < options.minIntervalMs) {
        // Never skip when offline delete tombstones or queued retries are waiting.
        const [memTombs, chatTombs, pendingRetries] = await Promise.all([
          loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY).catch(() => ({} as LocalTombstoneMap)),
          loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY).catch(() => ({} as LocalTombstoneMap)),
          getPendingAiUploadRetries().catch(() => [] as PendingAiUploadRetry[]),
        ]);
        const hasPendingForUid =
          Object.values(memTombs).some((t) => t?.ownerUid === uid) ||
          Object.values(chatTombs).some((t) => t?.ownerUid === uid) ||
          pendingRetries.some((r) => !r.ownerUid || r.ownerUid === uid);
        if (!hasPendingForUid) {
          return recent.result;
        }
      }
    }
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
    ] = await Promise.all([
      getAiMemories().catch(() => [] as AiMemoryItem[]),
      getAiChatSessions().catch(() => [] as AiChatSession[]),
      AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null),
      AsyncStorage.getItem(AI_CHAT_OWNER_KEY).catch(() => null),
      loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
      loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
    ]);

    const errors: string[] = [];

    // Secret redaction FAILS CLOSED: if DB is not ready or query fails, abort ALL
    // chat/memory uploads for this cycle so secret content can NEVER leak to cloud!
    let secretCtx: SecretWalletRedactionContext | null = null;
    try {
      secretCtx = await getSecretContext();
    } catch (secretErr: any) {
      errors.push(
        `AI cloud upload skipped (secret wallet redaction check failed closed): ${secretErr?.message || String(secretErr)}`,
      );
    }

    // Filter tombstones strictly to this account so foreign tombstones never touch uid's cloud
    const filterTombstonesForUid = (all: LocalTombstoneMap): LocalTombstoneMap => {
      const scoped: LocalTombstoneMap = {};
      for (const [id, entry] of Object.entries(all)) {
        if (entry?.ownerUid === uid) scoped[id] = entry;
      }
      return scoped;
    };
    let changed = false;
    let finalMemoriesCount = localMemories.length;
    let finalSessionsCount = localSessions.length;
    const memTombstones = filterTombstonesForUid(memTombstonesAll);
    const chatTombstones = filterTombstonesForUid(chatTombstonesAll);

    // A delete can land after merge/replace but before upload. Pruning by
    // live tombstones after replace (and again after upload) ensures that
    // delete is never resurrected locally by this sync cycle.
    const pruneTombstonedLocalMemories = async (): Promise<void> => {
      const owner = await AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY).catch(() => null);
      if (owner !== uid) return;
      const tombs = filterTombstonesForUid(
        await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
      );
      if (Object.keys(tombs).length === 0) return;
      const current = await getAiMemories();
      const kept = current.filter((m) => {
        const tomb = tombs[m.id];
        return !(tomb && tomb.deletedAtMs >= toEpochMs(m.updatedAt || m.createdAt));
      });
      if (kept.length !== current.length) {
        await assertAiSyncOwner(uid, authGen);
        await replaceLocalAiMemories(kept, uid);
        finalMemoriesCount = kept.length;
        changed = true;
      }
    };
    const pruneTombstonedLocalChats = async (): Promise<void> => {
      const owner = await AsyncStorage.getItem(AI_CHAT_OWNER_KEY).catch(() => null);
      if (owner !== uid) return;
      const tombs = filterTombstonesForUid(
        await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
      );
      if (Object.keys(tombs).length === 0) return;
      const current = await getAiChatSessions();
      const kept = current.filter((session) => {
        const tomb = tombs[session.id];
        return !(
          tomb &&
          tomb.deletedAtMs >= toEpochMs(session.updatedAt || session.createdAt)
        );
      });
      if (kept.length !== current.length) {
        await assertAiSyncOwner(uid, authGen);
        await replaceLocalAiChatSessions(kept, uid);
        finalSessionsCount = kept.length;
        changed = true;
      }
    };

    // Unstamped legacy (owner === null) or foreign/guest local AI data NEVER uploads to uid!
    const localMemoriesEligible =
      localMemories.length === 0 || memOwner === uid ? localMemories : [];
    const localSessionsEligible =
      localSessions.length === 0 || chatOwner === uid ? localSessions : [];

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

    if (remoteMemoriesRaw !== null) {
      // Re-read tombstones right before merge/write so a delete that happened concurrently
      // while cloud download was in-flight is NEVER overwritten or resurrected!
      const liveMemTombstones = filterTombstonesForUid(
        await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
      );
      const effectiveMemTombstones = { ...memTombstones, ...liveMemTombstones };

      const remoteMemories = remoteMemoriesRaw as CloudAiMemoryDoc[];
      const mergeResult = mergeAiMemories(
        localMemoriesEligible,
        remoteMemories,
        effectiveMemTombstones,
      );
      // Second live-tombstone pass immediately before replacing local data:
      // a delete recorded during merge must not be overwritten by replace.
      const latestMemTombs = filterTombstonesForUid(
        await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
      );
      const isMemTombstoned = (m: AiMemoryItem) => {
        const tomb = latestMemTombs[m.id];
        return Boolean(
          tomb && tomb.deletedAtMs >= toEpochMs(m.updatedAt || m.createdAt),
        );
      };
      const merged = mergeResult.merged.filter((m) => !isMemTombstoned(m));
      const toUpload = mergeResult.toUpload.filter((m) => !isMemTombstoned(m));
      const toDeleteInCloud = [...mergeResult.toDeleteInCloud];
      for (const m of mergeResult.merged) {
        if (
          isMemTombstoned(m) &&
          !toDeleteInCloud.some((del) => del.id === m.id)
        ) {
          toDeleteInCloud.push({
            id: m.id,
            deletedAtMs: latestMemTombs[m.id].deletedAtMs,
          });
        }
      }
      const staleTombstoneIds = mergeResult.staleTombstoneIds;

      await assertAiSyncOwner(uid, authGen);
      if (localMemories.length > 0 && !memOwner) {
        if (merged.length === 0) {
          // Cloud is empty: keep unstamped legacy memories local-only without stamping or uploading.
          finalMemoriesCount = localMemories.length;
        } else {
          // Cloud is non-empty: preserve unstamped local memories in quarantine before loading uid's cloud!
          await saveQuarantinedMemories(localMemories, uid);
          await replaceLocalAiMemories(merged, uid);
          finalMemoriesCount = merged.length;
          changed = true;
        }
      } else if (localMemories.length > 0 && memOwner !== uid && merged.length === 0) {
        finalMemoriesCount = localMemories.length;
      } else {
        await replaceLocalAiMemories(merged, uid);
        finalMemoriesCount = merged.length;
        changed = true;
      }

      await pruneTombstonedLocalMemories();

      for (const staleId of staleTombstoneIds) {
        await clearLocalTombstone(
          AI_MEMORY_TOMBSTONES_KEY,
          staleId,
          effectiveMemTombstones[staleId]?.deletedAtMs,
        );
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
          await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, del.id, del.deletedAtMs);
          await pruneTombstonedLocalMemories();
        } catch (err: any) {
          errors.push(`AI memory delete failed (${del.id}): ${err?.message || String(err)}`);
          if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
        }
      }

      // Only upload memories when secret redaction check succeeded (FAILS CLOSED!)
      const uploadedMemoryIds = new Set<string>();
      if (secretCtx !== null) {
        const cloudSafeUploads = filterSecretMemoriesForCloud(toUpload, secretCtx);
        for (const item of cloudSafeUploads) {
          try {
            // Re-check live tombstones right before upload so concurrent deletes win!
            const currentTombs = filterTombstonesForUid(
              await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
            );
            const tomb = currentTombs[item.id];
            const itemMs = toEpochMs(item.updatedAt || item.createdAt);
            if (tomb && tomb.deletedAtMs >= itemMs) {
              await assertAiSyncOwner(uid, authGen);
              await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
                id: item.id,
                deleted: true,
                updatedAt: new Date(tomb.deletedAtMs).toISOString(),
                updatedAtMs: tomb.deletedAtMs,
              });
              await clearLocalTombstone(AI_MEMORY_TOMBSTONES_KEY, item.id, tomb.deletedAtMs);
              await pruneTombstonedLocalMemories();
              continue;
            }

            await assertAiSyncOwner(uid, authGen);
            await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, sanitizeMemoryForCloud(item));
            uploadedMemoryIds.add(item.id);
            // Delete during upload wins over the copy we just wrote.
            const afterTombs = filterTombstonesForUid(
              await loadLocalTombstones(AI_MEMORY_TOMBSTONES_KEY),
            );
            const afterTomb = afterTombs[item.id];
            if (afterTomb && afterTomb.deletedAtMs >= itemMs) {
              await assertAiSyncOwner(uid, authGen);
              await writeDoc(uid, AI_MEMORIES_COLLECTION, item.id, {
                id: item.id,
                deleted: true,
                updatedAt: new Date(afterTomb.deletedAtMs).toISOString(),
                updatedAtMs: afterTomb.deletedAtMs,
              });
              await clearLocalTombstone(
                AI_MEMORY_TOMBSTONES_KEY,
                item.id,
                afterTomb.deletedAtMs,
              );
              await pruneTombstonedLocalMemories();
              continue;
            }
            await clearPendingAiUploadRetry("memory", item.id, {
              ownerUid: uid,
              payloadUpdatedAtMs: itemMs,
            });
          } catch (err: any) {
            errors.push(`AI memory upload failed (${item.id}): ${err?.message || String(err)}`);
            if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
          }
        }
      }
      // Newly-secret cleanup: old cloud copies that predate the wallet
      // becoming secret are replaced with placeholders, even when the local
      // copy was not newer than the cloud copy (so nothing was uploaded).
      if (secretCtx !== null) {
        for (const remote of remoteMemories) {
          if (
            !remote?.id ||
            remote.deleted ||
            remote.secretRedacted ||
            uploadedMemoryIds.has(remote.id) ||
            typeof remote.content !== "string" ||
            !containsSecretContent(remote.content, secretCtx)
          ) {
            continue;
          }
          try {
            const localItem =
              merged.find((m) => m.id === remote.id) ||
              localMemoriesEligible.find((m) => m.id === remote.id);
            const placeholderItem: AiMemoryItem = localItem || {
              id: remote.id,
              content: SECRET_REDACTION_PLACEHOLDER,
              category: sanitizeMemoryCategory(remote.category),
              source: remote.source === "user" ? "user" : "ai",
              createdAt: remote.createdAt || new Date().toISOString(),
              updatedAt: remote.updatedAt || new Date().toISOString(),
            };
            await writeSecretMemoryPlaceholder({
              uid,
              authGen,
              item: placeholderItem,
              writeDoc,
            });
          } catch (err: any) {
            errors.push(
              `AI memory secret cleanup failed (${remote.id}): ${err?.message || String(err)}`,
            );
            if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
            const localItem = localMemoriesEligible.find((m) => m.id === remote.id);
            if (localItem) {
              await recordPendingAiUploadRetry(
                "memory",
                remote.id,
                err?.message || String(err),
                { ownerUid: uid, payload: localItem },
              ).catch(() => {});
            }
          }
        }
      }
    }

    if (remoteSessionsRaw !== null) {
      // Re-read tombstones right before merge/write so a delete that happened concurrently
      // while cloud download was in-flight is NEVER overwritten or resurrected!
      const liveChatTombstones = filterTombstonesForUid(
        await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
      );
      const effectiveChatTombstones = { ...chatTombstones, ...liveChatTombstones };

      const remoteSessions = reassembleCloudSessions(remoteSessionsRaw);
      const chatMergeResult = mergeAiChatSessions(
        localSessionsEligible,
        remoteSessions,
        effectiveChatTombstones,
      );
      const latestChatTombs = filterTombstonesForUid(
        await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
      );
      const isChatTombstoned = (session: AiChatSession) => {
        const tomb = latestChatTombs[session.id];
        return Boolean(
          tomb &&
            tomb.deletedAtMs >= toEpochMs(session.updatedAt || session.createdAt),
        );
      };
      const merged = chatMergeResult.merged.filter(
        (session) => !isChatTombstoned(session),
      );
      const toUpload = chatMergeResult.toUpload.filter(
        (session) => !isChatTombstoned(session),
      );
      const toDeleteInCloud = [...chatMergeResult.toDeleteInCloud];
      for (const session of chatMergeResult.merged) {
        if (
          isChatTombstoned(session) &&
          !toDeleteInCloud.some((del) => del.id === session.id)
        ) {
          toDeleteInCloud.push({
            id: session.id,
            deletedAtMs: latestChatTombs[session.id].deletedAtMs,
          });
        }
      }
      const staleTombstoneIds = chatMergeResult.staleTombstoneIds;

      await assertAiSyncOwner(uid, authGen);
      if (localSessions.length > 0 && !chatOwner) {
        if (merged.length === 0) {
          // Cloud is empty: keep unstamped legacy chats local-only without stamping or uploading.
          finalSessionsCount = localSessions.length;
        } else {
          // Cloud is non-empty: preserve unstamped local chats in quarantine so they are NEVER silently lost!
          await saveQuarantinedChats(localSessions, uid);
          await replaceLocalAiChatSessions(merged, uid);
          finalSessionsCount = merged.length;
          changed = true;
        }
      } else if (localSessions.length > 0 && chatOwner !== uid && merged.length === 0) {
        finalSessionsCount = localSessions.length;
      } else {
        await replaceLocalAiChatSessions(merged, uid);
        finalSessionsCount = merged.length;
        changed = true;
      }

      await pruneTombstonedLocalChats();

      for (const staleId of staleTombstoneIds) {
        await clearLocalTombstone(
          AI_CHAT_TOMBSTONES_KEY,
          staleId,
          effectiveChatTombstones[staleId]?.deletedAtMs,
        );
      }

      for (const del of toDeleteInCloud) {
        try {
          await tombstoneSessionAndChunksInCloud({
            uid,
            authGen,
            sessionId: del.id,
            deletedAtMs: del.deletedAtMs,
            remoteRows: remoteSessionsRaw,
            knownChunkCount: effectiveChatTombstones[del.id]?.chunkCount ?? 0,
            writeDoc,
          });
          await assertAiSyncOwner(uid, authGen);
          await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, del.id, del.deletedAtMs);
          await pruneTombstonedLocalChats();
        } catch (err: any) {
          errors.push(`AI chat delete failed (${del.id}): ${err?.message || String(err)}`);
          if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
        }
      }

      // Only upload chats when secret redaction check succeeded (FAILS CLOSED!)
      const uploadedChatIds = new Set<string>();
      if (secretCtx !== null) {
        for (const sess of toUpload) {
          try {
            // Re-check live tombstones right before upload so concurrent deletes win!
            const currentTombs = filterTombstonesForUid(
              await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
            );
            const tomb = currentTombs[sess.id];
            const sessMs = toEpochMs(sess.updatedAt || sess.createdAt);
            if (tomb && tomb.deletedAtMs >= sessMs) {
              await tombstoneSessionAndChunksInCloud({
                uid,
                authGen,
                sessionId: sess.id,
                deletedAtMs: tomb.deletedAtMs,
                remoteRows: remoteSessionsRaw,
                writeDoc,
              });
              await clearLocalTombstone(AI_CHAT_TOMBSTONES_KEY, sess.id, tomb.deletedAtMs);
              await pruneTombstonedLocalChats();
              continue;
            }

            const sanitized = sanitizeSessionForCloud(sess, secretCtx);
            const docsToWrite = buildSessionCloudDocs(sanitized, maxDocBytes);
            const newChunkCount =
              docsToWrite.length > 1 ? docsToWrite.length - 1 : 0;

            for (const entry of docsToWrite) {
              await assertAiSyncOwner(uid, authGen);
              await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, entry.docId, entry.data);
            }

            // Clean up any stale cloud chunks from a previously larger version of this session
            const existingChunks = collectCloudChunkDocIdsForSession(
              sess.id,
              remoteSessionsRaw,
            );
            for (const ch of existingChunks) {
              if (ch.chunkIndex >= newChunkCount) {
                await assertAiSyncOwner(uid, authGen);
                await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, ch.docId, {
                  id: ch.docId,
                  isChunk: true,
                  parentSessionId: sess.id,
                  chunkIndex: ch.chunkIndex,
                  messages: [],
                  deleted: true,
                  updatedAt: sanitized.updatedAt,
                  updatedAtMs: sanitized.updatedAtMs,
                });
              }
            }

            uploadedChatIds.add(sess.id);
            // Delete during upload wins over the copy we just wrote.
            const afterTombs = filterTombstonesForUid(
              await loadLocalTombstones(AI_CHAT_TOMBSTONES_KEY),
            );
            const afterTomb = afterTombs[sess.id];
            if (afterTomb && afterTomb.deletedAtMs >= sessMs) {
              await tombstoneSessionAndChunksInCloud({
                uid,
                authGen,
                sessionId: sess.id,
                deletedAtMs: afterTomb.deletedAtMs,
                remoteRows: remoteSessionsRaw,
                knownChunkCount: Math.max(afterTomb.chunkCount ?? 0, newChunkCount),
                writeDoc,
              });
              await clearLocalTombstone(
                AI_CHAT_TOMBSTONES_KEY,
                sess.id,
                afterTomb.deletedAtMs,
              );
              await pruneTombstonedLocalChats();
              continue;
            }
            await clearPendingAiUploadRetry("chat", sess.id, {
              ownerUid: uid,
              payloadUpdatedAtMs: sessMs,
            });
          } catch (err: any) {
            errors.push(`AI chat upload failed (${sess.id}): ${err?.message || String(err)}`);
            if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
          }
        }
      }
      // Newly-secret cleanup for chats: replace old unredacted cloud copies
      // (parent + chunks) with redacted ones even when nothing was uploaded
      // because the local copy was not newer than the cloud copy.
      if (secretCtx !== null) {
        const cleanedChatIds = new Set<string>();
        for (const remote of remoteSessions) {
          if (
            !remote?.id ||
            remote.deleted ||
            remote.incompleteChunks ||
            uploadedChatIds.has(remote.id) ||
            !containsSecretContent(remote, secretCtx)
          ) {
            continue;
          }
          try {
            const localSession =
              merged.find((session) => session.id === remote.id) ||
              localSessionsEligible.find((session) => session.id === remote.id);
            const remoteMs =
              remote.updatedAtMs || toEpochMs(remote.updatedAt || remote.createdAt);
            const bumpedIso = new Date(
              Math.max(Date.now(), remoteMs + 1),
            ).toISOString();
            const baseSession: AiChatSession = localSession
              ? { ...localSession, updatedAt: bumpedIso }
              : {
                  id: remote.id,
                  title: remote.title || "New Chat",
                  periodFilter: remote.periodFilter || "This Month",
                  language: remote.language === "en" ? "en" : "ar",
                  createdAt: remote.createdAt || bumpedIso,
                  updatedAt: bumpedIso,
                  messages: remote.messages || [],
                };
            const sanitized = sanitizeSessionForCloud(baseSession, secretCtx);
            const docsToWrite = buildSessionCloudDocs(sanitized, maxDocBytes);
            const newChunkCount =
              docsToWrite.length > 1 ? docsToWrite.length - 1 : 0;
            // Parent manifest first so no reader can reassemble the old
            // secret chunks under the new manifest, then redacted chunks.
            const parentDoc = docsToWrite[docsToWrite.length - 1];
            const chunkDocs = docsToWrite.slice(0, -1);
            await assertAiSyncOwner(uid, authGen);
            await writeDoc(
              uid,
              AI_CHAT_SESSIONS_COLLECTION,
              parentDoc.docId,
              parentDoc.data,
            );
            for (const entry of chunkDocs) {
              await assertAiSyncOwner(uid, authGen);
              await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, entry.docId, entry.data);
            }
            const staleChunks = collectCloudChunkDocIdsForSession(
              remote.id,
              remoteSessionsRaw,
            ).filter((ch) => ch.chunkIndex >= newChunkCount);
            for (const ch of staleChunks) {
              await assertAiSyncOwner(uid, authGen);
              await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, ch.docId, {
                id: ch.docId,
                isChunk: true,
                parentSessionId: remote.id,
                chunkIndex: ch.chunkIndex,
                messages: [],
                deleted: true,
                updatedAt: sanitized.updatedAt,
                updatedAtMs: sanitized.updatedAtMs,
              });
            }
            cleanedChatIds.add(remote.id);
          } catch (err: any) {
            errors.push(
              `AI chat secret cleanup failed (${remote.id}): ${err?.message || String(err)}`,
            );
            if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
            await recordPendingAiUploadRetry(
              "secret_cleanup",
              remote.id,
              err?.message || String(err),
              { ownerUid: uid },
            ).catch(() => {});
          }
        }
        // Orphan/deleted-parent chunks still holding secret text.
        for (const row of remoteSessionsRaw) {
          if (
            !row?.id ||
            row.isChunk !== true ||
            row.deleted === true ||
            typeof row.parentSessionId !== "string" ||
            uploadedChatIds.has(row.parentSessionId) ||
            cleanedChatIds.has(row.parentSessionId) ||
            !containsSecretContent(row, secretCtx)
          ) {
            continue;
          }
          const parent = remoteSessions.find(
            (session) => session.id === row.parentSessionId,
          );
          const parentChunkCount =
            parent && typeof parent.chunkCount === "number" ? parent.chunkCount : 0;
          const isStaleBeyondParent =
            typeof row.chunkIndex === "number" && row.chunkIndex >= parentChunkCount;
          if (parent && !parent.deleted && !parent.incompleteChunks && !isStaleBeyondParent) {
            continue; // Active chunk of live parent handled above.
          }
          try {
            const now = Date.now();
            await assertAiSyncOwner(uid, authGen);
            await writeDoc(uid, AI_CHAT_SESSIONS_COLLECTION, row.id, {
              id: row.id,
              isChunk: true,
              parentSessionId: row.parentSessionId,
              chunkIndex: typeof row.chunkIndex === "number" ? row.chunkIndex : 0,
              messages: [],
              deleted: true,
              updatedAt: new Date(now).toISOString(),
              updatedAtMs: now,
            });
          } catch (err: any) {
            errors.push(
              `AI chat secret chunk cleanup failed (${row.id}): ${err?.message || String(err)}`,
            );
            if (/cancelled|blocked/i.test(String(err?.message || ""))) throw err;
          }
        }
      }
    }

    if (changed) {
      notifyAiCloudSyncListeners();
    }

    const syncResult: AiCloudSyncResult = {
      memoriesCount: finalMemoriesCount,
      sessionsCount: finalSessionsCount,
      errors,
    };
    if (!options?.deps && errors.length === 0) {
      lastAiCloudSyncByUid.set(uid, { at: Date.now(), result: syncResult });
    }
    return syncResult;
  })();

  if (options?.deps) {
    return run;
  }

  inFlightAiSync = run.finally(() => {
    inFlightAiSync = null;
  });
  return inFlightAiSync;
}

import AsyncStorage from "@react-native-async-storage/async-storage";
import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import { Budget, Category, ParsedTransaction, TransactionType, WalletAccount } from "../../../shared/types";
import { fromMinorUnits, generateId, normalizeMoney, toMinorUnits } from "../../../shared/utils";
import { findPrimaryCashWallet, WIDGET_SEEDED_AMOUNTS_KEY } from "../../wallets/services/widgetDataService";
import {
  loadNudgeRuntimeState,
  loadSmartNudgeSettings,
  saveNudgeRuntimeState,
} from "../../../infrastructure/notifications/nudgeEngine";

export type RuleSource = "learned" | "manual" | "history";

export interface MerchantRule {
  id: string;
  normalizedKeyword: string;
  displayKeyword: string;
  categoryId: string | null;
  walletId: string | null;
  hitCount: number;
  evidenceCount: number;
  lastUsed: number;
  source: RuleSource;
}

export interface SenderRule {
  id: string;
  normalizedSender: string;
  walletId: string | null;
  defaultCategoryId: string | null;
  hitCount: number;
  evidenceCount: number;
  source: RuleSource;
  updatedAt: number;
}

export interface HistoryBackfillSummary {
  alreadyRan: boolean;
  scannedTransactions: number;
  createdMerchantRules: number;
  updatedMerchantRules: number;
  createdSenderRules: number;
  updatedSenderRules: number;
  unchangedRules: number;
  skippedManual: number;
  skippedTombstoned: number;
  skippedLowEvidenceOrConflict: number;
  seededWidgetAmounts: number[] | null;
  seededNudgeActivityCount: number;
}

export const HISTORY_BACKFILL_FLAG_KEY = "@financy_history_learning_backfill_v1";
export const HISTORY_BACKFILL_VERSION = 1;
export const BACKFILL_MIN_OCCURRENCES = 3;
export const BACKFILL_MIN_DOMINANCE = 0.7;
const RECENCY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const RECENCY_WEIGHT = 2.0;

export interface CaptureTemplate {
  categoryId: string;
  categoryName: string;
  typicalAmount: number;
  hourBucket: number;
  frequency: number;
}

export interface PendingProposal {
  id: string;
  source: string;
  amount: number;
  currency: string;
  foreignCurrency: string | null;
  type: TransactionType;
  description: string;
  categoryId: string | null;
  budgetId: string | null;
  walletId: string | null;
  toAccountId: string | null;
  confidence: number;
  possibleDuplicate: boolean;
  status: "pending" | "approved" | "dismissed";
  date: string;
  createdAt: number;
  sender: string | null;
  reference: string | null;
}

export interface ConfidenceDecision {
  tier: "high" | "medium" | "low";
  confidence: number;
  // Owner hard rule: NOTHING auto-saves a transaction without explicit user
  // confirm, at any confidence. A decision may only prefill a confirm
  // surface or route to the review inbox — there is no auto-save action.
  action: "prefill_confirm" | "review_inbox";
  matchedRuleId?: string;
  categoryId?: string;
  walletId?: string;
  reason: string;
}

export interface CashEnvelopeStatus {
  hasGap: boolean;
  cashWalletId: string | null;
  withdrawnAmount: number;
  loggedCashSpent: number;
  unaccountedGap: number;
  lastAtmDate: string | null;
  quickReconcileAmounts: number[];
}

export function normalizeMerchantKeyword(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    // Strip reference tags and trailing numbers / order IDs (e.g. "#4021", "ref 99812", "branch 04")
    .replace(/\b(?:ref|trx|txn|id|no|order|inv)[\s:#-]*[a-z0-9]*\d[a-z0-9]*\b/gi, " ")
    .replace(/#\s*[a-z0-9]*\d[a-z0-9]*/gi, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(
      /(?<![\p{L}\p{N}])(?:تحويل|الي|من|عند|في|ب|جنيه|جنيهات|egp|le|pos|paymob|fawry)(?![\p{L}\p{N}])/giu,
      " ",
    )
    .replace(/(?:\s+[a-z]{0,3}\d{2,})+$/gi, "")
    .replace(/\s+\d+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeSenderKey(sender: string): string {
  return String(sender || "")
    .replace(/[^A-Za-z0-9\u0600-\u06FF]/g, "")
    .toUpperCase()
    .trim();
}

function tokenOverlapScore(a: string, b: string): number {
  const tokensA = new Set(a.split(" ").filter((t) => t.length >= 2));
  const tokensB = new Set(b.split(" ").filter((t) => t.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared += 1;
  }
  return shared / Math.max(tokensA.size, tokensB.size);
}

/**
 * Learns merchant -> category/wallet and sender -> wallet/category rules locally
 * whenever the user corrects or confirms a transaction. Never stores secret wallets.
 */
export async function learnFromUserCorrection(input: {
  merchant?: string;
  sender?: string;
  categoryId?: string | null;
  walletId?: string | null;
  source?: "learned" | "manual";
  now?: number;
  /**
   * Name of the chosen category. When the merchant text is just the category
   * name (smart-template / widget / blank-description default), merchant
   * learning is skipped: a category name is not a merchant. Sender learning
   * still runs.
   */
  categoryName?: string;
}): Promise<MerchantRule | null> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const now = input.now ?? Date.now();

  // Never learn or expose secret wallets into rules
  let safeWalletId: string | null = input.walletId || null;
  if (safeWalletId) {
    const wRow = (await database.getFirstAsync(
      "SELECT is_secret, archived, deleted FROM wallets WHERE id = ?",
      [safeWalletId],
    )) as { is_secret?: number; archived?: number; deleted?: number } | null;
    if (wRow && (wRow.is_secret === 1 || wRow.archived === 1 || wRow.deleted === 1)) {
      safeWalletId = null;
    }
  }

  if (input.sender) {
    const normSender = normalizeSenderKey(input.sender);
    if (normSender.length >= 2) {
      const incomingSenderSource: RuleSource = input.source || "learned";
      const existingSender = (await database.getFirstAsync(
        "SELECT * FROM sender_rules WHERE normalized_sender = ?",
        [normSender],
      )) as any;
      if (
        existingSender &&
        existingSender.source === "manual" &&
        incomingSenderSource !== "manual"
      ) {
        // Never let automatic learning overwrite a user-authored manual
        // sender rule; only reinforce its hit count.
        await database.runAsync(
          "UPDATE sender_rules SET hit_count = hit_count + 1, updated_at = ? WHERE id = ?",
          [now, existingSender.id],
        );
      } else {
        await database.runAsync(
          `INSERT INTO sender_rules (id, normalized_sender, wallet_id, default_category_id, hit_count, source, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT(normalized_sender) DO UPDATE SET
             wallet_id = COALESCE(excluded.wallet_id, sender_rules.wallet_id),
             default_category_id = COALESCE(excluded.default_category_id, sender_rules.default_category_id),
             hit_count = sender_rules.hit_count + 1,
             source = excluded.source,
             updated_at = excluded.updated_at`,
          [
            generateId(),
            normSender,
            safeWalletId,
            input.categoryId || null,
            incomingSenderSource,
            now,
          ],
        );
      }
    }
  }

  const display = (input.merchant || "").trim();
  const norm = normalizeMerchantKeyword(display);
  if (!norm || norm.length < 2) return null;
  if (
    input.categoryName &&
    norm === normalizeMerchantKeyword(input.categoryName)
  ) {
    return null;
  }

  if (input.source === "manual") {
    await database
      .runAsync("DELETE FROM rule_tombstones WHERE rule_type = 'merchant' AND normalized_key = ?", [norm])
      .catch(() => {});
  }

  const incomingSource: RuleSource = input.source || "learned";
  const existing = (await database.getFirstAsync(
    "SELECT * FROM merchant_rules WHERE normalized_keyword = ?",
    [norm],
  )) as any;

  // Never let automatic learning overwrite or downgrade a user-authored manual rule
  if (existing && existing.source === "manual" && incomingSource !== "manual") {
    const nextHits = Number(existing.hit_count || 0) + 1;
    await database.runAsync(
      `UPDATE merchant_rules SET hit_count = ?, last_used = ? WHERE id = ?`,
      [nextHits, now, existing.id],
    );
    return {
      id: existing.id,
      normalizedKeyword: norm,
      displayKeyword: existing.display_keyword,
      categoryId: existing.category_id ?? null,
      walletId: existing.wallet_id ?? null,
      hitCount: nextHits,
      evidenceCount: Number(existing.evidence_count || 0),
      lastUsed: now,
      source: "manual",
    };
  }

  const id = existing?.id || generateId();
  await database.runAsync(
    `INSERT INTO merchant_rules (id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count, evidence_count, last_used, source)
     VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)
     ON CONFLICT(normalized_keyword) DO UPDATE SET
       display_keyword = excluded.display_keyword,
       category_id = COALESCE(excluded.category_id, merchant_rules.category_id),
       wallet_id = COALESCE(excluded.wallet_id, merchant_rules.wallet_id),
       hit_count = merchant_rules.hit_count + 1,
       last_used = excluded.last_used,
       source = excluded.source`,
    [id, norm, display, input.categoryId || null, safeWalletId, now, incomingSource],
  );
  const saved = (await database.getFirstAsync(
    "SELECT * FROM merchant_rules WHERE normalized_keyword = ?",
    [norm],
  )) as any;
  return {
    id: saved?.id || id,
    normalizedKeyword: norm,
    displayKeyword: saved?.display_keyword || display,
    categoryId: saved?.category_id ?? null,
    walletId: saved?.wallet_id ?? null,
    hitCount: Number(saved?.hit_count || 1),
    evidenceCount: Number(saved?.evidence_count || 0),
    lastUsed: Number(saved?.last_used || now),
    source: (saved?.source as RuleSource) || incomingSource,
  };
}

export async function getAllMerchantRules(): Promise<MerchantRule[]> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT * FROM merchant_rules ORDER BY CASE WHEN source = 'manual' THEN 0 ELSE 1 END, hit_count DESC, last_used DESC",
  )) as any[];
  return rows.map((r) => ({
    id: r.id,
    normalizedKeyword: r.normalized_keyword,
    displayKeyword: r.display_keyword,
    categoryId: r.category_id || null,
    walletId: r.wallet_id || null,
    hitCount: Number(r.hit_count || 0),
    evidenceCount: Number(r.evidence_count || 0),
    lastUsed: Number(r.last_used || 0),
    source: r.source === "manual" ? "manual" : r.source === "history" ? "history" : "learned",
  }));
}

export async function deleteMerchantRule(id: string): Promise<void> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const existing = (await database.getFirstAsync(
    "SELECT normalized_keyword FROM merchant_rules WHERE id = ?",
    [id],
  )) as { normalized_keyword?: string } | null;
  if (existing?.normalized_keyword) {
    await database
      .runAsync(
        `INSERT OR REPLACE INTO rule_tombstones (rule_type, normalized_key, deleted_at) VALUES ('merchant', ?, ?)`,
        [existing.normalized_keyword, Date.now()],
      )
      .catch(() => {});
  }
  await database.runAsync("DELETE FROM merchant_rules WHERE id = ?", [id]);
}

export async function updateMerchantRule(
  id: string,
  updates: {
    displayKeyword?: string;
    categoryId?: string | null;
    walletId?: string | null;
  },
): Promise<MerchantRule | null> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const existing = (await database.getFirstAsync(
    "SELECT * FROM merchant_rules WHERE id = ?",
    [id],
  )) as any;
  if (!existing) return null;

  let safeWalletId: string | null =
    updates.walletId !== undefined ? updates.walletId : existing.wallet_id || null;
  if (safeWalletId) {
    const wRow = (await database.getFirstAsync(
      "SELECT is_secret, archived, deleted FROM wallets WHERE id = ?",
      [safeWalletId],
    )) as { is_secret?: number; archived?: number; deleted?: number } | null;
    if (wRow && (wRow.is_secret === 1 || wRow.archived === 1 || wRow.deleted === 1)) {
      safeWalletId = null;
    }
  }

  const nextDisplay =
    updates.displayKeyword !== undefined && updates.displayKeyword.trim().length >= 2
      ? updates.displayKeyword.trim()
      : existing.display_keyword;
  const nextNorm = normalizeMerchantKeyword(nextDisplay) || existing.normalized_keyword;
  const nextCategoryId =
    updates.categoryId !== undefined ? updates.categoryId : existing.category_id || null;
  const now = Date.now();

  await database.runAsync(
    `UPDATE merchant_rules
     SET normalized_keyword = ?, display_keyword = ?, category_id = ?, wallet_id = ?, last_used = ?, source = 'manual'
     WHERE id = ?`,
    [nextNorm, nextDisplay, nextCategoryId, safeWalletId, now, id],
  );

  return {
    id,
    normalizedKeyword: nextNorm,
    displayKeyword: nextDisplay,
    categoryId: nextCategoryId,
    walletId: safeWalletId,
    hitCount: Number(existing.hit_count || 1),
    evidenceCount: Number(existing.evidence_count || 0),
    lastUsed: now,
    source: "manual",
  };
}

export async function upsertSenderRule(input: {
  id?: string;
  sender: string;
  walletId?: string | null;
  defaultCategoryId?: string | null;
  source?: RuleSource;
  now?: number;
}): Promise<SenderRule | null> {
  const normSender = normalizeSenderKey(input.sender);
  if (normSender.length < 2) return null;

  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const now = input.now ?? Date.now();
  const incomingSource: RuleSource = input.source || "manual";

  let safeWalletId: string | null = input.walletId || null;
  if (safeWalletId) {
    const wRow = (await database.getFirstAsync(
      "SELECT is_secret, archived, deleted FROM wallets WHERE id = ?",
      [safeWalletId],
    )) as { is_secret?: number; archived?: number; deleted?: number } | null;
    if (wRow && (wRow.is_secret === 1 || wRow.archived === 1 || wRow.deleted === 1)) {
      safeWalletId = null;
    }
  }

  if (incomingSource === "manual") {
    await database
      .runAsync("DELETE FROM rule_tombstones WHERE rule_type = 'sender' AND normalized_key = ?", [normSender])
      .catch(() => {});
  }

  // A non-manual upsert must never overwrite a manual sender rule.
  if (incomingSource !== "manual") {
    const existingManual = (await database.getFirstAsync(
      input.id
        ? "SELECT * FROM sender_rules WHERE id = ? OR normalized_sender = ?"
        : "SELECT * FROM sender_rules WHERE normalized_sender = ?",
      input.id ? [input.id, normSender] : [normSender],
    )) as any;
    if (existingManual && existingManual.source === "manual") {
      return {
        id: existingManual.id,
        normalizedSender: existingManual.normalized_sender,
        walletId: existingManual.wallet_id || null,
        defaultCategoryId: existingManual.default_category_id || null,
        hitCount: Number(existingManual.hit_count || 0),
        evidenceCount: Number(existingManual.evidence_count || 0),
        source: "manual",
        updatedAt: Number(existingManual.updated_at || now),
      };
    }
  }

  if (input.id) {
    await database.runAsync(
      `UPDATE sender_rules
       SET normalized_sender = ?, wallet_id = ?, default_category_id = ?, source = ?, updated_at = ?
       WHERE id = ?`,
      [normSender, safeWalletId, input.defaultCategoryId || null, incomingSource, now, input.id],
    );
    const updated = (await database.getFirstAsync(
      "SELECT * FROM sender_rules WHERE id = ?",
      [input.id],
    )) as any;
    if (updated) {
      return {
        id: updated.id,
        normalizedSender: updated.normalized_sender,
        walletId: updated.wallet_id || null,
        defaultCategoryId: updated.default_category_id || null,
        hitCount: Number(updated.hit_count || 1),
        evidenceCount: Number(updated.evidence_count || 0),
        source: updated.source === "manual" ? "manual" : updated.source === "history" ? "history" : "learned",
        updatedAt: Number(updated.updated_at || now),
      };
    }
  }

  const id = generateId();
  await database.runAsync(
    `INSERT INTO sender_rules (id, normalized_sender, wallet_id, default_category_id, hit_count, evidence_count, source, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, ?, ?)
     ON CONFLICT(normalized_sender) DO UPDATE SET
       wallet_id = excluded.wallet_id,
       default_category_id = excluded.default_category_id,
       source = excluded.source,
       updated_at = excluded.updated_at`,
    [id, normSender, safeWalletId, input.defaultCategoryId || null, incomingSource, now],
  );
  const saved = (await database.getFirstAsync(
    "SELECT * FROM sender_rules WHERE normalized_sender = ?",
    [normSender],
  )) as any;
  return {
    id: saved?.id || id,
    normalizedSender: normSender,
    walletId: saved?.wallet_id || null,
    defaultCategoryId: saved?.default_category_id || null,
    hitCount: Number(saved?.hit_count || 1),
    evidenceCount: Number(saved?.evidence_count || 0),
    source: saved?.source === "manual" ? "manual" : saved?.source === "history" ? "history" : "learned",
    updatedAt: Number(saved?.updated_at || now),
  };
}

export async function getAllSenderRules(): Promise<SenderRule[]> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT * FROM sender_rules ORDER BY CASE WHEN source = 'manual' THEN 0 ELSE 1 END, hit_count DESC, updated_at DESC",
  )) as any[];
  return rows.map((r) => ({
    id: r.id,
    normalizedSender: r.normalized_sender,
    walletId: r.wallet_id || null,
    defaultCategoryId: r.default_category_id || null,
    hitCount: Number(r.hit_count || 0),
    evidenceCount: Number(r.evidence_count || 0),
    source: r.source === "manual" ? "manual" : r.source === "history" ? "history" : "learned",
    updatedAt: Number(r.updated_at || 0),
  }));
}

export async function deleteSenderRule(id: string): Promise<void> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const existing = (await database.getFirstAsync(
    "SELECT normalized_sender FROM sender_rules WHERE id = ?",
    [id],
  )) as { normalized_sender?: string } | null;
  if (existing?.normalized_sender) {
    await database
      .runAsync(
        `INSERT OR REPLACE INTO rule_tombstones (rule_type, normalized_key, deleted_at) VALUES ('sender', ?, ?)`,
        [existing.normalized_sender, Date.now()],
      )
      .catch(() => {});
  }
  await database.runAsync("DELETE FROM sender_rules WHERE id = ?", [id]);
}

function extractSenderFromStoredNote(note?: string | null): string | null {
  if (!note) return null;
  const match = note.match(/(?:auto-captured from|from:|sender:)\s*([A-Za-z0-9_-]{2,24})/i);
  if (match && match[1]) {
    const key = normalizeSenderKey(match[1]);
    return key.length >= 2 ? key : null;
  }
  return null;
}

function pickDominantOutcome(
  buckets: Map<string, { count: number; weight: number }>,
  totalCount: number,
  totalWeight: number,
): { value: string; count: number; share: number } | null {
  if (totalCount < BACKFILL_MIN_OCCURRENCES || totalWeight <= 0) return null;
  let bestKey: string | null = null;
  let bestWeight = 0;
  let bestCount = 0;
  for (const [k, stats] of buckets.entries()) {
    if (stats.weight > bestWeight || (stats.weight === bestWeight && stats.count > bestCount)) {
      bestKey = k;
      bestWeight = stats.weight;
      bestCount = stats.count;
    }
  }
  if (!bestKey) return null;
  const share = bestWeight / totalWeight;
  if (bestCount < BACKFILL_MIN_OCCURRENCES || share < BACKFILL_MIN_DOMINANCE) {
    return null;
  }
  return { value: bestKey, count: bestCount, share };
}

export function formatBackfillSummary(summary: HistoryBackfillSummary): string {
  if (summary.alreadyRan) {
    return "History learning already completed.";
  }
  const created = summary.createdMerchantRules + summary.createdSenderRules;
  const updated = summary.updatedMerchantRules + summary.updatedSenderRules;
  const skipParts: string[] = [];
  if (summary.skippedManual > 0) skipParts.push(`${summary.skippedManual} manual`);
  if (summary.skippedTombstoned > 0) skipParts.push(`${summary.skippedTombstoned} deleted`);
  if (summary.skippedLowEvidenceOrConflict > 0) {
    skipParts.push(`${summary.skippedLowEvidenceOrConflict} low-evidence or conflicting`);
  }
  const skippedTotal =
    summary.skippedManual + summary.skippedTombstoned + summary.skippedLowEvidenceOrConflict;
  const skipDetail = skipParts.length > 0 ? ` (${skipParts.join(", ")})` : "";
  return `Learned ${created} new rule${created === 1 ? "" : "s"}, updated ${updated}, unchanged ${summary.unchangedRules}, skipped ${skippedTotal}${skipDetail}.`;
}

/**
 * Mines existing stored transactions into `merchant_rules` and `sender_rules` (source='history'),
 * and optionally seeds widget preset cash amounts & nudge activity hours.
 * - Runs automatically once after upgrade (guarded by versioned AsyncStorage flag); manual re-run passes `force: true`.
 * - Thresholds: >=3 occurrences AND >=70% recency-weighted dominant outcome (last 90d weighted 2x).
 * - Safety: manual rules NEVER modified; deleted rules tombstoned; secret wallets excluded;
 *   archived wallets teach categories but are NEVER proposed as target wallets.
 * - Atomicity: all SQLite rule writes execute inside ONE BEGIN IMMEDIATE ... COMMIT transaction;
 *   the completion flag is persisted ONLY after commit succeeds.
 */
export async function runHistoryLearningBackfill(options?: {
  force?: boolean;
  now?: Date;
}): Promise<HistoryBackfillSummary> {
  const force = Boolean(options?.force);
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();

  if (!force) {
    try {
      const flagRaw = await AsyncStorage.getItem(HISTORY_BACKFILL_FLAG_KEY);
      if (flagRaw) {
        const parsed = JSON.parse(flagRaw);
        if (Number(parsed?.version ?? 0) >= HISTORY_BACKFILL_VERSION) {
          return {
            alreadyRan: true,
            scannedTransactions: 0,
            createdMerchantRules: 0,
            updatedMerchantRules: 0,
            createdSenderRules: 0,
            updatedSenderRules: 0,
            unchangedRules: 0,
            skippedManual: 0,
            skippedTombstoned: 0,
            skippedLowEvidenceOrConflict: 0,
            seededWidgetAmounts: null,
            seededNudgeActivityCount: 0,
          };
        }
      }
    } catch {
      // Proceed if flag is unreadable
    }
  }

  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();

  const [txRows, walletRows, catRows, existingMerchantRows, existingSenderRows, tombstoneRows] =
    await Promise.all([
      database.getAllAsync<any>(
        `SELECT id, amount, type, category_id, account_id, to_account_id, description, date, note
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND COALESCE(description, '') != 'Balance adjustment'
           AND LOWER(COALESCE(description, '')) NOT LIKE '%balance adjustment%'
           AND LOWER(COALESCE(description, '')) NOT LIKE '%reconcil%'`,
      ),
      database.getAllAsync<any>("SELECT id, type, is_secret, archived, deleted FROM wallets"),
      database.getAllAsync<any>("SELECT id, name, deleted FROM categories"),
      database.getAllAsync<any>("SELECT * FROM merchant_rules"),
      database.getAllAsync<any>("SELECT * FROM sender_rules"),
      database.getAllAsync<any>("SELECT rule_type, normalized_key FROM rule_tombstones"),
    ]);

  const secretWalletIds = new Set<string>();
  const eligibleTargetWalletIds = new Set<string>();
  const cashWalletIds = new Set<string>();
  for (const w of walletRows) {
    const isSec =
      Number(w.is_secret) === 1 || String(w.type || "").trim().toLowerCase() === "secret";
    if (isSec) {
      secretWalletIds.add(w.id);
      continue;
    }
    const isArch = Number(w.archived) === 1;
    const isDel = Number(w.deleted) === 1;
    if (!isArch && !isDel) {
      eligibleTargetWalletIds.add(w.id);
      if (String(w.type || "").trim().toLowerCase() === "cash") {
        cashWalletIds.add(w.id);
      }
    }
  }

  const activeCategoryIds = new Set<string>();
  const categoryNameNorms = new Set<string>();
  for (const c of catRows) {
    if (Number(c.deleted) === 1) continue;
    activeCategoryIds.add(c.id);
    const normCat = normalizeMerchantKeyword(c.name || "");
    if (normCat) categoryNameNorms.add(normCat);
  }

  const merchantTombstones = new Set<string>();
  const senderTombstones = new Set<string>();
  for (const t of tombstoneRows) {
    if (t.rule_type === "merchant") merchantTombstones.add(t.normalized_key);
    else if (t.rule_type === "sender") senderTombstones.add(t.normalized_key);
  }

  const existingMerchantsByKey = new Map<string, any>();
  for (const r of existingMerchantRows) existingMerchantsByKey.set(r.normalized_keyword, r);

  const existingSendersByKey = new Map<string, any>();
  for (const r of existingSenderRows) existingSendersByKey.set(r.normalized_sender, r);

  type MerchantAgg = {
    displayCounts: Map<string, number>;
    totalCount: number;
    totalWeight: number;
    catBuckets: Map<string, { count: number; weight: number }>;
    walletTotalCount: number;
    walletTotalWeight: number;
    walletBuckets: Map<string, { count: number; weight: number }>;
  };

  type SenderAgg = {
    totalCount: number;
    totalWeight: number;
    walletTotalCount: number;
    walletTotalWeight: number;
    walletBuckets: Map<string, { count: number; weight: number }>;
    catTotalCount: number;
    catTotalWeight: number;
    catBuckets: Map<string, { count: number; weight: number }>;
  };

  const merchantGroups = new Map<string, MerchantAgg>();
  const senderGroups = new Map<string, SenderAgg>();
  const cashAmountCounts = new Map<number, number>();
  const historyTimestampsMs: number[] = [];

  let scannedTransactions = 0;

  for (const tx of txRows) {
    const accountId = (tx.account_id || "default_cash").trim();
    const toAccountId = (tx.to_account_id || "").trim();
    // Strictly exclude ALL secret-wallet transactions (source or destination)
    if (secretWalletIds.has(accountId) || (toAccountId && secretWalletIds.has(toAccountId))) {
      continue;
    }

    scannedTransactions += 1;

    const txTime = new Date(tx.date).getTime();
    const validTs = Number.isFinite(txTime) ? txTime : nowMs;
    const isRecent = nowMs - validTs <= RECENCY_WINDOW_MS;
    const weight = isRecent ? RECENCY_WEIGHT : 1.0;

    if (Number.isFinite(txTime) && txTime <= nowMs) {
      historyTimestampsMs.push(txTime);
    }

    // Track frequent cash expense amounts for widget chip seeding
    if (tx.type === "expense" && cashWalletIds.has(accountId)) {
      const roundedAmt = Math.round(Number(tx.amount || 0));
      if (roundedAmt >= 5 && roundedAmt <= 5000) {
        cashAmountCounts.set(roundedAmt, (cashAmountCounts.get(roundedAmt) || 0) + 1);
      }
    }

    const catId = tx.category_id && activeCategoryIds.has(tx.category_id) ? String(tx.category_id) : null;
    const eligibleWallet = eligibleTargetWalletIds.has(accountId) ? accountId : null;

    // 1. Merchant/description aggregation (income/expense with valid category)
    if ((tx.type === "expense" || tx.type === "income") && catId && tx.description) {
      const display = String(tx.description).trim();
      const norm = normalizeMerchantKeyword(display);
      if (norm.length >= 2 && !categoryNameNorms.has(norm)) {
        let agg = merchantGroups.get(norm);
        if (!agg) {
          agg = {
            displayCounts: new Map(),
            totalCount: 0,
            totalWeight: 0,
            catBuckets: new Map(),
            walletTotalCount: 0,
            walletTotalWeight: 0,
            walletBuckets: new Map(),
          };
          merchantGroups.set(norm, agg);
        }
        agg.displayCounts.set(display, (agg.displayCounts.get(display) || 0) + 1);
        agg.totalCount += 1;
        agg.totalWeight += weight;

        const cStat = agg.catBuckets.get(catId) || { count: 0, weight: 0 };
        cStat.count += 1;
        cStat.weight += weight;
        agg.catBuckets.set(catId, cStat);

        if (eligibleWallet) {
          agg.walletTotalCount += 1;
          agg.walletTotalWeight += weight;
          const wStat = agg.walletBuckets.get(eligibleWallet) || { count: 0, weight: 0 };
          wStat.count += 1;
          wStat.weight += weight;
          agg.walletBuckets.set(eligibleWallet, wStat);
        }
      }
    }

    // 2. Sender/source aggregation (wherever sender metadata survives on stored transactions)
    const senderKey = extractSenderFromStoredNote(tx.note);
    if (senderKey) {
      let sAgg = senderGroups.get(senderKey);
      if (!sAgg) {
        sAgg = {
          totalCount: 0,
          totalWeight: 0,
          walletTotalCount: 0,
          walletTotalWeight: 0,
          walletBuckets: new Map(),
          catTotalCount: 0,
          catTotalWeight: 0,
          catBuckets: new Map(),
        };
        senderGroups.set(senderKey, sAgg);
      }
      sAgg.totalCount += 1;
      sAgg.totalWeight += weight;

      if (eligibleWallet) {
        sAgg.walletTotalCount += 1;
        sAgg.walletTotalWeight += weight;
        const wStat = sAgg.walletBuckets.get(eligibleWallet) || { count: 0, weight: 0 };
        wStat.count += 1;
        wStat.weight += weight;
        sAgg.walletBuckets.set(eligibleWallet, wStat);
      }
      if (catId) {
        sAgg.catTotalCount += 1;
        sAgg.catTotalWeight += weight;
        const cStat = sAgg.catBuckets.get(catId) || { count: 0, weight: 0 };
        cStat.count += 1;
        cStat.weight += weight;
        sAgg.catBuckets.set(catId, cStat);
      }
    }
  }

  let createdMerchantRules = 0;
  let updatedMerchantRules = 0;
  let createdSenderRules = 0;
  let updatedSenderRules = 0;
  let unchangedRules = 0;
  let skippedManual = 0;
  let skippedTombstoned = 0;
  let skippedLowEvidenceOrConflict = 0;

  type MerchantWriteOp =
    | { kind: "insert"; id: string; norm: string; display: string; categoryId: string; walletId: string | null; evidenceCount: number }
    | { kind: "update"; id: string; display: string; categoryId: string; walletId: string | null; evidenceCount: number };
  type SenderWriteOp =
    | { kind: "insert"; id: string; normSender: string; walletId: string | null; categoryId: string | null; evidenceCount: number }
    | { kind: "update"; id: string; walletId: string | null; categoryId: string | null; evidenceCount: number };

  const merchantOps: MerchantWriteOp[] = [];
  const senderOps: SenderWriteOp[] = [];

  for (const [norm, agg] of merchantGroups.entries()) {
    const domCat = pickDominantOutcome(agg.catBuckets, agg.totalCount, agg.totalWeight);
    if (!domCat) {
      skippedLowEvidenceOrConflict += 1;
      continue;
    }

    if (merchantTombstones.has(norm)) {
      skippedTombstoned += 1;
      continue;
    }

    const existing = existingMerchantsByKey.get(norm);
    if (existing && existing.source === "manual") {
      skippedManual += 1;
      continue;
    }

    const domWallet = pickDominantOutcome(agg.walletBuckets, agg.walletTotalCount, agg.walletTotalWeight);
    const walletId = domWallet ? domWallet.value : null;

    // Pick most common clean display string
    let bestDisplay = norm;
    let bestDisplayCount = -1;
    for (const [disp, cnt] of agg.displayCounts.entries()) {
      if (cnt > bestDisplayCount) {
        bestDisplay = disp;
        bestDisplayCount = cnt;
      }
    }

    if (existing) {
      if (
        existing.source === "history" &&
        existing.category_id === domCat.value &&
        (existing.wallet_id || null) === walletId &&
        Number(existing.evidence_count || 0) === agg.totalCount
      ) {
        unchangedRules += 1;
        continue;
      }
      if (existing.source === "learned") {
        // Keep learned rules intact if identical; update only if history evidence adds clarity
        if (existing.category_id === domCat.value && (existing.wallet_id || null) === walletId) {
          unchangedRules += 1;
          continue;
        }
      }
      merchantOps.push({
        kind: "update",
        id: existing.id,
        display: existing.display_keyword || bestDisplay,
        categoryId: domCat.value,
        walletId,
        evidenceCount: agg.totalCount,
      });
      updatedMerchantRules += 1;
    } else {
      merchantOps.push({
        kind: "insert",
        id: generateId(),
        norm,
        display: bestDisplay,
        categoryId: domCat.value,
        walletId,
        evidenceCount: agg.totalCount,
      });
      createdMerchantRules += 1;
    }
  }

  for (const [normSender, agg] of senderGroups.entries()) {
    const domWallet = pickDominantOutcome(agg.walletBuckets, agg.walletTotalCount, agg.walletTotalWeight);
    const domCat = pickDominantOutcome(agg.catBuckets, agg.catTotalCount, agg.catTotalWeight);
    if (!domWallet && !domCat) {
      skippedLowEvidenceOrConflict += 1;
      continue;
    }

    if (senderTombstones.has(normSender)) {
      skippedTombstoned += 1;
      continue;
    }

    const existing = existingSendersByKey.get(normSender);
    if (existing && existing.source === "manual") {
      skippedManual += 1;
      continue;
    }

    const walletId = domWallet ? domWallet.value : null;
    const categoryId = domCat ? domCat.value : null;

    if (existing) {
      if (
        existing.source === "history" &&
        (existing.wallet_id || null) === walletId &&
        (existing.default_category_id || null) === categoryId &&
        Number(existing.evidence_count || 0) === agg.totalCount
      ) {
        unchangedRules += 1;
        continue;
      }
      senderOps.push({
        kind: "update",
        id: existing.id,
        walletId,
        categoryId,
        evidenceCount: agg.totalCount,
      });
      updatedSenderRules += 1;
    } else {
      senderOps.push({
        kind: "insert",
        id: generateId(),
        normSender,
        walletId,
        categoryId,
        evidenceCount: agg.totalCount,
      });
      createdSenderRules += 1;
    }
  }

  // Execute ALL rule writes inside ONE atomic SQLite transaction (all-or-none on crash)
  await database.execAsync("BEGIN IMMEDIATE;");
  try {
    for (const op of merchantOps) {
      if (op.kind === "insert") {
        await database.runAsync(
          `INSERT INTO merchant_rules
            (id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count, evidence_count, last_used, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'history')`,
          [op.id, op.norm, op.display, op.categoryId, op.walletId, op.evidenceCount, op.evidenceCount, nowMs],
        );
      } else {
        await database.runAsync(
          `UPDATE merchant_rules
           SET display_keyword = ?, category_id = ?, wallet_id = ?, hit_count = ?, evidence_count = ?, last_used = ?, source = 'history'
           WHERE id = ?`,
          [op.display, op.categoryId, op.walletId, op.evidenceCount, op.evidenceCount, nowMs, op.id],
        );
      }
    }

    for (const op of senderOps) {
      if (op.kind === "insert") {
        await database.runAsync(
          `INSERT INTO sender_rules
            (id, normalized_sender, wallet_id, default_category_id, hit_count, evidence_count, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'history', ?)`,
          [op.id, op.normSender, op.walletId, op.categoryId, op.evidenceCount, op.evidenceCount, nowMs],
        );
      } else {
        await database.runAsync(
          `UPDATE sender_rules
           SET wallet_id = ?, default_category_id = ?, hit_count = ?, evidence_count = ?, source = 'history', updated_at = ?
           WHERE id = ?`,
          [op.walletId, op.categoryId, op.evidenceCount, op.evidenceCount, nowMs, op.id],
        );
      }
    }

    await database.execAsync("COMMIT;");
  } catch (txErr) {
    await database.execAsync("ROLLBACK;").catch(() => {});
    throw txErr;
  }

  // Seed widget preset cash amounts (only when no real widget usage exists yet)
  let seededWidgetAmounts: number[] | null = null;
  try {
    const widgetUsage = (await database.getFirstAsync(
      "SELECT COUNT(*) AS cnt FROM capture_dedupe WHERE source = 'widget'",
    )) as { cnt?: number } | null;
    if (Number(widgetUsage?.cnt ?? 0) === 0 && cashAmountCounts.size >= 3) {
      const topAmounts = Array.from(cashAmountCounts.entries())
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, 3)
        .map(([amt]) => amt)
        .sort((a, b) => a - b);
      seededWidgetAmounts = topAmounts;
      await AsyncStorage.setItem(WIDGET_SEEDED_AMOUNTS_KEY, JSON.stringify(topAmounts));
    }
  } catch {
    // Non-fatal
  }

  // Seed nudge active-hour timestamps from transaction creation hours (only if sparse & no manual windows)
  let seededNudgeActivityCount = 0;
  try {
    const [nudgeSettings, nudgeState] = await Promise.all([
      loadSmartNudgeSettings(),
      loadNudgeRuntimeState(),
    ]);
    const hasManualWindows = Array.isArray(nudgeSettings.customWindows) && nudgeSettings.customWindows.length > 0;
    if (!hasManualWindows && nudgeState.activityTimestampsMs.length < 10 && historyTimestampsMs.length > 0) {
      // Shift historical hours onto recent 28-day window timestamps while preserving hour-of-day distribution
      const seededTs = historyTimestampsMs.slice(-100).map((ts, idx) => {
        const d = new Date(ts);
        const target = new Date(nowMs - ((idx % 20) + 1) * 86_400_000);
        target.setHours(d.getHours(), d.getMinutes(), 0, 0);
        return target.getTime();
      });
      nudgeState.activityTimestampsMs = [...nudgeState.activityTimestampsMs, ...seededTs].slice(-400);
      await saveNudgeRuntimeState(nudgeState);
      seededNudgeActivityCount = seededTs.length;
    }
  } catch {
    // Non-fatal
  }

  // Set versioned completion flag ONLY AFTER SQLite transaction committed cleanly
  await AsyncStorage.setItem(
    HISTORY_BACKFILL_FLAG_KEY,
    JSON.stringify({ version: HISTORY_BACKFILL_VERSION, completedAt: nowMs }),
  );

  return {
    alreadyRan: false,
    scannedTransactions,
    createdMerchantRules,
    updatedMerchantRules,
    createdSenderRules,
    updatedSenderRules,
    unchangedRules,
    skippedManual,
    skippedTombstoned,
    skippedLowEvidenceOrConflict,
    seededWidgetAmounts,
    seededNudgeActivityCount,
  };
}

/**
 * Records a cash/expense capture pattern (hour bucket + weekday bitmask + typical minor amount)
 * so Quick Add & Widget suggest the user's own habits rather than hardcoded stereotypes.
 */
export async function recordCapturePattern(input: {
  categoryId: string;
  amount: number;
  date?: Date;
}): Promise<void> {
  const amountMinor = toMinorUnits(input.amount);
  if (!input.categoryId || amountMinor <= 0) return;

  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const when = input.date || new Date();
  const hourBucket = when.getHours();
  const dayBit = 1 << when.getDay();
  const nowMs = when.getTime();

  const existing = (await database.getFirstAsync(
    "SELECT * FROM capture_patterns WHERE category_id = ? AND hour_bucket = ?",
    [input.categoryId, hourBucket],
  )) as any;

  if (existing) {
    const prevFreq = Number(existing.frequency || 1);
    const prevMinor = Number(existing.typical_amount_minor || amountMinor);
    const nextFreq = prevFreq + 1;
    // Integer weighted average in minor units
    const nextMinor = Math.round((prevMinor * prevFreq + amountMinor) / nextFreq);
    const nextMask = Number(existing.weekday_mask || 0) | dayBit;
    await database.runAsync(
      `UPDATE capture_patterns
       SET typical_amount_minor = ?, weekday_mask = ?, frequency = ?, last_logged = ?
       WHERE id = ?`,
      [nextMinor, nextMask, nextFreq, nowMs, existing.id],
    );
  } else {
    await database.runAsync(
      `INSERT INTO capture_patterns (id, category_id, typical_amount_minor, weekday_mask, hour_bucket, frequency, last_logged)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [generateId(), input.categoryId, amountMinor, dayBit, hourBucket, nowMs],
    );
  }
}

/**
 * Resolves learned rules BEFORE any AI call and assigns calibrated confidence:
 * - Exact merchant rule match -> high (0.95, prefill_confirm)
 * - Exact sender rule match -> high/medium depending on category
 * - Fuzzy merchant rule match -> medium (0.78, prefill_confirm)
 * - AI-only / unknown -> low (<= 0.60, review_inbox)
 * Tier/confidence only rank how complete the prefill is. Owner hard rule:
 * no tier ever auto-saves; every capture needs explicit user confirm.
 */
export async function resolveWithLearnedRules(input: {
  description?: string;
  sender?: string;
  isForeignCurrency?: boolean;
  parsedCategoryId?: string;
  parsedWalletId?: string;
  fromAiOnly?: boolean;
  type?: TransactionType;
  toAccountId?: string;
}): Promise<ConfidenceDecision> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();

  const normMerchant = normalizeMerchantKeyword(input.description || "");
  const normSender = input.sender ? normalizeSenderKey(input.sender) : "";

  let senderWalletId: string | undefined;
  let senderCategoryId: string | undefined;
  if (normSender) {
    const sRule = (await database.getFirstAsync(
      "SELECT * FROM sender_rules WHERE normalized_sender = ?",
      [normSender],
    )) as any;
    if (sRule) {
      senderWalletId = sRule.wallet_id || undefined;
      senderCategoryId = sRule.default_category_id || undefined;
    }
  }

  let exactMerchantRule: any = null;
  let fuzzyMerchantRule: { rule: any; score: number } | null = null;

  if (normMerchant.length >= 2) {
    exactMerchantRule = await database.getFirstAsync(
      "SELECT * FROM merchant_rules WHERE normalized_keyword = ?",
      [normMerchant],
    );

    if (!exactMerchantRule) {
      const allRules = (await database.getAllAsync(
        "SELECT * FROM merchant_rules ORDER BY hit_count DESC LIMIT 200",
      )) as any[];
      for (const r of allRules) {
        const kw = String(r.normalized_keyword || "");
        if (kw.length < 3 || normMerchant.length < 3) continue;
        const paddedMerchant = ` ${normMerchant} `;
        const paddedKw = ` ${kw} `;
        if (
          paddedMerchant.includes(paddedKw) ||
          paddedKw.includes(paddedMerchant) ||
          (kw.length >= 4 && normMerchant.includes(kw))
        ) {
          const score = 0.85;
          if (!fuzzyMerchantRule || score > fuzzyMerchantRule.score) {
            fuzzyMerchantRule = { rule: r, score };
          }
          continue;
        }
        const overlap = tokenOverlapScore(normMerchant, kw);
        if (overlap >= 0.6 && (!fuzzyMerchantRule || overlap > fuzzyMerchantRule.score)) {
          fuzzyMerchantRule = { rule: r, score: overlap };
        }
      }
    }
  }

  const resolvedCategoryId =
    exactMerchantRule?.category_id ||
    fuzzyMerchantRule?.rule?.category_id ||
    input.parsedCategoryId ||
    senderCategoryId;

  const resolvedWalletId =
    senderWalletId ||
    input.parsedWalletId ||
    exactMerchantRule?.wallet_id ||
    fuzzyMerchantRule?.rule?.wallet_id;

  if (input.isForeignCurrency) {
    return {
      tier: "low",
      confidence: 0.55,
      action: "review_inbox",
      matchedRuleId: exactMerchantRule?.id || fuzzyMerchantRule?.rule?.id,
      categoryId: resolvedCategoryId,
      walletId: resolvedWalletId,
      reason: "foreign_currency_requires_review",
    };
  }

  // Transfers have no category: a learned sender wallet may resolve the
  // source wallet, but merchant/category rules must not apply.
  if (input.type === "transfer") {
    const walletId = senderWalletId || input.parsedWalletId;
    if (walletId && input.toAccountId && walletId !== input.toAccountId) {
      return {
        tier: senderWalletId ? "high" : "medium",
        confidence: senderWalletId ? 0.91 : 0.8,
        action: "prefill_confirm",
        walletId,
        reason: senderWalletId ? "sender_rule_transfer" : "resolved_transfer_wallets",
      };
    }
    return {
      tier: "low",
      confidence: 0.55,
      action: "review_inbox",
      walletId,
      reason: "transfer_missing_wallet",
    };
  }

  if (exactMerchantRule && resolvedCategoryId) {
    return {
      tier: "high",
      confidence: 0.95,
      action: "prefill_confirm",
      matchedRuleId: exactMerchantRule.id,
      categoryId: resolvedCategoryId,
      walletId: resolvedWalletId,
      reason: "exact_merchant_rule",
    };
  }

  if (fuzzyMerchantRule && resolvedCategoryId) {
    return {
      tier: "medium",
      confidence: 0.78,
      action: "prefill_confirm",
      matchedRuleId: fuzzyMerchantRule.rule.id,
      categoryId: resolvedCategoryId,
      walletId: resolvedWalletId,
      reason: "fuzzy_merchant_rule",
    };
  }

  if (senderWalletId && resolvedCategoryId && !input.fromAiOnly) {
    return {
      tier: "high",
      confidence: 0.91,
      action: "prefill_confirm",
      categoryId: resolvedCategoryId,
      walletId: resolvedWalletId,
      reason: "sender_rule_and_category",
    };
  }

  if (input.fromAiOnly || !resolvedCategoryId) {
    return {
      tier: "low",
      confidence: 0.55,
      action: "review_inbox",
      categoryId: resolvedCategoryId,
      walletId: resolvedWalletId,
      reason: input.fromAiOnly ? "ai_only_guess" : "missing_category",
    };
  }

  return {
    tier: "medium",
    confidence: 0.75,
    action: "prefill_confirm",
    categoryId: resolvedCategoryId,
    walletId: resolvedWalletId,
    reason: "local_heuristic_match",
  };
}

/**
 * Returns time-aware smart defaults & one-tap recurring templates learned from the user's own history.
 */
export async function getSmartCaptureSuggestions(
  categories: Category[],
  now: Date = new Date(),
): Promise<{
  suggestedCategoryId: string | null;
  suggestedAmount: number | null;
  templates: CaptureTemplate[];
}> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();

  const hour = now.getHours();
  const dayBit = 1 << now.getDay();
  const rows = (await database.getAllAsync(
    "SELECT * FROM capture_patterns ORDER BY frequency DESC, last_logged DESC LIMIT 50",
  )) as any[];

  const catById = new Map(categories.filter((c) => c && !c.deleted).map((c) => [c.id, c]));

  const scored: Array<{ row: any; score: number; cat: Category }> = [];
  for (const r of rows) {
    const cat = catById.get(r.category_id);
    if (!cat || cat.type !== "expense") continue;
    const hDiff = Math.min(Math.abs(hour - Number(r.hour_bucket)), 24 - Math.abs(hour - Number(r.hour_bucket)));
    const hourBoost = hDiff <= 2 ? 3 : hDiff <= 4 ? 1.5 : 0.5;
    const dayBoost = (Number(r.weekday_mask || 0) & dayBit) !== 0 ? 1.5 : 1;
    const score = Number(r.frequency || 1) * hourBoost * dayBoost;
    scored.push({ row: r, score, cat });
  }
  scored.sort((a, b) => b.score - a.score);

  const templates: CaptureTemplate[] = [];
  const seenCats = new Set<string>();
  for (const item of scored) {
    if (templates.length >= 3) break;
    if (seenCats.has(item.cat.id)) continue;
    seenCats.add(item.cat.id);
    templates.push({
      categoryId: item.cat.id,
      categoryName: item.cat.name,
      typicalAmount: fromMinorUnits(Number(item.row.typical_amount_minor || 0)),
      hourBucket: Number(item.row.hour_bucket || 12),
      frequency: Number(item.row.frequency || 1),
    });
  }

  return {
    suggestedCategoryId: templates[0]?.categoryId ?? null,
    suggestedAmount: templates[0]?.typicalAmount ?? null,
    templates,
  };
}

/**
 * Cash Envelope tracker: compares recent ATM cash withdrawals into Cash wallet
 * against logged Cash expenses since that withdrawal.
 */
export async function computeCashEnvelopeStatus(now: Date = new Date()): Promise<CashEnvelopeStatus> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const wallets = await db.wallets.getAllWallets();
  const cashWallet = findPrimaryCashWallet(wallets);
  if (!cashWallet) {
    return {
      hasGap: false,
      cashWalletId: null,
      withdrawnAmount: 0,
      loggedCashSpent: 0,
      unaccountedGap: 0,
      lastAtmDate: null,
      quickReconcileAmounts: [],
    };
  }

  const sevenDaysAgoIso = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const atmRow = (await database.getFirstAsync(
    `SELECT SUM(CAST(ROUND(amount * 100) AS INTEGER)) AS total_in_minor,
            MIN(date) AS first_date,
            MAX(date) AS last_date
     FROM transactions
     WHERE COALESCE(deleted, 0) = 0
       AND type = 'transfer'
       AND to_account_id = ?
       AND date >= ?
       AND date <= ?`,
    [cashWallet.id, sevenDaysAgoIso, now.toISOString()],
  )) as { total_in_minor: number | null; first_date: string | null; last_date: string | null } | null;

  const withdrawnMinor = Number(atmRow?.total_in_minor ?? 0);
  if (withdrawnMinor <= 0 || !atmRow?.first_date) {
    return {
      hasGap: false,
      cashWalletId: cashWallet.id,
      withdrawnAmount: 0,
      loggedCashSpent: 0,
      unaccountedGap: 0,
      lastAtmDate: null,
      quickReconcileAmounts: [],
    };
  }

  const outRow = (await database.getFirstAsync(
    `SELECT COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS total_out_minor
     FROM transactions
     WHERE COALESCE(deleted, 0) = 0
       AND type = 'expense'
       AND COALESCE(NULLIF(account_id, ''), 'default_cash') = ?
       AND date >= ?
       AND date <= ?`,
    [cashWallet.id, atmRow.first_date, now.toISOString()],
  )) as { total_out_minor: number } | null;

  const spentMinor = Number(outRow?.total_out_minor ?? 0);
  const gapMinor = Math.max(0, withdrawnMinor - spentMinor);
  const gap = fromMinorUnits(gapMinor);
  const hasGap = gapMinor >= 10000; // >= 100 EGP unaccounted

  const quickAmounts = hasGap
    ? Array.from(new Set([50, 100, 200, Math.round(gap)].filter((v) => v > 0 && v <= gap)))
    : [];

  return {
    hasGap,
    cashWalletId: cashWallet.id,
    withdrawnAmount: fromMinorUnits(withdrawnMinor),
    loggedCashSpent: fromMinorUnits(spentMinor),
    unaccountedGap: gap,
    lastAtmDate: atmRow.last_date,
    quickReconcileAmounts: quickAmounts,
  };
}

/**
 * Reconciles cash envelope gap by creating an EXPLICIT adjustment expense transaction
 * (never silently mutates historical transactions).
 */
export async function reconcileCashEnvelopeGap(input: {
  amount: number;
  categoryId?: string;
  note?: string;
  now?: Date;
}) {
  const wallets = await db.wallets.getAllWallets();
  const cashWallet = findPrimaryCashWallet(wallets);
  if (!cashWallet) {
    throw new Error("No active Cash wallet available for reconciliation");
  }
  const cleanAmount = normalizeMoney(input.amount);
  if (cleanAmount <= 0) {
    throw new Error("Reconciliation amount must be positive");
  }
  const when = input.now || new Date();
  let resolvedCategoryId = input.categoryId;
  if (!resolvedCategoryId) {
    const cats = await db.categories.getAllCategories();
    const expenseCats = cats.filter((c) => c && !c.deleted && c.type === "expense");
    const existingAdj =
      expenseCats.find((c) => /تسوية|أخرى|اخرى|other/i.test(c.name)) || expenseCats[0];
    if (existingAdj) {
      resolvedCategoryId = existingAdj.id;
    } else {
      const created = await db.categories.createCategory({
        name: "Cash Adjustment",
        type: "expense",
        color: "slate",
        icon: "cash-outline",
        entryCount: 0,
        updatedAt: when.getTime(),
      });
      resolvedCategoryId = created.id;
    }
  }
  return db.transactions.createTransaction({
    amount: cleanAmount,
    type: "expense",
    categoryId: resolvedCategoryId,
    accountId: cashWallet.id,
    description: "Cash adjustment (ATM gap)",
    note: input.note || "Explicit cash reconciliation after ATM withdrawal",
    date: when.toISOString(),
    updatedAt: when.getTime(),
  });
}

// ── Persisted Deduplication & Review Inbox (never stores raw SMS text) ──

export function buildDedupeFingerprint(input: {
  sender?: string;
  reference?: string;
  amount: number;
  type: TransactionType;
  merchant?: string;
  timestampMs: number;
}): { fingerprint: string; amountMinor: number; merchantNorm: string; minuteBucket: number } {
  const amountMinor = toMinorUnits(input.amount);
  const merchantNorm = normalizeMerchantKeyword(input.merchant || "unknown");
  const minuteBucket = Math.floor(input.timestampMs / 60000);

  if (input.sender && input.reference) {
    const cleanRef = input.reference.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    return {
      fingerprint: `ref::${normalizeSenderKey(input.sender)}::${cleanRef}`,
      amountMinor,
      merchantNorm,
      minuteBucket,
    };
  }

  return {
    fingerprint: `fp::${amountMinor}::${input.type}::${merchantNorm}::${minuteBucket}`,
    amountMinor,
    merchantNorm,
    minuteBucket,
  };
}

/**
 * Read-only deduplication check that does NOT burn the fingerprint before confirmation/save.
 * Dismissing a low-confidence detection therefore allows re-delivery without losing the event.
 */
export async function inspectDedupeStatus(input: {
  sender?: string;
  reference?: string;
  amount: number;
  type: TransactionType;
  merchant?: string;
  timestampMs?: number;
}): Promise<{ decision: "unique" | "exact_duplicate" | "possible_duplicate"; fingerprint: string }> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const ts = input.timestampMs ?? Date.now();
  const { fingerprint, amountMinor, merchantNorm } = buildDedupeFingerprint({
    sender: input.sender,
    reference: input.reference,
    amount: input.amount,
    type: input.type,
    merchant: input.merchant,
    timestampMs: ts,
  });

  const exactHit = (await database.getFirstAsync(
    "SELECT fingerprint FROM capture_dedupe WHERE fingerprint = ?",
    [fingerprint],
  )) as { fingerprint?: string } | null;
  if (exactHit && exactHit.fingerprint === fingerprint) {
    return { decision: "exact_duplicate", fingerprint };
  }

  const dayAgo = ts - 24 * 60 * 60 * 1000;
  const recentSame = (await database.getFirstAsync(
    `SELECT fingerprint FROM capture_dedupe
     WHERE amount_minor = ? AND merchant_norm = ? AND created_at >= ? AND fingerprint != ?
     LIMIT 1`,
    [amountMinor, merchantNorm, dayAgo, fingerprint],
  )) as { fingerprint?: string } | null;

  return {
    decision: recentSame && typeof recentSame.fingerprint === "string" ? "possible_duplicate" : "unique",
    fingerprint,
  };
}

/**
 * Atomic INSERT OR IGNORE deduplication check-and-record (zero SELECT-then-INSERT race).
 * Call ONLY when confirming/saving a transaction (or explicitly committing a dedupe slot),
 * so dismissed unconfirmed detections never prematurely burn the fingerprint.
 */
export async function checkAndRecordDedupe(input: {
  source: string;
  sender?: string;
  reference?: string;
  amount: number;
  type: TransactionType;
  merchant?: string;
  timestampMs?: number;
  transactionId?: string;
  proposalId?: string;
}): Promise<{ decision: "unique" | "exact_duplicate" | "possible_duplicate"; fingerprint: string }> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const ts = input.timestampMs ?? Date.now();
  const { fingerprint, amountMinor, merchantNorm, minuteBucket } = buildDedupeFingerprint({
    sender: input.sender,
    reference: input.reference,
    amount: input.amount,
    type: input.type,
    merchant: input.merchant,
    timestampMs: ts,
  });

  // Check if a different fingerprint with same amount + merchant appeared in the last 24h
  // BEFORE inserting so legitimate same-amount repeats survive as `possible_duplicate`.
  const dayAgo = ts - 24 * 60 * 60 * 1000;
  const recentSame = (await database.getFirstAsync(
    `SELECT fingerprint FROM capture_dedupe
     WHERE amount_minor = ? AND merchant_norm = ? AND created_at >= ? AND fingerprint != ?
     LIMIT 1`,
    [amountMinor, merchantNorm, dayAgo, fingerprint],
  )) as { fingerprint?: string } | null;
  const isPossibleDup = Boolean(recentSame && typeof recentSame.fingerprint === "string");

  // Single atomic INSERT OR IGNORE — inspects `changes` directly to eliminate race conditions.
  const insertRes: any = await database.runAsync(
    `INSERT OR IGNORE INTO capture_dedupe
      (fingerprint, source, transaction_id, proposal_id, amount_minor, merchant_norm, minute_bucket, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fingerprint,
      input.source,
      input.transactionId || null,
      input.proposalId || null,
      amountMinor,
      merchantNorm,
      minuteBucket,
      ts,
    ],
  );
  const insertedChanges = Number(insertRes?.changes ?? 0);
  if (insertedChanges === 0) {
    return { decision: "exact_duplicate", fingerprint };
  }

  return {
    decision: isPossibleDup ? "possible_duplicate" : "unique",
    fingerprint,
  };
}

/**
 * Alias for recording a confirmed/saved transaction fingerprint atomically.
 */
export const recordConfirmedDedupe = checkAndRecordDedupe;

/**
 * Deletes a capture-dedupe claim (e.g. after Undo of an auto-saved capture)
 * so the same detection can be delivered again instead of being suppressed
 * forever. No-op for a missing fingerprint.
 */
export async function deleteCaptureDedupe(
  fingerprint: string | null | undefined,
): Promise<void> {
  if (!fingerprint) return;
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  await database.runAsync("DELETE FROM capture_dedupe WHERE fingerprint = ?", [
    fingerprint,
  ]);
}

/** Releases every dedupe claim recorded against a transaction (Undo path). */
export async function deleteCaptureDedupeByTransactionId(
  transactionId: string | null | undefined,
): Promise<void> {
  if (!transactionId) return;
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  await database.runAsync(
    "DELETE FROM capture_dedupe WHERE transaction_id = ?",
    [transactionId],
  );
}

/**
 * Returns the category from an exact learned merchant rule, if one matches
 * and the rule itself carries a category. AI proposal confirmation
 * (chat/live) uses this so confirming an AI guess can never silently
 * overwrite what the user already taught Financy.
 */
export async function exactRuleCategoryId(input: {
  description?: string;
  parsedCategoryId?: string;
  parsedWalletId?: string;
}): Promise<string | undefined> {
  try {
    const norm = normalizeMerchantKeyword(input.description || "");
    if (norm.length < 2) return undefined;
    await DatabaseManager.getInstance().init();
    const database = DatabaseManager.getInstance().getDatabase();
    const rule = (await database.getFirstAsync(
      "SELECT category_id FROM merchant_rules WHERE normalized_keyword = ?",
      [norm],
    )) as { category_id?: string | null } | null;
    return rule?.category_id || undefined;
  } catch {
    return undefined;
  }
}

/**
 * pending_proposals gained sender/reference columns after the v3 DDL
 * shipped. Ensure them idempotently (migration-safe add-column) before
 * use; existing rows keep NULLs and nothing is dropped or rewritten.
 */
let pendingProposalColumnsEnsured = false;
export async function ensurePendingProposalColumns(): Promise<void> {
  if (pendingProposalColumnsEnsured) return;
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const cols = (await database.getAllAsync(
    "PRAGMA table_info(pending_proposals)",
  )) as Array<{ name: string }>;
  if (!cols || cols.length === 0) return; // table not created yet (mock env)
  const existing = new Set(cols.map((c) => c.name));
  for (const name of ["sender", "reference", "budget_id"]) {
    if (!existing.has(name)) {
      await database.execAsync(
        `ALTER TABLE pending_proposals ADD COLUMN ${name} TEXT`,
      );
    }
  }
  pendingProposalColumnsEnsured = true;
}

function mapPendingProposalRow(r: any): PendingProposal {
  return {
    id: r.id,
    source: r.source,
    amount: Number(r.amount || 0),
    currency: r.currency || "EGP",
    foreignCurrency: r.foreign_currency || null,
    type: (r.type || "expense") as TransactionType,
    description: r.description,
    categoryId: r.category_id || null,
    budgetId: r.budget_id || null,
    walletId: r.wallet_id || null,
    toAccountId: r.to_account_id || null,
    confidence: Number(r.confidence || 0.5),
    possibleDuplicate: r.possible_duplicate === 1,
    status: r.status,
    date: r.date,
    createdAt: Number(r.created_at || 0),
    sender: r.sender || null,
    reference: r.reference || null,
  };
}

interface EnqueuePendingProposalInput {
  source: string;
  parsed: ParsedTransaction;
  possibleDuplicate?: boolean;
  now?: number;
}

function buildPendingProposalRow(
  id: string,
  input: EnqueuePendingProposalInput,
): { proposal: PendingProposal; params: Array<string | number | null> } {
  const nowMs = input.now ?? Date.now();
  const dateIso =
    input.parsed.date instanceof Date
      ? input.parsed.date.toISOString()
      : new Date(nowMs).toISOString();
  // NOTE: rawText is intentionally NEVER persisted to SQLite (Privacy Guardrail #3).
  const safeDescription = (input.parsed.entityName || input.parsed.description || "عملية للمراجعة").slice(0, 120);
  const proposal: PendingProposal = {
    id,
    source: input.source,
    amount: normalizeMoney(input.parsed.amount || 0),
    currency: input.parsed.currency || "EGP",
    foreignCurrency: input.parsed.isForeignCurrency ? input.parsed.currency || "FOREIGN" : null,
    type: input.parsed.type || "expense",
    description: safeDescription,
    categoryId: input.parsed.categoryId || null,
    budgetId: input.parsed.budgetId || null,
    walletId: input.parsed.accountId || null,
    toAccountId: input.parsed.toAccountId || null,
    confidence: input.parsed.confidence ?? 0.5,
    possibleDuplicate: Boolean(input.possibleDuplicate),
    status: "pending",
    date: dateIso,
    createdAt: nowMs,
    sender: input.parsed.sender || null,
    reference: input.parsed.reference || null,
  };
  return {
    proposal,
    params: [
      proposal.id,
      proposal.source,
      proposal.amount,
      proposal.currency,
      proposal.foreignCurrency,
      proposal.type,
      proposal.description,
      proposal.categoryId,
      proposal.budgetId,
      proposal.walletId,
      proposal.toAccountId,
      proposal.confidence,
      proposal.possibleDuplicate ? 1 : 0,
      proposal.date,
      proposal.createdAt,
      proposal.sender,
      proposal.reference,
    ],
  };
}

const INSERT_PENDING_PROPOSAL_SQL = `INSERT INTO pending_proposals
      (id, source, amount, currency, foreign_currency, type, description, category_id, budget_id, wallet_id, to_account_id, confidence, possible_duplicate, status, date, created_at, sender, reference)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`;

export async function enqueuePendingProposal(
  input: EnqueuePendingProposalInput,
): Promise<PendingProposal> {
  await ensurePendingProposalColumns();
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const { proposal, params } = buildPendingProposalRow(generateId(), input);
  await database.runAsync(INSERT_PENDING_PROPOSAL_SQL, params);
  return proposal;
}

/**
 * Idempotent pending enqueue for capture paths that can fire twice for one
 * user action (widget headless tap + foreground queue drain). The dedupe
 * claim and the pending_proposals insert commit in ONE SQLite transaction,
 * so a retry can neither duplicate the proposal nor lose it. This never
 * writes a transaction row: the proposal still needs explicit user confirm
 * (owner hard rule — nothing auto-saves).
 */
export async function enqueuePendingProposalIdempotent(
  input: EnqueuePendingProposalInput & { dedupeFingerprint: string },
): Promise<{ proposal: PendingProposal; duplicate: boolean }> {
  await ensurePendingProposalColumns();
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const { proposal, params } = buildPendingProposalRow(generateId(), input);

  await database.execAsync("BEGIN IMMEDIATE;");
  try {
    const claim: any = await database.runAsync(
      `INSERT OR IGNORE INTO capture_dedupe
        (fingerprint, source, transaction_id, proposal_id, amount_minor, merchant_norm, minute_bucket, created_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
      [
        input.dedupeFingerprint,
        input.source,
        proposal.id,
        toMinorUnits(proposal.amount),
        normalizeMerchantKeyword(proposal.description),
        Math.floor(proposal.createdAt / 60000),
        proposal.createdAt,
      ],
    );
    if (Number(claim?.changes ?? 0) === 0) {
      const existing = (await database.getFirstAsync(
        "SELECT proposal_id, transaction_id FROM capture_dedupe WHERE fingerprint = ?",
        [input.dedupeFingerprint],
      )) as { proposal_id?: string | null; transaction_id?: string | null } | null;
      await database.execAsync("ROLLBACK;");
      // Legacy claims (pre-confirm-rule widget saves) stored a transaction_id;
      // surface that id as the proposal id so callers can still dedupe/ack.
      const existingId = existing?.proposal_id || existing?.transaction_id || proposal.id;
      return { proposal: { ...proposal, id: existingId }, duplicate: true };
    }
    await database.runAsync(INSERT_PENDING_PROPOSAL_SQL, params);
    await database.execAsync("COMMIT;");
    return { proposal, duplicate: false };
  } catch (err) {
    await database.execAsync("ROLLBACK;").catch(() => {});
    throw err;
  }
}

export async function listPendingProposals(): Promise<PendingProposal[]> {
  await ensurePendingProposalColumns();
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT * FROM pending_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 50",
  )) as any[];
  return rows.map(mapPendingProposalRow);
}

export async function resolvePendingProposal(
  id: string,
  status: "approved" | "dismissed",
): Promise<boolean> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  // Conditional: only a still-pending proposal can be resolved, so a stale
  // second surface cannot re-resolve (and re-create) an approved item.
  const result: any = await database.runAsync(
    "UPDATE pending_proposals SET status = ? WHERE id = ? AND status = 'pending'",
    [status, id],
  );
  return Number(result?.changes ?? 0) > 0;
}

export async function getPendingProposalStatus(
  id: string,
): Promise<"pending" | "approved" | "dismissed" | null> {
  if (!id) return null;
  await ensurePendingProposalColumns();
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const row = (await database.getFirstAsync(
    "SELECT status FROM pending_proposals WHERE id = ? LIMIT 1",
    [id],
  )) as { status?: string } | null;
  if (
    row?.status === "pending" ||
    row?.status === "approved" ||
    row?.status === "dismissed"
  ) {
    return row.status;
  }
  return null;
}

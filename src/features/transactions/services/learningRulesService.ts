import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import { Budget, Category, ParsedTransaction, TransactionType, WalletAccount } from "../../../shared/types";
import { fromMinorUnits, generateId, normalizeMoney, toMinorUnits } from "../../../shared/utils";
import { findPrimaryCashWallet } from "../../wallets/services/widgetDataService";

export interface MerchantRule {
  id: string;
  normalizedKeyword: string;
  displayKeyword: string;
  categoryId: string | null;
  walletId: string | null;
  hitCount: number;
  lastUsed: number;
  source: "learned" | "manual";
}

export interface SenderRule {
  id: string;
  normalizedSender: string;
  walletId: string | null;
  defaultCategoryId: string | null;
  hitCount: number;
  updatedAt: number;
}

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
  walletId: string | null;
  toAccountId: string | null;
  confidence: number;
  possibleDuplicate: boolean;
  status: "pending" | "approved" | "dismissed";
  date: string;
  createdAt: number;
}

export interface ConfidenceDecision {
  tier: "high" | "medium" | "low";
  confidence: number;
  action: "auto_save_with_undo" | "prefill_confirm" | "review_inbox";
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
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(
      /(?<![\p{L}\p{N}])(?:تحويل|الي|من|عند|في|ب|جنيه|جنيهات|egp|le|pos|paymob|fawry)(?![\p{L}\p{N}])/giu,
      " ",
    )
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
      await database.runAsync(
        `INSERT INTO sender_rules (id, normalized_sender, wallet_id, default_category_id, hit_count, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(normalized_sender) DO UPDATE SET
           wallet_id = COALESCE(excluded.wallet_id, sender_rules.wallet_id),
           default_category_id = COALESCE(excluded.default_category_id, sender_rules.default_category_id),
           hit_count = sender_rules.hit_count + 1,
           updated_at = excluded.updated_at`,
        [generateId(), normSender, safeWalletId, input.categoryId || null, now],
      );
    }
  }

  const display = (input.merchant || "").trim();
  const norm = normalizeMerchantKeyword(display);
  if (!norm || norm.length < 2) return null;

  const incomingSource = input.source || "learned";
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
      lastUsed: now,
      source: "manual",
    };
  }

  const id = existing?.id || generateId();
  await database.runAsync(
    `INSERT INTO merchant_rules (id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count, last_used, source)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)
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
    lastUsed: Number(saved?.last_used || now),
    source: (saved?.source as "learned" | "manual") || incomingSource,
  };
}

export async function getAllMerchantRules(): Promise<MerchantRule[]> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT * FROM merchant_rules ORDER BY hit_count DESC, last_used DESC",
  )) as any[];
  return rows.map((r) => ({
    id: r.id,
    normalizedKeyword: r.normalized_keyword,
    displayKeyword: r.display_keyword,
    categoryId: r.category_id || null,
    walletId: r.wallet_id || null,
    hitCount: Number(r.hit_count || 0),
    lastUsed: Number(r.last_used || 0),
    source: r.source === "manual" ? "manual" : "learned",
  }));
}

export async function deleteMerchantRule(id: string): Promise<void> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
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
    lastUsed: now,
    source: "manual",
  };
}

export async function upsertSenderRule(input: {
  id?: string;
  sender: string;
  walletId?: string | null;
  defaultCategoryId?: string | null;
  now?: number;
}): Promise<SenderRule | null> {
  const normSender = normalizeSenderKey(input.sender);
  if (normSender.length < 2) return null;

  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const now = input.now ?? Date.now();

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

  if (input.id) {
    await database.runAsync(
      `UPDATE sender_rules
       SET normalized_sender = ?, wallet_id = ?, default_category_id = ?, updated_at = ?
       WHERE id = ?`,
      [normSender, safeWalletId, input.defaultCategoryId || null, now, input.id],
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
        updatedAt: Number(updated.updated_at || now),
      };
    }
  }

  const id = generateId();
  await database.runAsync(
    `INSERT INTO sender_rules (id, normalized_sender, wallet_id, default_category_id, hit_count, updated_at)
     VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT(normalized_sender) DO UPDATE SET
       wallet_id = excluded.wallet_id,
       default_category_id = excluded.default_category_id,
       updated_at = excluded.updated_at`,
    [id, normSender, safeWalletId, input.defaultCategoryId || null, now],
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
    updatedAt: Number(saved?.updated_at || now),
  };
}

export async function getAllSenderRules(): Promise<SenderRule[]> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT * FROM sender_rules ORDER BY hit_count DESC, updated_at DESC",
  )) as any[];
  return rows.map((r) => ({
    id: r.id,
    normalizedSender: r.normalized_sender,
    walletId: r.wallet_id || null,
    defaultCategoryId: r.default_category_id || null,
    hitCount: Number(r.hit_count || 0),
    updatedAt: Number(r.updated_at || 0),
  }));
}

export async function deleteSenderRule(id: string): Promise<void> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  await database.runAsync("DELETE FROM sender_rules WHERE id = ?", [id]);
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
 * - Exact merchant rule match -> high (0.95, auto_save_with_undo)
 * - Exact sender rule match -> high/medium depending on category
 * - Fuzzy merchant rule match -> medium (0.78, prefill_confirm)
 * - AI-only / unknown -> low (<= 0.60, review_inbox)
 * Foreign currency NEVER auto-saves.
 */
export async function resolveWithLearnedRules(input: {
  description?: string;
  sender?: string;
  isForeignCurrency?: boolean;
  parsedCategoryId?: string;
  parsedWalletId?: string;
  fromAiOnly?: boolean;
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

  if (exactMerchantRule && resolvedCategoryId) {
    return {
      tier: "high",
      confidence: 0.95,
      action: "auto_save_with_undo",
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
      action: "auto_save_with_undo",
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

export async function enqueuePendingProposal(input: {
  source: string;
  parsed: ParsedTransaction;
  possibleDuplicate?: boolean;
  now?: number;
}): Promise<PendingProposal> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const id = generateId();
  const nowMs = input.now ?? Date.now();
  const dateIso =
    input.parsed.date instanceof Date
      ? input.parsed.date.toISOString()
      : new Date(nowMs).toISOString();

  // NOTE: rawText is intentionally NEVER persisted to SQLite (Privacy Guardrail #3).
  const safeDescription = (input.parsed.entityName || input.parsed.description || "عملية للمراجعة").slice(0, 120);

  await database.runAsync(
    `INSERT INTO pending_proposals
      (id, source, amount, currency, foreign_currency, type, description, category_id, wallet_id, to_account_id, confidence, possible_duplicate, status, date, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [
      id,
      input.source,
      normalizeMoney(input.parsed.amount || 0),
      input.parsed.currency || "EGP",
      input.parsed.isForeignCurrency ? input.parsed.currency || "FOREIGN" : null,
      input.parsed.type || "expense",
      safeDescription,
      input.parsed.categoryId || null,
      input.parsed.accountId || null,
      input.parsed.toAccountId || null,
      input.parsed.confidence ?? 0.5,
      input.possibleDuplicate ? 1 : 0,
      dateIso,
      nowMs,
    ],
  );

  return {
    id,
    source: input.source,
    amount: normalizeMoney(input.parsed.amount || 0),
    currency: input.parsed.currency || "EGP",
    foreignCurrency: input.parsed.isForeignCurrency ? input.parsed.currency || "FOREIGN" : null,
    type: input.parsed.type || "expense",
    description: safeDescription,
    categoryId: input.parsed.categoryId || null,
    walletId: input.parsed.accountId || null,
    toAccountId: input.parsed.toAccountId || null,
    confidence: input.parsed.confidence ?? 0.5,
    possibleDuplicate: Boolean(input.possibleDuplicate),
    status: "pending",
    date: dateIso,
    createdAt: nowMs,
  };
}

export async function listPendingProposals(): Promise<PendingProposal[]> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT * FROM pending_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 50",
  )) as any[];
  return rows.map((r) => ({
    id: r.id,
    source: r.source,
    amount: Number(r.amount || 0),
    currency: r.currency || "EGP",
    foreignCurrency: r.foreign_currency || null,
    type: (r.type || "expense") as TransactionType,
    description: r.description,
    categoryId: r.category_id || null,
    walletId: r.wallet_id || null,
    toAccountId: r.to_account_id || null,
    confidence: Number(r.confidence || 0.5),
    possibleDuplicate: r.possible_duplicate === 1,
    status: r.status,
    date: r.date,
    createdAt: Number(r.created_at || 0),
  }));
}

export async function resolvePendingProposal(
  id: string,
  status: "approved" | "dismissed",
): Promise<void> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  await database.runAsync("UPDATE pending_proposals SET status = ? WHERE id = ?", [status, id]);
}

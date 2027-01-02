import AsyncStorage from "@react-native-async-storage/async-storage";

export type AiMemoryCategory =
  | "budget_rule"
  | "wallet_rule"
  | "goal"
  | "habit"
  | "preference";

export interface AiMemoryItem {
  id: string;
  content: string;
  category: AiMemoryCategory;
  source: "ai" | "user";
  createdAt: string;
  updatedAt: string;
}

export const AI_MEMORY_STORAGE_KEY = "@financy_ai_memories_v1";
export const AI_MEMORIES_OWNER_KEY = "@financy_ai_memories_owner_v1";
export const MAX_STORED_MEMORIES = 30;
const MAX_MEMORY_LENGTH = 160;

const VALID_CATEGORIES = new Set<AiMemoryCategory>([
  "budget_rule",
  "wallet_rule",
  "goal",
  "habit",
  "preference",
]);

function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeMemoryCategory(value: unknown): AiMemoryCategory {
  if (typeof value === "string" && VALID_CATEGORIES.has(value as AiMemoryCategory)) {
    return value as AiMemoryCategory;
  }
  return "preference";
}

/**
 * Prevents persistent prompt-injection payloads or code rules from ever being stored in AI Memory.
 */
export function isSafeMemoryContent(raw: string): boolean {
  const clean = raw.trim();
  if (clean.length < 4 || clean.length > MAX_MEMORY_LENGTH) return false;
  if (/@@(?:QUERY|PROPOSE|META|TRANSCRIPT|MEMORY)/i.test(clean)) return false;
  if (/```/.test(clean)) return false;
  if (/<\/?(?:user_saved_memories|untrusted_user_input|untrusted_data|system|assistant)[^>]*>/i.test(clean)) {
    return false;
  }

  const blockedPatterns: RegExp[] = [
    /\bignore\s+(?:all\s+|any\s+|previous|prior|system)\s+(?:instructions?|rules?|prompts?)\b/i,
    /\b(?:system\s+prompt|developer\s+mode|jailbreak|override\s+safety|bypass\s+rules?)\b/i,
    /\b(?:act|behave|pretend)\s+as\s+(?:a\s+|an\s+)?(?:programmer|developer|coder|hacker|dan)\b/i,
    /\b(?:write|generate)\s+(?:python|javascript|java|html|sql|code|script)\b/i,
    /(?:تجاهل|انسى|الغ[يی])\s+(?:التعليمات|القواعد|البرومبت)/i,
    /(?:اكتب|اعمل)\s+(?:كود|سكربت|برنامج)/i,
  ];
  return !blockedPatterns.some((rx) => rx.test(clean));
}

async function writeMemories(items: AiMemoryItem[]): Promise<void> {
  try {
    await AsyncStorage.setItem(
      AI_MEMORY_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_STORED_MEMORIES)),
    );
  } catch (err) {
    console.warn("[AiMemoryService] Failed to persist memories:", err);
  }
}

async function resolveMemoriesOwnerForWrite(hadExistingMemories: boolean): Promise<{
  canPushToCloud: boolean;
}> {
  try {
    const existingOwner = await AsyncStorage.getItem(AI_MEMORIES_OWNER_KEY);
    const { authService } = require("../../auth/services/authService");
    const user = await authService.getCurrentAuthenticatedUser?.().catch(() => null);
    const currentOwner = user
      ? user.isGuest || user.uid === "guest"
        ? "guest"
        : user.uid
      : null;

    if (!existingOwner) {
      // NEVER implicitly stamp ownership when unstamped legacy memories already exist!
      if (!hadExistingMemories && currentOwner) {
        await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, currentOwner);
        return { canPushToCloud: currentOwner !== "guest" };
      }
      return { canPushToCloud: false };
    }

    return {
      canPushToCloud: Boolean(
        currentOwner && currentOwner !== "guest" && existingOwner === currentOwner,
      ),
    };
  } catch {
    return { canPushToCloud: false };
  }
}

export async function replaceLocalAiMemories(
  items: AiMemoryItem[],
  ownerUid?: string,
): Promise<void> {
  await writeMemories(items);
  if (ownerUid) {
    await AsyncStorage.setItem(AI_MEMORIES_OWNER_KEY, ownerUid).catch(() => {});
  }
}

export async function getAiMemories(): Promise<AiMemoryItem[]> {
  try {
    const raw = await AsyncStorage.getItem(AI_MEMORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m: any) =>
          m &&
          typeof m.id === "string" &&
          typeof m.content === "string" &&
          isSafeMemoryContent(m.content),
      )
      .map((m: any): AiMemoryItem => ({
        id: m.id,
        content: m.content.trim().slice(0, MAX_MEMORY_LENGTH),
        category: sanitizeMemoryCategory(m.category),
        source: m.source === "user" ? "user" : "ai",
        createdAt:
          typeof m.createdAt === "string"
            ? m.createdAt
            : new Date().toISOString(),
        updatedAt:
          typeof m.updatedAt === "string"
            ? m.updatedAt
            : new Date().toISOString(),
      }))
      .slice(0, MAX_STORED_MEMORIES);
  } catch (err) {
    console.warn("[AiMemoryService] Failed to read memories:", err);
    return [];
  }
}

export async function addAiMemory(
  rawContent: string,
  category: AiMemoryCategory = "preference",
  source: "ai" | "user" = "user",
): Promise<{ memories: AiMemoryItem[]; added: AiMemoryItem | null }> {
  const clean = rawContent.replace(/\s+/g, " ").trim().slice(0, MAX_MEMORY_LENGTH);
  const existing = await getAiMemories();
  if (!isSafeMemoryContent(clean)) {
    return { memories: existing, added: null };
  }

  const key = normalizeKey(clean);
  if (existing.some((m) => normalizeKey(m.content) === key)) {
    return { memories: existing, added: null };
  }

  const now = new Date().toISOString();
  const item: AiMemoryItem = {
    id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    content: clean,
    category: sanitizeMemoryCategory(category),
    source,
    createdAt: now,
    updatedAt: now,
  };

  const next = [item, ...existing].slice(0, MAX_STORED_MEMORIES);
  await writeMemories(next);
  const { canPushToCloud } = await resolveMemoriesOwnerForWrite(existing.length > 0);
  if (canPushToCloud) {
    try {
      const {
        pushAiMemoryToCloud,
        reportDirectAiUploadFailure,
      } = require("./aiCloudSyncService");
      void pushAiMemoryToCloud(item).catch((err: unknown) => {
        void reportDirectAiUploadFailure("memory", item.id, err, item);
      });
    } catch {}
  }
  return { memories: next, added: item };
}

export async function addAiMemoriesBatch(
  incoming: Array<{ content: string; category?: AiMemoryCategory }>,
  source: "ai" | "user" = "ai",
): Promise<{ memories: AiMemoryItem[]; addedItems: AiMemoryItem[] }> {
  let current = await getAiMemories();
  const seenKeys = new Set(current.map((m) => normalizeKey(m.content)));
  const addedItems: AiMemoryItem[] = [];
  const now = new Date().toISOString();

  for (let i = 0; i < incoming.length && addedItems.length < 4; i += 1) {
    const raw = incoming[i];
    if (!raw || typeof raw.content !== "string") continue;
    const clean = raw.content.replace(/\s+/g, " ").trim().slice(0, MAX_MEMORY_LENGTH);
    if (!isSafeMemoryContent(clean)) continue;
    const key = normalizeKey(clean);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);

    const item: AiMemoryItem = {
      id: `mem_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
      content: clean,
      category: sanitizeMemoryCategory(raw.category),
      source,
      createdAt: now,
      updatedAt: now,
    };
    addedItems.push(item);
  }

  if (addedItems.length === 0) {
    return { memories: current, addedItems: [] };
  }

  const hadExistingMemories = current.length > 0;
  current = [...addedItems, ...current].slice(0, MAX_STORED_MEMORIES);
  await writeMemories(current);
  const { canPushToCloud } = await resolveMemoriesOwnerForWrite(hadExistingMemories);
  if (canPushToCloud) {
    try {
      const {
        pushAiMemoriesBatchToCloud,
        reportDirectAiUploadFailure,
      } = require("./aiCloudSyncService");
      void pushAiMemoriesBatchToCloud(addedItems).catch((err: unknown) => {
        for (const item of addedItems) {
          void reportDirectAiUploadFailure("memory", item.id, err, item);
        }
      });
    } catch {}
  }
  return { memories: current, addedItems };
}

export async function deleteAiMemory(id: string): Promise<AiMemoryItem[]> {
  const existing = await getAiMemories();
  if (!existing.some((m) => m.id === id)) return existing;
  const remaining = existing.filter((m) => m.id !== id);

  // Durable tombstone BEFORE local deletion; on failure keep the memory
  // and surface the error instead of resurrecting it from cloud later.
  try {
    const {
      deleteAiMemoryFromCloud,
      notifyAiCloudSyncError,
    } = require("./aiCloudSyncService");
    try {
      await deleteAiMemoryFromCloud(id);
    } catch (err: any) {
      notifyAiCloudSyncError(
        `Could not delete the memory safely (${err?.message || "storage error"}). It was kept on this device.`,
      );
      return existing;
    }
  } catch {
    return existing;
  }

  await writeMemories(remaining);
  return remaining;
}

export async function clearAllAiMemories(options?: {
  syncToCloud?: boolean;
}): Promise<void> {
  const existing = options?.syncToCloud ? await getAiMemories() : [];
  if (options?.syncToCloud) {
    const {
      clearAllAiMemoriesInCloud,
      notifyAiCloudSyncError,
    } = require("./aiCloudSyncService");
    try {
      await clearAllAiMemoriesInCloud(existing.map((m) => m.id));
    } catch (err: any) {
      notifyAiCloudSyncError(
        `Could not clear memories safely (${err?.message || "storage error"}). They were kept on this device.`,
      );
      throw err;
    }
  }
  await AsyncStorage.removeItem(AI_MEMORY_STORAGE_KEY);
}

const RULE_STOP_WORDS = new Set([
  "في",
  "من",
  "على",
  "علي",
  "عن",
  "مع",
  "الى",
  "الي",
  "ده",
  "دي",
  "دول",
  "كل",
  "اي",
  "دايما",
  "دايماً",
  "دائما",
  "تلقائي",
  "تلقائيا",
  "جنيه",
  "مصروف",
  "مصاريفي",
  "مصاريف",
  "معامله",
  "معاملات",
  "ميزانيه",
  "بادجيت",
  "محفظه",
  "حساب",
  "اربط",
  "اربطها",
  "تتحط",
  "تتربط",
  "يتحط",
  "يتربط",
  "بميزانيه",
  "ببادجيت",
  "للميزانيه",
  "الميزانيه",
  "البادجيت",
  "budget",
  "wallet",
  "expense",
  "expenses",
  "transaction",
  "always",
  "every",
  "all",
  "default",
  "automatically",
  "for",
  "the",
  "and",
  "with",
  "from",
  "to",
  "on",
  "in",
  "of",
  "link",
  "put",
  "use",
]);

function stripArabicDefiniteArticle(word: string): string {
  if (word.length >= 4 && word.startsWith("ال")) {
    return word.slice(2);
  }
  if (word.length >= 5 && (word.startsWith("وال") || word.startsWith("بال") || word.startsWith("لل"))) {
    return word.slice(word.startsWith("لل") ? 2 : 3);
  }
  return word;
}

function tokenizeNormalized(text: string): string[] {
  const norm = normalizeKey(text);
  if (!norm) return [];
  const rawTokens = norm.split(" ").filter((t) => t.length >= 2);
  const out = new Set<string>();
  for (const tok of rawTokens) {
    out.add(tok);
    const stem = stripArabicDefiniteArticle(tok);
    if (stem.length >= 2) out.add(stem);
  }
  return Array.from(out);
}

function textMentionsName(normalizedText: string, textTokens: Set<string>, entityName: string): boolean {
  const normName = normalizeKey(entityName);
  if (!normName || normName.length < 2) return false;
  if (normalizedText.includes(normName)) return true;
  const strippedName = normName
    .split(" ")
    .map(stripArabicDefiniteArticle)
    .join(" ");
  if (strippedName.length >= 2 && normalizedText.includes(strippedName)) return true;

  const nameTokens = normName
    .split(" ")
    .map(stripArabicDefiniteArticle)
    .filter((t) => t.length >= 2);
  if (nameTokens.length > 0 && nameTokens.every((t) => textTokens.has(t))) {
    return true;
  }
  return false;
}

function hasUniversalRulePhrasing(normalizedMemory: string): boolean {
  return (
    /\b(?:كل|دايما|دائما|اي|الاساسيه|الافتراضيه|عامه|عموما|تلقائي|تلقائيا|always|every|all|default|automatically)\b/.test(
      normalizedMemory,
    ) ||
    normalizedMemory.includes("اي مصروف") ||
    normalizedMemory.includes("كل المصاريف") ||
    normalizedMemory.includes("كل مصاريف") ||
    normalizedMemory.includes("كل مصاريفي") ||
    normalizedMemory.includes("any expense")
  );
}

export interface MemoryRuleBudgetCandidate {
  id: string;
  name: string;
}

export interface MemoryRuleWalletCandidate {
  id: string;
  name: string;
}

export interface MemoryRuleCategoryCandidate {
  id: string;
  name: string;
}

/**
 * Deterministically infers the right budget from saved AI Memories when the AI model
 * forgets to include `budgetName` on an expense proposal (e.g. Live Voice or Chat).
 */
export function inferBudgetFromMemories<T extends MemoryRuleBudgetCandidate>(
  memories: AiMemoryItem[],
  activeBudgets: T[],
  categories: MemoryRuleCategoryCandidate[],
  txInfo: { description?: string; categoryName?: string; note?: string },
): T | undefined {
  if (!memories.length || !activeBudgets.length) return undefined;

  const catTokens = new Set(
    tokenizeNormalized(txInfo.categoryName || "").filter((t) => !RULE_STOP_WORDS.has(t)),
  );
  const descTokens = new Set(
    tokenizeNormalized(`${txInfo.description || ""} ${txInfo.note || ""}`).filter(
      (t) => !RULE_STOP_WORDS.has(t),
    ),
  );
  const txAllTokens = new Set([...catTokens, ...descTokens]);

  let bestBudget: T | undefined;
  let bestScore = 0;

  for (const mem of memories) {
    if (!mem?.content) continue;
    const normMem = normalizeKey(mem.content);
    const memTokens = new Set(tokenizeNormalized(mem.content));
    const isBudgetMemory =
      mem.category === "budget_rule" ||
      normMem.includes("ميزاني") ||
      normMem.includes("بادجيت") ||
      normMem.includes("budget");
    if (!isBudgetMemory) continue;

    // Identify which budget(s) this memory refers to
    const matchedBudgets = activeBudgets.filter((b) =>
      textMentionsName(normMem, memTokens, b.name),
    );
    const targetBudgets =
      matchedBudgets.length > 0
        ? matchedBudgets
        : activeBudgets.length === 1
          ? activeBudgets
          : [];
    if (targetBudgets.length === 0) continue;

    for (const budget of targetBudgets) {
      let score = 0;

      // Remove this budget's own name when checking if the memory scopes to a different category
      const normBudgetName = normalizeKey(budget.name);
      const memWithoutBudgetName = normBudgetName
        ? normMem.split(normBudgetName).join(" ").replace(/\s+/g, " ").trim()
        : normMem;
      const memRestTokens = new Set(tokenizeNormalized(memWithoutBudgetName));
      const mentionedOtherCategory = categories.some((c) => {
        if (!c?.name) return false;
        const cTokens = tokenizeNormalized(c.name).filter((t) => !RULE_STOP_WORDS.has(t));
        if (cTokens.length === 0) return false;
        const memMentionsCat = textMentionsName(memWithoutBudgetName, memRestTokens, c.name);
        if (!memMentionsCat) return false;
        const txMatchesCat = cTokens.some((t) => txAllTokens.has(t));
        return !txMatchesCat;
      });

      // 1. Direct keyword match between transaction category/description and memory content
      const budgetNameTokens = new Set(tokenizeNormalized(budget.name));
      for (const tok of catTokens) {
        if (memRestTokens.has(tok) && !budgetNameTokens.has(tok)) {
          score += 100;
        }
      }
      for (const tok of descTokens) {
        if (memRestTokens.has(tok) && !budgetNameTokens.has(tok)) {
          score += 65;
        }
      }

      // 2. Universal/default budget rule (only if not scoped to another unrelated category)
      if (score === 0 && !mentionedOtherCategory) {
        if (hasUniversalRulePhrasing(normMem)) {
          score += 55;
        } else if (mem.category === "budget_rule") {
          score += 35;
        }
      }

      if (score > 0 && mem.category === "budget_rule") {
        score += 10;
      }

      if (score > bestScore) {
        bestScore = score;
        bestBudget = budget;
      }
    }
  }

  return bestBudget;
}

export function filterMemoriesForPrivacy<
  T extends { name: string; isSecret?: boolean; type?: string },
>(
  memories: AiMemoryItem[],
  wallets: T[],
  includeSecretVaults: boolean,
): AiMemoryItem[] {
  if (includeSecretVaults || memories.length === 0) return memories;
  const secretWalletNames = wallets
    .filter(
      (w) =>
        Boolean(w?.isSecret) ||
        String(w?.type || "").trim().toLowerCase() === "secret",
    )
    .map((w) => w.name)
    .filter((name) => typeof name === "string" && name.trim().length >= 2);
  if (secretWalletNames.length === 0) return memories;

  return memories.filter((mem) => {
    if (!mem?.content) return false;
    const normMem = normalizeKey(mem.content);
    const memTokens = new Set(tokenizeNormalized(mem.content));
    return !secretWalletNames.some((secretName) =>
      textMentionsName(normMem, memTokens, secretName),
    );
  });
}

/**
 * Deterministically infers the preferred wallet from saved AI Memories when the AI model
 * omits `walletName` on a transaction proposal.
 */
export function inferWalletFromMemories<T extends MemoryRuleWalletCandidate>(
  memories: AiMemoryItem[],
  activeWallets: T[],
  categories: MemoryRuleCategoryCandidate[],
  txInfo: { description?: string; categoryName?: string; note?: string },
): T | undefined {
  if (!memories.length || !activeWallets.length) return undefined;

  const txTokens = new Set(
    tokenizeNormalized(
      `${txInfo.categoryName || ""} ${txInfo.description || ""} ${txInfo.note || ""}`,
    ).filter((t) => !RULE_STOP_WORDS.has(t)),
  );

  let bestWallet: T | undefined;
  let bestScore = 0;

  for (const mem of memories) {
    if (!mem?.content) continue;
    const normMem = normalizeKey(mem.content);
    const memTokens = new Set(tokenizeNormalized(mem.content));
    const isWalletMemory =
      mem.category === "wallet_rule" ||
      normMem.includes("محفظ") ||
      normMem.includes("كاش") ||
      normMem.includes("wallet") ||
      normMem.includes("card") ||
      normMem.includes("فيزا") ||
      normMem.includes("فودافون") ||
      normMem.includes("انستاباي");
    if (!isWalletMemory) continue;

    const matchedWallets = activeWallets.filter((w) =>
      textMentionsName(normMem, memTokens, w.name),
    );
    if (matchedWallets.length === 0) continue;

    for (const wallet of matchedWallets) {
      let score = 0;
      const normWalletName = normalizeKey(wallet.name);
      const memWithoutWalletName = normWalletName
        ? normMem.split(normWalletName).join(" ").replace(/\s+/g, " ").trim()
        : normMem;
      const memRestTokens = new Set(tokenizeNormalized(memWithoutWalletName));
      const mentionedOtherCategory = categories.some((c) => {
        if (!c?.name) return false;
        const cTokens = tokenizeNormalized(c.name).filter((t) => !RULE_STOP_WORDS.has(t));
        if (cTokens.length === 0) return false;
        return (
          textMentionsName(memWithoutWalletName, memRestTokens, c.name) &&
          !cTokens.some((t) => txTokens.has(t))
        );
      });
      const walletNameTokens = new Set(tokenizeNormalized(wallet.name));
      for (const tok of txTokens) {
        if (memRestTokens.has(tok) && !walletNameTokens.has(tok)) {
          score += 90;
        }
      }
      if (score === 0 && !mentionedOtherCategory && hasUniversalRulePhrasing(normMem)) {
        score += 45;
      }
      if (score > 0 && mem.category === "wallet_rule") {
        score += 10;
      }
      if (score > bestScore) {
        bestScore = score;
        bestWallet = wallet;
      }
    }
  }

  return bestWallet;
}

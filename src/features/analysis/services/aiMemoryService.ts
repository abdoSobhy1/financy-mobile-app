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

const AI_MEMORY_STORAGE_KEY = "@financy_ai_memories_v1";
const MAX_STORED_MEMORIES = 30;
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

  current = [...addedItems, ...current].slice(0, MAX_STORED_MEMORIES);
  await writeMemories(current);
  return { memories: current, addedItems };
}

export async function deleteAiMemory(id: string): Promise<AiMemoryItem[]> {
  const existing = await getAiMemories();
  const remaining = existing.filter((m) => m.id !== id);
  await writeMemories(remaining);
  return remaining;
}

export async function clearAllAiMemories(): Promise<void> {
  try {
    await AsyncStorage.removeItem(AI_MEMORY_STORAGE_KEY);
  } catch {
  }
}

/**
 * Gemini Quota & Multi-Model Service
 *
 * Manages daily rate-limit tracking (persisted per local day) and session-only
 * overload/pressure fallback (in-memory only, resets on app restart) for Google Gemini.
 *
 * Canonical model ranking (smartest -> least smart):
 * 1. gemini-4-hydrogen
 * 2. gemini-helium
 * 3. gemini-3.8-flash
 * 4. gemini-3.6-flash
 * 5. gemini-3-flash
 * 6. gemini-3.5-flash-lite
 * 7. gemini-3.1-flash-lite
 * 8. gemini-2.5-flash
 * 9. gemini-2.5-flash-lite
 * 10. gemma-4-31b
 * 11. gemma-4-26b
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/**
 * Single canonical ranking from smartest to least smart.
 * Used for overload and quota fallback routing across the app.
 */
export const GEMINI_MODEL_RANKING = [
  "gemini-4-hydrogen",
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemma-4-31b",
  "gemma-4-26b",
] as const;

export const GEMINI_FALLBACK_MODELS = GEMINI_MODEL_RANKING;

export const HIGH_QUOTA_BACKGROUND_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemma-4-31b",
  "gemma-4-26b",
] as const;

export const GEMINI_TTS_FALLBACK_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-3.1-flash-tts",
  "gemini-2.5-flash-preview-tts",
  "gemini-2.5-flash-tts",
] as const;

export type GeminiModelName = (typeof GEMINI_FALLBACK_MODELS)[number] | string;

export interface ModelQuotaMeta {
  name: string;
  label: string;
  rpm?: number;
  rpd?: number;
  tpm?: string;
  isGenerous: boolean;
  /** True when RPM/RPD/TPM values are an owner-confirmed approximation, not officially measured. */
  isApproximateQuota?: boolean;
}

export const GEMINI_MODEL_METADATA: Record<string, ModelQuotaMeta> = {
  "gemini-4-hydrogen": {
    name: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    rpm: 5,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
  },
  "gemini-helium": {
    name: "gemini-helium",
    label: "Gemini Helium",
    // Owner-confirmed approximation (~same quota as Gemini 4 Hydrogen); NOT officially measured.
    rpm: 5,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
    isApproximateQuota: true,
  },
  "gemini-3.8-flash": {
    name: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    rpm: 5,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
  },
  "gemini-3.6-flash": {
    name: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    rpm: 5,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
  },
  "gemini-3-flash": {
    name: "gemini-3-flash",
    label: "Gemini 3 Flash",
    rpm: 5,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
  },
  "gemini-3.5-flash-lite": {
    name: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    rpm: 15,
    rpd: 500,
    tpm: "250K",
    isGenerous: true,
  },
  "gemini-3.1-flash-lite": {
    name: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash Lite",
    rpm: 15,
    rpd: 500,
    tpm: "250K",
    isGenerous: true,
  },
  "gemini-2.5-flash": {
    name: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    rpm: 5,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
  },
  "gemini-2.5-flash-lite": {
    name: "gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash Lite",
    rpm: 10,
    rpd: 20,
    tpm: "250K",
    isGenerous: false,
  },
  "gemma-4-31b": {
    name: "gemma-4-31b",
    label: "Gemma 4 31B",
    rpm: 30,
    rpd: 14400,
    tpm: "16K",
    isGenerous: true,
  },
  "gemma-4-26b": {
    name: "gemma-4-26b",
    label: "Gemma 4 26B",
    rpm: 30,
    rpd: 14400,
    tpm: "16K",
    isGenerous: true,
  },
};

export function getGeminiModelDisplayLabel(modelId: string): string {
  const normalized = (modelId || "").toLowerCase().trim();
  return GEMINI_MODEL_METADATA[normalized]?.label || modelId;
}

// In-memory ONLY session skip list for overloaded/pressured models (503/overload/timeout).
// Intentionally NEVER persisted to AsyncStorage so an app restart always resets it.
const sessionOverloadedModels = new Set<string>();

export function markModelOverloadedForSession(model: string): void {
  const normalized = (model || "").toLowerCase().trim();
  if (normalized) {
    sessionOverloadedModels.add(normalized);
  }
}

export function isModelOverloadedInSession(model: string): boolean {
  const normalized = (model || "").toLowerCase().trim();
  return normalized ? sessionOverloadedModels.has(normalized) : false;
}

export function getSessionOverloadedModels(): string[] {
  return Array.from(sessionOverloadedModels);
}

/**
 * Resets in-memory session-overloaded flags (represents an app restart in tests).
 */
export function resetSessionOverloadedModels(): void {
  sessionOverloadedModels.clear();
}

/**
 * Returns true when an error indicates transient model overload / pressure / timeout
 * (e.g. HTTP 503, 504, 408, UNAVAILABLE, DEADLINE_EXCEEDED, high demand, timeout)
 * and is NOT a quota / rate-limit error (429 / RESOURCE_EXHAUSTED).
 */
export function isOverloadOrPressureError(
  status?: number,
  errorObj?: any,
  message?: string,
  code?: string,
): boolean {
  if (isRateLimitError(status, errorObj, message)) {
    return false;
  }
  if (status === 503 || status === 504 || status === 408 || status === 529) {
    return true;
  }
  const normCode = (code || "").toLowerCase().trim();
  if (normCode === "unavailable" || normCode === "deadline-exceeded") {
    return true;
  }
  const errStatus = String(errorObj?.status || "").toUpperCase();
  if (errStatus === "UNAVAILABLE" || errStatus === "DEADLINE_EXCEEDED") {
    return true;
  }
  const combined = `${message || ""} ${errorObj?.message || ""}`.toLowerCase();
  return (
    combined.includes("overloaded") ||
    combined.includes("overload") ||
    combined.includes("high demand") ||
    combined.includes("service unavailable") ||
    combined.includes("temporarily unavailable") ||
    combined.includes("deadline exceeded") ||
    combined.includes("timed out") ||
    combined.includes("timeout") ||
    combined.includes("capacity") ||
    combined.includes("under heavy load") ||
    /\b503\b/.test(combined) ||
    /\b504\b/.test(combined)
  );
}

export interface ModelUsageRecord {
  requestCount: number;
  isRateLimited: boolean;
  rateLimitedAt?: string; // ISO date string
  cooldownUntil?: string; // ISO date string for short RPM/TPM cooldowns
  lastUsedAt?: string; // ISO date string
  lastError?: string;
}

export interface GeminiDailyUsage {
  date: string; // "YYYY-MM-DD"
  models: Record<string, ModelUsageRecord>;
}

export const GEMINI_USAGE_STORAGE_KEY = "@financy_gemini_daily_usage";

/**
 * Returns current date string in "YYYY-MM-DD" format using local timezone.
 */
export function getTodayDateString(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Retrieves daily usage from AsyncStorage.
 * If the stored date is different from today (a new day has started),
 * it resets the usage and flags automatically so models are not false-flagged.
 */
export async function getDailyGeminiUsage(referenceDate?: Date): Promise<GeminiDailyUsage> {
  const today = getTodayDateString(referenceDate);
  try {
    const raw = await AsyncStorage.getItem(GEMINI_USAGE_STORAGE_KEY);
    if (raw) {
      const parsed: GeminiDailyUsage = JSON.parse(raw);
      if (parsed && parsed.date === today && parsed.models) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn("[GeminiQuotaService] Failed to read daily usage from storage:", err);
  }

  const freshUsage: GeminiDailyUsage = {
    date: today,
    models: {},
  };
  try {
    await AsyncStorage.setItem(GEMINI_USAGE_STORAGE_KEY, JSON.stringify(freshUsage));
  } catch (err) {
    console.warn("[GeminiQuotaService] Failed to initialize fresh daily usage:", err);
  }
  return freshUsage;
}

const RPM_COOLDOWN_MS = 65 * 1000;
const MIN_RPM_COOLDOWN_MS = 15 * 1000;
const MAX_RPM_COOLDOWN_MS = 95 * 1000;

/**
 * Returns true if the 429 error refers to a short per-minute (RPM/TPM) or
 * retry-in-seconds burst limit rather than a daily (RPD) quota exhaustion.
 */
export function isPerMinuteRateLimitError(message?: string): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  if (
    lower.includes("per day") ||
    lower.includes("perday") ||
    lower.includes("daily") ||
    lower.includes("requestsperday") ||
    /\brpd\b/.test(lower)
  ) {
    return false;
  }
  return (
    lower.includes("per minute") ||
    lower.includes("perminute") ||
    lower.includes("requests per minute") ||
    lower.includes("tokens per minute") ||
    /\brpm\b/.test(lower) ||
    /\btpm\b/.test(lower) ||
    /please retry in \d+(?:\.\d+)?\s*s\b/.test(lower) ||
    /retrydelay\s*:\s*\d+(?:\.\d+)?s\b/.test(lower)
  );
}

/**
 * Extracts Google's suggested retry delay (e.g., "Please retry in 32.5s" or
 * "retryDelay:32s") plus a small buffer, falling back to 65 seconds.
 */
export function parseRpmCooldownMs(message?: string): number {
  if (!message) return RPM_COOLDOWN_MS;
  const match =
    message.match(/please retry in (\d+(?:\.\d+)?)\s*s\b/i) ||
    message.match(/retryDelay\s*:\s*(\d+(?:\.\d+)?)s\b/i);
  if (!match) return RPM_COOLDOWN_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return RPM_COOLDOWN_MS;
  const withBufferMs = Math.ceil((seconds + 3) * 1000);
  return Math.min(MAX_RPM_COOLDOWN_MS, Math.max(MIN_RPM_COOLDOWN_MS, withBufferMs));
}

export function getModelCooldownRemainingSeconds(
  record?: Pick<ModelUsageRecord, "cooldownUntil"> | null,
  nowMs: number = Date.now(),
): number {
  if (!record?.cooldownUntil) return 0;
  const until = Date.parse(record.cooldownUntil);
  if (Number.isNaN(until) || until <= nowMs) return 0;
  return Math.ceil((until - nowMs) / 1000);
}

/**
 * Checks if a specific model has exceeded its usage limit today (or is in active RPM cooldown).
 */
export async function isModelRateLimitedToday(
  model: string,
  referenceDate?: Date
): Promise<boolean> {
  const usage = await getDailyGeminiUsage(referenceDate);
  const normalized = model.toLowerCase().trim();
  const record = usage.models[normalized];
  if (!record) return false;
  if (record.isRateLimited) return true;
  if (record.cooldownUntil) {
    const until = Date.parse(record.cooldownUntil);
    if (!Number.isNaN(until) && until > Date.now()) {
      return true;
    }
  }
  return false;
}

/**
 * Flags a model as rate-limited in AsyncStorage.
 * Temporary RPM/TPM bursts get a short cooldown; daily quota exhaustion locks the model for today.
 */
export async function markModelRateLimited(
  model: string,
  errorMessage?: string,
  referenceDate?: Date
): Promise<void> {
  const today = getTodayDateString(referenceDate);
  const usage = await getDailyGeminiUsage(referenceDate);
  const normalized = model.toLowerCase().trim();
  const existing = usage.models[normalized] || { requestCount: 0, isRateLimited: false };
  const isShortRpm = isPerMinuteRateLimitError(errorMessage);
  const cooldownMs = isShortRpm ? parseRpmCooldownMs(errorMessage) : 0;

  usage.date = today;
  usage.models[normalized] = {
    ...existing,
    isRateLimited: isShortRpm ? existing.isRateLimited : true,
    rateLimitedAt: new Date().toISOString(),
    cooldownUntil: isShortRpm ? new Date(Date.now() + cooldownMs).toISOString() : undefined,
    lastError: errorMessage,
  };

  try {
    await AsyncStorage.setItem(GEMINI_USAGE_STORAGE_KEY, JSON.stringify(usage));
  } catch (err) {
    console.warn("[GeminiQuotaService] Failed to save rate-limit flag:", err);
  }
}

/**
 * Records a successful request for a model today, incrementing request count and updating lastUsedAt.
 */
export async function recordModelSuccess(
  model: string,
  referenceDate?: Date
): Promise<void> {
  const today = getTodayDateString(referenceDate);
  const usage = await getDailyGeminiUsage(referenceDate);
  const normalized = model.toLowerCase().trim();
  const existing = usage.models[normalized] || { requestCount: 0, isRateLimited: false };

  usage.date = today;
  usage.models[normalized] = {
    ...existing,
    isRateLimited: false,
    cooldownUntil: undefined,
    requestCount: (existing.requestCount || 0) + 1,
    lastUsedAt: new Date().toISOString(),
  };

  try {
    await AsyncStorage.setItem(GEMINI_USAGE_STORAGE_KEY, JSON.stringify(usage));
  } catch (err) {
    console.warn("[GeminiQuotaService] Failed to record model success:", err);
  }
}

/**
 * Returns the ordered list of Gemini models that have NOT been rate-limited today
 * and have NOT been skipped for overload/pressure in this app session.
 *
 * Models follow the single canonical smartest -> least smart ranking:
 * starting at `preferredModel` and stepping downward to the next lower model on failure,
 * with any remaining higher-ranked available models appended only if all lower models are unavailable.
 */
export async function getAvailableGeminiModels(
  preferredModel?: string,
  referenceDate?: Date,
  options?: { allowOverloadedPreferred?: boolean },
): Promise<string[]> {
  const usage = await getDailyGeminiUsage(referenceDate);
  const rawPreferred = preferredModel ? preferredModel.toLowerCase().trim() : DEFAULT_GEMINI_MODEL;
  // Migrate deprecated 0-quota model selection seamlessly
  const preferred = rawPreferred === "gemini-2.5-pro" ? "gemini-4-hydrogen" : rawPreferred;

  // Build candidate chain in smartest -> least smart order starting from `preferred`
  const candidateChain: string[] = [];
  const rankedList = GEMINI_MODEL_RANKING as readonly string[];
  const preferredIdx = rankedList.indexOf(preferred);

  if (preferredIdx >= 0) {
    // Primary + all lower-ranked models (smartest -> least smart from chosen tier down)
    for (let i = preferredIdx; i < rankedList.length; i += 1) {
      candidateChain.push(rankedList[i]);
    }
    // Only if all lower models fail/exhaust, fall back to any remaining higher-ranked models
    for (let i = 0; i < preferredIdx; i += 1) {
      if (!candidateChain.includes(rankedList[i])) {
        candidateChain.push(rankedList[i]);
      }
    }
  } else {
    if (preferred) candidateChain.push(preferred);
    for (const m of rankedList) {
      if (!candidateChain.includes(m)) {
        candidateChain.push(m);
      }
    }
  }

  // Filter out models that are rate-limited today (persisted), in short RPM cooldown,
  // or overloaded/pressured in this app session (in-memory only).
  // Manual selection bypasses the session-only overload skip for `preferred` only.
  const allowOverloadedPreferred = Boolean(options?.allowOverloadedPreferred);
  const now = Date.now();
  const available = candidateChain.filter((m) => {
    if (sessionOverloadedModels.has(m) && !(allowOverloadedPreferred && m === preferred)) {
      return false;
    }
    const record = usage.models[m];
    if (!record) return true;
    if (record.isRateLimited) return false;
    if (record.cooldownUntil) {
      const until = Date.parse(record.cooldownUntil);
      if (!Number.isNaN(until) && until > now) return false;
    }
    return true;
  });
  return available;
}

/**
 * Builds an honest user-facing error when no Gemini model candidates remain,
 * distinguishing short RPM cooldowns and session-only overload skips from true
 * daily RPD quota exhaustion.
 */
export async function buildUnavailableGeminiModelsMessage(
  referenceDate?: Date,
): Promise<string> {
  const usage = await getDailyGeminiUsage(referenceDate);
  const nowMs = Date.now();
  let minCooldownSec = Infinity;
  let dailyLockedCount = 0;
  let overloadedCount = 0;

  for (const model of GEMINI_MODEL_RANKING) {
    const rec = usage.models[model];
    if (rec?.isRateLimited) {
      dailyLockedCount += 1;
      continue;
    }
    const cooldownSec = getModelCooldownRemainingSeconds(rec, nowMs);
    if (cooldownSec > 0) {
      minCooldownSec = Math.min(minCooldownSec, cooldownSec);
      continue;
    }
    if (sessionOverloadedModels.has(model)) {
      overloadedCount += 1;
    }
  }

  if (Number.isFinite(minCooldownSec)) {
    return `All available Google Gemini models are in a short rate-limit cooldown. Wait about ${minCooldownSec}s and tap Retry.`;
  }
  if (dailyLockedCount < GEMINI_MODEL_RANKING.length && overloadedCount > 0) {
    return "All available Google Gemini models are temporarily busy right now. Pick a model manually to retry, or try again shortly.";
  }
  return "All free Google Gemini models have reached their daily usage limit today. Limits reset tomorrow, or you can switch AI providers in Settings.";
}

/**
 * Returns the active Gemini model (first non-rate-limited, non-overloaded model in fallback order),
 * or the preferred model if all have exceeded limits.
 */
export async function getActiveGeminiModelInfo(
  preferredModel?: string,
  referenceDate?: Date
): Promise<{
  activeModel: string;
  isFallback: boolean;
  availableCount: number;
  totalModels: number;
  rateLimitedModels: string[];
  overloadedModels: string[];
}> {
  const usage = await getDailyGeminiUsage(referenceDate);
  const rawPreferred = preferredModel ? preferredModel.toLowerCase().trim() : DEFAULT_GEMINI_MODEL;
  const preferred = rawPreferred === "gemini-2.5-pro" ? "gemini-4-hydrogen" : rawPreferred;
  const available = await getAvailableGeminiModels(preferred, referenceDate);
  const rateLimited = Object.entries(usage.models)
    .filter(([_, rec]) => rec.isRateLimited)
    .map(([m]) => m);

  const activeModel = available.length > 0 ? available[0] : preferred;
  return {
    activeModel,
    isFallback: activeModel !== preferred,
    availableCount: available.length,
    totalModels: GEMINI_FALLBACK_MODELS.length,
    rateLimitedModels: rateLimited,
    overloadedModels: getSessionOverloadedModels(),
  };
}

/**
 * Manually resets all rate-limit flags and usage stats for today.
 */
export async function resetDailyGeminiUsage(referenceDate?: Date): Promise<void> {
  const today = getTodayDateString(referenceDate);
  const fresh: GeminiDailyUsage = {
    date: today,
    models: {},
  };
  await AsyncStorage.setItem(GEMINI_USAGE_STORAGE_KEY, JSON.stringify(fresh));
}

/**
 * Inspects an HTTP status code, API error response, and error message to determine
 * whether the failure was caused by a rate limit / quota exhaustion.
 */
export function isRateLimitError(
  status?: number,
  errorObj?: any,
  message?: string
): boolean {
  if (status === 429) return true;
  if (errorObj?.code === 429) return true;
  if (errorObj?.status === "RESOURCE_EXHAUSTED") return true;

  const combined = `${message || ""} ${errorObj?.message || ""} ${JSON.stringify(errorObj || {})}`.toLowerCase();
  if (
    combined.includes("resource_exhausted") ||
    combined.includes("quota") ||
    combined.includes("rate limit") ||
    combined.includes("too many requests") ||
    combined.includes("exceeded your current quota") ||
    combined.includes("429")
  ) {
    return true;
  }

  return false;
}

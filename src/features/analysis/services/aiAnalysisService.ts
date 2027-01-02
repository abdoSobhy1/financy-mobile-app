import AsyncStorage from "@react-native-async-storage/async-storage";
import { generateStructuredAIResponse } from "../../../infrastructure/ai/aiService";
import {
  extractAndValidateEquations,
  repairEquationsInText,
  validateContextualFinancialClaims,
  validateGroundedNumbers,
} from "../model/aiMathAndVerification";
import type {
  AnalysisPeriodFilter,
  FinancialContextSnapshot,
} from "../model/financialContextBuilder";

export type AiAnalysisLanguage = "ar" | "en";
export type AiInsightTone = "positive" | "warning" | "alert" | "tip";
export type AiHealthStatus = "healthy" | "watch" | "critical";

export interface AiInsightItem {
  id: string;
  title: string;
  detail: string;
  tone: AiInsightTone;
  metric?: string;
  category?: string;
}

export interface AiFinancialAnalysis {
  healthStatus: AiHealthStatus;
  healthScore: number;
  headline: string;
  summary: string;
  forecastNote: string;
  insights: AiInsightItem[];
  actionItems: string[];
  generatedAt: string;
  periodLabel: AnalysisPeriodFilter;
  language: AiAnalysisLanguage;
  includeSecretVaults: boolean;
  dataFingerprint: string;
}

export interface AiAnalysisPreferences {
  language: AiAnalysisLanguage;
  includeSecretVaults: boolean;
}

const CACHE_STORAGE_KEY = "@financy_ai_analysis_cache_v3";
const PREFS_STORAGE_KEY = "@financy_ai_analysis_prefs_v1";
const MAX_CACHE_ENTRIES = 12;

type CacheMap = Record<string, AiFinancialAnalysis>;

function buildCacheKey(
  periodLabel: AnalysisPeriodFilter,
  language: AiAnalysisLanguage,
  includeSecretVaults: boolean,
): string {
  return `${periodLabel}::${language}::${includeSecretVaults ? "sec1" : "sec0"}`;
}

function getPeriodGuidance(periodLabel: AnalysisPeriodFilter): string {
  if (periodLabel === "Last Month") {
    return `Selected filter is "Last Month" (completed full-month review): Focus on post-mortem performance, what caused overspending or surplus compared to the prior month, category shifts, budget misses/wins, and concrete habits to fix in the current month.`;
  }
  if (periodLabel === "3 Months") {
    return `Selected filter is "3 Months" (multi-month trend review): Focus on recurring spending patterns, lifestyle/category creep across the 3-month and 6-month trends, average monthly savings rate, structural fixed vs. discretionary costs, and medium-term debt payoff strategy.`;
  }
  return `Selected filter is "This Month" (live cycle pacing): Focus on current spending pace, daily burn rate vs. safe daily allowance, projected end-of-month balance, days left until payday, budgets close to or over limit, and immediate course corrections for the rest of this month.`;
}

function buildSystemPrompt(
  language: AiAnalysisLanguage,
  periodLabel: AnalysisPeriodFilter,
): string {
  const languageInstructions =
    language === "ar"
      ? `Write ALL human-readable fields ("headline", "summary", "forecastNote", "insights[].title", "insights[].detail", "actionItems[]") in natural, warm, everyday Egyptian Arabic (العامية المصرية الطبيعية زي مستشار مالي صاحبك — مثلًا "صرفت"، "باقي معاك"، "خلي بالك"، "ممتاز"، بدون فصحى رسمية ناشفة). ALWAYS write the currency in Arabic as "جنيه" (e.g. "1,250 جنيه") — NEVER write "GBP", "EGP", or "£"!`
      : `Write ALL human-readable fields ("headline", "summary", "forecastNote", "insights[].title", "insights[].detail", "actionItems[]") in sharp, insightful, practical English like a smart personal CFO. When currency is EGP or GBP/£ in Egypt, write "EGP" (e.g. "1,250 EGP") — NEVER write "GBP" or "£".`;

  return `You are Financy's personal finance analyst & advisor.
You receive a pre-computed, 100% accurate JSON financial snapshot from local SQLite for the user's selected analytics period.

PERIOD FOCUS:
${getPeriodGuidance(periodLabel)}

STRICT RULES:
1. NEVER invent, guess, or recalculate raw totals from scratch — cite ONLY numbers directly present in the provided JSON snapshot.
2. Provide a THOROUGH, deeply useful analysis — do NOT be overly brief or generic. Explain the "why" behind each trend and connect income, expenses, category shifts, budgets, wallet liquidity, debts/installments, and anomalies together.
3. Make every recommendation in "actionItems" hyper-specific and practical (e.g., exact daily spend cap, exact category trim target, specific budget to adjust, or exact debt/installment allocation based on snapshot numbers). Ban vague advice like "try to spend less".
4. If transactionCount is 0 for this period, explain clearly that no transactions were logged in this period and give useful observations based on wallet balances, active budgets, debts, or prior monthly trends.
5. ${languageInstructions}
6. Respond with ONLY valid raw JSON (no markdown fences, no commentary outside JSON) matching this exact schema:
{
  "healthStatus": "healthy" | "watch" | "critical",
  "healthScore": number (integer 0-100),
  "headline": string (clear, insightful verdict tailored to the selected period, max 110 chars),
  "summary": string (3 to 4 rich, cohesive sentences covering income vs. expenses, net cash flow, savings rate, comparison with previous period, and the biggest spending driver),
  "forecastNote": string (2 concrete sentences about burn rate, projected period total/net, remaining days & payday runway, or multi-month trajectory depending on the selected period),
  "insights": [
    {
      "title": string (clear 3-7 word heading),
      "detail": string (2 to 3 informative sentences referencing exact figures/percentages from the snapshot and explaining why it matters),
      "tone": "positive" | "warning" | "alert" | "tip",
      "metric": string (optional compact badge like "+28%" or "4,200 EGP"),
      "category": string (optional category or domain label)
    }
  ] (4 to 6 thorough items),
  "actionItems": [string] (3 to 5 concrete, realistic, numbered-target financial recommendations grounded directly in the snapshot)
}`;
}

function sanitizeTone(value: unknown): AiInsightTone {
  if (
    value === "positive" ||
    value === "warning" ||
    value === "alert" ||
    value === "tip"
  ) {
    return value;
  }
  return "tip";
}

function sanitizeHealthStatus(
  value: unknown,
  score: number,
): AiHealthStatus {
  if (value === "healthy" || value === "watch" || value === "critical") {
    return value;
  }
  if (score >= 70) return "healthy";
  if (score >= 45) return "watch";
  return "critical";
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function parseAiAnalysisResponse(
  rawResponse: string,
  meta: {
    periodLabel: AnalysisPeriodFilter;
    language: AiAnalysisLanguage;
    includeSecretVaults: boolean;
    dataFingerprint: string;
    generatedAt?: string;
  },
): AiFinancialAnalysis {
  const cleaned = stripCodeFences(rawResponse);
  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } else {
      throw new Error("AI returned an unreadable analysis format. Please retry.");
    }
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("AI analysis response was empty.");
  }

  const rawScore = Number(parsed.healthScore);
  const healthScore = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : 65;

  const healthStatus = sanitizeHealthStatus(parsed.healthStatus, healthScore);
  const headline =
    typeof parsed.headline === "string" && parsed.headline.trim()
      ? parsed.headline.trim()
      : meta.language === "ar"
        ? "ملخص وضعك المالي الحالي"
        : "Your Financial Briefing";
  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim()
      : "";
  const forecastNote =
    typeof parsed.forecastNote === "string" && parsed.forecastNote.trim()
      ? parsed.forecastNote.trim()
      : "";

  const rawInsights = Array.isArray(parsed.insights) ? parsed.insights : [];
  const insights: AiInsightItem[] = rawInsights
    .filter(
      (item: any) =>
        item &&
        typeof item === "object" &&
        typeof item.title === "string" &&
        typeof item.detail === "string" &&
        item.title.trim().length > 0 &&
        item.detail.trim().length > 0,
    )
    .slice(0, 6)
    .map((item: any, idx: number) => ({
      id: `insight_${idx + 1}`,
      title: item.title.trim(),
      detail: item.detail.trim(),
      tone: sanitizeTone(item.tone),
      metric:
        typeof item.metric === "string" && item.metric.trim()
          ? item.metric.trim().slice(0, 28)
          : undefined,
      category:
        typeof item.category === "string" && item.category.trim()
          ? item.category.trim().slice(0, 32)
          : undefined,
    }));

  const rawActions = Array.isArray(parsed.actionItems)
    ? parsed.actionItems
    : [];
  const actionItems = rawActions
    .filter((item: any): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item: string) => item.trim())
    .slice(0, 5);

  if (!summary && insights.length === 0) {
    throw new Error("AI returned incomplete financial insights. Please retry.");
  }

  return {
    healthStatus,
    healthScore,
    headline,
    summary,
    forecastNote,
    insights,
    actionItems,
    generatedAt: meta.generatedAt ?? new Date().toISOString(),
    periodLabel: meta.periodLabel,
    language: meta.language,
    includeSecretVaults: meta.includeSecretVaults,
    dataFingerprint: meta.dataFingerprint,
  };
}

async function readCacheMap(): Promise<CacheMap> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as CacheMap) : {};
  } catch {
    return {};
  }
}

async function writeCacheMap(map: CacheMap): Promise<void> {
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_CACHE_ENTRIES) {
      entries.sort((a, b) =>
        (b[1].generatedAt || "").localeCompare(a[1].generatedAt || ""),
      );
      const trimmed: CacheMap = {};
      for (const [k, v] of entries.slice(0, MAX_CACHE_ENTRIES)) {
        trimmed[k] = v;
      }
      await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    await AsyncStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(map));
  } catch (error) {
    console.warn("[AiAnalysisService] Failed to persist analysis cache:", error);
  }
}

export async function getCachedAiAnalysis(
  periodLabel: AnalysisPeriodFilter,
  language: AiAnalysisLanguage,
  includeSecretVaults: boolean,
): Promise<AiFinancialAnalysis | null> {
  const map = await readCacheMap();
  const key = buildCacheKey(periodLabel, language, includeSecretVaults);
  return map[key] ?? null;
}

export async function saveCachedAiAnalysis(
  analysis: AiFinancialAnalysis,
): Promise<void> {
  const map = await readCacheMap();
  const key = buildCacheKey(
    analysis.periodLabel,
    analysis.language,
    analysis.includeSecretVaults,
  );
  map[key] = analysis;
  await writeCacheMap(map);
}

export async function clearAiAnalysisCache(): Promise<void> {
  try {
    await AsyncStorage.removeItem(CACHE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function getAiAnalysisPreferences(): Promise<AiAnalysisPreferences> {
  try {
    const raw = await AsyncStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        language: parsed?.language === "en" ? "en" : "ar",
        includeSecretVaults: Boolean(parsed?.includeSecretVaults),
      };
    }
  } catch {
    // Use defaults
  }
  return {
    language: "ar",
    includeSecretVaults: false,
  };
}

export async function saveAiAnalysisPreferences(
  prefs: AiAnalysisPreferences,
): Promise<void> {
  try {
    await AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch (error) {
    console.warn("[AiAnalysisService] Failed to save preferences:", error);
  }
}

export async function generateAiFinancialAnalysis(
  snapshot: FinancialContextSnapshot,
  language: AiAnalysisLanguage = "ar",
): Promise<AiFinancialAnalysis> {
  const systemPrompt = buildSystemPrompt(language, snapshot.period.label);
  const promptCurrency =
    snapshot.currency === "GBP" || snapshot.currency === "EGP"
      ? language === "ar"
        ? "جنيه"
        : "EGP"
      : snapshot.currency;
  const promptSnapshot =
    promptCurrency !== snapshot.currency
      ? { ...snapshot, currency: promptCurrency }
      : snapshot;
  const userPrompt = `Analyze this pre-computed Financy financial snapshot for the selected period "${snapshot.period.label}" (${snapshot.period.startDate} to ${snapshot.period.endDate}) and return a rich, practical analysis as JSON:\n\n${JSON.stringify(promptSnapshot)}`;

  const rawText = await generateStructuredAIResponse(systemPrompt, userPrompt);
  const analysis = parseAiAnalysisResponse(rawText, {
    periodLabel: snapshot.period.label,
    language,
    includeSecretVaults: snapshot.privacy.includeSecretVaults,
    dataFingerprint: snapshot.dataFingerprint,
  });

  // Post-response math & grounding verification so hallucinated figures or
  // broken equations never get cached & displayed on the AI Financial Analysis card.
  const verifyField = (text: string): string => {
    if (!text) return text;
    let out = text;
    const eqs = extractAndValidateEquations(out);
    if (!eqs.valid) {
      out = repairEquationsInText(out, eqs.mismatches);
    }
    return out;
  };
  analysis.headline = verifyField(analysis.headline);
  analysis.summary = verifyField(analysis.summary);
  analysis.forecastNote = verifyField(analysis.forecastNote);
  analysis.insights = analysis.insights.map((ins) => ({
    ...ins,
    title: verifyField(ins.title),
    detail: verifyField(ins.detail),
  }));
  analysis.actionItems = analysis.actionItems.map((item) => verifyField(item));

  const combinedText = [
    analysis.headline,
    analysis.summary,
    analysis.forecastNote,
    ...analysis.insights.map((i) => `${i.title} ${i.detail}`),
    ...analysis.actionItems,
  ].join("\n");
  const grounding = validateGroundedNumbers(combinedText, { snapshot });
  const claims = validateContextualFinancialClaims(combinedText, snapshot);
  if (!grounding.valid || !claims.valid) {
    // Re-request once with explicit grounding correction if hallucinated numbers slipped through
    try {
      const issues: string[] = [];
      if (!grounding.valid && grounding.ungroundedNumbers.length > 0) {
        issues.push(
          `Ungrounded figures not present in snapshot: ${grounding.ungroundedNumbers.slice(0, 6).map((u) => u.raw).join(", ")}`,
        );
      }
      if (!claims.valid && claims.mismatches.length > 0) {
        issues.push(
          ...claims.mismatches
            .slice(0, 4)
            .map((m) => `Metric "${m.metric}" claimed ${m.statedRaw} but actual is ${m.expectedFormatted}`),
        );
      }
      const repairPrompt = `${userPrompt}\n\nIMPORTANT CORRECTION: Your previous JSON contained numbers that did not match the pre-computed snapshot (${issues.join("; ")}). Regenerate the JSON using ONLY exact figures from the snapshot above.`;
      const retryRaw = await generateStructuredAIResponse(systemPrompt, repairPrompt);
      const retryAnalysis = parseAiAnalysisResponse(retryRaw, {
        periodLabel: snapshot.period.label,
        language,
        includeSecretVaults: snapshot.privacy.includeSecretVaults,
        dataFingerprint: snapshot.dataFingerprint,
      });
      retryAnalysis.headline = verifyField(retryAnalysis.headline);
      retryAnalysis.summary = verifyField(retryAnalysis.summary);
      retryAnalysis.forecastNote = verifyField(retryAnalysis.forecastNote);
      retryAnalysis.insights = retryAnalysis.insights.map((ins) => ({
        ...ins,
        title: verifyField(ins.title),
        detail: verifyField(ins.detail),
      }));
      retryAnalysis.actionItems = retryAnalysis.actionItems.map((item) => verifyField(item));
      await saveCachedAiAnalysis(retryAnalysis);
      return retryAnalysis;
    } catch {
      // Fall through to repaired first response if retry fails
    }
  }

  await saveCachedAiAnalysis(analysis);
  return analysis;
}

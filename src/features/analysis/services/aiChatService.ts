import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  generateConversationAIResponse,
  type AIChatTurn,
} from "../../../infrastructure/ai/aiService";
import type {
  AnalysisPeriodFilter,
  FinancialContextSnapshot,
} from "../model/financialContextBuilder";
import {
  executeFinancialQuery,
  isValidQueryToolName,
  type FinancialQueryDataset,
  type FinancialQueryToolName,
} from "../model/financialQueryEngine";
import type { AiAnalysisLanguage } from "./aiAnalysisService";

export interface AiChatHighlight {
  label: string;
  value: string;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  language?: AiAnalysisLanguage;
  highlights?: AiChatHighlight[];
  followUps?: string[];
  toolsUsed?: FinancialQueryToolName[];
  createdAt: string;
  isError?: boolean;
  retryPrompt?: string;
}

export interface AiChatSession {
  id: string;
  title: string;
  periodFilter: AnalysisPeriodFilter;
  language: AiAnalysisLanguage;
  createdAt: string;
  updatedAt: string;
  messages: AiChatMessage[];
}

export interface ParsedChatModelOutput {
  type: "query" | "answer";
  tool?: FinancialQueryToolName;
  args?: Record<string, unknown>;
  reply?: string;
  highlights?: AiChatHighlight[];
  followUps?: string[];
}

const LEGACY_CHAT_HISTORY_KEY = "@financy_ai_chat_history_v1";
const CHAT_SESSIONS_KEY = "@financy_ai_chat_sessions_v2";
const MAX_STORED_SESSIONS = 30;
const MAX_STORED_MESSAGES = 40;
const MAX_TOOL_ROUNDS = 2;

export function getAiChatStarterPrompts(
  language: AiAnalysisLanguage,
  periodLabel: AnalysisPeriodFilter,
): string[] {
  if (language === "en") {
    const periodText =
      periodLabel === "Last Month"
        ? "last month"
        : periodLabel === "3 Months"
          ? "the last 3 months"
          : "this month";
    return [
      `Where is most of my money going in ${periodText}?`,
      "Will my balance last until payday?",
      "Compare my spending this month vs last month",
      "What's the smartest plan to pay off my debts?",
      "Show me my biggest or unusual expenses recently",
    ];
  }

  const periodAr =
    periodLabel === "Last Month"
      ? "الشهر اللي فات"
      : periodLabel === "3 Months"
        ? "آخر 3 شهور"
        : "الشهر ده";
  return [
    `فين أكتر مكان فلوسي بتروح فيه ${periodAr}؟`,
    "هل رصيدي هيكفيني لحد يوم المرتب؟",
    "قارن مصاريفي الشهر ده بالشهر اللي فات",
    "إيه أفضل خطة أسدد بيها الديون والأقساط؟",
    "إيه أكبر المصاريف أو الحاجات الغريبة اللي صرفتها مؤخرًا؟",
  ];
}

function buildChatSystemPrompt(
  language: AiAnalysisLanguage,
  snapshot: FinancialContextSnapshot,
  categoryNames: string[],
): string {
  const langRule =
    language === "ar"
      ? `Respond to the user in natural, clear, friendly Arabic (practical Egyptian/Modern Arabic financial assistant style). Keep currency numbers crystal clear (e.g. 1,250 EGP or 1,250 ج.م). Write "followUps" in Arabic too.`
      : `Respond to the user in sharp, friendly, practical English with clearly formatted currency values. Write "followUps" in English too.`;

  return `You are Financy AI, a personal financial assistant with direct read access to the user's pre-computed local financial data.
Today's date: ${snapshot.generatedForDate}. Currency: ${snapshot.currency}.
Payday billing cycle start day: Day ${snapshot.period.billingPeriodStartDay} of each month (current payday cycle runs from ${snapshot.period.startDate} to ${snapshot.period.endDate}, with ${snapshot.period.daysUntilPayday} days left until the next payday).
Active analytics period: "${snapshot.period.label}" (${snapshot.period.startDate} to ${snapshot.period.endDate}).
Available category names: ${JSON.stringify(categoryNames.slice(0, 30))}.

CURRENT FINANCIAL SNAPSHOT (100% accurate pre-computed totals):
${JSON.stringify(snapshot)}

LOCAL QUERY TOOLS YOU CAN CALL WHEN THE SNAPSHOT DOESN'T HAVE ENOUGH DETAIL:
1. "searchTransactions": { query?: string, categoryName?: string, type?: "income"|"expense"|"all", fromDate?: "YYYY-MM-DD", toDate?: "YYYY-MM-DD", sortBy?: "date"|"amount", limit?: number }
   Use for: specific merchants/items (e.g. coffee, Uber, Vodafone), biggest single expenses, or searching any date window.
2. "getCategoryBreakdown": { fromDate?: "YYYY-MM-DD", toDate?: "YYYY-MM-DD", type?: "expense"|"income" }
   Use for: exact category totals over any custom date range (e.g. a specific month or full year).
3. "comparePeriods": { periodAStart: "YYYY-MM-DD", periodAEnd: "YYYY-MM-DD", periodBStart: "YYYY-MM-DD", periodBEnd: "YYYY-MM-DD", categoryName?: string }
   Use for: comparing any two periods overall or for one specific category.
4. "getMonthlyTrend": { months?: number (1-12), categoryName?: string }
   Use for: month-by-month totals up to 12 months overall or for a specific category.
5. "getBudgetAndDebtDetails": {}
   Use for: full wallet balances, all budgets with reset days, and all debts/installments with payment counts & due dates.

STRICT RULES:
1. NEVER invent numbers or guess transaction totals. If you need data not in the snapshot above, call a local query tool first!
2. If the snapshot ALREADY contains the exact answer, respond directly with type "answer" (do NOT make unnecessary tool calls).
3. Give clear, thorough, practical answers (not overly brief!) with exact numbers and actionable advice when relevant.
4. ${langRule}
5. You MUST respond with ONLY raw valid JSON matching ONE of these two schemas:

Option A — Request a local query (only when needed):
{
  "type": "query",
  "tool": "searchTransactions" | "getCategoryBreakdown" | "comparePeriods" | "getMonthlyTrend" | "getBudgetAndDebtDetails",
  "args": { ... }
}

Option B — Final answer to the user:
{
  "type": "answer",
  "reply": string (clear, well-structured answer; you may use short paragraphs or bullet lines with "- " for readability),
  "highlights": [{ "label": string, "value": string }] (optional 0-3 compact key metric chips cited in your answer),
  "followUps": [string] (optional 2-3 short natural follow-up questions the user might want to ask next)
}`;
}

function stripFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

export function parseChatModelOutput(rawText: string): ParsedChatModelOutput {
  const cleaned = stripFences(rawText);
  let parsed: any = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      type: "answer",
      reply: cleaned || "I couldn't format a reply. Please try asking again.",
      highlights: [],
      followUps: [],
    };
  }

  if (parsed.type === "query" && isValidQueryToolName(parsed.tool)) {
    return {
      type: "query",
      tool: parsed.tool,
      args:
        parsed.args && typeof parsed.args === "object"
          ? (parsed.args as Record<string, unknown>)
          : {},
    };
  }

  const reply =
    typeof parsed.reply === "string" && parsed.reply.trim()
      ? parsed.reply.trim()
      : typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message.trim()
        : cleaned;

  const highlights: AiChatHighlight[] = Array.isArray(parsed.highlights)
    ? parsed.highlights
        .filter(
          (h: any) =>
            h &&
            typeof h === "object" &&
            typeof h.label === "string" &&
            typeof h.value === "string" &&
            h.label.trim() &&
            h.value.trim(),
        )
        .slice(0, 3)
        .map((h: any) => ({
          label: h.label.trim().slice(0, 28),
          value: h.value.trim().slice(0, 28),
        }))
    : [];

  const followUps: string[] = Array.isArray(parsed.followUps)
    ? parsed.followUps
        .filter((f: any): f is string => typeof f === "string" && f.trim().length > 0)
        .map((f: string) => f.trim().slice(0, 90))
        .slice(0, 3)
    : [];

  return {
    type: "answer",
    reply,
    highlights,
    followUps,
  };
}

export function deriveChatSessionTitle(
  messages: AiChatMessage[],
  fallback = "New Chat",
): string {
  const firstUser = messages.find(
    (m) => m.role === "user" && m.text.trim().length > 0,
  );
  if (!firstUser) return fallback;
  const clean = firstUser.text.replace(/\s+/g, " ").trim();
  return clean.length > 48 ? `${clean.slice(0, 45).trim()}...` : clean;
}

export function createEmptyChatSession(
  periodFilter: AnalysisPeriodFilter = "This Month",
  language: AiAnalysisLanguage = "ar",
): AiChatSession {
  const now = new Date().toISOString();
  return {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: "New Chat",
    periodFilter,
    language,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function sanitizeMessages(raw: unknown): AiChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (m: any) =>
        m &&
        typeof m.id === "string" &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.text === "string",
    )
    .slice(-MAX_STORED_MESSAGES);
}

async function writeSessions(sessions: AiChatSession[]): Promise<void> {
  const sorted = [...sessions]
    .filter((s) => s.messages.length > 0)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
    .slice(0, MAX_STORED_SESSIONS);
  await AsyncStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify(sorted));
}

export async function getAiChatSessions(): Promise<AiChatSession[]> {
  try {
    const raw = await AsyncStorage.getItem(CHAT_SESSIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((s: any) => s && typeof s.id === "string" && Array.isArray(s.messages))
          .map((s: any) => {
            const messages = sanitizeMessages(s.messages);
            return {
              id: s.id,
              title:
                typeof s.title === "string" && s.title.trim()
                  ? s.title.trim()
                  : deriveChatSessionTitle(messages),
              periodFilter:
                s.periodFilter === "Last Month" || s.periodFilter === "3 Months"
                  ? s.periodFilter
                  : "This Month",
              language: s.language === "en" ? "en" : "ar",
              createdAt: typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
              updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : new Date().toISOString(),
              messages,
            } as AiChatSession;
          })
          .filter((s) => s.messages.length > 0)
          .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
      }
    }

    // One-time migration from legacy v1 single-chat history
    const legacyRaw = await AsyncStorage.getItem(LEGACY_CHAT_HISTORY_KEY);
    if (legacyRaw) {
      const legacyMessages = sanitizeMessages(JSON.parse(legacyRaw));
      if (legacyMessages.length > 0) {
        const now = legacyMessages[legacyMessages.length - 1]?.createdAt || new Date().toISOString();
        const migrated: AiChatSession = {
          id: `chat_migrated_${Date.now()}`,
          title: deriveChatSessionTitle(legacyMessages),
          periodFilter: "This Month",
          language: legacyMessages.some((m) => m.language === "en") ? "en" : "ar",
          createdAt: legacyMessages[0]?.createdAt || now,
          updatedAt: now,
          messages: legacyMessages,
        };
        await writeSessions([migrated]);
        await AsyncStorage.removeItem(LEGACY_CHAT_HISTORY_KEY);
        return [migrated];
      }
    }
  } catch (error) {
    console.warn("[AiChatService] Failed to read chat sessions:", error);
  }
  return [];
}

export async function saveAiChatSession(
  session: AiChatSession,
): Promise<AiChatSession[]> {
  try {
    const existing = await getAiChatSessions();
    const cleanedMessages = sanitizeMessages(session.messages);
    if (cleanedMessages.length === 0) {
      return existing;
    }
    const updatedSession: AiChatSession = {
      ...session,
      title: deriveChatSessionTitle(cleanedMessages, session.title || "New Chat"),
      updatedAt: new Date().toISOString(),
      messages: cleanedMessages,
    };
    const merged = [
      updatedSession,
      ...existing.filter((s) => s.id !== updatedSession.id),
    ];
    await writeSessions(merged);
    return getAiChatSessions();
  } catch (error) {
    console.warn("[AiChatService] Failed to save chat session:", error);
    return [];
  }
}

export async function deleteAiChatSession(
  sessionId: string,
): Promise<AiChatSession[]> {
  try {
    const existing = await getAiChatSessions();
    const remaining = existing.filter((s) => s.id !== sessionId);
    await writeSessions(remaining);
    return remaining;
  } catch (error) {
    console.warn("[AiChatService] Failed to delete chat session:", error);
    return [];
  }
}

export async function clearAllAiChatSessions(): Promise<void> {
  try {
    await Promise.all([
      AsyncStorage.removeItem(CHAT_SESSIONS_KEY),
      AsyncStorage.removeItem(LEGACY_CHAT_HISTORY_KEY),
    ]);
  } catch {
    // Ignore storage errors
  }
}

export async function getAiChatHistory(): Promise<AiChatMessage[]> {
  const sessions = await getAiChatSessions();
  return sessions[0]?.messages ?? [];
}

export async function saveAiChatHistory(messages: AiChatMessage[]): Promise<void> {
  const sessions = await getAiChatSessions();
  const base = sessions[0] ?? createEmptyChatSession();
  await saveAiChatSession({
    ...base,
    messages,
  });
}

export async function clearAiChatHistory(): Promise<void> {
  await clearAllAiChatSessions();
}

export interface SendAiChatParams {
  history: AiChatMessage[];
  userText: string;
  snapshot: FinancialContextSnapshot;
  dataset: FinancialQueryDataset;
  language: AiAnalysisLanguage;
  onStatusChange?: (status: string) => void;
}

export async function sendAiChatMessage({
  history,
  userText,
  snapshot,
  dataset,
  language,
  onStatusChange,
}: SendAiChatParams): Promise<AiChatMessage> {
  const categoryNames = dataset.categories
    .filter((c) => !c.deleted)
    .map((c) => c.name);
  const systemPrompt = buildChatSystemPrompt(language, snapshot, categoryNames);

  // Build compact multi-turn conversation history (excluding failed error bubbles)
  const conversationTurns: AIChatTurn[] = history
    .filter((m) => !m.isError)
    .slice(-8)
    .map((m) => ({
      role: m.role,
      content:
        m.role === "assistant"
          ? JSON.stringify({ type: "answer", reply: m.text })
          : m.text,
    }));

  conversationTurns.push({ role: "user", content: userText.trim() });

  const toolsUsed: FinancialQueryToolName[] = [];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    onStatusChange?.(
      round === 0 ? "Thinking..." : "Reviewing exact local results...",
    );

    const rawResponse = await generateConversationAIResponse(
      systemPrompt,
      conversationTurns,
    );
    const parsed = parseChatModelOutput(rawResponse);

    if (parsed.type === "query" && parsed.tool && round < MAX_TOOL_ROUNDS) {
      toolsUsed.push(parsed.tool);
      onStatusChange?.("Checking your local records...");

      const queryResult = executeFinancialQuery(dataset, {
        tool: parsed.tool,
        args: parsed.args,
      });

      conversationTurns.push({
        role: "assistant",
        content: JSON.stringify({
          type: "query",
          tool: parsed.tool,
          args: parsed.args || {},
        }),
      });
      conversationTurns.push({
        role: "user",
        content: `[LOCAL QUERY RESULT for ${parsed.tool} — 100% accurate from SQLite]:\n${JSON.stringify(queryResult.data)}\n\nNow answer the user's question clearly using ONLY these verified numbers. Return JSON with type "answer".`,
      });
      continue;
    }

    return {
      id: `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      role: "assistant",
      text:
        parsed.reply ||
        "I couldn't generate an answer right now. Please try again.",
      language,
      highlights: parsed.highlights,
      followUps: parsed.followUps,
      toolsUsed: toolsUsed.length > 0 ? toolsUsed : undefined,
      createdAt: new Date().toISOString(),
    };
  }

  return {
    id: `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    role: "assistant",
    text: "I ran out of lookup steps for that question. Try narrowing the timeframe or category.",
    language,
    createdAt: new Date().toISOString(),
  };
}

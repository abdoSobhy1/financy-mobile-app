import AsyncStorage from "@react-native-async-storage/async-storage";
import { format } from "date-fns";
import {
  DeviceEventEmitter,
  NativeModules,
  Platform,
  type EmitterSubscription,
} from "react-native";
import { getFirebaseAuth } from "../../../infrastructure/firebase/client";
import { getAIConfig } from "../../../infrastructure/ai/aiConfigService";
import { evaluateAiAccessAsync } from "./aiAccessPolicy";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import type { TransactionType } from "../../../shared/types";
import { parseMoneyInput } from "../../../shared/utils";
import type { FinancialContextSnapshot } from "../model/financialContextBuilder";
import {
  executeFinancialQuery,
  type FinancialQueryDataset,
  type FinancialQueryToolName,
} from "../model/financialQueryEngine";
import {
  createEmptyChatSession,
  getAiChatSessions,
  saveAiChatSession,
  type AiChatMessage,
  type AiProposedTransactionAction,
} from "./aiChatService";
import {
  addAiMemory,
  filterMemoriesForPrivacy,
  inferBudgetFromMemories,
  inferWalletFromMemories,
  isSafeMemoryContent,
  sanitizeMemoryCategory,
  type AiMemoryItem,
} from "./aiMemoryService";
import {
  isSecretTransaction,
  isSecretWallet,
} from "../../wallets/model/walletVisibility";
import {
  executeSafeAnalyticsSql,
  FINANCY_SQL_SCHEMA_GUIDE,
} from "./aiSqlAnalyticsService";
import { buildPersonalityPromptBlock } from "../model/aiPersonality";
import { validateLiveAssistantTurn } from "../model/aiMathAndVerification";

const { VoicePlayerModule } = NativeModules;
import {
  buildDirectLiveVoiceConnection,
  isLiveVoiceSupportedFor,
} from "./liveVoiceSupport";
import { applyLearnedRulesToProposal } from "./learnedRuleProposals";
import {
  buildCreateBudgetProposal,
  buildUpdateBudgetProposal,
} from "./aiProposalActions";

export type LiveVoiceStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "speaking"
  | "thinking"
  | "paused"
  | "error";

export interface LiveTranscriptTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
}

export interface LiveVoiceCallbacks {
  onStatusChange: (status: LiveVoiceStatus) => void;
  onModelReady?: (model: string) => void;
  onMicLevel?: (level: number) => void;
  onTranscriptUpdate?: (turns: LiveTranscriptTurn[]) => void;
  onProposalCreated?: (proposal: AiProposedTransactionAction) => void;
  onMemorySaved?: (memory: AiMemoryItem) => void;
  onUnexpectedClose?: () => void;
  onError?: (message: string) => void;
  onEnded?: (turns: LiveTranscriptTurn[]) => void;
}

export interface StartLiveVoiceOptions {
  voiceName: string;
  language: "ar" | "en";
  context: FinancialContextSnapshot;
  dataset: FinancialQueryDataset;
  memories?: AiMemoryItem[];
  /** Prior messages from the currently open chat (read-only context, not duplicated in call turns) */
  contextTurns?: LiveTranscriptTurn[];
  /** Turns already spoken in this live call (preserved across pause/resume & reconnect) */
  previousTurns?: LiveTranscriptTurn[];
  /** User profile display name if set (used for natural addressing; falls back gracefully if unset) */
  userDisplayName?: string | null;
  callbacks: LiveVoiceCallbacks;
}

const LIVE_FINANCIAL_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "calculate",
        description:
          "Deterministic local arithmetic calculator. ALWAYS call this for ANY addition, subtraction, multiplication, division, percentage, remaining balance, or user math check — NEVER compute arithmetic in your head!",
        parameters: {
          type: "OBJECT",
          properties: {
            expression: {
              type: "STRING",
              description: "Arithmetic expression, e.g. '9970 + 899 - (3959 + 1925)'",
            },
            label: { type: "STRING", description: "Optional short label for this calculation" },
          },
          required: ["expression"],
        },
      },
      {
        name: "searchTransactions",
        description:
          "Search ALL of the user's real local transactions (expenses, incomes, AND transfers) across their entire history by keyword, category, wallet, type, period, or date range. Always call this for complete lists, older transactions, or BEFORE proposeUpdateTransaction / proposeDeleteTransaction to get the exact transactionId.",
        parameters: {
          type: "OBJECT",
          properties: {
            query: { type: "STRING", description: "Search keyword in Arabic or English (matches description, note, category, or wallet)" },
            categoryName: { type: "STRING", description: "Category name filter" },
            walletName: { type: "STRING", description: "Wallet/account name filter" },
            type: { type: "STRING", description: "expense, income, transfer, or all" },
            period: { type: "STRING", description: "Optional shorthand: today, yesterday, last_7_days, last_30_days, this_month, last_month, last_3_months, or all_time" },
            fromDate: { type: "STRING", description: "Start date YYYY-MM-DD" },
            toDate: { type: "STRING", description: "End date YYYY-MM-DD" },
            sortBy: { type: "STRING", description: "date (newest first) or amount (largest first)" },
            limit: { type: "INTEGER", description: "Max items to return (default 25, max 60)" },
          },
        },
      },
      {
        name: "getCategoryBreakdown",
        description:
          "Get exact spending or income totals grouped by category for any period or date range across ALL transactions.",
        parameters: {
          type: "OBJECT",
          properties: {
            period: {
              type: "STRING",
              description: "today, yesterday, last_7_days, last_30_days, this_month, last_month, last_3_months, or all_time",
            },
            fromDate: { type: "STRING", description: "Optional start date YYYY-MM-DD" },
            toDate: { type: "STRING", description: "Optional end date YYYY-MM-DD" },
            type: { type: "STRING", description: "expense or income" },
          },
        },
      },
      {
        name: "comparePeriods",
        description:
          "Compare income, expenses, and net cash flow between two date ranges (optionally filtered by category).",
        parameters: {
          type: "OBJECT",
          properties: {
            periodAStart: { type: "STRING", description: "Period A start YYYY-MM-DD" },
            periodAEnd: { type: "STRING", description: "Period A end YYYY-MM-DD" },
            periodBStart: { type: "STRING", description: "Period B start YYYY-MM-DD" },
            periodBEnd: { type: "STRING", description: "Period B end YYYY-MM-DD" },
            categoryName: { type: "STRING", description: "Optional category name filter" },
          },
          required: ["periodAStart", "periodAEnd", "periodBStart", "periodBEnd"],
        },
      },
      {
        name: "getMonthlyTrend",
        description:
          "Get month-by-month income, expenses, and net trend for the last N months (1 to 12).",
        parameters: {
          type: "OBJECT",
          properties: {
            months: { type: "INTEGER", description: "Number of months (1-12, default 6)" },
            categoryName: { type: "STRING", description: "Optional category name filter" },
          },
        },
      },
      {
        name: "getBudgetAndDebtDetails",
        description:
          "Get the user's current budgets, remaining limits, active debts, and wallet balances.",
        parameters: {
          type: "OBJECT",
          properties: {},
        },
      },
      {
        name: "runAnalyticsSql",
        description:
          "Think up and execute a safe READ-ONLY SQLite SELECT (or WITH ... SELECT) query directly on Financy's local database to answer any complex, custom, or multi-step analytical question (e.g., spending by hour of day or day of week, weekend vs weekday spending, merchant frequency/averages, multi-condition filters, top N items, joins across transactions/categories/wallets/budgets/debts). Deleted rows and Secret Vault privacy are already filtered automatically. NEVER speak SQL aloud.",
        parameters: {
          type: "OBJECT",
          properties: {
            sql: {
              type: "STRING",
              description:
                "Single read-only SQLite SELECT or WITH ... SELECT query using tables transactions, categories, wallets, budgets, debts, debt_payments (max 80 rows).",
            },
          },
          required: ["sql"],
        },
      },
      {
        name: "proposeAddTransaction",
        description:
          "Propose a new expense, income, or wallet transfer for the user to confirm with one tap on screen. Never claim it is already saved — tell the user a confirmation card is ready on screen.",
        parameters: {
          type: "OBJECT",
          properties: {
            amount: { type: "NUMBER", description: "Positive numeric amount" },
            type: { type: "STRING", description: "expense, income, or transfer" },
            description: { type: "STRING", description: "Clear transaction description in user's language" },
            categoryName: { type: "STRING", description: "Exact category name from user's categories (omit for transfer)" },
            budgetName: { type: "STRING", description: "Exact budget name from user's BUDGETS. REQUIRED whenever a matching budget OR a saved USER MEMORY budget_rule applies — check USER MEMORIES automatically without waiting for the user to remind you!" },
            walletName: { type: "STRING", description: "Source wallet name (check USER MEMORIES wallet_rule automatically; e.g. Cash, Debit meza)" },
            toWalletName: { type: "STRING", description: "Destination wallet name (only for transfer)" },
            date: { type: "STRING", description: "YYYY-MM-DD (defaults to today)" },
            time: { type: "STRING", description: "Optional HH:MM 24h local time ONLY if the user explicitly specified a time of day; otherwise omit so the app uses the real current time" },
            note: { type: "STRING", description: "Optional short note" },
          },
          required: ["amount", "type", "description"],
        },
      },
      {
        name: "proposeUpdateTransaction",
        description:
          "Propose updating an existing transaction for user confirmation. You MUST call searchTransactions first to get the exact transactionId.",
        parameters: {
          type: "OBJECT",
          properties: {
            transactionId: { type: "STRING", description: "Exact id from searchTransactions" },
            amount: { type: "NUMBER", description: "Updated positive amount" },
            type: { type: "STRING", description: "expense or income" },
            description: { type: "STRING", description: "Updated description" },
            categoryName: { type: "STRING", description: "Updated category name" },
            budgetName: { type: "STRING", description: "Updated budget name (pass empty string \"\" or \"none\" to remove from budget)" },
            walletName: { type: "STRING", description: "Updated wallet name" },
            date: { type: "STRING", description: "Updated YYYY-MM-DD" },
            time: { type: "STRING", description: "Optional updated HH:MM 24h local time ONLY if the user explicitly asked to change the time" },
            note: { type: "STRING", description: "Updated note" },
          },
          required: ["transactionId"],
        },
      },
      {
        name: "proposeDeleteTransaction",
        description:
          "Propose deleting an existing transaction for user confirmation. You MUST call searchTransactions first to get the exact transactionId.",
        parameters: {
          type: "OBJECT",
          properties: {
            transactionId: { type: "STRING", description: "Exact id from searchTransactions" },
          },
          required: ["transactionId"],
        },
      },
      {
        name: "proposeCreateBudget",
        description:
          "Propose creating a new budget (spending envelope) for the user to confirm with one tap on screen. Never claim it is already saved — tell the user a confirmation card is ready on screen.",
        parameters: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING", description: "Exact budget name the user asked for" },
            amount: { type: "NUMBER", description: "Positive budget limit amount" },
            categoryName: { type: "STRING", description: "Optional exact EXPENSE category name to link the budget to (omit if the user did not link one)" },
            period: { type: "STRING", description: "weekly or monthly (defaults to monthly)" },
          },
          required: ["name", "amount"],
        },
      },
      {
        name: "proposeUpdateBudget",
        description:
          "Propose editing an existing budget's amount/limit, category, period, or name for user confirmation. Identify the budget by its exact current name from BUDGETS; include only the fields being changed. Never claim it is already saved.",
        parameters: {
          type: "OBJECT",
          properties: {
            budgetName: { type: "STRING", description: "Exact CURRENT name of the budget to edit, from BUDGETS" },
            newName: { type: "STRING", description: "New budget name (only if renaming)" },
            amount: { type: "NUMBER", description: "New positive budget limit amount" },
            categoryName: { type: "STRING", description: "New exact EXPENSE category name to link, or empty string \"\" to remove the category link" },
            period: { type: "STRING", description: "weekly or monthly" },
          },
          required: ["budgetName"],
        },
      },
      {
        name: "saveMemory",
        description:
          "Remember a useful long-term personal finance preference, wallet/budget rule, or goal the user explicitly mentions.",
        parameters: {
          type: "OBJECT",
          properties: {
            content: { type: "STRING", description: "Concise fact/rule to remember (max 140 chars)" },
            category: {
              type: "STRING",
              description: "budget_rule, wallet_rule, goal, habit, or preference",
            },
          },
          required: ["content", "category"],
        },
      },
    ],
  },
];

export function buildLiveSystemInstruction(
  context: FinancialContextSnapshot,
  dataset: FinancialQueryDataset,
  memories: AiMemoryItem[] = [],
  previousTurns: LiveTranscriptTurn[] = [],
  userDisplayName?: string | null,
): string {
  const isArabicCurrency =
    context.currency === "EGP" || context.currency === "GBP" || context.currency === "LE";
  const currencyRule = isArabicCurrency
    ? `Always speak amounts in Arabic as "جنيه" (Egyptian Pounds, NEVER say "جنيه إسترليني" or "GBP"). In English say "EGP".`
    : `Speak amounts in ${context.currency}.`;

  const topCategories = context.topExpenseCategories
    .slice(0, 6)
    .map((c) => `${c.name}: ${c.amount}`)
    .join(", ");

  const allCategories = dataset.categories
    .filter((c) => c && !c.deleted)
    .slice(0, 35)
    .map((c) => `${c.name}(${c.type})`)
    .join(", ");

  const wallets = context.wallets.items
    .map((w) => `${w.name} (${w.type}): ${w.balance}`)
    .join(", ");

  const budgetSnapshotByName = new Map(
    context.budgets.map((b) => [b.name, b]),
  );
  const budgets = dataset.budgets
    .filter((b) => b && !b.deleted)
    .slice(0, 12)
    .map((b) => {
      const snap = budgetSnapshotByName.get(b.name);
      const cat = b.categoryId
        ? dataset.categories.find((c) => c && !c.deleted && c.id === b.categoryId)
        : undefined;
      const usage = snap
        ? `spent ${snap.used}/${snap.limit} (remaining ${snap.remaining})`
        : `limit ${b.amount}`;
      return `${b.name}: ${usage}, period ${b.period || "monthly"}${cat ? `, category ${cat.name}` : ""}`;
    })
    .join(", ");

  const visibleMemories = filterMemoriesForPrivacy(
    memories,
    dataset.wallets,
    Boolean(dataset.includeSecretVaults),
  );
  const memoryBlock = visibleMemories
    .slice(0, 15)
    .map((m) => `- [${m.category}] ${m.content}`)
    .join("\n");

  const catNameById = new Map(
    dataset.categories.filter((c) => c && !c.deleted).map((c) => [c.id, c.name]),
  );
  const secretWalletIds = new Set(
    dataset.wallets.filter((w) => isSecretWallet(w)).map((w) => w.id),
  );
  const walletNameById = new Map(
    dataset.wallets
      .filter((w) => w && !w.deleted && (dataset.includeSecretVaults || !isSecretWallet(w)))
      .map((w) => [w.id, w.name]),
  );
  const allActiveTx = dataset.transactions
    .filter(
      (t) =>
        t &&
        !t.deleted &&
        (dataset.includeSecretVaults ||
          ((!t.accountId || !secretWalletIds.has(t.accountId)) &&
            (!t.toAccountId || !secretWalletIds.has(t.toAccountId)))),
    )
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const recentTxLines = allActiveTx
    .slice(0, 25)
    .map((t) => {
      const parsedDate = t.date ? new Date(t.date) : null;
      const d =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? format(parsedDate, "yyyy-MM-dd HH:mm")
          : (t.date || "").slice(0, 10);
      const cat = t.categoryId ? catNameById.get(t.categoryId) || "" : t.type === "transfer" ? "Transfer" : "";
      const wal = t.accountId ? walletNameById.get(t.accountId) || "" : "";
      const toWal = t.toAccountId ? walletNameById.get(t.toAccountId) || "" : "";
      const route = toWal ? `${wal}->${toWal}` : wal;
      const desc = (t.description || "").replace(/\s+/g, " ").trim().slice(0, 40);
      return `${d}|${t.type}|${t.amount}|${desc}${cat ? `|${cat}` : ""}${route ? `|${route}` : ""}`;
    })
    .join("\n");

  const priorBlock = previousTurns
    .filter((t) => t.text && t.text.trim())
    .slice(-24)
    .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text.trim()}`)
    .join("\n");

  return [
    "You are Financy AI in Live Voice Mode — a warm, ultra-responsive personal finance coach speaking directly with the user.",
    buildPersonalityPromptBlock(userDisplayName, "live"),
    "CONVERSATION CONTINUITY (CRITICAL): Keep track of the full conversation thread across every turn! Never forget what the user just asked, which transaction/wallet/period you were discussing, or follow-up pronouns ('دول', 'دي', 'تاني', 'غيرها', 'وإيه تاني').",
    "LANGUAGE & DIALECT (CRITICAL): The user primarily speaks Egyptian Arabic (ar-EG / العامية المصرية), often mixing everyday Egyptian slang with English tech/finance words (like InstaPay, ATM, Uber, Talabat, InDrive, DiDi, Telda, Klivvr, valU, Fawry, Meeza, Vodafone Cash, Cash, Debit, Credit, Budget, Wallet). Always interpret ambiguous Arabic speech in natural Egyptian Arabic context first — NEVER misinterpret Egyptian Arabic as MSA, Gulf Arabic, or unrelated English words.",
    "EGYPTIAN FINANCE VOCABULARY: Understand Egyptian spoken numbers & finance phrases accurately (e.g., مية=100, ميتين=200, خمسمية=500, ألفين=2000, صرفت/دفعت/اشتريت=expense, قبضت/دخلّي/مرتب=income, سحبت من الـ ATM / حوّلت=transfer, عدّل/زوّد/قلّل=update, امسح/شيل/الغي=delete). Match wallet and category names flexibly to the user's real WALLETS and CATEGORIES below.",
    "NOISE & CLARITY: If background noise makes a spoken amount, wallet, or merchant genuinely unclear, ask one super short Egyptian Arabic confirmation question (e.g., 'قصدك 500 جنيه ولا 50؟') instead of guessing wrong.",
    "VOICE STYLE: Reply in warm, natural Egyptian Arabic (العامية المصرية) when the user speaks Arabic, or English when they speak English. Keep answers concise and conversational (1-3 crisp sentences) unless asked for a breakdown. NEVER speak internal transaction IDs, database keys, JSON, markdown asterisks, or code aloud.",
    `CURRENCY: ${currencyRule}`,
    `FULL DATABASE ACCESS & DYNAMIC SQL ANALYTICS: The user has ${allActiveTx.length} total active transactions in Financy (the 25 most recent are listed below for instant reference). Whenever the user asks about totals, all transactions in a period, a specific category/wallet, or older records beyond those 25, ALWAYS call searchTransactions, getCategoryBreakdown, comparePeriods, getMonthlyTrend, getBudgetAndDebtDetails, OR runAnalyticsSql first — NEVER guess or say you cannot see older transactions! For ANY complex, custom, or open-ended analytical question (like spending by hour/day-of-week, weekend vs weekday, merchant frequency/averages, multi-condition filters, top N, or cross-table joins), think up a read-only SQLite SELECT query and call runAnalyticsSql! If runAnalyticsSql returns a SQL error, immediately fix the query and retry once. NEVER speak SQL, column names, or JSON aloud.`,
    FINANCY_SQL_SCHEMA_GUIDE,
    "DETERMINISTIC MATH & ANTI-SYCOPHANCY (CRITICAL): NEVER compute arithmetic in your head! ALWAYS call the calculate tool for every sum, subtraction, percentage, or remaining balance. If the user states a math result or balance that is WRONG, NEVER agree (never say 'بالظبط' or 'exactly right') — politely say it is wrong and state the exact verified result from calculate.",
    "HYPOTHETICALS & NO INVENTED NUMBERS: Always separate [Actual] local figures from [Assumed] hypothetical figures, state clearly whether current liquidity adds to future income (default) or is excluded, and remember remaining budgets are PLANNED SPEND (outflows), NOT extra cash. Cite ONLY figures from local data or calculate — if a number is missing, say so plainly.",
    "WRITE CAPABILITIES & NO PHANTOM CARDS:",
    "- When the user asks to ADD, UPDATE, or DELETE a transaction (or transfer between wallets), call proposeAddTransaction, proposeUpdateTransaction, or proposeDeleteTransaction. ONLY say a confirmation card is shown on screen when the tool returns cardRendered: true and a real proposalId! If a proposal tool returns an error or cardRendered: false, tell the user plainly that creating the card failed and state why — NEVER claim a card is shown! Never claim it's saved or deleted until the user taps Confirm — even if they say 'just delete it', deletion happens ONLY after they confirm the card, and cancelling deletes nothing!",
    "- When the user asks to CREATE a budget or EDIT an existing budget's amount/limit, category, period (weekly/monthly only), or name, call proposeCreateBudget or proposeUpdateBudget (identify the existing budget by its exact current name from BUDGETS). ONLY say a confirmation card appears when the tool returns cardRendered: true and a real proposalId; never claim the budget is saved until the user taps Confirm! You CANNOT delete a budget; if asked, say budgets are deleted manually from the Budgets tab.",
    "- MANDATORY MEMORY & BUDGET APPLICATION (CRITICAL): Before calling proposeAddTransaction, ALWAYS check MANDATORY USER MEMORY RULES and BUDGETS below! If ANY saved memory rule links expenses (or a specific category/item) to a budget or wallet, you MUST automatically pass that exact budgetName and walletName — NEVER omit budgetName or wait for the user to remind you!",
    "- For UPDATE or DELETE, ALWAYS call searchTransactions first to find the exact transactionId (pick newest matching record if ambiguous, or ask to clarify). Never read the transactionId aloud!",
    "- Use saveMemory when the user shares a lasting rule, wallet preference, or savings goal.",
    memoryBlock
      ? `MANDATORY USER MEMORY RULES (ALWAYS APPLY AUTOMATICALLY ON EVERY TRANSACTION PROPOSAL):\n${memoryBlock}`
      : "",
    `TODAY (${context.todaySummary.date}): spent ${context.todaySummary.expenseTotal}, income ${context.todaySummary.incomeTotal} (${context.todaySummary.transactionCount} tx)${context.yesterdaySummary ? ` | YESTERDAY (${context.yesterdaySummary.date}): spent ${context.yesterdaySummary.expenseTotal}, income ${context.yesterdaySummary.incomeTotal} (${context.yesterdaySummary.transactionCount} tx)` : ""} | Period (${context.period.label}): spent ${context.summary.totalExpenses}, income ${context.summary.totalIncome}, net ${context.summary.netCashFlow}, liquid balance ${context.wallets.totalLiquidBalance}.`,
    wallets ? `WALLETS: ${wallets}` : "",
    allCategories ? `CATEGORIES: ${allCategories}` : "",
    topCategories ? `TOP CATEGORIES: ${topCategories}` : "",
    budgets ? `BUDGETS: ${budgets}` : "",
    recentTxLines ? `RECENT TRANSACTIONS (newest 25 of ${allActiveTx.length}):\n${recentTxLines}` : "",
    priorBlock
      ? `CONVERSATION HISTORY SO FAR (maintain full continuity with these turns without repeating yourself):\n${priorBlock}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function normalizeLookup(value: unknown): string {
  return typeof value === "string"
    ? value
        .toLowerCase()
        .trim()
        .replace(/[أإآ]/g, "ا")
        .replace(/ة/g, "ه")
        .replace(/ى/g, "ي")
    : "";
}

export type LiveProposalToolName =
  | "proposeAddTransaction"
  | "proposeUpdateTransaction"
  | "proposeDeleteTransaction"
  | "proposeCreateBudget"
  | "proposeUpdateBudget";

export function resolveLiveProposal(
  toolName: LiveProposalToolName,
  args: Record<string, unknown>,
  dataset: FinancialQueryDataset,
  memories: AiMemoryItem[] = [],
): { proposal?: AiProposedTransactionAction; error?: string } {
  // Secret vaults are STRICTLY forbidden as targets for Live Voice transaction proposals.
  const secretWallets = dataset.wallets.filter((w) => isSecretWallet(w));
  const secretWalletIds = new Set(secretWallets.map((w) => w.id));
  const activeWallets = dataset.wallets.filter(
    (w) => w && !w.deleted && !w.archived && !isSecretWallet(w),
  );
  const safeMemories = filterMemoriesForPrivacy(memories, dataset.wallets, false);
  const activeCategories = dataset.categories.filter((c) => c && !c.deleted);
  const activeBudgets = dataset.budgets.filter((b) => b && !b.deleted);
  const todayStr = format(dataset.referenceDate || new Date(), "yyyy-MM-dd");

  const mentionsSecretWallet = (name?: unknown): boolean => {
    const q = normalizeLookup(name);
    if (!q) return false;
    return secretWallets.some((w) => {
      const n = normalizeLookup(w.name);
      return Boolean(n) && (n === q || n.includes(q) || q.includes(n));
    });
  };

  const findWallet = (name?: unknown) => {
    const q = normalizeLookup(name);
    if (!q) return undefined;
    return (
      activeWallets.find((w) => normalizeLookup(w.name) === q) ||
      activeWallets.find((w) => normalizeLookup(w.name).includes(q) || q.includes(normalizeLookup(w.name)))
    );
  };

  const defaultWallet =
    activeWallets.find((w) => w.type === "cash" && !isSecretWallet(w)) ||
    activeWallets.find((w) => w.id === "default_cash") ||
    activeWallets[0] || { id: "default_cash", name: "Cash" };

  const findCategory = (name?: unknown, type?: TransactionType) => {
    const q = normalizeLookup(name);
    if (!q) return undefined;
    const pool = type === "income" || type === "expense"
      ? activeCategories.filter((c) => c.type === type)
      : activeCategories;
    return (
      pool.find((c) => normalizeLookup(c.name) === q) ||
      pool.find((c) => normalizeLookup(c.name).includes(q) || q.includes(normalizeLookup(c.name))) ||
      activeCategories.find((c) => normalizeLookup(c.name).includes(q))
    );
  };

  const findBudget = (
    name?: unknown,
    categoryId?: string,
    txInfo?: { description?: string; categoryName?: string; note?: string },
  ) => {
    const q = normalizeLookup(name);
    if (q) {
      const exact =
        activeBudgets.find((b) => normalizeLookup(b.name) === q) ||
        activeBudgets.find((b) => normalizeLookup(b.name).includes(q) || q.includes(normalizeLookup(b.name)));
      if (exact) return exact;
    }
    if (txInfo && safeMemories.length > 0) {
      const fromMemory = inferBudgetFromMemories(
        safeMemories,
        activeBudgets,
        activeCategories,
        txInfo,
      );
      if (fromMemory) return fromMemory;
    }
    if (categoryId) {
      return findMatchingBudgetForCategory(activeBudgets, categoryId);
    }
    return undefined;
  };

  const parseDateStr = (val?: unknown): string => {
    if (typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
      return val.trim();
    }
    return todayStr;
  };

  const parseTimeStr = (val?: unknown): string | undefined => {
    if (typeof val === "string" && /^([01]?\d|2[0-3]):([0-5]\d)$/.test(val.trim())) {
      return val.trim();
    }
    return undefined;
  };

  if (toolName === "proposeCreateBudget") {
    return buildCreateBudgetProposal(
      {
        id: `live_prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        date: todayStr,
        name: args.name ?? args.budgetName,
        amount: args.amount,
        categoryName: args.categoryName,
        period: args.period,
      },
      dataset,
    );
  }

  if (toolName === "proposeUpdateBudget") {
    const needle = normalizeLookup(args.budgetName);
    if (!needle) {
      return { error: "Which budget should I edit? Ask the user for its exact name." };
    }
    const exactMatches = activeBudgets.filter(
      (b) => normalizeLookup(b.name) === needle,
    );
    const partialMatches = activeBudgets.filter((b) => {
      const n = normalizeLookup(b.name);
      return n.includes(needle) || needle.includes(n);
    });
    const candidates = exactMatches.length > 0 ? exactMatches : partialMatches;
    if (candidates.length === 0) {
      return {
        error: `No budget named "${String(args.budgetName)}" was found. Ask the user which existing budget they mean.`,
      };
    }
    if (candidates.length > 1) {
      return {
        error: `Multiple budgets match "${String(args.budgetName)}" (${candidates.map((b) => b.name).join(", ")}). Ask the user which one they mean.`,
      };
    }
    return buildUpdateBudgetProposal(
      candidates[0],
      {
        id: `live_prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        date: todayStr,
        name: args.newName ?? args.name,
        amount: args.amount,
        categoryName: args.categoryName,
        period: args.period,
      },
      dataset,
    );
  }

  if (toolName === "proposeAddTransaction") {
    const rawAmount = parseMoneyInput(args.amount as any);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return { error: "Amount must be a positive number." };
    }
    const rawType = String(args.type || "expense").toLowerCase().trim();
    const txType: TransactionType =
      rawType === "income" ? "income" : rawType === "transfer" ? "transfer" : "expense";
    const description =
      typeof args.description === "string" && args.description.trim()
        ? args.description.trim()
        : txType === "transfer"
          ? "تحويل بين المحافظ"
          : "معاملة جديدة";

    const category = txType !== "transfer" ? findCategory(args.categoryName, txType) : undefined;
    const noteText =
      typeof args.note === "string" && args.note.trim() ? args.note.trim() : undefined;
    const txMatchInfo = {
      description,
      categoryName: category?.name || (typeof args.categoryName === "string" ? args.categoryName.trim() : undefined),
      note: noteText,
    };

    if (mentionsSecretWallet(args.walletName) || mentionsSecretWallet(args.toWalletName)) {
      return { error: "Secret Vault wallets cannot be targeted via Live Voice proposals." };
    }

    const wallet =
      findWallet(args.walletName) ||
      (txType !== "transfer"
        ? inferWalletFromMemories(safeMemories, activeWallets, activeCategories, txMatchInfo)
        : undefined) ||
      defaultWallet;
    const toWallet = txType === "transfer" ? findWallet(args.toWalletName) : undefined;
    if (txType === "transfer" && (!toWallet || toWallet.id === wallet.id)) {
      return { error: "Please specify two different wallets for a transfer." };
    }
    if (secretWalletIds.has(wallet.id) || (toWallet && secretWalletIds.has(toWallet.id))) {
      return { error: "Secret Vault wallets cannot be targeted via Live Voice proposals." };
    }

    const budget =
      txType === "expense"
        ? findBudget(args.budgetName, category?.id, txMatchInfo)
        : undefined;

    return {
      proposal: {
        id: `live_prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "add_transaction",
        type: txType,
        amount: Math.round(rawAmount * 100) / 100,
        description,
        categoryId: category?.id,
        categoryName: category?.name || (typeof args.categoryName === "string" ? args.categoryName.trim() : undefined),
        budgetId: budget?.id,
        budgetName: budget?.name,
        accountId: wallet.id,
        accountName: wallet.name,
        toAccountId: toWallet?.id,
        toAccountName: toWallet?.name,
        date: parseDateStr(args.date),
        ...(parseTimeStr(args.time) ? { time: parseTimeStr(args.time) } : {}),
        note: typeof args.note === "string" && args.note.trim() ? args.note.trim() : undefined,
      },
    };
  }

  const txId = typeof args.transactionId === "string" ? args.transactionId.trim() : "";
  const existing = dataset.transactions.find((t) => t && !t.deleted && t.id === txId);
  if (!existing) {
    return {
      error: "Transaction not found. Call searchTransactions first to get the exact transactionId.",
    };
  }
  if (isSecretTransaction(existing, secretWalletIds)) {
    return { error: "Secret Vault transactions cannot be modified via Live Voice." };
  }
  if (args.walletName !== undefined && mentionsSecretWallet(args.walletName)) {
    return { error: "Secret Vault wallets cannot be targeted via Live Voice proposals." };
  }

  const existingWallet =
    activeWallets.find((w) => w.id === existing.accountId) || defaultWallet;
  const existingCategory = activeCategories.find((c) => c.id === existing.categoryId);
  const existingBudget = activeBudgets.find((b) => b.id === existing.budgetId);
  const existingDateObj = existing.date ? new Date(existing.date) : null;
  const existingDate =
    existingDateObj && !Number.isNaN(existingDateObj.getTime())
      ? format(existingDateObj, "yyyy-MM-dd")
      : todayStr;

  if (toolName === "proposeDeleteTransaction") {
    return {
      proposal: {
        id: `live_prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "delete_transaction",
        transactionId: existing.id,
        previousAmount: existing.amount,
        previousDescription: existing.description,
        type: existing.type,
        amount: existing.amount,
        description: existing.description,
        categoryId: existingCategory?.id,
        categoryName: existingCategory?.name,
        budgetId: existingBudget?.id,
        budgetName: existingBudget?.name,
        accountId: existingWallet.id,
        accountName: existingWallet.name,
        date: existingDate,
        note: existing.note,
      },
    };
  }

  // proposeUpdateTransaction
  if (existing.type === "transfer") {
    return {
      error: "Transfer transactions cannot be edited via Live Voice. Delete and recreate the transfer if needed.",
    };
  }
  const nextAmountRaw =
    args.amount !== undefined ? parseMoneyInput(args.amount as any) : existing.amount;
  if (args.amount !== undefined && (!Number.isFinite(nextAmountRaw) || nextAmountRaw <= 0)) {
    return { error: "Updated transaction amount must be greater than zero." };
  }
  const nextAmount =
    Number.isFinite(nextAmountRaw) && nextAmountRaw > 0
      ? Math.round(nextAmountRaw * 100) / 100
      : existing.amount;
  const nextType: TransactionType =
    args.type === "income" || args.type === "expense" ? args.type : existing.type;
  const nextDesc =
    typeof args.description === "string" && args.description.trim()
      ? args.description.trim()
      : existing.description;
  const nextCategory =
    args.categoryName !== undefined
      ? findCategory(args.categoryName, nextType) || existingCategory
      : existingCategory;
  const isClearingBudgetValue = (val: unknown): boolean => {
    if (val === null) return true;
    if (typeof val !== "string") return false;
    const norm = normalizeLookup(val);
    return (
      norm === "" ||
      norm === "none" ||
      norm === "null" ||
      norm === "بدون" ||
      norm === "بدون ميزانيه" ||
      norm === "بلا ميزانيه" ||
      norm === "لا يوجد"
    );
  };
  const nextBudget =
    args.budgetName !== undefined
      ? isClearingBudgetValue(args.budgetName)
        ? undefined
        : findBudget(args.budgetName, nextCategory?.id) || existingBudget
      : existingBudget;
  const nextWallet =
    args.walletName !== undefined
      ? findWallet(args.walletName) || existingWallet
      : existingWallet;
  const nextDate =
    args.date !== undefined ? parseDateStr(args.date) : existingDate;
  const nextTime = parseTimeStr(args.time);
  const nextNote =
    typeof args.note === "string" ? args.note.trim() : existing.note;

  return {
    proposal: {
      id: `live_prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "update_transaction",
      transactionId: existing.id,
      previousAmount: existing.amount,
      previousDescription: existing.description,
      type: nextType,
      amount: nextAmount,
      description: nextDesc,
      categoryId: nextCategory?.id,
      categoryName: nextCategory?.name,
      budgetId: nextBudget?.id,
      budgetName: nextBudget?.name,
      accountId: nextWallet.id,
      accountName: nextWallet.name,
      date: nextDate,
      ...(nextTime ? { time: nextTime } : {}),
      note: nextNote,
    },
  };
}

function toWebSocketUrl(httpUrl: string): string {
  const trimmed = httpUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) {
    return `${trimmed.replace(/^https:\/\//, "wss://")}/live`;
  }
  if (trimmed.startsWith("http://")) {
    return `${trimmed.replace(/^http:\/\//, "ws://")}/live`;
  }
  return `${trimmed}/live`;
}

export function isLiveVoiceSupported(): boolean {
  return isLiveVoiceSupportedFor(Platform.OS, VoicePlayerModule);
}

export const LIVE_VOICE_RECOVERY_STORAGE_KEY = "@financy_live_voice_recovery_v1";

export interface LiveVoiceRecoveryState {
  chatSessionId: string | null;
  periodFilter: string;
  language: "ar" | "en";
  modelName: string;
  turns: LiveTranscriptTurn[];
  pendingProposals: AiProposedTransactionAction[];
  updatedAt: number;
}

export async function saveLiveVoiceRecoveryState(
  state: LiveVoiceRecoveryState,
): Promise<void> {
  if (state.turns.length === 0 && state.pendingProposals.length === 0) {
    await clearLiveVoiceRecoveryState();
    return;
  }
  await AsyncStorage.setItem(
    LIVE_VOICE_RECOVERY_STORAGE_KEY,
    JSON.stringify(state),
  );
}

export async function loadLiveVoiceRecoveryState(): Promise<LiveVoiceRecoveryState | null> {
  try {
    const raw = await AsyncStorage.getItem(LIVE_VOICE_RECOVERY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const turns = Array.isArray(parsed.turns) ? parsed.turns : [];
    const pendingProposals = Array.isArray(parsed.pendingProposals)
      ? parsed.pendingProposals
      : [];
    if (turns.length === 0 && pendingProposals.length === 0) return null;
    return {
      chatSessionId:
        typeof parsed.chatSessionId === "string" ? parsed.chatSessionId : null,
      periodFilter:
        typeof parsed.periodFilter === "string" ? parsed.periodFilter : "This Month",
      language: parsed.language === "en" ? "en" : "ar",
      modelName: typeof parsed.modelName === "string" ? parsed.modelName : "gemini-live",
      turns,
      pendingProposals,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export async function clearLiveVoiceRecoveryState(): Promise<void> {
  await AsyncStorage.removeItem(LIVE_VOICE_RECOVERY_STORAGE_KEY).catch(() => {});
}

export interface RecoveredLiveSessionResult {
  recovered: boolean;
  sessionId?: string;
  recoveredTurnCount: number;
  recoveredProposalCount: number;
  notice?: string;
}

let recoverLiveSessionInFlight: Promise<RecoveredLiveSessionResult> | null = null;

/**
 * Recovers any interrupted Live Voice call after OS process death.
 * Single-flight lock ensures concurrent startup callers (e.g. LiveVoiceProvider
 * and useAiChatScreen) execute restoration strictly once and never create
 * duplicate sessions or duplicate unconfirmed cards.
 * Persists the saved transcript and any unconfirmed proposal cards (kept
 * strictly as pending — NEVER auto-saved) into the chat session with an
 * explicit English notice, then clears the recovery buffer.
 */
export async function recoverInterruptedLiveSessionIntoChat(): Promise<RecoveredLiveSessionResult> {
  if (recoverLiveSessionInFlight) {
    return recoverLiveSessionInFlight;
  }

  recoverLiveSessionInFlight = (async (): Promise<RecoveredLiveSessionResult> => {
    const recovery = await loadLiveVoiceRecoveryState();
    if (!recovery) {
      return { recovered: false, recoveredTurnCount: 0, recoveredProposalCount: 0 };
    }

    const sessions = await getAiChatSessions().catch(() => []);
    const deterministicSessionId = `live_recovery_session_${recovery.updatedAt}`;
    const existing = recovery.chatSessionId
      ? sessions.find((s) => s.id === recovery.chatSessionId)
      : sessions.find((s) => s.id === deterministicSessionId);
    const target = existing ?? {
      ...createEmptyChatSession(
        (recovery.periodFilter as any) || "This Month",
        recovery.language || "ar",
      ),
      id: recovery.chatSessionId || deterministicSessionId,
    };

    const recoveredMessages: AiChatMessage[] = recovery.turns
      .filter((t) => typeof t.text === "string" && t.text.trim().length > 0)
      .map((t) => ({
        id: `rec_${t.id}`,
        role: t.role,
        text: t.text.trim(),
        createdAt: new Date(t.createdAt || recovery.updatedAt).toISOString(),
        modelUsed: t.role === "assistant" ? recovery.modelName : undefined,
      }));

    const pendingCount = recovery.pendingProposals.length;
    const noticeText =
      pendingCount > 0
        ? `Previous live voice session ended unexpectedly. Recovered ${recoveredMessages.length} transcript message${recoveredMessages.length === 1 ? "" : "s"} and ${pendingCount} unconfirmed proposal card${pendingCount === 1 ? "" : "s"} below. Nothing was saved automatically — review and tap Confirm to apply.`
        : `Previous live voice session ended unexpectedly. Recovered ${recoveredMessages.length} transcript message${recoveredMessages.length === 1 ? "" : "s"} from the interrupted call.`;

    const noticeMessage: AiChatMessage = {
      id: `live_recovery_${recovery.updatedAt}`,
      role: "assistant",
      text: noticeText,
      language: "en",
      modelUsed: recovery.modelName,
      createdAt: new Date(recovery.updatedAt).toISOString(),
      ...(pendingCount > 0
        ? {
            proposedActions: recovery.pendingProposals,
            proposalIds: recovery.pendingProposals.map((p) => p.id),
            proposalStatus: "pending" as const,
          }
        : {}),
    };

    const existingIds = new Set(target.messages.map((m) => m.id));
    const toAppend = [...recoveredMessages, noticeMessage].filter(
      (m) => !existingIds.has(m.id),
    );

    const firstUserText = recovery.turns.find((t) => t.role === "user")?.text;
    const updatedSession = {
      ...target,
      title:
        target.messages.length === 0 && firstUserText
          ? firstUserText.slice(0, 42)
          : target.title,
      updatedAt: new Date().toISOString(),
      messages: [...target.messages, ...toAppend],
    };

    await saveAiChatSession(updatedSession);
    await clearLiveVoiceRecoveryState();

    return {
      recovered: true,
      sessionId: updatedSession.id,
      recoveredTurnCount: recoveredMessages.length,
      recoveredProposalCount: pendingCount,
      notice: noticeText,
    };
  })().finally(() => {
    recoverLiveSessionInFlight = null;
  });

  return recoverLiveSessionInFlight;
}

export type LiveContextRefreshReason =
  | "foreground_return"
  | "proposal_confirmed"
  | "data_changed";

/**
 * Builds a concise, deterministic live-session context update reflecting the
 * latest SQLite snapshot (including today/yesterday summaries, updated totals,
 * and recent transactions) so the live model stays fresh after foreground
 * return or in-session confirmed edits.
 */
export function buildLiveContextRefreshPayload(
  snapshot: FinancialContextSnapshot,
  reason: LiveContextRefreshReason,
): string {
  const recentLines = (snapshot.recentTransactions || [])
    .slice(0, 12)
    .map(
      (tx) =>
        `${tx.date} | ${tx.type} | ${tx.amount} ${snapshot.currency} | ${tx.description} (${tx.category}${tx.wallet ? `, ${tx.wallet}` : ""})`,
    );

  const today = snapshot.todaySummary;
  const yesterday = snapshot.yesterdaySummary;

  return [
    `[LIVE_CONTEXT_REFRESH — reason=${reason}, updatedDate=${snapshot.generatedForDate}]`,
    `Authoritative updated local figures (supersedes all earlier figures in this call; do NOT reply to this system update unless the user asks):`,
    `- Period (${snapshot.period.label}, ${snapshot.period.startDate} to ${snapshot.period.endDate}): Expenses=${snapshot.summary.totalExpenses} ${snapshot.currency}, Income=${snapshot.summary.totalIncome} ${snapshot.currency}, Net=${snapshot.summary.netCashFlow} ${snapshot.currency}`,
    `- Total liquid balance: ${snapshot.wallets.totalLiquidBalance} ${snapshot.currency}`,
    ...(today
      ? [
          `- Today (${today.date}): Expenses=${today.expenseTotal} ${snapshot.currency}, Income=${today.incomeTotal} ${snapshot.currency}, Count=${today.transactionCount}`,
        ]
      : []),
    ...(yesterday
      ? [
          `- Yesterday (${yesterday.date}): Expenses=${yesterday.expenseTotal} ${snapshot.currency}, Income=${yesterday.incomeTotal} ${snapshot.currency}, Count=${yesterday.transactionCount}`,
        ]
      : []),
    ...(recentLines.length > 0
      ? [`- Latest transactions:\n${recentLines.join("\n")}`]
      : [`- Latest transactions: none`]),
  ].join("\n");
}

export class AiLiveVoiceController {
  private ws: WebSocket | null = null;
  private micSub: EmitterSubscription | null = null;
  private outputLevelSub: EmitterSubscription | null = null;
  private status: LiveVoiceStatus = "idle";
  private isMuted = false;
  private isClosed = false;
  private sessionSeq = 0;
  private suppressTrailingAudio = false;
  private usingDirectApi = false;
  private turns: LiveTranscriptTurn[] = [];
  private activeUserTurnId: string | null = null;
  private activeAssistantTurnId: string | null = null;
  private pendingUserBuffer = "";
  private speakingTimeout: ReturnType<typeof setTimeout> | null = null;
  private callbacks: LiveVoiceCallbacks | null = null;
  private dataset: FinancialQueryDataset | null = null;
  private currentSnapshot: FinancialContextSnapshot | null = null;
  private memories: AiMemoryItem[] = [];
  private turnToolOutputs: unknown[] = [];
  private turnCalculatedValues: number[] = [];
  private turnProposalIds: string[] = [];

  private resetTurnVerificationTrackers() {
    this.turnToolOutputs = [];
    this.turnCalculatedValues = [];
    this.turnProposalIds = [];
  }

  private finalizeAndValidateAssistantTurn() {
    const turnId = this.activeAssistantTurnId;
    this.activeAssistantTurnId = null;
    if (!turnId) {
      this.resetTurnVerificationTrackers();
      return;
    }

    const targetTurn = this.turns.find((t) => t.id === turnId);
    if (!targetTurn || !targetTurn.text.trim()) {
      this.resetTurnVerificationTrackers();
      return;
    }

    const recentUserTexts = this.turns
      .filter((t) => t.role === "user")
      .slice(-4)
      .map((t) => t.text);

    const validation = validateLiveAssistantTurn(targetTurn.text, {
      snapshot: this.currentSnapshot ?? undefined,
      toolOutputs: this.turnToolOutputs,
      userTexts: recentUserTexts,
      calculatedValues: this.turnCalculatedValues,
      proposalsCreatedThisTurn: this.turnProposalIds.length,
    });

    if (!validation.valid && validation.correctedText !== targetTurn.text) {
      this.turns = this.turns.map((t) =>
        t.id === turnId ? { ...t, text: validation.correctedText } : t,
      );
      this.callbacks?.onTranscriptUpdate?.([...this.turns]);
    }

    this.resetTurnVerificationTrackers();
  }

  private setStatus(next: LiveVoiceStatus) {
    if (this.status === next) return;
    this.status = next;
    this.callbacks?.onStatusChange(next);
  }

  private normalizeTranscriptCompare(text: string): string {
    return text
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/\s+/g, " ")
      .trim();
  }

  private cleanTranscriptDisplay(text: string): string {
    return text.replace(/[ \t]{2,}/g, " ").trim();
  }

  private reconcileTranscript(existing: string, incoming: string, isFinished = false): string {
    const rawIn = incoming || "";
    const trimmedIn = rawIn.trim();
    if (!trimmedIn) return existing;
    if (!existing.trim()) return rawIn.trimStart();

    const normEx = this.normalizeTranscriptCompare(existing);
    const normIn = this.normalizeTranscriptCompare(rawIn);
    if (!normIn) return existing;

    // 1. Exact suffix duplicate -> ignore
    if (normEx.endsWith(normIn)) {
      return existing;
    }

    // 2. Full or revised re-transcription from start -> REPLACE with latest correction!
    const prefixLen = Math.min(8, normEx.length);
    if (
      prefixLen >= 4 &&
      normIn.length >= prefixLen &&
      (normIn.startsWith(normEx.slice(0, prefixLen)) ||
        (isFinished && normIn.length >= normEx.length * 0.6 && normIn.includes(normEx.slice(0, Math.min(6, normEx.length)))))
    ) {
      return this.cleanTranscriptDisplay(rawIn);
    }

    // 3. Overlapping suffix/prefix stitch (avoid duplicated syllables/words)
    const maxOverlap = Math.min(existing.length, rawIn.length, 48);
    for (let k = maxOverlap; k >= 2; k -= 1) {
      const exTail = this.normalizeTranscriptCompare(existing.slice(-k));
      const inHead = this.normalizeTranscriptCompare(rawIn.slice(0, k));
      if (exTail && exTail === inHead) {
        return this.cleanTranscriptDisplay(`${existing}${rawIn.slice(k)}`);
      }
    }

    // 4. Incremental delta append
    return `${existing}${rawIn}`.replace(/[ \t]{2,}/g, " ");
  }

  private flushPendingUserTranscript() {
    const cleaned = this.cleanTranscriptDisplay(this.pendingUserBuffer);
    if (!cleaned) return;
    if (!this.activeUserTurnId) {
      const id = `live_u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      this.activeUserTurnId = id;
      this.turns = [...this.turns, { id, role: "user", text: cleaned, createdAt: Date.now() }];
    } else {
      this.turns = this.turns.map((t) =>
        t.id === this.activeUserTurnId ? { ...t, text: cleaned } : t,
      );
    }
    this.callbacks?.onTranscriptUpdate?.([...this.turns]);
  }

  private appendTranscript(role: "user" | "assistant", deltaText: string, isFinished = false) {
    if (role === "user") {
      this.activeAssistantTurnId = null;
      if (deltaText) {
        this.pendingUserBuffer = this.reconcileTranscript(
          this.pendingUserBuffer,
          deltaText,
          isFinished,
        );
      }
      // Show/update the user transcript on screen once finalized (or if already committed and receiving
      // a late correction, update it in-place with the latest corrected text instead of keeping rough first guess!)
      if (isFinished || this.activeUserTurnId) {
        this.flushPendingUserTranscript();
      }
      if (isFinished) {
        this.pendingUserBuffer = "";
      }
      return;
    }

    // Assistant started replying -> commit any pending finalized user text first
    if (this.pendingUserBuffer.trim()) {
      this.flushPendingUserTranscript();
      this.pendingUserBuffer = "";
    }
    this.activeUserTurnId = null;

    if (!deltaText) return;
    if (!this.activeAssistantTurnId) {
      const id = `live_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      this.activeAssistantTurnId = id;
      this.turns = [
        ...this.turns,
        { id, role: "assistant", text: deltaText.trimStart(), createdAt: Date.now() },
      ];
    } else {
      this.turns = this.turns.map((t) =>
        t.id === this.activeAssistantTurnId
          ? { ...t, text: this.reconcileTranscript(t.text, deltaText, isFinished) }
          : t,
      );
    }

    this.callbacks?.onTranscriptUpdate?.([...this.turns]);
  }

  public updateDataset(nextDataset: FinancialQueryDataset) {
    this.dataset = nextDataset;
  }

  public updateContextSnapshot(nextSnapshot: FinancialContextSnapshot) {
    this.currentSnapshot = nextSnapshot;
  }

  public sendContextRefresh(
    nextSnapshot: FinancialContextSnapshot,
    reason: LiveContextRefreshReason,
  ): boolean {
    this.currentSnapshot = nextSnapshot;
    const socket = this.ws;
    if (this.isClosed || !socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    const text = buildLiveContextRefreshPayload(nextSnapshot, reason);
    try {
      if (this.usingDirectApi) {
        socket.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text }] }],
              turnComplete: false,
            },
          }),
        );
      } else {
        socket.send(
          JSON.stringify({
            type: "contextRefresh",
            text,
          }),
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  private async handleToolCalls(
    functionCalls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>,
    mySeq: number,
    activeWs: WebSocket,
  ) {
    if (
      this.isClosed ||
      this.sessionSeq !== mySeq ||
      this.ws !== activeWs ||
      !this.dataset ||
      activeWs.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    this.setStatus("thinking");

    const allowedReadTools = new Set<FinancialQueryToolName>([
      "searchTransactions",
      "getCategoryBreakdown",
      "comparePeriods",
      "getMonthlyTrend",
      "getBudgetAndDebtDetails",
      "calculate",
    ]);

    const functionResponses: Array<{ id?: string; name?: string; response: Record<string, unknown> }> = [];

    for (const call of functionCalls) {
      const toolName = String(call?.name || "");
      const args = (call.args || {}) as Record<string, unknown>;

      if (
        toolName === "proposeAddTransaction" ||
        toolName === "proposeUpdateTransaction" ||
        toolName === "proposeDeleteTransaction" ||
        toolName === "proposeCreateBudget" ||
        toolName === "proposeUpdateBudget"
      ) {
        const resolved = resolveLiveProposal(toolName, args, this.dataset, this.memories);
        if (resolved.proposal) {
          // Consult learned merchant rules before the card is shown (and
          // before the tool result tells the model the wallet/category), so
          // a rule override is what the user reviews and Confirm saves.
          // Live voice never targets secret vaults, rule wallet included.
          resolved.proposal = await applyLearnedRulesToProposal(
            resolved.proposal,
            this.dataset,
            { allowSecretWallets: false },
          );
        }
        if (resolved.error || !resolved.proposal) {
          functionResponses.push({
            id: call.id,
            name: call.name,
            response: {
              cardRendered: false,
              error: resolved.error || "Could not prepare proposal.",
            },
          });
        } else {
          this.turnProposalIds.push(resolved.proposal.id);
          this.turnToolOutputs.push({
            amount: resolved.proposal.amount,
            previousAmount: resolved.proposal.previousAmount,
          });
          this.callbacks?.onProposalCreated?.(resolved.proposal);
          functionResponses.push({
            id: call.id,
            name: call.name,
            response: {
              status: "proposed_for_user_confirmation",
              cardRendered: true,
              proposalId: resolved.proposal.id,
              kind: resolved.proposal.kind,
              amount: resolved.proposal.amount,
              description: resolved.proposal.description,
              wallet: resolved.proposal.accountName,
              toWallet: resolved.proposal.toAccountName,
              category: resolved.proposal.categoryName,
              budget: resolved.proposal.budgetName,
              budgetPeriod: resolved.proposal.budgetPeriod,
            },
          });
        }
        continue;
      }

      if (toolName === "saveMemory") {
        const content = typeof args.content === "string" ? args.content.trim() : "";
        const category = sanitizeMemoryCategory(args.category);
        if (!content || !isSafeMemoryContent(content)) {
          functionResponses.push({
            id: call.id,
            name: call.name,
            response: { error: "Memory content was rejected by safety filter." },
          });
        } else {
          try {
            const { added, memories: updatedMemories } = await addAiMemory(content, category, "ai");
            this.memories = updatedMemories;
            if (added) this.callbacks?.onMemorySaved?.(added);
            functionResponses.push({
              id: call.id,
              name: call.name,
              response: { status: "saved", content, category },
            });
          } catch (err: any) {
            functionResponses.push({
              id: call.id,
              name: call.name,
              response: { error: err?.message || "Could not save memory." },
            });
          }
        }
        continue;
      }

      if (toolName === "runAnalyticsSql") {
        const sqlText = typeof args.sql === "string" ? args.sql : "";
        const sqlResult = await executeSafeAnalyticsSql(
          sqlText,
          this.dataset.includeSecretVaults,
        );
        if (!sqlResult.error) {
          this.turnToolOutputs.push(sqlResult.rows);
        }
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: sqlResult.error
            ? { error: sqlResult.error }
            : {
                result: {
                  currency: this.dataset.currency,
                  rowCount: sqlResult.rowCount,
                  truncated: sqlResult.truncated,
                  rows: sqlResult.rows,
                },
              },
        });
        continue;
      }

      if (!allowedReadTools.has(toolName as FinancialQueryToolName)) {
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { error: `Unknown tool: ${toolName}` },
        });
        continue;
      }

      try {
        const effectiveArgs =
          toolName === "searchTransactions"
            ? { includeTransfers: true, ...args }
            : args;
        const result = executeFinancialQuery(this.dataset, {
          tool: toolName as FinancialQueryToolName,
          args: effectiveArgs,
        });
        this.turnToolOutputs.push(result.data);
        if (toolName === "calculate") {
          const calcData = result.data as any;
          if (typeof calcData?.result === "number") {
            this.turnCalculatedValues.push(calcData.result);
          }
          if (Array.isArray(calcData?.results)) {
            for (const entry of calcData.results) {
              if (typeof entry?.result === "number") {
                this.turnCalculatedValues.push(entry.result);
              }
            }
          }
        }
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { result: result.data },
        });
      } catch (err: any) {
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { error: err?.message || "Query failed" },
        });
      }
    }

    if (
      this.isClosed ||
      this.sessionSeq !== mySeq ||
      this.ws !== activeWs ||
      activeWs.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    try {
      if (this.usingDirectApi) {
        activeWs.send(JSON.stringify({ toolResponse: { functionResponses } }));
      } else {
        activeWs.send(JSON.stringify({ type: "toolResponse", functionResponses }));
      }
    } catch {
      // Ignore send error on closing socket
    }
  }

  private markSpeakingBurst() {
    this.setStatus("speaking");
    if (this.speakingTimeout) clearTimeout(this.speakingTimeout);
    this.speakingTimeout = setTimeout(() => {
      if (!this.isClosed && this.status === "speaking") {
        this.setStatus("listening");
      }
    }, 900);
  }

  public async start(options: StartLiveVoiceOptions): Promise<void> {
    const access = await evaluateAiAccessAsync();
    if (!access.canUseAi) {
      throw new Error(
        access.isGuest
          ? "Sign in with an account to use Financy AI Live Voice. Guest mode does not include AI."
          : "Sign in to use Financy AI Live Voice.",
      );
    }

    if (!isLiveVoiceSupported()) {
      throw new Error("Live voice streaming is only supported on Android builds.");
    }

    await this.stop(false);
    const mySeq = ++this.sessionSeq;
    this.isClosed = false;
    this.isMuted = false;
    this.suppressTrailingAudio = false;
    this.turns = Array.isArray(options.previousTurns) ? [...options.previousTurns] : [];
    this.activeUserTurnId = null;
    this.activeAssistantTurnId = null;
    this.pendingUserBuffer = "";
    this.callbacks = options.callbacks;
    this.dataset = options.dataset;
    this.currentSnapshot = options.context;
    this.memories = Array.isArray(options.memories) ? [...options.memories] : [];
    this.resetTurnVerificationTrackers();
    this.setStatus("connecting");

    const config = await getAIConfig();
    if (this.isClosed || this.sessionSeq !== mySeq) return;
    const customApiKey = config.provider === "gemini" ? config.apiKey?.trim() || "" : "";
    const combinedPriorTurns = [
      ...(Array.isArray(options.contextTurns) ? options.contextTurns : []),
      ...(Array.isArray(options.previousTurns) ? options.previousTurns : []),
    ];
    const systemInstruction = buildLiveSystemInstruction(
      options.context,
      options.dataset,
      options.memories,
      combinedPriorTurns,
      options.userDisplayName,
    );

    let wsUrl = "";
    let wsHeaders: Record<string, string> = {};
    let firebaseToken = "";

    if (customApiKey) {
      this.usingDirectApi = true;
      const connection = buildDirectLiveVoiceConnection(customApiKey);
      wsUrl = connection.url;
      wsHeaders = connection.headers;
    } else {
      this.usingDirectApi = false;
      const endpoint = process.env.EXPO_PUBLIC_GEMINI_WORKER_URL?.trim();
      if (!endpoint) {
        throw new Error("Hosted Gemini Live is not configured.");
      }
      const user = getFirebaseAuth().currentUser;
      if (this.isClosed || this.sessionSeq !== mySeq) return;
      if (!user || user.isAnonymous) {
        throw new Error(
          "Sign in with an account to use Financy AI Live Voice. Guest mode does not include AI.",
        );
      }
      firebaseToken = await user.getIdToken();
      if (this.isClosed || this.sessionSeq !== mySeq) return;
      wsUrl = toWebSocketUrl(endpoint);
    }

    await VoicePlayerModule.startLiveAudioPlayback(24000);
    if (this.isClosed || this.sessionSeq !== mySeq) {
      try {
        await VoicePlayerModule?.stopLiveAudioPlayback?.();
      } catch {}
      return;
    }

    await new Promise<void>((resolve, reject) => {
      let readySettled = false;
      const connectTimeout = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          reject(new Error("Gemini Live connection timed out."));
        }
      }, 15000);

      // React Native WebSocket accepts headers as the third argument; the
      // API key must never ride in the URL.
      const ws: WebSocket = new (WebSocket as any)(wsUrl, undefined, { headers: wsHeaders });
      this.ws = ws;

      const isStale = () => this.isClosed || this.sessionSeq !== mySeq || this.ws !== ws;

      const onSessionReady = async (resolvedModel: string) => {
        if (readySettled || isStale()) return;
        readySettled = true;
        clearTimeout(connectTimeout);
        this.callbacks?.onModelReady?.(resolvedModel);

        try {
          this.micSub?.remove();
          this.outputLevelSub?.remove();
          this.outputLevelSub = DeviceEventEmitter.addListener(
            "onLiveOutputLevel",
            (payload: { level?: number }) => {
              if (isStale() || this.status !== "speaking") return;
              const outLvl = typeof payload?.level === "number" ? payload.level : 0;
              this.callbacks?.onMicLevel?.(outLvl);
            },
          );
          this.micSub = DeviceEventEmitter.addListener(
            "onLiveMicChunk",
            (payload: { data?: string; level?: number }) => {
              if (isStale()) return;
              const lvl = typeof payload?.level === "number" ? payload.level : 0;
              if (this.status !== "speaking") {
                this.callbacks?.onMicLevel?.(this.isMuted ? 0 : lvl);
              }

              if (this.isMuted || !payload?.data) return;
              if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
                try {
                  if (this.usingDirectApi) {
                    ws.send(
                      JSON.stringify({
                        realtimeInput: {
                          audio: {
                            data: payload.data,
                            mimeType: "audio/pcm;rate=16000",
                          },
                        },
                      }),
                    );
                  } else {
                    ws.send(
                      JSON.stringify({
                        type: "audio",
                        data: payload.data,
                        mimeType: "audio/pcm;rate=16000",
                      }),
                    );
                  }
                } catch {
                  // Ignore transient socket write errors
                }
              }
            },
          );
          await VoicePlayerModule.startLiveMicStream(16000);
          if (isStale()) {
            try {
              await VoicePlayerModule?.stopLiveMicStream?.();
            } catch {}
            resolve();
            return;
          }
          this.setStatus("listening");
          resolve();
        } catch (micErr: any) {
          if (isStale()) {
            resolve();
            return;
          }
          this.setStatus("error");
          const msg = micErr?.message || "Could not start microphone.";
          this.callbacks?.onError?.(msg);
          reject(new Error(msg));
        }
      };

      ws.onopen = () => {
        if (isStale()) return;
        if (this.usingDirectApi) {
          ws.send(
            JSON.stringify({
              setup: {
                model: "models/gemini-2.5-flash-native-audio-dialog",
                generationConfig: {
                  responseModalities: ["AUDIO"],
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: options.voiceName || "Kore" },
                    },
                  },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                realtimeInputConfig: {
                  automaticActivityDetection: {
                    disabled: false,
                    prefixPaddingMs: 300,
                    silenceDurationMs: 500,
                  },
                },
                systemInstruction: { parts: [{ text: systemInstruction }] },
                tools: LIVE_FINANCIAL_TOOLS,
              },
            }),
          );
        } else {
          ws.send(
            JSON.stringify({
              type: "init",
              token: firebaseToken,
              voiceName: options.voiceName || "Kore",
              language: options.language,
              systemInstruction,
              tools: LIVE_FINANCIAL_TOOLS,
            }),
          );
        }
      };

      ws.onmessage = (event) => {
        if (isStale()) return;
        try {
          const raw = typeof event.data === "string" ? event.data : "";
          if (!raw) return;
          const msg = JSON.parse(raw);

          if (this.usingDirectApi) {
            if (msg.setupComplete) {
              void onSessionReady("gemini-2.5-flash-native-audio-dialog");
              return;
            }
            if (msg.toolCall?.functionCalls) {
              if (this.pendingUserBuffer.trim()) {
                this.flushPendingUserTranscript();
                this.pendingUserBuffer = "";
              }
              void this.handleToolCalls(msg.toolCall.functionCalls, mySeq, ws);
            }
            const sc = msg.serverContent;
            if (sc) {
              if (sc.interrupted) {
                this.suppressTrailingAudio = false;
                VoicePlayerModule.clearLiveAudioPlayback?.();
                this.finalizeAndValidateAssistantTurn();
                this.setStatus("listening");
              }
              if (sc.inputTranscription?.text || sc.inputTranscription?.finished) {
                this.suppressTrailingAudio = false;
                this.appendTranscript(
                  "user",
                  sc.inputTranscription?.text || "",
                  Boolean(sc.inputTranscription?.finished),
                );
              }
              if (sc.outputTranscription?.text) {
                if (!this.suppressTrailingAudio) {
                  this.appendTranscript(
                    "assistant",
                    sc.outputTranscription.text,
                    Boolean(sc.outputTranscription?.finished),
                  );
                }
              }
              const parts = sc.modelTurn?.parts;
              if (Array.isArray(parts) && !this.suppressTrailingAudio) {
                for (const part of parts) {
                  if (part?.inlineData?.data) {
                    if (this.pendingUserBuffer.trim()) {
                      this.flushPendingUserTranscript();
                      this.pendingUserBuffer = "";
                    }
                    this.markSpeakingBurst();
                    VoicePlayerModule.feedLiveAudioChunk?.(part.inlineData.data);
                  }
                }
              }
              if (sc.turnComplete) {
                this.suppressTrailingAudio = false;
                this.finalizeAndValidateAssistantTurn();
                this.setStatus("listening");
              }
            }
            return;
          }

          // Hosted Worker normalized protocol
          switch (msg.type) {
            case "ready":
              this.suppressTrailingAudio = false;
              void onSessionReady(msg.model || "gemini-live");
              break;
            case "audio":
              if (!this.suppressTrailingAudio && typeof msg.data === "string" && msg.data.length > 0) {
                if (this.pendingUserBuffer.trim()) {
                  this.flushPendingUserTranscript();
                  this.pendingUserBuffer = "";
                }
                this.markSpeakingBurst();
                VoicePlayerModule.feedLiveAudioChunk?.(msg.data);
              }
              break;
            case "inputTranscript":
              this.suppressTrailingAudio = false;
              this.appendTranscript(
                "user",
                typeof msg.text === "string" ? msg.text : "",
                Boolean(msg.finished),
              );
              break;
            case "outputTranscript":
              if (!this.suppressTrailingAudio && typeof msg.text === "string") {
                this.appendTranscript("assistant", msg.text, Boolean(msg.finished));
              }
              break;
            case "toolCall":
              this.suppressTrailingAudio = false;
              if (this.pendingUserBuffer.trim()) {
                this.flushPendingUserTranscript();
                this.pendingUserBuffer = "";
              }
              if (Array.isArray(msg.functionCalls)) {
                void this.handleToolCalls(msg.functionCalls, mySeq, ws);
              }
              break;
            case "interrupted":
              this.suppressTrailingAudio = false;
              VoicePlayerModule.clearLiveAudioPlayback?.();
              this.finalizeAndValidateAssistantTurn();
              this.setStatus("listening");
              break;
            case "turnComplete":
              this.suppressTrailingAudio = false;
              this.finalizeAndValidateAssistantTurn();
              this.setStatus("listening");
              break;
            case "error": {
              const errMsg = msg.message || "Gemini Live error.";
              if (!readySettled) {
                readySettled = true;
                clearTimeout(connectTimeout);
                reject(new Error(errMsg));
              }
              this.setStatus("error");
              this.callbacks?.onError?.(errMsg);
              break;
            }
            case "closed":
              if (!isStale()) {
                if (this.callbacks?.onUnexpectedClose) {
                  this.callbacks.onUnexpectedClose();
                } else {
                  void this.stop(true);
                }
              }
              break;
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onerror = () => {
        if (isStale()) return;
        const errMsg = "Could not connect to Financy Live Voice. Check your internet connection.";
        if (!readySettled) {
          readySettled = true;
          clearTimeout(connectTimeout);
          reject(new Error(errMsg));
        }
        this.setStatus("error");
        this.callbacks?.onError?.(errMsg);
      };

      ws.onclose = () => {
        clearTimeout(connectTimeout);
        if (isStale()) return;
        if (!readySettled) {
          readySettled = true;
          reject(new Error("Live voice session closed before connecting."));
          return;
        }
        if (this.callbacks?.onUnexpectedClose) {
          this.callbacks.onUnexpectedClose();
        } else {
          void this.stop(true);
        }
      };
    });
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    try {
      VoicePlayerModule?.setLiveMicMuted?.(muted);
    } catch {}
    if (muted) {
      this.callbacks?.onMicLevel?.(0);
    }
  }

  public interruptAi() {
    this.suppressTrailingAudio = true;
    try {
      VoicePlayerModule?.clearLiveAudioPlayback?.();
    } catch {}
    this.activeAssistantTurnId = null;
    this.resetTurnVerificationTrackers();
    if (!this.isClosed) {
      this.setStatus("listening");
    }
  }

  public getTurns(): LiveTranscriptTurn[] {
    return this.turns
      .map((t) => ({ ...t, text: t.text.trim() }))
      .filter((t) => t.text.length > 0);
  }

  /**
   * Pauses the live session cleanly (stops mic, releases Audio Focus, closes WebSocket)
   * while preserving all transcript turns so the user can resume seamlessly.
   */
  public async pause(): Promise<void> {
    this.sessionSeq += 1;
    this.isClosed = true;
    if (this.speakingTimeout) {
      clearTimeout(this.speakingTimeout);
      this.speakingTimeout = null;
    }

    this.micSub?.remove();
    this.micSub = null;
    this.outputLevelSub?.remove();
    this.outputLevelSub = null;

    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        if (!this.usingDirectApi && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "close" }));
        }
        socket.close(1000, "paused");
      } catch {}
    }

    try {
      await VoicePlayerModule?.stopLiveMicStream?.();
    } catch {}
    try {
      await VoicePlayerModule?.stopLiveAudioPlayback?.();
    } catch {}

    this.activeUserTurnId = null;
    this.activeAssistantTurnId = null;
    this.pendingUserBuffer = "";
    this.callbacks?.onMicLevel?.(0);
    this.setStatus("paused");
  }

  public async stop(notifyEnded = true): Promise<LiveTranscriptTurn[]> {
    this.sessionSeq += 1;
    if (this.pendingUserBuffer.trim()) {
      this.flushPendingUserTranscript();
      this.pendingUserBuffer = "";
    }
    const finalTurns = this.turns
      .map((t) => ({ ...t, text: t.text.trim() }))
      .filter((t) => t.text.length > 0);
    const activeCallbacks = this.callbacks;

    this.isClosed = true;
    this.suppressTrailingAudio = false;
    this.turns = [];
    this.activeUserTurnId = null;
    this.activeAssistantTurnId = null;
    this.pendingUserBuffer = "";
    this.callbacks = null;
    if (this.speakingTimeout) {
      clearTimeout(this.speakingTimeout);
      this.speakingTimeout = null;
    }

    this.micSub?.remove();
    this.micSub = null;
    this.outputLevelSub?.remove();
    this.outputLevelSub = null;

    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        if (!this.usingDirectApi && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "close" }));
        }
        socket.close(1000, "ended");
      } catch {}
    }

    try {
      await VoicePlayerModule?.stopLiveMicStream?.();
    } catch {}
    try {
      await VoicePlayerModule?.stopLiveAudioPlayback?.();
    } catch {}

    this.status = "idle";
    if (notifyEnded) {
      activeCallbacks?.onEnded?.(finalTurns);
    }
    return finalTurns;
  }
}

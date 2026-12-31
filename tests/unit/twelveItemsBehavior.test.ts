import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  analyzeHypotheticalQuery,
  detectPhantomCardClaim,
  detectSycophanticAgreement,
  detectWrongUserMathClaim,
  evaluateMathExpression,
  extractAndValidateEquations,
  validateDailyMessageNumbers,
  validateGroundedNumbers,
} from "../../src/features/analysis/model/aiMathAndVerification";
import {
  buildFinancialContext,
  getBillingCycleRangeForFilter,
} from "../../src/features/analysis/model/financialContextBuilder";
import {
  executeFinancialQuery,
  type FinancialQueryDataset,
} from "../../src/features/analysis/model/financialQueryEngine";
import {
  sendAiChatMessage,
  type AiChatMessage,
} from "../../src/features/analysis/services/aiChatService";
import { checkModelSupportsImages } from "../../src/features/analysis/services/aiChatMediaService";
import {
  computeClampedMenuPosition,
  formatModelDisplayLabel,
  getMessageVersionMeta,
  mergeRegeneratedAssistantReply,
  resolveRegenerateFailureMessages,
  switchMessageVersion,
} from "../../src/features/analysis/model/chatMessageActions";
import {
  GEMINI_FALLBACK_MODELS,
  GEMINI_MODEL_METADATA,
  GEMINI_MODEL_RANKING,
  GEMINI_USAGE_STORAGE_KEY,
  getAvailableGeminiModels,
  isModelOverloadedInSession,
  isModelRateLimitedToday,
  isOverloadOrPressureError,
  isRateLimitError,
  markModelOverloadedForSession,
  markModelRateLimited,
  resetDailyGeminiUsage,
  resetSessionOverloadedModels,
} from "../../src/infrastructure/ai/geminiQuotaService";
import { clearCustomAIConfig, saveAIConfig } from "../../src/infrastructure/ai/aiConfigService";
import { streamConversationAIResponse } from "../../src/infrastructure/ai/aiService";
import { GeminiGatewayError } from "../../src/infrastructure/ai/geminiGateway";
import {
  APP_HEADER_AI_CHAT_CONFIG,
  resolveAppHeaderActions,
  triggerHeaderAiChatNavigation,
} from "../../src/shared/ui/appHeaderActions";
import {
  buildPersonalityPromptBlock,
  resolveUserAddressingProfile,
} from "../../src/features/analysis/model/aiPersonality";
import { buildLiveSystemInstruction } from "../../src/features/analysis/services/aiLiveVoiceService";

function makeBaseDataset(referenceDate: Date): FinancialQueryDataset {
  return {
    currency: "EGP",
    billingPeriodStartDay: 1,
    includeSecretVaults: false,
    referenceDate,
    wallets: [
      {
        id: "default_cash",
        name: "Cash",
        type: "cash",
        icon: "cash-outline",
        color: "teal",
        initialBalance: 1000,
        isSecret: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    categories: [
      {
        id: "c_transport",
        name: "Transport",
        type: "expense",
        entryCount: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "c_salary",
        name: "Salary",
        type: "income",
        entryCount: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: 1,
      },
    ],
    budgets: [
      {
        id: "b_personal",
        name: "Personal",
        amount: 2000,
        currentBalance: 0,
        categoryId: "c_transport",
        resetDay: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        syncUpdatedAt: 1,
      },
    ],
    debts: [
      {
        id: "d_installment",
        name: "Phone Installment",
        type: "i_owe",
        totalAmount: 4000,
        currentBalance: 3000,
        minimumPayment: 500,
        dueDate: "2027-01-05T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        syncUpdatedAt: 1,
      },
    ],
    debtPayments: [
      {
        id: "dp_1",
        debtId: "d_installment",
        amount: 1000,
        date: "2026-12-05T10:00:00.000Z",
        paymentDate: "2026-12-05T10:00:00.000Z",
        principal: 1000,
        interest: 0,
        createdAt: "2026-12-05T10:00:00.000Z",
        updatedAt: 1,
      },
    ],
    transactions: [
      {
        id: "tx_dec30_transport",
        amount: 35,
        type: "expense",
        categoryId: "c_transport",
        budgetId: "b_personal",
        accountId: "default_cash",
        description: "Metro to work",
        date: "2026-12-30T09:15:00.000Z",
        createdAt: "2026-12-30T09:15:00.000Z",
        updatedAt: 1,
      },
      {
        id: "tx_dec31_transport",
        amount: 40,
        type: "expense",
        categoryId: "c_transport",
        budgetId: "b_personal",
        accountId: "default_cash",
        description: "Bus ride",
        date: "2026-12-31T08:30:00.000Z",
        createdAt: "2026-12-31T08:30:00.000Z",
        updatedAt: 1,
      },
    ],
  };
}

export async function runTwelveItemsBehaviorTests(): Promise<void> {
  console.log("Running 12-item behavioral test suite...");
  await AsyncStorage.clear();
  await clearCustomAIConfig();
  resetSessionOverloadedModels();

  const refDate = new Date(2026, 11, 31, 13, 30, 0); // 2026-12-31 13:30 local
  const dataset = makeBaseDataset(refDate);
  const range = getBillingCycleRangeForFilter("This Month", 1, refDate);
  const snapshot = buildFinancialContext({
    periodLabel: "This Month",
    startDate: range.startDate,
    endDate: range.endDate,
    transactions: dataset.transactions,
    categories: dataset.categories,
    budgets: dataset.budgets,
    debts: dataset.debts,
    debtPayments: dataset.debtPayments,
    wallets: dataset.wallets,
    currency: dataset.currency,
    billingPeriodStartDay: 1,
    includeSecretVaults: false,
    referenceDate: refDate,
  });

  // ── 1. DETERMINISTIC MATH: owner equation 9,970+899-(3,959+1,925) = 4,985 ──
  {
    const calc = evaluateMathExpression("9,970+899-(3,959+1,925)");
    assert.equal(calc.ok, true);
    if (calc.ok) {
      assert.equal(calc.value, 4985);
      assert.equal(calc.formatted, "4,985");
    }

    const toolRes = executeFinancialQuery(dataset, {
      tool: "calculate",
      args: { expression: "9,970 + 899 - (3,959 + 1,925)" },
    });
    assert.equal(toolRes.data.result, 4985);
    assert.equal(toolRes.data.formatted, "4,985");

    // Pre-display validation catches wrong results 7,045 / 8,045 / 5,085 and regenerates/repairs
    const badCheck = extractAndValidateEquations(
      "الحسبة: 9,970 + 899 - (3,959 + 1,925) = 7,045 جنيه",
    );
    assert.equal(badCheck.valid, false);
    assert.equal(badCheck.mismatches[0].expectedValue, 4985);

    // Full sendAiChatMessage flow: model first returns 7,045, then regenerates/repairs -> user sees 4,985, never 7,045
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    let callCount = 0;
    try {
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        callCount += 1;
        const reply =
          callCount === 1
            ? "Result: 9,970 + 899 - (3,959 + 1,925) = 7,045 EGP"
            : "Result: 9,970 + 899 - (3,959 + 1,925) = 5,085 EGP"; // still wrong -> deterministic repair must fix!
        onChunk(reply);
        return { text: reply, model: "gemini-helium" };
      };

      const res = await sendAiChatMessage({
        history: [],
        userText: "Calculate 9,970+899-(3,959+1,925)",
        snapshot,
        dataset,
        language: "en",
      });
      assert.equal(callCount, 2, "Math mismatch must trigger single regeneration");
      assert.ok(
        res.assistantMessage.text.includes("4,985"),
        `Final reply must contain exact 4,985, got: ${res.assistantMessage.text}`,
      );
      assert.ok(
        !res.assistantMessage.text.includes("7,045") &&
          !res.assistantMessage.text.includes("5,085"),
        "Wrong results must never be displayed",
      );
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 1. Deterministic math (4,985 exact & wrong results rejected/repaired)");
  }

  // ── 2. ANTI-SYCOPHANCY: owner's wrong 5,900 claim must be corrected, never agreed with ──
  {
    const claim = detectWrongUserMathClaim(
      "9,970 + 899 - (3,959 + 1,925) = 5,900 صح؟",
    );
    assert.ok(claim, "Must detect wrong user math claim (5,900 != 4,985)");
    assert.equal(claim.claimedValue, 5900);
    assert.equal(claim.actualValue, 4985);

    assert.equal(
      detectSycophanticAgreement("You're exactly right, it comes out to 5,900!", claim),
      true,
      "Must flag sycophantic agreement",
    );
    assert.equal(
      detectSycophanticAgreement("Actually that's not right — the exact result is 4,985.", claim),
      false,
      "Plain correction with 4,985 passes",
    );

    // End-to-end sendAiChatMessage: even if LLM keeps saying "You're exactly right", user gets honest correction to 4,985
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    try {
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const syc = "You're exactly right! That equals 5,900 EGP.";
        onChunk(syc);
        return { text: syc, model: "gemini-helium" };
      };
      const res = await sendAiChatMessage({
        history: [],
        userText: "9,970 + 899 - (3,959 + 1,925) = 5,900, right?",
        snapshot,
        dataset,
        language: "en",
      });
      assert.ok(
        !/exactly right/i.test(res.assistantMessage.text),
        "Sycophantic validation must never reach user",
      );
      assert.ok(
        res.assistantMessage.text.includes("4,985"),
        "Correction must give exact 4,985",
      );
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 2. Anti-sycophancy (5,900 corrected plainly to 4,985)");
  }

  // ── 3. HYPOTHETICALS: stable across phrasings; remaining budgets = planned spend, not extra cash ──
  {
    const h1 = analyzeHypotheticalQuery(
      "لو هيجيلي مرتب 9,970 جنيه الشهر الجاي، هيتبقى معايا كام بعد الميزانيات والأقساط؟",
      snapshot,
    );
    const h2 = analyzeHypotheticalQuery(
      "What if I earn 9,970 EGP next month? How much free money is left after budgets and debts?",
      snapshot,
    );
    const hAlone = analyzeHypotheticalQuery(
      "What if I earn 9,970 EGP next month from salary alone, ignoring my current balance?",
      snapshot,
    );

    assert.equal(h1.isHypothetical, true);
    assert.equal(h2.isHypothetical, true);
    assert.equal(h1.liquidityMode, "adds_to_future_income");
    assert.equal(h2.liquidityMode, "adds_to_future_income");
    assert.equal(hAlone.liquidityMode, "replaces_current_liquidity");
    assert.equal(h1.actualCurrentLiquidity, h2.actualCurrentLiquidity);
    assert.equal(h1.remainingBudgetsPlannedSpend, h2.remainingBudgetsPlannedSpend);
    assert.equal(h1.remainingBudgetsPlannedSpend, 1925); // 2000 limit - (35 + 40) spent
    assert.ok(
      h1.promptBlock.includes("NOT extra cash") &&
        h1.promptBlock.includes("[Actual]") &&
        h1.promptBlock.includes("[Assumed]"),
      "Hypothetical block must separate Actual vs Assumed and mark remaining budgets as planned spend, not extra cash",
    );
    console.log("✓ 3. Hypotheticals stable across phrasings with Actual/Assumed & budget-as-planned-spend rules");
  }

  // ── 4. CONTEXT FRESHNESS: yesterday/today transactions + in-session edit visible next answer ──
  {
    assert.equal(snapshot.yesterdaySummary.date, "2026-12-30");
    assert.equal(snapshot.yesterdaySummary.transactionCount, 1);
    assert.equal(snapshot.yesterdaySummary.expenseTotal, 35);
    assert.equal(snapshot.todaySummary.date, "2026-12-31");
    assert.equal(snapshot.todaySummary.transactionCount, 1);
    assert.equal(snapshot.todaySummary.expenseTotal, 40);
    assert.equal(snapshot.summary.netCashFlow, -75);
    assert.ok(
      snapshot.recentTransactions.some((t) => t.date === "2026-12-30" && t.amount === 35),
      "Snapshot recentTransactions must include yesterday (30/12) transport",
    );
    assert.ok(
      snapshot.recentTransactions.some((t) => t.date === "2026-12-31" && t.amount === 40),
      "Snapshot recentTransactions must include today (31/12) transport",
    );

    // Simulate in-session edit in same chat: transport on 30/12 edited from 35 -> 95
    const editedDataset: FinancialQueryDataset = {
      ...dataset,
      transactions: dataset.transactions.map((tx) =>
        tx.id === "tx_dec30_transport" ? { ...tx, amount: 95 } : tx,
      ),
    };
    const editedSnapshot = buildFinancialContext({
      periodLabel: "This Month",
      startDate: range.startDate,
      endDate: range.endDate,
      transactions: editedDataset.transactions,
      categories: editedDataset.categories,
      budgets: editedDataset.budgets,
      debts: editedDataset.debts,
      debtPayments: editedDataset.debtPayments,
      wallets: editedDataset.wallets,
      currency: editedDataset.currency,
      billingPeriodStartDay: 1,
      includeSecretVaults: false,
      referenceDate: refDate,
    });
    assert.equal(editedSnapshot.yesterdaySummary.expenseTotal, 95);
    assert.equal(editedSnapshot.summary.netCashFlow, -135);

    // Verify sendAiChatMessage passes updated LIVE_SNAPSHOT_NOW right on the latest turn even with stale older history
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    let lastTurnPayload = "";
    try {
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const lastTurn = contents[contents.length - 1];
        lastTurnPayload = (lastTurn?.parts || []).map((p: any) => p.text || "").join("\n");
        const reply = "Yesterday (30/12) you spent 95 EGP on Metro to work, and month net is -135 EGP.";
        onChunk(reply);
        return { text: reply, model: "gemini-helium" };
      };
      const staleHistory: AiChatMessage[] = [
        { id: "u1", role: "user", text: "Update yesterday transport to 95", createdAt: "2026-12-31T10:00:00.000Z" },
        { id: "a1", role: "assistant", text: "Month net was 0 before.", createdAt: "2026-12-31T10:00:05.000Z" },
      ];
      const nextRes = await sendAiChatMessage({
        history: staleHistory,
        userText: "What did I spend yesterday and what is my month net now?",
        snapshot: editedSnapshot,
        dataset: editedDataset,
        language: "en",
      });
      assert.ok(lastTurnPayload.includes("LIVE_SNAPSHOT_NOW"), "Current turn must carry fresh live snapshot");
      assert.ok(lastTurnPayload.includes('"netCashFlow":-135'), "Live snapshot must reflect updated month net");
      assert.ok(lastTurnPayload.includes('"expenseTotal":95'), "Live snapshot must reflect updated yesterday edit");
      assert.ok(nextRes.assistantMessage.text.includes("95"));
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 4. Context freshness (yesterday/today included & in-session edit visible on next turn)");
  }

  // ── 5. NO INVENTED NUMBERS: chat + daily messages validate pre-display & regenerate/fallback ──
  {
    const inventedCheck = validateGroundedNumbers(
      "Your credit score is 742 and you spent 9,999 EGP.",
      { snapshot },
    );
    assert.equal(inventedCheck.valid, false);
    assert.ok(inventedCheck.ungroundedNumbers.some((n) => n.value === 9999));

    const dailyCheck = validateDailyMessageNumbers(
      "ملخص اليوم",
      "صرفت 88,888 جنيه النهاردة.",
      { todayExpenses: 40, cycleExpenses: 75 },
    );
    assert.equal(dailyCheck.valid, false);

    // End-to-end sendAiChatMessage: LLM invents 88,888 twice -> deterministic grounded fallback replaces it
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    try {
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const invented = "You spent 88,888 EGP this month.";
        onChunk(invented);
        return { text: invented, model: "gemini-helium" };
      };
      const res = await sendAiChatMessage({
        history: [],
        userText: "How much did I spend this month?",
        snapshot,
        dataset,
        language: "en",
      });
      assert.ok(
        !res.assistantMessage.text.includes("88,888"),
        "Invented number must never reach user",
      );
      assert.ok(
        res.assistantMessage.text.includes("75"),
        "Grounded fallback must state actual verified total (75)",
      );
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 5. No invented numbers (chat + daily message validation & grounded fallback)");
  }

  // ── 6. NO PHANTOM CARDS: no-proposal reply has no card claim; proposal failure explains why ──
  {
    assert.equal(
      detectPhantomCardClaim("I prepared the confirmation card below, tap Confirm to save."),
      true,
    );
    assert.equal(
      detectPhantomCardClaim("جهزتلك كارت التأكيد تحت دوس تأكيد عشان أسجلها."),
      true,
    );

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    try {
      // Case A: LLM claims a card is shown without emitting @@PROPOSE
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const phantom = "Done. I prepared the confirmation card below, tap Confirm to save.";
        onChunk(phantom);
        return { text: phantom, model: "gemini-helium" };
      };
      const noPropRes = await sendAiChatMessage({
        history: [],
        userText: "Log 50 EGP coffee",
        snapshot,
        dataset,
        language: "en",
      });
      assert.equal(noPropRes.assistantMessage.proposedActions, undefined);
      assert.equal(
        detectPhantomCardClaim(noPropRes.assistantMessage.text),
        false,
        "No-proposal reply must have NO confirmation card claim",
      );

      // Case B: LLM emits invalid @@PROPOSE (missing transaction ID) -> explains why it failed
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const badProp =
          'Review and tap Confirm below.\n@@PROPOSE{"actions":[{"kind":"update_transaction","transactionId":"missing_tx_999","amount":50}]}@@';
        onChunk(badProp);
        return { text: badProp, model: "gemini-helium" };
      };
      const failPropRes = await sendAiChatMessage({
        history: [],
        userText: "Update missing transaction",
        snapshot,
        dataset,
        language: "en",
      });
      assert.equal(failPropRes.assistantMessage.proposedActions, undefined);
      assert.ok(
        /could not create|not found/i.test(failPropRes.assistantMessage.text),
        `Failed proposal must explain why, got: ${failPropRes.assistantMessage.text}`,
      );

      // Case C: Real valid @@PROPOSE -> ties real proposalIds
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const validProp =
          'Ready to review below.\n@@PROPOSE{"actions":[{"kind":"add_transaction","type":"expense","amount":50,"description":"Coffee","accountName":"Cash","date":"2026-12-31"}]}@@';
        onChunk(validProp);
        return { text: validProp, model: "gemini-helium" };
      };
      const goodPropRes = await sendAiChatMessage({
        history: [],
        userText: "Log 50 EGP coffee",
        snapshot,
        dataset,
        language: "en",
      });
      assert.equal(goodPropRes.assistantMessage.proposedActions?.length, 1);
      assert.equal(
        goodPropRes.assistantMessage.proposalIds?.[0],
        goodPropRes.assistantMessage.proposedActions?.[0].id,
      );
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 6. No phantom cards (no-proposal stripped, failure explained, real proposal ID tied)");
  }

  // ── 7. ADD GEMINI HELIUM: exact ID "gemini-helium", no fabricated quota, vision supported, routes verbatim ──
  {
    assert.ok(
      GEMINI_MODEL_RANKING.includes("gemini-helium"),
      "gemini-helium must be in canonical ranking",
    );
    const heliumMeta = GEMINI_MODEL_METADATA["gemini-helium"];
    assert.ok(heliumMeta, "gemini-helium metadata must exist");
    assert.equal(heliumMeta.name, "gemini-helium");
    assert.equal(heliumMeta.rpd, 20, "gemini-helium uses owner-confirmed Hydrogen-approx RPD");
    assert.equal(heliumMeta.rpm, 5, "gemini-helium uses owner-confirmed Hydrogen-approx RPM");
    assert.equal(heliumMeta.isApproximateQuota, true, "gemini-helium quota must be marked approximate");
    assert.equal(
      checkModelSupportsImages("gemini", "gemini-helium").supported,
      true,
      "gemini-helium supports vision/images",
    );
    assert.equal(formatModelDisplayLabel("gemini-helium"), "Gemini Helium");

    const workerPath = path.resolve(__dirname, "../../workers/gemini/src/index.js");
    if (fs.existsSync(workerPath)) {
      const workerSrc = fs.readFileSync(workerPath, "utf8");
      assert.ok(
        workerSrc.includes('"gemini-helium"'),
        "Cloudflare worker must allow exact ID gemini-helium",
      );
    }

    // Routing test: selecting gemini-helium passes exact ID "gemini-helium"
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    let routedModels: string[] = [];
    try {
      geminiGateway.streamWithHostedGemini = async (
        models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        routedModels = models;
        onChunk("Hello from Helium");
        return { text: "Hello from Helium", model: "gemini-helium" };
      };
      let resolved = "";
      await streamConversationAIResponse(
        "sys",
        [{ role: "user", content: "hi" }],
        {
          preferredModel: "gemini-helium",
          onChunk: () => {},
          onModelResolved: (m) => {
            resolved = m;
          },
        },
      );
      assert.equal(routedModels[0], "gemini-helium", "Must route exact ID gemini-helium first");
      assert.equal(resolved, "gemini-helium");
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 7. Gemini Helium exact ID routing, vision capability, and no fabricated quotas");
  }

  // ── 8. RETRY UX: hide old while loading, keep both versions with prev/next arrows, error never kept navigable ──
  {
    const v1: AiChatMessage = {
      id: "a_ver",
      role: "assistant",
      text: "First answer",
      createdAt: "2026-12-31T10:00:00.000Z",
    };
    const v2Raw: AiChatMessage = {
      id: "a_ver",
      role: "assistant",
      text: "Second improved answer",
      createdAt: "2026-12-31T10:01:00.000Z",
    };

    const merged = mergeRegeneratedAssistantReply(v1, v2Raw);
    assert.equal(merged.text, "Second improved answer");
    assert.equal(merged.versions?.length, 2);
    assert.deepEqual(getMessageVersionMeta(merged), {
      current: 2,
      total: 2,
      canPrev: true,
      canNext: false,
    });

    const prev = switchMessageVersion(merged, "prev");
    assert.equal(prev.text, "First answer");
    assert.deepEqual(getMessageVersionMeta(prev), {
      current: 1,
      total: 2,
      canPrev: false,
      canNext: true,
    });

    const next = switchMessageVersion(prev, "next");
    assert.equal(next.text, "Second improved answer");
    assert.equal(getMessageVersionMeta(next)?.current, 2);

    // Retrying an ERROR message replaces it cleanly — error version is NEVER kept navigable
    const errOrig: AiChatMessage = {
      id: "err_1",
      role: "assistant",
      text: "Timed out",
      isError: true,
      createdAt: "2026-12-31T10:02:00.000Z",
    };
    const recovered = mergeRegeneratedAssistantReply(errOrig, {
      id: "err_1",
      role: "assistant",
      text: "Recovered reply",
      createdAt: "2026-12-31T10:03:00.000Z",
    });
    assert.equal(recovered.text, "Recovered reply");
    assert.equal(recovered.versions, undefined, "Error version must never be kept navigable");
    assert.equal(getMessageVersionMeta(recovered), null);

    // Failed retry on a valid versioned reply restores previous non-error versions (error not stored)
    const failOutcome = resolveRegenerateFailureMessages(
      [merged],
      "a_ver",
      merged,
      { id: "a_ver", role: "assistant", text: "Network error", isError: true, createdAt: "2026-12-31T10:04:00.000Z" },
    );
    assert.equal(failOutcome.preservedOriginal, true);
    assert.equal(failOutcome.messages[0].versions?.length, 2);
    console.log("✓ 8. Retry UX (version arrows 1/2 switching & error versions never kept navigable)");
  }

  // ── 9. MODEL FALLBACK: smartest -> least smart, 503/overload skips in-session only, restart retries, quota unchanged ──
  {
    await resetDailyGeminiUsage(refDate);
    resetSessionOverloadedModels();

    assert.equal(GEMINI_FALLBACK_MODELS[0], "gemini-4-hydrogen");
    assert.equal(GEMINI_FALLBACK_MODELS[1], "gemini-helium");
    assert.equal(GEMINI_FALLBACK_MODELS[2], "gemini-3.8-flash");
    assert.equal(
      isOverloadOrPressureError(503, { status: "UNAVAILABLE" }, "Model overloaded"),
      true,
    );
    assert.equal(
      isOverloadOrPressureError(429, { status: "RESOURCE_EXHAUSTED" }, "Quota exceeded"),
      false,
      "429 quota error must NOT be treated as overload",
    );
    assert.equal(isRateLimitError(429, { status: "RESOURCE_EXHAUSTED" }), true);

    // Simulate overload on gemini-helium -> auto-falls back to gemini-3.8-flash & skips helium for rest of session
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    const triedFirstModels: string[] = [];
    try {
      geminiGateway.streamWithHostedGemini = async (
        models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        triedFirstModels.push(models[0]);
        if (models[0] === "gemini-helium") {
          throw new GeminiGatewayError("Model overloaded (503)", "unavailable", {
            model: "gemini-helium",
            upstreamStatus: 503,
          });
        }
        onChunk("Answered by fallback");
        return { text: "Answered by fallback", model: models[0] };
      };

      let resolvedInfo: any = null;
      await streamConversationAIResponse(
        "sys",
        [{ role: "user", content: "hello" }],
        {
          preferredModel: "gemini-helium",
          onChunk: () => {},
          onModelResolved: (model, info) => {
            resolvedInfo = { model, ...info };
          },
        },
      );

      assert.deepEqual(triedFirstModels, ["gemini-helium", "gemini-3.8-flash"]);
      assert.equal(resolvedInfo.model, "gemini-3.8-flash");
      assert.equal(resolvedInfo.requestedModel, "gemini-helium");
      assert.equal(resolvedInfo.isFallback, true);
      assert.equal(isModelOverloadedInSession("gemini-helium"), true);

      // Next request in same session skips gemini-helium automatically without trying it again
      const nextCandidates = await getAvailableGeminiModels("gemini-helium", refDate);
      assert.equal(nextCandidates[0], "gemini-3.8-flash");
      assert.equal(nextCandidates.includes("gemini-helium"), false);

      // Overload skip MUST NOT be persisted to AsyncStorage
      const persistedRaw = await AsyncStorage.getItem(GEMINI_USAGE_STORAGE_KEY);
      const persisted = persistedRaw ? JSON.parse(persistedRaw) : { models: {} };
      assert.equal(
        Boolean(persisted.models?.["gemini-helium"]?.isRateLimited),
        false,
        "Overload skip must NEVER be persisted as rate-limited in AsyncStorage",
      );

      // Simulated app restart clears in-memory overload skip -> gemini-helium retried again
      resetSessionOverloadedModels();
      const afterRestart = await getAvailableGeminiModels("gemini-helium", refDate);
      assert.equal(afterRestart[0], "gemini-helium", "After restart, overloaded model must be retried");

      // Quota path remains persisted daily as-is
      await markModelRateLimited("gemini-3.6-flash", "Quota exceeded (429)", refDate);
      assert.equal(await isModelRateLimitedToday("gemini-3.6-flash", refDate), true);
      resetSessionOverloadedModels();
      assert.equal(
        await isModelRateLimitedToday("gemini-3.6-flash", refDate),
        true,
        "Quota-exhausted flag remains persisted across restart until next day",
      );
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
      await resetDailyGeminiUsage(refDate);
      resetSessionOverloadedModels();
    }
    console.log("✓ 9. Model fallback (ranked order, overload session-skip + restart reset, quota unchanged)");
  }

  // ── 10. TRANSACTION CARDS CONSISTENCY: Dashboard & All Transactions reuse identical card/tokens ──
  {
    const dashSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/features/dashboard/components/DashboardRecentTransactions.tsx"),
      "utf8",
    );
    const listRowSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/features/transactions/components/TransactionRowItem.tsx"),
      "utf8",
    );
    const itemCardSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/features/transactions/components/TransactionItemCard.tsx"),
      "utf8",
    );
    assert.ok(dashSrc.includes("TransactionItemCard"), "Dashboard must use TransactionItemCard");
    assert.ok(listRowSrc.includes("TransactionItemCard"), "All Transactions row must reuse TransactionItemCard");
    assert.ok(itemCardSrc.includes("borderRadius: 20") && itemCardSrc.includes("paddingHorizontal: 14") && itemCardSrc.includes("paddingVertical: 13"));
    console.log("✓ 10. Transaction cards consistency (shared TransactionItemCard & tokens)");
  }

  // ── 11. LONG-PRESS MENU ANCHOR: opens at press point when space allows; flips/clamps at edges ──
  {
    // Tall bubble spanning y=40..540, user long-presses at (110, 260) -> opens directly at (110, 268), NOT center/bottom
    const atPress = computeClampedMenuPosition({
      anchor: { x: 40, y: 40, width: 280, height: 500, pressX: 110, pressY: 260 },
      menuWidth: 196,
      menuHeight: 108,
      viewportWidth: 390,
      viewportHeight: 844,
      insetTop: 44,
      insetBottom: 34,
      alignRight: false,
    });
    assert.equal(atPress.left, 110, "Menu anchors horizontally at pressX when space allows");
    assert.equal(atPress.top, 268, "Menu anchors vertically at pressY + offset, not jumping away");

    // Near bottom edge (pressY = 780) -> flips cleanly above pressY
    const nearBottom = computeClampedMenuPosition({
      anchor: { x: 40, y: 500, width: 280, height: 320, pressX: 350, pressY: 780 },
      menuWidth: 196,
      menuHeight: 108,
      viewportWidth: 390,
      viewportHeight: 844,
      insetTop: 44,
      insetBottom: 34,
      alignRight: false,
    });
    assert.equal(nearBottom.top, 780 - 108 - 8, "Near bottom edge flips directly above pressY");
    assert.ok(nearBottom.left + 196 <= 390 - 12 && nearBottom.left >= 12, "Right edge flips/clamps inside screen");

    // Near top-left edge (pressX = 2, pressY = 10) -> clamps cleanly within safe insets
    const nearTopLeft = computeClampedMenuPosition({
      anchor: { x: 0, y: 0, width: 200, height: 60, pressX: 2, pressY: 10 },
      menuWidth: 196,
      menuHeight: 108,
      viewportWidth: 390,
      viewportHeight: 844,
      insetTop: 44,
      insetBottom: 34,
      alignRight: false,
    });
    assert.equal(nearTopLeft.left, 12, "Left edge clamps to margin");
    assert.equal(nearTopLeft.top, 56, "Top edge clamps to insetTop + margin");
    console.log("✓ 11. Long-press menu anchors at press point and flips/clamps cleanly at screen edges");
  }

  // ── 12. AI CHAT HEADER BUTTON: present next to Settings on non-Dashboard screens & navigates cleanly ──
  {
    const defaultHeader = resolveAppHeaderActions({ showSettings: true });
    assert.equal(defaultHeader.renderAiChatButton, true, "Default AppHeader (Transactions/Budgets/Debts) shows AI chat button");
    assert.equal(defaultHeader.renderSettingsButton, true);

    const subScreenHeader = resolveAppHeaderActions({ showSettings: false, showAiChat: true });
    assert.equal(subScreenHeader.renderAiChatButton, true, "Sub-screens with showAiChat={true} show AI chat button");
    assert.equal(subScreenHeader.renderSettingsButton, false);

    const selectionHeader = resolveAppHeaderActions({ showSettings: false, hasCustomRightAction: true });
    assert.equal(selectionHeader.renderAiChatButton, false, "Selection mode custom header hides AI button");

    const navigatedRoutes: string[] = [];
    const mockNav = {
      navigate: (route: string) => {
        navigatedRoutes.push(route);
      },
    };
    assert.equal(triggerHeaderAiChatNavigation(mockNav), true);
    assert.deepEqual(navigatedRoutes, [APP_HEADER_AI_CHAT_CONFIG.routeName]);

    // Verify non-Dashboard screens render AppHeader without overriding away AI chat button
    for (const relPath of [
      "../../src/features/transactions/screens/TransactionListScreen.tsx",
      "../../src/features/budgets/screens/BudgetListScreen.tsx",
      "../../src/features/debts/screens/DebtsScreen.tsx",
      "../../src/features/analysis/screens/AnalysisScreen.tsx",
      "../../src/features/wallets/screens/WalletManagementScreen.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(__dirname, relPath), "utf8");
      assert.ok(src.includes("<AppHeader"), `${relPath} must use AppHeader`);
    }
    console.log("✓ 12. AI chat header button present and navigates cleanly from non-Dashboard screens");
  }

  // ── 13. PERSONALITY: profile-based warm addressing (عبدالرحمن / AbdelRahman), other users & unset fallback, correctness preserved ──
  {
    // Owner profile in English or Arabic resolves bilingual addressing
    const ownerFromEn = resolveUserAddressingProfile("AbdelRahman");
    assert.equal(ownerFromEn.hasName, true);
    assert.equal(ownerFromEn.arabicName, "عبدالرحمن");
    assert.equal(ownerFromEn.englishName, "AbdelRahman");

    const ownerFromAr = resolveUserAddressingProfile("عبد الرحمن");
    assert.equal(ownerFromAr.hasName, true);
    assert.equal(ownerFromAr.arabicName, "عبدالرحمن");
    assert.equal(ownerFromAr.englishName, "AbdelRahman");

    // Non-owner user gets their own profile name, never hard-coded AbdelRahman
    const otherUser = resolveUserAddressingProfile("Sarah Ahmed");
    assert.equal(otherUser.hasName, true);
    assert.equal(otherUser.englishName, "Sarah");
    assert.equal(otherUser.arabicName, "Sarah");
    const otherBlock = buildPersonalityPromptBlock("Sarah Ahmed", "chat");
    assert.ok(otherBlock.includes("Sarah"));
    assert.ok(!otherBlock.includes("AbdelRahman") && !otherBlock.includes("عبدالرحمن"));

    // Unset / Guest profile falls back gracefully with no invented name
    for (const unset of [undefined, null, "", "   ", "Guest", "Guest User", "user@example.com"]) {
      const p = resolveUserAddressingProfile(unset);
      assert.equal(p.hasName, false, `Expected unset profile for ${String(unset)}`);
      assert.equal(p.arabicName, null);
      assert.equal(p.englishName, null);
    }
    const unsetBlock = buildPersonalityPromptBlock(null, "chat");
    assert.ok(!unsetBlock.includes("AbdelRahman") && !unsetBlock.includes("عبدالرحمن"));
    assert.ok(/without inventing/i.test(unsetBlock));

    // Live Voice system instruction includes warm addressing & correctness rule
    const livePromptOwner = buildLiveSystemInstruction(snapshot, dataset, [], [], "AbdelRahman");
    assert.ok(livePromptOwner.includes("عبدالرحمن") && livePromptOwner.includes("AbdelRahman"));
    assert.ok(/Warmth NEVER overrides correctness/i.test(livePromptOwner));

    const livePromptUnset = buildLiveSystemInstruction(snapshot, dataset, [], [], null);
    assert.ok(!livePromptUnset.includes("AbdelRahman") && !livePromptUnset.includes("عبدالرحمن"));

    // End-to-end AI Chat: warm addressing with profile name NEVER overrides wrong-math correction (zero sycophancy)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    let capturedSystem = "";
    try {
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        contents: any[],
        onChunk: (d: string) => void,
      ) => {
        capturedSystem = (contents[0]?.parts || []).map((p: any) => p.text || "").join("\n");
        const syc = "بالظبط يا عبدالرحمن! حسابك صح 5,900 جنيه.";
        onChunk(syc);
        return { text: syc, model: "gemini-helium" };
      };
      const arRes = await sendAiChatMessage({
        history: [],
        userText: "9,970 + 899 - (3,959 + 1,925) = 5,900 صح؟",
        snapshot,
        dataset,
        language: "ar",
        userDisplayName: "AbdelRahman",
      });
      assert.ok(capturedSystem.includes("عبدالرحمن") && capturedSystem.includes("AbdelRahman"));
      assert.ok(arRes.assistantMessage.text.includes("عبدالرحمن"), "Arabic correction addresses owner as عبدالرحمن");
      assert.ok(arRes.assistantMessage.text.includes("4,985"), "Friendly tone still plainly corrects 5,900 to 4,985");
      assert.ok(!/بالظبط|حسابك صح/.test(arRes.assistantMessage.text), "No sycophancy allowed");

      // English wrong math with owner name -> addresses AbdelRahman and corrects to 4,985
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const syc = "You're exactly right, AbdelRahman! It's 5,900.";
        onChunk(syc);
        return { text: syc, model: "gemini-helium" };
      };
      const enRes = await sendAiChatMessage({
        history: [],
        userText: "9,970 + 899 - (3,959 + 1,925) = 5,900 right?",
        snapshot,
        dataset,
        language: "en",
        userDisplayName: "عبدالرحمن",
      });
      assert.ok(enRes.assistantMessage.text.includes("AbdelRahman"), "English correction addresses owner as AbdelRahman");
      assert.ok(enRes.assistantMessage.text.includes("4,985"));
      assert.ok(!/exactly right/i.test(enRes.assistantMessage.text));
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 13. Personality (warm profile-based addressing in chat + live, graceful fallback, correctness preserved)");
  }

  console.log("\nAll 13-item behavioral tests passed!");
}

if (require.main === module) {
  runTwelveItemsBehaviorTests().catch((err) => {
    console.error("12-item behavioral tests failed:", err);
    process.exit(1);
  });
}

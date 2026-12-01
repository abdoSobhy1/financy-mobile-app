import assert from "node:assert/strict";
import {
  executeFinancialQuery,
  type FinancialQueryDataset,
} from "../../src/features/analysis/model/financialQueryEngine";
import {
  clearAiChatHistory,
  getAiChatHistory,
  parseChatModelOutput,
  saveAiChatHistory,
} from "../../src/features/analysis/services/aiChatService";

async function run() {
  console.log("Running aiChat unit tests...");

  const baseDataset: FinancialQueryDataset = {
    currency: "EGP",
    includeSecretVaults: false,
    referenceDate: new Date(2026, 11, 10, 12, 0, 0),
    wallets: [
      {
        id: "w_cash",
        name: "Cash",
        type: "cash",
        icon: "cash-outline",
        color: "teal",
        initialBalance: 5000,
        isSecret: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "w_secret",
        name: "Vault",
        type: "cash",
        icon: "lock-closed-outline",
        color: "gray",
        initialBalance: 20000,
        isSecret: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    categories: [
      {
        id: "c_coffee",
        name: "Coffee & Drinks",
        type: "expense",
        entryCount: 3,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "c_food",
        name: "Food",
        type: "expense",
        entryCount: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: 1,
      },
    ],
    budgets: [
      {
        id: "b_food",
        name: "Food Budget",
        amount: 2000,
        currentBalance: 0,
        categoryId: "c_food",
        resetDay: 25,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        syncUpdatedAt: 1,
      },
    ],
    debts: [
      {
        id: "d_1",
        name: "Laptop Installment",
        type: "i_owe",
        totalAmount: 10000,
        currentBalance: 7500,
        minimumPayment: 1250,
        dueDate: "2026-12-28T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        syncUpdatedAt: 1,
      },
    ],
    debtPayments: [
      {
        id: "dp_1",
        debtId: "d_1",
        amount: 2500,
        date: "2026-11-28T00:00:00.000Z",
        paymentDate: "2026-11-28T00:00:00.000Z",
        principal: 2500,
        interest: 0,
        createdAt: "2026-11-28T00:00:00.000Z",
        updatedAt: 1,
      },
    ],
    transactions: [
      {
        id: "t1",
        amount: 85,
        type: "expense",
        categoryId: "c_coffee",
        accountId: "w_cash",
        description: "قهوة اسبريسو",
        date: "2026-12-03T09:00:00.000Z",
        createdAt: "2026-12-03T09:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "t2",
        amount: 115,
        type: "expense",
        categoryId: "c_coffee",
        accountId: "w_cash",
        description: "قهوه لاتيه",
        date: "2026-12-05T10:00:00.000Z",
        createdAt: "2026-12-05T10:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "t3",
        amount: 600,
        type: "expense",
        categoryId: "c_food",
        budgetId: "b_food",
        accountId: "w_cash",
        description: "Supermarket",
        date: "2026-12-06T12:00:00.000Z",
        createdAt: "2026-12-06T12:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "t4",
        amount: 400,
        type: "expense",
        categoryId: "c_food",
        accountId: "w_cash",
        description: "November groceries",
        date: "2026-11-12T12:00:00.000Z",
        createdAt: "2026-11-12T12:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "t_secret",
        amount: 900,
        type: "expense",
        categoryId: "c_coffee",
        accountId: "w_secret",
        description: "قهوة خزنة سرية",
        date: "2026-12-07T10:00:00.000Z",
        createdAt: "2026-12-07T10:00:00.000Z",
        updatedAt: 1,
      },
    ],
  };

  // Test 1: searchTransactions normalizes Arabic characters & excludes secret vault by default
  const coffeeSearch = executeFinancialQuery(baseDataset, {
    tool: "searchTransactions",
    args: { query: "قهوة" },
  });
  assert.equal(coffeeSearch.data.matchCount, 2);
  assert.equal(coffeeSearch.data.totalAmount, 200);
  assert.equal(coffeeSearch.data.averageAmount, 100);
  console.log("✓ Test 1: searchTransactions normalizes Arabic text & excludes secret vault");

  // Test 2: comparePeriods computes exact delta between Dec and Nov for Food
  const compareRes = executeFinancialQuery(baseDataset, {
    tool: "comparePeriods",
    args: {
      periodAStart: "2026-12-01",
      periodAEnd: "2026-12-31",
      periodBStart: "2026-11-01",
      periodBEnd: "2026-11-30",
      categoryName: "Food",
    },
  });
  assert.equal(compareRes.data.expenseDifference, 200);
  assert.equal(compareRes.data.expenseChangePercent, 50);
  console.log("✓ Test 2: comparePeriods computes exact difference and percentage change");

  // Test 3: getBudgetAndDebtDetails returns accurate balances & remaining debt
  const detailsRes = executeFinancialQuery(baseDataset, {
    tool: "getBudgetAndDebtDetails",
  });
  const debts = detailsRes.data.debts as Array<{ remaining: number }>;
  const wallets = detailsRes.data.wallets as Array<{ name: string }>;
  assert.equal(debts[0].remaining, 7500);
  assert.equal(wallets.length, 1);
  console.log("✓ Test 3: getBudgetAndDebtDetails respects secret vaults & computes debt remaining");

  // Test 4: parseChatModelOutput handles query requests, structured answers, and plain text fallback
  const toolCall = parseChatModelOutput(
    `{"type":"query","tool":"searchTransactions","args":{"query":"قهوة"}}`,
  );
  assert.equal(toolCall.type, "query");
  assert.equal(toolCall.tool, "searchTransactions");

  const structuredAnswer = parseChatModelOutput(
    `\`\`\`json
    {"type":"answer","reply":"صرفت 200 ج.م على القهوة.","highlights":[{"label":"القهوة","value":"200 EGP"}],"followUps":["قارنها بالشهر اللي فات"]}
    \`\`\``,
  );
  assert.equal(structuredAnswer.type, "answer");
  assert.equal(structuredAnswer.reply, "صرفت 200 ج.م على القهوة.");
  assert.equal(structuredAnswer.highlights?.length, 1);
  assert.equal(structuredAnswer.followUps?.length, 1);

  const fallbackAnswer = parseChatModelOutput("Plain conversational fallback");
  assert.equal(fallbackAnswer.type, "answer");
  assert.equal(fallbackAnswer.reply, "Plain conversational fallback");
  console.log("✓ Test 4: parseChatModelOutput parses query calls, structured answers, and fallback text");

  // Test 5: Chat history persistence
  await clearAiChatHistory();
  await saveAiChatHistory([
    {
      id: "m1",
      role: "user",
      text: "صرفت كام؟",
      createdAt: "2026-12-10T10:00:00.000Z",
    },
    {
      id: "m2",
      role: "assistant",
      text: "صرفت 800 ج.م هذا الشهر.",
      language: "ar",
      createdAt: "2026-12-10T10:00:02.000Z",
    },
  ]);
  const loaded = await getAiChatHistory();
  assert.equal(loaded.length, 2);
  assert.equal(loaded[1].text, "صرفت 800 ج.م هذا الشهر.");
  await clearAiChatHistory();
  assert.equal((await getAiChatHistory()).length, 0);
  console.log("✓ Test 5: Chat history persistence works cleanly");

  console.log("All aiChat unit tests passed successfully! 💬✨");
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

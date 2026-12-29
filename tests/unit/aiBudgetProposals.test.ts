import assert from "node:assert/strict";
import type { FinancialQueryDataset } from "../../src/features/analysis/model/financialQueryEngine";
import { normalizeProposedActions } from "../../src/features/analysis/services/aiChatService";
import {
  applyAiProposalOnConfirm,
  type AiProposalConfirmHandlers,
} from "../../src/features/analysis/services/aiProposalActions";
import {
  buildLiveSystemInstruction,
  resolveLiveProposal,
} from "../../src/features/analysis/services/aiLiveVoiceService";
import type { BudgetFormData } from "../../src/shared/types";

/**
 * ITEM 5: AI chat / live voice proposal permissions.
 * - Delete transaction: proposal only; deletes ONLY on explicit Confirm.
 * - Create/edit budget: confirm-gated proposal with exact values; cancel
 *   saves nothing; re-confirming a create is idempotent (same key).
 */

const dataset: FinancialQueryDataset = {
  currency: "EGP",
  includeSecretVaults: false,
  referenceDate: new Date(2026, 11, 29, 12, 0, 0),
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
  ],
  categories: [
    {
      id: "c_food",
      name: "Food",
      type: "expense",
      entryCount: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "c_transport",
      name: "Transport",
      type: "expense",
      entryCount: 1,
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
      id: "b_food",
      name: "Food Budget",
      amount: 2000,
      currentBalance: 2000,
      categoryId: "c_food",
      period: "monthly",
      resetDay: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      syncUpdatedAt: 1,
    },
    {
      id: "b_food_extra",
      name: "Food Extra",
      amount: 500,
      currentBalance: 500,
      period: "weekly",
      resetDay: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      syncUpdatedAt: 1,
    },
  ],
  debts: [],
  debtPayments: [],
  transactions: [
    {
      id: "t1",
      amount: 85,
      type: "expense",
      categoryId: "c_food",
      accountId: "w_cash",
      description: "Coffee",
      date: "2026-12-29T10:00:00.000Z",
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: 1,
    },
  ],
} as FinancialQueryDataset;

interface RecordedCall {
  handler: string;
  args: unknown[];
}

function makeHandlers() {
  const calls: RecordedCall[] = [];
  // Simulates the addBudget thunk's idempotent create: same key, one budget.
  const createdByKey = new Map<string, BudgetFormData>();
  const handlers: AiProposalConfirmHandlers = {
    deleteTransaction: async (action) => {
      calls.push({ handler: "deleteTransaction", args: [action.transactionId] });
    },
    updateTransaction: async (action) => {
      calls.push({ handler: "updateTransaction", args: [action.transactionId] });
    },
    addTransaction: async (action, key) => {
      calls.push({ handler: "addTransaction", args: [action.id, key] });
    },
    transfer: async (action, key) => {
      calls.push({ handler: "transfer", args: [action.id, key] });
    },
    createBudget: async (data) => {
      calls.push({ handler: "createBudget", args: [data] });
      if (data.idempotencyKey && !createdByKey.has(data.idempotencyKey)) {
        createdByKey.set(data.idempotencyKey, data);
      }
    },
    updateBudget: async (id, updates) => {
      calls.push({ handler: "updateBudget", args: [id, updates] });
    },
  };
  return { calls, handlers, createdByKey };
}

export async function runAiBudgetProposalsTests() {
  console.log("Running AI budget/delete proposal tests...");

  // --- Chat normalization: create_budget exact values ---
  const created = normalizeProposedActions(
    [
      {
        kind: "create_budget",
        name: "Household",
        amount: 3000,
        period: "weekly",
        categoryId: "c_food",
        categoryName: "Food",
      },
    ],
    dataset,
    "2026-12-29",
  );
  assert.equal(created.length, 1);
  assert.equal(created[0].kind, "create_budget");
  assert.equal(created[0].budgetName, "Household");
  assert.equal(created[0].description, "Household");
  assert.equal(created[0].amount, 3000);
  assert.equal(created[0].budgetPeriod, "weekly");
  assert.equal(created[0].categoryId, "c_food");
  assert.equal(created[0].categoryName, "Food");
  assert.equal(created[0].budgetId, undefined);

  // Defaults: monthly, no category.
  const createdDefault = normalizeProposedActions(
    [{ kind: "create_budget", name: "Fun", amount: "750" }],
    dataset,
    "2026-12-29",
  );
  assert.equal(createdDefault.length, 1);
  assert.equal(createdDefault[0].budgetPeriod, "monthly");
  assert.equal(createdDefault[0].categoryId, undefined);

  // Invalid proposals are dropped, never silently rewritten:
  // unsupported period, income category, unknown category, bad amount.
  for (const raw of [
    { kind: "create_budget", name: "X", amount: 100, period: "daily" },
    { kind: "create_budget", name: "X", amount: 100, categoryId: "c_salary" },
    { kind: "create_budget", name: "X", amount: 100, categoryName: "Nope" },
    { kind: "create_budget", name: "X", amount: 0 },
    { kind: "create_budget", amount: 100 },
    // There is no AI budget deletion; it must not become an add_transaction.
    { kind: "delete_budget", budgetId: "b_food", amount: 100 },
  ]) {
    assert.equal(
      normalizeProposedActions([raw], dataset, "2026-12-29").length,
      0,
      `expected drop: ${JSON.stringify(raw)}`,
    );
  }

  // --- Chat normalization: update_budget materializes exact final state ---
  const edited = normalizeProposedActions(
    [
      {
        kind: "update_budget",
        budgetId: "b_food",
        amount: 2500,
        period: "weekly",
        categoryName: "",
      },
    ],
    dataset,
    "2026-12-29",
  );
  assert.equal(edited.length, 1);
  assert.equal(edited[0].kind, "update_budget");
  assert.equal(edited[0].budgetId, "b_food");
  assert.equal(edited[0].budgetName, "Food Budget");
  assert.equal(edited[0].amount, 2500);
  assert.equal(edited[0].previousAmount, 2000);
  assert.equal(edited[0].budgetPeriod, "weekly");
  assert.equal(edited[0].previousBudgetPeriod, "monthly");
  assert.equal(edited[0].categoryId, undefined);
  assert.equal(edited[0].previousCategoryName, "Food");

  // Category change + rename, amount/period preserved.
  const editedCat = normalizeProposedActions(
    [
      {
        kind: "update_budget",
        budgetId: "b_food",
        name: "Groceries",
        categoryName: "Transport",
      },
    ],
    dataset,
    "2026-12-29",
  );
  assert.equal(editedCat.length, 1);
  assert.equal(editedCat[0].budgetName, "Groceries");
  assert.equal(editedCat[0].previousDescription, "Food Budget");
  assert.equal(editedCat[0].amount, 2000);
  assert.equal(editedCat[0].budgetPeriod, "monthly");
  assert.equal(editedCat[0].categoryId, "c_transport");

  // No-change and unknown-budget edits are dropped.
  assert.equal(
    normalizeProposedActions(
      [{ kind: "update_budget", budgetId: "b_food" }],
      dataset,
      "2026-12-29",
    ).length,
    0,
  );
  assert.equal(
    normalizeProposedActions(
      [{ kind: "update_budget", budgetId: "b_missing", amount: 10 }],
      dataset,
      "2026-12-29",
    ).length,
    0,
  );

  // --- Live voice resolution: same budget proposals, name-identified ---
  const liveCreate = resolveLiveProposal(
    "proposeCreateBudget",
    { name: "Travel", amount: 5000, period: "monthly", categoryName: "Transport" },
    dataset,
  );
  assert.equal(liveCreate.error, undefined);
  assert.equal(liveCreate.proposal?.kind, "create_budget");
  assert.equal(liveCreate.proposal?.amount, 5000);
  assert.equal(liveCreate.proposal?.categoryId, "c_transport");

  const liveEdit = resolveLiveProposal(
    "proposeUpdateBudget",
    { budgetName: "Food Budget", amount: 2600 },
    dataset,
  );
  assert.equal(liveEdit.error, undefined);
  assert.equal(liveEdit.proposal?.kind, "update_budget");
  assert.equal(liveEdit.proposal?.budgetId, "b_food");
  assert.equal(liveEdit.proposal?.amount, 2600);
  assert.equal(liveEdit.proposal?.previousAmount, 2000);

  // Ambiguous partial name and unknown budget ask for clarification.
  const ambiguous = resolveLiveProposal(
    "proposeUpdateBudget",
    { budgetName: "Food", amount: 2600 },
    dataset,
  );
  assert.equal(ambiguous.proposal, undefined);
  assert.match(ambiguous.error || "", /Multiple budgets match/);
  const unknown = resolveLiveProposal(
    "proposeUpdateBudget",
    { budgetName: "Nope", amount: 2600 },
    dataset,
  );
  assert.equal(unknown.proposal, undefined);
  assert.match(unknown.error || "", /No budget named/);

  // Live instruction advertises budget tools + confirm-gated delete.
  const instruction = buildLiveSystemInstruction(
    {
      currency: "EGP",
      topExpenseCategories: [],
      budgets: [],
      wallets: { items: [], totalLiquidBalance: 0 },
      todaySummary: { date: "2026-12-29", expenseTotal: 0, transactionCount: 0 },
      period: { label: "This Month" },
      summary: { totalExpenses: 0, totalIncome: 0, netCashFlow: 0 },
    } as any,
    dataset,
  );
  assert.match(instruction, /proposeCreateBudget/);
  assert.match(instruction, /proposeUpdateBudget/);
  assert.match(instruction, /deletion happens ONLY after they confirm/);
  assert.match(instruction, /Food Budget: limit 2000, period monthly, category Food/);

  // --- Confirm gate: delete ---
  const deleteProposal = normalizeProposedActions(
    [{ kind: "delete_transaction", transactionId: "t1" }],
    dataset,
    "2026-12-29",
  )[0];
  assert.equal(deleteProposal.kind, "delete_transaction");

  {
    const { calls, handlers } = makeHandlers();
    // No confirm / cancel: nothing is deleted, no handler runs at all.
    const applied = await applyAiProposalOnConfirm(
      deleteProposal,
      false,
      handlers,
      "ai_msg1_prop1",
    );
    assert.equal(applied, false);
    assert.deepEqual(calls, []);

    // Explicit confirm: exactly one delete of the exact transaction.
    const confirmed = await applyAiProposalOnConfirm(
      deleteProposal,
      true,
      handlers,
      "ai_msg1_prop1",
    );
    assert.equal(confirmed, true);
    assert.deepEqual(calls, [
      { handler: "deleteTransaction", args: ["t1"] },
    ]);
  }

  // --- Confirm gate: budget create (cancel saves nothing; confirm exact;
  //     re-confirm with same key creates one budget) ---
  {
    const { calls, handlers, createdByKey } = makeHandlers();
    const cancelled = await applyAiProposalOnConfirm(
      created[0],
      false,
      handlers,
      "ai_msg2_prop1",
    );
    assert.equal(cancelled, false);
    assert.deepEqual(calls, []);
    assert.equal(createdByKey.size, 0);

    await applyAiProposalOnConfirm(created[0], true, handlers, "ai_msg2_prop1");
    await applyAiProposalOnConfirm(created[0], true, handlers, "ai_msg2_prop1");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], {
      handler: "createBudget",
      args: [
        {
          name: "Household",
          amount: "3000",
          categoryId: "c_food",
          period: "weekly",
          resetDay: 1,
          alertsEnabled: true,
          idempotencyKey: "ai_msg2_prop1",
        },
      ],
    });
    // Same idempotency key on retry -> still exactly one created budget.
    assert.equal(createdByKey.size, 1);
  }

  // --- Confirm gate: budget edit (cancel saves nothing; confirm exact,
  //     including category clear as null) ---
  {
    const { calls, handlers } = makeHandlers();
    const cancelled = await applyAiProposalOnConfirm(
      edited[0],
      false,
      handlers,
      "ai_msg3_prop1",
    );
    assert.equal(cancelled, false);
    assert.deepEqual(calls, []);

    const confirmed = await applyAiProposalOnConfirm(
      edited[0],
      true,
      handlers,
      "ai_msg3_prop1",
    );
    assert.equal(confirmed, true);
    assert.deepEqual(calls, [
      {
        handler: "updateBudget",
        args: [
          "b_food",
          {
            name: "Food Budget",
            amount: "2500",
            categoryId: null,
            period: "weekly",
          },
        ],
      },
    ]);
  }

  console.log("✓ AI budget/delete proposal tests passed");
}

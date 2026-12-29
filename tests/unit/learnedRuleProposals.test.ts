/**
 * Learned rules consulted at AI proposal creation (chat + live voice):
 * an exact merchant rule overrides the AI's category AND wallet on the
 * proposal card itself, so what the user reviews is what Confirm saves.
 * Confirm handlers must not silently swap the category at save time, and
 * the deterministic ai_<messageId>_<action.id> idempotency keys stay put.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import {
  learnFromUserCorrection,
  normalizeMerchantKeyword,
} from "../../src/features/transactions/services/learningRulesService";
import { normalizeProposedActions } from "../../src/features/analysis/services/aiChatService";
import { resolveLiveProposal } from "../../src/features/analysis/services/aiLiveVoiceService";
import {
  applyLearnedRulesToProposal,
  applyLearnedRulesToProposals,
} from "../../src/features/analysis/services/learnedRuleProposals";
import type { FinancialQueryDataset } from "../../src/features/analysis/model/financialQueryEngine";

function wrapNodeSqlite(raw: DatabaseSync): SqliteLikeDatabase {
  const flatten = (params: any[]) =>
    params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async getFirstAsync<T = any>(sql: string, ...params: any[]): Promise<T | null> {
      return (raw.prepare(sql).get(...flatten(params)) as T) ?? null;
    },
    async getAllAsync<T = any>(sql: string, ...params: any[]): Promise<T[]> {
      return raw.prepare(sql).all(...flatten(params)) as T[];
    },
    async runAsync(sql: string, ...params: any[]) {
      return raw.prepare(sql).run(...flatten(params));
    },
  };
}

const dataset: FinancialQueryDataset = {
  currency: "EGP",
  includeSecretVaults: false,
  referenceDate: new Date(2026, 11, 29, 12, 0, 0),
  wallets: [
    { id: "default_cash", name: "Cash", type: "cash", icon: "", color: "", initialBalance: 1000, isSecret: false, createdAt: "" },
    { id: "w_cib", name: "CIB Card", type: "card", icon: "", color: "", initialBalance: 5000, isSecret: false, createdAt: "" },
    { id: "w_secret", name: "Vault", type: "bank", icon: "", color: "", initialBalance: 9000, isSecret: true, createdAt: "" },
  ],
  categories: [
    { id: "cat_food", name: "Food", type: "expense", entryCount: 0, createdAt: "", updatedAt: 0 },
    { id: "cat_coffee", name: "Coffee", type: "expense", entryCount: 0, createdAt: "", updatedAt: 0 },
    { id: "cat_salary", name: "Salary", type: "income", entryCount: 0, createdAt: "", updatedAt: 0 },
  ],
  budgets: [
    { id: "b_food", name: "Food Budget", amount: 1000, currentBalance: 0, categoryId: "cat_food", resetDay: 1, createdAt: "", updatedAt: "", syncUpdatedAt: 0 },
    { id: "b_coffee", name: "Coffee Budget", amount: 500, currentBalance: 0, categoryId: "cat_coffee", resetDay: 1, createdAt: "", updatedAt: "", syncUpdatedAt: 0 },
  ],
  debts: [],
  debtPayments: [],
  transactions: [
    {
      id: "tx_existing",
      amount: 80,
      type: "expense",
      categoryId: "cat_food",
      budgetId: "b_food",
      accountId: "default_cash",
      description: "Starbucks Maadi",
      date: "2026-12-28T10:00:00.000Z",
      createdAt: "2026-12-28T10:00:00.000Z",
      updatedAt: 0,
    },
  ],
};

export async function runLearnedRuleProposalsTests(): Promise<void> {
  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);
  await runDatabaseMigrations(adapter);

  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  const origInitPromise = dbManager.initPromise;
  dbManager.db = adapter;
  dbManager.isInitialized = true;
  dbManager.initPromise = Promise.resolve();

  try {
    rawDb.exec(`
      INSERT INTO categories (id, name, type, entry_count) VALUES
        ('cat_food', 'Food', 'expense', 0),
        ('cat_coffee', 'Coffee', 'expense', 0),
        ('cat_salary', 'Salary', 'income', 0);
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0),
        ('w_cib', 'CIB Card', 'card', 5000, 0, 0),
        ('w_secret', 'Vault', 'bank', 9000, 1, 0);
    `);

    // The user previously corrected Starbucks Maadi -> Coffee on CIB Card.
    await learnFromUserCorrection({
      merchant: "Starbucks Maadi",
      categoryId: "cat_coffee",
      walletId: "w_cib",
      categoryName: "Coffee",
    });

    // 1. AI chat path: model proposes Food / Cash / Food Budget; the card
    //    must show the rule's Coffee / CIB Card (budget re-matched), with
    //    the action id (idempotency-key input) unchanged.
    const chatRaw = normalizeProposedActions(
      [
        {
          kind: "add_transaction",
          type: "expense",
          amount: 150,
          description: "Starbucks Maadi",
          categoryName: "Food",
          budgetName: "Food Budget",
          accountName: "Cash",
          date: "2026-12-29",
        },
      ],
      dataset,
      "2026-12-29",
      [],
    );
    assert.equal(chatRaw.length, 1);
    assert.equal(chatRaw[0].categoryId, "cat_food", "pre-rule proposal keeps AI category");
    assert.equal(chatRaw[0].accountId, "default_cash", "pre-rule proposal keeps AI wallet");
    const [chatCard] = await applyLearnedRulesToProposals(chatRaw, dataset);
    assert.equal(chatCard.categoryId, "cat_coffee", "chat card: exact rule overrides category");
    assert.equal(chatCard.categoryName, "Coffee", "chat card shows corrected category name");
    assert.equal(chatCard.accountId, "w_cib", "chat card: exact rule overrides wallet");
    assert.equal(chatCard.accountName, "CIB Card", "chat card shows corrected wallet name");
    assert.equal(chatCard.budgetId, "b_coffee", "chat card: budget re-matched to rule category");
    assert.equal(chatCard.budgetName, "Coffee Budget");
    assert.equal(chatCard.id, chatRaw[0].id, "action id unchanged (idempotency key stable)");
    assert.equal(chatCard.amount, 150);

    // 2. Live voice path: same correction before the card/tool result.
    const live = resolveLiveProposal(
      "proposeAddTransaction",
      {
        amount: 150,
        type: "expense",
        description: "Starbucks Maadi",
        categoryName: "Food",
        walletName: "Cash",
      },
      dataset,
      [],
    );
    assert.ok(live.proposal, "live proposal created");
    assert.equal(live.proposal!.categoryId, "cat_food");
    const liveCard = await applyLearnedRulesToProposal(live.proposal!, dataset, {
      allowSecretWallets: false,
    });
    assert.equal(liveCard.categoryId, "cat_coffee", "live card: exact rule overrides category");
    assert.equal(liveCard.categoryName, "Coffee");
    assert.equal(liveCard.accountId, "w_cib", "live card: exact rule overrides wallet");
    assert.equal(liveCard.accountName, "CIB Card");
    assert.equal(liveCard.id, live.proposal!.id);

    // 3. Live update proposal for the same merchant is corrected too.
    const liveUpdate = resolveLiveProposal(
      "proposeUpdateTransaction",
      { transactionId: "tx_existing", amount: 90 },
      dataset,
      [],
    );
    assert.ok(liveUpdate.proposal, "live update proposal created");
    const liveUpdateCard = await applyLearnedRulesToProposal(liveUpdate.proposal!, dataset, {
      allowSecretWallets: false,
    });
    assert.equal(liveUpdateCard.categoryId, "cat_coffee", "live update card corrected by rule");
    assert.equal(liveUpdateCard.accountId, "w_cib");
    assert.equal(liveUpdateCard.amount, 90);

    // 4. No rule -> proposal untouched (AI values stand).
    const [unknownCard] = await applyLearnedRulesToProposals(
      normalizeProposedActions(
        [
          {
            kind: "add_transaction",
            type: "expense",
            amount: 60,
            description: "Unknown Koshary Place",
            categoryName: "Food",
            accountName: "Cash",
            date: "2026-12-29",
          },
        ],
        dataset,
        "2026-12-29",
        [],
      ),
      dataset,
    );
    assert.equal(unknownCard.categoryId, "cat_food", "no rule: AI category stands");
    assert.equal(unknownCard.accountId, "default_cash", "no rule: AI wallet stands");

    // 5. Transfer and delete proposals are never rewritten by a merchant rule.
    const [transferCard] = await applyLearnedRulesToProposals(
      normalizeProposedActions(
        [
          {
            kind: "add_transaction",
            type: "transfer",
            amount: 200,
            description: "Starbucks Maadi",
            accountName: "Cash",
            toAccountName: "CIB Card",
            date: "2026-12-29",
          },
        ],
        dataset,
        "2026-12-29",
        [],
      ),
      dataset,
    );
    assert.equal(transferCard.type, "transfer");
    assert.equal(transferCard.accountId, "default_cash", "transfer source wallet not redirected by rule");
    assert.equal(transferCard.toAccountId, "w_cib");

    const [deleteCard] = await applyLearnedRulesToProposals(
      normalizeProposedActions(
        [{ kind: "delete_transaction", transactionId: "tx_existing" }],
        dataset,
        "2026-12-29",
        [],
      ),
      dataset,
    );
    assert.equal(deleteCard.kind, "delete_transaction");
    assert.equal(deleteCard.categoryId, "cat_food", "delete card describes the existing transaction");
    assert.equal(deleteCard.accountId, "default_cash");

    // 6. A rule pointing at a secret wallet never surfaces it on a live card
    //    (category still applies).
    rawDb
      .prepare(
        `INSERT INTO merchant_rules (id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count, evidence_count, last_used, source)
         VALUES ('rule_secret', ?, 'Secret Cafe', 'cat_coffee', 'w_secret', 3, 3, 0, 'manual')`,
      )
      .run(normalizeMerchantKeyword("Secret Cafe"));
    const secretLive = resolveLiveProposal(
      "proposeAddTransaction",
      {
        amount: 70,
        type: "expense",
        description: "Secret Cafe",
        categoryName: "Food",
        walletName: "Cash",
      },
      dataset,
      [],
    );
    const secretCard = await applyLearnedRulesToProposal(secretLive.proposal!, dataset, {
      allowSecretWallets: false,
    });
    assert.equal(secretCard.categoryId, "cat_coffee", "secret-wallet rule: category still applies");
    assert.equal(secretCard.accountId, "default_cash", "secret wallet never becomes the card wallet");
    assert.equal(secretCard.accountName, "Cash");

    // 7. A rule whose category is the wrong type for the proposal is ignored
    //    for category (wallet still applies).
    rawDb
      .prepare(
        `INSERT INTO merchant_rules (id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count, evidence_count, last_used, source)
         VALUES ('rule_wrong_type', ?, 'Payroll Co', 'cat_salary', 'w_cib', 3, 3, 0, 'manual')`,
      )
      .run(normalizeMerchantKeyword("Payroll Co"));
    const [wrongTypeCard] = await applyLearnedRulesToProposals(
      normalizeProposedActions(
        [
          {
            kind: "add_transaction",
            type: "expense",
            amount: 40,
            description: "Payroll Co",
            categoryName: "Food",
            accountName: "Cash",
            date: "2026-12-29",
          },
        ],
        dataset,
        "2026-12-29",
        [],
      ),
      dataset,
    );
    assert.equal(wrongTypeCard.categoryId, "cat_food", "income category never applied to expense card");
    assert.equal(wrongTypeCard.accountId, "w_cib", "rule wallet still applies");

    // 8. Wiring: both creation paths consult rules; confirm paths save the
    //    card as shown (no silent exact-rule swap) and keep idempotency keys.
    const repoRoot = path.resolve(__dirname, "..", "..");
    const readSrc = (...parts: string[]) =>
      fs.readFileSync(path.join(repoRoot, ...parts), "utf8");
    const chatServiceSrc = readSrc("src", "features", "analysis", "services", "aiChatService.ts");
    const liveServiceSrc = readSrc("src", "features", "analysis", "services", "aiLiveVoiceService.ts");
    const chatHookSrc = readSrc("src", "features", "analysis", "hooks", "useAiChatScreen.ts");
    const liveProviderSrc = readSrc("src", "features", "analysis", "providers", "LiveVoiceProvider.tsx");
    assert.ok(
      chatServiceSrc.includes("applyLearnedRulesToProposals("),
      "AI chat must consult learned rules at proposal creation",
    );
    assert.ok(
      liveServiceSrc.includes("applyLearnedRulesToProposal("),
      "Live voice must consult learned rules at proposal creation",
    );
    assert.ok(
      !chatHookSrc.includes("exactRuleCategoryId") && !liveProviderSrc.includes("exactRuleCategoryId"),
      "Confirm must save the card as shown, not silently swap category via exact rule",
    );
    assert.ok(
      chatHookSrc.includes("ai_${messageId}_${action.id}"),
      "Chat confirm keeps deterministic ai_<messageId>_<action.id> idempotency key",
    );

    console.log("PASS: learned rules consulted on AI chat + live voice proposal cards");
  } finally {
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    dbManager.initPromise = origInitPromise;
    rawDb.close();
  }
}

if (require.main === module) {
  runLearnedRuleProposalsTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

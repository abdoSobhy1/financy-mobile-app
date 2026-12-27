/**
 * Real-SQLite (node:sqlite) regression tests for Phase 1:
 *  1. Pre-migration v1 -> v2 fixture upgrade (PRAGMA user_version, zero data loss, idempotency)
 *  2. EXPLAIN QUERY PLAN verification for all composite & foreign-key indexes
 *  3. Keyset pagination stability under mid-scroll inserts (zero duplicates, zero skips)
 *  4. Dashboard SQL aggregates vs brute-force JS parity (including secret, archived, unknown wallets, transfers, adjustments)
 *  5. Analysis SQL aggregates & Arabic/English SQL search pagination parity
 */

import { DatabaseSync } from "node:sqlite";
import {
  CURRENT_SCHEMA_VERSION,
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { TransactionRepository } from "../../src/features/transactions/repositories/transactionsRepository";
import { walletService } from "../../src/features/wallets/services/walletService";
import { subtractMoney, sumMoney } from "../../src/shared/utils/money";
import type { Transaction, WalletAccount } from "../../src/shared/types";

function assertStrictEqual(actual: any, expected: any, message?: string) {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed! Expected: ${JSON.stringify(expected)}, Got: ${JSON.stringify(actual)}. ${message || ""}`,
    );
  }
}

function assertTrue(condition: any, message?: string) {
  if (!condition) {
    throw new Error(`Assertion failed! ${message || "Expected truthy value"}`);
  }
}

function wrapNodeSqlite(raw: DatabaseSync): SqliteLikeDatabase {
  const flatten = (params: any[]) =>
    params.length === 1 && Array.isArray(params[0]) ? params[0] : params;

  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async getFirstAsync<T = any>(sql: string, ...params: any[]): Promise<T | null> {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...flatten(params));
      return (row ?? null) as T | null;
    },
    async getAllAsync<T = any>(sql: string, ...params: any[]): Promise<T[]> {
      const stmt = raw.prepare(sql);
      return stmt.all(...flatten(params)) as T[];
    },
    async runAsync(sql: string, ...params: any[]) {
      const stmt = raw.prepare(sql);
      return stmt.run(...flatten(params));
    },
  };
}

async function run() {
  console.log("Running sqlitePerformanceAndPagination unit tests...\n");

  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);

  // ── Test 1: Pre-migration v1 fixture DB -> v2 migration with zero data loss ──
  {
    rawDb.exec(`
      CREATE TABLE wallets (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, icon TEXT, color TEXT,
        initial_balance REAL NOT NULL DEFAULT 0, is_secret INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at INTEGER NOT NULL DEFAULT 0, sync_updated_at INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0, sync_status TEXT NOT NULL DEFAULT 'synced'
      );
      CREATE TABLE categories (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, color TEXT, icon TEXT,
        entry_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')), sync_updated_at INTEGER DEFAULT 0,
        deleted INTEGER DEFAULT 0, sync_status TEXT DEFAULT 'synced'
      );
      CREATE TABLE budgets (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, amount REAL NOT NULL, current_balance REAL NOT NULL DEFAULT 0,
        period_type TEXT NOT NULL DEFAULT 'monthly', period_start INTEGER, category_id TEXT,
        alerts_enabled INTEGER DEFAULT 1, reset_day INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        sync_updated_at INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0, sync_status TEXT DEFAULT 'synced'
      );
      CREATE TABLE transactions (
        id TEXT PRIMARY KEY, amount REAL NOT NULL, type TEXT NOT NULL, category_id TEXT, budget_id TEXT,
        account_id TEXT DEFAULT 'default_cash', to_account_id TEXT, receipt_uri TEXT,
        description TEXT NOT NULL, date TEXT NOT NULL, note TEXT, linked_debt_payment_id TEXT,
        recurring_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')), duplicated_at TEXT,
        sync_updated_at INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0, sync_status TEXT DEFAULT 'synced'
      );
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived) VALUES
        ('default_cash', 'كاش', 'cash', 1000, 0, 0),
        ('default_bank', 'CIB Bank', 'bank', 5000, 0, 0),
        ('secret_vault', 'خزنة سرية', 'cash', 9000, 1, 0),
        ('archived_wallet', 'محفظة قديمة', 'cash', 400, 0, 1);
      INSERT INTO categories (id, name, type) VALUES
        ('cat_food', 'أكل', 'expense'),
        ('cat_coffee', 'قهوة', 'expense'),
        ('cat_salary', 'مرتب', 'income');
      INSERT INTO budgets (id, name, amount, category_id, reset_day) VALUES
        ('bud_food', 'ميزانية الأكل', 500, 'cat_food', 1);
      INSERT INTO transactions (id, amount, type, category_id, budget_id, account_id, description, date, deleted) VALUES
        ('pre_mig_1', 120.5, 'expense', 'cat_food', 'bud_food', 'default_cash', 'غداء كشري', '2026-12-27T10:00:00.000Z', 0);
      PRAGMA user_version = 1;
    `);

    const mig1 = await runDatabaseMigrations(adapter);
    assertStrictEqual(mig1.fromVersion, 1, "Pre-migration fixture starts at v1");
    assertStrictEqual(mig1.toVersion, CURRENT_SCHEMA_VERSION, "Upgrades to latest schema version");
    assertStrictEqual(mig1.ranMigrations, true, "Migration executed once");

    const preserved = rawDb.prepare("SELECT * FROM transactions WHERE id = 'pre_mig_1'").get() as any;
    assertStrictEqual(preserved?.amount, 120.5, "Existing pre-migration transaction preserved intact");

    const mig2 = await runDatabaseMigrations(adapter);
    assertStrictEqual(mig2.ranMigrations, false, "Second startup skips DDL when PRAGMA user_version is current");
    console.log("✓ Test 1: Pre-migration v1 -> v2 upgrade preserves data and skips DDL on cold start");
  }

  // Wire TransactionRepository to our real in-memory SQLite DB
  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  dbManager.db = adapter;
  dbManager.isInitialized = true;

  try {
    const repo = new TransactionRepository();

    // ── Test 2: EXPLAIN QUERY PLAN verifies indexes ──
    {
      const planPage = rawDb
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT * FROM transactions
           WHERE deleted = 0 AND date >= '2026-12-01' AND date <= '2026-12-31'
           ORDER BY date DESC, id DESC LIMIT 50`,
        )
        .all()
        .map((r: any) => String(r.detail))
        .join(" | ");
      assertTrue(
        planPage.includes("idx_transactions_deleted_date_id"),
        `Paginated list should use composite index, got: ${planPage}`,
      );

      const planAcct = rawDb
        .prepare(`EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE account_id = 'default_cash'`)
        .all()
        .map((r: any) => String(r.detail))
        .join(" | ");
      assertTrue(planAcct.includes("idx_transactions_account_id"), `Expected account_id index, got: ${planAcct}`);

      const planToAcct = rawDb
        .prepare(`EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE to_account_id = 'default_cash'`)
        .all()
        .map((r: any) => String(r.detail))
        .join(" | ");
      assertTrue(planToAcct.includes("idx_transactions_to_account_id"), `Expected to_account_id index, got: ${planToAcct}`);

      const planCat = rawDb
        .prepare(`EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE category_id = 'cat_food'`)
        .all()
        .map((r: any) => String(r.detail))
        .join(" | ");
      assertTrue(planCat.includes("idx_transactions_category_id"), `Expected category_id index, got: ${planCat}`);

      const planBud = rawDb
        .prepare(`EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE budget_id = 'bud_food'`)
        .all()
        .map((r: any) => String(r.detail))
        .join(" | ");
      assertTrue(planBud.includes("idx_transactions_budget_id"), `Expected budget_id index, got: ${planBud}`);

      console.log("✓ Test 2: EXPLAIN QUERY PLAN confirmed index usage for all 5 query paths");
    }

    // ── Test 3: Dashboard SQL aggregates vs brute-force JS parity ──
    {
      rawDb.exec("DELETE FROM transactions;");
      const fixtureRows = [
        // Today public expense (budgeted)
        ["tx_a1", 85.5, "expense", "cat_food", "bud_food", "default_cash", null, "غداء كشري", "2026-12-27T11:00:00.000Z", 0],
        // Today public expense (category-linked to bud_food without explicit budget_id)
        ["tx_a2", 40.25, "expense", "cat_food", null, "default_cash", null, "ساندوتش", "2026-12-27T13:00:00.000Z", 0],
        // Cycle public expense (coffee)
        ["tx_a3", 65, "expense", "cat_coffee", null, "default_bank", null, "قهوة ستاربكس", "2026-12-10T09:00:00.000Z", 0],
        // Cycle public income
        ["tx_a4", 20000, "income", "cat_salary", null, "default_bank", null, "المرتب الشهري", "2026-12-01T08:00:00.000Z", 0],
        // Cycle transfer bank -> cash (excluded from expenses/income, affects wallet balances!)
        ["tx_a5", 1500, "transfer", null, null, "default_bank", "default_cash", "سحب ATM", "2026-12-05T14:00:00.000Z", 0],
        // Balance adjustment (excluded from income/expense, affects wallet balance!)
        ["tx_a6", 200, "income", null, null, "default_cash", null, "Balance adjustment", "2026-12-02T10:00:00.000Z", 0],
        // Secret wallet expense (MUST be excluded from public totals & budgets!)
        ["tx_sec", 999, "expense", "cat_food", "bud_food", "secret_vault", null, "مصروف سري", "2026-12-27T12:00:00.000Z", 0],
        // Archived wallet expense (MUST be excluded from public totals & NEVER alter Cash!)
        ["tx_arch", 333, "expense", "cat_food", null, "archived_wallet", null, "قديم", "2026-12-27T12:15:00.000Z", 0],
        // Unknown wallet expense (MUST NEVER alter Cash!)
        ["tx_unk", 777, "expense", "cat_food", null, "deleted_ghost_wallet", null, "مجهول", "2026-12-20T12:00:00.000Z", 0],
        // Soft-deleted expense (MUST be ignored everywhere)
        ["tx_del", 500, "expense", "cat_food", "bud_food", "default_cash", null, "محذوف", "2026-12-27T12:30:00.000Z", 1],
        // Previous cycle income & expense
        ["tx_prev_inc", 10000, "income", "cat_salary", null, "default_bank", null, "مرتب نوفمبر", "2026-11-05T08:00:00.000Z", 0],
        ["tx_prev_exp", 2000, "expense", "cat_food", null, "default_cash", null, "أكل نوفمبر", "2026-11-15T12:00:00.000Z", 0],
      ];

      const ins = rawDb.prepare(
        `INSERT INTO transactions (id, amount, type, category_id, budget_id, account_id, to_account_id, description, date, deleted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of fixtureRows) ins.run(...r);

      const wallets: WalletAccount[] = [
        { id: "default_cash", name: "كاش", type: "cash", icon: "", color: "", initialBalance: 1000, isSecret: false, archived: false, createdAt: "" },
        { id: "default_bank", name: "CIB Bank", type: "bank", icon: "", color: "", initialBalance: 5000, isSecret: false, archived: false, createdAt: "" },
        { id: "secret_vault", name: "خزنة سرية", type: "cash", icon: "", color: "", initialBalance: 9000, isSecret: true, archived: false, createdAt: "" },
        { id: "archived_wallet", name: "محفظة قديمة", type: "cash", icon: "", color: "", initialBalance: 400, isSecret: false, archived: true, createdAt: "" },
      ];
      const budgets = [{ id: "bud_food", categoryId: "cat_food", deleted: false }];

      const sqlAgg = await repo.getDashboardAggregates({
        startIso: "2026-12-01T00:00:00.000Z",
        endIso: "2026-12-31T23:59:59.999Z",
        prevStartIso: "2026-11-01T00:00:00.000Z",
        prevEndIso: "2026-11-30T23:59:59.999Z",
        todayStartIso: "2026-12-27T00:00:00.000Z",
        todayEndIso: "2026-12-27T23:59:59.999Z",
        wallets,
        budgets,
      });

      // Independent brute-force JS reference calculation
      // Under B1/B2 semantics: Secret wallets are excluded from public totals;
      // archived non-secret wallets preserve historical spending in period totals.
      const allTxs = await repo.getAllTransactions();
      const secretIds = new Set(["secret_vault"]);
      const isPublic = (t: Transaction) =>
        !t.deleted &&
        !secretIds.has(t.accountId || "default_cash") &&
        !(t.toAccountId && secretIds.has(t.toAccountId));
      const isAdj = (t: Transaction) => t.description === "Balance adjustment";
      const inCycle = allTxs.filter(
        (t) => isPublic(t) && !isAdj(t) && t.date >= "2026-12-01T00:00:00.000Z" && t.date <= "2026-12-31T23:59:59.999Z",
      );
      const jsIncome = sumMoney(inCycle.filter((t) => t.type === "income"), (t) => t.amount);
      const jsExpenses = sumMoney(inCycle.filter((t) => t.type === "expense"), (t) => t.amount);
      const jsTodayExp = sumMoney(
        inCycle.filter((t) => t.type === "expense" && t.date >= "2026-12-27T00:00:00.000Z"),
        (t) => t.amount,
      );
      const jsBudgetSpent = sumMoney(
        inCycle.filter(
          (t) =>
            t.type === "expense" &&
            (t.budgetId === "bud_food" || t.categoryId === "cat_food"),
        ),
        (t) => t.amount,
      );
      const jsWalletBalances = walletService.calculateWalletBalances(wallets, allTxs);

      assertStrictEqual(sqlAgg.totalIncome, jsIncome, "Cycle income matches JS brute force");
      assertStrictEqual(sqlAgg.totalExpenses, jsExpenses, "Cycle expenses match JS brute force");
      assertStrictEqual(sqlAgg.balance, subtractMoney(jsIncome, jsExpenses), "Cycle balance matches JS brute force");
      assertStrictEqual(sqlAgg.todayExpenses, jsTodayExp, "Today expenses match JS brute force");
      assertStrictEqual(sqlAgg.budgetSpentById["bud_food"], jsBudgetSpent, "Budget spent matches JS brute force without double counting and excludes secret/deleted");
      assertStrictEqual(sqlAgg.budgetSpentById["bud_food"], 1235.75, "Secret (999) and deleted (500) excluded; archived (333) preserved in historical spend");
      // Cash balance: 1000 (init) + 1500 (transfer in) + 200 (adjustment) - 85.5 - 40.25 - 2000 (prev) = 574.25
      assertStrictEqual(sqlAgg.walletBalances["default_cash"], jsWalletBalances["default_cash"], "SQL cash balance matches JS wallet engine");
      assertStrictEqual(sqlAgg.walletBalances["default_cash"], 574.25, "Archived & unknown wallet expenses did NOT corrupt Cash balance");
      assertStrictEqual(sqlAgg.walletBalances["archived_wallet"], 67, "Archived wallet tracks its own balance (400 - 333)");
      assertStrictEqual(sqlAgg.walletBalances["deleted_ghost_wallet"], -777, "Unknown wallet delta preserved instead of dropped");
      assertStrictEqual(sqlAgg.walletBalances["default_bank"], jsWalletBalances["default_bank"], "SQL bank balance matches JS");
      console.log("✓ Test 3: Dashboard SQL aggregates match brute-force JS 100% and preserve wallet isolation");
    }

    // ── Test 4: Keyset pagination stability under mid-scroll inserts + ties ──
    {
      rawDb.exec("DELETE FROM transactions;");
      const ins = rawDb.prepare(
        `INSERT INTO transactions (id, amount, type, category_id, account_id, description, date, deleted)
         VALUES (?, ?, 'expense', 'cat_coffee', 'default_cash', ?, ?, 0)`,
      );
      // 115 rows including identical timestamp ties
      const baseMs = new Date("2026-12-20T12:00:00.000Z").getTime();
      for (let i = 0; i < 115; i++) {
        const tieMs = baseMs - Math.floor(i / 3) * 60_000; // 3 rows share every timestamp
        const id = `tx_pg_${String(i).padStart(4, "0")}`;
        const desc = i % 5 === 0 ? `قهوة تركي ${i}` : `غداء سريع ${i}`;
        ins.run(id, 25 + (i % 10), desc, new Date(tieMs).toISOString());
      }

      const page1 = await repo.getTransactionsPage({ limit: 50, includeNetTotal: true });
      assertStrictEqual(page1.items.length, 50, "Page 1 has 50 items");
      assertStrictEqual(page1.hasMore, true, "Page 1 hasMore is true");
      assertStrictEqual(page1.totalCount, 115, "Total count matches 115");

      // Insert 3 brand-new rows at the top mid-scroll!
      for (let n = 1; n <= 3; n++) {
        ins.run(`tx_mid_${n}`, 99, `جديد أثناء التمرير ${n}`, `2026-12-27T15:0${n}:00.000Z`);
      }

      const page2 = await repo.getTransactionsPage({ limit: 50, cursor: page1.nextCursor });
      assertStrictEqual(page2.items.length, 50, "Page 2 has 50 items");
      assertStrictEqual(page2.hasMore, true, "Page 2 hasMore is true");

      const page3 = await repo.getTransactionsPage({ limit: 50, cursor: page2.nextCursor });
      assertStrictEqual(page3.items.length, 15, "Page 3 has remaining 15 items");
      assertStrictEqual(page3.hasMore, false, "Page 3 hasMore is false");

      const seen = [...page1.items, ...page2.items, ...page3.items].map((t) => t.id);
      const unique = new Set(seen);
      assertStrictEqual(unique.size, 115, "Zero duplicates and zero skips across all 115 original rows despite mid-scroll inserts");

      // ── Test 5: Arabic SQL search pagination (description + category name) ──
      const searchDescPage = await repo.getTransactionsPage({
        limit: 10,
        searchQuery: "تركي",
        includeNetTotal: true,
      });
      assertStrictEqual(searchDescPage.items.length, 10, "Search page respects LIMIT 10");
      assertStrictEqual(searchDescPage.totalCount, 23, "Arabic SQL description search matches exact 23 rows (115 / 5)");
      assertTrue(searchDescPage.items.every((t) => t.description.includes("تركي")), "All description search results match query");

      const searchCatPage = await repo.getTransactionsPage({
        limit: 10,
        searchQuery: "قهوة",
        includeNetTotal: true,
      });
      assertStrictEqual(searchCatPage.totalCount, 118, "Arabic SQL category-name search matches all 118 rows in cat_coffee");
      console.log("✓ Test 4 & 5: Keyset pagination stability (ties + mid-scroll inserts) and Arabic SQL search passed");
    }

    // ── Test 6: Analysis SQL aggregates ──
    {
      const analysis = await repo.getAnalysisAggregates({
        startIso: "2026-12-01T00:00:00.000Z",
        endIso: "2026-12-31T23:59:59.999Z",
        trendStartIso: "2026-07-01T00:00:00.000Z",
        trendEndIso: "2026-12-31T23:59:59.999Z",
      });
      assertStrictEqual(analysis.transactionCount, 118, "Analysis counts all 118 December rows");
      assertStrictEqual(analysis.categoryTotals.length, 1, "Single category grouped in SQL");
      assertStrictEqual(analysis.categoryTotals[0].categoryId, "cat_coffee");
      assertStrictEqual(analysis.monthlyTrends.length, 1, "Single month grouped in SQL");
      assertStrictEqual(analysis.monthlyTrends[0].ym, "2026-12");
      console.log("✓ Test 6: Analysis SQL GROUP BY category & month passed");
    }

    console.log("\nAll sqlitePerformanceAndPagination unit tests passed! 🎉");
  } finally {
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    rawDb.close();
  }
}

run().catch((err) => {
  console.error("sqlitePerformanceAndPagination test FAILED:", err);
  process.exit(1);
});

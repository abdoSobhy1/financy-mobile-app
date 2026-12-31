/**
 * Group B Money Correctness Regression Tests (B1, B2, B3, B5, B6, B7):
 * B1. Archived wallets: archiving preserves period history & total net worth; transfers to/from
 *     archived wallets neither create nor destroy money; unknown accountId deltas are preserved.
 * B2. Secret wallets: deleting a secret wallet keeps its transactions hidden; SQL (is_secret=1)
 *     and JS (type='secret') agree; analysis with explicit walletIds does not leak secret rows;
 *     list filteredNetTotal matches visible rows; includeSecretVaults applies uniformly including
 *     AI memories & SQL sandbox; live voice NEVER proposes into secret wallets.
 * B3. createTransaction atomicity: INSERT + category entry_count + sync_log execute in one SQLite
 *     transaction; injected failure rolls back all partial state.
 * B5. Budget details uses SQL aggregate (no 200-row cap) — verified with 250 expenses.
 * B6. Migrations self-repair fresh / legacy master / missing-column / interrupted-reset DBs;
 *     resetDatabase is atomic (rollback on failure leaves prior data intact).
 * B7. Sign-out wipe clears guest leftovers, analysis cache, OCR owner/quota cache, SMS remnants,
 *     and SQLite data so zero state leaks into the next account.
 */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  CURRENT_SCHEMA_VERSION,
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { TransactionRepository } from "../../src/features/transactions/repositories/transactionsRepository";
import { BudgetRepository } from "../../src/features/budgets/repositories/budgetsRepository";
import { WalletRepository } from "../../src/features/wallets/repositories/walletsRepository";
import { walletService } from "../../src/features/wallets/services/walletService";
import { isSecretWallet } from "../../src/features/wallets/model/walletVisibility";
import { executeSafeAnalyticsSql } from "../../src/features/analysis/services/aiSqlAnalyticsService";
import { filterMemoriesForPrivacy, type AiMemoryItem } from "../../src/features/analysis/services/aiMemoryService";
import { resolveLiveProposal } from "../../src/features/analysis/services/aiLiveVoiceService";
import { offlineFirstSync } from "../../src/infrastructure/sync/OfflineFirstSync";
import { authService } from "../../src/features/auth/services/authService";
import {
  AUTH_LAST_USER_KEY,
} from "../../src/features/auth/services/authSessionStorage";

const LEGACY_GUEST_DATA_PENDING_KEY = "financy_guest_data_pending_migration_v1";
import { getCachedOcrQuotaSync } from "../../src/features/receipts/services/ocrRateLimitService";
import { transformWallet, toWalletTable } from "../../src/infrastructure/database/models";
import type { Transaction, WalletAccount } from "../../src/shared/types";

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

export async function runGroupBMoneyTests(): Promise<void> {
  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);
  await runDatabaseMigrations(adapter);

  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  dbManager.db = adapter;
  dbManager.isInitialized = true;

  try {
    const txRepo = new TransactionRepository();
    const budgetRepo = new BudgetRepository();
    const walletRepo = new WalletRepository();

    // Seed base categories & wallets
    rawDb.exec(`
      INSERT INTO categories (id, name, type, entry_count) VALUES
        ('cat_food', 'Food', 'expense', 0),
        ('cat_salary', 'Salary', 'income', 0);
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0),
        ('old_bank', 'Old Bank', 'bank', 500, 0, 0),
        ('secret_flag', 'Hidden Vault', 'cash', 5000, 1, 0),
        ('secret_legacy_type', 'Legacy Secret', 'secret', 3000, 0, 0);
    `);

    // ── B2 (normalization). type='secret' <=> isSecret in both directions ──
    {
      const legacyRow: any = {
        id: "w_legacy_secret", name: "Legacy", type: "secret", icon: "lock-closed",
        color: "gray", initial_balance: 10, is_secret: 0, archived: 0,
        created_at: "", updated_at: 0, deleted: 0, sync_status: "synced",
      };
      const transformed = transformWallet(legacyRow);
      assert.equal(transformed.isSecret, true, "transformWallet: type='secret' implies isSecret");
      assert.equal(transformed.type, "cash", "transformWallet: type='secret' normalizes to cash");
      const table = toWalletTable({ ...transformed, type: "secret" as any, isSecret: false });
      assert.equal(table.is_secret, 1, "toWalletTable: type='secret' implies is_secret=1");
      assert.equal(table.type, "cash", "toWalletTable: type='secret' normalizes to cash");

      const created = await walletRepo.createWallet(
        { name: "Created Secret", type: "secret" as any, isSecret: false, initialBalance: 0, icon: "lock-closed", color: "gray", updatedAt: Date.now() },
        { skipSync: true },
      );
      assert.equal(created.isSecret, true, "createWallet: type='secret' implies isSecret");
      assert.equal(created.type, "cash");
      const storedRow = rawDb.prepare("SELECT type, is_secret FROM wallets WHERE id = ?").get(created.id) as any;
      assert.equal(storedRow.is_secret, 1, "createWallet stores is_secret=1 for type='secret'");
      assert.equal(storedRow.type, "cash");
      rawDb.exec(`DELETE FROM wallets WHERE id = '${created.id}';`);
    }

    // ── B1. Archived wallets: period history, net worth, transfers in/out, unknown wallet ──
    {
      // Spend 100 from old_bank BEFORE archiving
      await txRepo.createTransaction(
        {
          amount: 100,
          type: "expense",
          categoryId: "cat_food",
          accountId: "old_bank",
          description: "Dinner before archive",
          date: "2026-12-10T12:00:00.000Z",
          updatedAt: Date.now(),
        },
        { skipSync: true },
      );

      const walletsBefore = await walletRepo.getAllWallets({ includeArchived: true });
      const aggBefore = await txRepo.getDashboardAggregates({
        startIso: "2026-12-01T00:00:00.000Z",
        endIso: "2026-12-31T23:59:59.999Z",
        prevStartIso: "2026-11-01T00:00:00.000Z",
        prevEndIso: "2026-11-30T23:59:59.999Z",
        todayStartIso: "2026-12-10T00:00:00.000Z",
        todayEndIso: "2026-12-10T23:59:59.999Z",
        wallets: walletsBefore,
        budgets: [],
      });
      const netWorthBefore = walletService.calculateTotalNetWorth(walletsBefore, aggBefore.walletBalances);
      assert.equal(aggBefore.totalExpenses, 100);
      assert.equal(netWorthBefore, 1400, "Initial net worth = Cash(1000) + OldBank(500-100)");

      // Archive old_bank
      await walletRepo.archiveWallet("old_bank", { skipSync: true });
      const walletsAfter = await walletRepo.getAllWallets({ includeArchived: true });
      const aggAfter = await txRepo.getDashboardAggregates({
        startIso: "2026-12-01T00:00:00.000Z",
        endIso: "2026-12-31T23:59:59.999Z",
        prevStartIso: "2026-11-01T00:00:00.000Z",
        prevEndIso: "2026-11-30T23:59:59.999Z",
        todayStartIso: "2026-12-10T00:00:00.000Z",
        todayEndIso: "2026-12-10T23:59:59.999Z",
        wallets: walletsAfter,
        budgets: [],
      });
      const netWorthAfter = walletService.calculateTotalNetWorth(walletsAfter, aggAfter.walletBalances);
      assert.equal(aggAfter.totalExpenses, 100, "Archiving a wallet must NOT rewrite historical period expenses");
      assert.equal(netWorthAfter, 1400, "Archiving a wallet must NOT remove its balance from total net worth");

      // Transfer INTO archived wallet (Cash -> old_bank 200)
      await txRepo.createTransaction(
        {
          amount: 200,
          type: "transfer",
          accountId: "default_cash",
          toAccountId: "old_bank",
          description: "Transfer into archived",
          date: "2026-12-11T10:00:00.000Z",
          updatedAt: Date.now(),
        },
        { skipSync: true },
      );
      const balancesAfterIn = await txRepo.getWalletBalancesSql(walletsAfter);
      assert.equal(balancesAfterIn["default_cash"], 800);
      assert.equal(balancesAfterIn["old_bank"], 600);
      assert.equal(
        walletService.calculateTotalNetWorth(walletsAfter, balancesAfterIn),
        1400,
        "Transfer into archived wallet must not destroy money",
      );

      // Transfer OUT OF archived wallet (old_bank -> Cash 150)
      await txRepo.createTransaction(
        {
          amount: 150,
          type: "transfer",
          accountId: "old_bank",
          toAccountId: "default_cash",
          description: "Transfer out of archived",
          date: "2026-12-12T10:00:00.000Z",
          updatedAt: Date.now(),
        },
        { skipSync: true },
      );
      const balancesAfterOut = await txRepo.getWalletBalancesSql(walletsAfter);
      assert.equal(balancesAfterOut["default_cash"], 950);
      assert.equal(balancesAfterOut["old_bank"], 450);
      assert.equal(
        walletService.calculateTotalNetWorth(walletsAfter, balancesAfterOut),
        1400,
        "Transfer out of archived wallet must not create money",
      );

      // Unknown wallet ID delta preserved in both SQL and JS (and does NOT touch Cash)
      await txRepo.createTransaction(
        {
          amount: 75,
          type: "expense",
          categoryId: "cat_food",
          accountId: "ghost_wallet_99",
          description: "Orphan wallet expense",
          date: "2026-12-13T10:00:00.000Z",
          updatedAt: Date.now(),
        },
        { skipSync: true },
      );
      const sqlWithUnknown = await txRepo.getWalletBalancesSql(walletsAfter);
      const allTxs = await txRepo.getAllTransactions();
      const jsWithUnknown = walletService.calculateWalletBalances(walletsAfter, allTxs);
      assert.equal(sqlWithUnknown["ghost_wallet_99"], -75, "SQL preserves unknown accountId delta");
      assert.equal(jsWithUnknown["ghost_wallet_99"], -75, "JS preserves unknown accountId delta");
      assert.equal(sqlWithUnknown["default_cash"], 950, "Unknown accountId must not corrupt Cash");
      assert.equal(
        walletService.calculateTotalNetWorth(walletsAfter, sqlWithUnknown),
        1325,
        "Net worth accounts for unknown wallet expense (1400 - 75)",
      );
    }

    // ── B2. Secret wallets: delete safety, SQL/JS parity, explicit walletIds, list net total, memories & live voice ──
    {
      // Verify JS & SQL agree on legacy type='secret'
      const legacySecretWallet: WalletAccount = {
        id: "secret_legacy_type",
        name: "Legacy Secret",
        type: "secret" as any,
        icon: "",
        color: "",
        initialBalance: 3000,
        isSecret: false,
        createdAt: "",
      };
      assert.equal(isSecretWallet(legacySecretWallet), true, "JS treats type='secret' as secret");

      await txRepo.createTransaction(
        {
          amount: 555,
          type: "expense",
          categoryId: "cat_food",
          accountId: "secret_flag",
          description: "Secret flag spend",
          date: "2026-12-14T10:00:00.000Z",
          updatedAt: Date.now(),
        },
        { skipSync: true },
      );
      await txRepo.createTransaction(
        {
          amount: 444,
          type: "expense",
          categoryId: "cat_food",
          accountId: "secret_legacy_type",
          description: "Legacy type secret spend",
          date: "2026-12-14T11:00:00.000Z",
          updatedAt: Date.now(),
        },
        { skipSync: true },
      );

      // Delete secret_flag wallet -> its transactions must STILL stay hidden (never become public!)
      await walletRepo.deleteWallet("secret_flag", { skipSync: true });
      const activeListAfterDel = await walletRepo.getAllWallets({ includeArchived: true });
      assert.ok(
        !activeListAfterDel.some((w) => w.id === "secret_flag"),
        "Deleted secret wallet does not show in active wallet list",
      );

      // Analysis with EXPLICIT walletIds including secret wallets must NOT leak secret rows when includeSecretWallets is false
      const analysisExplicit = await txRepo.getAnalysisAggregates({
        startIso: "2026-12-01T00:00:00.000Z",
        endIso: "2026-12-31T23:59:59.999Z",
        trendStartIso: "2026-12-01T00:00:00.000Z",
        trendEndIso: "2026-12-31T23:59:59.999Z",
        walletIds: ["secret_flag", "secret_legacy_type"],
      });
      assert.equal(
        analysisExplicit.totalExpenses,
        0,
        "Analysis with explicit secret walletIds must NOT leak secret rows (including deleted/legacy secret)",
      );

      // List page with excludeSecretWallets: true + explicit secret walletIds returns 0 rows and 0 net total
      const secretBlockedPage = await txRepo.getTransactionsPage({
        walletIds: ["secret_flag", "secret_legacy_type"],
        excludeSecretWallets: true,
        includeNetTotal: true,
      });
      assert.equal(secretBlockedPage.items.length, 0);
      assert.equal(secretBlockedPage.filteredNetTotal, 0);

      // List page when explicitly viewing secret wallet (excludeSecretWallets: false): filteredNetTotal MUST match visible rows!
      const secretVisiblePage = await txRepo.getTransactionsPage({
        walletIds: ["secret_legacy_type"],
        excludeSecretWallets: false,
        includeNetTotal: true,
      });
      assert.equal(secretVisiblePage.items.length, 1);
      assert.equal(
        secretVisiblePage.filteredNetTotal,
        -444,
        "filteredNetTotal must match visible rows when viewing secret wallet",
      );

      // Sandboxed SQL analytics with includeSecretVaults=false must hide deleted & legacy type='secret' rows
      const sqlSandbox = await executeSafeAnalyticsSql(
        "SELECT id, amount FROM transactions WHERE account_id IN ('secret_flag', 'secret_legacy_type')",
        false,
      );
      assert.equal(sqlSandbox.rowCount, 0, "SQL sandbox must exclude deleted and legacy secret wallets");

      // AI memories mentioning secret wallet name are filtered out when includeSecretVaults=false
      const memories: AiMemoryItem[] = [
        { id: "m1", content: "Put bonuses in Hidden Vault", category: "wallet_rule", source: "user", createdAt: "", updatedAt: "" },
        { id: "m2", content: "Always link coffee to Food budget", category: "budget_rule", source: "user", createdAt: "", updatedAt: "" },
      ];
      const allWalletsInclDeleted = await walletRepo.getAllWallets({ includeArchived: true, includeDeleted: true });
      const filteredOff = filterMemoriesForPrivacy(memories, allWalletsInclDeleted, false);
      assert.equal(filteredOff.length, 1);
      assert.equal(filteredOff[0].id, "m2");
      const filteredOn = filterMemoriesForPrivacy(memories, allWalletsInclDeleted, true);
      assert.equal(filteredOn.length, 2);

      // Live Voice must NEVER propose a transaction into a secret wallet (even if includeSecretVaults is true!)
      const liveDataset = {
        transactions: await txRepo.getAllTransactions(),
        categories: [{ id: "cat_food", name: "Food", type: "expense" as const, color: "teal", icon: "fast-food", entryCount: 1, createdAt: "", updatedAt: 0 }],
        budgets: [],
        debts: [],
        debtPayments: [],
        wallets: allWalletsInclDeleted,
        currency: "EGP",
        billingPeriodStartDay: 1,
        includeSecretVaults: true,
      };
      const liveAttempt = resolveLiveProposal(
        "proposeAddTransaction",
        { amount: 250, type: "expense", description: "Secret buy", walletName: "Legacy Secret" },
        liveDataset,
        memories,
      );
      assert.ok(liveAttempt.error, "Live Voice must reject proposing into a secret wallet");
      assert.equal(liveAttempt.proposal, undefined);

      // Live Voice must NEVER update/delete an existing secret transaction
      const secretTx = (await txRepo.getAllTransactions()).find((t) => t.accountId === "secret_legacy_type")!;
      const liveDeleteSecret = resolveLiveProposal(
        "proposeDeleteTransaction",
        { transactionId: secretTx.id },
        liveDataset,
        memories,
      );
      assert.ok(liveDeleteSecret.error, "Live Voice must reject deleting a secret transaction");
    }

    // ── B3. Atomic createTransaction (INSERT + entry_count + sync_log) with injected failure ──
    {
      const beforeTxCount = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
      const beforeEntryCount = (rawDb.prepare("SELECT entry_count FROM categories WHERE id = 'cat_food'").get() as any).entry_count;
      const beforeSyncCount = (rawDb.prepare("SELECT COUNT(*) AS c FROM sync_log").get() as any).c;

      const origWriteSync = offlineFirstSync.writeSyncLogInTransaction.bind(offlineFirstSync);
      (offlineFirstSync as any).writeSyncLogInTransaction = async () => {
        throw new Error("INJECTED_OUTBOX_FAILURE");
      };
      try {
        await assert.rejects(
          () =>
            txRepo.createTransaction({
              amount: 99,
              type: "expense",
              categoryId: "cat_food",
              accountId: "default_cash",
              description: "Should rollback atomically",
              date: "2026-12-15T10:00:00.000Z",
              updatedAt: Date.now(),
            }),
          /INJECTED_OUTBOX_FAILURE/,
        );
      } finally {
        (offlineFirstSync as any).writeSyncLogInTransaction = origWriteSync;
      }

      const afterTxCount = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
      const afterEntryCount = (rawDb.prepare("SELECT entry_count FROM categories WHERE id = 'cat_food'").get() as any).entry_count;
      const afterSyncCount = (rawDb.prepare("SELECT COUNT(*) AS c FROM sync_log").get() as any).c;

      assert.equal(afterTxCount, beforeTxCount, "Failed createTransaction must roll back INSERT");
      assert.equal(afterEntryCount, beforeEntryCount, "Failed createTransaction must roll back category entry_count");
      assert.equal(afterSyncCount, beforeSyncCount, "Failed createTransaction must leave zero sync_log rows");
    }

    // ── B5. Budget details SQL aggregate handles >200 expenses without truncation ──
    {
      rawDb.exec(`
        INSERT INTO categories (id, name, type, entry_count) VALUES ('cat_bulk', 'BulkCat', 'expense', 0);
        INSERT INTO budgets (id, name, amount, category_id, reset_day) VALUES ('bud_bulk', 'Bulk Budget', 5000, 'cat_bulk', 1);
      `);
      const ins = rawDb.prepare(
        `INSERT INTO transactions (id, amount, type, category_id, budget_id, account_id, description, date, deleted)
         VALUES (?, 10, 'expense', 'cat_bulk', 'bud_bulk', 'default_cash', 'Bulk item', '2026-12-16T10:00:00.000Z', 0)`,
      );
      for (let i = 0; i < 250; i++) {
        ins.run(`tx_bulk_${i}`);
      }

      const cappedList = await txRepo.getTransactionsForBudgetPeriod(
        "bud_bulk",
        "cat_bulk",
        "2026-12-01T00:00:00.000Z",
        "2026-12-31T23:59:59.999Z",
      );
      assert.equal(cappedList.length, 200, "UI list remains bounded at 200 rows");

      const progress = await budgetRepo.getBudgetProgressForPeriod(
        "bud_bulk",
        "2026-12-01T00:00:00.000Z",
        "2026-12-31T23:59:59.999Z",
      );
      assert.ok(progress, "Budget progress returned");
      assert.equal(progress.spent, 2500, "SQL aggregate must sum ALL 250 expenses (250 * 10 = 2500), never capped at 2000");
    }

    // ── B6. Migrations self-repair (fresh, legacy master, missing-column, interrupted-reset) & atomic resetDatabase ──
    {
      // 1) Fresh DB
      const freshRaw = new DatabaseSync(":memory:");
      const freshMig = await runDatabaseMigrations(wrapNodeSqlite(freshRaw));
      assert.equal(freshMig.toVersion, CURRENT_SCHEMA_VERSION);
      assert.equal(freshMig.ranMigrations, true);

      // 2) Legacy `master` DB (user_version = 0, old wallets without archived/is_secret, old transactions without to_account_id)
      const masterRaw = new DatabaseSync(":memory:");
      masterRaw.exec(`
        CREATE TABLE wallets (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')), updated_at INTEGER DEFAULT 0);
        CREATE TABLE transactions (id TEXT PRIMARY KEY, amount REAL NOT NULL, type TEXT NOT NULL, description TEXT NOT NULL, date TEXT NOT NULL);
        INSERT INTO wallets (id, name, type) VALUES ('w_legacy', 'Legacy Cash', 'cash');
        INSERT INTO transactions (id, amount, type, description, date) VALUES ('t_legacy', 42, 'expense', 'Old lunch', '2025-01-01T10:00:00.000Z');
        PRAGMA user_version = 0;
      `);
      const masterMig = await runDatabaseMigrations(wrapNodeSqlite(masterRaw));
      assert.equal(masterMig.toVersion, CURRENT_SCHEMA_VERSION);
      const wCols = (masterRaw.prepare("PRAGMA table_info(wallets)").all() as any[]).map((c) => c.name);
      const tCols = (masterRaw.prepare("PRAGMA table_info(transactions)").all() as any[]).map((c) => c.name);
      assert.ok(wCols.includes("archived") && wCols.includes("is_secret"), "Legacy master DB repaired missing wallet columns");
      assert.ok(tCols.includes("to_account_id") && tCols.includes("deleted"), "Legacy master DB repaired missing tx columns");
      assert.equal((masterRaw.prepare("SELECT amount FROM transactions WHERE id = 't_legacy'").get() as any).amount, 42, "Legacy rows preserved");

      // 3) Missing-column DB where user_version ALREADY claims CURRENT_SCHEMA_VERSION
      const corruptRaw = new DatabaseSync(":memory:");
      await runDatabaseMigrations(wrapNodeSqlite(corruptRaw));
      corruptRaw.exec(`DROP TABLE merchant_rules; PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
      const repairedMig = await runDatabaseMigrations(wrapNodeSqlite(corruptRaw));
      assert.equal(repairedMig.repaired, true, "Must not blindly trust user_version when table is missing");
      const hasMerchantRules = corruptRaw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='merchant_rules'").get();
      assert.ok(hasMerchantRules, "Missing table self-repaired");

      // 3b) v3 DB missing merchant_rules entirely: v4 rebuild must not crash-loop
      const v3Raw = new DatabaseSync(":memory:");
      await runDatabaseMigrations(wrapNodeSqlite(v3Raw));
      v3Raw.exec("DROP TABLE merchant_rules; PRAGMA user_version = 3;");
      const v3Mig = await runDatabaseMigrations(wrapNodeSqlite(v3Raw));
      assert.equal(v3Mig.toVersion, CURRENT_SCHEMA_VERSION, "v3 missing merchant_rules migrates to current");
      assert.ok(
        v3Raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='merchant_rules'").get(),
        "merchant_rules recreated by v4 migration",
      );
      v3Raw.close();

      // 3c) clearAllData is atomic and clears sync_log
      const clearRaw = new DatabaseSync(":memory:");
      const clearAdapter = wrapNodeSqlite(clearRaw);
      await runDatabaseMigrations(clearAdapter);
      clearRaw.exec(`
        INSERT INTO transactions (id, amount, type, description, date) VALUES ('t_clear', 10, 'expense', 'x', '2026-01-01T00:00:00.000Z');
        INSERT INTO sync_log (table_name, record_id, operation, payload, created_at) VALUES ('transactions', 't_clear', 'insert', '{}', 0);
      `);
      dbManager.db = clearAdapter;
      dbManager.isInitialized = true;
      await dbManager.clearAllData();
      assert.equal((clearRaw.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c, 0, "clearAllData wipes transactions");
      assert.equal((clearRaw.prepare("SELECT COUNT(*) AS c FROM sync_log").get() as any).c, 0, "clearAllData wipes sync_log outbox");
      // Failure mid-wipe rolls back (drop a table the wipe deletes from)
      clearRaw.exec(`
        INSERT INTO transactions (id, amount, type, description, date) VALUES ('t_keep', 10, 'expense', 'x', '2026-01-01T00:00:00.000Z');
        DROP TABLE pending_proposals;
      `);
      await assert.rejects(() => dbManager.clearAllData());
      assert.equal(
        (clearRaw.prepare("SELECT COUNT(*) AS c FROM transactions WHERE id='t_keep'").get() as any).c,
        1,
        "clearAllData rolls back on failure — no half-wiped state",
      );
      dbManager.db = adapter;
      clearRaw.close();

      // 4) Interrupted-reset recovery + atomic resetDatabase rollback on error
      const atomicRaw = new DatabaseSync(":memory:");
      const atomicAdapter = wrapNodeSqlite(atomicRaw);
      await runDatabaseMigrations(atomicAdapter);
      atomicRaw.exec("INSERT INTO categories (id, name, type) VALUES ('cat_keep', 'KeepMe', 'expense');");

      // Inject failure mid-reset (when inserting default settings) -> must ROLLBACK and preserve cat_keep!
      const failingAdapter: SqliteLikeDatabase = {
        ...atomicAdapter,
        async runAsync(sql: string, ...params: any[]) {
          if (sql.includes("INSERT INTO settings")) {
            throw new Error("INJECTED_RESET_CRASH");
          }
          return atomicAdapter.runAsync(sql, ...params);
        },
      };
      dbManager.db = failingAdapter;
      await assert.rejects(() => dbManager.resetDatabase(), /INJECTED_RESET_CRASH/);
      const survived = atomicRaw.prepare("SELECT id FROM categories WHERE id = 'cat_keep'").get() as any;
      assert.equal(survived?.id, "cat_keep", "Atomic resetDatabase must roll back cleanly on mid-reset failure");

      // Restore adapter for B7
      dbManager.db = adapter;
    }

    // ── B7. Sign-out wipe clears guest leftovers, analysis cache, OCR owner cache, and SMS remnants ──
    {
      await AsyncStorage.setItem(LEGACY_GUEST_DATA_PENDING_KEY, "true");
      await AsyncStorage.setItem("@financy_ai_analysis_cache_v3", JSON.stringify({ stale: true }));
      await AsyncStorage.setItem("@financy_ai_analysis_prefs_v1", JSON.stringify({ includeSecretVaults: true }));
      await AsyncStorage.setItem(
        "@financy_owner_status_v1",
        JSON.stringify({ uid: "owner_uid", isOwner: true, verifiedAt: Date.now() }),
      );
      await AsyncStorage.setItem(
        "@financy_ocr_daily_usage_v1",
        JSON.stringify({ date: "2026-12-27", count: 3, uid: "owner_uid", updatedAt: Date.now() }),
      );
      await AsyncStorage.setItem("sms_tx_notif_12345", JSON.stringify({ amount: 500, merchant: "Secret" }));
      await AsyncStorage.setItem("@financy_sms_detector_config_v1", JSON.stringify({ bankSenders: ["CUSTOM"] }));
      await AsyncStorage.setItem("sms_detection_enabled", "true");
      await AsyncStorage.setItem("financy_categories_seeded_v1_userA", "true");
      const b7SurvivingKeys = [
        "@financy_smart_nudge_settings_v1",
        "@financy_smart_nudge_state_v1",
        "@financy_pending_nudge_meta_v1",
        "budgetAlertNotificationsSentByDay",
        "@financy_history_learning_backfill_v1",
        "@financy_widget_seeded_amounts_v1",
        "@financy_ai_chat_model_v1",
        "@financy_ai_tts_reply_cache_v1",
        "@financy_ai_voice_sample_cache_v1",
        "@financy_gemini_daily_usage",
      ];
      for (const key of b7SurvivingKeys) {
        await AsyncStorage.setItem(key, JSON.stringify({ stale: true }));
      }

      // Mock Firebase auth getAuth() to avoid network call in node test
      const origGetAuth = (authService as any).getAuth;
      (authService as any).getAuth = () => ({ currentUser: null });
      try {
        await authService.signOut();
      } finally {
        (authService as any).getAuth = origGetAuth;
      }

      // Verify ALL leftovers are gone
      assert.equal(await AsyncStorage.getItem(LEGACY_GUEST_DATA_PENDING_KEY), null, "Legacy guest pending flag cleared");
      assert.equal(await AsyncStorage.getItem("@financy_ai_analysis_cache_v3"), null, "Analysis cache cleared");
      assert.equal(await AsyncStorage.getItem("@financy_ai_analysis_prefs_v1"), null, "Analysis prefs cleared");
      assert.equal(await AsyncStorage.getItem("@financy_owner_status_v1"), null, "OCR owner cache cleared");
      assert.equal(await AsyncStorage.getItem("@financy_ocr_daily_usage_v1"), null, "OCR daily usage cleared");
      assert.equal(getCachedOcrQuotaSync(), null, "In-memory OCR quota cache cleared");
      assert.equal(await AsyncStorage.getItem("sms_tx_notif_12345"), null, "Dynamic sms_tx_* remnant cleared");
      assert.equal(await AsyncStorage.getItem("@financy_sms_detector_config_v1"), null, "SMS config cleared");
      assert.equal(await AsyncStorage.getItem("sms_detection_enabled"), null, "SMS enabled flag cleared");
      assert.equal(await AsyncStorage.getItem("financy_categories_seeded_v1_userA"), null, "User seeded flag cleared");
      for (const key of b7SurvivingKeys) {
        assert.equal(await AsyncStorage.getItem(key), null, `B7 surviving key cleared: ${key}`);
      }

      const remainingTxs = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
      assert.equal(remainingTxs, 0, "SQLite transactions wiped on sign-out");

      // B7: switching from guest to any registered account (sign-in or sign-up)
      // always wipes local guest data cleanly so guest data never leaks or uploads.
      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date) VALUES ('t_guest', 10, 'expense', 'guest spend', '2026-01-01T00:00:00.000Z');",
      );
      await AsyncStorage.setItem(AUTH_LAST_USER_KEY, "guest");
      await AsyncStorage.setItem(LEGACY_GUEST_DATA_PENDING_KEY, "true");
      await (authService as any).saveSession({
        uid: "user_signin",
        email: "a@example.com",
        displayName: "A",
        emailVerified: true,
        isGuest: false,
      });
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions WHERE id='t_guest'").get() as any).c,
        0,
        "Sign-in from guest must wipe local guest data",
      );
      assert.equal(
        await dbManager.getLocalOwnerUid(),
        "user_signin",
        "SQLite app_meta.owner_uid must be stamped with active user",
      );

      rawDb.exec(
        "INSERT INTO transactions (id, amount, type, description, date) VALUES ('t_guest2', 10, 'expense', 'guest spend', '2026-01-01T00:00:00.000Z');",
      );
      await AsyncStorage.setItem(AUTH_LAST_USER_KEY, "guest");
      await (authService as any).saveSession({
        uid: "user_signup",
        email: "b@example.com",
        displayName: "B",
        emailVerified: true,
        isGuest: false,
      });
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions WHERE id='t_guest2'").get() as any).c,
        0,
        "Sign-up from guest must also wipe local guest data cleanly under honest wipe policy",
      );
      assert.equal(
        await dbManager.getLocalOwnerUid(),
        "user_signup",
        "SQLite app_meta.owner_uid updated to new user",
      );
    }

    console.log("PASS: Group B money correctness regression tests (B1, B2, B3, B5, B6, B7) passed");
  } finally {
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    rawDb.close();
  }
}

if (require.main === module) {
  runGroupBMoneyTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

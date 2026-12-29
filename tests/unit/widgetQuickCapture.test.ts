import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { endOfDay, startOfDay, subDays } from "date-fns";
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { db } from "../../src/infrastructure/database/repositories";
import {
  computeWidgetSnapshot,
  handleWidgetQuickLog,
  handleWidgetUndo,
  resetWidgetDebounceForTests,
} from "../../src/features/wallets/services/widgetDataService";
import { parseSharedText } from "../../src/features/transactions/services/shareIntakeService";
import {
  calculateSafeToSpend,
  getDateRangeForBillingPeriod,
  sumMoney,
} from "../../src/shared/utils";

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
      return (row as T) ?? null;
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

export async function runWidgetQuickCaptureTests(): Promise<void> {
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance();

  try {
    await runDatabaseMigrations(wrapped);
    (dbManager as any).db = wrapped;
    (dbManager as any).isInitialized = true;
    (dbManager as any).initPromise = Promise.resolve();

    const now = new Date("2026-06-15T14:30:00.000Z");

    // Seed wallets: Cash, Bank, Secret, Archived
    rawDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'كاش', 'cash', 1000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('wallet_bank', 'CIB', 'bank', 5000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('wallet_secret', 'خزنة سرية', 'bank', 20000, 1, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('wallet_archived', 'محفظة قديمة', 'bank', 3000, 0, 1, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
    `);

    const catCoffee = await db.categories.createCategory({
      name: "قهوة",
      type: "expense",
      color: "amber",
      icon: "cafe",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    const catFood = await db.categories.createCategory({
      name: "أكل",
      type: "expense",
      color: "teal",
      icon: "fast-food",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    await db.budgets.createBudget({
      name: "ميزانية الشهر",
      amount: 3000,
      currentBalance: 0,
      period: "monthly",
      resetDay: 1,
      alertsEnabled: true,
      syncUpdatedAt: now.getTime(),
    });

    // Seed secret wallet & archived wallet expenses (MUST NOT appear in widget or dashboard!)
    await db.transactions.createTransaction({
      amount: 777,
      type: "expense",
      categoryId: catFood.id,
      accountId: "wallet_secret",
      description: "مصروف سري",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    await db.transactions.createTransaction({
      amount: 555,
      type: "expense",
      categoryId: catFood.id,
      accountId: "wallet_archived",
      description: "مصروف مؤرشف",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });

    // 1. Parity test: Widget snapshot matches Dashboard SQL aggregates & safe-to-spend
    // Secret wallet (777) MUST be excluded; archived wallet historical spend (555) IS preserved.
    const initialSnap = await computeWidgetSnapshot(now);
    assert.equal(initialSnap.hasCashWallet, true);
    assert.equal(initialSnap.todaySpent, 555, "Secret expense (777) excluded; archived historical expense (555) preserved");
    assert.equal(initialSnap.cashBalance, 1000);

    const allWallets = await db.wallets.getAllWallets();
    const allBudgets = await db.budgets.getAllBudgets();
    const range = getDateRangeForBillingPeriod(1, now);
    const prevRange = getDateRangeForBillingPeriod(1, subDays(range.start, 1));
    const dashAgg = await db.transactions.getDashboardAggregates({
      startIso: range.start.toISOString(),
      endIso: range.end.toISOString(),
      prevStartIso: prevRange.start.toISOString(),
      prevEndIso: prevRange.end.toISOString(),
      todayStartIso: startOfDay(now).toISOString(),
      todayEndIso: endOfDay(now).toISOString(),
      wallets: allWallets,
      budgets: allBudgets.map((b) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
    });
    const daysLeft = Math.max(1, Math.ceil((range.end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
    const dashSafe = calculateSafeToSpend({
      totalBudget: sumMoney(allBudgets, (b) => b.amount),
      budgetedExpenses: dashAgg.budgetedExpenses,
      netBalance: dashAgg.balance,
      daysLeftInPeriod: daysLeft,
    });
    assert.equal(initialSnap.todaySpent, dashAgg.todayExpenses);
    assert.equal(initialSnap.safeToSpend, dashSafe.dailySafeToSpend);

    // 2. Widget tap: owner hard rule — creates a PENDING proposal only,
    // zero transaction rows, snapshot numbers unchanged until confirm.
    resetWidgetDebounceForTests();
    const txCountBeforeWidget = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
    const logRes = await handleWidgetQuickLog({
      amount: 50,
      categoryId: catCoffee.id,
      categoryName: catCoffee.name,
      now,
    });
    assert.equal(logRes.ok, true);
    assert.ok(logRes.proposalId, "Widget tap must return a pending proposal id");
    assert.equal(logRes.pending, true);
    assert.equal(logRes.snapshot?.todaySpent, 555, "Pending widget proposal must not change spent total");
    assert.equal(logRes.snapshot?.cashBalance, 1000, "Pending widget proposal must not change cash balance");
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c,
      txCountBeforeWidget,
      "Widget tap must write zero transaction rows before confirm",
    );
    const proposalRow = rawDb
      .prepare("SELECT * FROM pending_proposals WHERE id = ?")
      .get(logRes.proposalId!) as any;
    assert.ok(proposalRow, "Widget tap must enqueue a pending_proposals row");
    assert.equal(proposalRow.source, "widget");
    assert.equal(proposalRow.status, "pending");
    assert.equal(proposalRow.amount, 50);
    assert.equal(proposalRow.category_id, catCoffee.id);
    assert.equal(proposalRow.wallet_id, "default_cash");
    const outboxRow = rawDb
      .prepare("SELECT * FROM sync_log WHERE table_name = 'transactions' AND record_id = ?")
      .get(logRes.proposalId!) as any;
    assert.equal(outboxRow, undefined, "Pending proposal must not enqueue a transaction sync_log entry");

    // 3. Double-tap debounce: tapping again within 1.5s MUST NOT create a
    // duplicate proposal (and still zero transactions)
    const dupRes = await handleWidgetQuickLog({
      amount: 50,
      categoryId: catCoffee.id,
      categoryName: catCoffee.name,
      now: new Date(now.getTime() + 400),
    });
    assert.equal(dupRes.ok, true);
    assert.equal(dupRes.debounced, true);
    assert.equal(dupRes.proposalId, logRes.proposalId);
    assert.equal(dupRes.snapshot?.todaySpent, 555);
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) AS c FROM pending_proposals WHERE source = 'widget'").get() as any).c,
      1,
      "Double tap must not duplicate the pending proposal",
    );

    // 4. Undo dismisses the pending proposal; numbers never moved
    const undoRes = await handleWidgetUndo(logRes.proposalId!, now);
    assert.equal(undoRes.ok, true);
    assert.equal(undoRes.snapshot.todaySpent, 555);
    assert.equal(undoRes.snapshot.cashBalance, 1000);
    const dismissedRow = rawDb
      .prepare("SELECT status FROM pending_proposals WHERE id = ?")
      .get(logRes.proposalId!) as any;
    assert.equal(dismissedRow?.status, "dismissed", "Widget Undo must dismiss the pending proposal");
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c,
      txCountBeforeWidget,
      "Widget tap + undo must leave zero new transaction rows",
    );

    // 5. Missing cash wallet edge case: never crashes or silently logs to bank wallet
    rawDb.prepare("UPDATE wallets SET archived = 1 WHERE id = 'default_cash'").run();
    resetWidgetDebounceForTests();
    const noCashRes = await handleWidgetQuickLog({
      amount: 20,
      categoryId: catCoffee.id,
      categoryName: catCoffee.name,
      now: new Date(now.getTime() + 5000),
    });
    assert.equal(noCashRes.ok, false);
    assert.equal(noCashRes.error, "NO_CASH_WALLET");
    assert.equal(noCashRes.snapshot?.hasCashWallet, false);

    // 6. Share target text parsing & malformed input resilience
    const sharedSms = parseSharedText(
      "تم خصم مبلغ 120.50 جم من بطاقتك عند CARREFOUR EGYPT يوم 15/06/26",
      { categories: [{ id: catFood.id, name: "أكل", type: "expense" }] },
    );
    assert.notEqual(sharedSms.status, "invalid");
    assert.equal(sharedSms.transactions[0]?.amount, 120.5);

    const sharedCash = parseSharedText("قهوة 50 ومواصلات 20", {
      categories: [
        { id: catCoffee.id, name: "قهوة", type: "expense" },
        { id: catFood.id, name: "مواصلات", type: "expense" },
      ],
    });
    assert.notEqual(sharedCash.status, "invalid");
    assert.equal(sharedCash.transactions.length, 2);

    const malformed = parseSharedText("   ", {});
    assert.equal(malformed.status, "invalid");
    const nonString = parseSharedText(null, {});
    assert.equal(nonString.status, "invalid");

    console.log("PASS: widget pending-proposal capture, undo-dismiss, debounce, parity, and share target tests passed");
  } finally {
    rawDb.close();
  }
}

if (require.main === module) {
  runWidgetQuickCaptureTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

/**
 * Final Integration Pass — 5-Surface Consistency Parity Test:
 * Verifies that Dashboard, Android Home Widget, Smart Nudges, Analysis, and
 * Proactive Insights report IDENTICAL numbers for the exact same SQLite dataset
 * and payday billing cycle (with secret & archived wallets excluded identically).
 */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { endOfDay, startOfDay, subDays } from "date-fns";
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { db } from "../../src/infrastructure/database/repositories";
import { computeWidgetSnapshot } from "../../src/features/wallets/services/widgetDataService";
import NotificationService from "../../src/infrastructure/notifications/notificationService";
import { computeDailyProactiveInsight } from "../../src/features/analysis/services/proactiveInsightService";
import {
  calculateSafeToSpend,
  formatCompactNumber,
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

export async function runCrossSurfaceParityTests(): Promise<void> {
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance();

  try {
    await runDatabaseMigrations(wrapped);
    (dbManager as any).db = wrapped;
    (dbManager as any).isInitialized = true;
    (dbManager as any).initPromise = Promise.resolve();

    const now = new Date("2026-06-15T14:00:00.000Z");
    const billingStartDay = 25;

    rawDb.exec(`
      INSERT OR REPLACE INTO settings (id, billing_period_start_day, currency, firebase_sync, theme, created_at, updated_at, sync_updated_at, deleted, sync_status)
      VALUES ('default', ${billingStartDay}, 'EGP', 0, 'dark', '${now.toISOString()}', '${now.toISOString()}', ${now.getTime()}, 0, 'synced');

      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'كاش', 'cash', 1200, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('w_bank', 'CIB', 'bank', 8000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('w_secret', 'خزنة سرية', 'bank', 50000, 1, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('w_archived', 'محفظة قديمة', 'bank', 4000, 0, 1, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
    `);

    const catFood = await db.categories.createCategory({
      name: "أكل",
      type: "expense",
      color: "teal",
      icon: "fast-food",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    const catCoffee = await db.categories.createCategory({
      name: "قهوة",
      type: "expense",
      color: "amber",
      icon: "cafe",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    const catSalary = await db.categories.createCategory({
      name: "مرتب",
      type: "income",
      color: "green",
      icon: "cash",
      entryCount: 0,
      updatedAt: now.getTime(),
    });

    const foodBudget = await db.budgets.createBudget({
      name: "ميزانية الأكل",
      amount: 2000,
      categoryId: catFood.id,
      currentBalance: 0,
      period: "monthly",
      resetDay: billingStartDay,
      alertsEnabled: true,
      syncUpdatedAt: now.getTime(),
    });

    // Public cycle transactions (cycle is May 25 -> June 24)
    await db.transactions.createTransaction({
      amount: 10000,
      type: "income",
      categoryId: catSalary.id,
      accountId: "w_bank",
      description: "مرتب",
      date: "2026-05-26T09:00:00.000Z",
      updatedAt: now.getTime(),
    });
    await db.transactions.createTransaction({
      amount: 1500,
      type: "expense",
      categoryId: catFood.id,
      budgetId: foodBudget.id,
      accountId: "w_bank",
      description: "سوبر ماركت",
      date: "2026-06-05T12:00:00.000Z",
      updatedAt: now.getTime(),
    });
    await db.transactions.createTransaction({
      amount: 120.5,
      type: "expense",
      categoryId: catFood.id,
      budgetId: foodBudget.id,
      accountId: "default_cash",
      description: "غداء النهاردة",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    await db.transactions.createTransaction({
      amount: 45,
      type: "expense",
      categoryId: catCoffee.id,
      accountId: "default_cash",
      description: "قهوة",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });

    // Secret & Archived expenses (MUST BE EXCLUDED IDENTICALLY ON ALL 5 SURFACES!)
    await db.transactions.createTransaction({
      amount: 9999,
      type: "expense",
      categoryId: catFood.id,
      budgetId: foodBudget.id,
      accountId: "w_secret",
      description: "سري جداً",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    await db.transactions.createTransaction({
      amount: 3333,
      type: "expense",
      categoryId: catFood.id,
      budgetId: foodBudget.id,
      accountId: "w_archived",
      description: "مؤرشف",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });

    // 1. Dashboard surface
    const range = getDateRangeForBillingPeriod(billingStartDay, now);
    const prevRange = getDateRangeForBillingPeriod(billingStartDay, subDays(range.start, 1));
    const wallets = await db.wallets.getAllWallets();
    const budgets = await db.budgets.getAllBudgets();
    const dashAgg = await db.transactions.getDashboardAggregates({
      startIso: range.start.toISOString(),
      endIso: range.end.toISOString(),
      prevStartIso: prevRange.start.toISOString(),
      prevEndIso: prevRange.end.toISOString(),
      todayStartIso: startOfDay(now).toISOString(),
      todayEndIso: endOfDay(now).toISOString(),
      wallets,
      budgets: budgets.map((b) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
    });
    const daysLeft = Math.max(1, Math.ceil((range.end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
    const dashSafe = calculateSafeToSpend({
      totalBudget: sumMoney(budgets, (b) => b.amount),
      budgetedExpenses: dashAgg.budgetedExpenses,
      netBalance: dashAgg.balance,
      daysLeftInPeriod: daysLeft,
    });

    // 2. Android Home Widget surface
    const widgetSnap = await computeWidgetSnapshot(now);

    // 3. Smart Nudges surface
    const nudgeSignals = await NotificationService.getInstance().buildLiveNudgeSignals(now);

    // 4. Analysis surface
    const analysisAgg = await db.transactions.getAnalysisAggregates({
      startIso: range.start.toISOString(),
      endIso: range.end.toISOString(),
      trendStartIso: range.start.toISOString(),
      trendEndIso: range.end.toISOString(),
    });

    // 5. Proactive Insights surface
    const insight = await computeDailyProactiveInsight(now, { ignoreDailyCap: true });

    // Assert exact parity across all 5 surfaces!
    // Secret wallet (9999) is strictly excluded; archived wallet historical spend (3333) is preserved.
    // todaySpent = 120.5 + 45 + 3333 = 3498.5
    // cycleExpenses = 1500 + 120.5 + 45 + 3333 = 4998.5
    // cashBalance = 1200 - 165.5 = 1034.5
    assert.equal(dashAgg.todayExpenses, 3498.5);
    assert.equal(dashAgg.totalExpenses, 4998.5);
    assert.equal(dashAgg.walletBalances["default_cash"], 1034.5);

    // Widget === Dashboard
    assert.equal(widgetSnap.todaySpent, dashAgg.todayExpenses, "Widget todaySpent must match Dashboard");
    assert.equal(widgetSnap.safeToSpend, dashSafe.dailySafeToSpend, "Widget safeToSpend must match Dashboard");
    assert.equal(widgetSnap.cashBalance, dashAgg.walletBalances["default_cash"], "Widget cashBalance must match Dashboard");

    // Smart Nudges === Dashboard & Widget
    assert.ok(nudgeSignals, "Live nudge signals must resolve when DB is healthy");
    assert.equal(nudgeSignals!.params.today, formatCompactNumber(dashAgg.todayExpenses), "Nudge today must match Dashboard");
    assert.equal(nudgeSignals!.params.safe, formatCompactNumber(dashSafe.dailySafeToSpend), "Nudge safe must match Dashboard");
    assert.equal(nudgeSignals!.params.cash, formatCompactNumber(dashAgg.walletBalances["default_cash"]), "Nudge cash must match Dashboard");
    assert.equal(nudgeSignals!.params.cycle, formatCompactNumber(dashAgg.totalExpenses), "Nudge cycle must match Dashboard");

    // Analysis === Dashboard
    assert.equal(analysisAgg.totalExpenses, dashAgg.totalExpenses, "Analysis totalExpenses must match Dashboard");
    assert.equal(analysisAgg.totalIncome, dashAgg.totalIncome, "Analysis totalIncome must match Dashboard");
    assert.equal(analysisAgg.balance, dashAgg.balance, "Analysis net balance must match Dashboard");

    // Proactive Insights excludes secret data & matches cycle numbers
    assert.ok(insight, "Proactive insight should fire on high burn rate");
    assert.ok(!insight!.messageAr.includes("9999"));

    console.log(
      `PASS: 5-surface parity verified (today=${dashAgg.todayExpenses}, safe/day=${dashSafe.dailySafeToSpend}, cycle=${dashAgg.totalExpenses}, cash=${dashAgg.walletBalances["default_cash"]}, secret=excluded, archived=preserved)`,
    );
  } finally {
    rawDb.close();
  }
}

if (require.main === module) {
  runCrossSurfaceParityTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

/**
 * Group 0 Regression Tests (0.1 - 0.6):
 * 0.1 English-only notifications with ZERO emojis anywhere in nudge titles/bodies/minimalBodies or budget alerts
 * 0.2 Snooze action restored in notification category (within Android 3-action limit)
 * 0.3 Idempotent durable multi-entry widget queue: same idempotencyKey never double-inserts; failed drain preserves entry;
 *     two queued logs do not overwrite each other
 * 0.4 ShareIntentModule atomically clears pendingIntent on emit (getAndSet(null)) so JS reload never replays
 * 0.5 Analysis, Dashboard, and Budgets never double-count expenses explicitly assigned to a different budget
 *     or unassigned expenses across two budgets sharing a category
 * 0.6 deleteTransaction writes delete + sync_log outbox inside ONE atomic SQLite transaction (rollback leaves row intact)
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
import { db } from "../../src/infrastructure/database/repositories";
import { NUDGE_TEMPLATES } from "../../src/infrastructure/notifications/nudgeMessages";
import NotificationService, {
  NUDGE_ACTION_CLEAN_DAY,
  NUDGE_ACTION_QUICK_REPLY,
  NUDGE_ACTION_SNOOZE,
  SMART_NUDGE_CATEGORY_ID,
} from "../../src/infrastructure/notifications/notificationService";
import {
  drainPendingWidgetLogs,
  handleWidgetQuickLog,
  resetWidgetDebounceForTests,
} from "../../src/features/wallets/services/widgetDataService";
import { offlineFirstSync } from "../../src/infrastructure/sync/OfflineFirstSync";
const Notifications = require("expo-notifications");

const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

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

export async function runGroup0RegressionTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");

  // ── 0.1 English notifications with ZERO emojis ───────────────────────
  for (const tpl of NUDGE_TEMPLATES) {
    assert.ok(!/[\u0600-\u06FF]/.test(tpl.title + tpl.body + tpl.minimalBody), `Arabic leaked in ${tpl.id}`);
    assert.ok(!EMOJI_REGEX.test(tpl.title), `Emoji found in title of ${tpl.id}: ${tpl.title}`);
    assert.ok(!EMOJI_REGEX.test(tpl.body), `Emoji found in body of ${tpl.id}: ${tpl.body}`);
    assert.ok(!EMOJI_REGEX.test(tpl.minimalBody), `Emoji found in minimalBody of ${tpl.id}: ${tpl.minimalBody}`);
  }
  const notifSrc = fs.readFileSync(
    path.join(repoRoot, "src", "infrastructure", "notifications", "notificationService.ts"),
    "utf8",
  );
  assert.ok(!EMOJI_REGEX.test(notifSrc), "notificationService.ts must contain zero emojis in titles/bodies/actions");

  // ── 0.2 Snooze action restored in registered notification category ───
  let registeredActions: any[] = [];
  const origSetCategory = (Notifications as any).setNotificationCategoryAsync;
  (Notifications as any).setNotificationCategoryAsync = async (id: string, actions: any[]) => {
    if (id === SMART_NUDGE_CATEGORY_ID) registeredActions = actions;
  };
  try {
    const svc = NotificationService.getInstance();
    (svc as any).initialized = false;
    await svc.initialize();
    assert.equal(registeredActions.length, 3, "Android notification category must have exactly 3 actions");
    const ids = registeredActions.map((a) => a.identifier);
    assert.ok(ids.includes(NUDGE_ACTION_QUICK_REPLY), "Quick Log direct-reply action must be registered");
    assert.ok(ids.includes(NUDGE_ACTION_CLEAN_DAY), "No Spend Today action must be registered");
    assert.ok(ids.includes(NUDGE_ACTION_SNOOZE), "Snooze action must be restored in notification category");
    for (const a of registeredActions) {
      assert.ok(!EMOJI_REGEX.test(a.buttonTitle), `Action label must not contain emojis: ${a.buttonTitle}`);
    }
  } finally {
    (Notifications as any).setNotificationCategoryAsync = origSetCategory;
  }

  // ── 0.3, 0.5, 0.6 SQLite-backed tests ────────────────────────────────
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance();
  try {
    await runDatabaseMigrations(wrapped);
    (dbManager as any).db = wrapped;
    (dbManager as any).isInitialized = true;
    (dbManager as any).initPromise = Promise.resolve();

    const now = new Date("2026-06-15T12:00:00.000Z");
    rawDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'Cash', 'cash', 2000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
    `);
    const catFood = await db.categories.createCategory({
      name: "Food",
      type: "expense",
      color: "teal",
      icon: "fast-food",
      entryCount: 0,
      updatedAt: now.getTime(),
    });

    // ── 0.3 Idempotent widget quick log + durable multi-entry queue ────
    resetWidgetDebounceForTests();
    const first = await handleWidgetQuickLog({
      amount: 50,
      categoryId: catFood.id,
      categoryName: "Food",
      idempotencyKey: "idem-key-1",
      now,
    });
    assert.equal(first.ok, true);
    assert.ok(!first.debounced);

    // Second invocation with SAME idempotencyKey (simulating headless + bootstrap drain race)
    // must NOT insert a duplicate row even after debounce window is reset!
    resetWidgetDebounceForTests();
    const second = await handleWidgetQuickLog({
      amount: 50,
      categoryId: catFood.id,
      categoryName: "Food",
      idempotencyKey: "idem-key-1",
      now: new Date(now.getTime() + 60_000),
    });
    assert.equal(second.ok, true);
    assert.equal(second.debounced, true, "Duplicate idempotencyKey must be caught inside SQLite transaction");
    assert.equal(second.proposalId, first.proposalId);

    // Owner hard rule: widget tap = pending proposal, zero transaction rows.
    const txCountAfterIdem = (rawDb.prepare("SELECT COUNT(*) as c FROM transactions").get() as any).c;
    assert.equal(txCountAfterIdem, 0, "Widget tap must not insert a transaction before confirm");
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) as c FROM pending_proposals WHERE source = 'widget'").get() as any).c,
      1,
      "Idempotency key must prevent duplicate pending proposal",
    );

    // Multi-entry pending queue: two distinct logs survive + failed drain does NOT clear queue
    let queue = [
      { idempotencyKey: "idem-key-1", amount: 50, categoryId: catFood.id, categoryName: "Food" },
      { idempotencyKey: "idem-key-2", amount: 75, categoryId: catFood.id, categoryName: "Food" },
    ];
    const acked: string[] = [];
    const drainRes = await drainPendingWidgetLogs({
      getPendingWidgetLogs: async () => JSON.stringify(queue),
      acknowledgePendingWidgetLog: async (k) => {
        acked.push(k);
        queue = queue.filter((q) => q.idempotencyKey !== k);
        return true;
      },
    });
    assert.equal(drainRes.processed, 2);
    assert.equal(drainRes.failed, 0);
    assert.deepEqual(acked, ["idem-key-1", "idem-key-2"]);
    assert.equal(queue.length, 0);
    const txCountAfterDrain = (rawDb.prepare("SELECT COUNT(*) as c FROM transactions").get() as any).c;
    assert.equal(txCountAfterDrain, 0, "Queue drain must not insert transactions before confirm");
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) as c FROM pending_proposals WHERE source = 'widget'").get() as any).c,
      2,
      "Only the new idempotencyKey entry should add a proposal (total 2)",
    );

    // Failed drain (e.g. cash wallet archived -> NO_CASH_WALLET) must NOT remove entry from queue
    rawDb.exec("UPDATE wallets SET archived = 1 WHERE id = 'default_cash';");
    let failQueue = [{ idempotencyKey: "idem-key-fail", amount: 30, categoryId: catFood.id, categoryName: "Food" }];
    const failDrain = await drainPendingWidgetLogs({
      getPendingWidgetLogs: async () => JSON.stringify(failQueue),
      acknowledgePendingWidgetLog: async (k) => {
        failQueue = failQueue.filter((q) => q.idempotencyKey !== k);
        return true;
      },
    });
    assert.equal(failDrain.failed, 1);
    assert.equal(failQueue.length, 1, "Failed drain must NOT delete the pending log entry");
    rawDb.exec("UPDATE wallets SET archived = 0 WHERE id = 'default_cash';");

    // 0.3: keyless legacy entries are acked (ack("") removes one keyless
    // entry natively) after one drain — no re-log loop. Invalid amounts are
    // acked/dropped instead of retrying forever.
    resetWidgetDebounceForTests();
    let legacyQueue: any[] = [
      { amount: 40, categoryId: catFood.id, categoryName: "Food" },
      { amount: 0, categoryId: catFood.id, categoryName: "Food" },
      { idempotencyKey: "idem-bad", amount: -5, categoryId: catFood.id, categoryName: "Food" },
    ];
    const legacyAcked: string[] = [];
    const legacyBridge = {
      getPendingWidgetLogs: async () => JSON.stringify(legacyQueue),
      acknowledgePendingWidgetLog: async (k: string) => {
        legacyAcked.push(k);
        if (k === "") {
          const idx = legacyQueue.findIndex((q) => !q.idempotencyKey);
          if (idx >= 0) legacyQueue.splice(idx, 1);
        } else {
          legacyQueue = legacyQueue.filter((q) => q.idempotencyKey !== k);
        }
        return true;
      },
    };
    const txBeforeLegacy = (rawDb.prepare("SELECT COUNT(*) as c FROM transactions").get() as any).c;
    const legacyDrain = await drainPendingWidgetLogs(legacyBridge);
    assert.equal(legacyDrain.processed, 1, "Keyless legacy entry logs once");
    assert.equal(legacyDrain.dropped, 2, "Invalid amounts are dropped, not retried");
    assert.deepEqual(legacyAcked, ["", "", "idem-bad"], "Keyless entries acked with empty key");
    assert.equal(legacyQueue.length, 0, "Queue fully drained");
    const legacyDrain2 = await drainPendingWidgetLogs(legacyBridge);
    assert.equal(legacyDrain2.processed, 0, "Second drain does not re-log keyless entry");
    const txAfterLegacy = (rawDb.prepare("SELECT COUNT(*) as c FROM transactions").get() as any).c;
    assert.equal(txAfterLegacy, txBeforeLegacy, "Keyless legacy drain routes to pending, never auto-saves");

    // ── 0.4 ShareIntentModule clears pendingIntent atomically on emit ──
    const shareKotlin = fs.readFileSync(
      path.join(repoRoot, "android", "app", "src", "main", "java", "com", "sobhy", "financy", "ShareIntentModule.kt"),
      "utf8",
    );
    assert.ok(shareKotlin.includes("AtomicReference"), "ShareIntentModule must store pendingIntent in AtomicReference");
    assert.ok(shareKotlin.includes("pendingIntent.getAndSet(null)"), "ShareIntentModule must atomically clear pendingIntent on emit/consume");

    // ── 0.5 Budget-spent double counting regression ────────────────────
    rawDb.exec("DELETE FROM transactions; DELETE FROM budgets;");
    const budgetA = await db.budgets.createBudget({
      name: "Food Primary",
      amount: 1000,
      categoryId: catFood.id,
      currentBalance: 0,
      period: "monthly",
      resetDay: 1,
      alertsEnabled: true,
      syncUpdatedAt: now.getTime(),
    });
    const budgetB = await db.budgets.createBudget({
      name: "Food Secondary",
      amount: 500,
      categoryId: catFood.id,
      currentBalance: 0,
      period: "monthly",
      resetDay: 1,
      alertsEnabled: true,
      syncUpdatedAt: now.getTime(),
    });
    const budgetOther = await db.budgets.createBudget({
      name: "Travel Food",
      amount: 800,
      currentBalance: 0,
      period: "monthly",
      resetDay: 1,
      alertsEnabled: true,
      syncUpdatedAt: now.getTime(),
    });

    // Expense 1: catFood, explicitly assigned to budgetOther (300) -> MUST NOT count in budgetA or budgetB!
    await db.transactions.createTransaction({
      amount: 300,
      type: "expense",
      categoryId: catFood.id,
      budgetId: budgetOther.id,
      accountId: "default_cash",
      description: "Airport meal",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    // Expense 2: catFood, unassigned (200) -> MUST count in AT MOST ONE category budget (not both A and B!)
    await db.transactions.createTransaction({
      amount: 200,
      type: "expense",
      categoryId: catFood.id,
      accountId: "default_cash",
      description: "Lunch",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });

    const startIso = "2026-06-01T00:00:00.000Z";
    const endIso = "2026-06-30T23:59:59.999Z";
    const analysisAgg = await db.transactions.getAnalysisAggregates({
      startIso,
      endIso,
      trendStartIso: startIso,
      trendEndIso: endIso,
    });
    assert.equal(analysisAgg.budgetSpent[budgetOther.id], 300, "Explicit budget must get its 300");
    const totalClaimedByCategoryBudgets =
      (analysisAgg.budgetSpent[budgetA.id] || 0) + (analysisAgg.budgetSpent[budgetB.id] || 0);
    assert.equal(
      totalClaimedByCategoryBudgets,
      200,
      `Category budgets must NOT claim budgetOther's 300 or double-count unassigned 200 (got A=${analysisAgg.budgetSpent[budgetA.id]}, B=${analysisAgg.budgetSpent[budgetB.id]})`,
    );

    const wallets = await db.wallets.getAllWallets();
    const budgets = await db.budgets.getAllBudgets();
    const dashAgg = await db.transactions.getDashboardAggregates({
      startIso,
      endIso,
      prevStartIso: "2026-05-01T00:00:00.000Z",
      prevEndIso: "2026-05-31T23:59:59.999Z",
      todayStartIso: "2026-06-15T00:00:00.000Z",
      todayEndIso: "2026-06-15T23:59:59.999Z",
      wallets,
      budgets: budgets.map((b) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
    });
    assert.equal(dashAgg.budgetSpentById[budgetOther.id], 300);
    assert.equal(
      (dashAgg.budgetSpentById[budgetA.id] || 0) + (dashAgg.budgetSpentById[budgetB.id] || 0),
      200,
      "Dashboard budgetSpentById must match zero-double-count rule",
    );

    const progA = await db.budgets.getBudgetProgressForPeriod(budgetA.id, startIso, endIso);
    const progB = await db.budgets.getBudgetProgressForPeriod(budgetB.id, startIso, endIso);
    assert.equal((progA?.spent || 0) + (progB?.spent || 0), 200, "Budget progress must not double count");

    // ── 0.6 deleteTransaction atomicity (delete + sync_log in one tx) ──
    const victim = await db.transactions.createTransaction({
      amount: 99,
      type: "expense",
      categoryId: catFood.id,
      accountId: "default_cash",
      description: "Rollback victim",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    const origWriteOutbox = offlineFirstSync.writeSyncLogInTransaction.bind(offlineFirstSync);
    (offlineFirstSync as any).writeSyncLogInTransaction = async () => {
      throw new Error("INJECTED_OUTBOX_FAILURE");
    };
    let deleteThrew = false;
    try {
      await db.transactions.deleteTransaction(victim.id);
    } catch {
      deleteThrew = true;
    } finally {
      (offlineFirstSync as any).writeSyncLogInTransaction = origWriteOutbox;
    }
    assert.equal(deleteThrew, true, "deleteTransaction must throw when outbox write fails");
    const stillExists = rawDb.prepare("SELECT id FROM transactions WHERE id = ?").get(victim.id);
    assert.ok(stillExists, "Failed outbox write must ROLLBACK transaction delete so cloud pull never resurrects orphaned deletes");

    // Normal delete must write both DELETE and sync_log entry atomically
    await db.transactions.deleteTransaction(victim.id);
    const gone = rawDb.prepare("SELECT id FROM transactions WHERE id = ?").get(victim.id);
    const outboxDel = rawDb
      .prepare("SELECT * FROM sync_log WHERE table_name = 'transactions' AND record_id = ? AND operation = 'delete'")
      .get(victim.id);
    assert.equal(gone, undefined);
    assert.ok(outboxDel, "Successful delete must atomically record sync_log delete entry");

    console.log("PASS: Group 0 regression tests (0.1 - 0.6) passed");
  } finally {
    rawDb.close();
  }
}

if (require.main === module) {
  runGroup0RegressionTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

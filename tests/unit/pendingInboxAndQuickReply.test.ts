import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Notifications: any = require("expo-notifications");
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { db } from "../../src/infrastructure/database/repositories";
import {
  buildPendingConfirmPayload,
  enqueueNotificationQuickReplyToPending,
  mapPendingProposalsToVerifyEntries,
} from "../../src/features/transactions/services/pendingCaptureService";
import {
  enqueuePendingProposal,
  listPendingProposals,
  resolvePendingProposal,
} from "../../src/features/transactions/services/learningRulesService";
import { saveSmartNudgeSettings, DEFAULT_SMART_NUDGE_SETTINGS } from "../../src/infrastructure/notifications/nudgeEngine";
import NotificationService, {
  NUDGE_ACTION_QUICK_REPLY,
  SMART_NUDGE_CATEGORY_ID,
} from "../../src/infrastructure/notifications/notificationService";
import {
  processIncomingAppNotification,
  processIncomingSms,
  retrieveSmsTransaction,
} from "../../src/features/sms/services/smsService";
import { formatMoneyInput, parseMoneyInput } from "../../src/shared/utils";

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

export async function runPendingInboxAndQuickReplyTests(): Promise<void> {
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance();
  const prevDb = (dbManager as any).db;
  const prevInit = (dbManager as any).isInitialized;
  const prevPromise = (dbManager as any).initPromise;

  const registeredCategories: Record<string, any[]> = {};
  const scheduledNotifs: any[] = [];
  const origSetCat = Notifications.setNotificationCategoryAsync;
  const origSched = Notifications.scheduleNotificationAsync;

  try {
    await AsyncStorage.clear();
    await runDatabaseMigrations(wrapped);
    (dbManager as any).db = wrapped;
    (dbManager as any).isInitialized = true;
    (dbManager as any).initPromise = Promise.resolve();

    Notifications.setNotificationCategoryAsync = async (id: string, actions: any[]) => {
      registeredCategories[id] = actions;
      return null;
    };
    Notifications.scheduleNotificationAsync = async (req: any) => {
      scheduledNotifs.push(req);
      return req?.identifier || `notif_${scheduledNotifs.length}`;
    };

    const now = new Date("2026-12-29T13:00:00.000Z");
    rawDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('w_cib', 'CIB', 'bank', 5000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
    `);

    const catTransport = await db.categories.createCategory({
      name: "Transport",
      type: "expense",
      color: "blue",
      icon: "car",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    const catFood = await db.categories.createCategory({
      name: "Food",
      type: "expense",
      color: "teal",
      icon: "fast-food",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    const budgetTransport = await db.budgets.createBudget({
      name: "Commute Budget",
      categoryId: catTransport.id,
      amount: 1500,
      currentBalance: 0,
      period: "monthly",
      resetDay: 1,
      alertsEnabled: true,
      syncUpdatedAt: now.getTime(),
    });

    // 1. Smart Nudge category registers direct-reply textInput action (opensAppToForeground: false)
    const notifService = NotificationService.getInstance();
    (notifService as any).initialized = false;
    await notifService.initialize();
    const nudgeActions = registeredCategories[SMART_NUDGE_CATEGORY_ID] || [];
    const quickReplyAction = nudgeActions.find((a) => a.identifier === NUDGE_ACTION_QUICK_REPLY);
    assert.ok(quickReplyAction, "Smart nudge category must expose NUDGE_ACTION_QUICK_REPLY");
    assert.ok(quickReplyAction.textInput?.placeholder, "Quick reply action must configure textInput");
    assert.equal(
      quickReplyAction.options?.opensAppToForeground,
      false,
      "Direct reply must execute in background without opening the app",
    );

    // 2. Arabic direct-reply text ("مواصلات 70") -> enqueued to Pending with auto-filled category, budget & wallet, ZERO direct transactions
    const replyRes = await notifService.handleNudgeResponse(
      NUDGE_ACTION_QUICK_REPLY,
      { nudgeId: "n1", intent: "cash_capture" },
      now,
      "مواصلات 70",
    );
    assert.equal(replyRes.route, null, "Direct reply should stay in background");
    assert.equal(replyRes.pendingAdded, 1, "Direct reply should add 1 pending entry");

    const txCountAfterReply = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
    assert.equal(txCountAfterReply, 0, "Direct reply must NEVER auto-save directly to transactions");

    const pendingAfterReply = await listPendingProposals();
    assert.equal(pendingAfterReply.length, 1);
    assert.equal(pendingAfterReply[0].amount, 70);
    assert.equal(pendingAfterReply[0].source, "notification_reply");
    assert.equal(pendingAfterReply[0].categoryId, catTransport.id, "Auto-fills Transport category");
    assert.equal(pendingAfterReply[0].budgetId, budgetTransport.id, "Auto-fills matching Commute Budget");
    assert.equal(pendingAfterReply[0].walletId, "default_cash", "Auto-fills default Cash wallet");

    // 3. Multi-entry quick reply ("غداء 120 و مواصلات 35") creates 2 pending entries
    const multiRes = await enqueueNotificationQuickReplyToPending("غداء 120 و مواصلات 35", now);
    assert.equal(multiRes.ok, true);
    assert.equal(multiRes.created.length, 2, "Multi-entry text creates 2 pending proposals");

    // 4. Empty / non-numeric reply returns NO_AMOUNT_FOUND without touching DB
    const emptyRes = await enqueueNotificationQuickReplyToPending("just hello", now);
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.reason, "NO_AMOUNT_FOUND");

    // 5. SMS with matching category + budget also routes to Pending with budget pre-filled (no auto-save)
    const smsRes = await processIncomingSms(
      {
        originatingAddress: "CIB",
        body: "Paid 85.00 EGP at UBER on 29/12/26 Ref REF_UBER_85",
        timestamp: now.getTime(),
      },
      {
        categories: [
          { id: catTransport.id, name: "Transport" },
          { id: catFood.id, name: "Food" },
        ],
        wallets: [
          { id: "default_cash", name: "Cash", type: "cash" } as any,
          { id: "w_cib", name: "CIB", type: "bank" } as any,
        ],
        budgets: { [budgetTransport.id]: budgetTransport },
      },
    );
    assert.equal(smsRes?.autoSavedTransactionId, undefined, "SMS must not auto-save");
    assert.ok(smsRes?.proposalId, "SMS must enqueue into Pending");
    const smsPendingRow = rawDb
      .prepare("SELECT * FROM pending_proposals WHERE id = ?")
      .get(smsRes!.proposalId!) as any;
    assert.equal(smsPendingRow?.budget_id, budgetTransport.id, "SMS pending entry pre-fills matching budget");

    // 6. Mapping pending proposals to VoiceVerify preserves category, budget, wallet & proposalId; dismissing removes from Pending
    const allPending = await listPendingProposals();
    assert.equal(allPending.length, 4);
    const verifyEntries = mapPendingProposalsToVerifyEntries(allPending, [budgetTransport]);
    assert.equal(verifyEntries.length, 4);
    const transportVerify = verifyEntries.find((e) => e.amount === 70);
    assert.ok(transportVerify);
    assert.equal(transportVerify.categoryId, catTransport.id);
    assert.equal(transportVerify.budgetId, budgetTransport.id);
    assert.equal(transportVerify.accountId, "default_cash");
    assert.ok(transportVerify.proposalId);

    await resolvePendingProposal(transportVerify.proposalId!, "dismissed");
    const remainingPending = await listPendingProposals();
    assert.equal(remainingPending.length, 3, "Dismissed pending item no longer appears");

    // ── Regression Bug 1 (BLOCKER): ATM withdrawal / transfer confirms as transfer, debits source, credits dest, 0 expenses/budgets ──
    {
      const atmProposal = await enqueuePendingProposal({
        source: "sms",
        parsed: {
          amount: 500,
          type: "transfer",
          description: "ATM Cash Withdrawal",
          accountId: "w_cib",
          toAccountId: "default_cash",
          sender: "CIB",
          reference: "ATM_500_REF",
          date: now,
          confidence: 0.9,
          rawText: "",
        },
        now: now.getTime(),
      });
      const mappedAtm = mapPendingProposalsToVerifyEntries([atmProposal], [budgetTransport]);
      assert.equal(mappedAtm[0].type, "transfer");
      assert.equal(mappedAtm[0].accountId, "w_cib");
      assert.equal(mappedAtm[0].toAccountId, "default_cash");

      const built = buildPendingConfirmPayload({
        entry: { ...mappedAtm[0], date: now },
        resolvedCategoryId: undefined,
        resolvedBudgetId: undefined,
        resolvedDescription: mappedAtm[0].description || "ATM Cash Withdrawal",
        safeDate: now,
        formatAmount: formatMoneyInput,
      });
      assert.equal(built.ok, true, "Bug 1: transfer confirm payload must succeed without a category");
      if (built.ok) {
        assert.equal(built.payload.type, "transfer");
        assert.equal(built.payload.accountId, "w_cib");
        assert.equal(built.payload.toAccountId, "default_cash");
        assert.equal(built.payload.categoryId, undefined);
        assert.equal(built.payload.budgetId, undefined);

        await db.transactions.createTransaction({
          amount: parseMoneyInput(built.payload.amount),
          type: built.payload.type,
          categoryId: built.payload.categoryId,
          budgetId: built.payload.budgetId,
          accountId: built.payload.accountId || "default_cash",
          toAccountId: built.payload.toAccountId,
          description: built.payload.description,
          date: built.payload.date.toISOString(),
          note: built.payload.note,
          updatedAt: now.getTime(),
        });
      }
      await resolvePendingProposal(atmProposal.id, "approved");

      const walletsAfter = await db.wallets.getAllWallets();
      const dash = await db.transactions.getDashboardAggregates({
        startIso: new Date(now.getTime() - 86400000).toISOString(),
        endIso: new Date(now.getTime() + 86400000).toISOString(),
        prevStartIso: new Date(now.getTime() - 172800000).toISOString(),
        prevEndIso: new Date(now.getTime() - 86400000).toISOString(),
        todayStartIso: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
        todayEndIso: new Date(now.getTime() + 86400000).toISOString(),
        wallets: walletsAfter,
        budgets: [{ id: budgetTransport.id, categoryId: budgetTransport.categoryId, deleted: false }],
      });
      assert.equal(dash.walletBalances["w_cib"], 4500, "Bug 1: source wallet debited by 500");
      assert.equal(dash.walletBalances["default_cash"], 1500, "Bug 1: destination cash wallet credited by 500");
      assert.equal(dash.totalExpenses, 0, "Bug 1: transfer must never count in totalExpenses");
      assert.equal(dash.todayExpenses, 0, "Bug 1: transfer must never count in todayExpenses");
      assert.equal(dash.budgetedExpenses, 0, "Bug 1: transfer must never count in budgetedExpenses");
    }

    // ── Regression Bug 2: DB not ready / pending insert failure falls back to manual AddTransaction prefill notification ──
    {
      scheduledNotifs.length = 0;
      const origInit = dbManager.init.bind(dbManager);
      (dbManager as any).isInitialized = false;
      (dbManager as any).init = async () => {
        throw new Error("SIMULATED_DB_NOT_READY");
      };
      try {
        const fallbackRes = await processIncomingSms(
          {
            originatingAddress: "CIB",
            body: "Paid 140.00 EGP at UBER on 29/12/26 Ref REF_DB_DOWN",
            timestamp: now.getTime() + 5000,
          },
          {
            categories: [{ id: catTransport.id, name: "Transport" }],
            wallets: [
              { id: "default_cash", name: "Cash", type: "cash" } as any,
              { id: "w_cib", name: "CIB", type: "bank" } as any,
            ],
            budgets: { [budgetTransport.id]: budgetTransport },
          },
        );
        assert.equal(fallbackRes?.proposalId, undefined, "Bug 2: no proposalId when DB not ready");
        const lastNotif = scheduledNotifs[scheduledNotifs.length - 1];
        assert.equal(
          lastNotif?.content?.data?.type,
          "sms-transaction",
          "Bug 2: must NOT send pending-review notification when DB is not ready",
        );
        assert.equal(lastNotif?.content?.data?.fallbackManualAdd, true, "Bug 2: marks fallbackManualAdd");
        const storedForManual = await retrieveSmsTransaction(lastNotif?.content?.data?.smsNotifId);
        assert.ok(storedForManual, "Bug 2: parsed transaction stored for manual AddTransaction prefill");
        assert.equal(storedForManual?.amount, 140);
      } finally {
        (dbManager as any).init = origInit;
        (dbManager as any).isInitialized = true;
      }

      // Also verify when DB is ready but pending_proposals INSERT fails
      scheduledNotifs.length = 0;
      const rawDb = dbManager.getDatabase();
      const origRunAsync = rawDb.runAsync.bind(rawDb);
      (rawDb as any).runAsync = async (sql: string, ...args: any[]) => {
        if (/INSERT\s+INTO\s+pending_proposals/i.test(sql)) {
          throw new Error("SIMULATED_INSERT_FAILURE");
        }
        return origRunAsync(sql, ...args);
      };
      try {
        const insertFailRes = await processIncomingSms(
          {
            originatingAddress: "CIB",
            body: "Paid 145.00 EGP at UBER on 29/12/26 Ref REF_INSERT_FAIL",
            timestamp: now.getTime() + 9000,
          },
          {
            categories: [{ id: catTransport.id, name: "Transport" }],
            wallets: [
              { id: "default_cash", name: "Cash", type: "cash" } as any,
              { id: "w_cib", name: "CIB", type: "bank" } as any,
            ],
            budgets: { [budgetTransport.id]: budgetTransport },
          },
        );
        assert.equal(insertFailRes?.proposalId, undefined, "Bug 2: no proposalId when pending insert fails");
        const failNotif = scheduledNotifs[scheduledNotifs.length - 1];
        assert.equal(
          failNotif?.content?.data?.type,
          "sms-transaction",
          "Bug 2: falls back to sms-transaction manual prefill when pending insert fails",
        );
        assert.equal(failNotif?.content?.data?.fallbackManualAdd, true);
        const storedFail = await retrieveSmsTransaction(failNotif?.content?.data?.smsNotifId);
        assert.equal(storedFail?.amount, 145);
      } finally {
        (rawDb as any).runAsync = origRunAsync;
      }
    }

    // ── Regression Bug 3: Direct-reply handler uses bounded getRecentTransactions, NEVER getAllTransactions ──
    {
      const origGetAll = db.transactions.getAllTransactions;
      const origGetRecent = db.transactions.getRecentTransactions;
      let recentLimitUsed: number | undefined;
      try {
        (db.transactions as any).getAllTransactions = async () => {
          throw new Error("FULL_TABLE_LOAD_FORBIDDEN");
        };
        (db.transactions as any).getRecentTransactions = async (limit?: number, includeSecret?: boolean) => {
          recentLimitUsed = limit;
          return origGetRecent.call(db.transactions, limit, includeSecret);
        };
        const boundedRes = await enqueueNotificationQuickReplyToPending("مواصلات 45", now);
        assert.equal(boundedRes.ok, true, "Bug 3: direct reply must succeed without getAllTransactions");
        assert.ok(
          typeof recentLimitUsed === "number" && recentLimitUsed > 0 && recentLimitUsed <= 50,
          `Bug 3: expected bounded recent limit <= 50, got ${recentLimitUsed}`,
        );
      } finally {
        (db.transactions as any).getAllTransactions = origGetAll;
        (db.transactions as any).getRecentTransactions = origGetRecent;
      }
    }

    // ── Regression Bug 4: Reply confirmation notification respects lock-screen / hide-balances privacy ──
    {
      // Default lockScreenDetail is "minimal" -> amount & description hidden
      scheduledNotifs.length = 0;
      await saveSmartNudgeSettings({ ...DEFAULT_SMART_NUDGE_SETTINGS, lockScreenDetail: "minimal" });
      await AsyncStorage.setItem("dashboardHideBalances", "false");
      await notifService.handleNudgeResponse(
        NUDGE_ACTION_QUICK_REPLY,
        { nudgeId: "priv_1", intent: "cash_capture" },
        now,
        "مواصلات 73",
      );
      const minimalBody = String(scheduledNotifs[scheduledNotifs.length - 1]?.content?.body || "");
      assert.ok(!minimalBody.includes("73"), `Bug 4: minimal lock-screen must hide amount, got: ${minimalBody}`);
      assert.ok(!minimalBody.includes("مواصلات"), `Bug 4: minimal lock-screen must hide description, got: ${minimalBody}`);

      // Full lock-screen + hideBalances=true -> still hidden
      scheduledNotifs.length = 0;
      await saveSmartNudgeSettings({ ...DEFAULT_SMART_NUDGE_SETTINGS, lockScreenDetail: "full" });
      await AsyncStorage.setItem("dashboardHideBalances", "true");
      await notifService.handleNudgeResponse(
        NUDGE_ACTION_QUICK_REPLY,
        { nudgeId: "priv_2", intent: "cash_capture" },
        now,
        "مواصلات 74",
      );
      const hiddenBalBody = String(scheduledNotifs[scheduledNotifs.length - 1]?.content?.body || "");
      assert.ok(!hiddenBalBody.includes("74"), `Bug 4: hideBalances=true must hide amount, got: ${hiddenBalBody}`);

      // Full lock-screen + hideBalances=false -> shows details
      scheduledNotifs.length = 0;
      await AsyncStorage.setItem("dashboardHideBalances", "false");
      await notifService.handleNudgeResponse(
        NUDGE_ACTION_QUICK_REPLY,
        { nudgeId: "priv_3", intent: "cash_capture" },
        now,
        "مواصلات 75",
      );
      const fullBody = String(scheduledNotifs[scheduledNotifs.length - 1]?.content?.body || "");
      assert.ok(fullBody.includes("75"), `Bug 4: full detail mode should show amount, got: ${fullBody}`);
    }

    // ── Regression Bug 5: Passed categories/budgets options forwarded to finalizeCapturedTransaction without DB re-read ──
    {
      const origGetCats = db.categories.getAllCategories;
      const origGetBudgets = db.budgets.getAllBudgets;
      try {
        (db.categories as any).getAllCategories = async () => {
          throw new Error("UNEXPECTED_CATEGORY_DB_REREAD");
        };
        (db.budgets as any).getAllBudgets = async () => {
          throw new Error("UNEXPECTED_BUDGET_DB_REREAD");
        };

        const opts = {
          categories: [
            { id: catTransport.id, name: "Transport" },
            { id: catFood.id, name: "Food" },
          ],
          wallets: [
            { id: "default_cash", name: "Cash", type: "cash" } as any,
            { id: "w_cib", name: "CIB", type: "bank" } as any,
          ],
          budgets: [budgetTransport],
        };

        const smsFwd = await processIncomingSms(
          {
            originatingAddress: "CIB",
            body: "Paid 92.00 EGP at UBER on 29/12/26 Ref REF_FWD_SMS",
            timestamp: now.getTime() + 10000,
          },
          opts,
        );
        assert.equal(smsFwd?.categoryId, catTransport.id, "Bug 5: SMS finalize uses forwarded categories");
        assert.equal(smsFwd?.budgetId, budgetTransport.id, "Bug 5: SMS finalize uses forwarded budgets");

        const appFwd = await processIncomingAppNotification(
          {
            packageName: "com.egyptianbanks.instapay",
            appLabel: "INSTAPAY",
            title: "InstaPay",
            body: "InstaPay — You have sent 64.00 EGP to UBER via InstaPay",
            timestamp: now.getTime() + 20000,
          },
          opts,
        );
        assert.equal(appFwd?.categoryId, catTransport.id, "Bug 5: App notif finalize uses forwarded categories");
        assert.equal(appFwd?.budgetId, budgetTransport.id, "Bug 5: App notif finalize uses forwarded budgets");
      } finally {
        (db.categories as any).getAllCategories = origGetCats;
        (db.budgets as any).getAllBudgets = origGetBudgets;
      }
    }

    console.log("pendingInboxAndQuickReply tests passed");
  } finally {
    Notifications.setNotificationCategoryAsync = origSetCat;
    Notifications.scheduleNotificationAsync = origSched;
    (dbManager as any).db = prevDb;
    (dbManager as any).isInitialized = prevInit;
    (dbManager as any).initPromise = prevPromise;
    rawDb.close();
  }
}

if (require.main === module) {
  runPendingInboxAndQuickReplyTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

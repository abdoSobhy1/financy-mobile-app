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
  enqueueNotificationQuickReplyToPending,
  mapPendingProposalsToVerifyEntries,
} from "../../src/features/transactions/services/pendingCaptureService";
import {
  listPendingProposals,
  resolvePendingProposal,
} from "../../src/features/transactions/services/learningRulesService";
import NotificationService, {
  NUDGE_ACTION_QUICK_REPLY,
  SMART_NUDGE_CATEGORY_ID,
} from "../../src/infrastructure/notifications/notificationService";
import { processIncomingSms } from "../../src/features/sms/services/smsService";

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

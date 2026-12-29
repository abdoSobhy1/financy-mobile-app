import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Notifications: any = require("expo-notifications");
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { db } from "../../src/infrastructure/database/repositories";
import {
  learnFromUserCorrection,
  listPendingProposals,
  resolvePendingProposal,
  resolveWithLearnedRules,
} from "../../src/features/transactions/services/learningRulesService";
import {
  enqueueNotificationQuickReplyToPending,
  mapPendingProposalsToVerifyEntries,
} from "../../src/features/transactions/services/pendingCaptureService";
import { parseSharedText } from "../../src/features/transactions/services/shareIntakeService";
import { processIncomingSms, setSmsDetectionEnabled } from "../../src/features/sms/services/smsService";
import {
  drainPendingWidgetLogs,
  handleWidgetQuickLog,
  resetWidgetDebounceForTests,
} from "../../src/features/wallets/services/widgetDataService";

/**
 * Owner hard rule: NOTHING auto-saves a transaction ever without explicit
 * user confirm. Every former auto-save path (voice exact-rule instant-save,
 * widget tap + queue drain, SMS/notification high tier, learned-rule
 * routing) plus direct reply and share must create a pending proposal /
 * verify entry and write ZERO transaction rows until confirm.
 */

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

export async function runNoAutoSaveTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance() as any;
  const prevDb = dbManager.db;
  const prevInit = dbManager.isInitialized;
  const prevPromise = dbManager.initPromise;
  const origSchedule = Notifications.scheduleNotificationAsync;
  const scheduledNotifs: any[] = [];

  const txCount = () =>
    (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c as number;
  const pendingCount = (source?: string) =>
    (
      rawDb
        .prepare(
          source
            ? "SELECT COUNT(*) AS c FROM pending_proposals WHERE status = 'pending' AND source = ?"
            : "SELECT COUNT(*) AS c FROM pending_proposals WHERE status = 'pending'",
        )
        .get(...(source ? [source] : [])) as any
    ).c as number;

  try {
    await runDatabaseMigrations(wrapped);
    dbManager.db = wrapped;
    dbManager.isInitialized = true;
    dbManager.initPromise = Promise.resolve();
    Notifications.scheduleNotificationAsync = async (req: any) => {
      scheduledNotifs.push(req);
      return req?.identifier || `notif_${scheduledNotifs.length}`;
    };
    await setSmsDetectionEnabled(true);

    const now = new Date("2026-12-29T14:30:00.000Z");
    rawDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('w_cib', 'CIB', 'bank', 5000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
      INSERT INTO categories (id, name, type, entry_count) VALUES
        ('cat_coffee', 'Coffee', 'expense', 0),
        ('cat_food', 'Food', 'expense', 0),
        ('cat_transport', 'Transport', 'expense', 0);
    `);
    assert.equal(txCount(), 0);

    // ── 1. Learned-rule high confidence: prefill_confirm, never auto-save ──
    await learnFromUserCorrection({
      merchant: "ZXY_BISTRO",
      sender: "CIB",
      categoryId: "cat_food",
      walletId: "w_cib",
      source: "manual",
    });
    const decision = await resolveWithLearnedRules({
      description: "ZXY_BISTRO",
      sender: "CIB",
    });
    assert.equal(decision.tier, "high");
    assert.equal(
      decision.action,
      "prefill_confirm",
      "Exact learned rule must prefill a confirm surface, never auto-save",
    );
    assert.equal(txCount(), 0, "Rule resolution alone must write no transaction");

    // ── 2. SMS exact-rule (former high-tier auto-save) -> pending only ──
    const wallets: any[] = [
      { id: "default_cash", name: "Cash", type: "cash", initialBalance: 1000 },
      { id: "w_cib", name: "CIB", type: "bank", initialBalance: 5000 },
    ];
    const categories = [
      { id: "cat_food", name: "Food", type: "expense" },
      { id: "cat_coffee", name: "Coffee", type: "expense" },
    ];
    const smsTx = await processIncomingSms(
      {
        originatingAddress: "CIB",
        body: "Paid 180.00 EGP at ZXY_BISTRO on 29/12/26 Ref REF9101",
        timestamp: now.getTime(),
      },
      { categories, wallets },
    );
    assert.ok(smsTx?.proposalId, "High-tier SMS must enqueue a pending proposal");
    assert.equal(smsTx?.autoSavedTransactionId, undefined);
    assert.equal(txCount(), 0, "SMS capture must write zero transaction rows");
    assert.equal(pendingCount("sms"), 1);
    assert.equal(
      scheduledNotifs[scheduledNotifs.length - 1]?.content?.data?.type,
      "pending-review",
      "SMS notification must open pending verify, not an auto-save undo",
    );

    // ── 3. Widget tap (headless) -> pending only + confirm notification ──
    resetWidgetDebounceForTests();
    scheduledNotifs.length = 0;
    const widgetRes = await handleWidgetQuickLog({
      amount: 50,
      categoryId: "cat_coffee",
      categoryName: "Coffee",
      idempotencyKey: "tap-1",
      now,
    });
    assert.equal(widgetRes.ok, true);
    assert.ok(widgetRes.proposalId);
    assert.equal(widgetRes.pending, true);
    assert.equal(txCount(), 0, "Widget tap must write zero transaction rows");
    assert.equal(pendingCount("widget"), 1);
    assert.equal(
      scheduledNotifs[scheduledNotifs.length - 1]?.content?.data?.type,
      "pending-review",
      "Widget tap must prompt explicit confirm via pending-review notification",
    );

    // Same tap retried (headless + drain race): deduped, still one proposal.
    const widgetRetry = await handleWidgetQuickLog({
      amount: 50,
      categoryId: "cat_coffee",
      categoryName: "Coffee",
      idempotencyKey: "tap-1",
      now: new Date(now.getTime() + 2000),
    });
    assert.equal(widgetRetry.proposalId, widgetRes.proposalId);
    assert.equal(pendingCount("widget"), 1, "Widget retry must not duplicate the proposal");
    assert.equal(txCount(), 0);

    // ── 4. Widget queue drain -> pending only, ack after proposal persists ──
    const acked: string[] = [];
    const drainRes = await drainPendingWidgetLogs({
      getPendingWidgetLogs: async () =>
        JSON.stringify([
          { idempotencyKey: "queued-1", amount: 70, categoryId: "cat_transport", categoryName: "Transport" },
          { idempotencyKey: "tap-1", amount: 50, categoryId: "cat_coffee", categoryName: "Coffee" },
        ]),
      acknowledgePendingWidgetLog: async (key: string) => {
        acked.push(key);
        return true;
      },
    });
    assert.equal(drainRes.processed, 2);
    assert.deepEqual(acked.sort(), ["queued-1", "tap-1"]);
    assert.equal(pendingCount("widget"), 2, "Drain adds one new proposal; the known tap dedupes");
    assert.equal(txCount(), 0, "Queue drain must write zero transaction rows");

    // ── 5. Direct reply -> pending only ──
    const replyRes = await enqueueNotificationQuickReplyToPending("coffee 45", now);
    assert.equal(replyRes.ok, true);
    assert.equal(replyRes.created.length, 1);
    assert.equal(txCount(), 0, "Direct reply must write zero transaction rows");

    // ── 6. Share text -> needs_review only ──
    const shared = parseSharedText("coffee 60", { categories, wallets });
    assert.equal(shared.status, "needs_review");
    assert.equal(txCount(), 0, "Share intake must write zero transaction rows");

    // ── 7. Confirm is the only save: verify entries carry proposalId, and
    // an explicit confirm creates exactly one transaction row. ──
    const inbox = await listPendingProposals();
    assert.ok(inbox.length >= 4, "All captures wait in the pending inbox");
    const entries = mapPendingProposalsToVerifyEntries(inbox, []);
    assert.ok(
      entries.every((e) => Boolean(e.proposalId)),
      "Verify entries must carry proposalId so confirm consumes the proposal",
    );
    const widgetEntry = entries.find((e) => e.proposalId === widgetRes.proposalId);
    assert.ok(widgetEntry);
    assert.equal(widgetEntry.amount, 50);
    assert.equal(widgetEntry.categoryId, "cat_coffee");
    assert.equal(widgetEntry.accountId, "default_cash");
    assert.equal(widgetEntry.note, "Quick log from widget");

    // Simulated explicit confirm (what VoiceVerify handleConfirmAll does):
    await db.transactions.createTransaction({
      amount: widgetEntry.amount!,
      type: "expense",
      categoryId: widgetEntry.categoryId!,
      accountId: widgetEntry.accountId!,
      description: widgetEntry.description || "Coffee",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    await resolvePendingProposal(widgetRes.proposalId!, "approved");
    assert.equal(txCount(), 1, "Exactly one transaction row, only after explicit confirm");

    // ── 8. Source guards: no capture surface can save directly ──
    const readSrc = (...parts: string[]) =>
      fs.readFileSync(path.join(repoRoot, ...parts), "utf8");
    const voiceInputSrc = readSrc("src", "features", "voice", "hooks", "useVoiceInputScreen.ts");
    assert.ok(!voiceInputSrc.includes("addTransaction"), "Voice input must not save; verify confirm only");
    assert.ok(!voiceInputSrc.includes("createTransaction"), "Voice input must not save; verify confirm only");

    const widgetSrc = readSrc("src", "features", "wallets", "services", "widgetDataService.ts");
    assert.ok(!widgetSrc.includes("INSERT INTO transactions"), "Widget must never insert a transaction");
    assert.ok(widgetSrc.includes("enqueuePendingProposal"), "Widget must route to pending proposals");

    const smsSrc = readSrc("src", "features", "sms", "services", "smsService.ts");
    assert.ok(!smsSrc.includes("createTransaction"), "SMS/notification capture must not save directly");
    assert.ok(!smsSrc.includes('"sms-autosave"'), "SMS must not create auto-save notifications");

    const shareSrc = readSrc("src", "features", "transactions", "services", "shareIntakeService.ts");
    assert.ok(!shareSrc.includes("createTransaction"), "Share/OCR intake must not save directly");

    const pendingSrc = readSrc("src", "features", "transactions", "services", "pendingCaptureService.ts");
    assert.ok(!pendingSrc.includes("createTransaction"), "Direct reply must not save directly");

    const learningSrc = readSrc("src", "features", "transactions", "services", "learningRulesService.ts");
    assert.ok(!learningSrc.includes("auto_save_with_undo"), "No learned-rule decision may auto-save");

    // AI chat/live save only inside their explicit confirm handlers.
    const chatSrc = readSrc("src", "features", "analysis", "hooks", "useAiChatScreen.ts");
    assert.ok(chatSrc.includes("handleConfirmProposedActions"), "AI chat proposals require confirm handler");
    const liveSrc = readSrc("src", "features", "analysis", "providers", "LiveVoiceProvider.tsx");
    assert.ok(liveSrc.includes("handleConfirmProposal"), "AI live proposals require confirm handler");

    console.log(
      "PASS: no-auto-save — widget tap/drain, SMS exact-rule, direct reply, share, and learned rules all pending-only; zero tx rows until confirm",
    );
  } finally {
    Notifications.scheduleNotificationAsync = origSchedule;
    dbManager.db = prevDb;
    dbManager.isInitialized = prevInit;
    dbManager.initPromise = prevPromise;
    rawDb.close();
  }
}

if (require.main === module) {
  runNoAutoSaveTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

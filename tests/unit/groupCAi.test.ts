/**
 * Group C Wire-the-AI Regression Tests (C1, C2, C3, C4, C5):
 * C1. Learned rules run BEFORE opt-in cloud AI; high/medium/low tiers are consumed
 *     (high auto-saves + Undo/Change Category notif, low queues in pending_proposals Review Inbox);
 *     app-notification capture uses the same pipeline; dismissing a notification loses nothing;
 *     listPendingProposals / resolvePendingProposal have real UI callers.
 * C2. Sender is threaded through ParsedTransaction & save paths; merchant/sender rules support
 *     real edits + wallet selector; template-filled category names are not learned as merchants;
 *     voice confirmations learn rules.
 * C3. computeDailyProactiveInsight is wired into Dashboard with permanent dismissal persistence.
 * C4. Atomic INSERT OR IGNORE dedupe (no race); unconfirmed/dismissed detections do NOT burn
 *     the fingerprint; legitimate same-amount repeats survive as possible_duplicate.
 * C5. Decimal-comma ("12,50" -> 12.5) works across ALL 7 surfaces: budget form, debt form,
 *     wallet balance, chat proposal edit, AI voice, live voice, and chat actions.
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
import { analyzeSmsMessage } from "../../src/features/sms/services/aiSmsAnalyzer";
import {
  processIncomingAppNotification,
  processIncomingSms,
  setSmsDetectionEnabled,
  SMS_AUTOSAVE_CATEGORY_ID,
} from "../../src/features/sms/services/smsService";
import { DEFAULT_SMS_CONFIG, saveSmsConfig } from "../../src/features/sms/services/smsConfigService";
import {
  checkAndRecordDedupe,
  getAllMerchantRules,
  getAllSenderRules,
  inspectDedupeStatus,
  learnFromUserCorrection,
  listPendingProposals,
  resolvePendingProposal,
  updateMerchantRule,
  upsertSenderRule,
} from "../../src/features/transactions/services/learningRulesService";
import {
  computeDailyProactiveInsight,
  dismissInsightForever,
} from "../../src/features/analysis/services/proactiveInsightService";
import { parseMoneyInput } from "../../src/shared/utils/money";
import { parseLocalizedAmount } from "../../src/infrastructure/ai/aiService";
import { resolveLiveProposal } from "../../src/features/analysis/services/aiLiveVoiceService";
import { normalizeProposedActions } from "../../src/features/analysis/services/aiChatService";
import type { WalletAccount } from "../../src/shared/types";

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

export async function runGroupCAiTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const rawDb = new DatabaseSync(":memory:");
  const adapter = wrapNodeSqlite(rawDb);
  await runDatabaseMigrations(adapter);

  const dbManager = DatabaseManager.getInstance() as any;
  const origDb = dbManager.db;
  const origInit = dbManager.isInitialized;
  dbManager.db = adapter;
  dbManager.isInitialized = true;

  const Notifications = require("expo-notifications");
  const origSchedule = Notifications.scheduleNotificationAsync;
  const scheduledNotifs: any[] = [];
  Notifications.scheduleNotificationAsync = async (opts: any) => {
    scheduledNotifs.push(opts);
    return opts.identifier || `mock_${scheduledNotifs.length}`;
  };

  try {
    await setSmsDetectionEnabled(true);

    rawDb.exec(`
      INSERT INTO categories (id, name, type, entry_count) VALUES
        ('cat_food', 'Food', 'expense', 0),
        ('cat_coffee', 'Coffee', 'expense', 0),
        ('cat_salary', 'Salary', 'income', 0);
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0),
        ('w_cib', 'CIB Card', 'card', 5000, 0, 0);
    `);

    const wallets: WalletAccount[] = [
      { id: "default_cash", name: "Cash", type: "cash", icon: "", color: "", initialBalance: 1000, isSecret: false, createdAt: "" },
      { id: "w_cib", name: "CIB Card", type: "card", icon: "", color: "", initialBalance: 5000, isSecret: false, createdAt: "" },
    ];
    const categories = [
      { id: "cat_food", name: "Food", type: "expense" },
      { id: "cat_coffee", name: "Coffee", type: "expense" },
      { id: "cat_salary", name: "Salary", type: "income" },
    ];

    // ── C1. Rules BEFORE cloud AI ────────────────────────────────────────
    {
      await learnFromUserCorrection({
        merchant: "ZXY_BISTRO",
        sender: "CIB",
        categoryId: "cat_food",
        walletId: "w_cib",
        source: "manual",
      });

      const aiServiceMod = require("../../src/infrastructure/ai/aiService");
      const origGen = aiServiceMod.generateStructuredAIResponse;
      const origOnline = aiServiceMod.isOnline;
      let cloudAiCalled = false;
      aiServiceMod.isOnline = async () => true;
      aiServiceMod.generateStructuredAIResponse = async () => {
        cloudAiCalled = true;
        throw new Error("Cloud AI must NOT be called when learned rules already resolved category!");
      };
      try {
        const res = await analyzeSmsMessage({
          sender: "CIB",
          body: "Paid 145.00 EGP at ZXY_BISTRO on 15/06/26",
          categories,
          wallets,
          config: { ...DEFAULT_SMS_CONFIG, aiAnalysisEnabled: true },
        });
        assert.equal(cloudAiCalled, false, "Cloud AI must NOT fire when learned rules already match");
        assert.equal(res.transaction?.categoryId, "cat_food", "Learned merchant rule resolved category before AI");
        assert.equal(res.transaction?.accountId, "w_cib", "Learned sender rule resolved wallet before AI");
        assert.equal(res.transaction?.sender, "CIB", "Sender threaded onto ParsedTransaction");
      } finally {
        aiServiceMod.generateStructuredAIResponse = origGen;
        aiServiceMod.isOnline = origOnline;
      }
    }

    // ── C1. Pending-only review routing for SMS & App Notifications (pre-filled category + wallet) ──
    {
      scheduledNotifs.length = 0;
      const txCountInitial = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;

      // HIGH confidence (exact learned rule ZXY_BISTRO) -> routes to Pending with pre-filled category & wallet (never auto-saves)
      const highTx = await processIncomingSms(
        {
          originatingAddress: "CIB",
          body: "Paid 180.00 EGP at ZXY_BISTRO on 15/06/26 Ref REF9001",
          timestamp: Date.UTC(2026, 5, 15, 10, 0),
        },
        { categories, wallets },
      );
      assert.equal(highTx?.autoSavedTransactionId, undefined, "SMS must route to Pending instead of auto-saving");
      assert.ok(highTx?.proposalId, "High-confidence SMS must enqueue into Pending Review");
      const highProposalRow = rawDb
        .prepare("SELECT * FROM pending_proposals WHERE id = ?")
        .get(highTx!.proposalId!) as any;
      assert.equal(highProposalRow?.amount, 180);
      assert.equal(highProposalRow?.category_id, "cat_food");
      assert.equal(highProposalRow?.wallet_id, "w_cib");
      assert.equal(highProposalRow?.reference, "REF9001");
      assert.equal(
        scheduledNotifs[scheduledNotifs.length - 1]?.content?.data?.type,
        "pending-review",
        "Pending SMS notification must open Pending Review",
      );

      // LOW confidence (unknown merchant without category) -> enqueued in pending_proposals Review Inbox
      const lowTx = await processIncomingSms(
        {
          originatingAddress: "NBE",
          body: "Paid 220.00 EGP at QWERTY_UNKNOWN_SHOP on 15/06/26 Ref REF9002",
          timestamp: Date.UTC(2026, 5, 15, 11, 0),
        },
        { categories, wallets },
      );
      assert.equal(lowTx?.autoSavedTransactionId, undefined, "Low-confidence SMS must NOT auto-save");
      assert.ok(lowTx?.proposalId, "Low-confidence SMS must enqueue into Review Inbox");
      const txCountAfterSms = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
      assert.equal(txCountAfterSms, txCountInitial, "SMS captures must not insert directly into transactions");

      const inbox = await listPendingProposals();
      assert.ok(inbox.some((p) => p.id === lowTx!.proposalId), "Pending proposal persists in SQLite even if notification is dismissed");

      // App Notification goes through the SAME pending-review pipeline with learned category & wallet pre-filled
      const appHighTx = await processIncomingAppNotification(
        {
          packageName: "com.egyptianbanks.instapay",
          appLabel: "INSTAPAY",
          title: "InstaPay",
          body: "InstaPay — You have sent 95.00 EGP to ZXY_BISTRO via InstaPay",
          timestamp: Date.UTC(2026, 5, 15, 12, 0),
        },
        { categories, wallets },
      );
      assert.equal(appHighTx?.autoSavedTransactionId, undefined, "App notification must route to Pending instead of auto-saving");
      assert.ok(appHighTx?.proposalId, `App notification must enqueue into Pending Review, got: ${JSON.stringify(appHighTx)}`);
      assert.equal(appHighTx?.sender, "INSTAPAY", "App notification threads sender label");
      const appProposalRow = rawDb
        .prepare("SELECT * FROM pending_proposals WHERE id = ?")
        .get(appHighTx!.proposalId!) as any;
      assert.equal(appProposalRow?.category_id, "cat_food", "App notification pre-fills learned category");

      // C4: duplicate low-tier proposal (same amount/merchant/minute, different
      // reference) reuses the existing proposal instead of enqueueing a second
      const dupLowTx = await processIncomingSms(
        {
          originatingAddress: "NBE",
          body: "Paid 220.00 EGP at QWERTY_UNKNOWN_SHOP on 15/06/26 Ref REF9999",
          timestamp: Date.UTC(2026, 5, 15, 11, 0, 30),
        },
        { categories, wallets },
      );
      assert.equal(dupLowTx?.proposalId, lowTx!.proposalId, "Duplicate low proposal deduped by fingerprint identity");
      const pending220 = (rawDb
        .prepare("SELECT COUNT(*) AS c FROM pending_proposals WHERE status='pending' AND amount=220")
        .get() as any).c;
      assert.equal(pending220, 1, "Only one pending proposal for the duplicated capture");

      // C4: exact-duplicate re-delivery (same bank reference) aborts, no second pending row
      const pending180Before = (rawDb
        .prepare("SELECT COUNT(*) AS c FROM pending_proposals WHERE status='pending' AND amount=180")
        .get() as any).c;
      const exactDupTx = await processIncomingSms(
        {
          originatingAddress: "CIB",
          body: "Paid 180.00 EGP at ZXY_BISTRO on 15/06/26 Ref REF9001.",
          timestamp: Date.UTC(2026, 5, 15, 10, 2),
        },
        { categories, wallets },
      );
      assert.equal(exactDupTx, null, "Exact duplicate capture aborted");
      assert.equal(
        (rawDb.prepare("SELECT COUNT(*) AS c FROM pending_proposals WHERE status='pending' AND amount=180").get() as any).c,
        pending180Before,
        "Exact duplicate did not create a second pending proposal",
      );

      // C1: AI-only parse never auto-saves (even with an exact merchant rule
      // match on the AI-extracted entity), and sender-rule wallet merges into
      // the AI result even though the local parse was null.
      const aiServiceMod2 = require("../../src/infrastructure/ai/aiService");
      const origGen2 = aiServiceMod2.generateStructuredAIResponse;
      const origOnline2 = aiServiceMod2.isOnline;
      aiServiceMod2.isOnline = async () => true;
      aiServiceMod2.generateStructuredAIResponse = async () =>
        JSON.stringify({
          isFinancialTransaction: true,
          kind: "expense",
          amount: 333,
          currency: "EGP",
          entityName: "ZXY_BISTRO",
          categoryId: "cat_food",
          sourceWalletId: "default_cash",
          confidence: 0.97,
        });
      await saveSmsConfig(
        { ...DEFAULT_SMS_CONFIG, aiAnalysisEnabled: true },
        { skipSync: true },
      );
      try {
        const txCountBeforeAi = (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c;
        const aiTx = await processIncomingSms(
          {
            originatingAddress: "CIB",
            body: "تنبيه: تم خصم مبلغ من بطاقتك لدى ZXY_BISTRO",
            timestamp: Date.UTC(2026, 5, 15, 13, 0),
          },
          { categories, wallets },
        );
        assert.ok(aiTx?.proposalId, "AI-only capture goes to Review Inbox");
        assert.equal(aiTx?.autoSavedTransactionId, undefined, "AI-only capture must NOT auto-save at high/medium");
        assert.equal(
          (rawDb.prepare("SELECT COUNT(*) AS c FROM transactions").get() as any).c,
          txCountBeforeAi,
          "AI-only capture did not insert a transaction",
        );
        const aiProposal = rawDb
          .prepare("SELECT * FROM pending_proposals WHERE id = ?")
          .get(aiTx!.proposalId!) as any;
        assert.equal(aiProposal?.wallet_id, "w_cib", "Sender-rule wallet merged into AI result");
        assert.equal(aiProposal?.category_id, "cat_food");
      } finally {
        aiServiceMod2.generateStructuredAIResponse = origGen2;
        aiServiceMod2.isOnline = origOnline2;
        await saveSmsConfig({ ...DEFAULT_SMS_CONFIG }, { skipSync: true });
      }

      // Verify UI wiring for Review Inbox & Proactive Insight
      const dashHookSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "dashboard", "hooks", "useDashboardScreen.ts"),
        "utf8",
      );
      const voiceVerifyHookSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "voice", "hooks", "useVoiceVerifyScreen.ts"),
        "utf8",
      );
      assert.ok(dashHookSrc.includes("listPendingProposals"), "Dashboard must call listPendingProposals");
      assert.ok(dashHookSrc.includes("mapPendingProposalsToVerifyEntries"), "Dashboard must route Pending button to VoiceVerify");
      assert.ok(voiceVerifyHookSrc.includes("resolvePendingProposal"), "VoiceVerify pending review must call resolvePendingProposal");
      assert.ok(dashHookSrc.includes("computeDailyProactiveInsight"), "Dashboard must call computeDailyProactiveInsight");
      assert.ok(dashHookSrc.includes("dismissInsightForever"), "Dashboard must call dismissInsightForever");

      await resolvePendingProposal(lowTx!.proposalId!, "dismissed");
      const inboxAfterDismiss = await listPendingProposals();
      assert.ok(!inboxAfterDismiss.some((p) => p.id === lowTx!.proposalId), "Resolved proposal leaves pending inbox");
    }

    // ── C2. Real rule edits (merchant + wallet + sender) & template/voice hygiene ──
    {
      const mRules = await getAllMerchantRules();
      const targetRule = mRules.find((r) => r.displayKeyword === "ZXY_BISTRO")!;
      assert.ok(targetRule);
      const updated = await updateMerchantRule(targetRule.id, {
        displayKeyword: "ZXY Bistro Cafe",
        categoryId: "cat_coffee",
        walletId: "default_cash",
      });
      assert.equal(updated?.displayKeyword, "ZXY Bistro Cafe");
      assert.equal(updated?.categoryId, "cat_coffee");
      assert.equal(updated?.walletId, "default_cash");

      const sRule = await upsertSenderRule({
        sender: "INSTAPAY",
        walletId: "w_cib",
        defaultCategoryId: "cat_food",
      });
      assert.equal(sRule?.normalizedSender, "INSTAPAY");
      assert.equal(sRule?.walletId, "w_cib");
      const editedSRule = await upsertSenderRule({
        id: sRule!.id,
        sender: "INSTAPAY",
        walletId: "default_cash",
        defaultCategoryId: "cat_coffee",
      });
      assert.equal(editedSRule?.walletId, "default_cash");
      const allSenders = await getAllSenderRules();
      assert.ok(allSenders.some((s) => s.id === sRule!.id && s.walletId === "default_cash"));

      // Verify template-name protection & sender/voice learning hooks exist in production code
      const addTxHookSrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "transactions", "hooks", "useAddTransactionScreen.ts"),
        "utf8",
      );
      assert.ok(addTxHookSrc.includes("descriptionFromTemplateRef"), "AddTransaction must avoid learning template-filled category names");
      assert.ok(addTxHookSrc.includes("prefilledData?.sender"), "AddTransaction must thread sender for learning (including ATM transfers)");

      const voiceVerifySrc = fs.readFileSync(
        path.join(repoRoot, "src", "features", "voice", "hooks", "useVoiceVerifyScreen.ts"),
        "utf8",
      );
      assert.ok(voiceVerifySrc.includes("learnFromUserCorrection"), "VoiceVerifyScreen must learn from confirmed voice transactions");
    }

    // ── C3. Daily Proactive Insight fires and persists permanent dismissal ──
    {
      rawDb.exec(`
        INSERT INTO budgets (id, name, amount, category_id, reset_day) VALUES
          ('bud_food_c3', 'Food', 200, 'cat_food', 1);
        INSERT INTO transactions (id, amount, type, category_id, account_id, description, date) VALUES
          ('tx_c3_seed', 275, 'expense', 'cat_food', 'w_cib', 'ZXY_BISTRO', '2026-06-15T10:00:00.000Z');
      `);
      const now = new Date("2026-06-15T14:00:00.000Z");
      const insight = await computeDailyProactiveInsight(now, { ignoreDailyCap: true });
      assert.ok(insight, "Proactive insight computes cleanly from real SQLite data");
      await dismissInsightForever(insight!.type);
      const afterDismiss = await computeDailyProactiveInsight(now, { ignoreDailyCap: true });
      assert.notEqual(afterDismiss?.type, insight!.type, "Dismissed insight type must never fire again");
    }

    // ── C4. Atomic dedupe without premature burn + legitimate same-amount repeats survive ──
    {
      // 1) Low-confidence notification was dismissed above without burning dedupe -> inspectDedupeStatus is STILL unique!
      const notBurned = await inspectDedupeStatus({
        sender: "NBE",
        reference: "REF9002",
        amount: 220,
        type: "expense",
        merchant: "QWERTY_UNKNOWN_SHOP",
        timestampMs: Date.UTC(2026, 5, 15, 11, 0),
      });
      assert.equal(
        notBurned.decision,
        "unique",
        "Dismissed/unconfirmed detection must NOT burn the dedupe fingerprint",
      );

      // 2) Concurrent atomic checkAndRecordDedupe -> exactly ONE unique, ONE exact_duplicate
      const [r1, r2] = await Promise.all([
        checkAndRecordDedupe({
          source: "sms",
          sender: "NBE",
          reference: "ATOMIC777",
          amount: 50,
          type: "expense",
          merchant: "Coffee Shop",
          timestampMs: Date.UTC(2026, 5, 15, 15, 0),
        }),
        checkAndRecordDedupe({
          source: "sms",
          sender: "NBE",
          reference: "ATOMIC777",
          amount: 50,
          type: "expense",
          merchant: "Coffee Shop",
          timestampMs: Date.UTC(2026, 5, 15, 15, 0),
        }),
      ]);
      const decisions = [r1.decision, r2.decision].sort();
      assert.deepEqual(
        decisions,
        ["exact_duplicate", "unique"],
        "Atomic INSERT OR IGNORE dedupe must never allow both concurrent calls through",
      );

      // 3) Legitimate same-amount repeat (different reference, 2 hours later) -> survives as possible_duplicate!
      const repeat = await checkAndRecordDedupe({
        source: "sms",
        sender: "NBE",
        reference: "ATOMIC778",
        amount: 50,
        type: "expense",
        merchant: "Coffee Shop",
        timestampMs: Date.UTC(2026, 5, 15, 17, 0),
      });
      assert.equal(
        repeat.decision,
        "possible_duplicate",
        "Legitimate same-amount repeat with new reference must survive as possible_duplicate",
      );
    }

    // ── C5. Decimal-comma ("12,50" -> 12.5) across ALL 7 surfaces ────────
    {
      // Shared parser used by budget form, debt form, debt payment, wallet editor, chat proposal edit
      assert.equal(parseMoneyInput("12,50"), 12.5, "Shared parseMoneyInput parses 12,50 -> 12.5");
      assert.equal(parseMoneyInput("١٢,٥٠"), 12.5, "Shared parseMoneyInput parses Arabic-Indic ١٢,٥٠ -> 12.5");
      assert.equal(parseMoneyInput("1.250,50"), 1250.5, "Shared parseMoneyInput parses 1.250,50 -> 1250.5");
      assert.equal(parseMoneyInput("1,250.50"), 1250.5, "Shared parseMoneyInput parses 1,250.50 -> 1250.5");

      // Verify all UI form hooks use parseMoneyInput instead of comma-stripping Number/parseFloat
      const uiHookPaths = [
        "src/features/budgets/hooks/useBudgetFormScreen.ts",
        "src/features/debts/hooks/useDebtForm.ts",
        "src/features/debts/hooks/useAddPaymentScreen.ts",
        "src/features/wallets/hooks/useWalletEditorModal.ts",
        "src/features/analysis/hooks/useAiChatScreen.ts",
        "src/features/voice/hooks/useVoiceVerifyScreen.ts",
      ];
      for (const rel of uiHookPaths) {
        const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
        assert.ok(src.includes("parseMoneyInput"), `${rel} must use shared parseMoneyInput`);
        assert.ok(
          !/Number\([^)]*\.replace\(\/,\/g/.test(src) && !/parseFloat\([^)]*\.replace\(\/,\/g/.test(src),
          `${rel} must NOT strip commas before Number/parseFloat (breaks 12,50 -> 1250)`,
        );
      }

      // AI Voice surface (aiService.parseLocalizedAmount)
      assert.equal(parseLocalizedAmount("12,50"), 12.5, "AI Voice parseLocalizedAmount parses 12,50 -> 12.5");
      assert.equal(parseLocalizedAmount("١٢,٥٠ جنيه"), 12.5, "AI Voice parseLocalizedAmount parses Arabic 12,50 -> 12.5");

      // Live Voice surface (resolveLiveProposal)
      const liveRes = resolveLiveProposal(
        "proposeAddTransaction",
        { amount: "12,50", type: "expense", description: "Espresso", categoryName: "Coffee" },
        {
          transactions: [],
          categories: [{ id: "cat_coffee", name: "Coffee", type: "expense", color: "teal", icon: "cafe", entryCount: 1, createdAt: "", updatedAt: 0 }],
          budgets: [],
          debts: [],
          debtPayments: [],
          wallets,
          currency: "EGP",
          billingPeriodStartDay: 1,
          includeSecretVaults: false,
        },
        [],
      );
      assert.equal(liveRes.proposal?.amount, 12.5, "Live Voice proposal parses 12,50 -> 12.5");

      // Chat Actions surface (aiChatService normalizeProposedActions)
      const chatProposals = normalizeProposedActions(
        [{ kind: "add_transaction", type: "expense", amount: "12,50", description: "Latte", categoryId: "cat_coffee" }],
        {
          transactions: [],
          categories: [{ id: "cat_coffee", name: "Coffee", type: "expense", color: "teal", icon: "cafe", entryCount: 1, createdAt: "", updatedAt: 0 }],
          budgets: [],
          debts: [],
          debtPayments: [],
          wallets,
          currency: "EGP",
          billingPeriodStartDay: 1,
          includeSecretVaults: false,
        },
        "2026-06-15",
        [],
      );
      assert.equal(chatProposals.length, 1);
      assert.equal(chatProposals[0].amount, 12.5, "Chat Actions proposal parses 12,50 -> 12.5");
    }

    console.log("PASS: Group C AI wiring regression tests (C1, C2, C3, C4, C5) passed");
  } finally {
    Notifications.scheduleNotificationAsync = origSchedule;
    dbManager.db = origDb;
    dbManager.isInitialized = origInit;
    rawDb.close();
  }
}

if (require.main === module) {
  runGroupCAiTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

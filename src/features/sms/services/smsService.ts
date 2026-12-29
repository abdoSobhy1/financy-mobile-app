/**
 * SMS Detection Service (Android Only)
 *
 * Manages runtime Android permissions (READ_SMS, RECEIVE_SMS),
 * listens for incoming SMS messages matching known Egyptian bank senders,
 * parses transaction data via smsParser.ts, and fires local notifications.
 *
 * Each notification stores its parsed transaction in AsyncStorage so that
 * tapping any notification deep-links to AddTransaction with the correct
 * pre-filled data — even if multiple notifications are pending.
 *
 * Gracefully degrades (no-op) on iOS.
 */

import {
  Platform,
  PermissionsAndroid,
  DeviceEventEmitter,
  EmitterSubscription,
  NativeModules,
} from "react-native";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ParsedTransaction, Budget, WalletAccount } from "../../../shared/types";
import { isBankSender } from "./smsParser";
import { analyzeSmsMessage } from "./aiSmsAnalyzer";
import { getSmsConfig } from "./smsConfigService";
import { SmsSettingsRepository } from "./smsSettingsRepository";
import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import {
  buildDedupeFingerprint,
  checkAndRecordDedupe,
  enqueuePendingProposal,
  inspectDedupeStatus,
  resolveWithLearnedRules,
} from "../../transactions/services/learningRulesService";
import { generateId, normalizeMoney } from "../../../shared/utils";

export const SMS_AUTOSAVE_CATEGORY_ID = "financy_sms_autosave";
export const SMS_ACTION_UNDO = "SMS_UNDO";
export const SMS_ACTION_CHANGE_CATEGORY = "SMS_CHANGE_CATEGORY";

export async function registerSmsActionCategory(): Promise<void> {
  try {
    if (typeof Notifications.setNotificationCategoryAsync === "function") {
      await Notifications.setNotificationCategoryAsync(SMS_AUTOSAVE_CATEGORY_ID, [
        {
          identifier: SMS_ACTION_UNDO,
          buttonTitle: "Undo",
          options: { opensAppToForeground: false },
        },
        {
          identifier: SMS_ACTION_CHANGE_CATEGORY,
          buttonTitle: "Change Category",
          options: { opensAppToForeground: true },
        },
      ]);
    }
  } catch (err) {
    console.warn("[SmsService] Could not register SMS auto-save category:", err);
  }
}

// AsyncStorage key prefix — each notification gets its own entry
export const SMS_TX_KEY_PREFIX = "sms_tx_";

export interface SmsMessage {
  originatingAddress: string;
  body: string;
  timestamp?: number;
}

export interface AppNotificationMessage {
  packageName: string;
  appLabel: string;
  title?: string;
  body: string;
  timestamp?: number;
}

const { NotificationAccessModule } = NativeModules;

// ── Enabled toggle ────────────────────────────────────────────────────
const SMS_ENABLED_KEY = "sms_detection_enabled";

export async function getSmsDetectionEnabled(): Promise<boolean> {
  try {
    const val = await AsyncStorage.getItem(SMS_ENABLED_KEY);
    // Default to true if never set
    return val === null ? true : val === "true";
  } catch {
    return true;
  }
}

export async function setSmsDetectionEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(SMS_ENABLED_KEY, enabled ? "true" : "false");
  await new SmsSettingsRepository().save(await getSmsConfig(), enabled);
}

// ── Store / retrieve per-notification transaction ────────────────────
export async function storeSmsTransaction(
  notifId: string,
  tx: ParsedTransaction
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      `${SMS_TX_KEY_PREFIX}${notifId}`,
      JSON.stringify({ ...tx, _notifId: notifId })
    );
  } catch (e) {
    console.error("[SmsService] Failed to store SMS transaction:", e);
  }
}

export async function retrieveSmsTransaction(
  notifId: string
): Promise<ParsedTransaction | null> {
  try {
    const raw = await AsyncStorage.getItem(`${SMS_TX_KEY_PREFIX}${notifId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ParsedTransaction;
    if (parsed.date && typeof parsed.date === "string") {
      parsed.date = new Date(parsed.date);
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function clearSmsTransaction(notifId: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(`${SMS_TX_KEY_PREFIX}${notifId}`);
  } catch {}
}

// ── Deduplication guards ──────────────────────────────────────────────
// 1. Raw event dedupe (foreground + headless firing for same SMS / notification)
const recentSmsFingerprints = new Map<string, number>();
const DEDUP_WINDOW_MS = 8000;

// 2. Cross-channel dedupe (e.g., InstaPay push notification + NBE bank SMS for same transfer within 45s)
const recentParsedTransactions = new Map<string, number>();
const CROSS_CHANNEL_DEDUP_MS = 45000;

function isDuplicateSms(sender: string, body: string): boolean {
  const now = Date.now();
  for (const [key, ts] of recentSmsFingerprints.entries()) {
    if (now - ts > DEDUP_WINDOW_MS) {
      recentSmsFingerprints.delete(key);
    }
  }
  const fingerprint = `${sender.trim().toUpperCase()}::${body.trim()}`;
  const lastSeen = recentSmsFingerprints.get(fingerprint);
  if (lastSeen && now - lastSeen <= DEDUP_WINDOW_MS) {
    return true;
  }
  recentSmsFingerprints.set(fingerprint, now);
  return false;
}

function isCrossChannelDuplicate(tx: ParsedTransaction, sourceChannel: "sms" | "app"): boolean {
  if (!tx.amount || !tx.type) return false;
  const now = Date.now();
  for (const [key, ts] of recentParsedTransactions.entries()) {
    if (now - ts > CROSS_CHANNEL_DEDUP_MS) {
      recentParsedTransactions.delete(key);
    }
  }
  const otherChannel = sourceChannel === "sms" ? "app" : "sms";
  const otherKey = `${otherChannel}::${tx.type}::${Number(tx.amount).toFixed(2)}`;
  const selfKey = `${sourceChannel}::${tx.type}::${Number(tx.amount).toFixed(2)}`;

  const otherSeen = recentParsedTransactions.get(otherKey);
  recentParsedTransactions.set(selfKey, now);
  return Boolean(otherSeen && now - otherSeen <= CROSS_CHANNEL_DEDUP_MS);
}

function buildSmsNotificationContent(
  parsed: ParsedTransaction,
  wallets: WalletAccount[] = [],
): { title: string; body: string } {
  const fromWallet = parsed.accountId
    ? wallets.find((w) => w.id === parsed.accountId)
    : undefined;
  const toWallet = parsed.toAccountId
    ? wallets.find((w) => w.id === parsed.toAccountId)
    : undefined;

  if (parsed.type === "transfer") {
    const title = parsed.isAtmWithdrawal
      ? "ATM withdrawal (transfer)"
      : "Transfer detected";
    const route =
      fromWallet && toWallet
        ? `${fromWallet.name} to ${toWallet.name}`
        : parsed.description || "Bank to Cash";
    return {
      title,
      body: `${parsed.amount} EGP (${route}). Tap to confirm transfer.`,
    };
  }

  if (parsed.type === "income") {
    const label = parsed.entityName || parsed.description || "Bank Transfer";
    const detail = parsed.serviceType ? ` (${parsed.serviceType})` : "";
    return {
      title: "Income detected",
      body: `+${parsed.amount} EGP, ${label}${detail}. Tap to log.`,
    };
  }

  const label = parsed.entityName || parsed.description || "Bank Purchase";
  const detail = parsed.serviceType ? ` (${parsed.serviceType})` : "";
  const walletTag = fromWallet ? `, ${fromWallet.name}` : "";
  return {
    title: "Expense detected",
    body: `-${parsed.amount} EGP, ${label}${detail}${walletTag}. Tap to log.`,
  };
}

/**
 * Shared finalization pipeline used identically by BOTH bank SMS and App Notification
 * detection (C1/C4):
 * 1. Threads `sender` onto ParsedTransaction.
 * 2. Evaluates learned rules (merchant/sender) to obtain tier: high / medium / low.
 * 3. Checks dedupe read-only (NEVER burns fingerprint before actual save/confirmation).
 * 4. Consumes decision:
 *    - high: auto-saves transaction atomically, burns dedupe with transactionId, notifies with Undo / Change Category.
 *    - medium: saves transaction atomically, burns dedupe with transactionId, asks user to confirm/edit.
 *    - low (or possible_duplicate / foreign currency / missing category): enqueues into SQLite pending_proposals
 *      Review Inbox (dismissing notification loses nothing; dedupe not burned until approved).
 */
async function finalizeCapturedTransaction(params: {
  source: "sms" | "app_notification";
  sender: string;
  parsed: ParsedTransaction;
  analyzedByAI: boolean;
  timestampMs: number;
  wallets: WalletAccount[];
  titlePrefix?: string;
}): Promise<ParsedTransaction | null> {
  const { source, sender, parsed, analyzedByAI, timestampMs, wallets, titlePrefix = "" } = params;
  parsed.sender = sender;

  let decisionTier: "high" | "medium" | "low" = "low";
  let possibleDuplicate = false;

  const entity = parsed.entityName?.trim();
  const merchantLookup =
    entity && !/^(?:إنستاباي|انستاباي|instapay)$/i.test(entity)
      ? entity
      : parsed.description || entity;

  try {
    const decision = await resolveWithLearnedRules({
      description: merchantLookup,
      sender,
      isForeignCurrency: parsed.isForeignCurrency,
      parsedCategoryId: parsed.categoryId,
      parsedWalletId: parsed.accountId,
      // C1: AI-produced parses are AI-only unconditionally — an AI-guessed
      // category must never upgrade the capture to an auto-save tier.
      fromAiOnly: analyzedByAI,
    });
    if (decision.categoryId) parsed.categoryId = decision.categoryId;
    if (decision.walletId) parsed.accountId = decision.walletId;
    parsed.confidence = decision.confidence;
    // AI-only never auto-saves at high/medium, even if a merchant rule
    // matched the AI-extracted entity name.
    decisionTier = analyzedByAI ? "low" : decision.tier;

    if (parsed.amount && parsed.amount > 0) {
      const dedupe = await inspectDedupeStatus({
        sender,
        reference: parsed.reference,
        amount: parsed.amount,
        type: parsed.type || "expense",
        merchant: parsed.entityName || parsed.description,
        timestampMs,
      });
      if (dedupe.decision === "exact_duplicate") {
        return null;
      }
      possibleDuplicate = dedupe.decision === "possible_duplicate";
      parsed.possibleDuplicate = possibleDuplicate;
    }
  } catch {
    // Non-fatal if DB migration tables are unavailable in mock environments
  }

  const canDirectSave =
    (decisionTier === "high" || decisionTier === "medium") &&
    !possibleDuplicate &&
    !parsed.isForeignCurrency &&
    Boolean(parsed.amount && parsed.amount > 0) &&
    (parsed.type === "transfer" ? Boolean(parsed.accountId && parsed.toAccountId) : Boolean(parsed.categoryId)) &&
    DatabaseManager.getInstance().isReady();

  if (canDirectSave) {
    try {
      // C4: claim the dedupe fingerprint atomically BEFORE saving. The
      // read-only inspect above cannot stop two concurrent deliveries
      // (foreground + headless) from both saving; INSERT OR IGNORE can.
      const claimedTxId = generateId();
      const claim = await checkAndRecordDedupe({
        source,
        sender,
        reference: parsed.reference,
        amount: parsed.amount!,
        type: parsed.type || "expense",
        merchant: parsed.entityName || parsed.description,
        timestampMs,
        transactionId: claimedTxId,
      });
      if (claim.decision === "exact_duplicate") {
        return null;
      }
      if (claim.decision === "possible_duplicate") {
        // A same-amount/merchant capture landed inside the race window:
        // route to the Review Inbox instead of auto-saving a likely dup.
        throw new Error("possible_duplicate_claim");
      }
      const txDateIso =
        parsed.date instanceof Date
          ? parsed.date.toISOString()
          : new Date(timestampMs).toISOString();
      const savedTx = await db.transactions.createTransaction({
        amount: parsed.amount!,
        type: parsed.type || "expense",
        categoryId: parsed.type === "transfer" ? undefined : parsed.categoryId,
        budgetId: parsed.budgetId,
        accountId: parsed.accountId || "default_cash",
        toAccountId: parsed.type === "transfer" ? parsed.toAccountId : undefined,
        description: (parsed.entityName || parsed.description || "Bank Transaction").slice(0, 120),
        note: parsed.note || `Auto-captured from ${sender}`,
        date: txDateIso,
        updatedAt: Date.now(),
      }, { useProvidedId: claimedTxId });

      parsed.autoSavedTransactionId = savedTx.id;
      const sanitized: ParsedTransaction = { ...parsed, rawText: "" };
      const customNotifId = `${source}_auto_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await storeSmsTransaction(customNotifId, sanitized);

      const label = parsed.entityName || parsed.description || "Transaction";
      const title =
        decisionTier === "high"
          ? `${titlePrefix}Auto-logged ${parsed.type || "expense"}`
          : `${titlePrefix}Saved - tap to confirm`;
      const body =
        decisionTier === "high"
          ? `${parsed.amount} EGP at ${label}. Use Undo or Change Category if needed.`
          : `${parsed.amount} EGP at ${label} was saved. Tap to verify category or wallet.`;

      await Notifications.scheduleNotificationAsync({
        identifier: customNotifId,
        content: {
          title,
          body,
          categoryIdentifier: SMS_AUTOSAVE_CATEGORY_ID,
          data: {
            type: "sms-autosave",
            transactionId: savedTx.id,
            smsNotifId: customNotifId,
            sender,
          },
          sound: true,
        },
        trigger: null,
      });

      return parsed;
    } catch (saveErr) {
      console.warn("[SmsService] Auto-save failed, falling back to review inbox:", saveErr);
    }
  }

  // Low confidence, possible duplicate, foreign currency, missing category, or fallback ->
  // Persist to SQLite Review Inbox so dismissing the notification NEVER loses the detection!
  try {
    if (DatabaseManager.getInstance().isReady() && parsed.amount && parsed.amount > 0) {
      // C4: dedupe duplicate low-tier proposals by fingerprint identity
      // (amount/type/merchant minute-bucket) without a schema change:
      // pending_proposals has no fingerprint column, so match the stored
      // proposal fields inside the same minute bucket the fingerprint
      // would use. Re-delivery reuses the existing proposal and does not
      // notify again.
      const { minuteBucket } = buildDedupeFingerprint({
        sender,
        reference: parsed.reference,
        amount: parsed.amount,
        type: parsed.type || "expense",
        merchant: parsed.entityName || parsed.description,
        timestampMs,
      });
      const bucketStart = minuteBucket * 60000;
      const proposalDescription = (parsed.entityName || parsed.description || "عملية للمراجعة").slice(0, 120);
      const database = DatabaseManager.getInstance().getDatabase();
      const existingProposal = (await database.getFirstAsync(
        `SELECT id FROM pending_proposals
         WHERE status = 'pending' AND amount = ? AND type = ?
           AND description = ?
           AND COALESCE(wallet_id, '') = COALESCE(?, '')
           AND created_at >= ? AND created_at < ?
         LIMIT 1`,
        [
          normalizeMoney(parsed.amount),
          parsed.type || "expense",
          proposalDescription,
          parsed.accountId || null,
          bucketStart,
          bucketStart + 60000,
        ],
      ).catch(() => null)) as { id?: string } | null;
      if (existingProposal?.id) {
        parsed.proposalId = existingProposal.id;
        return parsed;
      }
      const proposal = await enqueuePendingProposal({
        source,
        parsed,
        possibleDuplicate,
        now: timestampMs,
      });
      parsed.proposalId = proposal.id;
    }
  } catch {
    // Non-fatal in mock environments without SQLite
  }

  // Strip raw SMS plaintext before persisting pending notification payload (Privacy Guardrail #3)
  const sanitizedParsed: ParsedTransaction = { ...parsed, rawText: "" };
  const customNotifId = `${source === "sms" ? "sms" : "appnotif"}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await storeSmsTransaction(customNotifId, sanitizedParsed);

  const notifContent = buildSmsNotificationContent(parsed, wallets);
  const scheduledId = await Notifications.scheduleNotificationAsync({
    identifier: customNotifId,
    content: {
      title: `${titlePrefix}${notifContent.title}`,
      body: notifContent.body,
      data: {
        type: "sms-transaction",
        smsNotifId: customNotifId,
        proposalId: parsed.proposalId || undefined,
      },
      sound: true,
    },
    trigger: null,
  });

  if (scheduledId && scheduledId !== customNotifId) {
    await storeSmsTransaction(scheduledId, sanitizedParsed);
  }
  return parsed;
}

/**
 * Shared handler used by both Headless JS background task and foreground listener.
 */
export async function processIncomingSms(
  message: SmsMessage,
  options?: {
    categories?: { id: string; name: string; type?: string }[];
    budgets?: Record<string, Budget> | Budget[] | null;
    wallets?: WalletAccount[];
  }
): Promise<ParsedTransaction | null> {
  if (!message?.originatingAddress || !message?.body) return null;

  // Deduplicate if both foreground event and HeadlessJS fire for the same SMS
  if (isDuplicateSms(message.originatingAddress, message.body)) {
    return null;
  }

  // Check feature toggle
  const enabled = await getSmsDetectionEnabled();
  if (!enabled) return null;

  // Load user-configured rules from AsyncStorage
  const config = await getSmsConfig();

  // Filter non-bank senders
  if (!isBankSender(message.originatingAddress, config)) {
    return null;
  }

  let categories = options?.categories;
  let budgets = options?.budgets;
  let wallets = options?.wallets;

  if (!categories || categories.length === 0 || !budgets || !wallets || wallets.length === 0) {
    try {
      await DatabaseManager.getInstance().init();
      const [dbCats, dbBudgets, dbWallets] = await Promise.all([
        db.categories.getAllCategories(),
        db.budgets.getAllBudgets(),
        db.wallets.getAllWallets(),
      ]);
      if (!categories || categories.length === 0) {
        categories = dbCats;
      }
      if (!budgets) {
        budgets = dbBudgets;
      }
      if (!wallets || wallets.length === 0) {
        wallets = dbWallets;
      }
    } catch (dbErr) {
      console.warn("[SmsService] Could not query DB for categories/budgets/wallets:", dbErr);
    }
  }

  const analysis = await analyzeSmsMessage({
    sender: message.originatingAddress,
    body: message.body,
    timestamp: message.timestamp,
    categories: categories || [],
    budgets,
    wallets: wallets || [],
    config,
  });

  const parsed = analysis.transaction;
  if (!parsed) return null;

  // Prevent double-notifying if an InstaPay push notification already handled this exact transaction
  if (isCrossChannelDuplicate(parsed, "sms")) {
    return null;
  }

  return finalizeCapturedTransaction({
    source: "sms",
    sender: message.originatingAddress,
    parsed,
    analyzedByAI: analysis.analyzedByAI,
    timestampMs: message.timestamp || Date.now(),
    wallets: wallets || [],
  });
}

/**
 * Shared handler for Android push notifications from financial apps (e.g., InstaPay, Telda, Fawry, Banks).
 * Routes through the exact same learned-rules, dedupe, auto-save, and Review Inbox pipeline as SMS.
 */
export async function processIncomingAppNotification(
  notif: AppNotificationMessage,
  options?: {
    categories?: { id: string; name: string; type?: string }[];
    budgets?: Record<string, Budget> | Budget[] | null;
    wallets?: WalletAccount[];
  }
): Promise<ParsedTransaction | null> {
  if (!notif?.body || (!notif?.appLabel && !notif?.packageName)) return null;

  const senderLabel = (notif.appLabel || notif.packageName).trim().toUpperCase();

  // Deduplicate rapid updates for the exact same app notification
  if (isDuplicateSms(`APP:${senderLabel}`, notif.body)) {
    return null;
  }

  // Respect both master SMS/Notification detection toggle and App Notification sub-toggle
  const enabled = await getSmsDetectionEnabled();
  if (!enabled) return null;

  const config = await getSmsConfig();
  if (config.appNotificationDetectionEnabled === false) {
    return null;
  }

  let categories = options?.categories;
  let budgets = options?.budgets;
  let wallets = options?.wallets;

  if (!categories || categories.length === 0 || !budgets || !wallets || wallets.length === 0) {
    try {
      await DatabaseManager.getInstance().init();
      const [dbCats, dbBudgets, dbWallets] = await Promise.all([
        db.categories.getAllCategories(),
        db.budgets.getAllBudgets(),
        db.wallets.getAllWallets(),
      ]);
      if (!categories || categories.length === 0) categories = dbCats;
      if (!budgets) budgets = dbBudgets;
      if (!wallets || wallets.length === 0) wallets = dbWallets;
    } catch (dbErr) {
      console.warn("[SmsService] Could not query DB for app notification analysis:", dbErr);
    }
  }

  const analysis = await analyzeSmsMessage({
    sender: senderLabel,
    body: notif.body,
    timestamp: notif.timestamp,
    categories: categories || [],
    budgets,
    wallets: wallets || [],
    config,
  });

  const parsed = analysis.transaction;
  if (!parsed) return null;

  // Prevent double-notifying if the bank SMS already fired for this exact transaction
  if (isCrossChannelDuplicate(parsed, "app")) {
    return null;
  }

  return finalizeCapturedTransaction({
    source: "app_notification",
    sender: senderLabel,
    parsed,
    analyzedByAI: analysis.analyzedByAI,
    timestampMs: notif.timestamp || Date.now(),
    wallets: wallets || [],
    titlePrefix: senderLabel === "INSTAPAY" ? "InstaPay: " : "",
  });
}

// ── Main service class ────────────────────────────────────────────────
class SmsService {
  private subscription: EmitterSubscription | null = null;
  private appNotifSubscription: EmitterSubscription | null = null;
  private isListening: boolean = false;

  public isSupported(): boolean {
    return Platform.OS === "android";
  }

  public async isNotificationAccessEnabled(): Promise<boolean> {
    if (Platform.OS !== "android" || !NotificationAccessModule?.isNotificationAccessEnabled) {
      return false;
    }
    try {
      return Boolean(await NotificationAccessModule.isNotificationAccessEnabled());
    } catch {
      return false;
    }
  }

  public async openNotificationAccessSettings(): Promise<boolean> {
    if (Platform.OS !== "android" || !NotificationAccessModule?.openNotificationAccessSettings) {
      return false;
    }
    try {
      await NotificationAccessModule.openNotificationAccessSettings();
      return true;
    } catch {
      return false;
    }
  }

  public async requestPermissions(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    try {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
      ]);
      return (
        granted[PermissionsAndroid.PERMISSIONS.RECEIVE_SMS] ===
        PermissionsAndroid.RESULTS.GRANTED
      );
    } catch (error) {
      console.error("[SmsService] Permission request failed:", error);
      return false;
    }
  }

  public async hasPermissions(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    try {
      return await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.RECEIVE_SMS
      );
    } catch {
      return false;
    }
  }

  public startListening(
    categories: { id: string; name: string }[] = [],
    budgets?: Record<string, Budget> | Budget[] | null
  ): void {
    if (Platform.OS !== "android" || this.isListening) return;
    this.isListening = true;

    this.subscription = DeviceEventEmitter.addListener(
      "onSMSReceived",
      async (message: SmsMessage) => {
        try {
          await processIncomingSms(message, { categories, budgets });
        } catch (error) {
          console.error("[SmsService] Error processing foreground SMS:", error);
        }
      }
    );

    this.appNotifSubscription = DeviceEventEmitter.addListener(
      "onAppNotificationReceived",
      async (notif: AppNotificationMessage) => {
        try {
          await processIncomingAppNotification(notif, { categories, budgets });
        } catch (error) {
          console.error("[SmsService] Error processing foreground app notification:", error);
        }
      }
    );
  }

  public stopListening(): void {
    if (this.subscription) {
      this.subscription.remove();
      this.subscription = null;
    }
    if (this.appNotifSubscription) {
      this.appNotifSubscription.remove();
      this.appNotifSubscription = null;
    }
    this.isListening = false;
  }

  /**
   * Directly process a simulated SMS for testing in-app.
   * Works on any platform / emulator without requiring native SMS broadcasts.
   */
  public async simulateSms(
    message: SmsMessage,
    categories: { id: string; name: string; type?: string }[] = [],
    budgets?: Record<string, Budget> | Budget[] | null,
    wallets?: WalletAccount[],
  ): Promise<{
    success: boolean;
    reason?: string;
    transaction?: ParsedTransaction;
    analyzedByAI?: boolean;
  }> {
    if (!message?.originatingAddress || !message?.body) {
      return { success: false, reason: "Empty SMS message or sender" };
    }

    const config = await getSmsConfig();

    if (!isBankSender(message.originatingAddress, config)) {
      return {
        success: false,
        reason: `Sender "${message.originatingAddress}" is not a recognized bank`,
      };
    }

    let resolvedWallets = wallets;
    if (!resolvedWallets || resolvedWallets.length === 0) {
      try {
        await DatabaseManager.getInstance().init();
        resolvedWallets = await db.wallets.getAllWallets();
      } catch {
        resolvedWallets = [];
      }
    }

    const analysis = await analyzeSmsMessage({
      sender: message.originatingAddress,
      body: message.body,
      timestamp: message.timestamp,
      categories,
      budgets,
      wallets: resolvedWallets || [],
      config,
    });

    const parsed = analysis.transaction;
    if (!parsed) {
      return {
        success: false,
        reason:
          analysis.rejectedReason ||
          "Message was ignored (e.g. OTP, promo, or unparsed)",
        analyzedByAI: analysis.analyzedByAI,
      };
    }

    const sanitizedSimParsed: ParsedTransaction = { ...parsed, rawText: "" };
    const customNotifId = `sms_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await storeSmsTransaction(customNotifId, sanitizedSimParsed);

    const notifContent = buildSmsNotificationContent(parsed, resolvedWallets || []);

    const notifId = await Notifications.scheduleNotificationAsync({
      identifier: customNotifId,
      content: {
        title: notifContent.title,
        body: notifContent.body,
        data: {
          type: "sms-transaction",
          smsNotifId: customNotifId,
        },
        sound: true,
      },
      trigger: null,
    });

    if (notifId && notifId !== customNotifId) {
      await storeSmsTransaction(notifId, sanitizedSimParsed);
    }

    return {
      success: true,
      transaction: parsed,
      analyzedByAI: analysis.analyzedByAI,
    };
  }
}

export const smsService = new SmsService();

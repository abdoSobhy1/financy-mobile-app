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
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { matchCategoryBilingual } from "../../transactions/services/pendingCaptureService";
import {
  buildDedupeFingerprint,
  checkAndRecordDedupe,
  enqueuePendingProposal,
  inspectDedupeStatus,
  normalizeMerchantKeyword,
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
const recentParsedTransactions = new Map<string, { ts: number; channel: string; type: string; amount: string; merchant: string }>();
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
  for (const [key, entry] of recentParsedTransactions.entries()) {
    if (now - entry.ts > CROSS_CHANNEL_DEDUP_MS) {
      recentParsedTransactions.delete(key);
    }
  }
  const otherChannel = sourceChannel === "sms" ? "app" : "sms";
  // Include merchant: amount+type alone silently dropped a genuinely
  // different same-amount transaction from the other channel. Fail-open
  // (two dismissible pending rows) beats invisible loss. Token overlap
  // handles channel-specific prefixes around the same counterparty
  // (e.g. app "KARIM ADEL" vs SMS "تحويل لحظي إلى KARIM ADEL").
  const merchant = normalizeMerchantKeyword(`${tx.entityName || ""} ${tx.description || ""}`);
  const amount = Number(tx.amount).toFixed(2);
  const generic = new Set(["bank", "transfer", "transaction", "purchase", "card", "instapay", "تحويل", "لحظي", "انستاباي", "إنستاباي", "خصم", "sent", "received"]);
  const tokens = new Set(merchant.split(" ").filter((t) => t.length >= 3 && !generic.has(t)));
  let duplicate = false;
  for (const entry of recentParsedTransactions.values()) {
    if (entry.channel !== otherChannel || entry.type !== tx.type || entry.amount !== amount) continue;
    if (!merchant && !entry.merchant) { duplicate = true; break; }
    if (merchant && entry.merchant && merchant === entry.merchant) { duplicate = true; break; }
    const otherTokens = entry.merchant.split(" ").filter((t) => t.length >= 3 && !generic.has(t));
    if (otherTokens.some((t) => tokens.has(t))) { duplicate = true; break; }
  }
  recentParsedTransactions.set(
    `${sourceChannel}::${tx.type}::${amount}::${merchant}::${now}`,
    { ts: now, channel: sourceChannel, type: tx.type, amount, merchant },
  );
  return duplicate;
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
  categories?: Array<{ id: string; name: string; type?: string; deleted?: boolean }>;
  budgets?: Record<string, Budget> | Budget[] | null;
  titlePrefix?: string;
}): Promise<ParsedTransaction | null> {
  const {
    source,
    sender,
    parsed,
    analyzedByAI,
    timestampMs,
    wallets,
    categories,
    budgets,
    titlePrefix = "",
  } = params;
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

  // Fallback bilingual category match (e.g. UBER / مواصلات -> Transport)
  if (parsed.type !== "transfer" && !parsed.categoryId) {
    const catList =
      categories && categories.length > 0
        ? categories
        : await db.categories.getAllCategories().catch(() => []);
    const fallbackCatId = matchCategoryBilingual(
      merchantLookup || "",
      catList,
      parsed.type === "income" ? "income" : "expense",
    );
    if (fallbackCatId) parsed.categoryId = fallbackCatId;
  }

  // Pre-fill matching budget so the Pending review screen already has category,
  // wallet, and budget filled in before the user confirms or discards.
  if (parsed.type !== "transfer" && parsed.categoryId && !parsed.budgetId) {
    const budgetList =
      budgets != null
        ? Array.isArray(budgets)
          ? budgets
          : Object.values(budgets)
        : await db.budgets.getAllBudgets().catch(() => []);
    const matched = findMatchingBudgetForCategory(
      budgetList.filter((b: any) => b && !b.deleted),
      parsed.categoryId,
    );
    if (matched) parsed.budgetId = matched.id;
  }

  // Owner preference: ALL SMS & bank/InstaPay notifications route strictly to
  // Pending Review (pending_proposals) — never auto-saving directly to transactions.
  // Only send "pending-review" after a verified insert; if DB is not ready or
  // insert fails, fall back to a prefilled manual AddTransaction notification so
  // the capture is never silently lost.
  let persistedToPending = false;
  try {
    if (DatabaseManager.getInstance().isReady() && parsed.amount && parsed.amount > 0) {
      const database = DatabaseManager.getInstance().getDatabase();
      const normRef = (parsed.reference || "").trim();
      if (normRef) {
        const existingByRef = (await database.getFirstAsync(
          `SELECT id FROM pending_proposals
           WHERE reference = ? AND amount = ? AND type = ? AND status = 'pending'
           LIMIT 1`,
          [normRef, normalizeMoney(parsed.amount), parsed.type || "expense"],
        ).catch(() => null)) as { id?: string } | null;
        if (existingByRef?.id) {
          return null;
        }
      }

      const { minuteBucket } = buildDedupeFingerprint({
        sender,
        reference: parsed.reference,
        amount: parsed.amount,
        type: parsed.type || "expense",
        merchant: parsed.entityName || parsed.description,
        timestampMs,
      });
      const bucketStart = minuteBucket * 60000;
      const proposalDescription = (parsed.entityName || parsed.description || "Transaction for review").slice(0, 120);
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
      persistedToPending = true;
    }
  } catch (err) {
    console.warn("[SmsService] Pending insert failed; falling back to manual prefill notification:", err);
  }

  // Strip raw SMS plaintext before persisting fallback manual-add payload (Privacy Guardrail #3).
  // Only store sms_tx_* when pending insert did NOT persist; pending-review notifications
  // read exclusively from pending_proposals so stale taps after in-app confirm can never
  // fall back to a prefilled manual-add duplicate.
  const sanitizedParsed: ParsedTransaction = { ...parsed, rawText: "" };
  const customNotifId = `${source === "sms" ? "sms" : "appnotif"}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (!persistedToPending) {
    await storeSmsTransaction(customNotifId, sanitizedParsed);
  }

  const notifContent = buildSmsNotificationContent(parsed, wallets);
  const scheduledId = await Notifications.scheduleNotificationAsync({
    identifier: customNotifId,
    content: {
      title: `${titlePrefix}${notifContent.title}`,
      body: notifContent.body,
      data: persistedToPending
        ? {
            type: "pending-review",
            proposalId: parsed.proposalId,
          }
        : {
            type: "sms-transaction",
            smsNotifId: customNotifId,
            fallbackManualAdd: true,
          },
      sound: true,
    },
    trigger: null,
  });

  if (!persistedToPending && scheduledId && scheduledId !== customNotifId) {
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
    categories: categories || [],
    budgets,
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
    categories: categories || [],
    budgets,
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

    // Sandbox captures are previews only: flag every layer so the tap can
    // never reach manual-add save, learned rules, or dedupe claims (a test
    // fire previously burned the dedupe fingerprint of the genuine SMS).
    const simulatedParsed: ParsedTransaction = { ...parsed, rawText: "", simulated: true };
    const customNotifId = `sms_sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await storeSmsTransaction(customNotifId, simulatedParsed);

    const notifContent = buildSmsNotificationContent(parsed, resolvedWallets || []);

    const notifId = await Notifications.scheduleNotificationAsync({
      identifier: customNotifId,
      content: {
        title: `Test: ${notifContent.title}`,
        body: notifContent.body,
        data: {
          type: "sms-transaction",
          smsNotifId: customNotifId,
          simulated: true,
        },
        sound: true,
      },
      trigger: null,
    });

    if (notifId && notifId !== customNotifId) {
      await storeSmsTransaction(notifId, simulatedParsed);
    }

    return {
      success: true,
      transaction: simulatedParsed,
      analyzedByAI: analysis.analyzedByAI,
    };
  }
}

export const smsService = new SmsService();

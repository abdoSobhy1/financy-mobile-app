import { NativeModules, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { endOfDay, startOfDay, subDays } from "date-fns";
import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import { offlineFirstSync } from "../../../infrastructure/sync/OfflineFirstSync";
import {
  emitTransactionWrite,
  registerTransactionWriteListener,
} from "../../transactions/repositories/transactionsRepository";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { Category, Transaction, WalletAccount } from "../../../shared/types";
import {
  calculateSafeToSpend,
  formatCompactNumber,
  fromMinorUnits,
  generateId,
  getCurrencySymbol,
  getDateRangeForBillingPeriod,
  normalizeMoney,
  sumMoney,
  toMinorUnits,
} from "../../../shared/utils";
import {
  deriveAccentDesignTokens,
  getContrastText,
  hexToRgb,
  hslToHex,
  rgbToHsl,
} from "../../../shared/utils/colors";

export interface WidgetColorPalette {
  surface: string;
  textPrimary: string;
  textSecondary: string;
  accentPrimary: string;
  onAccentPrimary: string;
  accentContainer: string;
  onAccentContainer: string;
  undoBg: string;
  undoText: string;
  undoBtnBg: string;
  undoBtnText: string;
}

export interface WidgetThemeSnapshot {
  /** Selected Financy preset hex, or null when Material 3 Dynamic wallpaper color is active. */
  accentSeed: string | null;
  light?: WidgetColorPalette;
  dark?: WidgetColorPalette;
}

const ACCENT_STORAGE_KEY = "financy_theme_accent_v1";

/**
 * Derives clean Material 3 tonal Light & Dark widget palettes from a custom Financy
 * accent seed hex so the home-screen widget matches in-app accent presets (Cobalt,
 * Violet, Rose, Amber, Cyan, Emerald). When accentSeed is null, Android 12+ Material You
 * native system_* colors are used directly without overrides.
 */
export function buildWidgetThemePalette(accentSeed: string): {
  light: WidgetColorPalette;
  dark: WidgetColorPalette;
} {
  const { h, s } = rgbToHsl(hexToRgb(accentSeed));
  const sat = Math.min(82, Math.max(48, s));
  const neutralSat = Math.min(24, Math.max(10, Math.round(s * 0.25)));
  const darkTokens = deriveAccentDesignTokens(accentSeed, true);
  const lightTokens = deriveAccentDesignTokens(accentSeed, false);

  const lightAccentPrimary = lightTokens.glow.accentVibrant;
  const lightAccentContainer = hslToHex({ h, s: Math.min(72, Math.max(38, sat)), l: 90 });
  const lightOnAccentContainer = hslToHex({ h, s: Math.min(78, sat), l: 22 });

  const darkAccentPrimary = hslToHex({ h, s: Math.min(84, Math.max(58, sat)), l: 74 });
  const darkAccentContainer = hslToHex({ h, s: Math.min(54, Math.max(30, Math.round(sat * 0.65))), l: 24 });
  const darkOnAccentContainer = hslToHex({ h, s: Math.min(86, Math.max(56, sat)), l: 88 });

  return {
    light: {
      surface: hslToHex({ h, s: neutralSat, l: 96 }),
      textPrimary: "#0F172A",
      textSecondary: "#5A677B",
      accentPrimary: lightAccentPrimary,
      onAccentPrimary: getContrastText(lightAccentPrimary),
      accentContainer: lightAccentContainer,
      onAccentContainer: lightOnAccentContainer,
      undoBg: "#1E293B",
      undoText: "#F8FAFC",
      undoBtnBg: darkAccentPrimary,
      undoBtnText: getContrastText(darkAccentPrimary),
    },
    dark: {
      surface: darkTokens.glow.canvasBase,
      textPrimary: "#F8FAFC",
      textSecondary: hslToHex({ h, s: Math.min(18, neutralSat), l: 68 }),
      accentPrimary: darkAccentPrimary,
      onAccentPrimary: getContrastText(darkAccentPrimary),
      accentContainer: darkAccentContainer,
      onAccentContainer: darkOnAccentContainer,
      undoBg: "#E2E8F0",
      undoText: "#0F172A",
      undoBtnBg: lightAccentPrimary,
      undoBtnText: getContrastText(lightAccentPrimary),
    },
  };
}

export interface WidgetCategoryChip {
  id: string;
  name: string;
  icon: string;
  typicalAmount?: number;
}

export interface WidgetSnapshot {
  todaySpent: number;
  todaySpentFormatted: string;
  safeToSpend: number;
  safeToSpendFormatted: string;
  remainingBudget: number;
  daysLeftInPeriod: number;
  cashBalance: number;
  cashBalanceFormatted: string;
  hasCashWallet: boolean;
  cashWalletId: string | null;
  cashWalletName: string;
  currencyCode: string;
  currencyShortLabel: string;
  useArabicIndic: boolean;
  presetAmounts: number[];
  topCategories: WidgetCategoryChip[];
  updatedAt: number;
  dateKey: string;
  /** Mirrors the dashboard hide-balances toggle; native render masks amounts. */
  hideBalances: boolean;
  /** Custom in-app accent theme palettes; accentSeed=null defers to native Material You. */
  theme?: WidgetThemeSnapshot;
}

/** A widget amount/category selection older than this must never log. */
export const WIDGET_SELECTION_TTL_MS = 60_000;

export function isWidgetSelectionFresh(
  selectedAtMs: number | null | undefined,
  nowMs: number,
): boolean {
  return (
    typeof selectedAtMs === "number" &&
    selectedAtMs > 0 &&
    nowMs - selectedAtMs <= WIDGET_SELECTION_TTL_MS
  );
}

export interface WidgetQuickLogInput {
  amount: number | string;
  categoryId?: string;
  categoryName?: string;
  idempotencyKey?: string;
  now?: Date;
}

export interface WidgetQuickLogResult {
  ok: boolean;
  debounced?: boolean;
  error?: "NO_CASH_WALLET" | "INVALID_AMOUNT" | "PERSIST_FAILED";
  transactionId?: string;
  amount?: number;
  amountFormatted?: string;
  categoryName?: string;
  snapshot?: WidgetSnapshot;
}

export const DEFAULT_CASH_WIDGET_CATEGORIES: ReadonlyArray<{
  fallbackId: string;
  name: string;
  icon: string;
  matchTokens: string[];
}> = [
  { fallbackId: "widget_default_food", name: "Food", icon: "fast-food", matchTokens: ["food", "dining", "restaurant", "أكل", "اكل", "طعام", "مطعم", "غداء", "فطار"] },
  { fallbackId: "widget_default_transport", name: "Transport", icon: "car", matchTokens: ["transport", "uber", "taxi", "fuel", "مواصلات", "نقل", "أوبر", "بنزين", "تاكسي"] },
  { fallbackId: "widget_default_coffee", name: "Coffee", icon: "cafe", matchTokens: ["coffee", "cafe", "drinks", "قهوة", "قهوه", "كافيه", "مشروبات", "شاي"] },
  { fallbackId: "widget_default_shopping", name: "Shopping", icon: "cart", matchTokens: ["shopping", "groceries", "market", "مشتريات", "تسوق", "سوبر ماركت", "بقالة"] },
];

export const DEFAULT_WIDGET_AMOUNTS = [20, 50, 100];
export const WIDGET_SEEDED_AMOUNTS_KEY = "@financy_widget_seeded_amounts_v1";

const DOUBLE_TAP_DEBOUNCE_MS = 1500;
let lastQuickLogGuard: { key: string; timestamp: number; transactionId: string } | null = null;
let pendingWidgetRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let suppressWriteListenerRefreshCount = 0;

export function resetWidgetDebounceForTests(): void {
  lastQuickLogGuard = null;
}

function getLocalDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getShortCurrencyLabel(currencyCode: string): string {
  const upper = (currencyCode || "EGP").toUpperCase();
  if (upper === "EGP" || upper === "SAR" || upper === "AED") return upper;
  return getCurrencySymbol(upper).trim();
}

export function findPrimaryCashWallet(wallets: WalletAccount[]): WalletAccount | null {
  const eligible = wallets.filter((w) => w && !w.deleted && !w.archived && !w.isSecret);
  return (
    eligible.find((w) => w.type === "cash" && w.id === "default_cash") ||
    eligible.find((w) => w.type === "cash") ||
    eligible.find((w) => w.id === "default_cash") ||
    null
  );
}

function resolveTopCategoriesForWidget(
  topCashRows: Array<{ categoryId: string; count: number; avgAmount: number }>,
  allCategories: Category[],
): WidgetCategoryChip[] {
  const expenseCategories = allCategories.filter((c) => c && !c.deleted && c.type === "expense");
  const byId = new Map(expenseCategories.map((c) => [c.id, c]));
  const picked: WidgetCategoryChip[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();

  for (const row of topCashRows) {
    if (picked.length >= 4) break;
    const cat = byId.get(row.categoryId);
    if (cat && !usedIds.has(cat.id)) {
      picked.push({
        id: cat.id,
        name: cat.name,
        icon: cat.icon || "pricetag",
        typicalAmount: row.avgAmount > 0 ? row.avgAmount : undefined,
      });
      usedIds.add(cat.id);
      usedNames.add(cat.name.trim().toLowerCase());
    }
  }

  for (const def of DEFAULT_CASH_WIDGET_CATEGORIES) {
    if (picked.length >= 4) break;
    const matched = expenseCategories.find((c) => {
      if (usedIds.has(c.id)) return false;
      const lower = c.name.toLowerCase();
      return def.matchTokens.some((tok) => lower.includes(tok.toLowerCase()));
    });
    if (matched) {
      picked.push({
        id: matched.id,
        name: matched.name,
        icon: matched.icon || def.icon,
      });
      usedIds.add(matched.id);
      usedNames.add(matched.name.trim().toLowerCase());
    } else if (!usedNames.has(def.name.toLowerCase())) {
      picked.push({
        id: def.fallbackId,
        name: def.name,
        icon: def.icon,
      });
      usedNames.add(def.name.toLowerCase());
    }
  }

  return picked.slice(0, 4);
}

/**
 * Computes the exact Android Widget snapshot using the same SQL aggregates,
 * billing cycle, safe-to-spend math, and secret/archived wallet exclusions as Dashboard.
 */
export async function computeWidgetSnapshot(now: Date = new Date()): Promise<WidgetSnapshot> {
  await DatabaseManager.getInstance().init();

  const [settings, allWallets, allBudgets, allCategories] = await Promise.all([
    db.settings.getSettings().catch(() => null),
    db.wallets.getAllWallets(),
    db.budgets.getAllBudgets(),
    db.categories.getAllCategories(),
  ]);

  const billingStartDay = settings?.billingPeriodStartDay ?? 1;
  const currencyCode = (settings?.currency || "EGP").toUpperCase();
  const useArabicIndic = Boolean((settings as any)?.language === "ar" && (settings as any)?.useArabicIndicDigits);
  const currentRange = getDateRangeForBillingPeriod(billingStartDay, now);
  const prevRange = getDateRangeForBillingPeriod(billingStartDay, subDays(currentRange.start, 1));

  const activeBudgets = allBudgets.filter((b) => b && !b.deleted);
  const aggregates = await db.transactions.getDashboardAggregates({
    startIso: currentRange.start.toISOString(),
    endIso: currentRange.end.toISOString(),
    prevStartIso: prevRange.start.toISOString(),
    prevEndIso: prevRange.end.toISOString(),
    todayStartIso: startOfDay(now).toISOString(),
    todayEndIso: endOfDay(now).toISOString(),
    wallets: allWallets,
    budgets: activeBudgets.map((b) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
  });

  const cashWallet = findPrimaryCashWallet(allWallets);
  const cashBalance = cashWallet
    ? normalizeMoney(aggregates.walletBalances[cashWallet.id] ?? cashWallet.initialBalance ?? 0)
    : 0;

  const daysLeftInPeriod = Math.max(
    1,
    Math.ceil((currentRange.end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)),
  );
  const totalBudget = sumMoney(activeBudgets, (b) => b.amount);
  const safe = calculateSafeToSpend({
    totalBudget,
    budgetedExpenses: aggregates.budgetedExpenses,
    netBalance: aggregates.balance,
    daysLeftInPeriod,
  });

  const topCashRows = cashWallet
    ? await db.transactions.getTopCashCategoryIds(cashWallet.id, 4)
    : [];
  const topCategories = resolveTopCategoriesForWidget(topCashRows, allCategories);

  const todaySpent = normalizeMoney(aggregates.todayExpenses);
  const [hideBalancesRaw, savedAccentRaw] = await Promise.all([
    AsyncStorage.getItem("dashboardHideBalances").catch(() => null),
    AsyncStorage.getItem(ACCENT_STORAGE_KEY).catch(() => null),
  ]);
  const hideBalances = hideBalancesRaw === "true";
  const accentSeed =
    savedAccentRaw && /^#[\da-f]{6}$/i.test(savedAccentRaw.trim())
      ? savedAccentRaw.trim()
      : null;
  const theme: WidgetThemeSnapshot = accentSeed
    ? { accentSeed, ...buildWidgetThemePalette(accentSeed) }
    : { accentSeed: null };

  // Use history-seeded frequent cash amounts ONLY until real widget quick-log usage exists
  let presetAmounts = [...DEFAULT_WIDGET_AMOUNTS];
  try {
    const database = DatabaseManager.getInstance().getDatabase();
    const usageRow = (await database.getFirstAsync(
      "SELECT COUNT(*) AS cnt FROM capture_dedupe WHERE source = 'widget'",
    )) as { cnt?: number } | null;
    if (Number(usageRow?.cnt ?? 0) === 0) {
      const AsyncStorage = require("@react-native-async-storage/async-storage").default;
      const seededRaw = await AsyncStorage.getItem(WIDGET_SEEDED_AMOUNTS_KEY);
      if (seededRaw) {
        const parsed = JSON.parse(seededRaw);
        if (
          Array.isArray(parsed) &&
          parsed.length >= 3 &&
          parsed.every((n: any) => typeof n === "number" && Number.isFinite(n) && n > 0)
        ) {
          presetAmounts = parsed.slice(0, 3);
        }
      }
    }
  } catch {
    // Non-fatal fallback to defaults
  }

  return {
    todaySpent,
    todaySpentFormatted: formatCompactNumber(todaySpent, { useArabicIndic, maxCompact: true }),
    safeToSpend: safe.dailySafeToSpend,
    safeToSpendFormatted: formatCompactNumber(safe.dailySafeToSpend, { useArabicIndic, maxCompact: true }),
    remainingBudget: safe.remainingBudget,
    daysLeftInPeriod,
    cashBalance,
    cashBalanceFormatted: formatCompactNumber(cashBalance, { useArabicIndic, maxCompact: true }),
    hasCashWallet: Boolean(cashWallet),
    cashWalletId: cashWallet?.id ?? null,
    cashWalletName: cashWallet?.name ?? "Cash",
    currencyCode,
    currencyShortLabel: getShortCurrencyLabel(currencyCode),
    useArabicIndic,
    presetAmounts,
    topCategories,
    updatedAt: now.getTime(),
    dateKey: getLocalDateKey(now),
    hideBalances,
    theme,
  };
}

/**
 * Computes and pushes the latest snapshot to the native Android AppWidget bridge.
 */
export async function syncWidgetSnapshot(now: Date = new Date()): Promise<WidgetSnapshot> {
  const snapshot = await computeWidgetSnapshot(now);
  try {
    if (Platform.OS === "android") {
      await NativeModules.WidgetBridgeModule?.updateWidgetSnapshot?.(JSON.stringify(snapshot));
    }
  } catch (err) {
    console.warn("[WidgetDataService] Native widget update skipped:", err);
  }
  return snapshot;
}

/**
 * Atomic 2-tap cash expense write executed directly from the Android Home Widget
 * (via HeadlessJS — app never opens). Enforces double-tap debounce, cash wallet check,
 * SQLite + sync_log outbox persistence, and immediate widget update with 10s Undo banner.
 */
export async function handleWidgetQuickLog(
  input: WidgetQuickLogInput,
): Promise<WidgetQuickLogResult> {
  const now = input.now || new Date();
  const amountMinor = toMinorUnits(input.amount);
  if (amountMinor <= 0) {
    return { ok: false, error: "INVALID_AMOUNT" };
  }
  const amount = fromMinorUnits(amountMinor);

  const guardKey = `${amountMinor}::${(input.categoryId || input.categoryName || "").trim().toLowerCase()}`;
  const nowMs = now.getTime();
  const idempotencyKey = (input.idempotencyKey || "").trim();
  if (
    !idempotencyKey &&
    lastQuickLogGuard &&
    lastQuickLogGuard.key === guardKey &&
    nowMs - lastQuickLogGuard.timestamp <= DOUBLE_TAP_DEBOUNCE_MS
  ) {
    const snapshot = await computeWidgetSnapshot(now);
    return {
      ok: true,
      debounced: true,
      transactionId: lastQuickLogGuard.transactionId,
      amount,
      amountFormatted: formatCompactNumber(amount, { useArabicIndic: snapshot.useArabicIndic }),
      categoryName: input.categoryName,
      snapshot,
    };
  }

  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const [allWallets, allCategories, allBudgets] = await Promise.all([
    db.wallets.getAllWallets(),
    db.categories.getAllCategories(),
    db.budgets.getAllBudgets(),
  ]);

  const cashWallet = findPrimaryCashWallet(allWallets);
  if (!cashWallet) {
    const snapshot = await syncWidgetSnapshot(now);
    // Visible feedback on the widget itself, never a silent no-op tap.
    try {
      if (Platform.OS === "android") {
        await NativeModules.WidgetBridgeModule?.showWidgetMessage?.(
          "Add a Cash wallet first",
          JSON.stringify(snapshot),
        );
      }
    } catch {
      // Non-fatal in headless / test environments
    }
    return { ok: false, error: "NO_CASH_WALLET", snapshot };
  }

  // Resolve category (match by ID, by name, or create fallback cash category cleanly)
  const activeExpenseCats = allCategories.filter((c) => c && !c.deleted && c.type === "expense");
  let resolvedCategory =
    (input.categoryId ? activeExpenseCats.find((c) => c.id === input.categoryId) : undefined) ||
    (input.categoryName
      ? activeExpenseCats.find(
          (c) => c.name.trim().toLowerCase() === input.categoryName!.trim().toLowerCase(),
        )
      : undefined);

  if (!resolvedCategory) {
    const fallbackName = (input.categoryName || "Shopping").trim();
    const fallbackDef = DEFAULT_CASH_WIDGET_CATEGORIES.find(
      (d) =>
        d.fallbackId === input.categoryId ||
        d.name.toLowerCase() === fallbackName.toLowerCase(),
    );
    resolvedCategory = await db.categories.createCategory({
      name: fallbackName,
      type: "expense",
      color: "teal",
      icon: fallbackDef?.icon || "pricetag",
      entryCount: 0,
      updatedAt: nowMs,
    });
  }

  const activeBudgets = allBudgets.filter((b) => b && !b.deleted);
  const matchedBudget = findMatchingBudgetForCategory(activeBudgets, resolvedCategory.id);

  // Reserve debounce key before async write so concurrent rapid taps are also caught
  const tempTxGuard = { key: guardKey, timestamp: nowMs, transactionId: "pending" };
  lastQuickLogGuard = tempTxGuard;

  suppressWriteListenerRefreshCount += 1;
  try {
    const txId = generateId();
    const createdAt = now.toISOString();
    const newTx: Transaction = {
      id: txId,
      amount,
      type: "expense",
      categoryId: resolvedCategory.id,
      budgetId: matchedBudget?.id,
      accountId: cashWallet.id,
      description: resolvedCategory.name,
      note: "Quick log from widget",
      date: createdAt,
      createdAt,
      updatedAt: nowMs,
    };

    let duplicateTxId: string | null = null;

    // Single atomic SQLite transaction: idempotency check + transaction INSERT + category entry_count + sync_log outbox
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      if (idempotencyKey) {
        const fingerprint = `widget::${idempotencyKey}`;
        const dedupeRes: any = await database.runAsync(
          `INSERT OR IGNORE INTO capture_dedupe
            (fingerprint, source, transaction_id, amount_minor, merchant_norm, minute_bucket, created_at)
           VALUES (?, 'widget', ?, ?, ?, ?, ?)`,
          [
            fingerprint,
            txId,
            amountMinor,
            resolvedCategory.name.toLowerCase(),
            Math.floor(nowMs / 60000),
            nowMs,
          ],
        );
        const insertedChanges = Number(dedupeRes?.changes ?? 0);
        if (insertedChanges === 0) {
          const existing = (await database.getFirstAsync(
            `SELECT transaction_id FROM capture_dedupe WHERE fingerprint = ?`,
            [fingerprint],
          )) as { transaction_id?: string } | null;
          duplicateTxId = existing?.transaction_id || "already_logged";
          await database.execAsync("ROLLBACK;");
        }
      }

      if (!duplicateTxId) {
        await database.runAsync(
          `INSERT INTO transactions (
            id, amount, type, category_id, budget_id, account_id, to_account_id, receipt_uri,
            description, date, note, linked_debt_payment_id, created_at, duplicated_at, sync_updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, NULL, ?)`,
          [
            txId,
            amount,
            "expense",
            resolvedCategory.id,
            matchedBudget?.id || null,
            cashWallet.id,
            resolvedCategory.name,
            createdAt,
            "Quick log from widget",
            createdAt,
            nowMs,
          ],
        );

        await database.runAsync(
          "UPDATE categories SET entry_count = entry_count + 1 WHERE id = ?",
          [resolvedCategory.id],
        );

        await offlineFirstSync.writeSyncLogInTransaction(
          database,
          "transactions",
          txId,
          "insert",
          newTx,
        );

        await database.execAsync("COMMIT;");
      }
    } catch (txErr) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw txErr;
    }

    if (duplicateTxId) {
      const snapshot = await computeWidgetSnapshot(now);
      return {
        ok: true,
        debounced: true,
        transactionId: duplicateTxId,
        amount,
        amountFormatted: formatCompactNumber(amount, { useArabicIndic: snapshot.useArabicIndic }),
        categoryName: resolvedCategory.name,
        snapshot,
      };
    }

    offlineFirstSync.triggerBackgroundSync();
    emitTransactionWrite({ action: "create", id: txId, transaction: newTx });
    const created = newTx;

    lastQuickLogGuard = { key: guardKey, timestamp: nowMs, transactionId: created.id };
    // Learn the capture pattern (category/amount/hour) from widget logs.
    // Description is the category name, so no merchant rule is learned.
    // Lazy require: learningRulesService imports this module.
    try {
      const { recordCapturePattern } = require("../../transactions/services/learningRulesService");
      recordCapturePattern({
        categoryId: resolvedCategory.id,
        amount,
        date: now,
      }).catch(() => {});
    } catch {
      // Non-fatal in headless/test environments
    }
    try {
      const { store } = require("../../../app/store");
      const { invalidateTransactions } = require("../../transactions/store/transactionsSlice");
      store.dispatch(invalidateTransactions());
    } catch {
      // Safe no-op in isolated headless/unit test environments
    }

    const snapshot = await computeWidgetSnapshot(now);
    const amountFormatted = formatCompactNumber(amount, {
      useArabicIndic: snapshot.useArabicIndic,
    });

    try {
      if (Platform.OS === "android") {
        await NativeModules.WidgetBridgeModule?.showWidgetConfirmation?.(
          created.id,
          `${amountFormatted} ${snapshot.currencyShortLabel}`,
          resolvedCategory.name,
          JSON.stringify(snapshot),
          idempotencyKey || null,
        );
      }
    } catch {
      // Non-fatal in headless / test environments
    }

    return {
      ok: true,
      transactionId: created.id,
      amount,
      amountFormatted,
      categoryName: resolvedCategory.name,
      snapshot,
    };
  } catch (err) {
    if (lastQuickLogGuard === tempTxGuard) {
      lastQuickLogGuard = null;
    }
    console.error("[WidgetDataService] Failed to persist widget cash log:", err);
    return { ok: false, error: "PERSIST_FAILED" };
  } finally {
    suppressWriteListenerRefreshCount = Math.max(0, suppressWriteListenerRefreshCount - 1);
  }
}

/**
 * Drains the durable native pending widget queue safely:
 * - Peeks without deleting so a failed drain never loses an expense
 * - Uses each entry's idempotencyKey inside the SQLite transaction so concurrent
 *   headless + foreground execution can never insert duplicates
 * - Acknowledges (removes) each entry ONLY after persistence succeeds.
 */
export async function drainPendingWidgetLogs(
  bridge: {
    getPendingWidgetLogs?: () => Promise<string | null>;
    acknowledgePendingWidgetLog?: (key: string) => Promise<boolean>;
  } = NativeModules.WidgetBridgeModule || {},
): Promise<{ processed: number; failed: number; dropped: number; noCashWallet: number }> {
  let processed = 0;
  let failed = 0;
  let dropped = 0;
  let noCashWallet = 0;
  if (typeof bridge.getPendingWidgetLogs !== "function") {
    return { processed, failed, dropped, noCashWallet };
  }
  const raw = await bridge.getPendingWidgetLogs();
  if (!raw || typeof raw !== "string") return { processed, failed, dropped, noCashWallet };

  let entries: Array<{
    idempotencyKey?: string;
    amount?: number;
    categoryId?: string;
    categoryName?: string;
  }> = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    return { processed, failed, dropped, noCashWallet };
  }

  for (const item of entries) {
    const amount = Number(item?.amount || 0);
    const key = String(item?.idempotencyKey || "").trim();
    if (amount <= 0 || !Number.isFinite(amount)) {
      // 0.3: invalid entries are acked/dropped (keyless ones too — native
      // ack("") removes one keyless entry) instead of retrying forever.
      dropped += 1;
      console.warn(
        "[WidgetDataService] Dropping invalid pending widget log (amount:",
        item?.amount,
        ")",
      );
      await bridge.acknowledgePendingWidgetLog?.(key).catch(() => {});
      continue;
    }
    const res = await handleWidgetQuickLog({
      amount,
      categoryId: item?.categoryId,
      categoryName: item?.categoryName,
      idempotencyKey: key || undefined,
    });
    if (res.ok) {
      processed += 1;
      // 0.3: ack keyless legacy entries too (ack("") removes one keyless
      // entry natively); otherwise they re-log on every drain forever.
      await bridge.acknowledgePendingWidgetLog?.(key).catch(() => {});
    } else if (res.error === "INVALID_AMOUNT") {
      dropped += 1;
      console.warn("[WidgetDataService] Dropping invalid pending widget log:", item);
      await bridge.acknowledgePendingWidgetLog?.(key).catch(() => {});
    } else {
      failed += 1;
      if (res.error === "NO_CASH_WALLET") noCashWallet += 1;
      // Leave entry in queue so next retry can recover it; the caller
      // surfaces noCashWallet to the user instead of failing silently.
    }
  }
  return { processed, failed, dropped, noCashWallet };
}


/**
 * B7: clears the native widget snapshot, selection, undo banner, and pending
 * quick-log queue (sign-out / account switch). No-op off Android.
 */
export async function clearNativeWidgetState(): Promise<void> {
  lastQuickLogGuard = null;
  if (Platform.OS !== "android") return;
  try {
    await NativeModules.WidgetBridgeModule?.clearWidgetState?.();
  } catch (err) {
    console.warn("[WidgetDataService] Native widget clear skipped:", err);
  }
}

/**
 * Deletes the transaction just logged via the widget and restores widget numbers.
 */
export async function handleWidgetUndo(
  transactionId: string,
  now: Date = new Date(),
): Promise<{ ok: boolean; snapshot: WidgetSnapshot }> {
  await DatabaseManager.getInstance().init();
  let deleted = false;
  suppressWriteListenerRefreshCount += 1;
  try {
    if (transactionId) {
      try {
        await db.transactions.deleteTransaction(transactionId);
        deleted = true;
        if (lastQuickLogGuard?.transactionId === transactionId) {
          lastQuickLogGuard = null;
        }
        try {
          const { store } = require("../../../app/store");
          const { invalidateTransactions } = require("../../transactions/store/transactionsSlice");
          store.dispatch(invalidateTransactions());
        } catch {
          // Safe no-op in isolated headless/unit test environments
        }
      } catch (err) {
        console.warn("[WidgetDataService] Undo target already removed:", err);
      }
    }

    const snapshot = await computeWidgetSnapshot(now);
    try {
      if (Platform.OS === "android") {
        await NativeModules.WidgetBridgeModule?.clearWidgetConfirmation?.(
          JSON.stringify(snapshot),
        );
      }
    } catch {
      // Non-fatal
    }
    return { ok: deleted, snapshot };
  } finally {
    suppressWriteListenerRefreshCount = Math.max(0, suppressWriteListenerRefreshCount - 1);
  }
}

/**
 * Schedules a debounced widget refresh whenever any transaction is written anywhere
 * in the app (in-app, SMS, import, voice, or widget).
 */
export function scheduleWidgetSnapshotRefresh(): void {
  if (Platform.OS !== "android") return;
  if (suppressWriteListenerRefreshCount > 0) return;
  if (pendingWidgetRefreshTimer) {
    clearTimeout(pendingWidgetRefreshTimer);
  }
  pendingWidgetRefreshTimer = setTimeout(() => {
    pendingWidgetRefreshTimer = null;
    syncWidgetSnapshot().catch(() => {});
  }, 150);
  (pendingWidgetRefreshTimer as any)?.unref?.();
}

registerTransactionWriteListener(() => {
  scheduleWidgetSnapshotRefresh();
});

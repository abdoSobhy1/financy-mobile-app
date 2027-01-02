import { Transaction, WalletAccount, WalletType } from "../../../shared/types";
import {
  fromMinorUnits,
  isZeroMoney,
  normalizeMoney,
  toMinorUnits,
} from "../../../shared/utils";
import {
  getVisibleWallets,
  isSecretTransaction,
  isSecretWallet,
} from "../model/walletVisibility";

export const DEFAULT_WALLETS: WalletAccount[] = [
  {
    id: "default_cash",
    name: "Cash",
    type: "cash",
    icon: "cash-outline",
    color: "teal",
    initialBalance: 0,
    isSecret: false,
    archived: false,
    createdAt: new Date(2025, 0, 1).toISOString(),
    updatedAt: new Date(2025, 0, 1).getTime(),
    deleted: false,
    syncStatus: "pending",
  },
  {
    id: "default_bank",
    name: "Bank Account",
    type: "bank",
    icon: "business-outline",
    color: "blue",
    initialBalance: 0,
    isSecret: false,
    archived: false,
    createdAt: new Date(2025, 0, 1).toISOString(),
    updatedAt: new Date(2025, 0, 1).getTime(),
    deleted: false,
    syncStatus: "pending",
  },
  {
    id: "default_card",
    name: "Credit Card",
    type: "card",
    icon: "card-outline",
    color: "purple",
    initialBalance: 0,
    isSecret: false,
    archived: false,
    createdAt: new Date(2025, 0, 1).toISOString(),
    updatedAt: new Date(2025, 0, 1).getTime(),
    deleted: false,
    syncStatus: "pending",
  },
  {
    id: "default_wallet",
    name: "Mobile Wallet",
    type: "wallet",
    icon: "phone-portrait-outline",
    color: "orange",
    initialBalance: 0,
    isSecret: false,
    archived: false,
    createdAt: new Date(2025, 0, 1).toISOString(),
    updatedAt: new Date(2025, 0, 1).getTime(),
    deleted: false,
    syncStatus: "pending",
  },
  {
    id: "default_secret",
    name: "Secret Wallet",
    type: "cash",
    icon: "lock-closed-outline",
    color: "gray",
    initialBalance: 0,
    isSecret: true,
    archived: false,
    createdAt: new Date(2025, 0, 1).toISOString(),
    updatedAt: new Date(2025, 0, 1).getTime(),
    deleted: false,
    syncStatus: "pending",
  },
];

const getDb = async () => {
  const { db } = require("../../../infrastructure/database/repositories");
  return db;
};

const warnedUnknownAccounts = new Set<string>();

let cachedWallets: WalletAccount[] = [];

let lastAddWalletCall: { name: string; type: string; timestamp: number } | null = null;
let isAddingWallet = false;

export const walletService = {
  getCachedWallets(): WalletAccount[] {
    return cachedWallets;
  },

  setCachedWallets(wallets: WalletAccount[]): void {
    cachedWallets = wallets || [];
  },

  clearCache(): void {
    cachedWallets = [];
  },

  async refreshCache(): Promise<WalletAccount[]> {
    this.clearCache();
    return this.getWallets();
  },

  isSecretWallet(wallet?: WalletAccount | null): boolean {
    return isSecretWallet(wallet);
  },

  getSecretWalletIds(wallets: WalletAccount[]): Set<string> {
    const set = new Set<string>();
    for (const w of wallets) {
      if (this.isSecretWallet(w)) {
        set.add(w.id);
      }
    }
    return set;
  },

  getVisibleWallets(wallets: WalletAccount[]): WalletAccount[] {
    return getVisibleWallets(wallets);
  },

  isSecretTransaction(
    transaction: { accountId?: string; toAccountId?: string },
    secretWalletIds: Set<string>,
  ): boolean {
    return isSecretTransaction(transaction, secretWalletIds);
  },

  isSecretTransactionExcluded(
    transaction: { accountId?: string; toAccountId?: string },
    secretWalletIds: Set<string>,
  ): boolean {
    return this.isSecretTransaction(transaction, secretWalletIds);
  },

  async getWallets(options?: {
    includeArchived?: boolean;
    includeDeleted?: boolean;
  }): Promise<WalletAccount[]> {
    try {
      const db = await getDb();
      const loaded = await db.wallets.getAllWallets(options);
      if (!options?.includeArchived && !options?.includeDeleted) {
        cachedWallets = loaded;
      }
      return loaded;
    } catch (error) {
      console.warn("Failed to load wallets from SQLite:", error);
      return cachedWallets;
    }
  },

  async getWalletById(id: string): Promise<WalletAccount | null> {
    try {
      const db = await getDb();
      return await db.wallets.getWalletById(id);
    } catch (error) {
      console.warn("Failed to get wallet by ID:", error);
      return null;
    }
  },

  async saveWallets(wallets: WalletAccount[]): Promise<void> {
    const db = await getDb();
    for (const w of wallets) {
      await db.wallets.updateWallet(w.id, {
        name: w.name,
        type: w.type,
        icon: w.icon,
        color: w.color,
        initialBalance: w.initialBalance,
        isSecret: w.isSecret,
        archived: w.archived,
      });
    }
  },

  async addWallet(data: {
    name: string;
    type: WalletType;
    icon?: string;
    color?: string;
    initialBalance?: number;
    isSecret?: boolean;
    archived?: boolean;
  }): Promise<WalletAccount[]> {
    const trimmedName = data.name.trim();
    const isSecret =
      Boolean(data.isSecret) ||
      String(data.type || "").trim().toLowerCase() === "secret";
    const safeType: WalletType =
      String(data.type || "").trim().toLowerCase() === "secret"
        ? "cash"
        : data.type;

    // Prevent rapid duplicate submissions for the same account name & type (within 1.5s)
    const now = Date.now();
    if (
      isAddingWallet ||
      (lastAddWalletCall &&
        now - lastAddWalletCall.timestamp < 1500 &&
        lastAddWalletCall.name.toLowerCase() === trimmedName.toLowerCase() &&
        lastAddWalletCall.type === safeType)
    ) {
      console.warn(`[walletService] Debouncing duplicate addWallet call for "${trimmedName}"`);
      return this.getWallets();
    }

    isAddingWallet = true;
    lastAddWalletCall = { name: trimmedName, type: safeType, timestamp: now };

    try {
      const initBal = normalizeMoney(data.initialBalance);
      const db = await getDb();
      const newWallet = await db.wallets.createWallet({
        name: trimmedName,
        type: safeType,
        icon: data.icon || "wallet-outline",
        color: data.color || (isSecret ? "gray" : "teal"),
        initialBalance: 0,
        isSecret,
        archived: Boolean(data.archived),
      });

      if (!isZeroMoney(initBal)) {
        await db.transactions.createTransaction({
          amount: Math.abs(initBal),
          type: initBal >= 0 ? "income" : "expense",
          description: "Balance adjustment",
          accountId: newWallet.id,
          date: new Date().toISOString(),
          updatedAt: Date.now(),
        });
      }

      try {
        const { invalidateSecretContextCache } = require("../../analysis/services/aiCloudSyncService");
        invalidateSecretContextCache?.();
      } catch {}

      return this.getWallets();
    } finally {
      isAddingWallet = false;
    }
  },

  async updateWallet(
    id: string,
    updates: Partial<Omit<WalletAccount, "id" | "createdAt">>,
  ): Promise<WalletAccount[]> {
    const db = await getDb();
    const before = await db.wallets.getWalletById(id).catch(() => null);
    await db.wallets.updateWallet(id, updates);

    try {
      const { invalidateSecretContextCache } = require("../../analysis/services/aiCloudSyncService");
      invalidateSecretContextCache?.();
    } catch {}

    // Newly-secret wallet: old AI chat/memory cloud copies may still hold
    // its name, transactions, and amounts. Run the AI sync cleanup now;
    // if it cannot complete, queue it durably instead of forgetting.
    const becameSecret =
      Boolean(updates.isSecret) &&
      !this.isSecretWallet(before as WalletAccount | null);
    if (becameSecret) {
      try {
        const {
          invalidateSecretContextCache,
          syncAiStateWithCloud,
          queueSecretCloudCleanup,
          notifyAiCloudSyncError,
        } = require("../../analysis/services/aiCloudSyncService");
        invalidateSecretContextCache?.();
        // forceFresh waits for any in-flight pre-secret AI sync and runs a
        // fresh redaction cleanup pass so old cloud copies can never be skipped.
        void syncAiStateWithCloud({ forceFresh: true })
          .then(async (res: any) => {
            if (!res || (Array.isArray(res.errors) && res.errors.length > 0)) {
              await queueSecretCloudCleanup(id);
            }
          })
          .catch(async (err: any) => {
            await queueSecretCloudCleanup(id);
            notifyAiCloudSyncError(
              `Secret wallet cloud cleanup failed (${err?.message || "sync error"}). It is queued for the next sync.`,
            );
          });
      } catch {}
    }

    return this.getWallets();
  },

  async deleteWallet(id: string): Promise<WalletAccount[]> {
    const db = await getDb();
    await db.wallets.deleteWallet(id);
    try {
      const { invalidateSecretContextCache } = require("../../analysis/services/aiCloudSyncService");
      invalidateSecretContextCache?.();
    } catch {}
    return this.getWallets();
  },

  async archiveWallet(id: string): Promise<WalletAccount[]> {
    const db = await getDb();
    await db.wallets.archiveWallet(id);
    return this.getWallets();
  },

  async unarchiveWallet(id: string): Promise<WalletAccount[]> {
    const db = await getDb();
    await db.wallets.unarchiveWallet(id);
    return this.getWallets({ includeArchived: true });
  },

  async countTransactionsForWallet(walletId: string): Promise<number> {
    const db = await getDb();
    return await db.wallets.countTransactionsForWallet(walletId);
  },

  async reassignTransactions(
    fromWalletId: string,
    toWalletId: string,
  ): Promise<number> {
    const db = await getDb();
    return await db.wallets.reassignTransactions(fromWalletId, toWalletId);
  },

  async transferBetweenWallets(
    fromWalletId: string,
    toWalletId: string,
    amount: number,
    options?: {
      description?: string;
      note?: string;
      date?: Date | string;
      idempotencyKey?: string;
    },
  ): Promise<WalletAccount[]> {
    const cleanAmount = normalizeMoney(amount);
    // Throw instead of silently no-oping: every caller treats a resolved
    // promise as "transfer saved" (success toast, pending proposal
    // resolved, dedupe recorded), so a silent return loses money movement
    // while reporting success. All callers already have try/catch.
    if (!fromWalletId || !toWalletId) {
      throw new Error("Transfer requires both source and destination wallets.");
    }
    if (fromWalletId === toWalletId) {
      throw new Error("Transfer source and destination must be different wallets.");
    }
    if (cleanAmount <= 0) {
      throw new Error("Transfer amount must be greater than zero.");
    }

    const db = await getDb();
    const fromWallet = await db.wallets.getWalletById(fromWalletId);
    const toWallet = await db.wallets.getWalletById(toWalletId);

    if (!fromWallet || (fromWallet as any).deleted) {
      throw new Error("Transfer source wallet was not found.");
    }
    if (!toWallet || (toWallet as any).deleted) {
      throw new Error("Transfer destination wallet was not found.");
    }

    if (fromWallet && toWallet) {
      const txDate =
        options?.date instanceof Date
          ? options.date.toISOString()
          : typeof options?.date === "string" && options.date.trim()
            ? options.date
            : new Date().toISOString();
      await db.transactions.createTransaction({
        amount: cleanAmount,
        type: "transfer",
        accountId: fromWalletId,
        toAccountId: toWalletId,
        description:
          options?.description?.trim() ||
          `Transfer: ${fromWallet.name} -> ${toWallet.name}`,
        note: options?.note?.trim() || undefined,
        date: txDate,
        updatedAt: Date.now(),
      }, options?.idempotencyKey
        ? { useProvidedId: options.idempotencyKey, idempotentCreate: true }
        : undefined);
    }

    return this.getWallets();
  },

  calculateWalletBalances(
    wallets: WalletAccount[],
    transactions: Transaction[],
    options?: { periodOnly?: boolean },
  ): Record<string, number> {
    const minorBalances: Record<string, number> = {};
    const periodOnly = options?.periodOnly ?? false;

    for (const w of wallets) {
      minorBalances[w.id] = periodOnly ? 0 : toMinorUnits(w.initialBalance);
    }

    // Default cash wallet fallback ONLY for transactions with missing/empty accountId.
    // Transactions explicitly pointing at archived or unknown wallet IDs must NEVER
    // silently re-attribute to Cash.
    const cashWallet =
      wallets.find((w) => w.type === "cash" && !this.isSecretWallet(w) && !w.archived) ||
      wallets.find((w) => w.type === "cash" && !this.isSecretWallet(w)) ||
      wallets.find((w) => w.type === "cash") ||
      wallets.find((w) => w.id === "default_cash") ||
      wallets[0];
    const fallbackCashWalletId = cashWallet?.id || "default_cash";

    if (minorBalances[fallbackCashWalletId] === undefined) {
      minorBalances[fallbackCashWalletId] = 0;
    }

    const resolveWalletId = (accountId?: string): string => {
      const trimmed = typeof accountId === "string" ? accountId.trim() : "";
      if (!trimmed) {
        return fallbackCashWalletId;
      }
      return trimmed;
    };

    for (const tx of transactions) {
      if (tx.deleted) continue;
      const amountMinor = toMinorUnits(tx.amount);

      if (tx.type === "transfer") {
        const fromWalletId = resolveWalletId(tx.accountId);
        const toWalletId = resolveWalletId(tx.toAccountId);

        minorBalances[fromWalletId] = (minorBalances[fromWalletId] ?? 0) - amountMinor;
        minorBalances[toWalletId] = (minorBalances[toWalletId] ?? 0) + amountMinor;
      } else if (tx.type === "income") {
        const walletId = resolveWalletId(tx.accountId);
        minorBalances[walletId] = (minorBalances[walletId] ?? 0) + amountMinor;
      } else if (tx.type === "expense" || tx.type === "debt") {
        const walletId = resolveWalletId(tx.accountId);
        minorBalances[walletId] = (minorBalances[walletId] ?? 0) - amountMinor;
      }
    }

    const balances: Record<string, number> = {};
    for (const id of Object.keys(minorBalances)) {
      balances[id] = fromMinorUnits(minorBalances[id]);
    }

    return balances;
  },

  /**
   * Computes total non-secret net worth across ALL non-deleted wallets (both active
   * and archived) plus any unmapped/unknown non-secret wallet deltas so archiving a
   * wallet never removes money from totals and transfers to/from archived wallets
   * neither create nor destroy money.
   */
  calculateTotalNetWorth(
    wallets: WalletAccount[],
    walletBalances: Record<string, number>,
    options?: { includeSecret?: boolean },
  ): number {
    const includeSecret = Boolean(options?.includeSecret);
    const secretIds = new Set<string>();
    const deletedIds = new Set<string>();
    for (const w of wallets) {
      if (this.isSecretWallet(w)) secretIds.add(w.id);
      if (w.deleted) deletedIds.add(w.id);
    }

    const seen = new Set<string>();
    let totalMinor = 0;

    for (const w of wallets) {
      if (w.deleted) continue;
      if (!includeSecret && this.isSecretWallet(w)) continue;
      seen.add(w.id);
      totalMinor += toMinorUnits(walletBalances[w.id] ?? w.initialBalance ?? 0);
    }

    // Preserve deltas for unknown/unregistered wallet IDs (excluding known secret/deleted wallets)
    for (const [id, bal] of Object.entries(walletBalances)) {
      if (seen.has(id) || deletedIds.has(id)) continue;
      if (!includeSecret && secretIds.has(id)) continue;
      totalMinor += toMinorUnits(bal);
    }

    return fromMinorUnits(totalMinor);
  },
};

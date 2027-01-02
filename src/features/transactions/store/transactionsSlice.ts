import { createSlice, createAsyncThunk, PayloadAction } from "@reduxjs/toolkit";
import {
  Transaction,
  TransactionFilters,
  TransactionFormData,
  WalletAccount,
} from "../../../shared/types";
import { db } from "../../../infrastructure/database/repositories";
import type {
  DashboardSqlAggregates,
  TransactionPageQuery,
  TransactionPageResult,
} from "../repositories/transactionsRepository";
import {
  formatCurrency,
  getDateRangeForBillingPeriod,
  parseMoneyInput,
} from "../../../shared/utils";
import { startOfWeek, endOfWeek } from "date-fns";

const STALE_TTL_MS = 30_000;

async function checkAndTriggerBudgetAlert(tx: Transaction, state: any) {
  try {
    if (tx.type !== "expense") return;
    const budgetsMap = state?.budgets?.items || {};
    const settingsData = state?.settings?.data;
    const allBudgets = Object.values(budgetsMap) as any[];
    const matchingBudgets = allBudgets.filter(
      (b) =>
        !b.deleted &&
        b.alertsEnabled !== false &&
        (b.id === tx.budgetId || (b.categoryId && b.categoryId === tx.categoryId)),
    );
    if (matchingBudgets.length === 0) return;

    const NotificationService =
      require("../../../infrastructure/notifications/notificationService").default;
    const notifService = NotificationService.getInstance();

    for (const budget of matchingBudgets) {
      const isWeekly = budget.period === "weekly";
      const range = isWeekly
        ? {
            start: startOfWeek(new Date(), { weekStartsOn: 1 }),
            end: endOfWeek(new Date(), { weekStartsOn: 1 }),
          }
        : getDateRangeForBillingPeriod(settingsData?.billingPeriodStartDay ?? 1);

      const progress = await db.budgets.getBudgetProgressForPeriod(
        budget.id,
        range.start.toISOString(),
        range.end.toISOString(),
      );
      if (progress && progress.percentageUsed >= 80) {
        await notifService.sendBudgetAlertNotification(
          budget.name,
          formatCurrency(progress.spent),
          formatCurrency(budget.amount),
          progress.percentageUsed,
          budget.id,
        );
      }
    }
  } catch (err) {
    console.warn("Budget alert check failed (non-fatal):", err);
  }
}

export interface FetchTransactionsPageArgs extends TransactionPageQuery {
  append?: boolean;
  queryKey?: string;
  force?: boolean;
}

export const fetchTransactionsPage = createAsyncThunk<
  TransactionPageResult & { append: boolean; queryKey: string },
  FetchTransactionsPageArgs | undefined
>(
  "transactions/fetchTransactionsPage",
  async (args) => {
    const query = args || {};
    const append = Boolean(query.append);
    const queryKey = query.queryKey || "default";
    const result = await db.transactions.getTransactionsPage({
      ...query,
      limit: query.limit ?? 50,
      includeNetTotal: !append,
    });
    return { ...result, append, queryKey };
  },
  {
    condition: (args, { getState }) => {
      if (args?.force || args?.append) return true;
      const state = (getState() as any)?.transactions as TransactionsState | undefined;
      if (!state) return true;
      if (state.loading) return false;
      const queryKey = args?.queryKey || "default";
      if (
        state.lastQueryKey === queryKey &&
        state.lastFetchedVersion === state.dataVersion &&
        state.lastFetchedAt !== null &&
        Date.now() - state.lastFetchedAt < STALE_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

/**
 * Bounded paginated refresh (LIMIT 50) kept for legacy callers.
 * Never performs a full-table scan.
 */
export const fetchTransactions = createAsyncThunk<
  Transaction[],
  (TransactionFilters & { force?: boolean; limit?: number }) | undefined
>(
  "transactions/fetchTransactions",
  async (filters) => {
    const page = await db.transactions.getTransactionsPage({
      dateRange: filters?.dateRange,
      type: filters?.type,
      categoryIds: filters?.categoryId ? [filters.categoryId] : undefined,
      budgetIds: filters?.budgetId ? [filters.budgetId] : undefined,
      limit: filters?.limit ?? 50,
      includeNetTotal: false,
    });
    return page.items;
  },
  {
    condition: (filters, { getState }) => {
      if (filters?.force) return true;
      const state = (getState() as any)?.transactions as TransactionsState | undefined;
      if (!state) return true;
      if (state.loading) return false;
      if (
        state.ids.length > 0 &&
        state.lastFetchedVersion === state.dataVersion &&
        state.lastFetchedAt !== null &&
        Date.now() - state.lastFetchedAt < STALE_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export interface FetchDashboardAggregatesArgs {
  startIso: string;
  endIso: string;
  prevStartIso: string;
  prevEndIso: string;
  todayStartIso: string;
  todayEndIso: string;
  wallets: WalletAccount[];
  budgets: Array<{ id: string; categoryId?: string; deleted?: boolean }>;
  rangeKey: string;
  force?: boolean;
}

export const fetchDashboardAggregates = createAsyncThunk<
  { data: DashboardSqlAggregates; rangeKey: string },
  FetchDashboardAggregatesArgs
>(
  "transactions/fetchDashboardAggregates",
  async (args) => {
    const data = await db.transactions.getDashboardAggregates(args);
    return { data, rangeKey: args.rangeKey };
  },
  {
    condition: (args, { getState }) => {
      if (args.force) return true;
      const state = (getState() as any)?.transactions as TransactionsState | undefined;
      if (!state) return true;
      if (state.dashboardLoading) return false;
      if (
        state.dashboardSnapshot &&
        state.dashboardRangeKey === args.rangeKey &&
        state.dashboardVersion === state.dataVersion &&
        state.dashboardFetchedAt !== null &&
        Date.now() - state.dashboardFetchedAt < STALE_TTL_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export const addTransaction = createAsyncThunk(
  "transactions/addTransaction",
  async (transactionData: TransactionFormData, { getState }) => {
    const isTransfer = transactionData.type === "transfer";
    const transaction: Omit<Transaction, "id" | "createdAt"> = {
      amount: parseMoneyInput(transactionData.amount),
      type: transactionData.type,
      categoryId: isTransfer ? undefined : transactionData.categoryId || undefined,
      budgetId: isTransfer ? undefined : transactionData.budgetId || undefined,
      accountId: transactionData.accountId || "default_cash",
      toAccountId: isTransfer ? transactionData.toAccountId : undefined,
      receiptUri: transactionData.receiptUri,
      description: transactionData.description,
      date: transactionData.date.toISOString(),
      note: transactionData.note,
      updatedAt: Date.now(),
    };
    const created = await db.transactions.createTransaction(
      transaction,
      transactionData.idempotencyKey
        ? { useProvidedId: transactionData.idempotencyKey, idempotentCreate: true }
        : undefined,
    );
    if (!isTransfer) {
      await checkAndTriggerBudgetAlert(created, getState());
    }
    return created;
  },
);

export const updateTransaction = createAsyncThunk(
  "transactions/updateTransaction",
  async (
    {
      id,
      updates,
    }: {
      id: string;
      updates: Partial<TransactionFormData>;
    },
    { getState },
  ) => {
    const transactionUpdates: Partial<Omit<Transaction, "id" | "createdAt">> = {};

    if (updates.amount !== undefined) {
      transactionUpdates.amount = parseMoneyInput(updates.amount);
    }
    if (updates.type !== undefined) {
      transactionUpdates.type = updates.type;
    }
    if (updates.categoryId !== undefined) {
      transactionUpdates.categoryId = updates.categoryId;
    }
    if (updates.budgetId !== undefined) {
      transactionUpdates.budgetId = updates.budgetId || "";
    }
    if (updates.accountId !== undefined) {
      transactionUpdates.accountId = updates.accountId;
    }
    if (updates.receiptUri !== undefined) {
      transactionUpdates.receiptUri = updates.receiptUri;
    }
    if (updates.description !== undefined) {
      transactionUpdates.description = updates.description;
    }
    if (updates.date !== undefined) {
      transactionUpdates.date = updates.date.toISOString();
    }
    if (updates.note !== undefined) {
      transactionUpdates.note = updates.note;
    }

    await db.transactions.updateTransaction(id, transactionUpdates);
    const updated = await db.transactions.getTransactionById(id);
    if (updated) {
      await checkAndTriggerBudgetAlert(updated, getState());
    }
    return updated;
  },
);

export const deleteTransaction = createAsyncThunk(
  "transactions/deleteTransaction",
  async (id: string) => {
    await db.transactions.deleteTransaction(id);
    // Undo semantics: deleting a confirmed capture releases its dedupe
    // claim so the same detection can be captured again.
    try {
      const { deleteCaptureDedupeByTransactionId } = require("../services/learningRulesService");
      await deleteCaptureDedupeByTransactionId(id);
    } catch {}
    return id;
  },
);

export const deleteMultipleTransactions = createAsyncThunk(
  "transactions/deleteMultipleTransactions",
  async (ids: string[]) => {
    for (const id of ids) {
      await db.transactions.deleteTransaction(id);
      try {
        const { deleteCaptureDedupeByTransactionId } = require("../services/learningRulesService");
        await deleteCaptureDedupeByTransactionId(id);
      } catch {}
    }
    return ids;
  },
);

export const duplicateTransaction = createAsyncThunk(
  "transactions/duplicateTransaction",
  async (id: string) => {
    return await db.transactions.duplicateTransaction(id);
  },
);

export const fetchTransactionStats = createAsyncThunk(
  "transactions/fetchTransactionStats",
  async () => {
    return await db.transactions.getTransactionStats();
  },
);

export interface TransactionsState {
  items: Record<string, Transaction>;
  ids: string[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  nextCursor: { date: string; id: string } | null;
  totalCount: number;
  filteredNetTotal: number;
  error: string | null;
  filters: TransactionFilters;
  lastFetchedAt: number | null;
  lastFetchedVersion: number;
  lastQueryKey: string | null;
  activePageRequestId: string | null;
  dataVersion: number;
  dashboardSnapshot: DashboardSqlAggregates | null;
  dashboardLoading: boolean;
  dashboardFetchedAt: number | null;
  dashboardVersion: number;
  dashboardRangeKey: string | null;
  stats: {
    totalIncome: number;
    totalExpenses: number;
    totalTransactions: number;
  } | null;
}

const initialState: TransactionsState = {
  items: {},
  ids: [],
  loading: false,
  loadingMore: false,
  hasMore: false,
  nextCursor: null,
  totalCount: 0,
  filteredNetTotal: 0,
  error: null,
  filters: {},
  lastFetchedAt: null,
  lastFetchedVersion: -1,
  lastQueryKey: null,
  activePageRequestId: null,
  dataVersion: 0,
  dashboardSnapshot: null,
  dashboardLoading: false,
  dashboardFetchedAt: null,
  dashboardVersion: -1,
  dashboardRangeKey: null,
  stats: null,
};

const transactionsSlice = createSlice({
  name: "transactions",
  initialState,
  reducers: {
    setFilters: (state, action: PayloadAction<TransactionFilters>) => {
      state.filters = action.payload;
    },
    clearFilters: (state) => {
      state.filters = {};
    },
    clearError: (state) => {
      state.error = null;
    },
    /** Marks transaction caches stale after out-of-band SQLite writes (widget, SMS, sync, debt payment, transfer). */
    invalidateTransactions: (state) => {
      state.dataVersion += 1;
    },
    /** Update in-memory syncStatus after a successful push to Firebase */
    markSynced: (state, action: PayloadAction<string>) => {
      if (state.items[action.payload]) {
        state.items[action.payload].syncStatus = "synced";
      }
    },
    markManySynced: (state, action: PayloadAction<string[]>) => {
      for (const id of action.payload) {
        if (state.items[id]) {
          state.items[id].syncStatus = "synced";
        }
      }
    },
  },
  extraReducers: (builder) => {
    // Paginated fetch
    builder
      .addCase(fetchTransactionsPage.pending, (state, action) => {
        state.activePageRequestId = action.meta.requestId;
        if (action.meta.arg?.append) {
          state.loadingMore = true;
        } else {
          state.loading = true;
        }
        state.error = null;
      })
      .addCase(fetchTransactionsPage.fulfilled, (state, action) => {
        if (
          state.activePageRequestId &&
          action.meta.requestId !== state.activePageRequestId
        ) {
          return;
        }
        const { items, hasMore, nextCursor, append, queryKey, totalCount, filteredNetTotal } =
          action.payload;
        if (append) {
          state.loadingMore = false;
          if (state.lastQueryKey && state.lastQueryKey !== queryKey) {
            return;
          }
          const existing = new Set(state.ids);
          for (const tx of items) {
            state.items[tx.id] = tx;
            if (!existing.has(tx.id)) {
              state.ids.push(tx.id);
              existing.add(tx.id);
            }
          }
        } else {
          state.loading = false;
          state.items = {};
          state.ids = [];
          for (const tx of items) {
            state.items[tx.id] = tx;
            state.ids.push(tx.id);
          }
          if (totalCount !== undefined) state.totalCount = totalCount;
          if (filteredNetTotal !== undefined) state.filteredNetTotal = filteredNetTotal;
        }
        state.hasMore = hasMore;
        state.nextCursor = nextCursor;
        state.lastQueryKey = queryKey;
        state.lastFetchedAt = Date.now();
        state.lastFetchedVersion = state.dataVersion;
      })
      .addCase(fetchTransactionsPage.rejected, (state, action) => {
        if (
          state.activePageRequestId &&
          action.meta.requestId !== state.activePageRequestId
        ) {
          return;
        }
        state.loading = false;
        state.loadingMore = false;
        state.error = action.error.message || "Failed to fetch transactions";
      });

    // Legacy bounded fetchTransactions (LIMIT 50)
    builder
      .addCase(fetchTransactions.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchTransactions.fulfilled, (state, action) => {
        state.loading = false;
        state.items = {};
        state.ids = [];
        action.payload.forEach((transaction) => {
          state.items[transaction.id] = transaction;
          state.ids.push(transaction.id);
        });
        state.lastFetchedAt = Date.now();
        state.lastFetchedVersion = state.dataVersion;
      })
      .addCase(fetchTransactions.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to fetch transactions";
      });

    // Dashboard SQL aggregates
    builder
      .addCase(fetchDashboardAggregates.pending, (state) => {
        state.dashboardLoading = true;
      })
      .addCase(fetchDashboardAggregates.fulfilled, (state, action) => {
        state.dashboardLoading = false;
        state.dashboardSnapshot = action.payload.data;
        state.dashboardRangeKey = action.payload.rangeKey;
        state.dashboardFetchedAt = Date.now();
        state.dashboardVersion = state.dataVersion;
      })
      .addCase(fetchDashboardAggregates.rejected, (state) => {
        state.dashboardLoading = false;
      });

    // Add transaction
    builder
      .addCase(addTransaction.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(addTransaction.fulfilled, (state, action) => {
        state.loading = false;
        const transaction = action.payload;
        state.items[transaction.id] = transaction;
        if (!state.ids.includes(transaction.id)) {
          state.ids.unshift(transaction.id);
        }
        state.dataVersion += 1;
      })
      .addCase(addTransaction.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to add transaction";
      });

    // Update transaction
    builder
      .addCase(updateTransaction.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(updateTransaction.fulfilled, (state, action) => {
        state.loading = false;
        if (action.payload) {
          state.items[action.payload.id] = action.payload;
        }
        state.dataVersion += 1;
      })
      .addCase(updateTransaction.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to update transaction";
      });

    // Delete transaction
    builder
      .addCase(deleteTransaction.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(deleteTransaction.fulfilled, (state, action) => {
        state.loading = false;
        const id = action.payload;
        delete state.items[id];
        state.ids = state.ids.filter((transactionId) => transactionId !== id);
        state.dataVersion += 1;
      })
      .addCase(deleteTransaction.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to delete transaction";
      })
      .addCase(deleteMultipleTransactions.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(deleteMultipleTransactions.fulfilled, (state, action) => {
        state.loading = false;
        const ids = action.payload;
        const idSet = new Set(ids);
        ids.forEach((id) => {
          delete state.items[id];
        });
        state.ids = state.ids.filter((transactionId) => !idSet.has(transactionId));
        state.dataVersion += 1;
      })
      .addCase(deleteMultipleTransactions.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to delete transactions";
      });

    // Duplicate transaction
    builder
      .addCase(duplicateTransaction.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(duplicateTransaction.fulfilled, (state, action) => {
        state.loading = false;
        const transaction = action.payload;
        state.items[transaction.id] = transaction;
        if (!state.ids.includes(transaction.id)) {
          state.ids.unshift(transaction.id);
        }
        state.dataVersion += 1;
      })
      .addCase(duplicateTransaction.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to duplicate transaction";
      });

    // Fetch stats
    builder.addCase(fetchTransactionStats.fulfilled, (state, action) => {
      state.stats = action.payload;
    });

    // Clear transactions state on sign out
    builder.addCase("auth/signOut/fulfilled", () => initialState);
  },
});

export const {
  setFilters,
  clearFilters,
  clearError,
  invalidateTransactions,
  markSynced,
  markManySynced,
} = transactionsSlice.actions;
export default transactionsSlice.reducer;

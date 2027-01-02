import { createSlice, createAsyncThunk, PayloadAction } from "@reduxjs/toolkit";
import { Budget, BudgetFormData } from "../../../shared/types";
import { addMoney, parseMoneyInput, subtractMoney } from "../../../shared/utils";
import { db } from "../../../infrastructure/database/repositories";

const BUDGETS_STALE_MS = 30_000;

// Async thunks for database operations
export const fetchBudgets = createAsyncThunk<Budget[], { force?: boolean } | undefined>(
  "budgets/fetchBudgets",
  async () => {
    return await db.budgets.getAllBudgets();
  },
  {
    condition: (arg, { getState }) => {
      if (arg?.force) return true;
      const state = (getState() as any)?.budgets as BudgetsState | undefined;
      if (!state) return true;
      if (state.loading) return false;
      if (
        state.lastFetchedAt !== null &&
        Date.now() - state.lastFetchedAt < BUDGETS_STALE_MS
      ) {
        return false;
      }
      return true;
    },
  },
);

export const fetchBudgetProgress = createAsyncThunk("budgets/fetchBudgetProgress", async () => {
  return await db.budgets.getAllBudgetProgress();
});

export const addBudget = createAsyncThunk("budgets/addBudget", async (budgetData: BudgetFormData) => {
  const parsedAmount = parseMoneyInput(budgetData.amount);
  const budget: Omit<Budget, "id" | "createdAt" | "updatedAt"> = {
    name: budgetData.name,
    amount: parsedAmount,
    currentBalance: parsedAmount, // Start with full amount
    period: budgetData.period || "monthly",
    alertsEnabled: budgetData.alertsEnabled ?? true,
    resetDay: budgetData.resetDay,
    categoryId: budgetData.categoryId ?? undefined,
    syncUpdatedAt: Date.now(),
  };
  // Idempotent create (e.g. AI proposal Confirm retried after a partial
  // failure): the same key always maps to the same budget id, and an
  // already-created budget is returned instead of duplicated.
  const deterministicId = budgetData.idempotencyKey
    ? `ai_budget_${budgetData.idempotencyKey.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 80)}`
    : undefined;
  if (deterministicId) {
    const existing = await db.budgets.getBudgetById(deterministicId);
    if (existing && !existing.deleted) return existing;
  }
  const created = await db.budgets.createBudget(
    budget,
    deterministicId ? { useProvidedId: deterministicId } : undefined,
  );
  try {
    const { scheduleWidgetSnapshotRefresh } = require("../../wallets/services/widgetDataService");
    scheduleWidgetSnapshotRefresh();
  } catch {}
  return created;
});

export const updateBudget = createAsyncThunk("budgets/updateBudget", async ({ id, updates }: { id: string; updates: Partial<BudgetFormData> }) => {
  const budgetUpdates: Partial<Omit<Budget, "id" | "createdAt" | "updatedAt">> = {};

  if (updates.name !== undefined) {
    budgetUpdates.name = updates.name;
  }
  if (updates.amount !== undefined) {
    budgetUpdates.amount = parseMoneyInput(updates.amount);
  }
  if (updates.resetDay !== undefined) {
    budgetUpdates.resetDay = updates.resetDay;
  }
  if (updates.categoryId !== undefined) {
    // null clears the category link (repository writes SQL NULL).
    budgetUpdates.categoryId = updates.categoryId as string | undefined;
  }
  if (updates.period !== undefined) {
    budgetUpdates.period = updates.period;
  }
  if (updates.alertsEnabled !== undefined) {
    budgetUpdates.alertsEnabled = updates.alertsEnabled;
  }

  await db.budgets.updateBudget(id, budgetUpdates);
  try {
    const { scheduleWidgetSnapshotRefresh } = require("../../wallets/services/widgetDataService");
    scheduleWidgetSnapshotRefresh();
  } catch {}
  return await db.budgets.getBudgetById(id);
});

export const deleteBudget = createAsyncThunk("budgets/deleteBudget", async (id: string) => {
  await db.budgets.deleteBudget(id);
  try {
    const { scheduleWidgetSnapshotRefresh } = require("../../wallets/services/widgetDataService");
    scheduleWidgetSnapshotRefresh();
  } catch {}
  return id;
});

export const resetBudget = createAsyncThunk("budgets/resetBudget", async (id: string) => {
  await db.budgets.resetBudget(id);
  return await db.budgets.getBudgetById(id);
});

export const resetAllBudgets = createAsyncThunk("budgets/resetAllBudgets", async () => {
  await db.budgets.resetAllBudgets();
  return await db.budgets.getAllBudgets();
});

export const fetchBudgetSpendingByCategory = createAsyncThunk("budgets/fetchBudgetSpendingByCategory", async (budgetId: string) => {
  return await db.budgets.getBudgetSpendingByCategory(budgetId);
});

// State interface
interface BudgetsState {
  items: Record<string, Budget>;
  ids: string[];
  progress: Record<
    string,
    {
      spent: number;
      remaining: number;
      percentageUsed: number;
    }
  >;
  spendingByCategory: Record<
    string,
    Array<{
      categoryId: string;
      categoryName: string;
      totalSpent: number;
    }>
  >;
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
}

const initialState: BudgetsState = {
  items: {},
  ids: [],
  progress: {},
  spendingByCategory: {},
  loading: false,
  error: null,
  lastFetchedAt: null,
};

const budgetsSlice = createSlice({
  name: "budgets",
  initialState,
  reducers: {
    clearError: (state) => {
      state.error = null;
    },
    updateBudgetBalance: (state, action: PayloadAction<{ budgetId: string; amount: number; isIncome: boolean }>) => {
      const { budgetId, amount, isIncome } = action.payload;
      const budget = state.items[budgetId];
      if (budget) {
        budget.currentBalance = isIncome
          ? addMoney(budget.currentBalance, amount)
          : subtractMoney(budget.currentBalance, amount);

        // Update progress
        if (state.progress[budgetId]) {
          const spent = subtractMoney(budget.amount, budget.currentBalance);
          state.progress[budgetId] = {
            spent: Math.max(0, spent),
            remaining: Math.max(0, budget.currentBalance),
            percentageUsed: budget.amount > 0 ? (spent / budget.amount) * 100 : 0,
          };
        }
      }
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
    // Fetch budgets
    builder
      .addCase(fetchBudgets.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchBudgets.fulfilled, (state, action) => {
        state.loading = false;
        state.lastFetchedAt = Date.now();
        state.items = {};
        state.ids = [];
        action.payload.forEach((budget) => {
          state.items[budget.id] = budget;
          state.ids.push(budget.id);
        });
      })
      .addCase(fetchBudgets.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to fetch budgets";
      });

    // Fetch budget progress
    builder.addCase(fetchBudgetProgress.fulfilled, (state, action) => {
      state.progress = {};
      action.payload.forEach((item) => {
        state.progress[item.budget.id] = {
          spent: item.spent,
          remaining: item.remaining,
          percentageUsed: item.percentageUsed,
        };
      });
    });

    // Add budget
    builder
      .addCase(addBudget.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(addBudget.fulfilled, (state, action) => {
        state.loading = false;
        const budget = action.payload;
        state.items[budget.id] = budget;
        state.ids.push(budget.id);
        // Initialize progress
        state.progress[budget.id] = {
          spent: 0,
          remaining: budget.amount,
          percentageUsed: 0,
        };
      })
      .addCase(addBudget.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to add budget";
      });

    // Update budget
    builder
      .addCase(updateBudget.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(updateBudget.fulfilled, (state, action) => {
        state.loading = false;
        if (action.payload) {
          state.items[action.payload.id] = action.payload;
        }
      })
      .addCase(updateBudget.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to update budget";
      });

    // Delete budget
    builder
      .addCase(deleteBudget.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(deleteBudget.fulfilled, (state, action) => {
        state.loading = false;
        const id = action.payload;
        delete state.items[id];
        delete state.progress[id];
        delete state.spendingByCategory[id];
        state.ids = state.ids.filter((budgetId) => budgetId !== id);
      })
      .addCase(deleteBudget.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || "Failed to delete budget";
      });

    // Reset budget
    builder.addCase(resetBudget.fulfilled, (state, action) => {
      if (action.payload) {
        state.items[action.payload.id] = action.payload;
        // Update progress
        state.progress[action.payload.id] = {
          spent: 0,
          remaining: action.payload.amount,
          percentageUsed: 0,
        };
      }
    });

    // Reset all budgets
    builder.addCase(resetAllBudgets.fulfilled, (state, action) => {
      action.payload.forEach((budget) => {
        state.items[budget.id] = budget;
        // Update progress
        state.progress[budget.id] = {
          spent: 0,
          remaining: budget.amount,
          percentageUsed: 0,
        };
      });
    });

    // Fetch budget spending by category
    builder.addCase(fetchBudgetSpendingByCategory.fulfilled, (state, action) => {
      const budgetId = action.meta.arg;
      state.spendingByCategory[budgetId] = action.payload;
    });

    // Clear budgets state on sign out
    builder.addCase("auth/signOut/fulfilled", () => initialState);
  },
});

export const { clearError, updateBudgetBalance, markSynced, markManySynced } = budgetsSlice.actions;
export default budgetsSlice.reducer;

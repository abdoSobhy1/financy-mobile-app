import { parseMoneyInput } from "../../../shared/utils";
import type { Budget, BudgetFormData } from "../../../shared/types";
import type { FinancialQueryDataset } from "../model/financialQueryEngine";
import type { AiProposedTransactionAction } from "./aiChatService";

/**
 * Shared AI proposal logic for AI chat and Live Voice.
 *
 * Every write the AI suggests — add/update/delete transaction, create/edit
 * budget — is ONLY a proposal card. Nothing here writes to the database:
 * `applyAiProposalOnConfirm` runs the surface's save handlers exclusively
 * when `confirmed` is true (the user tapped Confirm on the card). Cancel /
 * dismiss / no confirmation means zero handler calls, so a delete or budget
 * change can never happen without the owner's explicit approval.
 */

export type AiBudgetPeriod = "weekly" | "monthly";

export function isBudgetProposal(
  action: Pick<AiProposedTransactionAction, "kind">,
): boolean {
  return action.kind === "create_budget" || action.kind === "update_budget";
}

function normalizeLookupText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parses a budget period. Returns undefined when omitted (caller applies the
 * default / keeps the existing value) and null when a value was supplied but
 * is not a period the budget model supports (only weekly | monthly) — an
 * unsupported period must never silently become monthly on the card.
 */
export function parseAiBudgetPeriod(raw: unknown): AiBudgetPeriod | undefined | null {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const needle = normalizeLookupText(String(raw));
  if (/^(weekly|week|اسبوعي|كل اسبوع)$/.test(needle)) return "weekly";
  if (/^(monthly|month|شهري|كل شهر)$/.test(needle)) return "monthly";
  return null;
}

function isClearingCategoryValue(raw: unknown): boolean {
  if (raw === null) return true;
  if (typeof raw !== "string") return false;
  const needle = normalizeLookupText(raw);
  return (
    needle === "" ||
    needle === "none" ||
    needle === "null" ||
    needle === "بدون" ||
    needle === "بدون تصنيف" ||
    needle === "بدون كاتيجوري" ||
    needle === "لا يوجد"
  );
}

type CategoryResolution =
  | { status: "none" }
  | { status: "resolved"; categoryId: string; categoryName: string }
  | { status: "invalid" };

/**
 * Budgets link to an expense category. A category the model named but that
 * does not resolve to a real expense category invalidates the proposal
 * instead of silently substituting some other category on the card.
 */
function resolveBudgetCategory(
  dataset: FinancialQueryDataset,
  categoryId: unknown,
  categoryName: unknown,
): CategoryResolution {
  const expenseCategories = dataset.categories.filter(
    (c) => c && !c.deleted && c.type === "expense",
  );
  if (typeof categoryId === "string" && categoryId.trim()) {
    const byId = expenseCategories.find((c) => c.id === categoryId.trim());
    return byId
      ? { status: "resolved", categoryId: byId.id, categoryName: byId.name }
      : { status: "invalid" };
  }
  if (typeof categoryName === "string" && categoryName.trim()) {
    const needle = normalizeLookupText(categoryName);
    const exact = expenseCategories.find(
      (c) => normalizeLookupText(c.name) === needle,
    );
    const partial =
      exact ||
      expenseCategories.find((c) => {
        const n = normalizeLookupText(c.name);
        return n.includes(needle) || needle.includes(n);
      });
    return partial
      ? { status: "resolved", categoryId: partial.id, categoryName: partial.name }
      : { status: "invalid" };
  }
  return { status: "none" };
}

function parseBudgetAmount(raw: unknown): number | undefined {
  const amount = parseMoneyInput(raw as any);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
    return undefined;
  }
  return Math.round(amount * 100) / 100;
}

export interface AiBudgetProposalResult {
  proposal?: AiProposedTransactionAction;
  error?: string;
}

export function buildCreateBudgetProposal(
  input: {
    id: string;
    date: string;
    name?: unknown;
    amount?: unknown;
    categoryId?: unknown;
    categoryName?: unknown;
    period?: unknown;
  },
  dataset: FinancialQueryDataset,
): AiBudgetProposalResult {
  const name =
    typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
  if (!name) return { error: "Budget name is required." };
  const amount = parseBudgetAmount(input.amount);
  if (amount === undefined) {
    return { error: "Budget amount must be a positive number." };
  }
  const period = parseAiBudgetPeriod(input.period);
  if (period === null) {
    return { error: "Budget period must be weekly or monthly." };
  }
  const category = resolveBudgetCategory(
    dataset,
    input.categoryId,
    input.categoryName,
  );
  if (category.status === "invalid") {
    return { error: "Budget category was not found among expense categories." };
  }
  return {
    proposal: {
      id: input.id,
      kind: "create_budget",
      type: "expense",
      amount,
      description: name,
      categoryId: category.status === "resolved" ? category.categoryId : undefined,
      categoryName:
        category.status === "resolved" ? category.categoryName : undefined,
      budgetName: name,
      budgetPeriod: period || "monthly",
      accountId: "",
      accountName: "",
      date: input.date,
    },
  };
}

export function buildUpdateBudgetProposal(
  existing: Budget,
  input: {
    id: string;
    date: string;
    /** New budget name (omit to keep). */
    name?: unknown;
    amount?: unknown;
    categoryId?: unknown;
    categoryName?: unknown;
    period?: unknown;
  },
  dataset: FinancialQueryDataset,
): AiBudgetProposalResult {
  const hasChange =
    input.name !== undefined ||
    input.amount !== undefined ||
    input.categoryId !== undefined ||
    input.categoryName !== undefined ||
    input.period !== undefined;
  if (!hasChange) {
    return { error: "Specify what to change: name, amount, category, or period." };
  }

  let name = existing.name;
  if (input.name !== undefined) {
    const nextName =
      typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
    if (!nextName) return { error: "Budget name cannot be empty." };
    name = nextName;
  }

  let amount = Math.round(existing.amount * 100) / 100;
  if (input.amount !== undefined) {
    const nextAmount = parseBudgetAmount(input.amount);
    if (nextAmount === undefined) {
      return { error: "Budget amount must be a positive number." };
    }
    amount = nextAmount;
  }

  const existingPeriod: AiBudgetPeriod =
    existing.period === "weekly" ? "weekly" : "monthly";
  let period = existingPeriod;
  if (input.period !== undefined) {
    const parsed = parseAiBudgetPeriod(input.period);
    if (parsed === null || parsed === undefined) {
      return { error: "Budget period must be weekly or monthly." };
    }
    period = parsed;
  }

  const existingCategory = dataset.categories.find(
    (c) => c && !c.deleted && c.id === existing.categoryId,
  );
  let categoryId: string | undefined = existing.categoryId;
  let categoryName: string | undefined = existingCategory?.name;
  if (input.categoryId !== undefined || input.categoryName !== undefined) {
    if (
      isClearingCategoryValue(input.categoryId) ||
      isClearingCategoryValue(input.categoryName)
    ) {
      categoryId = undefined;
      categoryName = undefined;
    } else {
      const resolved = resolveBudgetCategory(
        dataset,
        input.categoryId,
        input.categoryName,
      );
      if (resolved.status !== "resolved") {
        return {
          error: "Budget category was not found among expense categories.",
        };
      }
      categoryId = resolved.categoryId;
      categoryName = resolved.categoryName;
    }
  }

  // The proposal materializes the FULL final state, so the card shows exact
  // values and Confirm writes exactly those (including a cleared category).
  return {
    proposal: {
      id: input.id,
      kind: "update_budget",
      type: "expense",
      amount,
      previousAmount: Math.round(existing.amount * 100) / 100,
      previousDescription: existing.name,
      description: name,
      categoryId,
      categoryName,
      previousCategoryName: existingCategory?.name,
      budgetId: existing.id,
      budgetName: name,
      budgetPeriod: period,
      previousBudgetPeriod: existingPeriod,
      accountId: "",
      accountName: "",
      date: input.date,
    },
  };
}

/** Exact form data Confirm saves for a create_budget proposal. */
export function budgetProposalToFormData(
  action: AiProposedTransactionAction,
  idempotencyKey: string,
): BudgetFormData {
  return {
    name: action.budgetName || action.description,
    amount: String(action.amount),
    categoryId: action.categoryId ?? null,
    period: action.budgetPeriod || "monthly",
    // Matches the manual budget form defaults.
    resetDay: 1,
    alertsEnabled: true,
    idempotencyKey,
  };
}

/** Exact update Confirm saves for an update_budget proposal. */
export function budgetProposalToUpdate(
  action: AiProposedTransactionAction,
): { id: string; updates: Partial<BudgetFormData> } {
  if (!action.budgetId) {
    throw new Error("Missing budget ID for update.");
  }
  return {
    id: action.budgetId,
    updates: {
      name: action.budgetName || action.description,
      amount: String(action.amount),
      // null clears the link; the card's final category is what saves.
      categoryId: action.categoryId ?? null,
      period: action.budgetPeriod || "monthly",
    },
  };
}

export interface AiProposalConfirmHandlers {
  deleteTransaction: (action: AiProposedTransactionAction) => Promise<void>;
  updateTransaction: (action: AiProposedTransactionAction) => Promise<void>;
  addTransaction: (
    action: AiProposedTransactionAction,
    idempotencyKey: string,
  ) => Promise<void>;
  transfer: (
    action: AiProposedTransactionAction,
    idempotencyKey: string,
  ) => Promise<void>;
  createBudget: (data: BudgetFormData) => Promise<void>;
  updateBudget: (
    id: string,
    updates: Partial<BudgetFormData>,
  ) => Promise<void>;
}

/**
 * The single confirm gate for AI proposals on both surfaces.
 *
 * `confirmed` must be true only from the card's explicit Confirm tap.
 * Without it this is a no-op (returns false, calls no handler) — in
 * particular a delete_transaction proposal deletes nothing until Confirm.
 * Budget creation carries the caller's idempotency key so a retried Confirm
 * (e.g. after a partial multi-action failure) cannot duplicate the budget;
 * budget editing and transaction deletion are naturally idempotent.
 */
export async function applyAiProposalOnConfirm(
  action: AiProposedTransactionAction,
  confirmed: boolean,
  handlers: AiProposalConfirmHandlers,
  idempotencyKey: string,
): Promise<boolean> {
  if (!confirmed) return false;

  switch (action.kind) {
    case "delete_transaction":
      await handlers.deleteTransaction(action);
      return true;
    case "update_transaction":
      await handlers.updateTransaction(action);
      return true;
    case "create_budget":
      await handlers.createBudget(
        budgetProposalToFormData(action, idempotencyKey),
      );
      return true;
    case "update_budget": {
      const { id, updates } = budgetProposalToUpdate(action);
      await handlers.updateBudget(id, updates);
      return true;
    }
    case "add_transaction":
    default:
      if (action.type === "transfer") {
        await handlers.transfer(action, idempotencyKey);
      } else {
        await handlers.addTransaction(action, idempotencyKey);
      }
      return true;
  }
}

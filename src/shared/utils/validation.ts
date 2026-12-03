// Data validation and cleaning utilities for Firebase sync
import { Transaction, TransactionType } from "../types";
import { normalizeMoney } from "./money";
import { normalizeSyncTimestamp } from "./syncTimestamp";

/**
 * Validates and cleans transaction data before database operations
 */
export const validateTransactionData = (
  transaction: Partial<Transaction>,
  isCreate: boolean = false,
): void => {
  if (transaction.amount !== undefined && transaction.amount <= 0) {
    throw new Error("Transaction amount must be greater than 0");
  }

  if (transaction.description !== undefined && !transaction.description.trim()) {
    throw new Error("Transaction description is required");
  }

  if (
    transaction.type !== undefined &&
    !["income", "expense", "debt", "transfer"].includes(transaction.type)
  ) {
    throw new Error("Valid transaction type is required");
  }

  if (transaction.type === "transfer") {
    if (
      transaction.accountId &&
      transaction.toAccountId &&
      transaction.accountId === transaction.toAccountId
    ) {
      throw new Error("Source and destination accounts must be different");
    }
  }

  if (isCreate) {
    if (!transaction.amount || transaction.amount <= 0) {
      throw new Error("Transaction amount must be greater than 0");
    }
    if (!transaction.description?.trim()) {
      throw new Error("Transaction description is required");
    }
    if (!transaction.type) {
      throw new Error("Valid transaction type is required");
    }
    const isBalanceAdjustment =
      transaction.description?.trim().toLowerCase() === "balance adjustment";

    if (
      transaction.type !== "transfer" &&
      !isBalanceAdjustment &&
      !transaction.categoryId
    ) {
      throw new Error("Transaction category is required");
    }
    if (transaction.type === "transfer") {
      if (!transaction.accountId) {
        throw new Error("Source account is required for transfer");
      }
      if (!transaction.toAccountId) {
        throw new Error("Destination account is required for transfer");
      }
      if (transaction.accountId === transaction.toAccountId) {
        throw new Error("Source and destination accounts must be different");
      }
    }
  }
};

/**
 * Cleans transaction data by removing undefined values and normalizing optional fields
 */
export const cleanTransactionData = (transaction: any): any => {
  const cleaned = {
    ...transaction,
    categoryId: transaction.categoryId || transaction.category_id || null,
    budgetId: transaction.budgetId || null,
    accountId: transaction.accountId || transaction.account_id || "default_cash",
    toAccountId: transaction.toAccountId || transaction.to_account_id || null,
    receiptUri: transaction.receiptUri || null,
    note: transaction.note?.trim() || null,
    // Ensure numbers are properly typed and normalized to minor units
    amount: normalizeMoney(transaction.amount),
  };

  // Handle date fields safely
  const parsedDate = safeParseDate(transaction.date);
  cleaned.date = parsedDate || new Date().toISOString();

  if (transaction.duplicatedAt) {
    const parsedDuplicatedAt = safeParseDate(transaction.duplicatedAt);
    cleaned.duplicatedAt = parsedDuplicatedAt;
  } else {
    cleaned.duplicatedAt = null;
  }

  if (transaction.updatedAt) {
    const parsedUpdatedAt = safeParseDate(transaction.updatedAt);
    cleaned.updatedAt = parsedUpdatedAt ? new Date(parsedUpdatedAt).getTime() : Date.now();
  }

  return cleaned;
};

/**
 * Validates budget data
 */
export const validateBudgetData = (budget: any): void => {
  if (!budget.name?.trim()) {
    throw new Error("Budget name is required");
  }

  if (!budget.amount || budget.amount <= 0) {
    throw new Error("Budget amount must be greater than 0");
  }

  if (budget.resetDay && (budget.resetDay < 1 || budget.resetDay > 31)) {
    throw new Error("Reset day must be between 1 and 31");
  }
};

/**
 * Cleans budget data
 */
export const cleanBudgetData = (budget: any): any => {
  const cleaned = {
    ...budget,
    name: budget.name?.trim() || "",
    amount: normalizeMoney(budget.amount),
    currentBalance: normalizeMoney(budget.currentBalance ?? budget.amount),
    period: budget.period === "weekly" ? "weekly" : "monthly",
    alertsEnabled: budget.alertsEnabled === false ? false : true,
    resetDay: Number(budget.resetDay) || 1,
  };

  // Handle date fields safely
  if (budget.createdAt) {
    const parsedCreatedAt = safeParseDate(budget.createdAt);
    cleaned.createdAt = parsedCreatedAt || new Date().toISOString();
  }

  if (budget.updatedAt) {
    const parsedUpdatedAt = safeParseDate(budget.updatedAt);
    cleaned.updatedAt = parsedUpdatedAt || new Date().toISOString();
  }

  if (budget.syncUpdatedAt) {
    const parsedSyncUpdatedAt = safeParseDate(budget.syncUpdatedAt);
    cleaned.syncUpdatedAt = parsedSyncUpdatedAt ? new Date(parsedSyncUpdatedAt).getTime() : Date.now();
  }

  return cleaned;
};

/**
 * Validates category data
 */
export const validateCategoryData = (category: any): void => {
  if (!category.name?.trim()) {
    throw new Error("Category name is required");
  }

  if (!category.type || !["income", "expense"].includes(category.type)) {
    throw new Error("Valid category type is required");
  }
};

/**
 * Safe date parsing helper
 */
import { parse, isValid } from "date-fns";

const safeParseDate = (dateValue: any): string | null => {
  if (!dateValue) return null;

  try {
    // Handle Firestore Timestamp
    if (dateValue && typeof dateValue === "object" && "toDate" in dateValue) {
      return dateValue.toDate().toISOString();
    }

    // Handle epoch timestamp (number)
    if (typeof dateValue === "number") {
      const date = new Date(dateValue);
      if (!isNaN(date.getTime()) && date.getFullYear() > 1900 && date.getFullYear() < 2100) {
        return date.toISOString();
      }
    }

    // Handle string dates
    if (typeof dateValue === "string") {
      const trimmed = dateValue.trim();
      // Preserve current local clock time for date-only "YYYY-MM-DD" strings instead of UTC midnight (00:00Z)
      const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (dateOnlyMatch) {
        const now = new Date();
        const year = parseInt(dateOnlyMatch[1], 10);
        const month = parseInt(dateOnlyMatch[2], 10) - 1;
        const day = parseInt(dateOnlyMatch[3], 10);
        const localDate = new Date(
          year,
          month,
          day,
          now.getHours(),
          now.getMinutes(),
          now.getSeconds(),
          now.getMilliseconds(),
        );
        if (!isNaN(localDate.getTime()) && localDate.getFullYear() > 1900 && localDate.getFullYear() < 2100) {
          return localDate.toISOString();
        }
      }

      // First try native Date parsing (covers ISO and many formats)
      const nativeDate = new Date(trimmed);
      if (!isNaN(nativeDate.getTime()) && nativeDate.getFullYear() > 1900 && nativeDate.getFullYear() < 2100) {
        return nativeDate.toISOString();
      }

      // Try several common human-friendly formats (e.g. 'Oct 06, 2025' or 'October 6, 2025')
      const formats = ["MMM dd, yyyy", "MMM d, yyyy", "MMMM dd, yyyy", "MMMM d, yyyy", "MM/dd/yyyy", "M/d/yyyy"];

      for (const fmt of formats) {
        try {
          const parsed = parse(dateValue, fmt, new Date());
          if (isValid(parsed) && parsed.getFullYear() > 1900 && parsed.getFullYear() < 2100) {
            return parsed.toISOString();
          }
        } catch (e) {
          // ignore and try next format
        }
      }
    }

    return null;
  } catch (error) {
    console.warn("Date parsing failed:", dateValue, error);
    return null;
  }
};

/**
 * Cleans category data
 */
export const cleanCategoryData = (category: any): any => {
  const cleaned = {
    ...category,
    name: category.name?.trim() || "",
    type: category.type,
    color: category.color || null,
    entryCount: Number(category.entryCount) || 0,
  };

  // Handle date fields safely
  if (category.createdAt) {
    const parsedCreatedAt = safeParseDate(category.createdAt);
    cleaned.createdAt = parsedCreatedAt || new Date().toISOString();
  }

  if (category.updatedAt) {
    const parsedUpdatedAt = safeParseDate(category.updatedAt);
    cleaned.updatedAt = parsedUpdatedAt ? new Date(parsedUpdatedAt).getTime() : Date.now();
  }

  return cleaned;
};

/**
 * Generic function to clean any data for Firestore
 */
export const cleanDataForFirestore = (data: any): any => {
  if (data === null || data === undefined) {
    return null;
  }

  if (Array.isArray(data)) {
    return data.map((item) => cleanDataForFirestore(item));
  }

  if (typeof data === "object") {
    const cleaned: any = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleaned[key] = cleanDataForFirestore(value);
      }
    }
    return cleaned;
  }

  return data;
};

/**
 * Cleans settings data by removing undefined values and ensuring proper types
 */
export const cleanSettingsData = (settings: any): any => {
  const cleaned = {
    ...settings,
    // Ensure numeric fields are properly typed
    billingPeriodStartDay: Number(settings.billingPeriodStartDay || settings.billing_period_start_day || 1),
    // Ensure boolean fields are properly typed
    firebaseSync: Boolean(settings.firebaseSync || settings.firebase_sync || false),
    // Ensure string fields are properly typed
    currency: String(settings.currency || "USD"),
    theme: settings.theme === "light" ? "light" : "dark", // Default to dark
    id: settings.id || "default",
  };

  // Handle date fields safely
  if (settings.createdAt) {
    const parsedCreatedAt = safeParseDate(settings.createdAt);
    cleaned.createdAt = parsedCreatedAt || new Date().toISOString();
  } else {
    cleaned.createdAt = new Date().toISOString();
  }

  if (settings.updatedAt) {
    const parsedUpdatedAt = safeParseDate(settings.updatedAt);
    cleaned.updatedAt = parsedUpdatedAt || new Date().toISOString();
  } else {
    cleaned.updatedAt = new Date().toISOString();
  }

  // Handle sync fields
  cleaned.syncUpdatedAt = normalizeSyncTimestamp(
    settings.syncUpdatedAt ?? settings.sync_updated_at ?? settings.updatedAt ?? settings.updated_at,
  );
  cleaned.deleted = Boolean(settings.deleted || false);
  cleaned.syncStatus = settings.syncStatus || "pending";

  // Remove any undefined values
  Object.keys(cleaned).forEach((key) => {
    if (cleaned[key] === undefined) {
      delete cleaned[key];
    }
  });

  return cleaned;
};

/**
 * Cleans debt data by removing undefined values and ensuring required fields
 */
export const cleanDebtData = (debt: any): any => {
  const rawTotalAmount =
    debt.totalAmount !== undefined && debt.totalAmount !== null
      ? debt.totalAmount
      : debt.total_amount !== undefined && debt.total_amount !== null
      ? debt.total_amount
      : debt.amount !== undefined && debt.amount !== null
      ? debt.amount
      : 0;
  const rawCurrentBalance =
    debt.currentBalance !== undefined && debt.currentBalance !== null
      ? debt.currentBalance
      : debt.current_balance !== undefined && debt.current_balance !== null
      ? debt.current_balance
      : rawTotalAmount;

  const cleaned = {
    ...debt,
    type: debt.type === "owed_to_me" || debt.debt_type === "owed_to_me" ? "owed_to_me" : "i_owe",
    // Ensure required numeric fields are properly typed and preserve 0 for paid-off debts
    totalAmount: normalizeMoney(rawTotalAmount),
    currentBalance: normalizeMoney(rawCurrentBalance),
    // Ensure optional numeric fields are properly typed
    interestRate: debt.interestRate !== undefined ? Number(debt.interestRate) : debt.interest_rate !== undefined ? Number(debt.interest_rate) : null,
    minimumPayment:
      debt.minimumPayment !== undefined && debt.minimumPayment !== null
        ? normalizeMoney(debt.minimumPayment)
        : debt.minimum_payment !== undefined && debt.minimum_payment !== null
        ? normalizeMoney(debt.minimum_payment)
        : null,
    // Ensure string fields are properly typed
    name: String(debt.name || "Unnamed Debt"),
    creditor: debt.creditor ? String(debt.creditor) : null,
    description: debt.description ? String(debt.description) : null,
    categoryId: debt.categoryId || debt.category_id || null,
    budgetId: debt.budgetId || debt.budget_id || null,
    id: debt.id || `debt_${Date.now()}`,
  };

  // Handle date fields safely
  if (debt.dueDate || debt.due_date) {
    const parsedDueDate = safeParseDate(debt.dueDate || debt.due_date);
    cleaned.dueDate = parsedDueDate;
  } else {
    cleaned.dueDate = null;
  }

  if (debt.createdAt || debt.created_at) {
    const parsedCreatedAt = safeParseDate(debt.createdAt || debt.created_at);
    cleaned.createdAt = parsedCreatedAt || new Date().toISOString();
  } else {
    cleaned.createdAt = new Date().toISOString();
  }

  if (debt.updatedAt || debt.updated_at) {
    const parsedUpdatedAt = safeParseDate(debt.updatedAt || debt.updated_at);
    cleaned.updatedAt = parsedUpdatedAt || new Date().toISOString();
  } else {
    cleaned.updatedAt = new Date().toISOString();
  }

  // Handle sync fields
  cleaned.syncUpdatedAt = Number(debt.syncUpdatedAt || debt.sync_updated_at || Date.now());
  cleaned.deleted = Boolean(debt.deleted || false);
  cleaned.syncStatus = debt.syncStatus || debt.sync_status || "pending";

  // Validation: ensure totalAmount is greater than 0
  if (cleaned.totalAmount <= 0) {
    console.warn(`⚠️ Invalid totalAmount for debt ${cleaned.id}: ${cleaned.totalAmount}, setting to 1`);
    cleaned.totalAmount = 1; // Set minimum valid value
  }

  // Validation: ensure currentBalance is not negative
  if (cleaned.currentBalance < 0) {
    console.warn(`⚠️ Invalid currentBalance for debt ${cleaned.id}: ${cleaned.currentBalance}, setting to 0`);
    cleaned.currentBalance = 0;
  }

  // Validation: currentBalance should not exceed totalAmount
  if (cleaned.currentBalance > cleaned.totalAmount) {
    console.warn(`⚠️ currentBalance (${cleaned.currentBalance}) exceeds totalAmount (${cleaned.totalAmount}) for debt ${cleaned.id}, adjusting`);
    cleaned.currentBalance = cleaned.totalAmount;
  }

  // Remove any undefined values
  Object.keys(cleaned).forEach((key) => {
    if (cleaned[key] === undefined) {
      delete cleaned[key];
    }
  });

  return cleaned;
};

/**
 * Cleans debt payment data by removing undefined values and ensuring required fields
 */
export const cleanDebtPaymentData = (payment: any): any => {
  const cleaned = {
    ...payment,
    // Ensure required numeric fields are properly typed and have valid values
    amount: normalizeMoney(payment.amount || 0),
    principal: normalizeMoney(payment.principal || payment.amount || 0),
    interest: normalizeMoney(payment.interest || 0),
    // Ensure required string fields
    debtId: payment.debtId || payment.debt_id || "",
    id: payment.id || `payment_${Date.now()}`,
    // Optional fields
    note: payment.note ? String(payment.note) : null,
    linkedTransactionId: payment.linkedTransactionId || payment.linked_transaction_id || null,
  };

  // Handle date fields safely
  if (payment.date) {
    const parsedDate = safeParseDate(payment.date);
    cleaned.date = parsedDate || new Date().toISOString();
  } else {
    cleaned.date = new Date().toISOString();
  }

  if (payment.paymentDate || payment.payment_date) {
    const parsedPaymentDate = safeParseDate(payment.paymentDate || payment.payment_date);
    cleaned.paymentDate = parsedPaymentDate || cleaned.date;
  } else {
    cleaned.paymentDate = cleaned.date;
  }

  if (payment.createdAt || payment.created_at) {
    const parsedCreatedAt = safeParseDate(payment.createdAt || payment.created_at);
    cleaned.createdAt = parsedCreatedAt || new Date().toISOString();
  } else {
    cleaned.createdAt = new Date().toISOString();
  }

  if (payment.updatedAt || payment.updated_at) {
    const parsedUpdatedAt = safeParseDate(payment.updatedAt || payment.updated_at);
    cleaned.updatedAt = parsedUpdatedAt || new Date().toISOString();
  } else {
    cleaned.updatedAt = new Date().toISOString();
  }

  // Handle sync fields
  cleaned.syncUpdatedAt = Number(payment.syncUpdatedAt || payment.sync_updated_at || Date.now());
  cleaned.deleted = Boolean(payment.deleted || false);
  cleaned.syncStatus = payment.syncStatus || payment.sync_status || "pending";

  // Validation: ensure amount is greater than 0
  if (cleaned.amount <= 0) {
    console.warn(`⚠️ Invalid amount for debt payment ${cleaned.id}: ${cleaned.amount}, setting to 1`);
    cleaned.amount = 1;
    cleaned.principal = 1;
  }

  // Validation: ensure principal + interest equals amount
  if (Math.abs(cleaned.principal + cleaned.interest - cleaned.amount) > 0.01) {
    console.warn(
      `⚠️ Principal (${cleaned.principal}) + Interest (${cleaned.interest}) != Amount (${cleaned.amount}) for payment ${cleaned.id}, adjusting`
    );
    // Prioritize principal, set interest to remaining
    cleaned.principal = cleaned.amount - cleaned.interest;
    if (cleaned.principal < 0) {
      cleaned.principal = cleaned.amount;
      cleaned.interest = 0;
    }
  }

  // Validation: ensure debtId is provided
  if (!cleaned.debtId) {
    throw new Error(`Debt payment ${cleaned.id} is missing required debtId field`);
  }

  // Remove any undefined values
  Object.keys(cleaned).forEach((key) => {
    if (cleaned[key] === undefined) {
      delete cleaned[key];
    }
  });

  return cleaned;
};

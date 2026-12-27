import { fromMinorUnits, toMinorUnits } from "./money";

export interface SafeToSpendInput {
  totalBudget: number;
  budgetedExpenses: number;
  netBalance: number;
  daysLeftInPeriod: number;
}

export interface SafeToSpendResult {
  remainingBudget: number;
  dailySafeToSpend: number;
  budgetPercentUsed: number;
  isOverBudget: boolean;
  source: "budget" | "net_balance";
}

/**
 * Single source of truth for Safe-to-Spend calculations across Dashboard,
 * Android Home Widget, Smart Nudges, Analysis, and Proactive Insights.
 * Uses integer minor units exclusively (zero floating-point money math).
 */
export function calculateSafeToSpend(input: SafeToSpendInput): SafeToSpendResult {
  const safeDays = Math.max(1, Math.floor(Number.isFinite(input.daysLeftInPeriod) ? input.daysLeftInPeriod : 1));
  const totalBudgetMinor = Math.max(0, toMinorUnits(input.totalBudget));
  const budgetedExpensesMinor = Math.max(0, toMinorUnits(input.budgetedExpenses));
  const netBalanceMinor = toMinorUnits(input.netBalance);

  if (totalBudgetMinor > 0) {
    const remainingMinor = Math.max(0, totalBudgetMinor - budgetedExpensesMinor);
    const dailySafeMinor = Math.floor(remainingMinor / safeDays);
    const budgetPercentUsed = Math.min(
      100,
      Math.round((budgetedExpensesMinor * 100) / totalBudgetMinor),
    );
    return {
      remainingBudget: fromMinorUnits(remainingMinor),
      dailySafeToSpend: fromMinorUnits(dailySafeMinor),
      budgetPercentUsed,
      isOverBudget: budgetedExpensesMinor > totalBudgetMinor,
      source: "budget",
    };
  }

  const remainingMinor = Math.max(0, netBalanceMinor);
  const dailySafeMinor = Math.floor(remainingMinor / safeDays);
  return {
    remainingBudget: fromMinorUnits(remainingMinor),
    dailySafeToSpend: fromMinorUnits(dailySafeMinor),
    budgetPercentUsed: 0,
    isOverBudget: false,
    source: "net_balance",
  };
}

const WESTERN_TO_ARABIC_INDIC: Record<string, string> = {
  "0": "٠",
  "1": "١",
  "2": "٢",
  "3": "٣",
  "4": "٤",
  "5": "٥",
  "6": "٦",
  "7": "٧",
  "8": "٨",
  "9": "٩",
};

export function toArabicIndicDigits(value: string): string {
  return value.replace(/[0-9]/g, (d) => WESTERN_TO_ARABIC_INDIC[d] ?? d);
}

/**
 * Formats an amount for compact surfaces (Android widget, notifications, badges)
 * using integer minor units and respecting Arabic-Indic vs Western digit settings.
 */
export function formatCompactNumber(
  amount: number,
  options?: { useArabicIndic?: boolean; maxCompact?: boolean },
): string {
  const minor = toMinorUnits(amount);
  const absMajor = fromMinorUnits(Math.abs(minor));
  const sign = minor < 0 ? "-" : "";

  let formatted: string;
  if (options?.maxCompact && absMajor >= 1_000_000) {
    formatted = `${(absMajor / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  } else if (options?.maxCompact && absMajor >= 100_000) {
    formatted = `${Math.round(absMajor / 1_000)}K`;
  } else {
    formatted = absMajor.toLocaleString("en-US", {
      minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
  }

  const out = `${sign}${formatted}`;
  return options?.useArabicIndic ? toArabicIndicDigits(out) : out;
}

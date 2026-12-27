import { VALIDATION } from "../../shared/constants";
import type { Category, WalletAccount } from "../../shared/types";

export type ValidatedDeepLink =
  | {
      route: "quick-add";
      walletId: string;
      categoryId?: string;
      amount?: number;
      focusAmount: boolean;
      focusCategory: boolean;
    }
  | {
      route: "voice-capture";
      /** Always false for external deep links: never auto-start microphone from external intents. */
      autoStart: false;
    }
  | { route: "scan-receipt" }
  | { route: "wallets"; createCash: boolean }
  | null;

export function parseAndValidateFinancyDeepLink(
  rawUrl: string,
  context: {
    wallets?: WalletAccount[];
    categories?: Category[];
  } = {},
): ValidatedDeepLink {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol.toLowerCase() !== "financy:") return null;
    const host = (parsed.hostname || "").toLowerCase();

    if (host === "quick-add") {
      const wallets = context.wallets || [];
      const categories = context.categories || [];
      const rawWallet = (parsed.searchParams.get("wallet") || "").trim();
      const rawCategory = (parsed.searchParams.get("categoryId") || "").trim();
      const rawAmount = parsed.searchParams.get("amount");
      const rawFocus = (parsed.searchParams.get("focus") || "").trim().toLowerCase();

      // Wallet validation: only allow "cash" or an existing active non-secret wallet
      let walletId = "cash";
      if (rawWallet && rawWallet !== "cash") {
        const matchedWallet = wallets.find(
          (w) => w && !w.deleted && !w.archived && !w.isSecret && w.id === rawWallet,
        );
        if (matchedWallet) {
          walletId = matchedWallet.id;
        }
      }

      // Category validation: only accept an existing non-deleted category
      let categoryId: string | undefined;
      if (rawCategory) {
        const matchedCategory = categories.find((c) => c && !c.deleted && c.id === rawCategory);
        if (matchedCategory) {
          categoryId = matchedCategory.id;
        }
      }

      // Amount validation: finite, positive, and within sane bounds
      let amount: number | undefined;
      if (rawAmount !== null && rawAmount.trim() !== "") {
        const num = Number(rawAmount);
        if (
          Number.isFinite(num) &&
          num >= VALIDATION.TRANSACTION.MIN_AMOUNT &&
          num <= VALIDATION.TRANSACTION.MAX_AMOUNT
        ) {
          amount = Math.round(num * 100) / 100;
        }
      }

      const focusCategory = rawFocus === "category" || (amount !== undefined && !categoryId);
      const focusAmount = rawFocus === "amount" || (amount === undefined && !focusCategory);

      return {
        route: "quick-add",
        walletId,
        categoryId,
        amount,
        focusAmount,
        focusCategory,
      };
    }

    if (host === "voice-capture") {
      // Security A3: never auto-start microphone from external deep links
      return {
        route: "voice-capture",
        autoStart: false,
      };
    }

    if (host === "scan-receipt") {
      return { route: "scan-receipt" };
    }

    if (host === "wallets") {
      return {
        route: "wallets",
        createCash: parsed.searchParams.get("createCash") === "true",
      };
    }

    return null;
  } catch {
    return null;
  }
}

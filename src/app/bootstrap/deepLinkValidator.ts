import { VALIDATION } from "../../shared/constants";
import type { Category, WalletAccount } from "../../shared/types";
import { parseLocaleMoneyNumber } from "../../shared/utils/money";
import { isSecretWallet } from "../../features/wallets/model/walletVisibility";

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
  | { route: "pending-review" }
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

      // A3 wallet validation: an explicitly named wallet must exist and be
      // active + non-secret. Unknown/secret/archived/deleted ids REJECT the
      // link — never silently fall back to cash (that misattributes money).
      let walletId: string;
      if (rawWallet && rawWallet !== "cash") {
        const matchedWallet = wallets.find(
          (w) =>
            w && !w.deleted && !w.archived && !isSecretWallet(w) && w.id === rawWallet,
        );
        if (!matchedWallet) return null;
        walletId = matchedWallet.id;
      } else {
        // Cash default: verify a real active non-secret cash wallet exists.
        const cashWallet =
          wallets.find(
            (w) =>
              w &&
              !w.deleted &&
              !w.archived &&
              !isSecretWallet(w) &&
              w.type === "cash" &&
              w.id === "default_cash",
          ) ||
          wallets.find(
            (w) =>
              w && !w.deleted && !w.archived && !isSecretWallet(w) && w.type === "cash",
          );
        if (!cashWallet) {
          // No cash wallet to log against: send the user to create one
          // instead of prefilling a phantom "cash"/default_cash account.
          return { route: "wallets", createCash: true };
        }
        walletId = cashWallet.id;
      }

      // A3 category validation: quick-add is an expense, so the category
      // must exist, be non-deleted, and be expense type. An explicitly
      // invalid category rejects the link (when the catalog is loaded).
      let categoryId: string | undefined;
      if (rawCategory) {
        const matchedCategory = categories.find(
          (c) => c && !c.deleted && c.type === "expense" && c.id === rawCategory,
        );
        if (matchedCategory) {
          categoryId = matchedCategory.id;
        } else if (categories.length > 0) {
          return null;
        }
        // Catalog not hydrated yet: drop the category rather than the link.
      }

      // Amount validation: shared decimal-comma parser ("12,50" -> 12.5),
      // finite, positive, and within sane bounds.
      let amount: number | undefined;
      if (rawAmount !== null && rawAmount.trim() !== "") {
        const num = parseLocaleMoneyNumber(rawAmount.trim());
        if (
          num !== undefined &&
          num >= VALIDATION.TRANSACTION.MIN_AMOUNT &&
          num <= VALIDATION.TRANSACTION.MAX_AMOUNT
        ) {
          amount = num;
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

    if (host === "pending-review") {
      return { route: "pending-review" };
    }

    return null;
  } catch {
    return null;
  }
}

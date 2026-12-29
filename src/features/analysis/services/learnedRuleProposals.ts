import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { resolveWithLearnedRules } from "../../transactions/services/learningRulesService";
import { isSecretWallet } from "../../wallets/model/walletVisibility";
import type { FinancialQueryDataset } from "../model/financialQueryEngine";
import type { AiProposedTransactionAction } from "./aiChatService";

/**
 * Consults the user's learned merchant rules for an AI-proposed transaction
 * BEFORE the proposal card is shown, so the category/wallet on the card are
 * exactly what Confirm saves.
 *
 * Previously AI chat / live voice only *learned* from confirmations, and the
 * confirm handlers silently swapped in an exact rule's category at save time
 * (card said one category, the saved transaction had another, and a user edit
 * of the card was silently reverted). Applying the rule here, at proposal
 * creation, fixes both: the correction is visible and editable.
 *
 * Scope:
 * - add/update proposals only. Delete proposals describe an existing
 *   transaction and must not be rewritten; transfers have no category and a
 *   merchant rule must never redirect a transfer's source wallet.
 * - Only a matched merchant rule (exact or fuzzy, i.e. decision.matchedRuleId)
 *   may override the AI's category/wallet. With no rule match the proposal is
 *   returned untouched.
 * - A rule pointing at a deleted/wrong-type category, or a deleted/archived
 *   (or, unless allowed, secret) wallet, is ignored for that field rather
 *   than showing a name/id the confirm path cannot save.
 * - If the rule changes the category and the attached budget belongs to a
 *   different category, the budget is re-matched to the new category (or
 *   cleared when none matches) so the card never pairs a budget with the
 *   wrong category. Budgets with no category link are kept.
 */
export async function applyLearnedRulesToProposal(
  action: AiProposedTransactionAction,
  dataset: FinancialQueryDataset,
  options?: { allowSecretWallets?: boolean },
): Promise<AiProposedTransactionAction> {
  if (
    action.kind === "delete_transaction" ||
    // Budget proposals carry the budget name/category the user asked for; a
    // merchant rule must never rewrite them.
    action.kind === "create_budget" ||
    action.kind === "update_budget" ||
    action.type === "transfer"
  ) {
    return action;
  }

  let decision;
  try {
    decision = await resolveWithLearnedRules({
      description: action.description,
      parsedCategoryId: action.categoryId,
      // Deliberately no parsedWalletId: resolveWithLearnedRules ranks a
      // parsed wallet ABOVE a merchant rule's wallet (sender > parsed >
      // exact > fuzzy), and AI proposals always carry a (often defaulted)
      // wallet, so passing it would make the rule wallet never win. Omitting
      // it means decision.walletId is the rule's wallet or undefined, and we
      // fall back to the proposal's wallet below.
      fromAiOnly: true,
      type: action.type,
    });
  } catch {
    // Rules are an enhancement; a DB hiccup must not block the proposal.
    return action;
  }

  if (!decision.matchedRuleId) return action;

  let categoryId = action.categoryId;
  let categoryName = action.categoryName;
  if (decision.categoryId && decision.categoryId !== action.categoryId) {
    const ruleCategory = dataset.categories.find(
      (c) => c && !c.deleted && c.id === decision.categoryId && c.type === action.type,
    );
    if (ruleCategory) {
      categoryId = ruleCategory.id;
      categoryName = ruleCategory.name;
    }
  }

  const allowSecretWallets =
    options?.allowSecretWallets ?? Boolean(dataset.includeSecretVaults);
  let accountId = action.accountId;
  let accountName = action.accountName;
  if (decision.walletId && decision.walletId !== action.accountId) {
    const ruleWallet = dataset.wallets.find(
      (w) =>
        w &&
        !w.deleted &&
        !w.archived &&
        w.id === decision.walletId &&
        (allowSecretWallets || !isSecretWallet(w)),
    );
    if (ruleWallet) {
      accountId = ruleWallet.id;
      accountName = ruleWallet.name;
    }
  }

  let budgetId = action.budgetId;
  let budgetName = action.budgetName;
  if (action.type === "expense" && categoryId !== action.categoryId && action.budgetId) {
    const attachedBudget = dataset.budgets.find(
      (b) => b && !b.deleted && b.id === action.budgetId,
    );
    if (attachedBudget?.categoryId && attachedBudget.categoryId !== categoryId) {
      const rematched = findMatchingBudgetForCategory(
        dataset.budgets.filter((b) => b && !b.deleted),
        categoryId,
      );
      budgetId = rematched?.id;
      budgetName = rematched?.name;
    }
  }

  if (
    categoryId === action.categoryId &&
    accountId === action.accountId &&
    budgetId === action.budgetId
  ) {
    return action;
  }

  return {
    ...action,
    categoryId,
    categoryName,
    accountId,
    accountName,
    budgetId,
    budgetName,
  };
}

export async function applyLearnedRulesToProposals(
  actions: AiProposedTransactionAction[],
  dataset: FinancialQueryDataset,
  options?: { allowSecretWallets?: boolean },
): Promise<AiProposedTransactionAction[]> {
  return Promise.all(
    actions.map((action) => applyLearnedRulesToProposal(action, dataset, options)),
  );
}

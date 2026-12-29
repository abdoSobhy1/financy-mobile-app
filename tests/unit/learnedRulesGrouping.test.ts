/**
 * Learned Rules accordion grouping/search helpers
 * (src/features/settings/utils/learnedRulesGrouping.ts).
 */
import assert from "node:assert/strict";
import {
  filterMerchantRules,
  filterSenderRules,
  groupMerchantRulesByCategory,
  groupSenderRulesByWallet,
  NO_WALLET_GROUP_KEY,
  UNCATEGORIZED_GROUP_KEY,
} from "../../src/features/settings/utils/learnedRulesGrouping";

const categories: Record<string, string> = {
  food: "Food",
  transport: "Transport",
  bills: "Bills",
};
const wallets: Record<string, string> = { cib: "CIB", cash: "Cash" };

const merchant = (id: string, keyword: string, categoryId: string | null) => ({
  id,
  displayKeyword: keyword,
  normalizedKeyword: keyword.toLowerCase(),
  categoryId,
});
const sender = (id: string, name: string, walletId: string | null, defaultCategoryId: string | null = null) => ({
  id,
  normalizedSender: name,
  walletId,
  defaultCategoryId,
});

export function runLearnedRulesGroupingTests() {
  // --- Merchant grouping: largest first, ties alphabetical, order kept inside ---
  const rules = [
    merchant("1", "Uber", "transport"),
    merchant("2", "Starbucks", "food"),
    merchant("3", "McDonald's", "food"),
    merchant("4", "Vodafone", "bills"),
    merchant("5", "Careem", "transport"),
    merchant("6", "KFC", "food"),
  ];
  const groups = groupMerchantRulesByCategory(rules, categories);
  assert.deepEqual(
    groups.map((g) => [g.label, g.rules.length]),
    [
      ["Food", 3],
      ["Transport", 2],
      ["Bills", 1],
    ],
    "merchant groups sorted largest-first with counts",
  );
  assert.deepEqual(
    groups[0].rules.map((r) => r.id),
    ["2", "3", "6"],
    "input order preserved inside a group",
  );
  assert.equal(groups[0].key, "merchant:food");

  // Tie on size -> alphabetical by label.
  const tied = groupMerchantRulesByCategory(
    [merchant("1", "Uber", "transport"), merchant("2", "Vodafone", "bills")],
    categories,
  );
  assert.deepEqual(tied.map((g) => g.label), ["Bills", "Transport"]);

  // Missing category, null category, and deleted category all land in the
  // trailing fallback group (never dropped, even when it is the largest).
  const withOrphans = groupMerchantRulesByCategory(
    [
      merchant("1", "Ghost A", null),
      merchant("2", "Ghost B", "deleted-cat"),
      merchant("3", "Ghost C", null),
      merchant("4", "Starbucks", "food"),
    ],
    categories,
  );
  assert.equal(withOrphans.length, 2);
  assert.equal(withOrphans[0].label, "Food");
  assert.equal(withOrphans[1].key, UNCATEGORIZED_GROUP_KEY);
  assert.equal(withOrphans[1].label, "No category");
  assert.deepEqual(withOrphans[1].rules.map((r) => r.id), ["1", "2", "3"]);

  assert.deepEqual(groupMerchantRulesByCategory([], categories), []);

  // --- Sender grouping by wallet ---
  const senderGroups = groupSenderRulesByWallet(
    [
      sender("1", "CIB", "cib"),
      sender("2", "INSTAPAY", null, "bills"),
      sender("3", "NBE", "cib"),
      sender("4", "OLDWALLET", "deleted-wallet"),
      sender("5", "ATM", "cash"),
    ],
    wallets,
  );
  assert.deepEqual(
    senderGroups.map((g) => [g.label, g.rules.length]),
    [
      ["CIB", 2],
      ["Cash", 1],
      ["No wallet (category only)", 2],
    ],
    "sender groups by wallet, no-wallet/deleted-wallet group last",
  );
  assert.equal(senderGroups[2].key, NO_WALLET_GROUP_KEY);
  assert.deepEqual(groupSenderRulesByWallet([], wallets), []);

  // --- Search filtering ---
  assert.deepEqual(
    filterMerchantRules(rules, "  ", categories).map((r) => r.id),
    rules.map((r) => r.id),
    "blank query returns everything",
  );
  assert.deepEqual(
    filterMerchantRules(rules, "STAR", categories).map((r) => r.id),
    ["2"],
    "keyword match is case-insensitive",
  );
  assert.deepEqual(
    filterMerchantRules(rules, "transport", categories).map((r) => r.id),
    ["1", "5"],
    "category-name match returns the whole category",
  );
  assert.deepEqual(filterMerchantRules(rules, "no-such-thing", categories), []);

  const senders = [
    sender("1", "CIB", "cib"),
    sender("2", "INSTAPAY", null, "bills"),
    sender("3", "NBE", "cash"),
  ];
  assert.deepEqual(filterSenderRules(senders, "insta", wallets, categories).map((s) => s.id), ["2"]);
  assert.deepEqual(filterSenderRules(senders, "cash", wallets, categories).map((s) => s.id), ["3"], "wallet-name match");
  assert.deepEqual(filterSenderRules(senders, "bills", wallets, categories).map((s) => s.id), ["2"], "default-category match");
  assert.deepEqual(filterSenderRules(senders, "", wallets).length, 3);

  // Search + grouping compose: only matching groups remain, with match counts.
  const searched = groupMerchantRulesByCategory(
    filterMerchantRules(rules, "food", categories),
    categories,
  );
  assert.deepEqual(searched.map((g) => [g.label, g.rules.length]), [["Food", 3]]);

  console.log("learnedRulesGrouping tests passed");
}

/**
 * Pure grouping/search helpers for the Learned Rules screen accordion.
 *
 * Merchant rules are grouped by the category they assign (the dimension
 * that actually grows to dozens of rules); sender rules are grouped by
 * the wallet they assign. Rules with no category/wallet — or whose
 * category/wallet no longer exists — land in a trailing fallback group
 * so they stay visible and deletable instead of disappearing.
 *
 * No React Native imports: unit-tested directly in
 * tests/unit/learnedRulesGrouping.test.ts.
 */

export interface RuleGroup<T> {
  /** Stable accordion key, e.g. "merchant:<categoryId>". */
  key: string;
  label: string;
  rules: T[];
}

export interface GroupableMerchantRule {
  categoryId: string | null;
  displayKeyword: string;
  normalizedKeyword?: string;
}

export interface GroupableSenderRule {
  walletId: string | null;
  normalizedSender: string;
  defaultCategoryId?: string | null;
}

export const UNCATEGORIZED_GROUP_KEY = "merchant:__uncategorized__";
export const NO_WALLET_GROUP_KEY = "sender:__no_wallet__";

function sortGroups<T>(groups: RuleGroup<T>[], fallbackKey: string): RuleGroup<T>[] {
  return groups.sort((a, b) => {
    if (a.key === fallbackKey) return 1;
    if (b.key === fallbackKey) return -1;
    if (b.rules.length !== a.rules.length) return b.rules.length - a.rules.length;
    return a.label.localeCompare(b.label);
  });
}

/**
 * Group merchant rules by category. Input order inside a group is
 * preserved (the service already sorts manual-first, then by hits).
 * Groups are ordered largest-first, ties alphabetically, with the
 * uncategorized group always last.
 */
export function groupMerchantRulesByCategory<T extends GroupableMerchantRule>(
  rules: readonly T[],
  categoryNameById: Readonly<Record<string, string | undefined>>,
): RuleGroup<T>[] {
  const byKey = new Map<string, RuleGroup<T>>();
  for (const rule of rules) {
    const categoryName = rule.categoryId ? categoryNameById[rule.categoryId] : undefined;
    const key = categoryName && rule.categoryId ? `merchant:${rule.categoryId}` : UNCATEGORIZED_GROUP_KEY;
    const label = categoryName || "No category";
    const group = byKey.get(key);
    if (group) group.rules.push(rule);
    else byKey.set(key, { key, label, rules: [rule] });
  }
  return sortGroups([...byKey.values()], UNCATEGORIZED_GROUP_KEY);
}

/** Group sender rules by assigned wallet; same ordering rules as above. */
export function groupSenderRulesByWallet<T extends GroupableSenderRule>(
  rules: readonly T[],
  walletNameById: Readonly<Record<string, string | undefined>>,
): RuleGroup<T>[] {
  const byKey = new Map<string, RuleGroup<T>>();
  for (const rule of rules) {
    const walletName = rule.walletId ? walletNameById[rule.walletId] : undefined;
    const key = walletName && rule.walletId ? `sender:${rule.walletId}` : NO_WALLET_GROUP_KEY;
    const label = walletName || "No wallet (category only)";
    const group = byKey.get(key);
    if (group) group.rules.push(rule);
    else byKey.set(key, { key, label, rules: [rule] });
  }
  return sortGroups([...byKey.values()], NO_WALLET_GROUP_KEY);
}

export function normalizeRuleSearchQuery(query: string): string {
  return query.trim().toLowerCase();
}

/**
 * Filter merchant rules by keyword or category name. An empty query
 * returns every rule (same order), so callers can use this unconditionally.
 */
export function filterMerchantRules<T extends GroupableMerchantRule>(
  rules: readonly T[],
  query: string,
  categoryNameById: Readonly<Record<string, string | undefined>>,
): T[] {
  const needle = normalizeRuleSearchQuery(query);
  if (!needle) return [...rules];
  return rules.filter((rule) => {
    const categoryName = rule.categoryId ? categoryNameById[rule.categoryId] || "" : "";
    return (
      rule.displayKeyword.toLowerCase().includes(needle) ||
      (rule.normalizedKeyword || "").toLowerCase().includes(needle) ||
      categoryName.toLowerCase().includes(needle)
    );
  });
}

/** Filter sender rules by sender ID, wallet name, or default category name. */
export function filterSenderRules<T extends GroupableSenderRule>(
  rules: readonly T[],
  query: string,
  walletNameById: Readonly<Record<string, string | undefined>>,
  categoryNameById: Readonly<Record<string, string | undefined>> = {},
): T[] {
  const needle = normalizeRuleSearchQuery(query);
  if (!needle) return [...rules];
  return rules.filter((rule) => {
    const walletName = rule.walletId ? walletNameById[rule.walletId] || "" : "";
    const categoryName = rule.defaultCategoryId
      ? categoryNameById[rule.defaultCategoryId] || ""
      : "";
    return (
      rule.normalizedSender.toLowerCase().includes(needle) ||
      walletName.toLowerCase().includes(needle) ||
      categoryName.toLowerCase().includes(needle)
    );
  });
}

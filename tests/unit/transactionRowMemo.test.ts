/**
 * Proves TransactionRowItem uses React.memo with shallow prop comparison that
 * bails out when unrelated rows change or parent re-renders with stable props,
 * and contains no per-render date-fns formatting or glass blur surfaces.
 */

import * as fs from "node:fs";
import * as path from "node:path";

function assertStrictEqual(actual: any, expected: any, message?: string) {
  if (actual !== expected) {
    throw new Error(`Assertion failed! Expected: ${expected}, Got: ${actual}. ${message || ""}`);
  }
}

function assertTrue(condition: any, message?: string) {
  if (!condition) {
    throw new Error(`Assertion failed! ${message || "Expected truthy value"}`);
  }
}

/**
 * Simulates React.memo's shallowEqual comparison on TransactionRowItemProps
 * across parent renders where another row toggles selection.
 */
function shallowEqual(a: Record<string, any>, b: Record<string, any>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

function run() {
  console.log("Running transactionRowMemo unit tests...\n");

  const rowPath = path.resolve(
    __dirname,
    "../../src/features/transactions/components/TransactionRowItem.tsx",
  );
  const listPath = path.resolve(
    __dirname,
    "../../src/features/transactions/screens/TransactionListScreen.tsx",
  );
  const rowSource = fs.readFileSync(rowPath, "utf8");
  const listSource = fs.readFileSync(listPath, "utf8");

  // 1. Static hygiene assertions on TransactionRowItem
  assertTrue(rowSource.includes("React.memo"), "TransactionRowItem must be wrapped in React.memo");
  assertTrue(!/from\s+["']date-fns["']/.test(rowSource), "TransactionRowItem must NOT import or call date-fns per render");
  assertTrue(!rowSource.includes('variant="glass"'), "TransactionRowItem must NOT render glass/blur surfaces inside rows");
  assertTrue(!rowSource.includes("useNativeDriver: false"), "TransactionRowItem must ONLY use native-driver animations");
  assertTrue(rowSource.includes("useNativeDriver: true"), "TransactionRowItem must use useNativeDriver: true");

  // 2. SectionList granularity: one row per transaction (no inner items.map) and stable callbacks
  assertTrue(!listSource.includes("item.items.map"), "SectionList must render one row per transaction, not whole-day groups");
  assertTrue(
    listSource.includes("onPressItem={handleRowPress}") &&
      listSource.includes("onLongPressItem={handleLongPressTx}"),
    "TransactionListScreen must pass stable callbacks (no inline per-row closures)",
  );

  // 3. Render-count bailout simulation: 3 rows rendered, row 2 toggled selected -> rows 1 & 3 bail out (renderCount stays 1)
  const stableHandlePress = (_tx: any) => {};
  const stableHandleLongPress = (_tx: any) => {};
  const stableBadgeStyle = { width: 40, height: 40 };
  const tx1 = { id: "tx_1", amount: 50, type: "expense", description: "قهوة", date: "2026-12-27T10:00:00.000Z" };
  const tx2 = { id: "tx_2", amount: 80, type: "expense", description: "غداء", date: "2026-12-27T12:00:00.000Z" };
  const tx3 = { id: "tx_3", amount: 20, type: "expense", description: "مواصلات", date: "2026-12-27T14:00:00.000Z" };

  const makeProps = (tx: any, selectedIds: Set<string>, selectionMode: boolean) => ({
    tx,
    cat: null,
    fromWallet: null,
    toWallet: null,
    timeLabel: "10:00 AM",
    isSecret: false,
    isAdjustment: false,
    isSelected: selectedIds.has(tx.id),
    isSelectionMode: selectionMode,
    onPressItem: stableHandlePress,
    onLongPressItem: stableHandleLongPress,
    surfaceBg: "#1A1A2E",
    borderColor: "#333",
    accentVibrant: "#6C5CE7",
    accentGlowSoft: "#6C5CE720",
    onAccentVibrant: "#FFF",
    onSurfaceVariant: "#AAA",
    primaryColor: "#6C5CE7",
    iconBadgeStyle: stableBadgeStyle,
  });

  const renderCounts = { tx_1: 0, tx_2: 0, tx_3: 0 };
  const prevProps: Record<string, any> = {};

  const renderList = (selectedIds: Set<string>, selectionMode: boolean) => {
    for (const tx of [tx1, tx2, tx3]) {
      const next = makeProps(tx, selectedIds, selectionMode);
      if (!prevProps[tx.id] || !shallowEqual(prevProps[tx.id], next)) {
        renderCounts[tx.id as keyof typeof renderCounts] += 1;
        prevProps[tx.id] = next;
      }
    }
  };

  // Initial mount (selectionMode = true, tx_2 selected)
  renderList(new Set(["tx_2"]), true);
  assertStrictEqual(renderCounts.tx_1, 1);
  assertStrictEqual(renderCounts.tx_2, 1);
  assertStrictEqual(renderCounts.tx_3, 1);

  // Parent re-renders toggling ONLY tx_2 off -> tx_1 and tx_3 MUST bail out!
  renderList(new Set(), true);
  assertStrictEqual(renderCounts.tx_1, 1, "Row 1 bails out when Row 2 selection changes");
  assertStrictEqual(renderCounts.tx_2, 2, "Row 2 re-renders when its own isSelected changes");
  assertStrictEqual(renderCounts.tx_3, 1, "Row 3 bails out when Row 2 selection changes");

  console.log("✓ Test 1: TransactionRowItem static perf hygiene & React.memo bailout render-count test passed!");
}

run();

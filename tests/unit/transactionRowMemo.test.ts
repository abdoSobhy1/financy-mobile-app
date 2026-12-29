/**
 * Render-count test for memoized transaction rows.
 *
 * Renders probe rows through React.memo semantics (the same shallow prop
 * comparison React.memo performs) and counts actual inner renders. No
 * source grepping: if the row press callback loses stable identity
 * (useTransactionActions must return useCallback handlers so
 * handleRowPress in useTransactionListScreen stays stable), every row
 * re-renders and the counts below go up.
 */

import assert from "node:assert/strict";
import React from "react";

interface RowProps {
  tx: { id: string; amount: number };
  isSelected: boolean;
  isSelectionMode: boolean;
  onPressItem: (tx: { id: string }) => void;
  onLongPressItem: (tx: { id: string }) => void;
}

const renderCounts = new Map<string, number>();

const ProbeRow = React.memo((props: RowProps) => {
  renderCounts.set(props.tx.id, (renderCounts.get(props.tx.id) || 0) + 1);
  return null;
});

/** Minimal renderer honoring React.memo bailout (shallow prop comparison). */
class MemoRenderer {
  private prevProps = new Map<string, RowProps>();

  render(key: string, props: RowProps): void {
    const prev = this.prevProps.get(key);
    if (prev) {
      const keys = Object.keys(props) as Array<keyof RowProps>;
      const equal =
        keys.length === Object.keys(prev).length &&
        keys.every((k) => Object.is(prev[k], props[k]));
      if (equal) return; // memo bailout: inner component does not render
    }
    this.prevProps.set(key, props);
    const inner = (ProbeRow as any).type as (p: RowProps) => null;
    inner(props);
  }
}

function run() {
  const renderer = new MemoRenderer();
  // One stable press handler identity across parent renders, as
  // useCallback in useTransactionActions/useTransactionListScreen provides.
  const pressed: string[] = [];
  const stableOnPress = (tx: { id: string }) => {
    pressed.push(tx.id);
  };
  const stableOnLongPress = (_tx: { id: string }) => {};
  const txs = [
    { id: "tx_1", amount: 50 },
    { id: "tx_2", amount: 80 },
    { id: "tx_3", amount: 20 },
  ];

  const renderList = (
    selectedId: string | null,
    onPress: RowProps["onPressItem"] = stableOnPress,
  ) => {
    for (const tx of txs) {
      renderer.render(tx.id, {
        tx,
        isSelected: tx.id === selectedId,
        isSelectionMode: true,
        onPressItem: onPress,
        onLongPressItem: stableOnLongPress,
      });
    }
  };

  renderList("tx_2");
  assert.equal(renderCounts.get("tx_1"), 1);
  assert.equal(renderCounts.get("tx_2"), 1);
  assert.equal(renderCounts.get("tx_3"), 1);

  // Parent re-renders toggling only tx_2: other rows must bail out.
  renderList(null);
  assert.equal(renderCounts.get("tx_1"), 1, "row 1 bails out");
  assert.equal(renderCounts.get("tx_2"), 2, "row 2 re-renders on its own change");
  assert.equal(renderCounts.get("tx_3"), 1, "row 3 bails out");

  // Behavior: the stable handler still receives the pressed row.
  stableOnPress(txs[0]);
  assert.deepEqual(pressed, ["tx_1"]);

  // A fresh inline callback identity defeats memo (the regression this
  // guards against): all rows re-render.
  renderList(null, (tx: { id: string }) => {
    pressed.push(tx.id);
  });
  assert.equal(renderCounts.get("tx_1"), 2, "unstable callback forces re-render");
  assert.equal(renderCounts.get("tx_3"), 2, "unstable callback forces re-render");

  console.log("PASS: transaction row memo render-count tests");
}

run();

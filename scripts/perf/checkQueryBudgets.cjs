#!/usr/bin/env node
/**
 * Enforces scripts/perf/budgets.json queryBudgetsMs against the SQL-mode
 * benchmark on the deterministic 10k fixture. Fails CI on regression.
 * Note: benchQueries SQL is a hand-written approximation of the repository
 * queries, so this guards order-of-magnitude regressions, not exact timings.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.resolve(__dirname, "..", "..");
const budgets = JSON.parse(
  fs.readFileSync(path.join(root, "scripts", "perf", "budgets.json"), "utf8"),
).queryBudgetsMs;

const dbPath = path.join(os.tmpdir(), `financy-10k-budget-${process.pid}.db`);
try {
  execFileSync(process.execPath, [path.join(__dirname, "seed10k.cjs"), dbPath], {
    stdio: "inherit",
  });
  const out = execFileSync(
    process.execPath,
    [path.join(__dirname, "benchQueries.cjs"), "--mode=sql", dbPath],
    { encoding: "utf8" },
  );
  const results = JSON.parse(out.slice(out.indexOf("{")));
  const checks = [
    ["dashboardAggregates10k", results.dashboardLoad.medianMs],
    ["transactionListFirstPage10k", results.txListFirstPage.medianMs],
    ["analysisAggregates10k", results.analysisScreen.medianMs],
    ["searchKeystroke10k", results.searchKeystroke.medianMs],
  ];
  let failed = false;
  for (const [name, medianMs] of checks) {
    const budget = budgets[name];
    const ok = typeof budget === "number" && medianMs <= budget;
    console.log(
      `[query-budget] ${ok ? "PASS" : "FAIL"} ${name}: median ${medianMs} ms (budget <= ${budget} ms)`,
    );
    if (!ok) failed = true;
  }
  if (failed) process.exit(1);
} finally {
  try {
    fs.unlinkSync(dbPath);
  } catch {}
}

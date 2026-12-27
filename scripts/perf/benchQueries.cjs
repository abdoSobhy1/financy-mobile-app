#!/usr/bin/env node
/**
 * Benchmarks Financy's 10,000-row SQLite query + JS computation costs.
 * Measures median of 5 runs for:
 *   - Dashboard load (today total, cycle total, per-wallet balances, budget usage)
 *   - Transaction list first page (50 rows, date range, non-secret/non-archived)
 *   - Analysis screen (category + monthly breakdown)
 *   - Search keystroke response (Arabic substring search)
 *
 * Usage:
 *   node scripts/perf/benchQueries.cjs --mode=baseline [dbPath]
 *   node scripts/perf/benchQueries.cjs --mode=sql [dbPath]
 */

const path = require("path");
const { performance } = require("perf_hooks");
const { DatabaseSync } = require("node:sqlite");

const args = process.argv.slice(2);
const modeArg = args.find((a) => a.startsWith("--mode="));
const mode = modeArg ? modeArg.split("=")[1] : "baseline";
const dbPathArg = args.find((a) => !a.startsWith("--"));
const dbPath = dbPathArg
  ? path.resolve(dbPathArg)
  : path.resolve(__dirname, "financy-10k.db");

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function measure5(fn) {
  // 1 warm-up + 5 measured runs
  fn();
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    fn();
    runs.push(performance.now() - t0);
  }
  return {
    medianMs: Number(median(runs).toFixed(2)),
    minMs: Number(Math.min(...runs).toFixed(2)),
    maxMs: Number(Math.max(...runs).toFixed(2)),
    runs: runs.map((r) => Number(r.toFixed(2))),
  };
}

const db = new DatabaseSync(dbPath);
const CYCLE_START = "2026-12-01T00:00:00.000Z";
const CYCLE_END = "2026-12-31T23:59:59.999Z";
const TODAY_START = "2026-12-27T00:00:00.000Z";
const TODAY_END = "2026-12-27T23:59:59.999Z";
const ANALYSIS_START = "2026-01-01T00:00:00.000Z";
const ANALYSIS_END = "2026-12-31T23:59:59.999Z";
const SEARCH_QUERY = "قهوة";

function runBaseline() {
  const wallets = db.prepare("SELECT * FROM wallets WHERE deleted = 0").all();
  const hiddenWalletIds = new Set(
    wallets.filter((w) => w.is_secret === 1 || w.archived === 1).map((w) => w.id)
  );
  const budgets = db.prepare("SELECT * FROM budgets WHERE deleted = 0").all();

  const dashboardLoad = measure5(() => {
    // Baseline: full-table load into JS + in-memory scan for balances, cycle totals, today totals, budgets
    const rows = db.prepare("SELECT * FROM transactions ORDER BY date DESC, created_at DESC").all();
    const balances = Object.fromEntries(wallets.map((w) => [w.id, Math.round(w.initial_balance * 100)]));
    let cycleExpense = 0;
    let cycleIncome = 0;
    let todayExpense = 0;
    const budgetSpent = Object.fromEntries(budgets.map((b) => [b.id, 0]));

    for (const tx of rows) {
      if (tx.deleted) continue;
      const minor = Math.round(tx.amount * 100);
      const acct = tx.account_id || "default_cash";
      if (tx.type === "income" && balances[acct] !== undefined) balances[acct] += minor;
      else if ((tx.type === "expense" || tx.type === "debt") && balances[acct] !== undefined) balances[acct] -= minor;
      else if (tx.type === "transfer") {
        if (balances[acct] !== undefined) balances[acct] -= minor;
        if (tx.to_account_id && balances[tx.to_account_id] !== undefined) balances[tx.to_account_id] += minor;
      }
      if (hiddenWalletIds.has(acct)) continue;
      if (tx.date >= CYCLE_START && tx.date <= CYCLE_END) {
        if (tx.type === "expense") {
          cycleExpense += minor;
          if (tx.budget_id && budgetSpent[tx.budget_id] !== undefined) budgetSpent[tx.budget_id] += minor;
        } else if (tx.type === "income") {
          cycleIncome += minor;
        }
      }
      if (tx.date >= TODAY_START && tx.date <= TODAY_END && tx.type === "expense") {
        todayExpense += minor;
      }
    }
    return { cycleExpense, cycleIncome, todayExpense, balances, budgetSpent };
  });

  const txListFirstPage = measure5(() => {
    // Baseline: fetch all transactions, filter in JS, group by day in JS, take visible slice
    const rows = db.prepare("SELECT * FROM transactions ORDER BY date DESC, created_at DESC").all();
    const filtered = rows.filter(
      (tx) => !tx.deleted && !hiddenWalletIds.has(tx.account_id) && tx.date >= CYCLE_START && tx.date <= CYCLE_END
    );
    const grouped = new Map();
    for (const tx of filtered) {
      const dayKey = new Date(tx.date).toISOString().slice(0, 10);
      let arr = grouped.get(dayKey);
      if (!arr) {
        arr = [];
        grouped.set(dayKey, arr);
      }
      arr.push(tx);
    }
    return grouped.size;
  });

  const analysisScreen = measure5(() => {
    // Baseline: fetch all transactions, parse ISO Date per row, group by category & month in JS
    const rows = db.prepare("SELECT * FROM transactions ORDER BY date DESC, created_at DESC").all();
    const byCat = new Map();
    const byMonth = new Map();
    for (const tx of rows) {
      if (tx.deleted || hiddenWalletIds.has(tx.account_id)) continue;
      const d = new Date(tx.date);
      if (tx.date < ANALYSIS_START || tx.date > ANALYSIS_END) continue;
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      const minor = Math.round(tx.amount * 100);
      if (tx.type === "expense") {
        byCat.set(tx.category_id, (byCat.get(tx.category_id) || 0) + minor);
      }
      const m = byMonth.get(ym) || { income: 0, expense: 0 };
      if (tx.type === "expense") m.expense += minor;
      if (tx.type === "income") m.income += minor;
      byMonth.set(ym, m);
    }
    return { cats: byCat.size, months: byMonth.size };
  });

  const searchKeystroke = measure5(() => {
    // Baseline: scan all 10k rows in JS with toLowerCase().includes()
    const rows = db.prepare("SELECT * FROM transactions ORDER BY date DESC, created_at DESC").all();
    const q = SEARCH_QUERY.toLowerCase();
    return rows.filter(
      (tx) =>
        !tx.deleted &&
        !hiddenWalletIds.has(tx.account_id) &&
        ((tx.description || "").toLowerCase().includes(q) || (tx.note || "").toLowerCase().includes(q))
    ).length;
  });

  return { mode: "baseline", dashboardLoad, txListFirstPage, analysisScreen, searchKeystroke };
}

function runSqlOptimized() {
  const hiddenSql = "(SELECT id FROM wallets WHERE deleted = 0 AND (is_secret = 1 OR archived = 1))";

  const dashboardLoad = measure5(() => {
    const cycleTotals = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS cycle_expense_minor,
        COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS cycle_income_minor,
        COALESCE(SUM(CASE WHEN type = 'expense' AND date >= ? AND date <= ? THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS today_expense_minor
      FROM transactions
      WHERE deleted = 0
        AND date >= ? AND date <= ?
        AND COALESCE(account_id, 'default_cash') NOT IN ${hiddenSql}
    `).get(TODAY_START, TODAY_END, CYCLE_START, CYCLE_END);

    const walletDeltas = db.prepare(`
      SELECT account_id AS wallet_id,
        SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER)
                 WHEN type IN ('expense', 'debt', 'transfer') THEN -CAST(ROUND(amount * 100) AS INTEGER)
                 ELSE 0 END) AS delta_minor
      FROM transactions
      WHERE deleted = 0
      GROUP BY account_id
    `).all();

    const transferIn = db.prepare(`
      SELECT to_account_id AS wallet_id,
        SUM(CAST(ROUND(amount * 100) AS INTEGER)) AS delta_minor
      FROM transactions
      WHERE deleted = 0 AND type = 'transfer' AND to_account_id IS NOT NULL
      GROUP BY to_account_id
    `).all();

    const budgetSpent = db.prepare(`
      SELECT budget_id,
        COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS spent_minor
      FROM transactions
      WHERE deleted = 0 AND type = 'expense' AND budget_id IS NOT NULL
        AND date >= ? AND date <= ?
        AND COALESCE(account_id, 'default_cash') NOT IN ${hiddenSql}
      GROUP BY budget_id
    `).all(CYCLE_START, CYCLE_END);

    return { cycleTotals, walletDeltas, transferIn, budgetSpent };
  });

  const txListFirstPage = measure5(() => {
    return db.prepare(`
      SELECT * FROM transactions
      WHERE deleted = 0
        AND date >= ? AND date <= ?
        AND COALESCE(account_id, 'default_cash') NOT IN ${hiddenSql}
      ORDER BY date DESC, id DESC
      LIMIT 50 OFFSET 0
    `).all(CYCLE_START, CYCLE_END).length;
  });

  const analysisScreen = measure5(() => {
    const byCategory = db.prepare(`
      SELECT category_id,
        COUNT(*) AS tx_count,
        COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS total_minor
      FROM transactions
      WHERE deleted = 0 AND type = 'expense'
        AND date >= ? AND date <= ?
        AND COALESCE(account_id, 'default_cash') NOT IN ${hiddenSql}
      GROUP BY category_id
      ORDER BY total_minor DESC
    `).all(ANALYSIS_START, ANALYSIS_END);

    const byMonth = db.prepare(`
      SELECT substr(date, 1, 7) AS month,
        COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS expense_minor,
        COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS income_minor
      FROM transactions
      WHERE deleted = 0
        AND date >= ? AND date <= ?
        AND COALESCE(account_id, 'default_cash') NOT IN ${hiddenSql}
      GROUP BY substr(date, 1, 7)
      ORDER BY month ASC
    `).all(ANALYSIS_START, ANALYSIS_END);

    return { byCategory, byMonth };
  });

  const searchKeystroke = measure5(() => {
    const like = `%${SEARCH_QUERY}%`;
    return db.prepare(`
      SELECT * FROM transactions
      WHERE deleted = 0
        AND COALESCE(account_id, 'default_cash') NOT IN ${hiddenSql}
        AND (description LIKE ? OR note LIKE ?)
      ORDER BY date DESC, id DESC
      LIMIT 50 OFFSET 0
    `).all(like, like).length;
  });

  return { mode: "sql", dashboardLoad, txListFirstPage, analysisScreen, searchKeystroke };
}

const result = mode === "sql" ? runSqlOptimized() : runBaseline();
console.log(JSON.stringify(result, null, 2));
db.close();

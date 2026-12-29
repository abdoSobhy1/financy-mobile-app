import { DatabaseManager } from "../../../infrastructure/database";
import { Transaction, TransactionFilters, TransactionType, WalletAccount } from "../../../shared/types";
import {
  TransactionTable,
  transformTransaction,
  toTransactionTable,
} from "../../../infrastructure/database/models";
import { fromMinorUnits, generateId, subtractMoney, toMinorUnits } from "../../../shared/utils";
import { offlineFirstSync } from "../../../infrastructure/sync/OfflineFirstSync";
import { SyncService } from "../../../infrastructure/sync/syncService";

export type TransactionWriteEvent = {
  action: "create" | "update" | "delete";
  id: string;
  transaction?: Transaction;
};

const transactionWriteListeners = new Set<(event: TransactionWriteEvent) => void>();

export function registerTransactionWriteListener(
  listener: (event: TransactionWriteEvent) => void,
): () => void {
  transactionWriteListeners.add(listener);
  return () => {
    transactionWriteListeners.delete(listener);
  };
}

export function emitTransactionWrite(event: TransactionWriteEvent): void {
  for (const listener of transactionWriteListeners) {
    try {
      listener(event);
    } catch {
      // Listeners must never break transaction persistence
    }
  }
}
import {
  validateTransactionData,
  cleanTransactionData,
} from "../../../shared/utils/validation";

// Secret wallet clause: matches BOTH is_secret = 1 and legacy type = 'secret',
// and intentionally omits `deleted = 0` so deleting a secret wallet NEVER turns
// its historical transactions public.
const SECRET_WALLET_SUBQUERY =
  "SELECT id FROM wallets WHERE is_secret = 1 OR LOWER(COALESCE(type, '')) = 'secret'";
const ARCHIVED_WALLET_SUBQUERY =
  "SELECT id FROM wallets WHERE COALESCE(deleted, 0) = 0 AND archived = 1";

// Public transaction visibility excludes ONLY Secret Vaults (either source or destination).
// Archived wallets are hidden from active pickers, NOT erased from historical period totals.
const PUBLIC_TX_WALLET_CLAUSE = `
  COALESCE(NULLIF(TRIM(account_id), ''), 'default_cash') NOT IN (${SECRET_WALLET_SUBQUERY})
  AND (to_account_id IS NULL OR TRIM(to_account_id) = '' OR to_account_id NOT IN (${SECRET_WALLET_SUBQUERY}))
`;

const NOT_ADJUSTMENT_CLAUSE = `
  COALESCE(description, '') != 'Balance adjustment'
  AND LOWER(COALESCE(description, '')) NOT LIKE '%balance adjustment%'
  AND LOWER(COALESCE(description, '')) NOT LIKE '%reconcil%'
`;

export interface TransactionPageQuery {
  limit?: number;
  offset?: number;
  cursor?: { date: string; id: string } | null;
  dateRange?: { start: string; end: string };
  type?: TransactionType;
  categoryIds?: string[];
  budgetIds?: string[];
  walletIds?: string[];
  searchQuery?: string;
  excludeSecretWallets?: boolean;
  excludeArchivedWallets?: boolean;
  includeNetTotal?: boolean;
}

export interface TransactionPageResult {
  items: Transaction[];
  hasMore: boolean;
  nextCursor: { date: string; id: string } | null;
  totalCount?: number;
  filteredNetTotal?: number;
}

export interface DashboardSqlAggregates {
  todayExpenses: number;
  totalIncome: number;
  totalExpenses: number;
  budgetedExpenses: number;
  balance: number;
  prevIncome: number;
  prevExpenses: number;
  previousBalance: number;
  balanceChangePct: number;
  walletBalances: Record<string, number>;
  budgetSpentById: Record<string, number>;
  balanceHistory: number[];
  recentTransactions: Transaction[];
  topCategoryIds: Array<{ categoryId: string; score: number; txCount: number }>;
}

export interface AnalysisSqlAggregates {
  totalIncome: number;
  totalExpenses: number;
  balance: number;
  transactionCount: number;
  categoryTotals: Array<{
    categoryId: string;
    type: string;
    amount: number;
    count: number;
  }>;
  monthlyTrends: Array<{
    ym: string;
    income: number;
    expenses: number;
    balance: number;
  }>;
  budgetSpent: Record<string, number>;
}

function buildPageWhereClause(query: TransactionPageQuery): {
  whereSql: string;
  params: any[];
} {
  const clauses: string[] = ["COALESCE(deleted, 0) = 0"];
  const params: any[] = [];

  if (query.dateRange) {
    clauses.push("date >= ? AND date <= ?");
    params.push(query.dateRange.start, query.dateRange.end);
  }

  if (query.type) {
    clauses.push("type = ?");
    params.push(query.type);
  }

  if (query.categoryIds && query.categoryIds.length > 0) {
    const placeholders = query.categoryIds.map(() => "?").join(", ");
    clauses.push(`category_id IN (${placeholders})`);
    params.push(...query.categoryIds);
  }

  if (query.budgetIds && query.budgetIds.length > 0) {
    const wantsUnbudgeted = query.budgetIds.includes("unbudgeted");
    const realIds = query.budgetIds.filter((id) => id !== "unbudgeted");
    const budgetParts: string[] = [];
    if (wantsUnbudgeted) {
      budgetParts.push("(budget_id IS NULL OR TRIM(budget_id) = '')");
    }
    if (realIds.length > 0) {
      const placeholders = realIds.map(() => "?").join(", ");
      budgetParts.push(`budget_id IN (${placeholders})`);
      params.push(...realIds);
    }
    if (budgetParts.length > 0) {
      clauses.push(`(${budgetParts.join(" OR ")})`);
    }
  }

  if (query.walletIds && query.walletIds.length > 0) {
    const placeholders = query.walletIds.map(() => "?").join(", ");
    clauses.push(
      `(COALESCE(NULLIF(TRIM(account_id), ''), 'default_cash') IN (${placeholders}) OR to_account_id IN (${placeholders}))`,
    );
    params.push(...query.walletIds, ...query.walletIds);
  }
  if (query.excludeSecretWallets) {
    clauses.push(
      `COALESCE(NULLIF(TRIM(account_id), ''), 'default_cash') NOT IN (${SECRET_WALLET_SUBQUERY})`,
    );
    clauses.push(
      `(to_account_id IS NULL OR TRIM(to_account_id) = '' OR to_account_id NOT IN (${SECRET_WALLET_SUBQUERY}))`,
    );
  }
  if (query.excludeArchivedWallets) {
    clauses.push(
      `COALESCE(NULLIF(TRIM(account_id), ''), 'default_cash') NOT IN (${ARCHIVED_WALLET_SUBQUERY})`,
    );
  }

  const trimmedSearch = (query.searchQuery || "").trim();
  if (trimmedSearch.length > 0) {
    const escapedSearch = trimmedSearch.replace(/([%_\\])/g, "\\$1");
    const like = `%${escapedSearch}%`;
    clauses.push(
      `(description LIKE ? ESCAPE '\\' OR COALESCE(note, '') LIKE ? ESCAPE '\\' OR category_id IN (SELECT id FROM categories WHERE name LIKE ? ESCAPE '\\'))`,
    );
    params.push(like, like, like);
  }

  return { whereSql: clauses.join(" AND "), params };
}

export class TransactionRepository {
  private db = DatabaseManager.getInstance();

  async createTransaction(
    transaction: Omit<Transaction, "id" | "createdAt">,
    options?: { skipSync?: boolean; useProvidedId?: string; idempotentCreate?: boolean },
  ): Promise<Transaction> {
    validateTransactionData(transaction, true);
    const cleanedTransaction = cleanTransactionData(transaction);

    const database = await this.db.getHealthyDatabase();
    const id = options?.useProvidedId || generateId();
    const createdAt = new Date().toISOString();
    const updatedAt = Date.now();
    const tableData = toTransactionTable(cleanedTransaction);

    const newTransaction: Transaction = {
      ...cleanedTransaction,
      id,
      createdAt,
      updatedAt,
    };

    // Single atomic SQLite transaction: INSERT + category entry_count + sync_log outbox.
    // If any step fails, ROLLBACK leaves zero partial state.
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      if (options?.idempotentCreate && options?.useProvidedId) {
        const existing = (await database.getFirstAsync(
          "SELECT * FROM transactions WHERE id = ? LIMIT 1",
          [id],
        )) as TransactionTable | null;
        if (existing) {
          await database.execAsync("COMMIT;");
          return transformTransaction(existing);
        }
      }
      await database.runAsync(
        `INSERT INTO transactions (
          id, amount, type, category_id, budget_id, account_id, to_account_id, receipt_uri, description, 
          date, note, linked_debt_payment_id, created_at, duplicated_at, sync_updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          tableData.amount,
          tableData.type,
          tableData.category_id || null,
          tableData.budget_id || null,
          tableData.account_id || "default_cash",
          tableData.to_account_id || null,
          tableData.receipt_uri || null,
          tableData.description,
          tableData.date,
          tableData.note || null,
          tableData.linked_debt_payment_id || null,
          createdAt,
          tableData.duplicated_at || null,
          updatedAt,
        ],
      );

      if (tableData.category_id) {
        await database.runAsync(
          "UPDATE categories SET entry_count = entry_count + 1 WHERE id = ?",
          [tableData.category_id],
        );
      }

      if (!options?.skipSync) {
        await offlineFirstSync.writeSyncLogInTransaction(
          database,
          "transactions",
          id,
          "insert",
          newTransaction,
        );
      }

      await database.execAsync("COMMIT;");
    } catch (err) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw err;
    }

    if (!options?.skipSync) {
      offlineFirstSync.triggerBackgroundSync();
    }
    emitTransactionWrite({ action: "create", id, transaction: newTransaction });
    return newTransaction;
  }

  static async pushTransactionNow(id: string): Promise<void> {
    const db = DatabaseManager.getInstance().getDatabase();
    const rows = (await db.getAllAsync(
      `SELECT * FROM transactions WHERE id = ? LIMIT 1`,
      [id],
    )) as any[];
    if (!rows || rows.length === 0) {
      throw new Error(`transaction ${id} not found`);
    }

    const row = rows[0];
    try {
      await SyncService.getInstance().syncLocalChanges(
        "transactions",
        "create",
        id,
        row,
      );
    } catch (err) {
      console.error(`❌ pushTransactionNow failed for id=${id}`, err);
      throw err;
    }
  }

  async getTransactionById(id: string): Promise<Transaction | null> {
    const database = await this.db.getHealthyDatabase();
    const result = (await database.getFirstAsync(
      "SELECT * FROM transactions WHERE id = ?",
      [id],
    )) as TransactionTable | null;

    return result ? transformTransaction(result) : null;
  }

  /**
   * Paginated, indexed SQL query for TransactionListScreen & search.
   * Uses keyset pagination `(date < ? OR (date = ? AND id < ?))` when `cursor` is provided
   * so mid-scroll inserts never cause duplicate rows or skipped rows, with OFFSET fallback.
   */
  async getTransactionsPage(
    query: TransactionPageQuery = {},
  ): Promise<TransactionPageResult> {
    const database = await this.db.getHealthyDatabase();
    const limit = Math.max(1, Math.min(200, query.limit ?? 50));
    const { whereSql, params } = buildPageWhereClause(query);

    let cursorClause = "";
    const pageParams = [...params];

    if (query.cursor) {
      cursorClause = " AND (date < ? OR (date = ? AND id < ?))";
      pageParams.push(query.cursor.date, query.cursor.date, query.cursor.id);
    }

    const offsetSql = !query.cursor && query.offset ? " OFFSET ?" : "";
    if (offsetSql) {
      pageParams.push(limit + 1, Math.max(0, query.offset!));
    } else {
      pageParams.push(limit + 1);
    }

    const rows = (await database.getAllAsync(
      `SELECT * FROM transactions
       WHERE ${whereSql}${cursorClause}
       ORDER BY date DESC, id DESC
       LIMIT ?${offsetSql}`,
      pageParams,
    )) as TransactionTable[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(transformTransaction);
    const last = items.length > 0 ? items[items.length - 1] : null;
    const nextCursor = hasMore && last ? { date: last.date, id: last.id } : null;

    let filteredNetTotal: number | undefined;
    let totalCount: number | undefined;
    if (query.includeNetTotal) {
      // Filtered net total MUST match the exact visible rows governed by `whereSql`
      // (excluding only transfers and balance adjustments).
      const agg = (await database.getFirstAsync(
        `SELECT
           COUNT(*) AS total_count,
           COALESCE(SUM(
             CASE
               WHEN type = 'transfer' THEN 0
               WHEN NOT (${NOT_ADJUSTMENT_CLAUSE}) THEN 0
               WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER)
               WHEN type = 'expense' THEN -CAST(ROUND(amount * 100) AS INTEGER)
               ELSE 0
             END
           ), 0) AS net_minor
         FROM transactions
         WHERE ${whereSql}`,
        params,
      )) as { total_count: number; net_minor: number } | null;

      totalCount = Number(agg?.total_count ?? 0);
      filteredNetTotal = fromMinorUnits(Number(agg?.net_minor ?? 0));
    }

    return { items, hasMore, nextCursor, totalCount, filteredNetTotal };
  }

  /**
   * Computes exact per-wallet balances in integer minor units directly via SQL GROUP BY.
   * Transactions pointing at archived or unknown wallet IDs stay attributed to their own ID
   * and NEVER silently re-attribute to Cash; only empty/NULL account_id defaults to default_cash.
   */
  async getWalletBalancesSql(
    wallets: WalletAccount[],
  ): Promise<Record<string, number>> {
    const database = await this.db.getHealthyDatabase();

    const minorBalances: Record<string, number> = {};
    for (const w of wallets) {
      minorBalances[w.id] = toMinorUnits(w.initialBalance);
    }

    const cashWallet =
      wallets.find((w) => w.type === "cash" && !w.isSecret && !w.archived) ||
      wallets.find((w) => w.type === "cash" && !w.isSecret) ||
      wallets.find((w) => w.id === "default_cash") ||
      wallets[0];
    const defaultCashId = cashWallet?.id || "default_cash";

    const [sourceDeltas, transferInDeltas] = await Promise.all([
      database.getAllAsync<{ wallet_id: string; delta_minor: number }>(
        `SELECT
           COALESCE(NULLIF(TRIM(account_id), ''), ?) AS wallet_id,
           COALESCE(SUM(
             CASE
               WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER)
               WHEN type IN ('expense', 'debt', 'transfer') THEN -CAST(ROUND(amount * 100) AS INTEGER)
               ELSE 0
             END
           ), 0) AS delta_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
         GROUP BY COALESCE(NULLIF(TRIM(account_id), ''), ?)`,
        [defaultCashId, defaultCashId],
      ),
      database.getAllAsync<{ wallet_id: string; delta_minor: number }>(
        `SELECT
           TRIM(to_account_id) AS wallet_id,
           COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS delta_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND type = 'transfer'
           AND to_account_id IS NOT NULL
           AND TRIM(to_account_id) != ''
         GROUP BY TRIM(to_account_id)`,
      ),
    ]);

    for (const row of sourceDeltas) {
      minorBalances[row.wallet_id] = (minorBalances[row.wallet_id] ?? 0) + Number(row.delta_minor || 0);
    }
    for (const row of transferInDeltas) {
      minorBalances[row.wallet_id] = (minorBalances[row.wallet_id] ?? 0) + Number(row.delta_minor || 0);
    }

    const result: Record<string, number> = {};
    for (const id of Object.keys(minorBalances)) {
      result[id] = fromMinorUnits(minorBalances[id]);
    }
    return result;
  }

  /**
   * Computes all Dashboard metrics directly via indexed SQL aggregates (zero full-table JS scans).
   */
  async getDashboardAggregates(params: {
    startIso: string;
    endIso: string;
    prevStartIso: string;
    prevEndIso: string;
    todayStartIso: string;
    todayEndIso: string;
    wallets: WalletAccount[];
    budgets: Array<{ id: string; categoryId?: string; deleted?: boolean }>;
  }): Promise<DashboardSqlAggregates> {
    const database = await this.db.getHealthyDatabase();
    const {
      startIso,
      endIso,
      prevStartIso,
      prevEndIso,
      todayStartIso,
      todayEndIso,
      wallets,
      budgets,
    } = params;

    const sixtyDaysAgoIso = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();

    const [
      currentTotals,
      todayTotals,
      prevTotals,
      walletBalances,
      dailyNetRows,
      recentRows,
      topCategoryRows,
      budgetDirectRows,
      budgetCatRows,
    ] = await Promise.all([
      database.getFirstAsync<{
        total_income_minor: number;
        total_expenses_minor: number;
        budgeted_expenses_minor: number;
      }>(
        `SELECT
           COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS total_income_minor,
           COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS total_expenses_minor,
           COALESCE(SUM(CASE WHEN type = 'expense' AND budget_id IS NOT NULL AND TRIM(budget_id) != '' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS budgeted_expenses_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND date >= ? AND date <= ?
           AND ${NOT_ADJUSTMENT_CLAUSE}
           AND ${PUBLIC_TX_WALLET_CLAUSE}`,
        [startIso, endIso],
      ),
      // Today is queried on its own range: a selected/stale cycle range that
      // does not include today must not zero out today's spending.
      database.getFirstAsync<{ today_expenses_minor: number }>(
        `SELECT
           COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS today_expenses_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND type = 'expense'
           AND date >= ? AND date <= ?
           AND ${NOT_ADJUSTMENT_CLAUSE}
           AND ${PUBLIC_TX_WALLET_CLAUSE}`,
        [todayStartIso, todayEndIso],
      ),
      database.getFirstAsync<{
        prev_income_minor: number;
        prev_expenses_minor: number;
      }>(
        `SELECT
           COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS prev_income_minor,
           COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS prev_expenses_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND date >= ? AND date <= ?
           AND ${NOT_ADJUSTMENT_CLAUSE}
           AND ${PUBLIC_TX_WALLET_CLAUSE}`,
        [prevStartIso, prevEndIso],
      ),
      this.getWalletBalancesSql(wallets),
      database.getAllAsync<{ day: string; net_minor: number }>(
        `SELECT
           COALESCE(substr(datetime(date, 'localtime'), 1, 10), substr(date, 1, 10)) AS day,
           COALESCE(SUM(
             CASE
               WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER)
               WHEN type = 'expense' THEN -CAST(ROUND(amount * 100) AS INTEGER)
               ELSE 0
             END
           ), 0) AS net_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND type IN ('income', 'expense')
           AND date >= ? AND date <= ?
           AND ${NOT_ADJUSTMENT_CLAUSE}
           AND ${PUBLIC_TX_WALLET_CLAUSE}
         GROUP BY COALESCE(substr(datetime(date, 'localtime'), 1, 10), substr(date, 1, 10))
         ORDER BY day ASC`,
        [startIso, endIso],
      ),
      database.getAllAsync<TransactionTable>(
        `SELECT * FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND ${PUBLIC_TX_WALLET_CLAUSE}
         ORDER BY date DESC, id DESC
         LIMIT 5`,
      ),
      database.getAllAsync<{
        category_id: string;
        tx_count: number;
        latest_date: string;
      }>(
        `SELECT
           category_id,
           COUNT(*) AS tx_count,
           MAX(date) AS latest_date
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND type = 'expense'
           AND category_id IS NOT NULL
           AND date >= ?
           AND ${PUBLIC_TX_WALLET_CLAUSE}
         GROUP BY category_id
         ORDER BY tx_count DESC, latest_date DESC
         LIMIT 10`,
        [sixtyDaysAgoIso],
      ),
      database.getAllAsync<{ budget_id: string; spent_minor: number }>(
        `SELECT
           budget_id,
           COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS spent_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND type = 'expense'
           AND budget_id IS NOT NULL AND TRIM(budget_id) != ''
           AND date >= ? AND date <= ?
           AND ${NOT_ADJUSTMENT_CLAUSE}
           AND ${PUBLIC_TX_WALLET_CLAUSE}
         GROUP BY budget_id`,
        [startIso, endIso],
      ),
      database.getAllAsync<{
        category_id: string;
        spent_minor: number;
      }>(
        `SELECT
           category_id,
           COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS spent_minor
         FROM transactions
         WHERE COALESCE(deleted, 0) = 0
           AND type = 'expense'
           AND category_id IS NOT NULL
           AND (budget_id IS NULL OR TRIM(budget_id) = '')
           AND date >= ? AND date <= ?
           AND ${NOT_ADJUSTMENT_CLAUSE}
           AND ${PUBLIC_TX_WALLET_CLAUSE}
         GROUP BY category_id`,
        [startIso, endIso],
      ),
    ]);

    const totalIncome = fromMinorUnits(Number(currentTotals?.total_income_minor ?? 0));
    const totalExpenses = fromMinorUnits(Number(currentTotals?.total_expenses_minor ?? 0));
    const budgetedExpenses = fromMinorUnits(Number(currentTotals?.budgeted_expenses_minor ?? 0));
    const todayExpenses = fromMinorUnits(Number(todayTotals?.today_expenses_minor ?? 0));
    const balance = subtractMoney(totalIncome, totalExpenses);

    const prevIncome = fromMinorUnits(Number(prevTotals?.prev_income_minor ?? 0));
    const prevExpenses = fromMinorUnits(Number(prevTotals?.prev_expenses_minor ?? 0));
    const previousBalance = subtractMoney(prevIncome, prevExpenses);

    let balanceChangePct = 0;
    if (previousBalance !== 0) {
      balanceChangePct = ((balance - previousBalance) / Math.abs(previousBalance)) * 100;
    } else if (balance !== 0) {
      balanceChangePct = 100;
    }

    // Budget attribution rule (zero double counting):
    // 1) Expenses explicitly assigned to a budget_id count ONLY toward that budget.
    // 2) Unassigned expenses (budget_id IS NULL/empty) count toward at most ONE
    //    category-linked budget (the primary active budget for that category_id).
    const directMap = new Map<string, number>();
    for (const row of budgetDirectRows) {
      directMap.set(row.budget_id, Number(row.spent_minor || 0));
    }
    const unassignedByCategory = new Map<string, number>();
    for (const row of budgetCatRows) {
      unassignedByCategory.set(row.category_id, Number(row.spent_minor || 0));
    }

    const sortedActiveBudgets = [...budgets]
      .filter((b) => b && !b.deleted && b.id)
      .sort((a, b) => String(a.id || "").localeCompare(String(b.id || "")));
    const claimedCategories = new Set<string>();
    const budgetSpentById: Record<string, number> = {};
    for (const b of sortedActiveBudgets) {
      let spentMinor = directMap.get(b.id) || 0;
      if (b.categoryId && !claimedCategories.has(b.categoryId)) {
        claimedCategories.add(b.categoryId);
        spentMinor += unassignedByCategory.get(b.categoryId) || 0;
      }
      budgetSpentById[b.id] = fromMinorUnits(spentMinor);
    }

    let runningMinor = 0;
    const balanceHistory = [0];
    for (const row of dailyNetRows) {
      runningMinor += Number(row.net_minor || 0);
      balanceHistory.push(fromMinorUnits(runningMinor));
    }
    if (balanceHistory.length < 2) {
      balanceHistory.push(fromMinorUnits(runningMinor));
    }

    return {
      todayExpenses,
      totalIncome,
      totalExpenses,
      budgetedExpenses,
      balance,
      prevIncome,
      prevExpenses,
      previousBalance,
      balanceChangePct,
      walletBalances,
      budgetSpentById,
      balanceHistory,
      recentTransactions: recentRows.map(transformTransaction),
      topCategoryIds: topCategoryRows.map((r) => ({
        categoryId: r.category_id,
        score: Number(r.tx_count || 0),
        txCount: Number(r.tx_count || 0),
      })),
    };
  }

  /**
   * Computes Analysis screen summaries, category breakdown, 6-month trends, and budget usage
   * purely via indexed SQL GROUP BY queries (no parseISO-per-row loops over the full table).
   */
  async getAnalysisAggregates(params: {
    startIso: string;
    endIso: string;
    trendStartIso: string;
    trendEndIso: string;
    categoryIds?: string[];
    walletIds?: string[];
    includeSecretWallets?: boolean;
    transactionType?: "income" | "expense" | "both";
  }): Promise<AnalysisSqlAggregates> {
    const database = await this.db.getHealthyDatabase();
    const {
      startIso,
      endIso,
      trendStartIso,
      trendEndIso,
      categoryIds,
      walletIds,
      includeSecretWallets = false,
      transactionType = "both",
    } = params;

    const buildCommonFilter = (
      fromIso: string,
      toIso: string,
    ): { sql: string; args: any[] } => {
      const parts: string[] = [
        "COALESCE(deleted, 0) = 0",
        "type IN ('income', 'expense')",
        NOT_ADJUSTMENT_CLAUSE,
        "date >= ? AND date <= ?",
      ];
      const args: any[] = [fromIso, toIso];

      if (walletIds && walletIds.length > 0) {
        const ph = walletIds.map(() => "?").join(", ");
        parts.push(
          `(COALESCE(NULLIF(TRIM(account_id), ''), 'default_cash') IN (${ph}) OR to_account_id IN (${ph}))`,
        );
        args.push(...walletIds, ...walletIds);
      }
      if (!includeSecretWallets) {
        parts.push(PUBLIC_TX_WALLET_CLAUSE);
      }

      if (categoryIds && categoryIds.length > 0) {
        const ph = categoryIds.map(() => "?").join(", ");
        parts.push(`category_id IN (${ph})`);
        args.push(...categoryIds);
      }

      if (transactionType !== "both") {
        parts.push("type = ?");
        args.push(transactionType);
      }

      return { sql: parts.join(" AND "), args };
    };

    const periodFilter = buildCommonFilter(startIso, endIso);
    const trendFilter = buildCommonFilter(trendStartIso, trendEndIso);

    const [summaryRow, categoryRows, monthlyRows, budgetDirectRows, budgetCatRows, activeBudgetDefs] =
      await Promise.all([
        database.getFirstAsync<{
          total_income_minor: number;
          total_expenses_minor: number;
          tx_count: number;
        }>(
          `SELECT
             COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS total_income_minor,
             COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS total_expenses_minor,
             COUNT(*) AS tx_count
           FROM transactions
           WHERE ${periodFilter.sql}`,
          periodFilter.args,
        ),
        database.getAllAsync<{
          category_id: string;
          type: string;
          total_minor: number;
          tx_count: number;
        }>(
          `SELECT
             category_id,
             (SELECT c.type FROM categories c WHERE c.id = transactions.category_id) AS type,
             COALESCE(SUM(CASE
               WHEN type = (SELECT c.type FROM categories c WHERE c.id = transactions.category_id)
               THEN CAST(ROUND(amount * 100) AS INTEGER)
               ELSE 0 END), 0) AS total_minor,
             COALESCE(SUM(CASE
               WHEN type = (SELECT c.type FROM categories c WHERE c.id = transactions.category_id)
               THEN 1 ELSE 0 END), 0) AS tx_count
           FROM transactions
           WHERE ${periodFilter.sql}
             AND category_id IS NOT NULL
           GROUP BY category_id
           HAVING tx_count > 0
           ORDER BY total_minor DESC`,
          periodFilter.args,
        ),
        database.getAllAsync<{
          ym: string;
          income_minor: number;
          expense_minor: number;
        }>(
          `SELECT
             COALESCE(substr(datetime(date, 'localtime'), 1, 7), substr(date, 1, 7)) AS ym,
             COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS income_minor,
             COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) AS expense_minor
           FROM transactions
           WHERE ${trendFilter.sql}
           GROUP BY COALESCE(substr(datetime(date, 'localtime'), 1, 7), substr(date, 1, 7))
           ORDER BY ym ASC`,
          trendFilter.args,
        ),
        database.getAllAsync<{ budget_id: string; spent_minor: number }>(
          `SELECT
             budget_id,
             COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS spent_minor
           FROM transactions
           WHERE ${periodFilter.sql}
             AND type = 'expense'
             AND budget_id IS NOT NULL AND TRIM(budget_id) != ''
           GROUP BY budget_id`,
          periodFilter.args,
        ),
        database.getAllAsync<{
          category_id: string;
          spent_minor: number;
        }>(
          `SELECT
             category_id,
             COALESCE(SUM(CAST(ROUND(amount * 100) AS INTEGER)), 0) AS spent_minor
           FROM transactions
           WHERE ${periodFilter.sql}
             AND type = 'expense'
             AND category_id IS NOT NULL
             AND (budget_id IS NULL OR TRIM(budget_id) = '')
           GROUP BY category_id`,
          periodFilter.args,
        ),
        database.getAllAsync<{ id: string; category_id: string | null }>(
          `SELECT id, category_id FROM budgets WHERE COALESCE(deleted, 0) = 0 ORDER BY created_at ASC, id ASC`,
        ),
      ]);

    const totalIncome = fromMinorUnits(Number(summaryRow?.total_income_minor ?? 0));
    const totalExpenses = fromMinorUnits(Number(summaryRow?.total_expenses_minor ?? 0));
    const directMap = new Map<string, number>();
    for (const r of budgetDirectRows) {
      directMap.set(r.budget_id, Number(r.spent_minor || 0));
    }
    const unassignedByCategory = new Map<string, number>();
    for (const row of budgetCatRows) {
      unassignedByCategory.set(row.category_id, Number(row.spent_minor || 0));
    }

    const budgetSpent: Record<string, number> = {};
    for (const r of budgetDirectRows) {
      budgetSpent[r.budget_id] = fromMinorUnits(Number(r.spent_minor || 0));
    }
    const claimedCategories = new Set<string>();
    for (const b of activeBudgetDefs) {
      let spentMinor = directMap.get(b.id) || 0;
      if (b.category_id && !claimedCategories.has(b.category_id)) {
        claimedCategories.add(b.category_id);
        spentMinor += unassignedByCategory.get(b.category_id) || 0;
      }
      budgetSpent[b.id] = fromMinorUnits(spentMinor);
    }

    return {
      totalIncome,
      totalExpenses,
      balance: subtractMoney(totalIncome, totalExpenses),
      transactionCount: Number(summaryRow?.tx_count ?? 0),
      categoryTotals: categoryRows.map((r) => ({
        categoryId: r.category_id,
        type: r.type,
        amount: fromMinorUnits(Number(r.total_minor || 0)),
        count: Number(r.tx_count || 0),
      })),
      monthlyTrends: monthlyRows.map((r) => {
        const inc = fromMinorUnits(Number(r.income_minor || 0));
        const exp = fromMinorUnits(Number(r.expense_minor || 0));
        return {
          ym: r.ym,
          income: inc,
          expenses: exp,
          balance: subtractMoney(inc, exp),
        };
      }),
      budgetSpent,
    };
  }

  /**
   * Scoped SQL query for BudgetDetailsScreen (never loads full ledger).
   */
  async getTransactionsForBudgetPeriod(
    budgetId: string,
    categoryId: string | undefined,
    startIso: string,
    endIso: string,
    limit: number = 200,
  ): Promise<Transaction[]> {
    const database = await this.db.getHealthyDatabase();
    let claimsUnassignedCategory = false;
    if (categoryId) {
      const primaryForCat = (await database.getFirstAsync(
        `SELECT id FROM budgets WHERE COALESCE(deleted, 0) = 0 AND category_id = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
        [categoryId],
      )) as { id: string } | null;
      claimsUnassignedCategory = !primaryForCat || primaryForCat.id === budgetId;
    }

    const rows = (await database.getAllAsync(
      `SELECT * FROM transactions
       WHERE COALESCE(deleted, 0) = 0
         AND type = 'expense'
         AND date >= ? AND date <= ?
         AND ${NOT_ADJUSTMENT_CLAUSE}
         AND ${PUBLIC_TX_WALLET_CLAUSE}
         AND (
           budget_id = ?
           OR (? = 1 AND ? IS NOT NULL AND category_id = ? AND (budget_id IS NULL OR TRIM(budget_id) = ''))
         )
       ORDER BY date DESC, id DESC
       LIMIT ?`,
      [
        startIso,
        endIso,
        budgetId,
        claimsUnassignedCategory ? 1 : 0,
        categoryId || null,
        categoryId || null,
        limit,
      ],
    )) as TransactionTable[];
    return rows.map(transformTransaction);
  }

  /**
   * Bounded recent slice for voice/OCR history category matching (never loads full table).
   */
  async getRecentTransactions(limit: number = 200, includeSecret = false): Promise<Transaction[]> {
    const database = await this.db.getHealthyDatabase();
    const walletClause = includeSecret ? "1=1" : PUBLIC_TX_WALLET_CLAUSE;
    const rows = (await database.getAllAsync(
      `SELECT * FROM transactions
       WHERE COALESCE(deleted, 0) = 0
         AND ${walletClause}
       ORDER BY date DESC, id DESC
       LIMIT ?`,
      [Math.max(1, Math.min(500, limit))],
    )) as TransactionTable[];
    return rows.map(transformTransaction);
  }

  /**
   * Full export/backup reader ONLY. Never call during startup or tab switches.
   */
  async getAllTransactions(
    filters?: TransactionFilters,
  ): Promise<Transaction[]> {
    try {
      const database = await this.db.getHealthyDatabase();
      let query = "SELECT * FROM transactions WHERE COALESCE(deleted, 0) = 0";
      const params: any[] = [];

      if (filters?.budgetId) {
        query += " AND budget_id = ?";
        params.push(filters.budgetId);
      }

      if (filters?.categoryId) {
        query += " AND category_id = ?";
        params.push(filters.categoryId);
      }

      if (filters?.type) {
        query += " AND type = ?";
        params.push(filters.type);
      }

      if (filters?.dateRange) {
        query += " AND date >= ? AND date <= ?";
        params.push(filters.dateRange.start, filters.dateRange.end);
      }

      query += " ORDER BY date DESC, id DESC";

      const result = (await database.getAllAsync(
        query,
        params,
      )) as TransactionTable[];
      return result.map(transformTransaction);
    } catch (error) {
      console.error("Error getting all transactions:", error);
      throw error;
    }
  }

  async updateTransaction(
    id: string,
    updates: Partial<Omit<Transaction, "id" | "createdAt">>,
    options?: { skipSync?: boolean },
  ): Promise<Transaction> {
    if (Object.keys(updates).length === 0) {
      throw new Error("No updates provided");
    }

    validateTransactionData(updates, false);
    const cleanedUpdates = cleanTransactionData(updates);

    const database = await this.db.getHealthyDatabase();

    const currentTransaction = await this.getTransactionById(id);
    if (!currentTransaction) {
      throw new Error("Transaction not found");
    }

    const updateFields: string[] = [];
    const updateValues: any[] = [];

    if (updates.amount !== undefined && cleanedUpdates.amount !== undefined) {
      updateFields.push("amount = ?");
      updateValues.push(cleanedUpdates.amount);
    }

    if (updates.type !== undefined && cleanedUpdates.type !== undefined) {
      updateFields.push("type = ?");
      updateValues.push(cleanedUpdates.type);
    }

    if (updates.categoryId !== undefined) {
      updateFields.push("category_id = ?");
      updateValues.push(cleanedUpdates.categoryId || null);
    }

    if (updates.budgetId !== undefined) {
      updateFields.push("budget_id = ?");
      updateValues.push(cleanedUpdates.budgetId || null);
    }

    if (updates.description !== undefined && cleanedUpdates.description !== undefined) {
      updateFields.push("description = ?");
      updateValues.push(cleanedUpdates.description);
    }

    if (updates.date !== undefined && cleanedUpdates.date !== undefined) {
      updateFields.push("date = ?");
      updateValues.push(cleanedUpdates.date);
    }

    if (updates.note !== undefined) {
      updateFields.push("note = ?");
      updateValues.push(cleanedUpdates.note || null);
    }

    if (updates.accountId !== undefined) {
      updateFields.push("account_id = ?");
      updateValues.push(cleanedUpdates.accountId || "default_cash");
    }

    if (updates.toAccountId !== undefined) {
      updateFields.push("to_account_id = ?");
      updateValues.push(cleanedUpdates.toAccountId || null);
    }

    if (updates.receiptUri !== undefined) {
      updateFields.push("receipt_uri = ?");
      updateValues.push(cleanedUpdates.receiptUri || null);
    }

    if (updateFields.length === 0) {
      throw new Error("No valid updates provided");
    }

    const nowMs = Date.now();
    updateFields.push("updated_at = ?", "sync_updated_at = ?", "sync_status = ?");
    updateValues.push(new Date(nowMs).toISOString(), nowMs, options?.skipSync ? "synced" : "pending");
    updateValues.push(id);
    const query = `UPDATE transactions SET ${updateFields.join(", ")} WHERE id = ?`;
    await database.runAsync(query, updateValues);

    if (
      updates.categoryId !== undefined &&
      currentTransaction.categoryId !== cleanedUpdates.categoryId
    ) {
      if (currentTransaction.categoryId) {
        await database
          .runAsync(
            "UPDATE categories SET entry_count = MAX(0, entry_count - 1) WHERE id = ?",
            [currentTransaction.categoryId],
          )
          .catch(() => {});
      }
      if (cleanedUpdates.categoryId) {
        await database
          .runAsync(
            "UPDATE categories SET entry_count = entry_count + 1 WHERE id = ?",
            [cleanedUpdates.categoryId],
          )
          .catch(() => {});
      }
    }

    const mergedUpdates: Partial<Transaction> = {};
    if (updates.amount !== undefined) mergedUpdates.amount = cleanedUpdates.amount;
    if (updates.type !== undefined) mergedUpdates.type = cleanedUpdates.type;
    if (updates.categoryId !== undefined) mergedUpdates.categoryId = cleanedUpdates.categoryId || undefined;
    if (updates.budgetId !== undefined) mergedUpdates.budgetId = cleanedUpdates.budgetId || undefined;
    if (updates.description !== undefined) mergedUpdates.description = cleanedUpdates.description;
    if (updates.date !== undefined) mergedUpdates.date = cleanedUpdates.date;
    if (updates.note !== undefined) mergedUpdates.note = cleanedUpdates.note || undefined;
    if (updates.accountId !== undefined) mergedUpdates.accountId = cleanedUpdates.accountId || "default_cash";
    if (updates.toAccountId !== undefined) mergedUpdates.toAccountId = cleanedUpdates.toAccountId || undefined;
    if (updates.receiptUri !== undefined) mergedUpdates.receiptUri = cleanedUpdates.receiptUri || undefined;

    const updatedTransaction = {
      ...currentTransaction,
      ...mergedUpdates,
      updatedAt: nowMs,
    };

    if (!options?.skipSync) {
      await offlineFirstSync.logOperation(
        "transactions",
        id,
        "update",
        updatedTransaction,
      );
    }

    emitTransactionWrite({ action: "update", id, transaction: updatedTransaction });
    return updatedTransaction;
  }

  async deleteTransaction(
    id: string,
    options?: { skipSync?: boolean },
  ): Promise<void> {
    const database = await this.db.getHealthyDatabase();

    const transaction = await this.getTransactionById(id);
    if (!transaction) {
      throw new Error("Transaction not found");
    }

    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      if (transaction.linkedDebtPaymentId) {
        const debtPayment = (await database.getFirstAsync(
          "SELECT * FROM debt_payments WHERE id = ?",
          [transaction.linkedDebtPaymentId],
        )) as any;

        if (debtPayment) {
          const restoredAmount = debtPayment.amount || debtPayment.principal || 0;
          await database.runAsync(
            "UPDATE debts SET current_balance = MIN(total_amount, ROUND(current_balance + ?, 2)), updated_at = ?, sync_updated_at = ? WHERE id = ?",
            [
              restoredAmount,
              new Date().toISOString(),
              Date.now(),
              debtPayment.debt_id,
            ],
          );

          await database.runAsync("DELETE FROM debt_payments WHERE id = ?", [
            transaction.linkedDebtPaymentId,
          ]);
          if (!options?.skipSync) {
            await offlineFirstSync.writeSyncLogInTransaction(
              database,
              "debt_payments",
              transaction.linkedDebtPaymentId,
              "delete",
              { id: transaction.linkedDebtPaymentId },
            );
            const updatedDebtRow = await database.getFirstAsync(
              "SELECT * FROM debts WHERE id = ?",
              [debtPayment.debt_id],
            );
            if (updatedDebtRow) {
              await offlineFirstSync.writeSyncLogInTransaction(
                database,
                "debts",
                debtPayment.debt_id,
                "update",
                updatedDebtRow,
              );
            }
          }
        }
      }

      await database.runAsync("DELETE FROM transactions WHERE id = ?", [id]);

      if (transaction.categoryId) {
        await database
          .runAsync(
            "UPDATE categories SET entry_count = MAX(0, entry_count - 1) WHERE id = ?",
            [transaction.categoryId],
          )
          .catch(() => {});
      }

      if (!options?.skipSync) {
        await offlineFirstSync.writeSyncLogInTransaction(
          database,
          "transactions",
          id,
          "delete",
          { id },
        );
      }

      await database.execAsync("COMMIT;");
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }

    if (!options?.skipSync) {
      offlineFirstSync.triggerBackgroundSync();
    }
    emitTransactionWrite({ action: "delete", id, transaction });
  }

  async getTransactionsByDebtPaymentId(
    debtPaymentId: string,
  ): Promise<Transaction[]> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();

    const results = (await database.getAllAsync(
      "SELECT * FROM transactions WHERE linked_debt_payment_id = ? AND COALESCE(deleted, 0) = 0 ORDER BY date DESC",
      [debtPaymentId],
    )) as TransactionTable[];

    return results.map(transformTransaction);
  }

  async duplicateTransaction(id: string): Promise<Transaction> {
    const originalTransaction = await this.getTransactionById(id);
    if (!originalTransaction) {
      throw new Error("Transaction not found");
    }

    const duplicatedTransaction = await this.createTransaction({
      amount: originalTransaction.amount,
      type: originalTransaction.type,
      categoryId: originalTransaction.categoryId,
      budgetId: originalTransaction.budgetId,
      accountId: originalTransaction.accountId,
      toAccountId: originalTransaction.toAccountId,
      description: originalTransaction.description,
      date: new Date().toISOString(),
      note: originalTransaction.note,
      duplicatedAt: new Date().toISOString(),
      updatedAt: Date.now(),
    });

    return duplicatedTransaction;
  }

  async getTransactionStats(): Promise<{
    totalExpenses: number;
    totalIncome: number;
    totalTransactions: number;
  }> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();

    const result = (await database.getFirstAsync(`
      SELECT 
        COALESCE(SUM(CASE WHEN type = 'expense' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) as totalExpensesMinor,
        COALESCE(SUM(CASE WHEN type = 'income' THEN CAST(ROUND(amount * 100) AS INTEGER) ELSE 0 END), 0) as totalIncomeMinor,
        COUNT(*) as totalTransactions
      FROM transactions
      WHERE COALESCE(deleted, 0) = 0
        AND ${NOT_ADJUSTMENT_CLAUSE}
        AND ${PUBLIC_TX_WALLET_CLAUSE}
    `)) as {
      totalExpensesMinor: number;
      totalIncomeMinor: number;
      totalTransactions: number;
    };

    return {
      totalExpenses: fromMinorUnits(Number(result?.totalExpensesMinor ?? 0)),
      totalIncome: fromMinorUnits(Number(result?.totalIncomeMinor ?? 0)),
      totalTransactions: Number(result?.totalTransactions ?? 0),
    };
  }

  async getLastTransaction(): Promise<Transaction | null> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();
    const result = (await database.getFirstAsync(
      `SELECT * FROM transactions
       WHERE COALESCE(deleted, 0) = 0
         AND type IN ('income', 'expense')
         AND linked_debt_payment_id IS NULL
         AND ${NOT_ADJUSTMENT_CLAUSE}
         AND ${PUBLIC_TX_WALLET_CLAUSE}
       ORDER BY date DESC, created_at DESC
       LIMIT 1`,
    )) as TransactionTable | null;
    return result ? transformTransaction(result) : null;
  }

  /**
   * Returns top expense category IDs ordered by cash-wallet usage frequency
   * for the Android Home Widget & quick-add cash defaults.
   */
  async getTopCashCategoryIds(
    cashWalletId: string,
    limit: number = 4,
  ): Promise<Array<{ categoryId: string; count: number; avgAmount: number }>> {
    const database = await this.db.getHealthyDatabase();
    const rows = (await database.getAllAsync(
      `SELECT category_id,
              COUNT(*) AS tx_count,
              ROUND(AVG(CAST(ROUND(amount * 100) AS INTEGER))) AS avg_minor
       FROM transactions
       WHERE COALESCE(deleted, 0) = 0
         AND type = 'expense'
         AND category_id IS NOT NULL AND category_id != ''
         AND COALESCE(NULLIF(account_id, ''), 'default_cash') = ?
         AND ${NOT_ADJUSTMENT_CLAUSE}
         AND ${PUBLIC_TX_WALLET_CLAUSE}
       GROUP BY category_id
       ORDER BY tx_count DESC, MAX(date) DESC
       LIMIT ?`,
      [cashWalletId, Math.max(1, limit)],
    )) as Array<{ category_id: string; tx_count: number; avg_minor: number }>;

    return rows.map((r) => ({
      categoryId: r.category_id,
      count: Number(r.tx_count || 0),
      avgAmount: fromMinorUnits(Number(r.avg_minor || 0)),
    }));
  }
}

import { DatabaseManager } from "../../../infrastructure/database";

const MAX_SQL_LENGTH = 2000;
const MAX_RESULT_ROWS = 80;

const FORBIDDEN_KEYWORDS = [
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "create",
  "replace",
  "pragma",
  "attach",
  "detach",
  "vacuum",
  "reindex",
  "begin",
  "commit",
  "rollback",
  "savepoint",
  "release",
  "trigger",
  "explain",
  "load_extension",
];

const FORBIDDEN_TABLES = [
  "sqlite_master",
  "sqlite_schema",
  "sqlite_temp_master",
  "sqlite_temp_schema",
  "sync_log",
  "sms_settings",
  "settings",
  "pending_proposals",
  "capture_dedupe",
  "merchant_rules",
  "sender_rules",
  "app_meta",
  "capture_patterns",
];

export const FINANCY_SQL_SCHEMA_GUIDE = [
  "SQLite READ-ONLY tables (deleted=0 and Secret Vault privacy are already enforced automatically):",
  "- transactions(id, amount, type ['expense'|'income'|'transfer'|'debt'], category_id, budget_id, account_id, to_account_id, description, date, note, created_at)",
  "- categories(id, name, type ['expense'|'income'])",
  "- wallets(id, name, type, initial_balance, archived)",
  "- budgets(id, name, amount, period_type, category_id, reset_day)",
  "- debts(id, name, debt_type ['i_owe'|'owed_to_me'], amount, total_amount, current_balance, due_date, creditor, description)",
  "- debt_payments(id, debt_id, amount, date, payment_date, note)",
  "IMPORTANT SQLite tips:",
  "- transactions.date is ISO-8601 UTC; ALWAYS use date(t.date, 'localtime') for local dates, strftime('%Y-%m', t.date, 'localtime') for local months, strftime('%H', t.date, 'localtime') for local hour (00-23), and strftime('%w', t.date, 'localtime') for weekday (0=Sun..6=Sat).",
  "- When joining wallets on transactions, use LEFT JOIN wallets w ON COALESCE(t.account_id, 'default_cash') = w.id.",
  "- Exclude wallet transfers/adjustments when summing pure spending: WHERE t.type = 'expense' AND COALESCE(t.description, '') NOT LIKE 'Balance adjustment%'.",
  "- Use a single SELECT or WITH ... SELECT statement only (max 80 rows). NEVER show or speak SQL to the user.",
].join("\n");

export interface SqlValidationResult {
  valid: boolean;
  sanitizedSql?: string;
  error?: string;
}

export interface SafeSqlExecutionResult {
  sql: string;
  rowCount: number;
  truncated: boolean;
  rows: Record<string, unknown>[];
  error?: string;
}

/**
 * Strips SQL comments and single-quoted string literals so keyword validation
 * inspects actual SQL tokens without false positives on Arabic/English text values.
 */
function stripCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n\r]*/g, " ")
    .replace(/'(?:''|[^'])*'/g, "''");
}

export function validateSafeAnalyticsSql(rawSql: unknown): SqlValidationResult {
  if (typeof rawSql !== "string") {
    return { valid: false, error: "SQL query must be a non-empty string." };
  }

  let sql = rawSql
    .trim()
    .replace(/^```(?:sql|sqlite)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // Strip any leading SQL comments so SELECT / WITH detection and CTE wrapping always work cleanly
  sql = sql.replace(/^(?:\s*(?:--[^\n\r]*[\n\r]+|\/\*[\s\S]*?\*\/\s*))+/, "").trim();

  // Strip a single trailing semicolon cleanly
  if (sql.endsWith(";")) {
    sql = sql.slice(0, -1).trim();
  }

  if (!sql) {
    return { valid: false, error: "SQL query is empty." };
  }
  if (sql.length > MAX_SQL_LENGTH) {
    return {
      valid: false,
      error: `SQL query is too long (max ${MAX_SQL_LENGTH} characters).`,
    };
  }

  const tokenView = stripCommentsAndStrings(sql);

  // Block multi-statement queries
  if (tokenView.includes(";")) {
    return {
      valid: false,
      error: "Only a single SELECT statement is allowed (no multiple statements).",
    };
  }

  // Must start with SELECT or WITH
  if (!/^(?:select|with)\b/i.test(tokenView.trim())) {
    return {
      valid: false,
      error: "Only read-only SELECT (or WITH ... SELECT) queries are permitted.",
    };
  }

  // Block schema qualifiers (main., temp.) including SQLite-quoted identifiers
  // ("main".wallets, [main].wallets, `main`.wallets) so shadow privacy CTEs
  // can never be bypassed.
  if (/(?:^|[^\w$])["`[]?\s*(?:main|temp)\s*["`\]]?\s*\./i.test(tokenView)) {
    return {
      valid: false,
      error: "Schema prefixes like main. or temp. are not allowed.",
    };
  }

  // Block recursive CTEs to prevent unbounded row generation / OOM DoS.
  if (/\bwith\s+recursive\b/i.test(tokenView)) {
    return {
      valid: false,
      error: "Recursive CTE queries are not permitted.",
    };
  }

  // Block all write/DDL/pragma keywords
  for (const kw of FORBIDDEN_KEYWORDS) {
    const regex = new RegExp(`\\b${kw}\\b`, "i");
    if (regex.test(tokenView)) {
      return {
        valid: false,
        error: `Forbidden SQL operation "${kw.toUpperCase()}". Queries must be strictly read-only.`,
      };
    }
  }

  // Block system & non-analytics tables
  for (const tbl of FORBIDDEN_TABLES) {
    const regex = new RegExp(`\\b${tbl}\\b`, "i");
    if (regex.test(tokenView)) {
      return {
        valid: false,
        error: `Access to table "${tbl}" is not permitted.`,
      };
    }
  }

  return { valid: true, sanitizedSql: sql };
}

/**
 * Wraps a validated SELECT / WITH query with shadow CTEs that enforce
 * `deleted = 0` on every table AND isolate Secret Vault wallets & transactions
 * whenever `includeSecretVaults` is false.
 */
export function buildSandboxedAnalyticsSql(
  sanitizedSql: string,
  includeSecretVaults: boolean,
): string {
  const shadowCtes = includeSecretVaults
    ? [
        "wallets AS (SELECT id, name, type, initial_balance, is_secret, archived, created_at FROM main.wallets WHERE deleted = 0)",
        "transactions AS (SELECT id, amount, type, category_id, budget_id, account_id, to_account_id, description, date, note, linked_debt_payment_id, recurring_id, created_at FROM main.transactions WHERE deleted = 0)",
        "categories AS (SELECT id, name, type, color, icon, entry_count FROM main.categories WHERE deleted = 0)",
        "budgets AS (SELECT id, name, amount, current_balance, period_type, period_start, category_id, reset_day FROM main.budgets WHERE deleted = 0)",
        "debts AS (SELECT id, name, debt_type, amount, total_amount, current_balance, monthly_payment, interest_rate, minimum_payment, due_date, creditor, description, category_id, budget_id FROM main.debts WHERE deleted = 0)",
        "debt_payments AS (SELECT id, debt_id, amount, date, payment_date, principal, interest, note, linked_transaction_id FROM main.debt_payments WHERE deleted = 0)",
      ]
    : [
        "_financy_secret_wallets AS (SELECT id FROM main.wallets WHERE is_secret = 1 OR LOWER(COALESCE(type, '')) = 'secret')",
        "wallets AS (SELECT id, name, type, initial_balance, is_secret, archived, created_at FROM main.wallets WHERE deleted = 0 AND is_secret = 0 AND LOWER(COALESCE(type, '')) != 'secret')",
        "transactions AS (SELECT id, amount, type, category_id, budget_id, account_id, to_account_id, description, date, note, linked_debt_payment_id, recurring_id, created_at FROM main.transactions WHERE deleted = 0 AND COALESCE(NULLIF(TRIM(account_id), ''), 'default_cash') NOT IN (SELECT id FROM _financy_secret_wallets) AND (to_account_id IS NULL OR TRIM(to_account_id) = '' OR to_account_id NOT IN (SELECT id FROM _financy_secret_wallets)))",
        "categories AS (SELECT id, name, type, color, icon, entry_count FROM main.categories WHERE deleted = 0)",
        "budgets AS (SELECT id, name, amount, current_balance, period_type, period_start, category_id, reset_day FROM main.budgets WHERE deleted = 0)",
        "debts AS (SELECT id, name, debt_type, amount, total_amount, current_balance, monthly_payment, interest_rate, minimum_payment, due_date, creditor, description, category_id, budget_id FROM main.debts WHERE deleted = 0)",
        "debt_payments AS (SELECT id, debt_id, amount, date, payment_date, principal, interest, note, linked_transaction_id FROM main.debt_payments WHERE deleted = 0)",
      ];

  const isWithQuery = /^with\b/i.test(sanitizedSql);
  if (isWithQuery) {
    // Strip leading "WITH", merge shadow CTEs, and wrap the final SELECT in
    // LIMIT (MAX_RESULT_ROWS + 1) if the user CTE query lacks a bounded LIMIT
    // so SQLite never materializes unbounded rows into JS memory.
    const bodyAfterWith = sanitizedSql.replace(/^with\s+/i, "");
    const hasTrailingLimit = /\blimit\s+\d+(?:\s*(?:,|offset)\s*\d+)?\s*$/i.test(bodyAfterWith);
    const boundedBody = hasTrailingLimit
      ? bodyAfterWith
      : `${bodyAfterWith} LIMIT ${MAX_RESULT_ROWS + 1}`;
    return `WITH ${shadowCtes.join(", ")}, ${boundedBody}`;
  }

  return `WITH ${shadowCtes.join(", ")} SELECT * FROM (${sanitizedSql}) LIMIT ${MAX_RESULT_ROWS + 1}`;
}

function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row || {})) {
    if (key === "receipt_uri") continue;
    if (typeof value === "number" && Number.isFinite(value)) {
      clean[key] = Math.round(value * 100) / 100;
    } else if (typeof value === "string" && value.length > 140) {
      clean[key] = `${value.slice(0, 137)}...`;
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

/**
 * Executes a strictly validated, privacy-sandboxed read-only SQLite query
 * against the local Financy database for AI Chat and Live Voice.
 */
export async function executeSafeAnalyticsSql(
  rawSql: string,
  includeSecretVaults: boolean,
): Promise<SafeSqlExecutionResult> {
  const validation = validateSafeAnalyticsSql(rawSql);
  if (!validation.valid || !validation.sanitizedSql) {
    return {
      sql: typeof rawSql === "string" ? rawSql : "",
      rowCount: 0,
      truncated: false,
      rows: [],
      error: validation.error || "Invalid SQL query.",
    };
  }

  try {
    const dbManager = DatabaseManager.getInstance();
    const database = await dbManager.getHealthyDatabase();
    const wrappedSql = buildSandboxedAnalyticsSql(
      validation.sanitizedSql,
      includeSecretVaults,
    );

    const rawRows = (await database.getAllAsync(wrappedSql)) as Record<
      string,
      unknown
    >[];
    const allRows = Array.isArray(rawRows) ? rawRows : [];
    const truncated = allRows.length > MAX_RESULT_ROWS;
    const rows = allRows.slice(0, MAX_RESULT_ROWS).map(sanitizeRow);

    return {
      sql: validation.sanitizedSql,
      rowCount: rows.length,
      truncated,
      rows,
    };
  } catch (err: any) {
    return {
      sql: validation.sanitizedSql,
      rowCount: 0,
      truncated: false,
      rows: [],
      error:
        err?.message ||
        "SQLite query execution failed. Check column/table names and syntax.",
    };
  }
}

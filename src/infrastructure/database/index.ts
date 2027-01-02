import * as SQLite from "expo-sqlite";
import { DATABASE } from "../../shared/constants";
import { clearAllSyncMetadata, invalidateCloudRestore } from "../sync/cloudRestoreState";

export const CURRENT_SCHEMA_VERSION = 5;

export interface SqliteLikeDatabase {
  execAsync(source: string): Promise<void>;
  getFirstAsync<T = any>(source: string, ...params: any[]): Promise<T | null>;
  getAllAsync<T = any>(source: string, ...params: any[]): Promise<T[]>;
  runAsync(source: string, ...params: any[]): Promise<any>;
}

const BASE_SCHEMA_DDL = `
  CREATE TABLE IF NOT EXISTS sms_settings (
    id TEXT PRIMARY KEY,
    config TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL DEFAULT 0,
    sync_updated_at INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    sync_status TEXT NOT NULL DEFAULT 'pending'
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
    color TEXT,
    icon TEXT,
    entry_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sync_updated_at INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT DEFAULT 'synced' CHECK (sync_status IN ('pending', 'synced', 'error'))
  );

  CREATE TABLE IF NOT EXISTS budgets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    amount REAL NOT NULL CHECK (amount >= 0),
    current_balance REAL NOT NULL DEFAULT 0,
    period_type TEXT NOT NULL DEFAULT 'monthly',
    period_start INTEGER,
    category_id TEXT,
    alerts_enabled INTEGER DEFAULT 1,
    reset_day INTEGER NOT NULL CHECK (reset_day >= 1 AND reset_day <= 31),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sync_updated_at INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT DEFAULT 'synced' CHECK (sync_status IN ('pending', 'synced', 'error')),
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    amount REAL NOT NULL CHECK (amount > 0),
    type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'debt', 'transfer')),
    category_id TEXT,
    budget_id TEXT,
    account_id TEXT DEFAULT 'default_cash',
    to_account_id TEXT,
    receipt_uri TEXT,
    description TEXT NOT NULL,
    date TEXT NOT NULL,
    note TEXT,
    linked_debt_payment_id TEXT,
    recurring_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    duplicated_at TEXT,
    sync_updated_at INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'error')),
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT,
    FOREIGN KEY (budget_id) REFERENCES budgets (id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    id TEXT PRIMARY KEY,
    billing_period_start_day INTEGER NOT NULL DEFAULT 1 CHECK (billing_period_start_day >= 1 AND billing_period_start_day <= 31),
    currency TEXT NOT NULL DEFAULT 'USD',
    firebase_sync INTEGER NOT NULL DEFAULT 0 CHECK (firebase_sync IN (0, 1)),
    theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light')),
    key TEXT,
    value TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sync_updated_at INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'error'))
  );

  CREATE TABLE IF NOT EXISTS debts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    debt_type TEXT DEFAULT 'i_owe',
    amount REAL NOT NULL CHECK (amount > 0),
    total_amount REAL NOT NULL CHECK (total_amount > 0),
    current_balance REAL NOT NULL CHECK (current_balance >= 0),
    monthly_payment REAL CHECK (monthly_payment >= 0),
    interest_rate REAL CHECK (interest_rate >= 0),
    minimum_payment REAL CHECK (minimum_payment >= 0),
    due_date TEXT,
    creditor TEXT,
    description TEXT,
    category_id TEXT,
    budget_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sync_updated_at INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'error')),
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE SET NULL,
    FOREIGN KEY (budget_id) REFERENCES budgets (id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS debt_payments (
    id TEXT PRIMARY KEY,
    debt_id TEXT NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    date TEXT NOT NULL,
    payment_date TEXT NOT NULL,
    principal REAL DEFAULT 0 CHECK (principal >= 0),
    interest REAL NOT NULL DEFAULT 0 CHECK (interest >= 0),
    note TEXT,
    linked_transaction_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sync_updated_at INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'error')),
    FOREIGN KEY (debt_id) REFERENCES debts (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS wallets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    icon TEXT,
    color TEXT,
    initial_balance REAL NOT NULL DEFAULT 0,
    is_secret INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at INTEGER NOT NULL DEFAULT 0,
    sync_updated_at INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'error'))
  );

  CREATE TABLE IF NOT EXISTS sync_log (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    record_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('insert', 'update', 'delete')),
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    is_processed INTEGER DEFAULT 0 CHECK (is_processed IN (0, 1)),
    retry_count INTEGER DEFAULT 0,
    error_message TEXT,
    owner_uid TEXT
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`;

const V2_INDEXES_DDL = `
  CREATE INDEX IF NOT EXISTS idx_transactions_deleted_date_id ON transactions (deleted, date DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_transactions_account_id ON transactions (account_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_to_account_id ON transactions (to_account_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_category_id ON transactions (category_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_budget_id ON transactions (budget_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_linked_debt_payment ON transactions (linked_debt_payment_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions (date);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions (type);
  CREATE INDEX IF NOT EXISTS idx_transactions_sync_updated ON transactions (sync_updated_at);
  CREATE INDEX IF NOT EXISTS idx_categories_sync_updated ON categories (sync_updated_at);
  CREATE INDEX IF NOT EXISTS idx_budgets_sync_updated ON budgets (sync_updated_at);
  CREATE INDEX IF NOT EXISTS idx_budgets_category_id ON budgets (category_id);
  CREATE INDEX IF NOT EXISTS idx_debts_due_date ON debts (due_date);
  CREATE INDEX IF NOT EXISTS idx_debts_category ON debts (category_id);
  CREATE INDEX IF NOT EXISTS idx_debts_sync_updated ON debts (sync_updated_at);
  CREATE INDEX IF NOT EXISTS idx_debt_payments_debt_id ON debt_payments (debt_id);
  CREATE INDEX IF NOT EXISTS idx_debt_payments_date ON debt_payments (payment_date);
  CREATE INDEX IF NOT EXISTS idx_sync_log_processed ON sync_log (is_processed);
  CREATE INDEX IF NOT EXISTS idx_sync_log_created ON sync_log (created_at);
  CREATE INDEX IF NOT EXISTS idx_sync_log_table ON sync_log (table_name);
  CREATE INDEX IF NOT EXISTS idx_wallets_updated_at ON wallets (updated_at);
  CREATE INDEX IF NOT EXISTS idx_wallets_deleted ON wallets (deleted);
  CREATE INDEX IF NOT EXISTS idx_wallets_archived ON wallets (archived);
`;

const V3_LEARNING_AND_PRIVACY_DDL = `
  CREATE TABLE IF NOT EXISTS merchant_rules (
    id TEXT PRIMARY KEY,
    normalized_keyword TEXT NOT NULL UNIQUE,
    display_keyword TEXT NOT NULL,
    category_id TEXT,
    wallet_id TEXT,
    hit_count INTEGER NOT NULL DEFAULT 1,
    evidence_count INTEGER NOT NULL DEFAULT 0,
    last_used INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'learned' CHECK (source IN ('learned', 'manual', 'history'))
  );

  CREATE TABLE IF NOT EXISTS sender_rules (
    id TEXT PRIMARY KEY,
    normalized_sender TEXT NOT NULL UNIQUE,
    wallet_id TEXT,
    default_category_id TEXT,
    hit_count INTEGER NOT NULL DEFAULT 1,
    evidence_count INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'learned' CHECK (source IN ('learned', 'manual', 'history')),
    updated_at INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS rule_tombstones (
    rule_type TEXT NOT NULL CHECK (rule_type IN ('merchant', 'sender')),
    normalized_key TEXT NOT NULL,
    deleted_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (rule_type, normalized_key)
  );

  CREATE TABLE IF NOT EXISTS capture_patterns (
    id TEXT PRIMARY KEY,
    category_id TEXT NOT NULL,
    typical_amount_minor INTEGER NOT NULL DEFAULT 0,
    weekday_mask INTEGER NOT NULL DEFAULT 127,
    hour_bucket INTEGER NOT NULL DEFAULT 12,
    frequency INTEGER NOT NULL DEFAULT 1,
    last_logged INTEGER NOT NULL DEFAULT 0,
    UNIQUE(category_id, hour_bucket)
  );

  CREATE TABLE IF NOT EXISTS capture_dedupe (
    fingerprint TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    transaction_id TEXT,
    proposal_id TEXT,
    amount_minor INTEGER NOT NULL DEFAULT 0,
    merchant_norm TEXT,
    minute_bucket INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS pending_proposals (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EGP',
    foreign_currency TEXT,
    type TEXT NOT NULL,
    description TEXT NOT NULL,
    category_id TEXT,
    budget_id TEXT,
    wallet_id TEXT,
    to_account_id TEXT,
    confidence REAL NOT NULL DEFAULT 0.5,
    possible_duplicate INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
    date TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0,
    sender TEXT,
    reference TEXT
  );

  CREATE TABLE IF NOT EXISTS dismissed_insights (
    insight_type TEXT PRIMARY KEY,
    dismissed_at INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_merchant_rules_kw ON merchant_rules (normalized_keyword);
  CREATE INDEX IF NOT EXISTS idx_capture_patterns_hour ON capture_patterns (hour_bucket, frequency DESC);
  CREATE INDEX IF NOT EXISTS idx_capture_dedupe_lookup ON capture_dedupe (amount_minor, merchant_norm, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_pending_proposals_status ON pending_proposals (status, created_at DESC);
`;

const REQUIRED_TABLES = [
  "sms_settings",
  "categories",
  "budgets",
  "transactions",
  "settings",
  "debts",
  "debt_payments",
  "wallets",
  "sync_log",
  "app_meta",
  "merchant_rules",
  "sender_rules",
  "capture_patterns",
  "capture_dedupe",
  "pending_proposals",
  "dismissed_insights",
  "rule_tombstones",
] as const;

const REQUIRED_COLUMNS: Record<string, Array<{ name: string; definition: string }>> = {
  categories: [
    { name: "entry_count", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "sync_updated_at", definition: "INTEGER DEFAULT 0" },
    { name: "deleted", definition: "INTEGER DEFAULT 0" },
    { name: "sync_status", definition: "TEXT DEFAULT 'synced'" },
  ],
  budgets: [
    { name: "current_balance", definition: "REAL NOT NULL DEFAULT 0" },
    { name: "period_type", definition: "TEXT NOT NULL DEFAULT 'monthly'" },
    { name: "period_start", definition: "INTEGER" },
    { name: "category_id", definition: "TEXT" },
    { name: "alerts_enabled", definition: "INTEGER DEFAULT 1" },
    { name: "sync_updated_at", definition: "INTEGER DEFAULT 0" },
    { name: "deleted", definition: "INTEGER DEFAULT 0" },
    { name: "sync_status", definition: "TEXT DEFAULT 'synced'" },
  ],
  transactions: [
    { name: "category_id", definition: "TEXT" },
    { name: "budget_id", definition: "TEXT" },
    { name: "account_id", definition: "TEXT DEFAULT 'default_cash'" },
    { name: "to_account_id", definition: "TEXT" },
    { name: "receipt_uri", definition: "TEXT" },
    { name: "note", definition: "TEXT" },
    { name: "linked_debt_payment_id", definition: "TEXT" },
    { name: "recurring_id", definition: "TEXT" },
    { name: "duplicated_at", definition: "TEXT" },
    { name: "sync_updated_at", definition: "INTEGER DEFAULT 0" },
    { name: "deleted", definition: "INTEGER DEFAULT 0" },
    { name: "sync_status", definition: "TEXT DEFAULT 'pending'" },
  ],
  settings: [
    { name: "key", definition: "TEXT" },
    { name: "value", definition: "TEXT" },
    { name: "sync_updated_at", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "deleted", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "sync_status", definition: "TEXT NOT NULL DEFAULT 'pending'" },
  ],
  debts: [
    { name: "debt_type", definition: "TEXT DEFAULT 'i_owe'" },
    { name: "category_id", definition: "TEXT" },
    { name: "budget_id", definition: "TEXT" },
    { name: "sync_updated_at", definition: "INTEGER DEFAULT 0" },
    { name: "deleted", definition: "INTEGER DEFAULT 0" },
    { name: "sync_status", definition: "TEXT DEFAULT 'synced'" },
  ],
  debt_payments: [
    { name: "linked_transaction_id", definition: "TEXT" },
    { name: "sync_updated_at", definition: "INTEGER DEFAULT 0" },
    { name: "deleted", definition: "INTEGER DEFAULT 0" },
    { name: "sync_status", definition: "TEXT DEFAULT 'synced'" },
  ],
  wallets: [
    { name: "initial_balance", definition: "REAL NOT NULL DEFAULT 0" },
    { name: "is_secret", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "archived", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "sync_updated_at", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "deleted", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "sync_status", definition: "TEXT NOT NULL DEFAULT 'pending'" },
  ],
  pending_proposals: [
    { name: "foreign_currency", definition: "TEXT" },
    { name: "budget_id", definition: "TEXT" },
    { name: "to_account_id", definition: "TEXT" },
    { name: "possible_duplicate", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "sender", definition: "TEXT" },
    { name: "reference", definition: "TEXT" },
  ],
  merchant_rules: [
    { name: "evidence_count", definition: "INTEGER NOT NULL DEFAULT 0" },
  ],
  sender_rules: [
    { name: "evidence_count", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "source", definition: "TEXT NOT NULL DEFAULT 'learned'" },
  ],
  sync_log: [
    { name: "owner_uid", definition: "TEXT" },
  ],
};

async function inspectSchemaGaps(database: SqliteLikeDatabase): Promise<{
  missingTables: string[];
  missingColumns: Array<{ table: string; name: string; definition: string }>;
}> {
  const tableRows = await database.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );
  const existingTables = new Set(tableRows.map((r) => r.name));
  const missingTables = REQUIRED_TABLES.filter((t) => !existingTables.has(t));

  const missingColumns: Array<{ table: string; name: string; definition: string }> = [];
  for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
    if (!existingTables.has(table)) continue;
    const info = await database.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
    const existingCols = new Set(info.map((c) => c.name));
    for (const col of cols) {
      if (!existingCols.has(col.name)) {
        missingColumns.push({ table, name: col.name, definition: col.definition });
      }
    }
  }

  return { missingTables, missingColumns };
}

async function repairMissingColumns(database: SqliteLikeDatabase): Promise<number> {
  const { missingColumns } = await inspectSchemaGaps(database);
  for (const col of missingColumns) {
    await database.execAsync(
      `ALTER TABLE ${col.table} ADD COLUMN ${col.name} ${col.definition};`,
    );
  }
  return missingColumns.length;
}

/**
 * Runs idempotent, rollback-safe SQLite schema migrations with structural verification.
 * Never trusts PRAGMA user_version blindly: detects and repairs missing tables or columns
 * (legacy master DBs, missing columns, or interrupted resets) while skipping DDL when clean.
 */
export async function runDatabaseMigrations(database: SqliteLikeDatabase): Promise<{
  fromVersion: number;
  toVersion: number;
  ranMigrations: boolean;
  repaired?: boolean;
}> {
  await database.execAsync(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
  );

  const versionRow = await database.getFirstAsync<{ user_version: number }>(
    "PRAGMA user_version",
  );
  const currentVersion = Number(versionRow?.user_version ?? 0);

  if (currentVersion >= CURRENT_SCHEMA_VERSION) {
    const gaps = await inspectSchemaGaps(database);
    if (gaps.missingTables.length === 0 && gaps.missingColumns.length === 0) {
      return {
        fromVersion: currentVersion,
        toVersion: currentVersion,
        ranMigrations: false,
        repaired: false,
      };
    }

    // Self-repair missing tables / columns atomically without losing existing data
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      await database.execAsync(BASE_SCHEMA_DDL);
      await database.execAsync(V3_LEARNING_AND_PRIVACY_DDL);
      await repairMissingColumns(database);
      await database.execAsync(V2_INDEXES_DDL);
      await database.execAsync(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
      await database.execAsync("COMMIT;");
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }

    return {
      fromVersion: currentVersion,
      toVersion: CURRENT_SCHEMA_VERSION,
      ranMigrations: true,
      repaired: true,
    };
  }

  let version = currentVersion;

  if (version < 1) {
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      await database.execAsync(BASE_SCHEMA_DDL);
      await repairMissingColumns(database);
      await database.execAsync("PRAGMA user_version = 1;");
      await database.execAsync("COMMIT;");
      version = 1;
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }
  }

  if (version < 2) {
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      // Ensure base tables & columns exist before creating indexes (handles legacy master DBs)
      await database.execAsync(BASE_SCHEMA_DDL);
      await repairMissingColumns(database);
      await database.execAsync(V2_INDEXES_DDL);
      await database.execAsync("PRAGMA user_version = 2;");
      await database.execAsync("COMMIT;");
      version = 2;
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }
  }

  if (version < 3) {
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      await database.execAsync(V3_LEARNING_AND_PRIVACY_DDL);
      await repairMissingColumns(database);
      await database.execAsync("PRAGMA user_version = 3;");
      await database.execAsync("COMMIT;");
      version = 3;
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }
  }

  if (version < 4) {
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      // B6: a v3 DB missing merchant_rules (partial/interrupted migration)
      // must not crash the rebuild below and loop forever at version 3.
      await database.execAsync(`
        CREATE TABLE IF NOT EXISTS merchant_rules (
          id TEXT PRIMARY KEY,
          normalized_keyword TEXT NOT NULL UNIQUE,
          display_keyword TEXT NOT NULL,
          category_id TEXT,
          wallet_id TEXT,
          hit_count INTEGER NOT NULL DEFAULT 1,
          evidence_count INTEGER NOT NULL DEFAULT 0,
          last_used INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'learned' CHECK (source IN ('learned', 'manual', 'history'))
        );
      `);
      // Rebuild merchant_rules to widen source CHECK constraint to include 'history' while preserving all rows
      const mrCols = (await database.getAllAsync<{ name: string }>("PRAGMA table_info(merchant_rules)")).map((c) => c.name);
      const hasEvidence = mrCols.includes("evidence_count");
      await database.execAsync(`
        CREATE TABLE IF NOT EXISTS merchant_rules_v4 (
          id TEXT PRIMARY KEY,
          normalized_keyword TEXT NOT NULL UNIQUE,
          display_keyword TEXT NOT NULL,
          category_id TEXT,
          wallet_id TEXT,
          hit_count INTEGER NOT NULL DEFAULT 1,
          evidence_count INTEGER NOT NULL DEFAULT 0,
          last_used INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'learned' CHECK (source IN ('learned', 'manual', 'history'))
        );
        INSERT OR REPLACE INTO merchant_rules_v4
          (id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count, evidence_count, last_used, source)
        SELECT
          id, normalized_keyword, display_keyword, category_id, wallet_id, hit_count,
          ${hasEvidence ? "evidence_count" : "0"},
          last_used, source
        FROM merchant_rules;
        DROP TABLE merchant_rules;
        ALTER TABLE merchant_rules_v4 RENAME TO merchant_rules;
        CREATE INDEX IF NOT EXISTS idx_merchant_rules_kw ON merchant_rules (normalized_keyword);
      `);
      await database.execAsync(`
        CREATE TABLE IF NOT EXISTS rule_tombstones (
          rule_type TEXT NOT NULL CHECK (rule_type IN ('merchant', 'sender')),
          normalized_key TEXT NOT NULL,
          deleted_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (rule_type, normalized_key)
        );
      `);
      await repairMissingColumns(database);
      await database.execAsync("PRAGMA user_version = 4;");
      await database.execAsync("COMMIT;");
      version = 4;
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }
  }

  if (version < 5) {
    await database.execAsync("BEGIN IMMEDIATE;");
    try {
      await database.execAsync(`
        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value TEXT
        );
      `);
      await repairMissingColumns(database);
      await database.execAsync("PRAGMA user_version = 5;");
      await database.execAsync("COMMIT;");
      version = 5;
    } catch (error) {
      await database.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }
  }

  return {
    fromVersion: currentVersion,
    toVersion: version,
    ranMigrations: true,
    repaired: false,
  };
}

export class DatabaseManager {
  private static instance: DatabaseManager;
  private db: SQLite.SQLiteDatabase | null = null;
  private isInitialized: boolean = false;
  private isInitializing: boolean = false;
  private initPromise: Promise<void> | null = null;

  private constructor() {}

  public static getInstance(): DatabaseManager {
    if (!DatabaseManager.instance) {
      DatabaseManager.instance = new DatabaseManager();
    }
    return DatabaseManager.instance;
  }

  public async init(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    if (this.isInitializing && this.initPromise) {
      return this.initPromise;
    }

    this.isInitializing = true;
    this.initPromise = this._performInit();

    try {
      await this.initPromise;
      this.isInitialized = true;
      this.isInitializing = false;
    } catch (error) {
      this.isInitializing = false;
      this.initPromise = null;
      console.error("Database initialization failed:", error);
      throw error;
    }
  }

  private async _performInit(): Promise<void> {
    this.db = await SQLite.openDatabaseAsync(DATABASE.NAME);
    await runDatabaseMigrations(this.db);
    await this.insertDefaultData();
  }

  public getDatabase(): SQLite.SQLiteDatabase {
    if (!this.isInitialized || !this.db) {
      throw new Error("Database not initialized. Call init() first and wait for completion.");
    }
    return this.db;
  }

  public async reopen(): Promise<SQLite.SQLiteDatabase> {
    if (this.db) {
      try {
        await this.db.closeAsync();
      } catch {
        // Already closed
      }
      this.db = null;
    }
    this.isInitialized = false;
    this.isInitializing = false;
    this.initPromise = null;
    await this.init();
    return this.getDatabase();
  }

  /**
   * Returns the initialized database handle without issuing a redundant SELECT 1 on every call.
   * Reopens only if the handle is absent.
   */
  public async getHealthyDatabase(): Promise<SQLite.SQLiteDatabase> {
    if (this.isInitialized && this.db) {
      return this.db;
    }
    await this.ensureInitialized();
    return this.getDatabase();
  }

  public async ensureInitialized(): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }
  }

  public isReady(): boolean {
    return this.isInitialized && this.db !== null;
  }

  private async createTables(): Promise<void> {
    if (!this.db) return;
    await runDatabaseMigrations(this.db);
  }

  private async insertDefaultData(): Promise<void> {
    if (!this.db) return;

    const settingsResult = await this.db.getFirstAsync<{ count: number }>(
      "SELECT COUNT(*) as count FROM settings",
    );

    if (settingsResult && settingsResult.count === 0) {
      await this.db.runAsync(`
        INSERT INTO settings (id, billing_period_start_day, currency, firebase_sync, theme, created_at, updated_at, sync_updated_at, sync_status)
        VALUES ('default', 1, 'USD', 0, 'dark', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', 0, 'synced')
      `);
    }
  }

  public async getLocalOwnerUid(): Promise<string | null> {
    try {
      if (!this.db) return null;
      const row = await this.db.getFirstAsync<{ value: string | null }>(
        "SELECT value FROM app_meta WHERE key = 'owner_uid' LIMIT 1",
      );
      return row?.value ?? null;
    } catch {
      return null;
    }
  }

  public async setLocalOwnerUid(ownerUid: string | null): Promise<void> {
    if (!this.db) return;
    if (!ownerUid) {
      await this.db.runAsync("DELETE FROM app_meta WHERE key = 'owner_uid'");
      return;
    }
    await this.db.runAsync(
      "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('owner_uid', ?)",
      [ownerUid],
    );
  }

  /**
   * Checks whether an unstamped local SQLite DB contains ANY user data across ALL
   * uploaded collections (wallets, categories, settings, transactions, budgets,
   * debts, debt_payments, sms_settings) or unprocessed sync_log entries.
   *
   * FAILS CLOSED: if the DB handle is not ready or ANY query throws, returns
   * `{ ready: false, hasData: true }` so callers NEVER stamp or upload blindly.
   */
  public async inspectUnstampedLocalData(): Promise<{
    ready: boolean;
    hasData: boolean;
    error?: string;
  }> {
    if (!this.isInitialized || !this.db) {
      return { ready: false, hasData: true, error: "database_not_ready" };
    }
    try {
      const database = this.db;
      const [
        txRow,
        walletRow,
        catRow,
        budRow,
        debtRow,
        debtPayRow,
        smsRow,
        settingsRow,
        logRow,
      ] = await Promise.all([
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM transactions"),
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM wallets"),
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM categories"),
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM budgets"),
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM debts"),
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM debt_payments"),
        database.getFirstAsync<{ count: number }>("SELECT COUNT(*) as count FROM sms_settings"),
        database.getFirstAsync<{ count: number }>(
          `SELECT COUNT(*) as count FROM settings
           WHERE id != 'default'
              OR billing_period_start_day != 1
              OR currency != 'USD'
              OR theme != 'dark'
              OR firebase_sync != 0
              OR COALESCE(sync_updated_at, 0) > 0
              OR sync_status = 'pending'`,
        ),
        database.getFirstAsync<{ count: number }>(
          "SELECT COUNT(*) as count FROM sync_log WHERE is_processed = 0",
        ),
      ]);

      const hasData =
        Number(txRow?.count || 0) > 0 ||
        Number(walletRow?.count || 0) > 0 ||
        Number(catRow?.count || 0) > 0 ||
        Number(budRow?.count || 0) > 0 ||
        Number(debtRow?.count || 0) > 0 ||
        Number(debtPayRow?.count || 0) > 0 ||
        Number(smsRow?.count || 0) > 0 ||
        Number(settingsRow?.count || 0) > 0 ||
        Number(logRow?.count || 0) > 0;

      return { ready: true, hasData };
    } catch (error: any) {
      return {
        ready: false,
        hasData: true,
        error: error?.message || "inspect_query_failed",
      };
    }
  }

  public async resetDatabase(): Promise<void> {
    // Always invalidate local cloud owner & sync markers even when SQLite handle is not open yet.
    await clearAllSyncMetadata();
    if (!this.db) return;

    // Atomic DROP + recreate + index + seed inside a single SQLite transaction so an
    // interrupted reset can NEVER leave a half-dropped schema.
    await this.db.execAsync("BEGIN IMMEDIATE;");
    try {
      await this.db.execAsync(`
        DROP TABLE IF EXISTS debt_payments;
        DROP TABLE IF EXISTS debts;
        DROP TABLE IF EXISTS wallets;
        DROP TABLE IF EXISTS transactions;
        DROP TABLE IF EXISTS budgets;
        DROP TABLE IF EXISTS categories;
        DROP TABLE IF EXISTS settings;
        DROP TABLE IF EXISTS sync_log;
        DROP TABLE IF EXISTS app_meta;
        DROP TABLE IF EXISTS sms_settings;
        DROP TABLE IF EXISTS merchant_rules;
        DROP TABLE IF EXISTS sender_rules;
        DROP TABLE IF EXISTS capture_patterns;
        DROP TABLE IF EXISTS capture_dedupe;
        DROP TABLE IF EXISTS pending_proposals;
        DROP TABLE IF EXISTS dismissed_insights;
        DROP TABLE IF EXISTS rule_tombstones;
      `);
      await this.db.execAsync(BASE_SCHEMA_DDL);
      await this.db.execAsync(V2_INDEXES_DDL);
      await this.db.execAsync(V3_LEARNING_AND_PRIVACY_DDL);
      await this.db.runAsync(`
        INSERT INTO settings (id, billing_period_start_day, currency, firebase_sync, theme, created_at, updated_at, sync_updated_at, sync_status)
        VALUES ('default', 1, 'USD', 0, 'dark', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', 0, 'synced')
      `);
      await this.db.execAsync(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
      await this.db.execAsync("COMMIT;");
    } catch (error) {
      await this.db.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }

    try {
      const AsyncStorage = require("@react-native-async-storage/async-storage").default;
      await AsyncStorage.removeItem("financy_categories_seeded_v1_guest");
      await AsyncStorage.removeItem("financy_wallets_seeded_v1_guest");
      await AsyncStorage.removeItem("@financy_sms_detector_config_v1");
      await AsyncStorage.removeItem("sms_detection_enabled");
      const { clearSmsConfigCache } = require("../../features/sms/services/smsConfigService");
      clearSmsConfigCache?.();
      const { walletService } = require("../../features/wallets/services/walletService");
      walletService.clearCache();
      const { clearAllChatImages } = require("../../features/analysis/services/aiChatMediaService");
      await clearAllChatImages().catch(() => {});
    } catch (e) {
      console.warn("Could not clear guest seeded flags or wallet cache on resetDatabase:", e);
    }
  }

  public async clearAllData(): Promise<void> {
    await this.ensureInitialized();
    if (!this.db) return;
    await invalidateCloudRestore();

    // B6: atomic — a kill/failure mid-wipe rolls back instead of leaving
    // half-cleared data. sync_log is cleared too so stale outbox rows can
    // never resurrect wiped records into the next account/session.
    await this.db.execAsync("BEGIN IMMEDIATE;");
    try {
      await this.db.execAsync(`
        DELETE FROM debt_payments;
        DELETE FROM debts;
        DELETE FROM transactions;
        DELETE FROM budgets;
        DELETE FROM merchant_rules;
        DELETE FROM sender_rules;
        DELETE FROM capture_patterns;
        DELETE FROM capture_dedupe;
        DELETE FROM pending_proposals;
        DELETE FROM dismissed_insights;
        DELETE FROM rule_tombstones;
        DELETE FROM sync_log;
        UPDATE settings SET
          billing_period_start_day = 1,
          currency = 'USD',
          firebase_sync = 0,
          theme = 'dark',
          updated_at = '1970-01-01T00:00:00.000Z',
          sync_updated_at = 0,
          sync_status = 'synced'
        WHERE id = 'default';
      `);
      await this.db.execAsync("COMMIT;");
    } catch (error) {
      await this.db.execAsync("ROLLBACK;").catch(() => {});
      throw error;
    }

    try {
      const { clearAllAiChatSessions } = require("../../features/analysis/services/aiChatService");
      await clearAllAiChatSessions().catch(() => {});
    } catch {}
  }

  public async recalculateEntryCounts(): Promise<void> {
    try {
      if (!this.db) return;
      await this.db.runAsync(`
        UPDATE categories 
        SET entry_count = (
          SELECT COUNT(*) 
          FROM transactions 
          WHERE transactions.category_id = categories.id
            AND COALESCE(transactions.deleted, 0) = 0
        )
      `);
    } catch (error) {
      console.warn("Error recalculating entry counts:", error);
    }
  }

  public async close(): Promise<void> {
    if (this.db) {
      try {
        await this.db.closeAsync();
      } catch {
      }
      this.db = null;
    }
    this.isInitialized = false;
    this.isInitializing = false;
    this.initPromise = null;
  }
}

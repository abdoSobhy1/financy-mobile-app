#!/usr/bin/env node
/**
 * Deterministic 10,000-transaction SQLite benchmark database generator for Financy.
 * Uses Node.js built-in `node:sqlite` (Node 22.5+ / Node 26).
 *
 * Usage:
 *   node scripts/perf/seed10k.cjs [outputPath]
 * Default output: scripts/perf/financy-10k.db
 */

const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const outputPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, "financy-10k.db");

// Remove any existing DB + WAL/SHM files for clean deterministic output
for (const suffix of ["", "-wal", "-shm"]) {
  const file = outputPath + suffix;
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

fs.mkdirSync(path.dirname(outputPath), { recursive: true });

// Deterministic Mulberry32 PRNG
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = createRng(20261227);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (min, max) => min + Math.floor(rng() * (max - min + 1));

const db = new DatabaseSync(outputPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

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
    error_message TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions (date);
  CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions (category_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_budget ON transactions (budget_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions (type);
  CREATE INDEX IF NOT EXISTS idx_transactions_sync_updated ON transactions (sync_updated_at);
  CREATE INDEX IF NOT EXISTS idx_transactions_to_account ON transactions (to_account_id);
  CREATE INDEX IF NOT EXISTS idx_wallets_deleted ON wallets (deleted);
  CREATE INDEX IF NOT EXISTS idx_wallets_archived ON wallets (archived);
`);

const NOW = new Date("2026-12-27T12:00:00.000Z");
const START_MS = NOW.getTime() - 730 * 24 * 60 * 60 * 1000; // 24 months
const SPAN_MS = NOW.getTime() - START_MS;

const WALLETS = [
  { id: "default_cash", name: "كاش", type: "cash", icon: "cash-outline", color: "teal", initial: 3500, secret: 0, archived: 0 },
  { id: "default_bank", name: "CIB Bank", type: "bank", icon: "business-outline", color: "blue", initial: 28000, secret: 0, archived: 0 },
  { id: "wallet_instapay", name: "InstaPay", type: "bank", icon: "flash-outline", color: "indigo", initial: 12000, secret: 0, archived: 0 },
  { id: "default_card", name: "Credit Card", type: "card", icon: "card-outline", color: "purple", initial: 0, secret: 0, archived: 0 },
  { id: "default_wallet", name: "Vodafone Cash", type: "wallet", icon: "phone-portrait-outline", color: "orange", initial: 2200, secret: 0, archived: 0 },
  { id: "wallet_savings", name: "حساب التوفير", type: "bank", icon: "wallet-outline", color: "green", initial: 45000, secret: 0, archived: 0 },
  { id: "default_secret", name: "Secret Vault", type: "cash", icon: "lock-closed-outline", color: "gray", initial: 15000, secret: 1, archived: 0 },
  { id: "wallet_archived", name: "محفظة قديمة", type: "cash", icon: "archive-outline", color: "slate", initial: 1200, secret: 0, archived: 1 },
];

const CATEGORIES = [
  // 16 Expense categories
  { id: "cat_food", name: "أكل ومطاعم", type: "expense", color: "#EF4444", icon: "restaurant-outline" },
  { id: "cat_coffee", name: "قهوة وكافيهات", type: "expense", color: "#A16207", icon: "cafe-outline" },
  { id: "cat_transport", name: "مواصلات", type: "expense", color: "#3B82F6", icon: "car-outline" },
  { id: "cat_groceries", name: "مشتريات وسوبر ماركت", type: "expense", color: "#10B981", icon: "cart-outline" },
  { id: "cat_bills", name: "فواتير وكهرباء", type: "expense", color: "#F59E0B", icon: "flash-outline" },
  { id: "cat_rent", name: "إيجار وسكن", type: "expense", color: "#6366F1", icon: "home-outline" },
  { id: "cat_health", name: "صحة وصيدلية", type: "expense", color: "#EC4899", icon: "medkit-outline" },
  { id: "cat_shopping", name: "ملابس وتسوق", type: "expense", color: "#8B5CF6", icon: "bag-handle-outline" },
  { id: "cat_entertainment", name: "خروج وترفيه", type: "expense", color: "#14B8A6", icon: "film-outline" },
  { id: "cat_telecom", name: "إنترنت وموبايل", type: "expense", color: "#0EA5E9", icon: "wifi-outline" },
  { id: "cat_education", name: "كورسات وتعليم", type: "expense", color: "#4F46E5", icon: "school-outline" },
  { id: "cat_gym", name: "جيم ورياضة", type: "expense", color: "#22C55E", icon: "barbell-outline" },
  { id: "cat_gifts", name: "هدايا ومناسبات", type: "expense", color: "#F43F5E", icon: "gift-outline" },
  { id: "cat_subscriptions", name: "اشتراكات", type: "expense", color: "#7C3AED", icon: "repeat-outline" },
  { id: "cat_maintenance", name: "صيانة ومنزل", type: "expense", color: "#64748B", icon: "construct-outline" },
  { id: "cat_misc", name: "متنوعات", type: "expense", color: "#94A3B8", icon: "ellipsis-horizontal-outline" },
  // 4 Income categories
  { id: "cat_salary", name: "المرتب", type: "income", color: "#10B981", icon: "cash-outline" },
  { id: "cat_freelance", name: "فريلانس", type: "income", color: "#06B6D4", icon: "laptop-outline" },
  { id: "cat_bonus", name: "بونص وحوافز", type: "income", color: "#84CC16", icon: "trending-up-outline" },
  { id: "cat_refund", name: "استرداد وكاش باك", type: "income", color: "#2DD4BF", icon: "return-down-back-outline" },
];

const BUDGETS = [
  { id: "budget_food", name: "ميزانية الأكل", amount: 6000, categoryId: "cat_food", resetDay: 1 },
  { id: "budget_transport", name: "ميزانية المواصلات", amount: 2500, categoryId: "cat_transport", resetDay: 1 },
  { id: "budget_groceries", name: "ميزانية البيت", amount: 5000, categoryId: "cat_groceries", resetDay: 1 },
  { id: "budget_coffee", name: "ميزانية الكافيهات", amount: 1500, categoryId: "cat_coffee", resetDay: 1 },
];

const DESCRIPTIONS_BY_CAT = {
  cat_food: ["غداء كشري التحرير", "عشاء فراخ مشوية", "فطار فول وطعمية", "طلبات Talabat burger", "شاورما أبو حيدر", "Pizza Hut dinner", "غداء في الشغل"],
  cat_coffee: ["قهوة تركي سادة", "Starbucks iced latte", "كابتشينو كوستا", "شاي بالنعناع على القهوة", "Cilantro coffee", "قهوة الصبح"],
  cat_transport: ["أوبر للشغل", "Uber ride home", "بنزين عربية 92", "مواصلات مترو وميكروباص", "InDrive trip", "كارتة الطريق", "توصيلة سريعة"],
  cat_groceries: ["كارفور مشتريات البيت", "سوبر ماركت سعودي", "خضار وفاكهة السوق", "Breadfast morning order", "عيش وجبن ولبن", "سبينيس Spinneys"],
  cat_bills: ["فاتورة الكهرباء", "فاتورة الغاز الطبيعي", "فاتورة المياه", "شحن كارت الكهرباء"],
  cat_rent: ["إيجار الشقة الشهري", "صيانة العمارة والبواب"],
  cat_health: ["صيدلية العزبي", "كشف دكتور أسنان", "فيتامينات وأدوية", "Seif Pharmacy"],
  cat_shopping: ["Amazon Egypt order", "تيشيرت وبنطلون زارا", "أحذية رياضية Nike", "مشتريات مول مصر"],
  cat_entertainment: ["تذاكر سينما Vox", "بلايستيشن مع الصحاب", "خروجة ويك إند", "Netflix & snacks"],
  cat_telecom: ["باقة نت WE المنزلي", "شحن خط فودافون", "Orange bundle renewal"],
  cat_education: ["كورس Udemy React Native", "كتب تقنية", "اشتراك Coursera"],
  cat_gym: ["اشتراك الجيم الشهري", "بروتين ومكملات"],
  cat_gifts: ["هدية عيد ميلاد", "ورد وشوكولاتة"],
  cat_subscriptions: ["Spotify Premium", "YouTube Premium", "iCloud / Google One", "ChatGPT Plus"],
  cat_maintenance: ["سباك وتصليح حنفية", "غسيل العربية", "قطع غيار موبايل"],
  cat_misc: ["مصاريف نثرية", "تصوير أوراق ومكتبة", "بخشيش وخدمة"],
  cat_salary: ["مرتب الشهر", "تحويل المرتب الشهري"],
  cat_freelance: ["دفعة مشروع فريلانس", "Upwork payout", "استشارة برمجية"],
  cat_bonus: ["بونص ربع سنوي", "حافز أداء"],
  cat_refund: ["كاش باك كارت CIB", "استرداد طلب أمازون"],
};

const EXPENSE_CATS = CATEGORIES.filter((c) => c.type === "expense");
const INCOME_CATS = CATEGORIES.filter((c) => c.type === "income");
const BUDGET_BY_CAT = new Map(BUDGETS.map((b) => [b.categoryId, b.id]));

db.exec("BEGIN TRANSACTION");

try {
  // Settings
  db.prepare(`
    INSERT INTO settings (id, billing_period_start_day, currency, firebase_sync, theme, created_at, updated_at, sync_updated_at, sync_status)
    VALUES ('default', 1, 'EGP', 0, 'dark', ?, ?, ?, 'synced')
  `).run("2025-01-01T00:00:00.000Z", NOW.toISOString(), NOW.getTime());

  // Wallets
  const insertWallet = db.prepare(`
    INSERT INTO wallets (id, name, type, icon, color, initial_balance, is_secret, archived, created_at, updated_at, sync_updated_at, deleted, sync_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'synced')
  `);
  for (const w of WALLETS) {
    insertWallet.run(
      w.id, w.name, w.type, w.icon, w.color, w.initial, w.secret, w.archived,
      "2025-01-01T00:00:00.000Z", NOW.getTime(), NOW.getTime()
    );
  }

  // Categories
  const insertCategory = db.prepare(`
    INSERT INTO categories (id, name, type, color, icon, entry_count, created_at, updated_at, sync_updated_at, deleted, sync_status)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 0, 'synced')
  `);
  for (const c of CATEGORIES) {
    insertCategory.run(
      c.id, c.name, c.type, c.color, c.icon,
      "2025-01-01T00:00:00.000Z", NOW.toISOString(), NOW.getTime()
    );
  }

  // Budgets
  const insertBudget = db.prepare(`
    INSERT INTO budgets (id, name, amount, current_balance, period_type, category_id, alerts_enabled, reset_day, created_at, updated_at, sync_updated_at, deleted, sync_status)
    VALUES (?, ?, ?, 0, 'monthly', ?, 1, ?, ?, ?, ?, 0, 'synced')
  `);
  for (const b of BUDGETS) {
    insertBudget.run(
      b.id, b.name, b.amount, b.categoryId, b.resetDay,
      "2025-01-01T00:00:00.000Z", NOW.toISOString(), NOW.getTime()
    );
  }

  // 10,000 Transactions across 24 months
  const insertTx = db.prepare(`
    INSERT INTO transactions (
      id, amount, type, category_id, budget_id, account_id, to_account_id,
      description, date, note, created_at, updated_at, sync_updated_at, deleted, sync_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced')
  `);

  const TOTAL = 10000;
  const activeWalletIds = ["default_cash", "default_cash", "default_cash", "default_bank", "wallet_instapay", "default_card", "default_wallet", "wallet_savings"];
  const countsByCat = new Map();

  for (let i = 0; i < TOTAL; i++) {
    // Spread across 24 months, with heavier density on recent days so SectionList heavy-day windowing is realistic
    let tsMs;
    if (i < 120) {
      // 120 transactions in the last 3 days (40/day)
      tsMs = NOW.getTime() - randInt(0, 3 * 24 * 60 * 60 * 1000);
    } else if (i < 600) {
      // 480 transactions in the current month
      tsMs = NOW.getTime() - randInt(0, 26 * 24 * 60 * 60 * 1000);
    } else {
      tsMs = START_MS + Math.floor(rng() * SPAN_MS);
    }
    const iso = new Date(tsMs).toISOString();

    const roll = rng();
    let type = "expense";
    let categoryId = null;
    let budgetId = null;
    let accountId = pick(activeWalletIds);
    let toAccountId = null;
    let amount = 50;
    let description = "";
    let note = rng() < 0.25 ? "ملاحظة تجريبية للبحث" : null;
    const deleted = rng() < 0.015 ? 1 : 0; // ~1.5% soft-deleted rows

    // Include ~3% secret wallet rows and ~2% archived wallet rows
    if (rng() < 0.03) {
      accountId = "default_secret";
    } else if (rng() < 0.02) {
      accountId = "wallet_archived";
    }

    if (roll < 0.08) {
      // Income
      type = "income";
      const cat = pick(INCOME_CATS);
      categoryId = cat.id;
      amount = cat.id === "cat_salary" ? randInt(18000, 32000) : randInt(300, 6500);
      description = pick(DESCRIPTIONS_BY_CAT[cat.id]);
      if (accountId === "default_card") accountId = "default_bank";
    } else if (roll < 0.13) {
      // Transfer (e.g. ATM withdrawal from bank -> cash)
      type = "transfer";
      accountId = "default_bank";
      toAccountId = "default_cash";
      amount = pick([200, 500, 1000, 1500, 2000]);
      description = "سحب كاش ATM";
    } else {
      // Expense
      type = "expense";
      // Weight top 4 cash categories heavier
      const cat = rng() < 0.55 ? pick(EXPENSE_CATS.slice(0, 4)) : pick(EXPENSE_CATS);
      categoryId = cat.id;
      budgetId = BUDGET_BY_CAT.get(cat.id) || null;
      const baseAmount =
        cat.id === "cat_rent" ? randInt(4000, 9000)
        : cat.id === "cat_coffee" ? pick([25, 35, 50, 65, 85, 110])
        : cat.id === "cat_transport" ? pick([15, 20, 35, 55, 80, 120, 250])
        : cat.id === "cat_food" ? pick([45, 75, 110, 160, 220, 350])
        : randInt(20, 1400);
      amount = Number((baseAmount + (rng() < 0.2 ? 0.5 : 0)).toFixed(2));
      description = pick(DESCRIPTIONS_BY_CAT[cat.id]);
    }

    const id = `tx_seed_${String(i + 1).padStart(5, "0")}`;
    insertTx.run(
      id, amount, type, categoryId, budgetId, accountId, toAccountId,
      description, iso, note, iso, iso, tsMs, deleted
    );

    if (categoryId && deleted === 0) {
      countsByCat.set(categoryId, (countsByCat.get(categoryId) || 0) + 1);
    }
  }

  const updateCatCount = db.prepare("UPDATE categories SET entry_count = ? WHERE id = ?");
  for (const [catId, count] of countsByCat.entries()) {
    updateCatCount.run(count, catId);
  }

  db.exec("COMMIT");
} catch (err) {
  db.exec("ROLLBACK");
  throw err;
} finally {
  // Checkpoint WAL so a single .db file can be pushed cleanly to Android via adb
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  db.exec("PRAGMA journal_mode = DELETE;");
  db.close();
}

const stat = fs.statSync(outputPath);
console.log(`Seeded 10,000 transactions into ${outputPath} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);

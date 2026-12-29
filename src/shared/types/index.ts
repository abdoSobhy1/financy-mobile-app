// Global TypeScript types for the Finance Management App

export type TransactionType = "income" | "expense" | "transfer";

export type DebtDirection = "i_owe" | "owed_to_me";

export type WalletType = "cash" | "bank" | "card" | "wallet";

export interface WalletAccount {
  id: string;
  name: string;
  type: WalletType;
  icon: string;
  color: string;
  initialBalance: number;
  isSecret?: boolean;
  archived?: boolean;
  createdAt: string;
  // Sync fields
  updatedAt?: number;
  deleted?: boolean;
  syncStatus?: "pending" | "synced" | "error";
}

export interface Transaction {
  id: string;
  amount: number;
  type: TransactionType;
  categoryId?: string;
  budgetId?: string;
  accountId?: string;
  toAccountId?: string; // destination account for transfers
  receiptUri?: string;
  description: string;
  date: string; // ISO date string
  note?: string;
  // Linking fields for debt payments
  linkedDebtPaymentId?: string; // ID of associated debt payment
  createdAt: string; // ISO date string
  duplicatedAt?: string; // ISO date string for duplicated transactions
  // Sync fields
  updatedAt: number; // Timestamp in ms for conflict resolution
  deleted?: boolean; // Soft delete flag
  syncStatus?: "pending" | "synced" | "error"; // Local sync status
}

export interface Category {
  id: string;
  name: string;
  type: "income" | "expense";
  color?: string;
  icon?: string;
  entryCount: number;
  createdAt: string;
  // Sync fields
  updatedAt: number; // Timestamp in ms for conflict resolution
  deleted?: boolean; // Soft delete flag
  syncStatus?: "pending" | "synced" | "error"; // Local sync status
}

export interface Budget {
  id: string;
  name: string;
  amount: number;
  currentBalance: number;
  categoryId?: string;
  period?: "weekly" | "monthly";
  resetDay: number; // Day of month (1-31)
  alertsEnabled?: boolean; // Overspending alerts toggle
  createdAt: string;
  updatedAt: string;
  // Sync fields
  syncUpdatedAt: number; // Timestamp in ms for conflict resolution
  deleted?: boolean; // Soft delete flag
  syncStatus?: "pending" | "synced" | "error"; // Local sync status
}

export interface Debt {
  id: string;
  name: string;
  type?: DebtDirection; // "i_owe" (borrowed) or "owed_to_me" (lent)
  totalAmount: number;
  currentBalance: number;
  interestRate?: number; // Annual percentage rate
  minimumPayment?: number;
  dueDate?: string; // ISO date string
  creditor?: string;
  description?: string;
  categoryId?: string;
  budgetId?: string;
  createdAt: string;
  updatedAt: string;
  // Sync fields
  syncUpdatedAt: number; // Timestamp in ms for conflict resolution
  deleted?: boolean; // Soft delete flag
  syncStatus?: "pending" | "synced" | "error"; // Local sync status
}

export interface DebtPayment {
  id: string;
  debtId: string;
  amount: number;
  date: string; // ISO date string - main date field
  paymentDate: string; // ISO date string - specific payment date (often same as date)
  principal: number; // Amount towards principal
  interest: number; // Amount towards interest
  note?: string;
  linkedTransactionId?: string; // ID of associated transaction
  createdAt: string;
  // Sync fields
  updatedAt: string | number; // Allow both string (ISO) and number (timestamp) for flexibility
  deleted?: boolean; // Soft delete flag
  syncStatus?: "pending" | "synced" | "error"; // Local sync status
}

export interface Settings {
  id: string;
  billingPeriodStartDay: number; // Day of month (1-31)
  currency: string;
  firebaseSync: boolean;
  theme: "dark" | "light";
  createdAt: string;
  updatedAt: string;
  // Sync fields
  syncUpdatedAt: number; // Timestamp in ms for conflict resolution
  deleted?: boolean; // Soft delete flag
  syncStatus?: "pending" | "synced" | "error"; // Local sync status
}

// Filter and UI types
export interface TransactionFilters {
  categoryId?: string;
  budgetId?: string;
  type?: TransactionType;
  dateRange?: {
    start: string;
    end: string;
  };
}

export interface BillingPeriod {
  start: Date;
  end: Date;
  current: boolean;
}

// Form data types
export interface DebtFormData {
  name: string;
  type?: DebtDirection;
  totalAmount: number;
  interestRate?: number;
  minimumPayment?: number;
  dueDate?: string;
  creditor?: string;
  description?: string;
  categoryId?: string;
  budgetId?: string;
}

export interface DebtPaymentFormData {
  amount: number;
  date: string; // Main date field
  paymentDate?: string; // Optional payment date (defaults to date if not provided)
  principal?: number;
  interest?: number;
  note?: string;
}

// Form types
export interface TransactionFormData {
  amount: string;
  type: TransactionType;
  categoryId: string;
  budgetId?: string;
  accountId?: string;
  toAccountId?: string;
  receiptUri?: string;
  description: string;
  date: Date;
  note?: string;
  /** Deterministic create key: retrying with the same key returns the
   * already-created transaction instead of duplicating it. */
  idempotencyKey?: string;
}

export interface ParsedTransaction {
  amount?: number;
  type?: TransactionType;
  description?: string;
  date?: Date;
  note?: string;
  categoryHint?: string; // fuzzy match to existing categories
  confidence: number; // 0–1
  rawText: string; // original voice/OCR/SMS text
  categoryId?: string;
  budgetId?: string;
  accountId?: string;
  toAccountId?: string; // destination wallet for proposed transfers (e.g. ATM -> Cash)
  sender?: string; // SMS sender ID or app notification sender label for sender->wallet/category learning
  entityName?: string; // AI-recognized merchant / service / institution / recipient
  serviceType?: string; // AI-recognized service category (e.g. Supermarket, Telecom, ATM)
  parsedByAI?: boolean;
  isAtmWithdrawal?: boolean;
  currency?: string;
  isForeignCurrency?: boolean;
  reference?: string;
  possibleDuplicate?: boolean;
  /** Legacy field: must always stay undefined — nothing auto-saves (owner hard rule). */
  autoSavedTransactionId?: string;
  proposalId?: string;
  /** Sandbox/test capture: must never teach rules or burn dedupe claims. */
  simulated?: boolean;
  quantity?: number;
  unitPrice?: number;
}

export interface BudgetFormData {
  name: string;
  amount: string;
  /** null explicitly clears the category link on update. */
  categoryId?: string | null;
  period?: "weekly" | "monthly";
  resetDay: number;
  alertsEnabled?: boolean;
  /** Deterministic create key: retrying with the same key returns the
   * already-created budget instead of duplicating it. */
  idempotencyKey?: string;
}

export interface CategoryFormData {
  name: string;
  type: "income" | "expense";
  color?: string;
  icon?: string;
}

// API response types
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

// Navigation types
export type RootStackParamList = {
  Main: undefined;
  Settings: undefined;
  AiChat: { initialPeriod?: "This Month" | "Last Month" | "3 Months"; initialPrompt?: string } | undefined;
  AddTransaction: { editTransaction?: Transaction };
  AddBudget: undefined;
};

export type RootTabParamList = {
  Transactions: undefined;
  Budgets: undefined;
  Debts: undefined;
  Analysis: undefined;
  Settings: undefined;
};

export type TransactionStackParamList = {
  TransactionList: undefined;
  AddTransaction: {
    editTransaction?: Transaction;
    prefilledData?: ParsedTransaction;
    categoryId?: string;
    initialWalletId?: string;
    focusAmount?: boolean;
    openCreateCategory?: boolean;
  };
  Dashboard: { openScanReceipt?: boolean } | undefined;
  VoiceInput: { existingTransactions?: ParsedTransaction[]; autoStart?: boolean } | undefined;
  VoiceVerify: {
    parsedTransactions: Array<Omit<ParsedTransaction, "date"> & { date?: Date | string }>;
    source?: "voice" | "ocr" | "pending";
    receiptSummary?: {
      merchant?: string;
      type?: "income" | "expense";
      totalAmount?: number;
      itemsSum?: number;
      discount?: number;
      date?: Date | string;
      unrecognizedLines?: string[];
    };
    rawText?: string;
    imageUri?: string;
    audioUri?: string;
    parsedByAI?: boolean;
  };
};

export type BudgetStackParamList = {
  BudgetList: undefined;
  BudgetDetails: { budgetId: string };
  BudgetForm: { budgetId?: string };
};

// Bill navigation stack removed

export type DebtStackParamList = {
  DebtsList: undefined;
  DebtForm: { debtId?: string };
  AddPayment: {
    debtId: string;
    debtName: string;
    currentBalance: number;
    minimumPayment?: number;
    interestRate?: number;
  };
  PaymentHistory: { debtId: string };
  DebtPayments: { debtId: string; debtName: string };
  EditPayment: { debtId: string; debtName: string; payment: any };
};

export type SettingsStackParamList = {
  SettingsList: undefined;
  CategoryManagement: undefined;
  WalletManagement: undefined;
  SmsSettings: undefined;
  LearnedRules: undefined;
  SmartNudges: undefined;
  ExportData: undefined;
  BillingPeriodSettings: undefined;
  Import: undefined;
};

export type AnalysisStackParamList = {
  AnalysisHome: undefined;
  CreateCustomChart: { chartId?: string; isEditing?: boolean } | undefined;
};

// Firebase and Auth types
export interface User {
  uid: string;
  email: string | null;
  displayName?: string | null;
  emailVerified: boolean;
  isGuest?: boolean;
}

export interface AuthState {
  user: User | null;
  loading: boolean;
  error: string | null;
  isAuthenticated: boolean;
}

export interface SyncState {
  isOnline: boolean;
  lastSync: number | null;
  pendingOperations: number;
  syncInProgress: boolean;
  error: string | null;
}

// Firestore document structure
export interface FirestoreDocument<T> {
  id: string;
  data: T;
  updatedAt: number;
  deleted?: boolean;
}

// Sync operation types
export type SyncOperation = "create" | "update" | "delete";

export interface PendingSyncOperation {
  id: string;
  collection: string;
  documentId: string;
  operation: SyncOperation;
  data?: any;
  timestamp: number;
  retryCount: number;
}

// Collection names for Firestore
export const COLLECTIONS = {
  TRANSACTIONS: "transactions",
  CATEGORIES: "categories",
  BUDGETS: "budgets",
  // BILLS removed
  DEBTS: "debts",
  DEBT_PAYMENTS: "debt_payments",
  SETTINGS: "settings",
  WALLETS: "wallets",
  SMS_SETTINGS: "sms_settings",
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

// Sync-enabled data types
export type SyncableEntity =
  | Transaction
  | Category
  | Budget
  | Debt
  | DebtPayment
  | Settings
  | WalletAccount;

// Generic sync document type
export interface SyncDocument {
  id: string;
  updatedAt: number;
  deleted?: boolean; // Sync fields
  syncStatus?: "pending" | "synced" | "error";
}

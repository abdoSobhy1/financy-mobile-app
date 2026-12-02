import { DatabaseManager } from "../../../infrastructure/database";
import { Transaction, TransactionFilters } from "../../../shared/types";
import {
  TransactionTable,
  transformTransaction,
  toTransactionTable,
} from "../../../infrastructure/database/models";
import { generateId } from "../../../shared/utils";
import { CategoryRepository } from "../../categories/repositories/categoriesRepository";
import { offlineFirstSync } from "../../../infrastructure/sync/OfflineFirstSync";
import { SyncService } from "../../../infrastructure/sync/syncService";
import {
  validateTransactionData,
  cleanTransactionData,
} from "../../../shared/utils/validation";

export class TransactionRepository {
  private db = DatabaseManager.getInstance();

  async createTransaction(
    transaction: Omit<Transaction, "id" | "createdAt">,
    options?: { skipSync?: boolean; useProvidedId?: string },
  ): Promise<Transaction> {
    validateTransactionData(transaction, true);
    const cleanedTransaction = cleanTransactionData(transaction);

    const database = await this.db.getHealthyDatabase();
    const id = options?.useProvidedId || generateId();
    const createdAt = new Date().toISOString();
    const tableData = toTransactionTable(cleanedTransaction);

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
        Date.now(),
      ],
    );

    // Debug: log budget assignment and transaction date to help diagnose period calculation issues
    if (tableData.budget_id) {
    }

    const newTransaction = {
      ...cleanedTransaction,
      id,
      createdAt,
      updatedAt: Date.now(),
    };

    if (!options?.skipSync) {
      await offlineFirstSync.logOperation(
        "transactions",
        id,
        "insert",
        newTransaction,
      );
    }
    return newTransaction;
  }

  // DEBUG helper: force push a single transaction to remote using SyncService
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
    // build a sync_log like operation and call SyncService to attempt immediate sync
    const op = {
      table_name: "transactions",
      record_id: id,
      operation: "insert",
      payload: JSON.stringify(row),
      created_at: Date.now(),
      log_id: `debug-push-${id}-${Date.now()}`,
    } as any;

    try {
      // Call syncLocalChanges with explicit params: collectionName, operation, documentId, data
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

  async getAllTransactions(
    filters?: TransactionFilters,
  ): Promise<Transaction[]> {
    try {
      const database = await this.db.getHealthyDatabase();
      let query = "SELECT * FROM transactions WHERE 1=1";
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

      query += " ORDER BY date DESC, created_at DESC";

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

    // If this transaction is linked to a debt payment, delete the debt payment and restore balance
    if (transaction.linkedDebtPaymentId) {
      const debtPayment = (await database.getFirstAsync(
        "SELECT * FROM debt_payments WHERE id = ?",
        [transaction.linkedDebtPaymentId],
      )) as any;

      if (debtPayment) {
        const restoredAmount = debtPayment.amount || debtPayment.principal || 0;
        // Restore debt balance clamped to total_amount
        await database.runAsync(
          "UPDATE debts SET current_balance = MIN(total_amount, ROUND(current_balance + ?, 2)), updated_at = ?, sync_updated_at = ? WHERE id = ?",
          [
            restoredAmount,
            new Date().toISOString(),
            Date.now(),
            debtPayment.debt_id,
          ],
        );

        // Delete the debt payment
        await database.runAsync("DELETE FROM debt_payments WHERE id = ?", [
          transaction.linkedDebtPaymentId,
        ]);
        if (!options?.skipSync) {
          await offlineFirstSync.logOperation(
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
            await offlineFirstSync.logOperation(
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

    if (!options?.skipSync) {
      await offlineFirstSync.logOperation("transactions", id, "delete", { id });
    }
  }

  // Helper function to get transactions linked to debt payments
  async getTransactionsByDebtPaymentId(
    debtPaymentId: string,
  ): Promise<Transaction[]> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();

    const results = (await database.getAllAsync(
      "SELECT * FROM transactions WHERE linked_debt_payment_id = ? ORDER BY date DESC",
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
        COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) as totalExpenses,
        COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) as totalIncome,
        COUNT(*) as totalTransactions
      FROM transactions
    `)) as {
      totalExpenses: number;
      totalIncome: number;
      totalTransactions: number;
    };

    return result;
  }

  async getLastTransaction(): Promise<Transaction | null> {
    await this.db.ensureInitialized();
    const database = this.db.getDatabase();
    const result = (await database.getFirstAsync(
      "SELECT * FROM transactions ORDER BY created_at DESC LIMIT 1",
    )) as TransactionTable | null;
    return result ? transformTransaction(result) : null;
  }
}

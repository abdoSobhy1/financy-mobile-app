import { useEffect } from "react";
import { useDispatch } from "react-redux";
import { AppDispatch } from "../../../app/store";
import { fetchBudgets } from "../../../features/budgets/store/budgetsSlice";
import { invalidateTransactions } from "../../../features/transactions/store/transactionsSlice";
import { fetchCategories } from "../../../features/categories/store/categoriesSlice";
import { fetchDebts } from "../../../features/debts/store/debtsSlice";
import { fetchSettings } from "../../../features/settings/store/settingsSlice";
import { syncService } from "../syncService";
import { CollectionName } from "../../../shared/types";

/**
 * Hook that listens for Firebase sync changes and refreshes Redux store accordingly
 */
export const useSyncDataRefresh = () => {
  const dispatch = useDispatch<AppDispatch>();

  useEffect(() => {
    const dirtyCollections = new Set<CollectionName>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushChanges = async () => {
      flushTimer = null;
      if (dirtyCollections.size === 0) return;
      const batch = Array.from(dirtyCollections);
      dirtyCollections.clear();

      let shouldInvalidateTransactions = false;
      const tasks: Promise<unknown>[] = [];

      for (const collectionName of batch) {
        switch (collectionName) {
          case "budgets":
            tasks.push(
              dispatch(fetchBudgets({ force: true }))
                .unwrap()
                .catch((error) =>
                  console.error("❌ Failed to refresh Redux store for budgets:", error),
                ),
            );
            shouldInvalidateTransactions = true;
            break;
          case "transactions":
            shouldInvalidateTransactions = true;
            break;
          case "categories":
            tasks.push(
              dispatch(fetchCategories({ force: true }))
                .unwrap()
                .catch((error) =>
                  console.error("❌ Failed to refresh Redux store for categories:", error),
                ),
            );
            break;
          case "debts":
          case "debt_payments":
            tasks.push(
              dispatch(fetchDebts())
                .unwrap()
                .catch((error) =>
                  console.error(`❌ Failed to refresh Redux store for ${collectionName}:`, error),
                ),
            );
            break;
          case "settings":
            tasks.push(
              dispatch(fetchSettings({ force: true }))
                .unwrap()
                .catch((error) =>
                  console.error("❌ Failed to refresh Redux store for settings:", error),
                ),
            );
            break;
          case "wallets": {
            const { walletService } = require("../../../features/wallets/services/walletService");
            tasks.push(
              walletService
                .refreshCache()
                .catch((error: unknown) =>
                  console.error("❌ Failed to refresh wallet cache:", error),
                ),
            );
            shouldInvalidateTransactions = true;
            break;
          }
          default:
            break;
        }
      }

      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
      if (shouldInvalidateTransactions) {
        dispatch(invalidateTransactions());
      }
    };

    const handleDataChange = (
      collectionName: CollectionName,
      _operation: "create" | "update" | "delete",
      _docId: string,
    ) => {
      // Coalesce burst snapshot/delta deliveries so 50 remote docs trigger
      // at most one Redux/SQLite refresh per collection instead of 50.
      dirtyCollections.add(collectionName);
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          void flushChanges();
        }, 250);
        (flushTimer as any)?.unref?.();
      }
    };

    // Register the callback with sync service
    const unsubscribe = syncService.onDataChange(handleDataChange);

    // Cleanup on unmount
    return () => {
      unsubscribe();
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      dirtyCollections.clear();
    };
  }, [dispatch]);
};

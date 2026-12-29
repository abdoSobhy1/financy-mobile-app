import { useState, useEffect, useCallback, useMemo, useRef } from "react";

import { useSelector, useDispatch } from "react-redux";
import { useNavigation, useRoute } from "@react-navigation/native";
import { RootState, AppDispatch } from "../../../app/store";
import { WalletAccount, WalletType } from "../../../shared/types";
import {
  isZeroMoney,
  parseMoneyInput,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import { walletService } from "../services/walletService";
import { invalidateTransactions } from "../../transactions/store/transactionsSlice";
import { db } from "../../../infrastructure/database/repositories";

import { useToast } from "../../../shared/ui";
import type { WalletEditorFormValues } from "../components/WalletEditorModal";

import { AlertService } from "../../../shared/services/AlertService";

/** Owns screen state and actions; rendering stays in WalletManagementScreen. */
export function useWalletManagementScreen() {

  const dispatch = useDispatch<AppDispatch>();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const [editorPreset, setEditorPreset] = useState<{
    initialType?: WalletType;
    initialName?: string;
  }>({});
  const { showSuccess, showError, showInfo } = useToast();

  const dataVersion = useSelector(
    (state: RootState) => state.transactions.dataVersion,
  );

  const [wallets, setWallets] = useState<WalletAccount[]>([]);
  const [walletBalances, setWalletBalances] = useState<Record<string, number>>({});
  const [activeType, setActiveType] = useState<"all" | WalletType | "secret" | "archived">("all");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

  // Move Modal state
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [walletToMove, setWalletToMove] = useState<WalletAccount | null>(null);
  const [destinationWalletId, setDestinationWalletId] = useState("");

  // Add / Edit Modal state
  const [showEditorModal, setShowEditorModal] = useState(false);
  const [editingWallet, setEditingWallet] = useState<WalletAccount | null>(null);

  // Transfer Modal state
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [fromWalletId, setFromWalletId] = useState("");
  const [toWalletId, setToWalletId] = useState("");

  const loadWallets = useCallback(async () => {
    try {
      const list = await walletService.getWallets({ includeArchived: true });
      const balances = await db.transactions.getWalletBalancesSql(list);

      setWallets(list);
      setWalletBalances(balances);
      const activeList = list.filter((w) => !w.archived);
      if (activeList.length >= 2) {
        setFromWalletId((prev) => prev || activeList[0].id);
        setToWalletId((prev) => prev || activeList[1].id);
      }
    } catch (e) {
      console.warn("Failed to load wallets:", e);
    }
  }, []);

  useEffect(() => {
    loadWallets();
  }, [loadWallets, dataVersion]);

  const totalNetWorth = useMemo(() => {
    return walletService.calculateTotalNetWorth(wallets, walletBalances);
  }, [wallets, walletBalances]);

  const filteredWallets = useMemo(() => {
    if (activeType === "archived") {
      return wallets.filter((w) => w.archived);
    }
    const nonArchived = wallets.filter((w) => !w.archived);
    if (activeType === "all") return nonArchived;
    if (activeType === "secret") {
      return nonArchived.filter((w) => walletService.isSecretWallet(w));
    }
    return nonArchived.filter((w) => w.type === activeType);
  }, [wallets, activeType]);

  const openAddModal = () => {
    setEditingWallet(null);
    setEditorPreset({});
    setShowEditorModal(true);
  };

  // Widget "Add Cash Wallet" deep link (financy://wallets?createCash=true):
  // open the editor preset to a Cash wallet, then clear the param so a
  // later visit does not reopen it.
  useEffect(() => {
    if (route.params?.createCash) {
      setEditingWallet(null);
      setEditorPreset({ initialType: "cash", initialName: "Cash" });
      setShowEditorModal(true);
      navigation.setParams?.({ createCash: undefined });
    }
  }, [route.params?.createCash, navigation]);

  const openEditModal = (wallet: WalletAccount) => {
    setEditingWallet(wallet);
    setShowEditorModal(true);
  };

  const isSavingWalletRef = useRef(false);

  const handleSaveWallet = async (values: WalletEditorFormValues) => {
    if (isSavingWalletRef.current) return;

    if (!values.name.trim()) {
      showError("Please enter an account name");
      return;
    }

    isSavingWalletRef.current = true;
    const initBal = parseMoneyInput(values.initialBalance);
    try {
      if (editingWallet) {
        const enteredBal = parseMoneyInput(values.initialBalance);
        const currentBal = walletBalances[editingWallet.id] || 0;
        const diff = subtractMoney(enteredBal, currentBal);

        if (!isZeroMoney(diff)) {
          const { db } = require("../../../infrastructure/database/repositories");
          await db.transactions.createTransaction({
            amount: Math.abs(diff),
            type: diff > 0 ? "income" : "expense",
            description: "Balance adjustment",
            accountId: editingWallet.id,
            date: new Date().toISOString(),
            updatedAt: Date.now(),
          });
          dispatch(invalidateTransactions());
        }

        await walletService.updateWallet(editingWallet.id, {
          name: values.name.trim(),
          type: values.type,
          icon: values.icon,
          color: values.color,
          isSecret: values.isSecret,
          initialBalance: editingWallet.initialBalance || 0,
        });
        dispatch(invalidateTransactions());
        const { scheduleWidgetSnapshotRefresh } = require("../services/widgetDataService");
        scheduleWidgetSnapshotRefresh();
        await loadWallets();
        setShowEditorModal(false);
        showSuccess(`Reconciled and updated "${values.name.trim()}"`);
      } else {
        await walletService.addWallet({
          name: values.name.trim(),
          type: values.type,
          icon: values.icon,
          color: values.color,
          initialBalance: initBal,
          isSecret: values.isSecret,
        });
        dispatch(invalidateTransactions());
        const { scheduleWidgetSnapshotRefresh } = require("../services/widgetDataService");
        scheduleWidgetSnapshotRefresh();
        await loadWallets();
        setShowEditorModal(false);
        showSuccess(`Created "${values.name.trim()}"`);
      }
    } catch (err) {
      console.error("[WalletManagementScreen] Failed to save account:", err);
      showError("Failed to save account");
    } finally {
      isSavingWalletRef.current = false;
    }
  };

  const handleDeleteWallet = async (wallet: WalletAccount) => {
    const activeWallets = wallets.filter((w) => !w.archived);
    if (activeWallets.length <= 1 && !wallet.archived) {
      showError("You must keep at least one active account");
      return;
    }

    const txCount = await walletService.countTransactionsForWallet(wallet.id);

    if (txCount === 0) {
      AlertService.alert(
        `Delete "${wallet.name}"?`,
        "This account has no transactions. Would you like to permanently delete it or archive it?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Archive",
            onPress: async () => {
              await walletService.archiveWallet(wallet.id);
              dispatch(invalidateTransactions());
              const { scheduleWidgetSnapshotRefresh } = require("../services/widgetDataService");
              scheduleWidgetSnapshotRefresh();
              await loadWallets();
              showSuccess(`Archived "${wallet.name}"`);
            },
          },
          {
            text: "Delete",
            style: "destructive",
            onPress: async () => {
              const { db } = require("../../../infrastructure/database/repositories");
              await db.wallets.hardDeleteWallet(wallet.id);
              dispatch(invalidateTransactions());
              const { scheduleWidgetSnapshotRefresh } = require("../services/widgetDataService");
              scheduleWidgetSnapshotRefresh();
              await loadWallets();
              showSuccess(`Permanently deleted "${wallet.name}"`);
            },
          },
        ],
      );
    } else {
      AlertService.alert(
        `"${wallet.name}" has ${txCount} transaction${txCount > 1 ? "s" : ""}`,
        "You can archive it (keeps history and balance math) or move all its transactions to another wallet and delete it.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Archive",
            onPress: async () => {
              await walletService.archiveWallet(wallet.id);
              dispatch(invalidateTransactions());
              const { scheduleWidgetSnapshotRefresh } = require("../services/widgetDataService");
              scheduleWidgetSnapshotRefresh();
              await loadWallets();
              showSuccess(`Archived "${wallet.name}"`);
            },
          },
          {
            text: "Move & Delete",
            style: "destructive",
            onPress: () => {
              // B2: secret transactions must stay secret — a secret wallet's
              // history may only move into another secret wallet, never a
              // public one (that would leak it into public aggregates).
              const sourceIsSecret = walletService.isSecretWallet(wallet);
              const otherWallets = wallets.filter(
                (w) =>
                  w.id !== wallet.id &&
                  !w.archived &&
                  (!sourceIsSecret || walletService.isSecretWallet(w)),
              );
              if (otherWallets.length === 0) {
                showError(
                  sourceIsSecret
                    ? "Secret wallet transactions can only move to another secret wallet. Create one first, or archive this wallet instead."
                    : "No other active account available to receive transactions.",
                );
                return;
              }
              setWalletToMove(wallet);
              setDestinationWalletId(otherWallets[0].id);
              setShowMoveModal(true);
            },
          },
        ],
      );
    }
  };

  const handleOpenTransfer = (initialFrom?: string) => {
    const visibleWallets = walletService.getVisibleWallets(wallets);
    if (visibleWallets.length < 2) {
      showInfo("Please create another account first to make transfers.");
      return;
    }
    if (initialFrom) setFromWalletId(initialFrom);
    setShowTransferModal(true);
  };
  const handleUnarchiveWallet = async (wallet: WalletAccount) => {
    await walletService.unarchiveWallet(wallet.id);
    dispatch(invalidateTransactions());
    const { scheduleWidgetSnapshotRefresh } = require("../services/widgetDataService");
    scheduleWidgetSnapshotRefresh();
    await loadWallets();
    showSuccess(`Unarchived "${wallet.name}"`);
  };

  const handleMoveAndDeleteWallet = async () => {
    if (!walletToMove || !destinationWalletId) return;
    const destination = wallets.find((w) => w.id === destinationWalletId);
    if (
      walletService.isSecretWallet(walletToMove) &&
      (!destination || !walletService.isSecretWallet(destination))
    ) {
      showError(
        "Secret wallet transactions can only move to another secret wallet.",
      );
      return;
    }
    try {
      await walletService.reassignTransactions(
        walletToMove.id,
        destinationWalletId,
      );
      const { db } = require("../../../infrastructure/database/repositories");
      await db.wallets.hardDeleteWallet(walletToMove.id);
      dispatch(invalidateTransactions());
      await loadWallets();
      setShowMoveModal(false);
      showSuccess(
        `Moved transactions and deleted "${walletToMove.name}"`,
      );
    } catch {
      showError("Failed to move transactions and delete wallet");
    }
  };

  return {
    handleUnarchiveWallet,
    handleMoveAndDeleteWallet,
    wallets,
    walletBalances,
    activeType,
    setActiveType,
    viewMode,
    setViewMode,
    showMoveModal,
    setShowMoveModal,
    walletToMove,
    destinationWalletId,
    setDestinationWalletId,
    showEditorModal,
    setShowEditorModal,
    editorPreset,
    editingWallet,
    showTransferModal,
    setShowTransferModal,
    fromWalletId,
    toWalletId,
    loadWallets,
    totalNetWorth,
    filteredWallets,
    openAddModal,
    openEditModal,
    handleSaveWallet,
    handleDeleteWallet,
    handleOpenTransfer
  };
}

export type WalletManagementScreenController = ReturnType<typeof useWalletManagementScreen>;

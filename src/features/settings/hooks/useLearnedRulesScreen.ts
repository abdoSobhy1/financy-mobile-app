import { useCallback, useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { RootState } from "../../../app/store";
import {
  deleteMerchantRule,
  deleteSenderRule,
  formatBackfillSummary,
  getAllMerchantRules,
  getAllSenderRules,
  learnFromUserCorrection,
  MerchantRule,
  runHistoryLearningBackfill,
  SenderRule,
  updateMerchantRule,
  upsertSenderRule,
} from "../../transactions/services/learningRulesService";
import { walletService } from "../../wallets/services/walletService";
import { WalletAccount } from "../../../shared/types";
import { useToast } from "../../../shared/ui";

/** Controller hook for LearnedRulesScreen — owns all DB/service side effects. */
export function useLearnedRulesScreen() {
  const { showSuccess, showError } = useToast();
  const categoriesMap = useSelector((state: RootState) => state.categories.items);
  const [merchantRules, setMerchantRules] = useState<MerchantRule[]>([]);
  const [senderRules, setSenderRules] = useState<SenderRule[]>([]);
  const [wallets, setWallets] = useState<WalletAccount[]>([]);

  // Merchant rule form (supports add + real edit + wallet selector)
  const [editingMerchantRuleId, setEditingMerchantRuleId] = useState<string | null>(null);
  const [keywordInput, setKeywordInput] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("");
  const [selectedWalletId, setSelectedWalletId] = useState<string>("");

  // Sender rule form (supports add + real edit)
  const [editingSenderRuleId, setEditingSenderRuleId] = useState<string | null>(null);
  const [senderInput, setSenderInput] = useState("");
  const [senderWalletId, setSenderWalletId] = useState<string>("");
  const [senderCategoryId, setSenderCategoryId] = useState<string>("");

  const [loading, setLoading] = useState(true);
  const [backfillRunning, setBackfillRunning] = useState(false);
  const [backfillSummary, setBackfillSummary] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    try {
      setLoading(true);
      const [mRules, sRules, allWallets] = await Promise.all([
        getAllMerchantRules(),
        getAllSenderRules(),
        walletService.getWallets(),
      ]);
      setMerchantRules(mRules);
      setSenderRules(sRules);
      setWallets(allWallets.filter((w) => !w.deleted && !w.archived && !w.isSecret));
    } catch {
      showError("Could not load learned rules");
    } finally {
      setLoading(false);
    }
  }, [showError]);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const resetMerchantForm = useCallback(() => {
    setEditingMerchantRuleId(null);
    setKeywordInput("");
    setSelectedCategoryId("");
    setSelectedWalletId("");
  }, []);

  const handleStartEditMerchantRule = useCallback((rule: MerchantRule) => {
    setEditingMerchantRuleId(rule.id);
    setKeywordInput(rule.displayKeyword);
    setSelectedCategoryId(rule.categoryId || "");
    setSelectedWalletId(rule.walletId || "");
  }, []);

  const handleSaveMerchantRule = useCallback(async () => {
    const trimmed = keywordInput.trim();
    if (trimmed.length < 2 || !selectedCategoryId) {
      showError("Enter a merchant keyword and select a category");
      return;
    }
    try {
      if (editingMerchantRuleId) {
        await updateMerchantRule(editingMerchantRuleId, {
          displayKeyword: trimmed,
          categoryId: selectedCategoryId,
          walletId: selectedWalletId || null,
        });
        showSuccess("Rule updated");
      } else {
        await learnFromUserCorrection({
          merchant: trimmed,
          categoryId: selectedCategoryId,
          walletId: selectedWalletId || null,
          source: "manual",
        });
        showSuccess("Rule saved");
      }
      resetMerchantForm();
      await loadRules();
    } catch {
      showError("Could not save rule");
    }
  }, [
    editingMerchantRuleId,
    keywordInput,
    selectedCategoryId,
    selectedWalletId,
    resetMerchantForm,
    loadRules,
    showError,
    showSuccess,
  ]);

  const resetSenderForm = useCallback(() => {
    setEditingSenderRuleId(null);
    setSenderInput("");
    setSenderWalletId("");
    setSenderCategoryId("");
  }, []);

  const handleStartEditSenderRule = useCallback((rule: SenderRule) => {
    setEditingSenderRuleId(rule.id);
    setSenderInput(rule.normalizedSender);
    setSenderWalletId(rule.walletId || "");
    setSenderCategoryId(rule.defaultCategoryId || "");
  }, []);

  const handleSaveSenderRule = useCallback(async () => {
    const trimmed = senderInput.trim();
    if (trimmed.length < 2 || (!senderWalletId && !senderCategoryId)) {
      showError("Enter a bank/app sender and choose a wallet or default category");
      return;
    }
    try {
      await upsertSenderRule({
        id: editingSenderRuleId || undefined,
        sender: trimmed,
        walletId: senderWalletId || null,
        defaultCategoryId: senderCategoryId || null,
      });
      showSuccess(editingSenderRuleId ? "Sender rule updated" : "Sender rule saved");
      resetSenderForm();
      await loadRules();
    } catch {
      showError("Could not save sender rule");
    }
  }, [
    editingSenderRuleId,
    senderInput,
    senderWalletId,
    senderCategoryId,
    resetSenderForm,
    loadRules,
    showError,
    showSuccess,
  ]);

  const handleDeleteMerchantRule = useCallback(
    async (id: string) => {
      try {
        await deleteMerchantRule(id);
        setMerchantRules((prev) => prev.filter((r) => r.id !== id));
        if (editingMerchantRuleId === id) resetMerchantForm();
        showSuccess("Rule deleted");
      } catch {
        showError("Could not delete rule");
      }
    },
    [editingMerchantRuleId, resetMerchantForm, showError, showSuccess],
  );

  const handleDeleteSenderRule = useCallback(
    async (id: string) => {
      try {
        await deleteSenderRule(id);
        setSenderRules((prev) => prev.filter((r) => r.id !== id));
        if (editingSenderRuleId === id) resetSenderForm();
        showSuccess("Sender rule deleted");
      } catch {
        showError("Could not delete sender rule");
      }
    },
    [editingSenderRuleId, resetSenderForm, showError, showSuccess],
  );

  const handleRunHistoryBackfill = useCallback(async () => {
    if (backfillRunning) return;
    try {
      setBackfillRunning(true);
      const summary = await runHistoryLearningBackfill({ force: true });
      const text = formatBackfillSummary(summary);
      setBackfillSummary(text);
      await loadRules();
      showSuccess("History learning complete");
    } catch {
      showError("Could not learn from transaction history");
    } finally {
      setBackfillRunning(false);
    }
  }, [backfillRunning, loadRules, showError, showSuccess]);

  const expenseCategories = Object.values(categoriesMap).filter(
    (c) => c && !c.deleted && c.type === "expense",
  );

  return {
    merchantRules,
    senderRules,
    wallets,
    categoriesMap,
    expenseCategories,
    editingMerchantRuleId,
    keywordInput,
    setKeywordInput,
    selectedCategoryId,
    setSelectedCategoryId,
    selectedWalletId,
    setSelectedWalletId,
    resetMerchantForm,
    handleStartEditMerchantRule,
    handleAddRule: handleSaveMerchantRule,
    handleSaveMerchantRule,
    handleDeleteMerchantRule,
    editingSenderRuleId,
    senderInput,
    setSenderInput,
    senderWalletId,
    setSenderWalletId,
    senderCategoryId,
    setSenderCategoryId,
    resetSenderForm,
    handleStartEditSenderRule,
    handleSaveSenderRule,
    handleDeleteSenderRule,
    backfillRunning,
    backfillSummary,
    handleRunHistoryBackfill,
    loading,
  };
}

import { useCallback, useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { RootState } from "../../../app/store";
import {
  deleteMerchantRule,
  deleteSenderRule,
  getAllMerchantRules,
  getAllSenderRules,
  learnFromUserCorrection,
  MerchantRule,
  SenderRule,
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
  const [keywordInput, setKeywordInput] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("");
  const [loading, setLoading] = useState(true);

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

  const handleAddRule = useCallback(async () => {
    const trimmed = keywordInput.trim();
    if (trimmed.length < 2 || !selectedCategoryId) {
      showError("Enter a merchant keyword and select a category");
      return;
    }
    try {
      await learnFromUserCorrection({
        merchant: trimmed,
        categoryId: selectedCategoryId,
        source: "manual",
      });
      setKeywordInput("");
      await loadRules();
      showSuccess("Rule saved");
    } catch {
      showError("Could not save rule");
    }
  }, [keywordInput, selectedCategoryId, loadRules, showError, showSuccess]);

  const handleDeleteMerchantRule = useCallback(
    async (id: string) => {
      try {
        await deleteMerchantRule(id);
        setMerchantRules((prev) => prev.filter((r) => r.id !== id));
        showSuccess("Rule deleted");
      } catch {
        showError("Could not delete rule");
      }
    },
    [showError, showSuccess],
  );

  const handleDeleteSenderRule = useCallback(
    async (id: string) => {
      try {
        await deleteSenderRule(id);
        setSenderRules((prev) => prev.filter((r) => r.id !== id));
        showSuccess("Sender rule deleted");
      } catch {
        showError("Could not delete sender rule");
      }
    },
    [showError, showSuccess],
  );

  const expenseCategories = Object.values(categoriesMap).filter(
    (c) => c && !c.deleted && c.type === "expense",
  );

  return {
    merchantRules,
    senderRules,
    wallets,
    categoriesMap,
    expenseCategories,
    keywordInput,
    setKeywordInput,
    selectedCategoryId,
    setSelectedCategoryId,
    loading,
    handleAddRule,
    handleDeleteMerchantRule,
    handleDeleteSenderRule,
  };
}

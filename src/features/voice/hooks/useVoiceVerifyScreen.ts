import { useMemo, useRef, useState, useEffect } from "react";

import { useNavigation, useRoute, RouteProp } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { TransactionStackParamList, ParsedTransaction } from "../../../shared/types";

import {
  formatCurrency,
  formatMoneyInput,
  parseMoneyInput,
  parseTransactionDate,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";
import {
  learnFromUserCorrection,
  recordCapturePattern,
  recordConfirmedDedupe,
  resolvePendingProposal,
  resolveWithLearnedRules,
} from "../../transactions/services/learningRulesService";
import {
  buildPendingConfirmPayload,
  type PendingConfirmPayload,
} from "../../transactions/services/pendingCaptureService";
import { findMatchingBudgetForCategory } from "../../budgets/utils/budgetMatching";
import { walletService } from "../../wallets/services/walletService";
import type { WalletAccount } from "../../../shared/types";
import { useToast } from "../../../shared/ui";
import { useSelector, useDispatch } from "react-redux";
import { RootState, AppDispatch } from "../../../app/store";
import { addTransaction, deleteTransaction } from "../../transactions/store/transactionsSlice";
import { addCategory, fetchCategories } from "../../categories/store/categoriesSlice";
import { AIService } from "../../../infrastructure/ai/aiService";
import { getAIConfig } from "../../../infrastructure/ai/aiConfigService";
import { consumeOcrQuota, getOcrQuotaStatus } from "../../receipts/services/ocrRateLimitService";
import { detectCategory } from "../services/voiceParser";

type NavigationProp = StackNavigationProp<TransactionStackParamList>;

type VoiceVerifyRouteProp = RouteProp<TransactionStackParamList, "VoiceVerify">;

function restoreTransactionDates(
  transactions: RouteProp<TransactionStackParamList, "VoiceVerify">["params"]["parsedTransactions"],
): ParsedTransaction[] {
  return transactions.map((transaction) => ({
    ...transaction,
    date: transaction.date ? parseTransactionDate(transaction.date) : undefined,
  }));
}

/** Owns screen state and actions; rendering stays in VoiceVerifyScreen. */
export function useVoiceVerifyScreen() {
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<VoiceVerifyRouteProp>();
  const dispatch = useDispatch<AppDispatch>();
  const { showSuccess, showError } = useToast();

  const source = route.params?.source || "voice";
  const [summary, setSummary] = useState(() => ({
    ...route.params?.receiptSummary,
    date: route.params?.receiptSummary?.date
      ? parseTransactionDate(route.params.receiptSummary.date)
      : undefined,
  }));
  const [rawText, setRawText] = useState(route.params?.rawText || "");
  const imageUri = route.params?.imageUri;
  const audioUri = route.params?.audioUri;
  const [isAiParsed, setIsAiParsed] = useState<boolean>(Boolean(route.params?.parsedByAI));

  const [parsedTransactions, setParsedTransactions] = useState<ParsedTransaction[]>(
    restoreTransactionDates(route.params.parsedTransactions || [])
  );

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getVisibleWallets(walletService.getCachedWallets()),
  );

  useEffect(() => {
    dispatch(fetchCategories());
    walletService
      .getWallets()
      .then((all) => setWallets(walletService.getVisibleWallets(all)))
      .catch(() => {});
  }, [dispatch]);

  // Consult learned rules once on mount so a known merchant/sender
  // prefills its taught category/wallet instead of the parse guess.
  const rulesAppliedRef = useRef(false);
  useEffect(() => {
    if (rulesAppliedRef.current) return;
    rulesAppliedRef.current = true;
    let active = true;
    (async () => {
      const initial = restoreTransactionDates(route.params.parsedTransactions || []);
      const withRules = await Promise.all(
        initial.map(async (tx) => {
          try {
            const decision = await resolveWithLearnedRules({
              description: tx.entityName || tx.description,
              sender: tx.sender,
              isForeignCurrency: tx.isForeignCurrency,
              parsedCategoryId: tx.categoryId,
              parsedWalletId: tx.accountId,
              fromAiOnly: Boolean(tx.parsedByAI),
              type: tx.type,
              toAccountId: tx.toAccountId,
            });
            if (decision.tier === "low") return tx;
            return {
              ...tx,
              categoryId: decision.categoryId || tx.categoryId,
              accountId: decision.walletId || tx.accountId,
            };
          } catch {
            return tx;
          }
        }),
      );
      if (active) setParsedTransactions(withRules);
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync state when navigating back with updated list
  useEffect(() => {
    if (route.params?.parsedTransactions) {
      setParsedTransactions(restoreTransactionDates(route.params.parsedTransactions));
    }
  }, [route.params?.parsedTransactions]);

  useEffect(() => {
    if (route.params?.rawText !== undefined) {
      setRawText(route.params.rawText);
    }
  }, [route.params?.rawText]);

  useEffect(() => {
    if (route.params?.parsedByAI !== undefined) {
      setIsAiParsed(Boolean(route.params.parsedByAI));
    }
  }, [route.params?.parsedByAI]);

  useEffect(() => {
    if (route.params?.receiptSummary) {
      setSummary({
        ...route.params.receiptSummary,
        date: route.params.receiptSummary.date
          ? parseTransactionDate(route.params.receiptSummary.date)
          : undefined,
      });
    }
  }, [route.params?.receiptSummary]);

  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [itemErrors, setItemErrors] = useState<Record<number, string>>({});
  const [editData, setEditData] = useState<{
    amount: string;
    description: string;
    categoryId: string;
    type: "income" | "expense" | "transfer";
    budgetId?: string;
    accountId?: string;
    toAccountId?: string;
  }>({
    amount: "",
    description: "",
    categoryId: "",
    type: "expense",
    budgetId: undefined,
    accountId: undefined,
    toAccountId: undefined,
  });

  const [showCreateCategoryModal, setShowCreateCategoryModal] = useState(false);
  const [isEnhancingAI, setIsEnhancingAI] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // Synchronous guard: isSaving state flips too late to stop a double-tap
  // confirm from entering twice (voice now always confirms here).
  const savingRef = useRef(false);

  const { items: categoriesMap, ids: categoryIds } = useSelector(
    (state: RootState) => state.categories
  );
  const { items: budgetsMap, ids: budgetIds } = useSelector(
    (state: RootState) => state.budgets
  );
  const budgets = useMemo(() => Object.values(budgetsMap), [budgetsMap]);
  const transactionsMap = useSelector((state: RootState) => state.transactions.items);
  const transactions = useMemo(() => Object.values(transactionsMap), [transactionsMap]);

  const resolveDescription = (description?: string, categoryId?: string) => {
    const trimmed = (description || "").trim();
    if (trimmed) return trimmed;
    return (categoryId ? categoriesMap[categoryId]?.name : "") || "";
  };

  const resolveValidCategoryId = (
    preferredCategoryId: string | undefined,
    txType: "income" | "expense",
  ): string | undefined => {
    if (preferredCategoryId) {
      const existing = categoriesMap[preferredCategoryId];
      if (existing && !existing.deleted) {
        return existing.id;
      }
    }
    const activeCategories = Object.values(categoriesMap).filter((c) => c && !c.deleted);
    const typedPool = activeCategories.filter((c) => c.type === txType);
    const pool = typedPool.length > 0 ? typedPool : activeCategories;
    if (pool.length === 0) return undefined;
    const otherCat = pool.find((c) =>
      /^(?:other|others|general|misc|miscellaneous|اخرى|أخرى|اخري|أخري|عام|متنوع|متفرقات)$/i.test(
        (c.name || "").trim(),
      ),
    );
    return (otherCat || pool[0]).id;
  };

  const resolveValidBudgetId = (
    preferredBudgetId: string | undefined,
    txType: "income" | "expense",
  ): string | undefined => {
    if (txType !== "expense" || !preferredBudgetId) return undefined;
    const existing = budgetsMap[preferredBudgetId];
    return existing && !existing.deleted ? existing.id : undefined;
  };

  const itemsSum = useMemo(
    () => sumMoney(parsedTransactions, (t) => t.amount || 0),
    [parsedTransactions]
  );

  const discount = summary?.discount || 0;

  const totalAmount = useMemo(() => {
    if (discount > 0) {
      return Math.max(0, subtractMoney(itemsSum, discount));
    }
    return itemsSum;
  }, [itemsSum, discount]);

  const handleQuickCreateCategory = async (data: {
    name: string;
    type: "income" | "expense";
    color?: string;
    icon?: string;
  }) => {
    try {
      const created = await dispatch(
        addCategory({
          name: data.name,
          type: data.type || "expense",
          color: data.color || "#14B8A6",
          icon: data.icon || "pricetag",
        })
      ).unwrap();
      setEditData((prev) => ({ ...prev, categoryId: created.id }));
      setShowCreateCategoryModal(false);
      showSuccess(`Created "${created.name}"`);
    } catch {
      showError("Could not create category");
    }
  };

  // ── Confirm all individual transactions ──────────────────────────────
  const handleConfirmAll = async () => {
    if (savingRef.current || isSaving || parsedTransactions.length === 0) return;
    savingRef.current = true;
    try {
      await confirmAllInner();
    } finally {
      savingRef.current = false;
    }
  };

  const confirmAllInner = async () => {

    const knownWallets =
      wallets.length > 0
        ? wallets
        : await walletService.getWallets().catch(() => []);
    const validWalletIds = new Set(
      knownWallets
        .filter((w) => w && !w.deleted && !w.archived)
        .map((w) => w.id),
    );

    const validItems: Array<{ index: number; payload: PendingConfirmPayload }> = [];
    const validationErrors: Record<number, string> = {};
    const now = new Date();

    for (let i = 0; i < parsedTransactions.length; i += 1) {
      const t = parsedTransactions[i];
      if (!Number.isFinite(Number(t.amount)) || Number(t.amount) <= 0) {
        validationErrors[i] = "Please enter a valid amount greater than 0 before saving.";
        continue;
      }

      const isTransfer = t.type === "transfer";
      const nonTransferType: "income" | "expense" =
        t.type === "income" ? "income" : "expense";
      const resolvedCategoryId = isTransfer
        ? undefined
        : resolveValidCategoryId(t.categoryId, nonTransferType);
      const resolvedDesc = resolveDescription(t.description, resolvedCategoryId);
      const safeDate = parseTransactionDate(
        source === "ocr" ? now : (t.date || summary?.date || now),
        undefined,
        now,
      );
      const autoBudget =
        !isTransfer && nonTransferType === "expense" && !t.budgetId && resolvedCategoryId
          ? findMatchingBudgetForCategory(
              budgets.filter((b) => b && !b.deleted),
              resolvedCategoryId,
            )?.id
          : undefined;
      const built = buildPendingConfirmPayload({
        entry: t,
        resolvedCategoryId,
        resolvedBudgetId: isTransfer
          ? undefined
          : resolveValidBudgetId(t.budgetId || autoBudget, nonTransferType),
        resolvedDescription: resolvedDesc,
        safeDate,
        fallbackNote: summary?.merchant ? `From: ${summary.merchant}` : "",
        formatAmount: formatMoneyInput,
        validWalletIds: validWalletIds.size > 0 ? validWalletIds : undefined,
      });
      if (!built.ok) {
        validationErrors[i] = built.error;
        continue;
      }
      validItems.push({ index: i, payload: built.payload });
    }

    if (validItems.length === 0) {
      setItemErrors(validationErrors);
      const firstInvalidIdx = Number(Object.keys(validationErrors)[0] ?? 0);
      showError(
        validationErrors[firstInvalidIdx] ||
          "Please fix the highlighted items before saving.",
      );
      handleEdit(firstInvalidIdx);
      return;
    }

    setIsSaving(true);
    let savedCount = 0;
    const savedIds: string[] = [];
    const savedIndices = new Set<number>();
    try {
      for (const item of validItems) {
        const { payload } = item;
        const {
          merchant,
          sender,
          accountId,
          toAccountId,
          proposalId,
          reference,
          ...txPayload
        } = payload;
        try {
          const createdTx: any = await dispatch(
            addTransaction({
              ...txPayload,
              categoryId: txPayload.categoryId || "",
              ...(accountId ? { accountId } : {}),
              ...(toAccountId ? { toAccountId } : {}),
              ...(proposalId ? { idempotencyKey: `pending_${proposalId}` } : {}),
            } as any),
          ).unwrap();
          savedIndices.add(item.index);
          savedCount += 1;
          if (createdTx?.id) savedIds.push(createdTx.id);
          if (proposalId) {
            await resolvePendingProposal(proposalId, "approved").catch(() => {});
            const amtNum = parseMoneyInput(payload.amount);
            await recordConfirmedDedupe({
              source: source === "pending" ? "pending" : source,
              sender,
              reference,
              amount: amtNum,
              type: payload.type,
              merchant: merchant || payload.description,
              timestampMs: payload.date.getTime(),
              transactionId: createdTx?.id || "",
              proposalId,
            }).catch(() => {});
          }
          if (payload.type === "transfer") {
            if (sender && accountId) {
              learnFromUserCorrection({
                sender,
                walletId: accountId,
                source: "learned",
              }).catch(() => {});
            }
          } else if (payload.categoryId) {
            learnFromUserCorrection({
              merchant: merchant || payload.description,
              sender,
              categoryId: payload.categoryId,
              walletId: accountId,
              categoryName: categoriesMap[payload.categoryId]?.name,
              source: "learned",
            }).catch(() => {});
            const amt = parseMoneyInput(payload.amount);
            if (payload.type === "expense" && amt > 0) {
              recordCapturePattern({
                categoryId: payload.categoryId,
                amount: amt,
                date: payload.date,
              }).catch(() => {});
            }
          }
        } catch (itemErr: any) {
          validationErrors[item.index] =
            itemErr?.message || "Failed to save transaction.";
        }
      }

      const remaining: ParsedTransaction[] = [];
      const remappedErrors: Record<number, string> = {};
      for (let i = 0; i < parsedTransactions.length; i += 1) {
        if (!savedIndices.has(i)) {
          const nextIdx = remaining.length;
          remaining.push(parsedTransactions[i]);
          if (validationErrors[i]) {
            remappedErrors[nextIdx] = validationErrors[i];
          }
        }
      }

      // Undo stays available at the confirm surface (the only save point).
      const undoSaved = () => {
        savedIds.forEach((id) => {
          dispatch(deleteTransaction(id));
        });
      };
      if (remaining.length === 0) {
        setItemErrors({});
        showSuccess(
          `Saved ${savedCount} transaction${savedCount !== 1 ? "s" : ""}`,
          6000,
          undefined,
          undefined,
          savedIds.length > 0 ? { label: "Undo", onPress: undoSaved } : undefined,
        );
        if (source === "pending") {
          navigation.goBack();
        } else {
          navigation.replace("TransactionList");
        }
      } else {
        setParsedTransactions(remaining);
        setItemErrors(remappedErrors);
        if (savedCount > 0) {
          showSuccess(
            `Saved ${savedCount} transaction${savedCount !== 1 ? "s" : ""}`,
            6000,
            undefined,
            undefined,
            savedIds.length > 0 ? { label: "Undo", onPress: undoSaved } : undefined,
          );
        }
        const firstErr = Object.values(remappedErrors)[0];
        showError(
          firstErr
            ? `Skipped ${remaining.length} item${remaining.length !== 1 ? "s" : ""}: ${firstErr}`
            : `Skipped ${remaining.length} item${remaining.length !== 1 ? "s" : ""} that need attention.`,
        );
      }
    } finally {
      setIsSaving(false);
    }
  };

  // ── Save as 1 combined transaction ──────────────────────────────────
  const handleSaveAsSingle = async () => {
    if (savingRef.current || isSaving || parsedTransactions.length === 0) return;
    savingRef.current = true;
    try {
      await saveAsSingleInner();
    } finally {
      savingRef.current = false;
    }
  };

  const saveAsSingleInner = async () => {

    const singleAmount = totalAmount;
    if (!Number.isFinite(singleAmount) || singleAmount <= 0) {
      showError("Please enter a valid amount greater than 0 before saving.");
      return;
    }

    const txType: "income" | "expense" =
      (summary?.type || parsedTransactions[0]?.type) === "income" ? "income" : "expense";
    const firstCatId = resolveValidCategoryId(
      parsedTransactions.find((t) => t.categoryId)?.categoryId,
      txType,
    );
    if (!firstCatId) {
      showError("Please select or create a category before saving.");
      handleEdit(0);
      return;
    }

    setIsSaving(true);
    try {
      const now = new Date();
      const merchant =
        summary?.merchant?.trim() ||
        resolveDescription(parsedTransactions[0]?.description, firstCatId) ||
        "Receipt Total";
      const itemsListNote = parsedTransactions
        .map((t) => {
          const itemLabel = resolveDescription(t.description, t.categoryId) || "Item";
          return `• ${itemLabel}: ${formatCurrency(t.amount || 0)}`;
        })
        .join("\n");

      const singleDate = parseTransactionDate(
        source === "ocr" ? now : (summary?.date || parsedTransactions[0]?.date || now),
        undefined,
        now,
      );
      const createdSingle: any = await dispatch(
        addTransaction({
          amount: formatMoneyInput(singleAmount),
          type: txType,
          description: merchant,
          date: singleDate,
          categoryId: firstCatId,
          ...(parsedTransactions[0]?.accountId
            ? { accountId: parsedTransactions[0].accountId }
            : {}),
          note: `Receipt items (${parsedTransactions.length}):\n${itemsListNote}`,
        } as any)
      ).unwrap();

      learnFromUserCorrection({
        merchant: summary?.merchant || parsedTransactions[0]?.entityName || merchant,
        sender: parsedTransactions[0]?.sender,
        categoryId: firstCatId,
        walletId: parsedTransactions[0]?.accountId,
        categoryName: categoriesMap[firstCatId]?.name,
        source: "learned",
      }).catch(() => {});
      if (txType === "expense") {
        recordCapturePattern({
          categoryId: firstCatId,
          amount: singleAmount,
          date: singleDate,
        }).catch(() => {});
      }

      // Confirming as one combined row still consumes every pending
      // proposal it came from, or they would resurface as duplicates.
      for (const entry of parsedTransactions) {
        if (entry.proposalId) {
          await resolvePendingProposal(entry.proposalId, "approved").catch(() => {});
        }
      }
      showSuccess(
        `Saved single transaction for ${formatCurrency(singleAmount)}`,
        6000,
        undefined,
        undefined,
        createdSingle?.id
          ? {
              label: "Undo",
              onPress: () => {
                dispatch(deleteTransaction(createdSingle.id));
              },
            }
          : undefined,
      );
      navigation.replace("TransactionList");
    } catch (e: any) {
      showError(e?.message || "Failed to save transaction");
    } finally {
      setIsSaving(false);
    }
  };

  // ── Add another ─────────────────────────────────────────────────────
  const handleAddAnotherVoice = () => {
    navigation.replace("VoiceInput", {
      existingTransactions: parsedTransactions,
    });
  };

  // ── Edit helpers ────────────────────────────────────────────────────
  const handleEdit = (index: number) => {
    const tx = parsedTransactions[index];
    if (!tx) return;
    const txType: "income" | "expense" | "transfer" =
      tx.type === "transfer"
        ? "transfer"
        : tx.type === "income"
          ? "income"
          : "expense";
    setEditData({
      amount: tx.amount?.toString() || "",
      description: tx.description || "",
      categoryId: txType === "transfer" ? "" : tx.categoryId || "",
      type: txType,
      budgetId: txType === "transfer" ? undefined : tx.budgetId,
      accountId: tx.accountId,
      toAccountId: txType === "transfer" ? tx.toAccountId : undefined,
    });
    setEditingIndex(index);
  };

  const saveEdit = () => {
    if (editingIndex === null) return;
    const amountVal = parseMoneyInput(editData.amount);
    const isTransfer = editData.type === "transfer";
    const resolvedDescription = isTransfer
      ? (editData.description || "").trim() ||
        parsedTransactions[editingIndex]?.description ||
        "Transfer"
      : resolveDescription(editData.description, editData.categoryId);

    if (editingIndex >= parsedTransactions.length) {
      // Adding a new manual item
      setParsedTransactions((prev) => [
        ...prev,
        {
          amount: amountVal > 0 ? amountVal : 0,
          description: resolvedDescription || (isTransfer ? "Transfer" : "New Item"),
          categoryId: isTransfer ? undefined : editData.categoryId,
          budgetId: isTransfer ? undefined : editData.budgetId,
          accountId: editData.accountId,
          ...(isTransfer ? { toAccountId: editData.toAccountId } : {}),
          confidence: 1.0,
          rawText: resolvedDescription,
          type: editData.type,
          date: new Date(),
        },
      ]);
    } else {
      const updated = [...parsedTransactions];
      const existing = updated[editingIndex];
      updated[editingIndex] = {
        ...existing,
        amount: amountVal > 0 ? amountVal : existing.amount,
        description: resolvedDescription,
        categoryId: isTransfer ? undefined : editData.categoryId,
        type: editData.type,
        budgetId: isTransfer ? undefined : editData.budgetId,
        accountId: editData.accountId || existing.accountId,
        toAccountId: isTransfer
          ? editData.toAccountId || existing.toAccountId
          : undefined,
      };
      setParsedTransactions(updated);
      setItemErrors((prev) => {
        if (!prev[editingIndex]) return prev;
        const next = { ...prev };
        delete next[editingIndex];
        return next;
      });
    }
    setEditingIndex(null);
  };

  const handleRemove = (index: number) => {
    const target = parsedTransactions[index];
    if (target?.proposalId) {
      resolvePendingProposal(target.proposalId, "dismissed").catch(() => {});
    }
    setItemErrors((prev) => {
      const next: Record<number, string> = {};
      for (const [k, msg] of Object.entries(prev)) {
        const idx = Number(k);
        if (idx < index) next[idx] = msg;
        else if (idx > index) next[idx - 1] = msg;
      }
      return next;
    });
    setParsedTransactions((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (source === "pending" && next.length === 0) {
        setTimeout(() => navigation.goBack(), 0);
      }
      return next;
    });
  };

  const handleEnhanceWithAI = async () => {
    const online = await AIService.isOnline();
    if (!online) {
      showError("No internet connection for AI enhancement");
      return;
    }

    let usesGeminiQuota = false;
    try {
      const config = await getAIConfig();
      usesGeminiQuota = config.provider === "gemini";
      if (usesGeminiQuota) {
        let quota = await getOcrQuotaStatus({ fast: true });
        if (!quota.canScan) quota = await getOcrQuotaStatus();
        if (!quota.canScan) {
          showError(
            `Daily limit of ${quota.dailyLimit} Gemini AI requests reached. The limit resets tomorrow.`,
          );
          return;
        }
      }
    } catch (error: any) {
      showError(error?.message || "Could not check the daily AI request limit");
      return;
    }

    setIsEnhancingAI(true);
    let geminiSucceeded = false;
    try {
      const voiceText = rawText || parsedTransactions.map((t) => t.rawText).filter(Boolean).join(" و ");

      if (source === "voice" || (!imageUri && (audioUri || voiceText) && source !== "ocr")) {
        let newParsed: ParsedTransaction[];
        if (audioUri) {
          const audioResult = await AIService.parseVoiceAudioWithAI(
            audioUri,
            categoriesMap,
            transactions,
            budgets,
            voiceText,
          );
          newParsed = audioResult.transactions;
          if (audioResult.transcript) {
            setRawText(audioResult.transcript);
          }
        } else {
          newParsed = await AIService.parseVoiceWithAI(
            voiceText,
            categoriesMap,
            transactions,
            budgets,
          );
        }

        if (newParsed && newParsed.length > 0) {
          geminiSucceeded = usesGeminiQuota;
          const ruledParsed = await Promise.all(
            newParsed.map(async (tx) => {
              try {
                const decision = await resolveWithLearnedRules({
                  description: tx.entityName || tx.description,
                  sender: tx.sender,
                  isForeignCurrency: tx.isForeignCurrency,
                  parsedCategoryId: tx.categoryId,
                  parsedWalletId: tx.accountId,
                  fromAiOnly: true,
                  type: tx.type,
                  toAccountId: tx.toAccountId,
                });
                return decision.tier === "high" && decision.categoryId
                  ? { ...tx, categoryId: decision.categoryId, accountId: decision.walletId || tx.accountId }
                  : tx;
              } catch {
                return tx;
              }
            }),
          );
          setParsedTransactions(ruledParsed);
          setIsAiParsed(true);
          showSuccess(`AI extracted ${newParsed.length} transaction${newParsed.length !== 1 ? "s" : ""}!`);
        } else {
          showError("AI could not detect transactions from the recording");
        }
        return;
      }

      // OCR Image / Text enhancement
      let aiResult: any;
      if (imageUri) {
        aiResult = await AIService.parseReceiptImageWithAI(imageUri, categoriesMap);
      } else if (rawText) {
        aiResult = await AIService.parseReceiptWithAI(rawText, categoriesMap);
      } else {
        showError("No receipt image or text found to analyze");
        return;
      }

      if (aiResult.items && aiResult.items.length > 0) {
        const now = new Date();
        geminiSucceeded = usesGeminiQuota;
        const newParsed: ParsedTransaction[] = aiResult.items.map((it: any) => {
          const detectedCatId = detectCategory(it.name, categoriesMap, transactions) || it.categoryId;
          const itemDesc =
            it.quantity && it.quantity > 1 ? `${it.quantity}x ${it.name}` : it.name;
          return {
            amount: it.price,
            type: aiResult.type || "expense",
            description: resolveDescription(itemDesc, detectedCatId),
            date: now,
            note: aiResult.description ? `From: ${aiResult.description}` : undefined,
            confidence: 0.98,
            rawText: `${it.name} ${it.price}`,
            categoryId: detectedCatId,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
          };
        });
        setParsedTransactions(newParsed);
        setSummary((prev: any) => ({
          ...prev,
          merchant: aiResult.description || prev?.merchant,
          date: now,
          type: aiResult.type || prev?.type || "expense",
          discount: aiResult.discount || prev?.discount,
          totalAmount: aiResult.amount,
          itemsSum: aiResult.itemsSum,
        }));
        setIsAiParsed(true);
        showSuccess(`AI Vision extracted ${newParsed.length} items!`);
      } else {
        showError("AI could not detect items");
      }
    } catch (err: any) {
      showError(err?.message || "AI enhancement failed");
    } finally {
      if (geminiSucceeded) {
        await consumeOcrQuota().catch((error) =>
          console.warn("[VoiceVerify] Failed to update Gemini request quota:", error),
        );
      }
      setIsEnhancingAI(false);
    }
  };

  return {
    navigation,
    source,
    summary,
    rawText,
    imageUri,
    audioUri,
    isAiParsed,
    parsedTransactions,
    itemErrors,
    editingIndex,
    setEditingIndex,
    editData,
    setEditData,
    showCreateCategoryModal,
    setShowCreateCategoryModal,
    isEnhancingAI,
    isSaving,
    categoriesMap,
    categoryIds,
    budgetsMap,
    budgetIds,
    wallets,
    itemsSum,
    discount,
    totalAmount,
    handleQuickCreateCategory,
    handleConfirmAll,
    handleSaveAsSingle,
    handleAddAnotherVoice,
    handleEdit,
    saveEdit,
    handleRemove,
    handleEnhanceWithAI,
  };
}

export type VoiceVerifyScreenController = ReturnType<typeof useVoiceVerifyScreen>;

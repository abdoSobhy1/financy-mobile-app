import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { ScrollView, TextInput, Platform, Keyboard } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { useDispatch, useSelector } from "react-redux";
import { useNavigation, useRoute, RouteProp } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";

import { RootState, AppDispatch } from "../../../app/store";
import { addTransaction, invalidateTransactions, updateTransaction } from "../store/transactionsSlice";
import { fetchCategories, addCategory } from "../../categories/store/categoriesSlice";
import { fetchBudgets } from "../../budgets/store/budgetsSlice";
import { Transaction, TransactionFormData, TransactionStackParamList, TransactionType, WalletAccount } from "../../../shared/types";
import { formatMoneyInput, parseTransactionDate, triggerHaptic } from "../../../shared/utils";
import { db } from "../../../infrastructure/database/repositories";
import { findPrimaryCashWallet } from "../../wallets/services/widgetDataService";
import {
  CaptureTemplate,
  getSmartCaptureSuggestions,
  learnFromUserCorrection,
  recordCapturePattern,
  recordConfirmedDedupe,
  resolvePendingProposal,
} from "../services/learningRulesService";

import { useToast } from "../../../shared/ui";

import { walletService } from "../../wallets/services/walletService";
import { isWalletRelatedTransaction } from "./useTransactionActions";
import { evaluateMath, useCalculatorKeypad } from "./useCalculatorKeypad";
import { useUnsavedChanges } from "../../../shared/hooks";

type NavigationProp = StackNavigationProp<
  TransactionStackParamList,
  "AddTransaction"
>;

type RouteParam = RouteProp<TransactionStackParamList, "AddTransaction">;

const LAST_CATEGORY_KEY = "lastUsedCategoryId";
const LAST_BUDGET_KEY = "lastUsedBudgetId";
const LAST_ACCOUNT_KEY = "lastUsedAccountId";

/** Owns screen state and actions; rendering stays in AddTransactionScreen. */
export function useAddTransactionScreen() {

  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<RouteParam>();
  const params = route.params as any;
  const editTransaction = params?.editTransaction;
  const prefilledData = params?.prefilledData;
  const initialCategoryId = params?.categoryId;
  const initialWalletId = params?.initialWalletId;
  const focusAmount = params?.focusAmount;
  const focusCategory = Boolean(params?.focusCategory);
  const openCreateCategory = params?.openCreateCategory;

  const dispatch = useDispatch<AppDispatch>();
  const { showError, showSuccess } = useToast();

  const { items: categories } = useSelector(
    (state: RootState) => state.categories,
  );
  const { items: budgets } = useSelector((state: RootState) => state.budgets);

  const [type, setType] = useState<TransactionType>("expense");
  const [categoryId, setCategoryId] = useState<string>("");
  const [budgetId, setBudgetId] = useState<string>("");
  const [accountId, setAccountId] = useState<string>("default_cash");
  const [toAccountId, setToAccountId] = useState<string>("default_cash");
  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets()
  );
  const [initialDefaults, setInitialDefaults] = useState(() => ({
    categoryId: prefilledData?.categoryId || initialCategoryId || "",
    budgetId: prefilledData?.budgetId || "",
    accountId: prefilledData?.accountId || "default_cash",
  }));
  const userTouchedRef = useRef({
    category: false,
    budget: false,
    account: false,
  });
  const [showMore, setShowMore] = useState(false);
  const [description, setDescriptionState] = useState("");
  const descriptionFromTemplateRef = useRef(false);
  const setDescription = useCallback((value: string) => {
    descriptionFromTemplateRef.current = false;
    setDescriptionState(value);
  }, []);
  const [note, setNote] = useState("");
  const [date, setDate] = useState<Date>(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showCreateCategoryModal, setShowCreateCategoryModal] = useState(false);
  const [formErrors, setFormErrors] = useState<{ amount?: string; category?: string; }>({});
  const [loading, setLoading] = useState(false);
  const [lastTransaction, setLastTransaction] = useState<Transaction | null>(null);
  const [smartTemplates, setSmartTemplates] = useState<CaptureTemplate[]>([]);

  const shouldInitialFocusAmount = focusCategory
    ? false
    : focusAmount !== undefined
      ? Boolean(focusAmount)
      : !openCreateCategory;
  const {
    KEYPAD_HEIGHT,
    amountStr,
    setAmountStr,
    amountInputRef,
    amountSelection,
    handleAmountSelectionChange,
    showKeypad,
    setShowKeypad,
    isKeypadMounted,
    setIsKeypadMounted,
    keypadTranslateY,
    keypadOpacity,
    amountFocused,
    setAmountFocused,
    cursorOpacity,
    showKeypadRef,
    hasMathOperator,
    evaluatedAmount,
    amountDisplay,
    handleKeypadPress,
    handleKeypadBackspace,
    handleKeypadClear,
    handleEvaluateExpression,
  } = useCalculatorKeypad({
    initialFocus: shouldInitialFocusAmount,
    onClearAmountError: () => {
      if (formErrors.amount) {
        setFormErrors((prev) => ({ ...prev, amount: undefined }));
      }
    },
  });

  const scrollViewRef = useRef<ScrollView>(null);
  const descriptionInputRef = useRef<TextInput>(null);
  const noteInputRef = useRef<TextInput>(null);

  const [optionsCardY, setOptionsCardY] = useState(0);
  const [categorySectionY, setCategorySectionY] = useState(0);
  const focusCategoryScrolledRef = useRef(false);
  useEffect(() => {
    if (!focusCategory || focusCategoryScrolledRef.current || categorySectionY <= 0) return;
    focusCategoryScrolledRef.current = true;
    const timer = setTimeout(() => {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, categorySectionY - 24),
        animated: true,
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [focusCategory, categorySectionY]);
  const [noteY, setNoteY] = useState(0);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const isKeyboardVisibleRef = useRef(false);
  const userHasScrolledRef = useRef(false);

  const markUserScrolled = useCallback(() => {
    userHasScrolledRef.current = true;
  }, []);

  const pinTopIfUntouched = useCallback(() => {
    if (!userHasScrolledRef.current && !focusCategory && !isKeyboardVisibleRef.current) {
      scrollViewRef.current?.scrollTo({ y: 0, animated: false });
    }
  }, [focusCategory]);

  const scrollToDescription = useCallback(() => {
    setTimeout(() => {
      if (optionsCardY > 0) {
        scrollViewRef.current?.scrollTo({
          y: Math.max(0, optionsCardY - 30),
          animated: true,
        });
      } else {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      }
    }, 100);
  }, [optionsCardY]);

  const scrollToNote = useCallback(() => {
    setTimeout(() => {
      if (noteY > 0) {
        scrollViewRef.current?.scrollTo({
          y: Math.max(0, noteY - 30),
          animated: true,
        });
      } else {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      }
    }, 100);
  }, [noteY]);

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const showSub = Keyboard.addListener(showEvent, (e) => {
      isKeyboardVisibleRef.current = true;
      setIsKeyboardVisible(true);
      setKeyboardHeight(e.endCoordinates.height);
      if (descriptionInputRef.current?.isFocused()) {
        scrollToDescription();
      } else if (noteInputRef.current?.isFocused()) {
        scrollToNote();
      }
    });

    const hideSub = Keyboard.addListener(hideEvent, () => {
      isKeyboardVisibleRef.current = false;
      setIsKeyboardVisible(false);
      setKeyboardHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [scrollToDescription, scrollToNote]);

  const hasChanges = useMemo(() => {
    if (editTransaction) {
      const origAmount = editTransaction.amount?.toString() || "";
      const origType = editTransaction.type || "expense";
      const origCat = editTransaction.categoryId || "";
      const origBudget = editTransaction.budgetId || "";
      const origAccount = editTransaction.accountId || "default_cash";
      const origDesc = editTransaction.description || "";
      const origNote = editTransaction.note || "";

      return (
        amountStr !== origAmount ||
        type !== origType ||
        categoryId !== origCat ||
        budgetId !== origBudget ||
        accountId !== origAccount ||
        description !== origDesc ||
        note !== origNote
      );
    } else {
      const hasAmount = amountStr.trim() !== "" && amountStr !== "0";
      const hasDesc = description.trim() !== "";
      const hasNote = note.trim() !== "";
      const changedType = type !== (prefilledData?.type || "expense");
      const changedCategory = categoryId !== initialDefaults.categoryId;
      const changedBudget = budgetId !== initialDefaults.budgetId;

      return (
        hasAmount ||
        hasDesc ||
        hasNote ||
        changedType ||
        changedCategory ||
        changedBudget
      );
    }
  }, [
    editTransaction,
    amountStr,
    type,
    categoryId,
    budgetId,
    accountId,
    description,
    note,
    prefilledData,
    initialDefaults,
  ]);

  const { markAsSaved, resetSaved } = useUnsavedChanges({
    hasChanges,
    isEditing: !!editTransaction,
    onInterceptBack: () => {
      if (showKeypadRef.current) {
        setShowKeypad(false);
        return true;
      }
      return false;
    },
  });

  useEffect(() => {
    dispatch(fetchCategories());
    dispatch(fetchBudgets());
    walletService
      .getWallets()
      .then((list) => {
        setWallets(list);
        if (initialWalletId && !userTouchedRef.current.account && !editTransaction) {
          const resolvedId =
            initialWalletId === "cash"
              ? findPrimaryCashWallet(list)?.id || "default_cash"
              : list.some((w) => w.id === initialWalletId && !w.deleted)
                ? initialWalletId
                : null;
          if (resolvedId) {
            setAccountId(resolvedId);
            setInitialDefaults((prev) => ({ ...prev, accountId: resolvedId }));
          }
        }
      })
      .catch(() => {});

    if (!editTransaction) {
      db.transactions
        .getLastTransaction()
        .then((tx) => setLastTransaction(tx))
        .catch(() => {});
      getSmartCaptureSuggestions(Object.values(categories))
        .then((s) => setSmartTemplates(s.templates))
        .catch(() => {});
    }

    if (openCreateCategory) {
      setShowCreateCategoryModal(true);
    }

    if (editTransaction) {
      if (isWalletRelatedTransaction(editTransaction)) {
        showError("Wallet-related transactions cannot be edited directly");
        navigation.goBack();
        return;
      }
      setAmountStr(formatMoneyInput(editTransaction.amount));
      setType(editTransaction.type);
      setCategoryId(editTransaction.categoryId || "");
      setBudgetId(editTransaction.budgetId || "");
      setAccountId(editTransaction.accountId || "default_cash");
      setDescription(editTransaction.description || "");
      setNote(editTransaction.note || "");
      setDate(new Date(editTransaction.date));
      if (shouldInitialFocusAmount) {
        setShowKeypad(true);
        setAmountFocused(true);
      }
    } else if (prefilledData) {
      if (prefilledData.amount) setAmountStr(formatMoneyInput(prefilledData.amount));
      if (prefilledData.type) setType(prefilledData.type);
      if (prefilledData.categoryId) setCategoryId(prefilledData.categoryId);
      if (prefilledData.budgetId) setBudgetId(prefilledData.budgetId);
      if (prefilledData.description) setDescription(prefilledData.description);
      if (prefilledData.note) setNote(prefilledData.note);
      if (prefilledData.date) setDate(parseTransactionDate(prefilledData.date));
      if (prefilledData.accountId) {
        setAccountId(prefilledData.accountId);
        setInitialDefaults((prev) => ({ ...prev, accountId: prefilledData.accountId }));
      } else {
        AsyncStorage.getItem(LAST_ACCOUNT_KEY)
          .then((id) => {
            if (id && !userTouchedRef.current.account) {
              setAccountId(id);
              setInitialDefaults((prev) => ({ ...prev, accountId: id }));
            }
          })
          .catch(() => { });
      }
      if (prefilledData.toAccountId) {
        setToAccountId(prefilledData.toAccountId);
      }
    } else if (initialCategoryId) {
      setCategoryId(initialCategoryId);
      setInitialDefaults((prev) => ({ ...prev, categoryId: initialCategoryId }));
      Promise.all([
        AsyncStorage.getItem(LAST_BUDGET_KEY),
        AsyncStorage.getItem(LAST_ACCOUNT_KEY),
      ])
        .then(([id, accId]) => {
          if (id && !userTouchedRef.current.budget) {
            setBudgetId(id);
            setInitialDefaults((prev) => ({ ...prev, budgetId: id }));
          }
          if (accId && !userTouchedRef.current.account && !initialWalletId) {
            setAccountId(accId);
            setInitialDefaults((prev) => ({ ...prev, accountId: accId }));
          }
        })
        .catch(() => { });
    } else {
      Promise.all([
        AsyncStorage.getItem(LAST_CATEGORY_KEY),
        AsyncStorage.getItem(LAST_BUDGET_KEY),
        AsyncStorage.getItem(LAST_ACCOUNT_KEY),
      ])
        .then(([lastCat, lastBudget, lastAcc]) => {
          if (lastCat && !userTouchedRef.current.category) {
            setCategoryId(lastCat);
            setInitialDefaults((prev) => ({ ...prev, categoryId: lastCat }));
          }
          if (lastBudget && !userTouchedRef.current.budget) {
            setBudgetId(lastBudget);
            setInitialDefaults((prev) => ({ ...prev, budgetId: lastBudget }));
          }
        if (lastAcc && !userTouchedRef.current.account && !initialWalletId) {
          setAccountId(lastAcc);
          setInitialDefaults((prev) => ({ ...prev, accountId: lastAcc }));
        }
        })
        .catch(() => { });
    }
  }, [editTransaction, prefilledData, initialCategoryId, initialWalletId, dispatch]);

  useEffect(() => {
    if (editTransaction) return;
    const catList = Object.values(categories);
    if (catList.length === 0) return;
    let active = true;
    getSmartCaptureSuggestions(catList)
      .then((s) => {
        if (active) setSmartTemplates(s.templates);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [editTransaction, categories]);

  const handleCategorySelect = (id: string) => {
    if (showKeypad) setShowKeypad(false);
    userTouchedRef.current.category = true;
    setCategoryId(id);
    if (formErrors.category) {
      setFormErrors((prev) => ({ ...prev, category: undefined }));
    }
  };

  const handleSetBudgetId = useCallback((id: string) => {
    userTouchedRef.current.budget = true;
    setBudgetId(id);
  }, []);

  const handleSetAccountId = useCallback((id: string) => {
    userTouchedRef.current.account = true;
    setAccountId(id);
  }, []);

  const setManualBudgetSelected = useCallback((_val: boolean) => {
    userTouchedRef.current.budget = true;
  }, []);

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
          type: data.type || type,
          color: data.color || "teal",
          icon: data.icon || "pricetag",
        })
      ).unwrap();
      if (data.type && data.type !== type) {
        setType(data.type);
      }
      setCategoryId(created.id);
      setShowCreateCategoryModal(false);
      showSuccess(`Created "${created.name}"`);
    } catch (e) {
      showError("Could not create category");
    }
  };

  const handleSave = async () => {
    const finalAmount = evaluateMath(amountStr);
    const newErrors: { amount?: string; category?: string; } = {};

    if (!finalAmount || isNaN(finalAmount) || finalAmount <= 0) {
      newErrors.amount = "Please enter a valid amount greater than 0";
      showError("Please enter a valid amount");
    }

    if (type === "transfer") {
      if (!accountId || !toAccountId) {
        showError("Please choose both source and destination wallets");
        return;
      }
      if (accountId === toAccountId) {
        showError("Source and destination wallets must be different");
        return;
      }
      if (Object.keys(newErrors).length > 0) {
        setFormErrors(newErrors);
        return;
      }
      setFormErrors({});
      try {
        setLoading(true);
        await walletService.transferBetweenWallets(accountId, toAccountId, finalAmount, {
          description: description.trim() || undefined,
          note: note.trim() || undefined,
          date,
          ...(prefilledData?.proposalId
            ? { idempotencyKey: `pending_${prefilledData.proposalId}` }
            : {}),
        });
        // Learn sender -> wallet mapping from confirmed SMS ATM transfers too (C2)
        if (!prefilledData?.simulated && prefilledData?.sender && accountId) {
          learnFromUserCorrection({
            sender: prefilledData.sender,
            walletId: accountId,
            source: "learned",
          }).catch(() => {});
        }
        if (prefilledData?.proposalId) {
          await resolvePendingProposal(prefilledData.proposalId, "approved").catch(() => false);
        }
        if (!prefilledData?.simulated && (prefilledData?.sender || prefilledData?.reference)) {
          recordConfirmedDedupe({
            source: "sms_confirm",
            sender: prefilledData.sender,
            reference: prefilledData.reference,
            amount: finalAmount,
            type: "transfer",
            transactionId: prefilledData.proposalId ? `pending_${prefilledData.proposalId}` : undefined,
            proposalId: prefilledData.proposalId,
            merchant: description.trim() || prefilledData.entityName,
            timestampMs: date.getTime(),
          }).catch(() => {});
        }
        dispatch(invalidateTransactions());
        markAsSaved();
        showSuccess("Transfer recorded");
        navigation.goBack();
      } catch (error) {
        resetSaved();
        console.error(error);
        showError("Failed to record transfer");
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!categoryId) {
      newErrors.category = "Please select or create a category";
      showError("Please select or create a category");
    }

    if (Object.keys(newErrors).length > 0) {
      setFormErrors(newErrors);
      return;
    }
    setFormErrors({});

    const finalDescription =
      description.trim() ? description : categories[categoryId]?.name || "";

    const transactionData: TransactionFormData = {
      amount: formatMoneyInput(finalAmount),
      type,
      categoryId,
      budgetId: editTransaction ? budgetId : (budgetId || undefined),
      accountId: accountId || "default_cash",
      description: finalDescription,
      note,
      date,
      ...(!editTransaction && prefilledData?.proposalId
        ? { idempotencyKey: `pending_${prefilledData.proposalId}` }
        : {}),
    };

    let createdTxId = "";
    try {
      setLoading(true);
      if (editTransaction) {
        await dispatch(
          updateTransaction({
            id: editTransaction.id,
            updates: transactionData,
          }),
        ).unwrap();
      } else {
        const createdTx: any = await dispatch(addTransaction(transactionData)).unwrap();
        createdTxId = createdTx?.id || "";

        await Promise.all([
          AsyncStorage.setItem(LAST_CATEGORY_KEY, categoryId),
          AsyncStorage.setItem(LAST_ACCOUNT_KEY, accountId || "default_cash"),
          budgetId
            ? AsyncStorage.setItem(LAST_BUDGET_KEY, budgetId)
            : AsyncStorage.removeItem(LAST_BUDGET_KEY),
        ]).catch(() => { });
      }
      // Teach local merchant & sender rules ONLY when description was NOT auto-filled from a
      // smart template and is not identical to the category name (prevents polluting rules with category names).
      const explicitDesc = description.trim();
      const selectedCatName = (categories[categoryId]?.name || "").trim().toLowerCase();
      const isGenericCategoryName =
        Boolean(selectedCatName) && explicitDesc.toLowerCase() === selectedCatName;
      const shouldLearnMerchant =
        Boolean(explicitDesc) &&
        !descriptionFromTemplateRef.current &&
        !isGenericCategoryName;
      const senderForLearning = prefilledData?.simulated ? undefined : prefilledData?.sender;

      if (!prefilledData?.simulated && (shouldLearnMerchant || senderForLearning) && categoryId) {
        learnFromUserCorrection({
          merchant: shouldLearnMerchant ? explicitDesc : undefined,
          sender: senderForLearning,
          categoryId,
          walletId: accountId || "default_cash",
          source: "learned",
        }).catch(() => {});
      }
      if (prefilledData?.proposalId) {
        await resolvePendingProposal(prefilledData.proposalId, "approved").catch(() => false);
      }
      if (!prefilledData?.simulated && (prefilledData?.sender || prefilledData?.reference)) {
        recordConfirmedDedupe({
          source: "sms_confirm",
          sender: prefilledData.sender,
          reference: prefilledData.reference,
          amount: finalAmount,
          type,
          transactionId: createdTxId || undefined,
          proposalId: prefilledData.proposalId,
          merchant: explicitDesc || prefilledData.entityName || finalDescription,
          timestampMs: date.getTime(),
        }).catch(() => {});
      }
      if (type === "expense" && categoryId && finalAmount > 0) {
        recordCapturePattern({
          categoryId,
          amount: finalAmount,
          date,
        }).catch(() => {});
      }
      markAsSaved();
      triggerHaptic("confirm");
      navigation.goBack();
    } catch (error) {
      resetSaved();
      console.error(error);
      showError("Failed to save transaction");
    } finally {
      setLoading(false);
    }
  };

  // Keep transfer wallets distinct automatically when switching into transfer mode
  useEffect(() => {
    if (type !== "transfer") return;
    const list = wallets.length > 0 ? wallets : walletService.getCachedWallets();
    if (list.length < 2) return;
    if (!toAccountId || toAccountId === accountId) {
      const cash = list.find((w) => w.type === "cash" && w.id !== accountId && !w.isSecret);
      const alt = cash || list.find((w) => w.id !== accountId);
      if (alt) setToAccountId(alt.id);
    }
  }, [type, accountId, toAccountId, wallets]);

  const handleSwapTransferWallets = useCallback(() => {
    setAccountId(toAccountId);
    setToAccountId(accountId);
  }, [accountId, toAccountId]);

  const aiSmsMeta = useMemo(() => {
    if (!prefilledData?.parsedByAI && !prefilledData?.isAtmWithdrawal && !prefilledData?.entityName) {
      return null;
    }
    return {
      parsedByAI: Boolean(prefilledData.parsedByAI),
      isAtmWithdrawal: Boolean(prefilledData.isAtmWithdrawal),
      entityName: prefilledData.entityName as string | undefined,
      serviceType: prefilledData.serviceType as string | undefined,
    };
  }, [prefilledData]);

  const handleRepeatLastTransaction = useCallback(() => {
    if (!lastTransaction) return;
    triggerHaptic("tick");
    setType(lastTransaction.type === "income" ? "income" : "expense");
    setAmountStr(formatMoneyInput(lastTransaction.amount));
    if (lastTransaction.categoryId) {
      userTouchedRef.current.category = true;
      setCategoryId(lastTransaction.categoryId);
    }
    if (lastTransaction.accountId) {
      userTouchedRef.current.account = true;
      setAccountId(lastTransaction.accountId);
    }
    if (lastTransaction.budgetId) {
      userTouchedRef.current.budget = true;
      setBudgetId(lastTransaction.budgetId);
    }
    if (lastTransaction.description) {
      setDescription(lastTransaction.description);
    }
    setShowKeypad(false);
    setAmountFocused(false);
  }, [lastTransaction, setAmountFocused, setAmountStr, setShowKeypad]);

  const handleApplySmartTemplate = useCallback(
    (tpl: CaptureTemplate) => {
      triggerHaptic("tick");
      setType("expense");
      setAmountStr(formatMoneyInput(tpl.typicalAmount));
      userTouchedRef.current.category = true;
      setCategoryId(tpl.categoryId);
      setManualBudgetSelected(false);
      setBudgetId("");
      descriptionFromTemplateRef.current = true;
      setDescriptionState(tpl.categoryName);
      setShowKeypad(false);
      setAmountFocused(false);
    },
    [setAmountFocused, setAmountStr, setShowKeypad],
  );

  // Sort categories by usage count (entryCount) descending (memoized so typing does not re-sort)
  const activeCategories = useMemo(
    () =>
      Object.values(categories)
        .filter((c) => c && c.type === type && !c.deleted)
        .sort((a, b) => (b.entryCount || 0) - (a.entryCount || 0)),
    [categories, type],
  );

  const displayWallets = wallets.length > 0 ? wallets : walletService.getCachedWallets();
  return {
    navigation,
    editTransaction,
    budgets,
    amountStr,
    amountInputRef,
    amountSelection,
    handleAmountSelectionChange,
    type,
    setType,
    categoryId,
    budgetId,
    setBudgetId: handleSetBudgetId,
    accountId,
    setAccountId: handleSetAccountId,
    toAccountId,
    setToAccountId,
    handleSwapTransferWallets,
    aiSmsMeta,
    wallets,
    displayWallets,
    setManualBudgetSelected,
    showMore,
    setShowMore,
    description,
    setDescription,
    note,
    setNote,
    date,
    setDate,
    showDatePicker,
    setShowDatePicker,
    KEYPAD_HEIGHT,
    showKeypad,
    setShowKeypad,
    isKeypadMounted,
    setIsKeypadMounted,
    keypadTranslateY,
    keypadOpacity,
    amountFocused,
    setAmountFocused,
    cursorOpacity,
    showCreateCategoryModal,
    setShowCreateCategoryModal,
    formErrors,
    scrollViewRef,
    markUserScrolled,
    pinTopIfUntouched,
    descriptionInputRef,
    noteInputRef,
    setOptionsCardY,
    setCategorySectionY,
    focusCategory,
    setNoteY,
    keyboardHeight,
    isKeyboardVisible,
    scrollToDescription,
    scrollToNote,
    handleCategorySelect,
    hasMathOperator,
    evaluatedAmount,
    handleKeypadPress,
    handleKeypadBackspace,
    handleKeypadClear,
    handleEvaluateExpression,
    handleQuickCreateCategory,
    handleSave,
    loading,
    activeCategories,
    amountDisplay,
    lastTransaction,
    handleRepeatLastTransaction,
    smartTemplates,
    handleApplySmartTemplate,
  };
}

export type AddTransactionScreenController = ReturnType<typeof useAddTransactionScreen>;

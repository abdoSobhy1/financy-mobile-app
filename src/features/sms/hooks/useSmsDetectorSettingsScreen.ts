import { SAMPLE_MESSAGES, type KeywordGroupKey, type GroupConfig } from "../model/settingsOptions";
import { useState, useEffect, useMemo, useCallback } from "react";
import { AppState } from "react-native";
import { AlertService } from "../../../shared/services/AlertService";

import { useNavigation } from "@react-navigation/native";
import { useSelector } from "react-redux";
import { RootState } from "../../../app/store";

import { useToast } from "../../../shared/ui";
import { SmsDetectorConfig, getSmsConfig, saveSmsConfig, resetSmsConfigToDefaults, DEFAULT_SMS_CONFIG, subscribeSmsConfig } from "../services/smsConfigService";
import { isBankSender } from "../services/smsParser";
import { analyzeSmsMessage } from "../services/aiSmsAnalyzer";
import { smsService } from "../services/smsService";
import { walletService } from "../../wallets/services/walletService";
import { ParsedTransaction, WalletAccount } from "../../../shared/types";

export function useSmsDetectorSettingsScreen() {

  const navigation = useNavigation<any>();
  const { showSuccess, showError } = useToast();

  const categories = useSelector((state: RootState) => state.categories.items);
  const budgets = useSelector((state: RootState) => state.budgets.items);

  const categoryList = useMemo(
    () => Object.values(categories || {}),
    [categories]
  );

  const [config, setConfig] = useState<SmsDetectorConfig>({
    bankSenders: [...DEFAULT_SMS_CONFIG.bankSenders],
    incomeKeywords: [...DEFAULT_SMS_CONFIG.incomeKeywords],
    expenseKeywords: [...DEFAULT_SMS_CONFIG.expenseKeywords],
    atmKeywords: [...DEFAULT_SMS_CONFIG.atmKeywords],
    currencyKeywords: [...DEFAULT_SMS_CONFIG.currencyKeywords],
    ignoreAtmWithdrawals: DEFAULT_SMS_CONFIG.ignoreAtmWithdrawals,
    aiAnalysisEnabled: DEFAULT_SMS_CONFIG.aiAnalysisEnabled,
    proposeAtmTransfers: DEFAULT_SMS_CONFIG.proposeAtmTransfers,
    appNotificationDetectionEnabled: DEFAULT_SMS_CONFIG.appNotificationDetectionEnabled,
  });

  const [notificationAccessGranted, setNotificationAccessGranted] = useState(false);

  const [wallets, setWallets] = useState<WalletAccount[]>(() =>
    walletService.getCachedWallets()
  );

  // Modal for adding a keyword
  const [activeGroup, setActiveGroup] = useState<GroupConfig | null>(null);
  const [newKeywordInput, setNewKeywordInput] = useState("");

  // Test sandbox state
  const [testSender, setTestSender] = useState(SAMPLE_MESSAGES[0].sender);
  const [testBody, setTestBody] = useState(SAMPLE_MESSAGES[0].body);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    checked: boolean;
    isBank: boolean;
    isAtm: boolean;
    analyzedByAI: boolean;
    rejectedReason?: string;
    fromWalletName?: string;
    toWalletName?: string;
    parsed: ParsedTransaction | null;
  } | null>(null);

  const refreshNotificationAccess = useCallback(async () => {
    try {
      const granted = await smsService.isNotificationAccessEnabled();
      setNotificationAccessGranted(granted);
    } catch {
      setNotificationAccessGranted(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
    refreshNotificationAccess();
    walletService.getWallets().then(setWallets).catch(() => {});
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        refreshNotificationAccess();
      }
    });
    const unsubConfig = subscribeSmsConfig(setConfig);
    return () => {
      appStateSub.remove();
      unsubConfig();
    };
  }, [refreshNotificationAccess]);

  const loadConfig = async () => {
    try {
      const loaded = await getSmsConfig();
      setConfig(loaded);
    } catch (err) {
      console.warn("Failed to load SMS config:", err);
    }
  };

  const handleToggleAppNotifications = async (value: boolean) => {
    try {
      const updated: SmsDetectorConfig = {
        ...config,
        appNotificationDetectionEnabled: value,
      };
      setConfig(updated);
      await saveSmsConfig(updated);
      if (value && !notificationAccessGranted) {
        showSuccess("Enabled — grant Notification Access below to read InstaPay alerts");
      } else {
        showSuccess(
          value
            ? "InstaPay & bank app notification detection enabled"
            : "App notification detection disabled"
        );
      }
    } catch {
      showError("Failed to update app notification setting");
    }
  };

  const handleOpenNotificationAccess = async () => {
    const opened = await smsService.openNotificationAccessSettings();
    if (!opened) {
      showError("Notification Access is only available on Android devices");
    }
  };

  const applyAiAnalysisToggle = async (value: boolean) => {
    try {
      const updated: SmsDetectorConfig = {
        ...config,
        aiAnalysisEnabled: value,
      };
      setConfig(updated);
      await saveSmsConfig(updated);
      showSuccess(
        value
          ? "تم تفعيل التحليل السحابي الاحتياطي للرسائل الغامضة مع إخفاء البيانات الحساسة"
          : "تم إيقاف التحليل السحابي — التحليل محلي ١٠٠٪ على جهازك",
      );
    } catch {
      showError("تعذر تحديث إعداد التحليل السحابي");
    }
  };

  const handleToggleAiAnalysis = async (value: boolean) => {
    if (!value) {
      await applyAiAnalysisToggle(false);
      return;
    }
    AlertService.alert(
      "تفعيل التحليل السحابي للرسائل الغامضة",
      "التحليل المحلي بيشتغل أولاً بدون إنترنت. عند التفعيل، لو في رسالة غامضة بس، هيتبعت نص الرسالة لخدمة الذكاء الاصطناعي المختارة في الإعدادات (Gemini/Groq/OpenAI) بعد إخفاء أرقام البطاقات، الرصيد المتاح، الأرقام المرجعية، وأي رقم من ٤ خانات فأكثر، وبدون المحافظ السرية نهائياً. موافق؟",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "أوافق وأفعّل",
          onPress: () => {
            void applyAiAnalysisToggle(true);
          },
        },
      ],
    );
  };

  const handleToggleProposeAtmTransfers = async (value: boolean) => {
    try {
      const updated: SmsDetectorConfig = {
        ...config,
        proposeAtmTransfers: value,
      };
      setConfig(updated);
      await saveSmsConfig(updated);
      showSuccess(
        value
          ? "ATM withdrawals will propose a Bank → Cash transfer"
          : "ATM transfer proposals disabled"
      );
    } catch {
      showError("Failed to update ATM transfer setting");
    }
  };

  const handleToggleAtm = async (value: boolean) => {
    try {
      const updated: SmsDetectorConfig = {
        ...config,
        ignoreAtmWithdrawals: value,
      };
      setConfig(updated);
      await saveSmsConfig(updated);
      showSuccess(
        value
          ? "ATM withdrawals will now be ignored"
          : "ATM withdrawals will now be parsed"
      );
    } catch {
      showError("Failed to update ATM setting");
    }
  };

  const openAddModal = (group: GroupConfig) => {
    setActiveGroup(group);
    setNewKeywordInput("");
  };

  const handleAddKeyword = async () => {
    if (!activeGroup || !newKeywordInput.trim()) return;
    const trimmed = newKeywordInput.trim();
    const currentList = config[activeGroup.key];

    // Check duplicate (case-insensitive)
    if (currentList.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
      showError(`"${trimmed}" is already in the list`);
      return;
    }

    const updatedList = [...currentList, trimmed];
    const updatedConfig: SmsDetectorConfig = {
      ...config,
      [activeGroup.key]: updatedList,
    };

    try {
      setConfig(updatedConfig);
      await saveSmsConfig(updatedConfig);
      showSuccess(`Added "${trimmed}" to ${activeGroup.title}`);
      setActiveGroup(null);
      setNewKeywordInput("");
    } catch {
      showError("Failed to save changes");
    }
  };

  const handleRemoveKeyword = (groupKey: KeywordGroupKey, keyword: string) => {
    AlertService.alert(
      "Remove Keyword",
      `Are you sure you want to remove "${keyword}"?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: async () => {
            const updatedList = config[groupKey].filter((k) => k !== keyword);
            const updatedConfig: SmsDetectorConfig = {
              ...config,
              [groupKey]: updatedList,
            };
            try {
              setConfig(updatedConfig);
              await saveSmsConfig(updatedConfig);
              showSuccess(`Removed "${keyword}"`);
            } catch {
              showError("Failed to remove keyword");
            }
          },
        },
      ]
    );
  };

  const handleResetToDefaults = () => {
    AlertService.alert(
      "Reset to Default Rules",
      "This will restore all hardcoded bank senders, keywords, and parsing rules to Financy defaults. Any custom additions will be cleared.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: async () => {
            try {
              const reset = await resetSmsConfigToDefaults();
              setConfig(reset);
              showSuccess("SMS rules reset to defaults");
            } catch {
              showError("Failed to reset SMS rules");
            }
          },
        },
      ]
    );
  };

  const handleRunTest = async () => {
    setIsTesting(true);
    try {
      const isBank = isBankSender(testSender, config);
      const activeWallets =
        wallets.length > 0 ? wallets : await walletService.getWallets().catch(() => []);
      const analysis = await analyzeSmsMessage({
        sender: testSender,
        body: testBody,
        timestamp: Date.now(),
        categories: categoryList,
        budgets,
        wallets: activeWallets,
        config,
      });

      const fromWalletName = analysis.transaction?.accountId
        ? activeWallets.find((w) => w.id === analysis.transaction?.accountId)?.name
        : undefined;
      const toWalletName = analysis.transaction?.toAccountId
        ? activeWallets.find((w) => w.id === analysis.transaction?.toAccountId)?.name
        : undefined;

      setTestResult({
        checked: true,
        isBank,
        isAtm: analysis.isAtm,
        analyzedByAI: analysis.analyzedByAI,
        rejectedReason: analysis.rejectedReason,
        fromWalletName,
        toWalletName,
        parsed: analysis.transaction,
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSimulateNotification = async () => {
    await handleRunTest();
    try {
      const activeWallets =
        wallets.length > 0 ? wallets : await walletService.getWallets().catch(() => []);
      const res = await smsService.simulateSms(
        { originatingAddress: testSender, body: testBody, timestamp: Date.now() },
        categoryList,
        budgets,
        activeWallets,
      );
      if (res.success) {
        showSuccess("Notification sent! Tap it to test deep-linking.");
      } else {
        showError(res.reason || "Could not trigger notification for this SMS");
      }
    } catch {
      showError("Failed to schedule test notification");
    }
  };
  return {
    config,
    notificationAccessGranted,
    activeGroup,
    setActiveGroup,
    newKeywordInput,
    setNewKeywordInput,
    testSender,
    setTestSender,
    testBody,
    setTestBody,
    isTesting,
    testResult,
    setTestResult,
    handleToggleAppNotifications,
    handleOpenNotificationAccess,
    handleToggleAiAnalysis,
    handleToggleProposeAtmTransfers,
    handleToggleAtm,
    openAddModal,
    handleAddKeyword,
    handleRemoveKeyword,
    handleResetToDefaults,
    handleRunTest,
    handleSimulateNotification,
  };
}

export type SmsDetectorSettingsScreenController = ReturnType<typeof useSmsDetectorSettingsScreen>;

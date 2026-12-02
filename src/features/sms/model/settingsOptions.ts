import { Ionicons } from "@expo/vector-icons";

import { SmsDetectorConfig, DEFAULT_SMS_CONFIG } from "../services/smsConfigService";

export type KeywordGroupKey =
  | "bankSenders"
  | "incomeKeywords"
  | "expenseKeywords"
  | "atmKeywords"
  | "currencyKeywords";
export interface GroupConfig {
  key: KeywordGroupKey;
  title: string;
  subtitle: string;
  icon: keyof typeof Ionicons.glyphMap;
  placeholder: string;
  defaultValues: string[];
}
export const GROUPS: GroupConfig[] = [
  {
    key: "bankSenders",
    title: "Bank Senders Whitelist",
    subtitle: "Incoming SMS from these senders trigger auto-detection",
    icon: "business-outline",
    placeholder: "e.g. CIB, NBE, FAWRY",
    defaultValues: DEFAULT_SMS_CONFIG.bankSenders,
  },
  {
    key: "incomeKeywords",
    title: "Income Keywords",
    subtitle: "Classifies detected transaction as Income when found",
    icon: "arrow-down-circle-outline",
    placeholder: "e.g. تحويل وارد, deposit, salary",
    defaultValues: DEFAULT_SMS_CONFIG.incomeKeywords,
  },
  {
    key: "expenseKeywords",
    title: "Expense Keywords",
    subtitle: "Classifies detected transaction as Expense when found",
    icon: "arrow-up-circle-outline",
    placeholder: "e.g. تم خصم, purchase, paid",
    defaultValues: DEFAULT_SMS_CONFIG.expenseKeywords,
  },
  {
    key: "atmKeywords",
    title: "ATM & Withdrawal Patterns",
    subtitle: "Patterns identifying cash withdrawals from ATMs",
    icon: "card-outline",
    placeholder: "e.g. ATM, سحب نقدي, cash withdrawal",
    defaultValues: DEFAULT_SMS_CONFIG.atmKeywords,
  },
  {
    key: "currencyKeywords",
    title: "Recognized Currencies",
    subtitle: "Currency symbols and tags recognized for amount extraction",
    icon: "cash-outline",
    placeholder: "e.g. EGP, USD, جم, LE",
    defaultValues: DEFAULT_SMS_CONFIG.currencyKeywords,
  },
];
export const SAMPLE_MESSAGES = [
  {
    label: "InstaPay Sent (Push)",
    sender: "INSTAPAY",
    body: "InstaPay — You have sent 850.00 EGP to AHMED ALI via InstaPay",
  },
  {
    label: "InstaPay Received (Push)",
    sender: "INSTAPAY",
    body: "إنستاباي — تم استلام مبلغ 1500.00 جم من محمد حسن عبر إنستاباي",
  },
  {
    label: "POS Merchant (NBE)",
    sender: "BANK-ALAHLY",
    body: "تم خصم 450.50 EGP من بطاقة ميزة الخصم المباشر عند FAWRY*ORANGE EGYPT يوم 22/10/26 المتاح 12500.00 EGP",
  },
  {
    label: "ATM Withdrawal → Transfer",
    sender: "NBE",
    body: "عملية سحب نقدي بمبلغ 2000.00 EGP من بطاقة ميزة ماكينة الصراف الآلي ATM186 يوم 22/10/26 المتاح 8200.00 EGP",
  },
  {
    label: "OTP / Non-Tx (Should Ignore)",
    sender: "NBE-SMS",
    body: "كود التحقق OTP هو 482910 لإتمام عملية بمبلغ 650.00 EGP. لا تشارك الكود مع أي شخص.",
  },
];

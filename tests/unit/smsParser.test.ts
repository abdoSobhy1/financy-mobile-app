import {
  isBankSender,
  isAtmWithdrawal,
  parseSmsTransaction,
  parseAtmTransferSms,
  detectNonTransactionReason,
  recognizeOfflineEntity,
} from "../../src/features/sms/services/smsParser";
import { normalizeAiSmsOutput } from "../../src/features/sms/services/aiSmsAnalyzer";
import { DEFAULT_SMS_CONFIG, SmsDetectorConfig } from "../../src/features/sms/services/smsConfigService";
import type { WalletAccount } from "../../src/shared/types";

function assertStrictEqual(actual: any, expected: any, message?: string) {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed! Expected: ${expected}, Got: ${actual}. ${message || ""}`
    );
  }
}

console.log("\nRunning smsParser unit tests...\n");

// Test 1: Bank sender recognition
{
  assertStrictEqual(isBankSender("BANK-ALAHLY"), true, "Should recognize BANK-ALAHLY");
  assertStrictEqual(isBankSender("CIB"), true, "Should recognize CIB");
  assertStrictEqual(isBankSender("VodafoneCash"), true, "Should recognize Vodafone");
  assertStrictEqual(isBankSender("RandomFriend"), false, "Should reject non-bank sender");
  console.log("✓ Test 1: Bank sender recognition passed");
}

// Test 2: Card purchase expense parsing & balance stripping
{
  const sms =
    "تم خصم 450.50 EGP من بطاقة ماستركارد عند CARREFOUR يوم 22/10/26 المتاح 12500.00 EGP";
  const parsed = parseSmsTransaction(sms, [
    { id: "cat_groceries", name: "Groceries" },
    { id: "cat_carrefour", name: "Carrefour" },
  ]);
  assertStrictEqual(parsed !== null, true);
  assertStrictEqual(parsed?.amount, 450.5);
  assertStrictEqual(parsed?.type, "expense");
  assertStrictEqual(parsed?.description, "CARREFOUR");
  assertStrictEqual(parsed?.categoryId, "cat_carrefour");
  console.log("✓ Test 2: Card purchase expense parsing passed");
}

// Test 3: Outgoing InstaPay transfer expense & Arabic-Indic digits
{
  const sms =
    "تم تنفيذ تحويل لحظي من حسابكم بمبلغ ١٢٠٠.٥٠ جم إلى AHMED MOHAMED رقم مرجعي 987654";
  const parsed = parseSmsTransaction(sms);
  assertStrictEqual(parsed !== null, true);
  assertStrictEqual(parsed?.amount, 1200.5);
  assertStrictEqual(parsed?.type, "expense");
  assertStrictEqual(parsed?.description, "تحويل إلى: AHMED MOHAMED");
  console.log("✓ Test 3: Outgoing transfer with Arabic-Indic digits passed");
}

// Test 4: Incoming transfer (income) vs merchant name containing 'موارد'
{
  const incomeSms =
    "تم إضافة تحويل لحظي لحسابكم بمبلغ 8500.00 جم من SALARY رقم مرجعي 112233";
  const parsedIncome = parseSmsTransaction(incomeSms);
  assertStrictEqual(parsedIncome?.type, "income");
  assertStrictEqual(parsedIncome?.amount, 8500);
  assertStrictEqual(parsedIncome?.description, "من: SALARY");

  const expenseAtMawared =
    "تم خصم 320 EGP من بطاقة فيزا عند شركة موارد للتجارة يوم 22/10/26";
  const parsedExpense = parseSmsTransaction(expenseAtMawared);
  assertStrictEqual(
    parsedExpense?.type,
    "expense",
    "'موارد' should not falsely trigger 'وارد' income keyword"
  );
  assertStrictEqual(parsedExpense?.amount, 320);
  console.log("✓ Test 4: Income detection & 'موارد' false-positive prevention passed");
}

// Test 5: ATM cash withdrawal filtering & custom toggle
{
  const atmSms =
    "عملية سحب نقدي بمبلغ 2000.00 EGP من ماكينة الصراف الآلي ATM186 يوم 22/10/26";
  assertStrictEqual(isAtmWithdrawal(atmSms), true);
  assertStrictEqual(parseSmsTransaction(atmSms), null, "ATM withdrawal should be ignored by default");

  const customConfig: SmsDetectorConfig = {
    ...DEFAULT_SMS_CONFIG,
    ignoreAtmWithdrawals: false,
  };
  const parsedWhenEnabled = parseSmsTransaction(
    atmSms,
    [],
    undefined,
    undefined,
    customConfig
  );
  assertStrictEqual(parsedWhenEnabled !== null, true);
  assertStrictEqual(parsedWhenEnabled?.amount, 2000);
  console.log("✓ Test 5: ATM cash withdrawal filtering & custom toggle passed");
}

// Test 6: OTP / Declined / Promo anti-noise filtering
{
  const otpSms = "كود التحقق OTP هو 482910 لإتمام عملية بمبلغ 650.00 EGP. لا تشارك الكود مع أحد.";
  const declinedSms = "تم رفض عملية بمبلغ 300.00 EGP لعدم كفاية الرصيد.";
  const promoSms = "احصل على كاش باك 200 جنيه عند التسوق ببطاقتك هذا الأسبوع!";
  assertStrictEqual(detectNonTransactionReason(otpSms) !== null, true, "OTP must be rejected");
  assertStrictEqual(parseSmsTransaction(otpSms), null, "OTP must never create a transaction");
  assertStrictEqual(detectNonTransactionReason(declinedSms) !== null, true, "Declined must be rejected");
  assertStrictEqual(parseSmsTransaction(declinedSms), null, "Declined tx must return null");
  assertStrictEqual(detectNonTransactionReason(promoSms) !== null, true, "Promo must be rejected");
  assertStrictEqual(parseSmsTransaction(promoSms), null, "Promo must return null");
  console.log("✓ Test 6: OTP / Declined / Promo filtering passed");
}

// Test 7: ATM cash withdrawal -> Bank/Card to Cash Transfer proposal + offline entity recognition
{
  const wallets: WalletAccount[] = [
    { id: "default_cash", name: "Cash", type: "cash", icon: "cash", color: "teal", initialBalance: 0, createdAt: "" },
    { id: "w_debit_meza", name: "Debit meza", type: "card", icon: "card", color: "blue", initialBalance: 0, createdAt: "" },
    { id: "w_prepaid_meza", name: "Prepaid meza", type: "card", icon: "card", color: "purple", initialBalance: 0, createdAt: "" },
  ];
  const atmSms = "عملية سحب نقدي بمبلغ 2000.00 EGP من بطاقة ميزة الخصم المباشر ماكينة ATM186 يوم 22/10/26 المتاح 8200.00 EGP";
  const atmTransfer = parseAtmTransferSms("NBE", atmSms, wallets, DEFAULT_SMS_CONFIG);
  assertStrictEqual(atmTransfer !== null, true, "ATM transfer should be proposed");
  assertStrictEqual(atmTransfer?.type, "transfer", "ATM must be proposed as transfer");
  assertStrictEqual(atmTransfer?.amount, 2000, "ATM amount should be 2000");
  assertStrictEqual(atmTransfer?.accountId, "w_debit_meza", "Should match Debit meza wallet");
  assertStrictEqual(atmTransfer?.toAccountId, "default_cash", "Should transfer into Cash wallet");
  assertStrictEqual(atmTransfer?.isAtmWithdrawal, true, "Should flag isAtmWithdrawal");

  const entity = recognizeOfflineEntity("تم خصم 150 EGP عند FAWRY*ORANGE EGYPT");
  assertStrictEqual(entity.entityName, "أورنج", "Should recognize Orange Egypt entity");
  console.log("✓ Test 7: ATM transfer proposal & offline entity recognition passed");
}

// Test 8: AI SMS output normalizer (ATM transfer, merchant/service recognition, OTP rejection)
{
  const wallets: WalletAccount[] = [
    { id: "default_cash", name: "Cash", type: "cash", icon: "cash", color: "teal", initialBalance: 0, createdAt: "" },
    { id: "w_debit_meza", name: "Debit meza", type: "card", icon: "card", color: "blue", initialBalance: 0, createdAt: "" },
  ];
  const categories = [
    { id: "cat_telecom", name: "فواتير واتصالات", type: "expense" },
  ];

  const aiMerchant = normalizeAiSmsOutput(
    {
      isFinancialTransaction: true,
      kind: "expense",
      amount: 250,
      entityName: "أورنج",
      serviceType: "شحن وفواتير اتصالات",
      description: "أورنج - فاتورة موبايل",
      categoryId: "cat_telecom",
      sourceWalletId: "w_debit_meza",
      confidence: 0.97,
    },
    {
      sender: "BANK-ALAHLY",
      body: "تم خصم 250 EGP عند FAWRY*ORANGE",
      referenceDate: new Date(),
      categories,
      wallets,
      config: DEFAULT_SMS_CONFIG,
    },
  );
  assertStrictEqual(aiMerchant.transaction?.type, "expense");
  assertStrictEqual(aiMerchant.transaction?.entityName, "أورنج");
  assertStrictEqual(aiMerchant.transaction?.serviceType, "شحن وفواتير اتصالات");
  assertStrictEqual(aiMerchant.transaction?.accountId, "w_debit_meza");
  assertStrictEqual(aiMerchant.transaction?.categoryId, "cat_telecom");
  assertStrictEqual(aiMerchant.transaction?.parsedByAI, true);

  const aiAtm = normalizeAiSmsOutput(
    {
      isFinancialTransaction: true,
      kind: "atm_withdrawal",
      amount: 1500,
      entityName: "سحب ATM (الأهلي)",
      serviceType: "سحب نقدي من ATM",
      sourceWalletId: "w_debit_meza",
      destinationWalletId: "default_cash",
      confidence: 0.98,
    },
    {
      sender: "NBE",
      body: "سحب نقدي 1500 EGP من ATM",
      referenceDate: new Date(),
      categories,
      wallets,
      config: DEFAULT_SMS_CONFIG,
    },
  );
  assertStrictEqual(aiAtm.transaction?.type, "transfer");
  assertStrictEqual(aiAtm.transaction?.accountId, "w_debit_meza");
  assertStrictEqual(aiAtm.transaction?.toAccountId, "default_cash");

  const aiRejected = normalizeAiSmsOutput(
    {
      isFinancialTransaction: false,
      rejectionReason: "OTP verification code",
    },
    {
      sender: "NBE",
      body: "Your OTP is 123456",
      referenceDate: new Date(),
      categories,
      wallets,
      config: DEFAULT_SMS_CONFIG,
    },
  );
  assertStrictEqual(aiRejected.transaction, null);
  assertStrictEqual(aiRejected.rejectedReason, "OTP verification code");
  console.log("✓ Test 8: AI SMS output normalizer passed");
}

// Test 9: InstaPay push notifications (sent, received, payment request rejection)
{
  const sentNotif = "InstaPay — You have sent 850.00 EGP to AHMED ALI via InstaPay";
  const parsedSent = parseSmsTransaction(sentNotif);
  assertStrictEqual(parsedSent?.type, "expense", "InstaPay sent must be expense");
  assertStrictEqual(parsedSent?.amount, 850, "InstaPay sent amount mismatch");
  assertStrictEqual(parsedSent?.description, "تحويل إلى: AHMED ALI", "InstaPay recipient mismatch");

  const receivedNotif = "إنستاباي — تم استلام مبلغ 1500.00 جم من محمد حسن عبر إنستاباي";
  const parsedReceived = parseSmsTransaction(receivedNotif);
  assertStrictEqual(parsedReceived?.type, "income", "InstaPay received must be income");
  assertStrictEqual(parsedReceived?.amount, 1500, "InstaPay received amount mismatch");
  assertStrictEqual(parsedReceived?.description, "من: محمد حسن", "InstaPay sender mismatch");

  const requestNotif = "InstaPay — Payment request of 500 EGP from OMAR KHALED";
  assertStrictEqual(parseSmsTransaction(requestNotif), null, "InstaPay payment request must be ignored");
  const arRequestNotif = "إنستاباي — لديك طلب دفع بمبلغ 400 جم من سارة";
  assertStrictEqual(parseSmsTransaction(arRequestNotif), null, "Arabic payment request must be ignored");
  console.log("✓ Test 9: InstaPay push notification parsing & request filtering passed");
}

console.log("\nAll smsParser unit tests passed successfully! 🎉");

import assert from "node:assert/strict";
import {
  buildFinancialContext,
  getBillingCycleRangeForFilter,
} from "../../src/features/analysis/model/financialContextBuilder";
import {
  clearAiAnalysisCache,
  getCachedAiAnalysis,
  parseAiAnalysisResponse,
  saveCachedAiAnalysis,
} from "../../src/features/analysis/services/aiAnalysisService";
import type {
  Budget,
  Category,
  Debt,
  DebtPayment,
  Transaction,
  WalletAccount,
} from "../../src/shared/types";

async function run() {
  console.log("Running aiAnalysis unit tests...");

  const wallets: WalletAccount[] = [
    {
      id: "w_cash",
      name: "Cash",
      type: "cash",
      icon: "cash-outline",
      color: "teal",
      initialBalance: 1000,
      isSecret: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "w_secret",
      name: "Emergency Vault",
      type: "cash",
      icon: "lock-closed-outline",
      color: "gray",
      initialBalance: 50000,
      isSecret: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];

  const categories: Category[] = [
    {
      id: "cat_salary",
      name: "Salary",
      type: "income",
      entryCount: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "cat_food",
      name: "Food",
      type: "expense",
      entryCount: 4,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "cat_tech",
      name: "Electronics",
      type: "expense",
      entryCount: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: 1,
    },
  ];

  const budgets: Budget[] = [
    {
      id: "b_food",
      name: "Monthly Food",
      amount: 1000,
      currentBalance: 0,
      categoryId: "cat_food",
      resetDay: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      syncUpdatedAt: 1,
    },
  ];

  const debts: Debt[] = [
    {
      id: "d_installment",
      name: "CIB Installment",
      type: "i_owe",
      totalAmount: 12000,
      currentBalance: 9000,
      minimumPayment: 1000,
      dueDate: "2026-12-20T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      syncUpdatedAt: 1,
    },
  ];

  const debtPayments: DebtPayment[] = [
    {
      id: "dp_1",
      debtId: "d_installment",
      amount: 3000,
      date: "2026-11-20T00:00:00.000Z",
      paymentDate: "2026-11-20T00:00:00.000Z",
      principal: 3000,
      interest: 0,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: 1,
    },
  ];

  const transactions: Transaction[] = [
    {
      id: "t_salary",
      amount: 10000,
      type: "income",
      categoryId: "cat_salary",
      accountId: "w_cash",
      description: "Monthly salary",
      date: "2026-12-01T10:00:00.000Z",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "t_food_1",
      amount: 200,
      type: "expense",
      categoryId: "cat_food",
      budgetId: "b_food",
      accountId: "w_cash",
      description: "Groceries",
      date: "2026-12-02T10:00:00.000Z",
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "t_food_2",
      amount: 250,
      type: "expense",
      categoryId: "cat_food",
      budgetId: "b_food",
      accountId: "w_cash",
      description: "Supermarket",
      date: "2026-12-04T10:00:00.000Z",
      createdAt: "2026-12-04T10:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "t_food_3",
      amount: 300,
      type: "expense",
      categoryId: "cat_food",
      budgetId: "b_food",
      accountId: "w_cash",
      description: "Dinner",
      date: "2026-12-06T10:00:00.000Z",
      createdAt: "2026-12-06T10:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "t_anomaly",
      amount: 3500,
      type: "expense",
      categoryId: "cat_tech",
      accountId: "w_cash",
      description: "New Monitor",
      date: "2026-12-08T10:00:00.000Z",
      createdAt: "2026-12-08T10:00:00.000Z",
      updatedAt: 1,
    },
    // Secret wallet expense (excluded by default)
    {
      id: "t_secret",
      amount: 4000,
      type: "expense",
      categoryId: "cat_tech",
      accountId: "w_secret",
      description: "Secret purchase",
      date: "2026-12-09T10:00:00.000Z",
      createdAt: "2026-12-09T10:00:00.000Z",
      updatedAt: 1,
    },
    // Transfer & Balance adjustment (always excluded from spending totals)
    {
      id: "t_transfer",
      amount: 500,
      type: "transfer",
      accountId: "w_cash",
      toAccountId: "w_secret",
      description: "Transfer to vault",
      date: "2026-12-09T11:00:00.000Z",
      createdAt: "2026-12-09T11:00:00.000Z",
      updatedAt: 1,
    },
    {
      id: "t_adjust",
      amount: 999,
      type: "expense",
      accountId: "w_cash",
      description: "Balance adjustment",
      date: "2026-12-09T12:00:00.000Z",
      createdAt: "2026-12-09T12:00:00.000Z",
      updatedAt: 1,
    },
    // Previous month expense for delta calculation
    {
      id: "t_prev_food",
      amount: 500,
      type: "expense",
      categoryId: "cat_food",
      accountId: "w_cash",
      description: "Last month groceries",
      date: "2026-11-15T10:00:00.000Z",
      createdAt: "2026-11-15T10:00:00.000Z",
      updatedAt: 1,
    },
  ];

  // Test 1: Secret Vaults excluded by default, accurate totals & anomaly detection
  const snapshotExcluded = buildFinancialContext({
    periodLabel: "This Month",
    startDate: new Date(2026, 11, 1, 0, 0, 0),
    endDate: new Date(2026, 11, 31, 23, 59, 59),
    transactions,
    categories,
    budgets,
    debts,
    debtPayments,
    wallets,
    currency: "EGP",
    billingPeriodStartDay: 25,
    includeSecretVaults: false,
    referenceDate: new Date(2026, 11, 10, 12, 0, 0),
  });

  assert.equal(snapshotExcluded.summary.totalIncome, 10000);
  assert.equal(snapshotExcluded.summary.totalExpenses, 4250);
  assert.equal(snapshotExcluded.summary.netCashFlow, 5750);
  assert.equal(snapshotExcluded.summary.savingsRatePercent, 57.5);
  assert.equal(snapshotExcluded.privacy.excludedSecretWalletCount, 1);
  assert.equal(snapshotExcluded.wallets.items.length, 1);
  assert.equal(snapshotExcluded.debts.totalIOweRemaining, 9000);
  assert.equal(snapshotExcluded.budgets[0].used, 750);
  assert.equal(snapshotExcluded.budgets[0].status, "under");
  assert.equal(snapshotExcluded.detectedAnomalies.length, 1);
  assert.equal(snapshotExcluded.detectedAnomalies[0].description, "New Monitor");
  assert.equal(
    snapshotExcluded.topExpenseCategories.find((c) => c.name === "Food")?.changePercent,
    50,
  );
  console.log("✓ Test 1: buildFinancialContext excludes secret vaults, transfers, and computes exact totals & anomalies");

  // Test 2: Including Secret Vaults changes totals, wallet list, and dataFingerprint
  const snapshotIncluded = buildFinancialContext({
    periodLabel: "This Month",
    startDate: new Date(2026, 11, 1, 0, 0, 0),
    endDate: new Date(2026, 11, 31, 23, 59, 59),
    transactions,
    categories,
    budgets,
    debts,
    debtPayments,
    wallets,
    currency: "EGP",
    includeSecretVaults: true,
    referenceDate: new Date(2026, 11, 10, 12, 0, 0),
  });

  assert.equal(snapshotIncluded.summary.totalExpenses, 8250);
  assert.equal(snapshotIncluded.wallets.items.length, 2);
  assert.notEqual(snapshotExcluded.dataFingerprint, snapshotIncluded.dataFingerprint);
  console.log("✓ Test 2: includeSecretVaults updates snapshot totals and dataFingerprint");

  // Test 2b (B1): archived wallets stay in AI totals like the dashboard —
  // period history counts and the archived balance is in totalLiquidBalance.
  const snapshotArchived = buildFinancialContext({
    periodLabel: "This Month",
    startDate: new Date(2026, 11, 1, 0, 0, 0),
    endDate: new Date(2026, 11, 31, 23, 59, 59),
    transactions: [
      ...transactions,
      {
        id: "t_archived_spend",
        amount: 300,
        type: "expense",
        categoryId: "cat_food",
        accountId: "w_archived",
        description: "Archived wallet spend",
        date: "2026-12-09T10:00:00.000Z",
        createdAt: "2026-12-09T10:00:00.000Z",
        updatedAt: 1,
      },
    ],
    categories,
    budgets,
    debts,
    debtPayments,
    wallets: [
      ...wallets,
      {
        id: "w_archived",
        name: "Old Bank",
        type: "bank",
        icon: "business-outline",
        color: "blue",
        initialBalance: 2000,
        isSecret: false,
        archived: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "w_deleted_secret",
        name: "Gone Vault",
        type: "cash",
        icon: "lock-closed-outline",
        color: "gray",
        initialBalance: 7777,
        isSecret: true,
        archived: false,
        deleted: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: 1,
      },
    ],
    currency: "EGP",
    billingPeriodStartDay: 25,
    includeSecretVaults: false,
    referenceDate: new Date(2026, 11, 10, 12, 0, 0),
  });
  assert.equal(
    snapshotArchived.summary.totalExpenses,
    snapshotExcluded.summary.totalExpenses + 300,
    "Archived wallet history counts in AI period totals",
  );
  const archivedItem = snapshotArchived.wallets.items.find((w) => w.name === "Old Bank");
  assert.ok(archivedItem, "Archived wallet listed in AI wallet snapshot");
  assert.equal(archivedItem.archived, true);
  assert.equal(archivedItem.balance, 1700, "Archived balance = initial 2000 - 300 spend");
  assert.equal(
    snapshotArchived.wallets.totalLiquidBalance,
    snapshotExcluded.wallets.totalLiquidBalance + 1700,
    "Archived balance included in AI totalLiquidBalance (matches dashboard net worth)",
  );
  assert.ok(
    !snapshotArchived.wallets.items.some((w) => w.name === "Gone Vault"),
    "Deleted secret wallet never listed",
  );
  console.log("✓ Test 2b: archived wallets included in AI context totals (B1)");

  // Test 3: parseAiAnalysisResponse handles fenced JSON & clamps fields safely
  const parsed = parseAiAnalysisResponse(
    `\`\`\`json
    {
      "healthStatus": "healthy",
      "healthScore": 142,
      "headline": "معدل ادخار ممتاز هذا الشهر",
      "summary": "وفّرت 57.5% من دخلك حتى الآن.",
      "forecastNote": "معدل الصرف اليومي متوازن.",
      "insights": [
        { "title": "مصروف غير معتاد", "detail": "شراء شاشة بـ 3,500 EGP يمثل الجزء الأكبر.", "tone": "warning", "metric": "3,500 EGP" },
        { "title": "فائض إيجابي", "detail": "صافي التدفق النقدي +5,750 EGP.", "tone": "unknown_tone" }
      ],
      "actionItems": ["خصص 1,000 EGP لقسط CIB قبل 20 ديسمبر."]
    }
    \`\`\``,
    {
      periodLabel: "This Month",
      language: "ar",
      includeSecretVaults: false,
      dataFingerprint: snapshotExcluded.dataFingerprint,
    },
  );

  assert.equal(parsed.healthScore, 100);
  assert.equal(parsed.healthStatus, "healthy");
  assert.equal(parsed.insights.length, 2);
  assert.equal(parsed.insights[0].tone, "warning");
  assert.equal(parsed.insights[1].tone, "tip");
  assert.equal(parsed.actionItems.length, 1);
  console.log("✓ Test 3: parseAiAnalysisResponse safely parses fenced JSON and sanitizes scores/tones");

  // Test 4: Local offline cache persistence & scoping
  await clearAiAnalysisCache();
  await saveCachedAiAnalysis(parsed);
  const cachedAr = await getCachedAiAnalysis("This Month", "ar", false);
  const cachedEn = await getCachedAiAnalysis("This Month", "en", false);
  const cachedSecret = await getCachedAiAnalysis("This Month", "ar", true);

  assert.equal(cachedAr?.headline, parsed.headline);
  assert.equal(cachedEn, null);
  assert.equal(cachedSecret, null);
  await clearAiAnalysisCache();
  console.log("✓ Test 4: Offline analysis cache scopes cleanly by period, language, and secret vault flag");

  // Test 5: Payday billing cycle alignment (e.g., billingPeriodStartDay = 28 on Dec 1 includes Nov 29 salary)
  const dec1 = new Date(2026, 11, 1, 12, 0, 0);
  const paydayRange = getBillingCycleRangeForFilter("This Month", 28, dec1);
  assert.equal(paydayRange.startDate.getMonth(), 10); // November
  assert.equal(paydayRange.startDate.getDate(), 28);
  assert.equal(paydayRange.endDate.getMonth(), 11); // December
  assert.equal(paydayRange.endDate.getDate(), 27);

  const nov29SalarySnapshot = buildFinancialContext({
    periodLabel: "This Month",
    startDate: paydayRange.startDate,
    endDate: paydayRange.endDate,
    transactions: [
      {
        id: "sal_nov29",
        amount: 18000,
        type: "income",
        categoryId: "cat_salary",
        accountId: "w_cash",
        description: "المرتب",
        date: "2026-11-29T10:00:00.000Z",
        createdAt: "2026-11-29T10:00:00.000Z",
        updatedAt: 1,
      },
      {
        id: "exp_dec1",
        amount: 1089,
        type: "expense",
        categoryId: "cat_food",
        accountId: "w_cash",
        description: "أكل",
        date: "2026-12-01T10:00:00.000Z",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: 1,
      },
    ],
    categories,
    budgets: [],
    debts: [],
    debtPayments: [],
    wallets,
    currency: "EGP",
    billingPeriodStartDay: 28,
    includeSecretVaults: false,
    referenceDate: dec1,
  });
  assert.equal(nov29SalarySnapshot.summary.totalIncome, 18000);
  assert.equal(nov29SalarySnapshot.summary.totalExpenses, 1089);
  assert.equal(nov29SalarySnapshot.period.daysUntilPayday, 27);
  console.log("✓ Test 5: Payday billing cycle includes Nov 29 salary inside Dec 1 current cycle");

  console.log("All aiAnalysis unit tests passed successfully! ✨");
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

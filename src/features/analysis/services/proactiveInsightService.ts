import AsyncStorage from "@react-native-async-storage/async-storage";
import { endOfDay, startOfDay, subDays } from "date-fns";
import { DatabaseManager } from "../../../infrastructure/database";
import { db } from "../../../infrastructure/database/repositories";
import {
  calculateSafeToSpend,
  fromMinorUnits,
  getDateRangeForBillingPeriod,
  normalizeMoney,
  subtractMoney,
  sumMoney,
} from "../../../shared/utils";

export type ProactiveInsightType =
  | "payday_forecast"
  | "budget_pacing"
  | "spending_anomaly"
  | "upcoming_obligation"
  | "safe_to_spend_change";

export interface ProactiveInsight {
  type: ProactiveInsightType;
  titleAr: string;
  messageAr: string;
  metricValue: number;
  sourceLabelAr: string;
  dateKey: string;
}

const LAST_INSIGHT_DATE_KEY = "@financy_last_proactive_insight_date";

function getLocalDateKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export async function getDismissedInsightTypes(): Promise<Set<ProactiveInsightType>> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const rows = (await database.getAllAsync(
    "SELECT insight_type FROM dismissed_insights",
  )) as Array<{ insight_type: string }>;
  return new Set(rows.map((r) => r.insight_type as ProactiveInsightType));
}

export async function dismissInsightForever(type: ProactiveInsightType): Promise<void> {
  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  await database.runAsync(
    "INSERT OR REPLACE INTO dismissed_insights (insight_type, dismissed_at) VALUES (?, ?)",
    [type, Date.now()],
  );
}

/**
 * Computes at most ONE honest, data-backed Arabic insight per day locally from SQLite aggregates.
 * Secret and archived wallets are strictly excluded. Zero guilt language.
 */
export async function computeDailyProactiveInsight(
  now: Date = new Date(),
  options?: { ignoreDailyCap?: boolean },
): Promise<ProactiveInsight | null> {
  const dateKey = getLocalDateKey(now);
  if (!options?.ignoreDailyCap) {
    const lastShown = await AsyncStorage.getItem(LAST_INSIGHT_DATE_KEY).catch(() => null);
    if (lastShown === dateKey) return null;
  }

  await DatabaseManager.getInstance().init();
  const database = DatabaseManager.getInstance().getDatabase();
  const [settings, wallets, budgets, dismissed] = await Promise.all([
    db.settings.getSettings().catch(() => null),
    db.wallets.getAllWallets(),
    db.budgets.getAllBudgets(),
    getDismissedInsightTypes(),
  ]);

  const billingStartDay = settings?.billingPeriodStartDay ?? 1;
  const range = getDateRangeForBillingPeriod(billingStartDay, now);
  const prevRange = getDateRangeForBillingPeriod(billingStartDay, subDays(range.start, 1));
  const activeBudgets = budgets.filter((b) => b && !b.deleted);

  const agg = await db.transactions.getDashboardAggregates({
    startIso: range.start.toISOString(),
    endIso: range.end.toISOString(),
    prevStartIso: prevRange.start.toISOString(),
    prevEndIso: prevRange.end.toISOString(),
    todayStartIso: startOfDay(now).toISOString(),
    todayEndIso: endOfDay(now).toISOString(),
    wallets,
    budgets: activeBudgets.map((b) => ({ id: b.id, categoryId: b.categoryId, deleted: b.deleted })),
  });

  const daysElapsed = Math.max(
    1,
    Math.ceil((now.getTime() - range.start.getTime()) / (1000 * 60 * 60 * 24)),
  );
  const daysLeft = Math.max(
    1,
    Math.ceil((range.end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)),
  );
  const totalBudget = sumMoney(activeBudgets, (b) => b.amount);
  const safe = calculateSafeToSpend({
    totalBudget,
    budgetedExpenses: agg.budgetedExpenses,
    netBalance: agg.balance,
    daysLeftInPeriod: daysLeft,
  });

  let insight: ProactiveInsight | null = null;

  // 1. Payday forecast (only when budget is configured & burn rate will run out early)
  if (!insight && !dismissed.has("payday_forecast") && totalBudget > 0 && agg.budgetedExpenses > 0 && daysLeft >= 3) {
    const dailyBurn = normalizeMoney(agg.budgetedExpenses / daysElapsed);
    if (dailyBurn > 0 && safe.remainingBudget > 0) {
      const daysUntilDepleted = Math.floor(safe.remainingBudget / dailyBurn);
      const daysEarly = daysLeft - daysUntilDepleted;
      if (daysEarly >= 2) {
        insight = {
          type: "payday_forecast",
          titleAr: "توقع نهاية الدورة",
          messageAr: `لو كملت على نفس المعدل (${Math.round(dailyBurn)} ج/يوم) الميزانية هتخلص قبل القبض بـ ${daysEarly} أيام. الآمن يومياً دلوقتي ${Math.round(safe.dailySafeToSpend)} ج.`,
          metricValue: daysEarly,
          sourceLabelAr: `بناءً على صرف ${Math.round(agg.budgetedExpenses)} ج من أصل ${Math.round(totalBudget)} ج خلال ${daysElapsed} يوم`,
          dateKey,
        };
      }
    }
  }

  // 2. Budget category pacing
  if (!insight && !dismissed.has("budget_pacing")) {
    for (const b of activeBudgets) {
      if (b.amount <= 0) continue;
      const spent = agg.budgetSpentById[b.id] || 0;
      const pct = Math.round((spent / b.amount) * 100);
      if (pct >= 85 && daysLeft >= 4) {
        const rem = Math.max(0, subtractMoney(b.amount, spent));
        insight = {
          type: "budget_pacing",
          titleAr: `متابعة ميزانية ${b.name}`,
          messageAr: `ميزانية ${b.name} وصلت ${pct}% ولسه فاضل ${daysLeft} يوم في الدورة (متبقي ${Math.round(rem)} ج).`,
          metricValue: pct,
          sourceLabelAr: `مصروف ${Math.round(spent)} ج من حد ${Math.round(b.amount)} ج`,
          dateKey,
        };
        break;
      }
    }
  }

  // 3. Spending anomaly vs user's own rolling 28-day daily baseline (SQL, secret-excluded)
  if (!insight && !dismissed.has("spending_anomaly") && agg.todayExpenses >= 200) {
    const baselineStart = subDays(startOfDay(now), 28).toISOString();
    const yesterdayEnd = endOfDay(subDays(now, 1)).toISOString();
    const baseRow = (await database.getFirstAsync(
      `SELECT COALESCE(SUM(CAST(ROUND(t.amount * 100) AS INTEGER)), 0) AS total_minor,
              COUNT(DISTINCT substr(t.date, 1, 10)) AS active_days
       FROM transactions t
       WHERE COALESCE(t.deleted, 0) = 0
         AND t.type = 'expense'
         AND t.date >= ? AND t.date <= ?
         AND COALESCE(t.description, '') NOT LIKE 'Balance adjustment%'
         AND NOT EXISTS (
           SELECT 1 FROM wallets w
           WHERE w.id = COALESCE(NULLIF(t.account_id, ''), 'default_cash')
             AND (w.is_secret = 1 OR w.archived = 1 OR w.deleted = 1)
         )`,
      [baselineStart, yesterdayEnd],
    )) as { total_minor: number; active_days: number } | null;

    const activeDays = Number(baseRow?.active_days ?? 0);
    const baselineTotal = fromMinorUnits(Number(baseRow?.total_minor ?? 0));
    if (activeDays >= 5 && baselineTotal > 0) {
      const avgDaily = normalizeMoney(baselineTotal / activeDays);
      if (avgDaily > 0 && agg.todayExpenses >= avgDaily * 1.8) {
        const pctAbove = Math.round(((agg.todayExpenses - avgDaily) / avgDaily) * 100);
        insight = {
          type: "spending_anomaly",
          titleAr: "يوم صرف أعلى من المعتاد",
          messageAr: `مصاريف النهاردة (${Math.round(agg.todayExpenses)} ج) أعلى من متوسطك اليومي (${Math.round(avgDaily)} ج) بـ ${pctAbove}%.`,
          metricValue: agg.todayExpenses,
          sourceLabelAr: `متوسط آخر ${activeDays} يوم صرف (بدون المحافظ السرية)`,
          dateKey,
        };
      }
    }
  }

  // 4. Upcoming installment / debt due within 48h
  if (!insight && !dismissed.has("upcoming_obligation")) {
    const horizonIso = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
    const dueRow = (await database.getFirstAsync(
      `SELECT name, current_balance, minimum_payment, due_date
       FROM debts
       WHERE COALESCE(deleted, 0) = 0
         AND COALESCE(debt_type, 'i_owe') = 'i_owe'
         AND current_balance > 0
         AND due_date IS NOT NULL AND due_date != ''
         AND due_date >= ? AND due_date <= ?
       ORDER BY due_date ASC
       LIMIT 1`,
      [startOfDay(now).toISOString(), horizonIso],
    )) as { name: string; current_balance: number; minimum_payment: number | null; due_date: string } | null;

    if (dueRow) {
      const dueAmt = normalizeMoney(dueRow.minimum_payment || dueRow.current_balance);
      insight = {
        type: "upcoming_obligation",
        titleAr: "قسط قريب خلال ٤٨ ساعة",
        messageAr: `عندك قسط "${dueRow.name}" بمبلغ ${Math.round(dueAmt)} ج خلال ٤٨ ساعة. جاهز له ولا نراجع الميزانية؟`,
        metricValue: dueAmt,
        sourceLabelAr: `تاريخ الاستحقاق: ${String(dueRow.due_date).slice(0, 10)}`,
        dateKey,
      };
    }
  }

  // 5. Safe-to-spend status when close to payday
  if (!insight && !dismissed.has("safe_to_spend_change") && safe.dailySafeToSpend > 0 && daysLeft <= 5) {
    insight = {
      type: "safe_to_spend_change",
      titleAr: "ملخص ما قبل القبض",
      messageAr: `فاضل ${daysLeft} يوم على القبض وتقدر تصرف ${Math.round(safe.dailySafeToSpend)} ج يومياً بأمان.`,
      metricValue: safe.dailySafeToSpend,
      sourceLabelAr: `المتبقي ${Math.round(safe.remainingBudget)} ج ÷ ${daysLeft} أيام`,
      dateKey,
    };
  }

  if (insight && !options?.ignoreDailyCap) {
    await AsyncStorage.setItem(LAST_INSIGHT_DATE_KEY, dateKey).catch(() => {});
  }

  return insight;
}

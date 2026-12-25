import assert from "node:assert/strict";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NotificationService from "../../src/infrastructure/notifications/notificationService";

async function run() {
  await AsyncStorage.clear();
  const service = NotificationService.getInstance();

  // First overspent budget alert today should send
  const firstSend = await service.sendBudgetAlertNotification(
    "Food",
    "E£6,500",
    "E£6,000",
    108,
    "budget_food_1",
  );
  assert.equal(firstSend, true, "First alert for a budget today must send");

  // Second alert for the same budget on the same day must be suppressed
  const secondSend = await service.sendBudgetAlertNotification(
    "Food",
    "E£6,800",
    "E£6,000",
    113,
    "budget_food_1",
  );
  assert.equal(secondSend, false, "Duplicate alert for same budget on same day must be suppressed");

  // A different budget exceeding on the same day should still send once
  const otherBudgetSend = await service.sendBudgetAlertNotification(
    "Bills",
    "E£2,300",
    "E£2,000",
    115,
    "budget_bills_2",
  );
  assert.equal(otherBudgetSend, true, "First alert for a different budget today must send");

  // Simulate persisted state from yesterday -> today should allow sending again
  const yesterday = new Date(Date.now() - 86_400_000);
  const yKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`;
  await AsyncStorage.setItem(
    "budgetAlertNotificationsSentByDay",
    JSON.stringify({ date: yKey, ids: ["budget_food_1"] }),
  );
  // Reset in-memory date to simulate fresh app launch on a new day
  (service as any).sentBudgetAlertsDate = null;
  (service as any).sentBudgetAlertKeysToday = new Set();

  const nextDaySend = await service.sendBudgetAlertNotification(
    "Food",
    "E£6,900",
    "E£6,000",
    115,
    "budget_food_1",
  );
  assert.equal(nextDaySend, true, "Alert must send again on a new calendar day");

  console.log("budgetAlertsDailyGate.test.ts passed!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

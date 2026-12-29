import {
  handleWidgetQuickLog,
  handleWidgetUndo,
  syncWidgetSnapshot,
} from "./widgetDataService";
import NotificationService from "../../../infrastructure/notifications/notificationService";

export default async (taskData: any) => {
  try {
    const action = String(taskData?.action || "REFRESH").toUpperCase();
    if (action === "LOG_CASH") {
      await handleWidgetQuickLog({
        amount: taskData.amount,
        categoryId: taskData.categoryId,
        categoryName: taskData.categoryName,
        idempotencyKey: taskData.idempotencyKey,
      });
      return;
    }
    if (action === "UNDO") {
      if (taskData?.transactionId) {
        await handleWidgetUndo(String(taskData.transactionId));
      } else {
        await syncWidgetSnapshot();
      }
      return;
    }
    await syncWidgetSnapshot();
    // Replan discipline: ordinary widget refreshes are gated to once/day
    // inside replanSmartNudges; boot/timezone/time-set force a replan
    // (native refresh receiver sets forceReplan for those actions).
    await NotificationService.getInstance()
      .replanSmartNudges(new Date(), { force: Boolean(taskData?.forceReplan) })
      .catch(() => {});
  } catch (error) {
    console.error("[WidgetHeadlessTask] Error:", error);
  }
};

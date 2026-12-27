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
    // Morning/date rollover, reboot, and timezone changes also replan fresh nudges in background
    await NotificationService.getInstance().replanSmartNudges().catch(() => {});
  } catch (error) {
    console.error("[WidgetHeadlessTask] Error:", error);
  }
};

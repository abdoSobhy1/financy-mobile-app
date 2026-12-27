import {
  handleWidgetQuickLog,
  handleWidgetUndo,
  syncWidgetSnapshot,
} from "./widgetDataService";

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
  } catch (error) {
    console.error("[WidgetHeadlessTask] Error:", error);
  }
};

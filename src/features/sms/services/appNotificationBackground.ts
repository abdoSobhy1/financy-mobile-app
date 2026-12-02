import { processIncomingAppNotification } from "./smsService";

export default async (taskData: any) => {
  try {
    if (!taskData) return;
    await processIncomingAppNotification({
      packageName: taskData.packageName,
      appLabel: taskData.appLabel,
      title: taskData.title,
      body: taskData.body,
      timestamp: taskData.timestamp,
    });
  } catch (e) {
    console.error("[AppNotificationHeadlessTask] Error:", e);
  }
};

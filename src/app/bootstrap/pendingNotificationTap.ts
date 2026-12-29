import * as Notifications from "expo-notifications";
import { db } from "../../infrastructure/database/repositories";
import {
  clearSmsTransaction,
  retrieveSmsTransaction,
} from "../../features/sms/services/smsService";
import {
  getPendingProposalStatus,
  listPendingProposals,
} from "../../features/transactions/services/learningRulesService";
import { mapPendingProposalsToVerifyEntries } from "../../features/transactions/services/pendingCaptureService";

export type PendingNotificationTapOutcome =
  | "opened_pending_verify"
  | "opened_manual_add"
  | "dismissed_stale"
  | "noop";

/**
 * Handles tapping a `pending-review` or `sms-transaction` notification.
 * - If the referenced proposal was already approved or dismissed in-app, dismisses
 *   the stale notification and clears any leftover payload without opening any screen.
 * - For `pending-review` notifications, opens VoiceVerify when pending items exist,
 *   and dismisses/no-ops if the queue is empty (NEVER falls through to prefilled manual-add).
 * - Only falls back to prefilled manual AddTransaction for genuine fallback/non-pending
 *   `sms-transaction` notifications whose proposal has not already been resolved.
 */
export async function handlePendingOrSmsNotificationTap(params: {
  requestNotifId?: string | null;
  data: any;
  navigateToPendingVerify: (entries: any[]) => void;
  navigateToManualAdd: (tx: any) => void;
  dismissNotification?: (notifId: string) => Promise<void>;
}): Promise<PendingNotificationTapOutcome> {
  const {
    requestNotifId,
    data,
    navigateToPendingVerify,
    navigateToManualAdd,
    dismissNotification,
  } = params;

  if (data?.type !== "pending-review" && data?.type !== "sms-transaction") {
    return "noop";
  }

  // Sandbox test notifications are previews: tapping one must never open
  // manual-add (saving it taught rules and burned dedupe claims).
  if (data?.simulated) {
    const simPayloadId = data?.smsNotifId ? String(data.smsNotifId) : null;
    if (simPayloadId) await clearSmsTransaction(simPayloadId).catch(() => {});
    if (requestNotifId) {
      await clearSmsTransaction(requestNotifId).catch(() => {});
      if (dismissNotification) {
        await dismissNotification(requestNotifId).catch(() => {});
      } else {
        await Notifications.dismissNotificationAsync?.(requestNotifId).catch(() => {});
      }
    }
    return "dismissed_stale";
  }

  const payloadNotifId =
    data?.smsNotifId && data.smsNotifId !== "pending"
      ? String(data.smsNotifId)
      : null;
  const proposalId = data?.proposalId ? String(data.proposalId) : null;

  const dismissStale = async () => {
    if (payloadNotifId) await clearSmsTransaction(payloadNotifId).catch(() => {});
    if (requestNotifId) {
      await clearSmsTransaction(requestNotifId).catch(() => {});
      if (dismissNotification) {
        await dismissNotification(requestNotifId).catch(() => {});
      } else {
        await Notifications.dismissNotificationAsync?.(requestNotifId).catch(() => {});
      }
    }
  };

  // Guard 1: If this notification belongs to a proposal that was already confirmed
  // or dismissed in-app, dismiss and no-op (prevents duplicate manual-add or stale open).
  if (proposalId) {
    const status = await getPendingProposalStatus(proposalId).catch(() => null);
    if (status === "approved" || status === "dismissed") {
      await dismissStale();
      return "dismissed_stale";
    }
  }

  // Pending Review notifications (or non-fallback SMS notifications) open the Pending queue.
  if (!data?.fallbackManualAdd) {
    const [proposals, allBudgets] = await Promise.all([
      listPendingProposals().catch(() => []),
      db.budgets.getAllBudgets().catch(() => []),
    ]);
    if (proposals.length > 0) {
      if (payloadNotifId) await clearSmsTransaction(payloadNotifId).catch(() => {});
      if (requestNotifId) await clearSmsTransaction(requestNotifId).catch(() => {});
      const entries = mapPendingProposalsToVerifyEntries(proposals, allBudgets);
      navigateToPendingVerify(entries);
      return "opened_pending_verify";
    }

    // A `pending-review` notification whose queue is now empty is stale — dismiss & no-op.
    if (data?.type === "pending-review") {
      await dismissStale();
      return "dismissed_stale";
    }
  }

  // Manual-add prefill fallback (only for fallbackManualAdd or non-pending sms-transaction).
  let tx = payloadNotifId ? await retrieveSmsTransaction(payloadNotifId) : null;
  if (!tx && requestNotifId) {
    tx = await retrieveSmsTransaction(requestNotifId);
  }
  if (!tx) {
    await dismissStale();
    return "noop";
  }
  if ((tx as any).simulated) {
    await dismissStale();
    return "dismissed_stale";
  }

  // Guard 2: Even if a legacy sms_tx_* payload carried a proposalId that is already resolved,
  // never open prefilled manual-add for it.
  if (tx.proposalId) {
    const txPropStatus = await getPendingProposalStatus(String(tx.proposalId)).catch(
      () => null,
    );
    if (txPropStatus === "approved" || txPropStatus === "dismissed") {
      await dismissStale();
      return "dismissed_stale";
    }
  }

  if (payloadNotifId) await clearSmsTransaction(payloadNotifId).catch(() => {});
  if (requestNotifId) await clearSmsTransaction(requestNotifId).catch(() => {});
  navigateToManualAdd(tx);
  return "opened_manual_add";
}

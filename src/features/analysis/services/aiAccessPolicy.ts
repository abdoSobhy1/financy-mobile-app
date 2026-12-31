import type { User } from "../../../shared/types";
import { getAIConfigStatus } from "../../../infrastructure/ai/aiConfigService";
import { getFirebaseAuth } from "../../../infrastructure/firebase/client";
import { authService } from "../../auth/services/authService";
import { isInfiniteOcrUserSync } from "../../receipts/services/ocrRateLimitService";

export type AiAccessDeniedReason =
  | "ok"
  | "guest"
  | "unauthenticated"
  | "not_configured";

export interface AiAccessInput {
  user: Pick<User, "uid" | "isGuest"> | null | undefined;
  hasCustomKey: boolean;
  hasHostedGateway: boolean;
  isOwner?: boolean;
  firebaseIsAnonymous?: boolean;
}

export interface AiAccessDecision {
  canUseAi: boolean;
  isGuest: boolean;
  reason: AiAccessDeniedReason;
}

export function isGuestOrUnauthenticatedUser(
  user: Pick<User, "uid" | "isGuest"> | null | undefined,
): boolean {
  if (!user) return true;
  if (user.isGuest === true) return true;
  if (!user.uid || user.uid === "guest") return true;
  return false;
}

/**
 * Single authoritative AI access policy used across every UI entry, screen guard,
 * Live Voice start, and background AI daily message generation.
 *
 * Rules:
 * - Guest / anonymous / unauthenticated users can NEVER access AI.
 * - Real signed-in accounts can access AI whenever hosted gateway OR a custom
 *   API key OR owner status is available (explicitly decoupled from OCR quota).
 */
export function evaluateAiAccess(input: AiAccessInput): AiAccessDecision {
  const user = input.user;
  if (!user || !user.uid) {
    return { canUseAi: false, isGuest: false, reason: "unauthenticated" };
  }
  if (user.isGuest === true || user.uid === "guest" || input.firebaseIsAnonymous === true) {
    return { canUseAi: false, isGuest: true, reason: "guest" };
  }

  const configured = Boolean(
    input.isOwner || input.hasCustomKey || input.hasHostedGateway,
  );
  if (!configured) {
    return { canUseAi: false, isGuest: false, reason: "not_configured" };
  }

  return { canUseAi: true, isGuest: false, reason: "ok" };
}

export function isHostedGeminiGatewayConfigured(): boolean {
  return Boolean(process.env.EXPO_PUBLIC_GEMINI_WORKER_URL?.trim());
}

export async function evaluateAiAccessAsync(): Promise<AiAccessDecision> {
  const [user, configStatus] = await Promise.all([
    authService.getCurrentAuthenticatedUser().catch(() => null),
    getAIConfigStatus().catch(() => ({
      hasCustomKey: false,
      hasHostedKey: isHostedGeminiGatewayConfigured(),
    })),
  ]);

  let firebaseIsAnonymous = false;
  try {
    const fbUser = getFirebaseAuth().currentUser;
    if (fbUser && fbUser.isAnonymous === true) {
      firebaseIsAnonymous = true;
    }
  } catch {
    // Ignore Firebase init errors in offline/test environments
  }

  return evaluateAiAccess({
    user,
    hasCustomKey: Boolean(configStatus.hasCustomKey),
    hasHostedGateway: Boolean(configStatus.hasHostedKey),
    isOwner: isInfiniteOcrUserSync(),
    firebaseIsAnonymous,
  });
}

export async function canUseAiAsync(): Promise<boolean> {
  const decision = await evaluateAiAccessAsync();
  return decision.canUseAi;
}

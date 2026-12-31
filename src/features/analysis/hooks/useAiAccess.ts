import { useEffect, useMemo, useState } from "react";
import { useSelector } from "react-redux";
import type { RootState } from "../../../app/store";
import { hasCustomAIApiKey } from "../../../infrastructure/ai/aiConfigService";
import { useIsOwner } from "../../auth/hooks/useIsOwner";
import {
  evaluateAiAccess,
  isHostedGeminiGatewayConfigured,
  type AiAccessDecision,
} from "../services/aiAccessPolicy";

export interface UseAiAccessResult extends AiAccessDecision {
  isOwner: boolean;
  hasCustomKey: boolean;
  hasHostedGateway: boolean;
}

/**
 * Single hook backing every UI AI entry point (AppHeader, Dashboard, Analysis,
 * AiChatScreen, and Live Voice triggers).
 */
export function useAiAccess(): UseAiAccessResult {
  const user = useSelector((state: RootState) => state.auth?.user ?? null);
  const isOwner = useIsOwner();
  const [hasCustomKey, setHasCustomKey] = useState(false);
  const hasHostedGateway = isHostedGeminiGatewayConfigured();
  const activeUid = user?.uid ?? "";

  useEffect(() => {
    let active = true;
    hasCustomAIApiKey()
      .then((custom) => {
        if (active) setHasCustomKey(Boolean(custom));
      })
      .catch(() => {
        if (active) setHasCustomKey(false);
      });
    return () => {
      active = false;
    };
  }, [activeUid, user?.isGuest]);

  const decision = useMemo(
    () =>
      evaluateAiAccess({
        user,
        hasCustomKey,
        hasHostedGateway,
        isOwner,
      }),
    [user, hasCustomKey, hasHostedGateway, isOwner],
  );

  return {
    ...decision,
    isOwner,
    hasCustomKey,
    hasHostedGateway,
  };
}

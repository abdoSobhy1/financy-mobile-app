export const APP_HEADER_AI_CHAT_CONFIG = {
  routeName: "AiChat",
  iconName: "chatbubble-ellipses-outline",
  accessibilityLabel: "Open AI assistant chat",
} as const;

export const APP_HEADER_SETTINGS_CONFIG = {
  routeName: "Settings",
  iconName: "settings-outline",
  accessibilityLabel: "Settings",
} as const;

export interface ResolveAppHeaderActionsInput {
  showSettings?: boolean;
  showAiChat?: boolean;
  canUseAi?: boolean;
  hasCustomRightAction?: boolean;
}

export interface ResolvedAppHeaderActions {
  renderCustomRightAction: boolean;
  renderAiChatButton: boolean;
  renderSettingsButton: boolean;
}

// Runtime AI gate synchronized by AuthProvider so shared/ui stays decoupled
// from features/auth (respecting checkArchitecture.cjs boundaries).
// Defaults to `true` only until AuthProvider mounts so isolated shared UI tests
// without an auth provider stay unaffected.
let globalHeaderAiAccess = true;
const headerAiAccessListeners = new Set<(canUseAi: boolean) => void>();

export function setHeaderAiAccess(canUseAi: boolean): void {
  const next = Boolean(canUseAi);
  if (globalHeaderAiAccess === next) return;
  globalHeaderAiAccess = next;
  headerAiAccessListeners.forEach((listener) => {
    try {
      listener(next);
    } catch {
      // Ignore listener errors
    }
  });
}

export function getHeaderAiAccess(): boolean {
  return globalHeaderAiAccess;
}

export function subscribeHeaderAiAccess(
  listener: (canUseAi: boolean) => void,
): () => void {
  headerAiAccessListeners.add(listener);
  return () => {
    headerAiAccessListeners.delete(listener);
  };
}

/**
 * Pure resolution of default header right-side action buttons:
 * - When `rightAction` is supplied, custom actions take over.
 * - When `canUseAi` is false (explicitly or via active guest/unauthenticated gate),
 *   the AI Chat header button is NEVER rendered.
 * - Otherwise `showAiChat` defaults to `showSettings` (so every screen header
 *   with Settings shows the AI Chat button right next to it), while also
 *   allowing sub-screens to opt in with `showAiChat={true}`.
 */
export function resolveAppHeaderActions(
  input: ResolveAppHeaderActionsInput,
): ResolvedAppHeaderActions {
  if (input.hasCustomRightAction) {
    return {
      renderCustomRightAction: true,
      renderAiChatButton: false,
      renderSettingsButton: false,
    };
  }
  const showSettings = input.showSettings ?? true;
  const effectiveCanUseAi = input.canUseAi ?? globalHeaderAiAccess;
  const showAiChat = effectiveCanUseAi ? (input.showAiChat ?? showSettings) : false;
  return {
    renderCustomRightAction: false,
    renderAiChatButton: showAiChat,
    renderSettingsButton: showSettings,
  };
}

/**
 * Opens AI Chat from any screen header without altering existing tab/stack state.
 * Respects the single `canUseAi` gate — refuses navigation when AI is disallowed.
 */
export function triggerHeaderAiChatNavigation(
  navigation: { navigate?: (route: string, params?: Record<string, unknown>) => void } | null | undefined,
  onAiChatPress?: () => void,
  options?: { canUseAi?: boolean },
): boolean {
  const effectiveCanUseAi = options?.canUseAi ?? globalHeaderAiAccess;
  if (!effectiveCanUseAi) {
    return false;
  }
  if (onAiChatPress) {
    onAiChatPress();
    return true;
  }
  if (navigation && typeof navigation.navigate === "function") {
    navigation.navigate(APP_HEADER_AI_CHAT_CONFIG.routeName);
    return true;
  }
  return false;
}

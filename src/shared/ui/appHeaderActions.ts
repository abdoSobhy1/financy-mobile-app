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
  hasCustomRightAction?: boolean;
}

export interface ResolvedAppHeaderActions {
  renderCustomRightAction: boolean;
  renderAiChatButton: boolean;
  renderSettingsButton: boolean;
}

/**
 * Pure resolution of default header right-side action buttons:
 * - When `rightAction` is supplied, custom actions take over.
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
  const showAiChat = input.showAiChat ?? showSettings;
  return {
    renderCustomRightAction: false,
    renderAiChatButton: showAiChat,
    renderSettingsButton: showSettings,
  };
}

/**
 * Opens AI Chat from any screen header without altering existing tab/stack state.
 */
export function triggerHeaderAiChatNavigation(
  navigation: { navigate?: (route: string, params?: Record<string, unknown>) => void } | null | undefined,
  onAiChatPress?: () => void,
): boolean {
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

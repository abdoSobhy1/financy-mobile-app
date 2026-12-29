import type { AiChatMessage } from "../services/aiChatService";

export type ChatMessageMenuActionId = "copy" | "edit" | "retry";

export interface ChatMessageMenuAction {
  id: ChatMessageMenuActionId;
  label: string;
  accessibilityLabel: string;
  icon: "copy-outline" | "create-outline" | "refresh";
  primary?: boolean;
}

export type EditApplyMode = "replace" | "append";

/**
 * Strips Markdown presentation markers into clean plain text for Copy,
 * while preserving all numbers, currency amounts, dates, newlines, and Arabic/English prose.
 */
export function formatMessageForCopy(rawText: string): string {
  if (!rawText) return "";
  return rawText
    .replace(/\r\n/g, "\n")
    // Convert markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    // Strip ATX heading markers at line start
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    // Strip blockquote markers
    .replace(/^\s*>\s?/gm, "")
    // Strip bold / italic / strikethrough wrappers without touching numbers/amounts
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[^\w])\*([^*\n]+)\*(?=[^\w]|$)/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, "$1$2")
    .replace(/~~([^~]+)~~/g, "$1")
    // Strip inline code backticks
    .replace(/`([^`\n]+)`/g, "$1")
    // Normalize excessive blank lines
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Computes the long-press menu items for a message based on sender & failure state.
 * - Owner messages: Copy, Edit, Retry
 * - Failed AI messages: Retry (primary), Copy (no Edit)
 * - Normal AI messages: Copy, Retry (regenerates reply in place; no Edit)
 * All labels are English with zero emojis.
 */
export function getMessageMenuActions(
  message: AiChatMessage,
): ChatMessageMenuAction[] {
  if (message.role === "user") {
    return [
      {
        id: "copy",
        label: "Copy",
        accessibilityLabel: "Copy message text",
        icon: "copy-outline",
      },
      {
        id: "edit",
        label: "Edit",
        accessibilityLabel: "Edit message in composer",
        icon: "create-outline",
      },
      {
        id: "retry",
        label: "Retry",
        accessibilityLabel: "Resend this message",
        icon: "refresh",
      },
    ];
  }

  if (message.isError) {
    return [
      {
        id: "retry",
        label: "Retry",
        accessibilityLabel: "Retry failed message",
        icon: "refresh",
        primary: true,
      },
      {
        id: "copy",
        label: "Copy",
        accessibilityLabel: "Copy error text",
        icon: "copy-outline",
      },
    ];
  }

  return [
    {
      id: "copy",
      label: "Copy",
      accessibilityLabel: "Copy assistant reply",
      icon: "copy-outline",
    },
    {
      id: "retry",
      label: "Retry",
      accessibilityLabel: "Regenerate this reply",
      icon: "refresh",
    },
  ];
}

/**
 * True when any assistant message exists after the specified user message,
 * meaning editing requires asking the owner: Replace from here vs Send as new.
 */
export function hasFollowingAiReplies(
  messages: AiChatMessage[],
  userMessageId: string,
): boolean {
  const idx = messages.findIndex((m) => m.id === userMessageId);
  if (idx < 0) return false;
  return messages.slice(idx + 1).some((m) => m.role === "assistant");
}

/**
 * Prepares the conversation history before sending an edited user message.
 * - "replace": removes the edited user message and all messages after it so the
 *   edited message starts a fresh turn from that point. Returns removed media URIs
 *   (excluding any URI still retained in the new draft) for cleanup.
 * - "append": keeps the entire existing conversation intact and appends the edited
 *   message as a brand-new turn at the end.
 */
export function prepareConversationForEdit(
  messages: AiChatMessage[],
  editingMessageId: string,
  mode: EditApplyMode,
  retainedImageUri?: string | null,
): {
  baseMessages: AiChatMessage[];
  removedImageUris: string[];
  removedAudioUris: string[];
} {
  const idx = messages.findIndex((m) => m.id === editingMessageId);
  if (idx < 0 || mode === "append") {
    return {
      baseMessages: [...messages],
      removedImageUris: [],
      removedAudioUris: [],
    };
  }

  const kept = messages.slice(0, idx);
  const dropped = messages.slice(idx);
  const keptImageSet = new Set(
    kept.map((m) => m.imageUri).filter((u): u is string => Boolean(u)),
  );
  if (retainedImageUri) keptImageSet.add(retainedImageUri);

  const removedImageUris = Array.from(
    new Set(
      dropped
        .map((m) => m.imageUri)
        .filter((u): u is string => typeof u === "string" && u.length > 0)
        .filter((u) => !keptImageSet.has(u)),
    ),
  );
  const removedAudioUris = Array.from(
    new Set(
      dropped
        .map((m) => m.audioUri)
        .filter((u): u is string => typeof u === "string" && u.length > 0)
        .filter((u) => !u.includes("voice_sample_")),
    ),
  );

  return {
    baseMessages: kept,
    removedImageUris,
    removedAudioUris,
  };
}

export interface ResolvedRetryPlan {
  promptText: string;
  userImageUri?: string;
  userAudioUri?: string;
  userAudioDurationMs?: number;
  /**
   * "regenerate_in_place": replaces the target AI/error message at `replaceIndex`
   * using `historyBeforeTurn` and keeping the preceding user message intact.
   * "resend_user_turn": resends an owner message as a new turn (or replaces an
   * immediate trailing error reply if one exists).
   */
  kind: "regenerate_in_place" | "resend_user_turn";
  targetMessageId: string;
  replaceAssistantMessageId?: string;
  historyBeforeTurn: AiChatMessage[];
}

function normalizeRetryPromptText(
  rawText: string | undefined,
  hasImage: boolean,
): string {
  const trimmed = (rawText || "").trim();
  if (hasImage && trimmed === "Photo attachment") return "";
  return trimmed;
}

/**
 * Resolves the exact payload & history for Retry on any message:
 * - Assistant (normal or error): regenerates that AI reply IN PLACE using the
 *   preceding user turn (including text, image, and audio) and the history prior
 *   to that user turn.
 * - Owner message: resends the exact same payload (text, image, and audio) with
 *   history prior to that turn so the question is sent once, not twice.
 */
export function resolveMessageRetryPlan(
  messages: AiChatMessage[],
  targetMessage: AiChatMessage,
): ResolvedRetryPlan | null {
  const idx = messages.findIndex((m) => m.id === targetMessage.id);
  if (idx < 0) return null;

  if (targetMessage.role === "assistant") {
    // Locate the nearest preceding user message
    let userIdx = idx - 1;
    while (userIdx >= 0 && messages[userIdx].role !== "user") {
      userIdx -= 1;
    }
    const prevUser = userIdx >= 0 ? messages[userIdx] : null;
    const userImageUri = targetMessage.retryImageUri || prevUser?.imageUri;
    const userAudioUri = prevUser?.audioUri;
    const rawPrompt =
      (targetMessage.isError ? targetMessage.retryPrompt?.trim() : "") ||
      prevUser?.text?.trim() ||
      "";
    const promptText = normalizeRetryPromptText(rawPrompt, Boolean(userImageUri));

    if (!promptText && !userImageUri && !userAudioUri) return null;

    return {
      kind: "regenerate_in_place",
      targetMessageId: targetMessage.id,
      replaceAssistantMessageId: targetMessage.id,
      promptText,
      userImageUri,
      userAudioUri,
      userAudioDurationMs: prevUser?.audioDurationMs,
      historyBeforeTurn: userIdx >= 0 ? messages.slice(0, userIdx) : messages.slice(0, idx),
    };
  }

  // Owner message: resend the exact same payload (including image/audio)
  // with history prior to this turn so the question is never duplicated.
  const userImageUri = targetMessage.imageUri;
  const userAudioUri = targetMessage.audioUri;
  const promptText = normalizeRetryPromptText(targetMessage.text, Boolean(userImageUri));
  if (!promptText && !userImageUri && !userAudioUri) return null;

  return {
    kind: "resend_user_turn",
    targetMessageId: targetMessage.id,
    promptText,
    userImageUri,
    userAudioUri,
    userAudioDurationMs: targetMessage.audioDurationMs,
    historyBeforeTurn: messages.slice(0, idx),
  };
}

/**
 * Restores the original non-error assistant reply if an in-place regeneration fails,
 * or replaces an error message with the updated error.
 */
export function resolveRegenerateFailureMessages(
  messages: AiChatMessage[],
  targetId: string,
  originalAssistantMessage: AiChatMessage | null,
  errorMessage: AiChatMessage,
): { messages: AiChatMessage[]; preservedOriginal: boolean } {
  if (originalAssistantMessage && !originalAssistantMessage.isError) {
    return {
      messages: messages.map((m) =>
        m.id === targetId ? originalAssistantMessage : m,
      ),
      preservedOriginal: true,
    };
  }
  return {
    messages: messages.map((m) => (m.id === targetId ? errorMessage : m)),
    preservedOriginal: false,
  };
}

/**
 * Runs edit-replace/append with upfront validation BEFORE clearing composer
 * state or deleting dropped media files. On validation or send failure,
 * nothing is deleted and on validation failure nothing is cleared.
 */
export async function executeGuardedEditSubmission(params: {
  messages: AiChatMessage[];
  targetMessageId: string;
  mode: EditApplyMode;
  textToSend: string;
  retainedImageUri: string | null;
  validateBeforeSend: () => Promise<{ ok: boolean; error?: string }>;
  onClearDraft: () => void;
  onRestoreDraft?: () => void;
  onSend: (baseMessages: AiChatMessage[]) => Promise<boolean>;
  onDeleteFiles: (imageUris: string[], audioUris: string[]) => Promise<void>;
}): Promise<{ ok: boolean; error?: string }> {
  const validation = await params.validateBeforeSend();
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const prepared = prepareConversationForEdit(
    params.messages,
    params.targetMessageId,
    params.mode,
    params.retainedImageUri,
  );

  params.onClearDraft();
  const sentOk = await params.onSend(prepared.baseMessages);
  if (!sentOk) {
    params.onRestoreDraft?.();
    return { ok: false };
  }

  if (
    prepared.removedImageUris.length > 0 ||
    prepared.removedAudioUris.length > 0
  ) {
    await params.onDeleteFiles(
      prepared.removedImageUris,
      prepared.removedAudioUris,
    );
  }
  return { ok: true };
}

/**
 * Clamps a floating anchored menu inside the visible viewport so it never
 * overflows top, bottom, left, or right screen edges.
 */
export function computeClampedMenuPosition(params: {
  anchor: { x: number; y: number; width: number; height: number };
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  insetTop: number;
  insetBottom: number;
  alignRight?: boolean;
}): { left: number; top: number } {
  const margin = 12;
  const minLeft = margin;
  const maxLeft = Math.max(margin, params.viewportWidth - params.menuWidth - margin);
  const preferredLeft = params.alignRight
    ? params.anchor.x + params.anchor.width - params.menuWidth
    : params.anchor.x;
  const left = Math.min(maxLeft, Math.max(minLeft, preferredLeft));

  const minTop = params.insetTop + margin;
  const maxTop = Math.max(
    minTop,
    params.viewportHeight - params.insetBottom - params.menuHeight - margin,
  );

  // Prefer placing below the bubble; flip above if it would overflow the bottom
  const belowTop = params.anchor.y + params.anchor.height + 6;
  const aboveTop = params.anchor.y - params.menuHeight - 6;
  const chosenTop =
    belowTop <= maxTop
      ? belowTop
      : aboveTop >= minTop
        ? aboveTop
        : Math.min(maxTop, Math.max(minTop, belowTop));

  return {
    left: Math.round(left),
    top: Math.round(chosenTop),
  };
}

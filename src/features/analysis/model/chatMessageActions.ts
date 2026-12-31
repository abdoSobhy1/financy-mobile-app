import type {
  AiChatMessage,
  AiChatMessageVersion,
} from "../services/aiChatService";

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
 * Returns the deduplicated list of local image URIs attached to a chat message
 * (supports both multi-image `imageUris` and legacy single `imageUri`).
 */
export function getMessageImageUris(
  message: Pick<AiChatMessage, "imageUri" | "imageUris"> | null | undefined,
): string[] {
  if (!message) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  if (Array.isArray(message.imageUris)) {
    for (const raw of message.imageUris) {
      const uri = typeof raw === "string" ? raw.trim() : "";
      if (uri && !seen.has(uri)) {
        seen.add(uri);
        out.push(uri);
      }
    }
  }
  if (typeof message.imageUri === "string") {
    const uri = message.imageUri.trim();
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      out.push(uri);
    }
  }
  return out;
}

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
  retainedImageUris?: string[],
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
  const keptImageSet = new Set<string>();
  for (const m of kept) {
    for (const u of getMessageImageUris(m)) keptImageSet.add(u);
  }
  if (retainedImageUri) keptImageSet.add(retainedImageUri);
  if (Array.isArray(retainedImageUris)) {
    for (const u of retainedImageUris) {
      if (u) keptImageSet.add(u);
    }
  }

  const droppedImageList: string[] = [];
  for (const m of dropped) {
    for (const u of getMessageImageUris(m)) {
      if (!keptImageSet.has(u)) droppedImageList.push(u);
    }
  }
  const removedImageUris = Array.from(new Set(droppedImageList));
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
  userImageUris?: string[];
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
  if (
    hasImage &&
    (trimmed === "Photo attachment" || /^\d+ photo attachments$/i.test(trimmed))
  ) {
    return "";
  }
  return trimmed;
}

/**
 * Resolves the exact payload & history for Retry on any message:
 * - Assistant (normal or error): regenerates that AI reply IN PLACE using the
 *   preceding user turn (including text, image(s), and audio) and the history prior
 *   to that user turn.
 * - Owner message: resends the exact same payload (text, image(s), and audio) with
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
    const retryUris = getMessageImageUris({
      imageUri: targetMessage.retryImageUri,
      imageUris: targetMessage.retryImageUris,
    });
    const prevUris = getMessageImageUris(prevUser);
    const userImageUris = retryUris.length > 0 ? retryUris : prevUris;
    const userImageUri = userImageUris[0];
    const userAudioUri = prevUser?.audioUri;
    const rawPrompt =
      (targetMessage.isError ? targetMessage.retryPrompt?.trim() : "") ||
      prevUser?.text?.trim() ||
      "";
    const promptText = normalizeRetryPromptText(rawPrompt, userImageUris.length > 0);

    if (!promptText && userImageUris.length === 0 && !userAudioUri) return null;

    return {
      kind: "regenerate_in_place",
      targetMessageId: targetMessage.id,
      replaceAssistantMessageId: targetMessage.id,
      promptText,
      userImageUri,
      ...(userImageUris.length > 0 ? { userImageUris } : {}),
      userAudioUri,
      userAudioDurationMs: prevUser?.audioDurationMs,
      historyBeforeTurn: userIdx >= 0 ? messages.slice(0, userIdx) : messages.slice(0, idx),
    };
  }

  // Owner message: resend the exact same payload (including image(s)/audio)
  // with history prior to this turn so the question is never duplicated.
  const userImageUris = getMessageImageUris(targetMessage);
  const userImageUri = userImageUris[0];
  const userAudioUri = targetMessage.audioUri;
  const promptText = normalizeRetryPromptText(targetMessage.text, userImageUris.length > 0);
  if (!promptText && userImageUris.length === 0 && !userAudioUri) return null;

  return {
    kind: "resend_user_turn",
    targetMessageId: targetMessage.id,
    promptText,
    userImageUri,
    ...(userImageUris.length > 0 ? { userImageUris } : {}),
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
  retainedImageUris?: string[];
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
    params.retainedImageUris,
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
 * Formats a Gemini/Gemma model ID into a clean human-readable display label
 * for fallback badges without importing infrastructure services into UI views.
 */
export function formatModelDisplayLabel(modelId?: string): string {
  const normalized = (modelId || "").toLowerCase().trim();
  const labels: Record<string, string> = {
    "gemini-4-hydrogen": "Gemini 4 Hydrogen",
    "gemini-helium": "Gemini Helium",
    "gemini-3.8-flash": "Gemini 3.8 Flash",
    "gemini-3.6-flash": "Gemini 3.6 Flash",
    "gemini-3-flash": "Gemini 3 Flash",
    "gemini-3.5-flash-lite": "Gemini 3.5 Flash Lite",
    "gemini-3.1-flash-lite": "Gemini 3.1 Flash Lite",
    "gemini-2.5-flash": "Gemini 2.5 Flash",
    "gemini-2.5-flash-lite": "Gemini 2.5 Flash Lite",
    "gemma-4-31b": "Gemma 4 31B",
    "gemma-4-26b": "Gemma 4 26B",
  };
  return labels[normalized] || modelId || "";
}

function toMessageVersion(msg: AiChatMessage): AiChatMessageVersion {
  return {
    text: msg.text,
    language: msg.language,
    highlights: msg.highlights,
    followUps: msg.followUps,
    toolsUsed: msg.toolsUsed,
    modelUsed: msg.modelUsed,
    fallbackFromModel: msg.fallbackFromModel,
    proposedActions: msg.proposedActions,
    proposalIds: msg.proposalIds,
    proposalStatus: msg.proposalStatus,
    savedCount: msg.savedCount,
    memoriesSaved: msg.memoriesSaved,
    audioUri: msg.audioUri,
    audioDurationMs: msg.audioDurationMs,
    isVoiceMessage: msg.isVoiceMessage,
    createdAt: msg.createdAt,
  };
}

function applyVersionToMessage(
  base: AiChatMessage,
  version: AiChatMessageVersion,
  versions: AiChatMessageVersion[],
  activeVersionIndex: number,
): AiChatMessage {
  return {
    ...base,
    text: version.text,
    language: version.language,
    highlights: version.highlights,
    followUps: version.followUps,
    toolsUsed: version.toolsUsed,
    modelUsed: version.modelUsed,
    fallbackFromModel: version.fallbackFromModel,
    proposedActions: version.proposedActions,
    proposalIds: version.proposalIds,
    proposalStatus: version.proposalStatus,
    savedCount: version.savedCount,
    memoriesSaved: version.memoriesSaved,
    audioUri: version.audioUri,
    audioDurationMs: version.audioDurationMs,
    isVoiceMessage: version.isVoiceMessage,
    createdAt: version.createdAt,
    isError: false,
    retryPrompt: undefined,
    retryImageUri: undefined,
    versions,
    activeVersionIndex,
  };
}

/**
 * Merges a newly regenerated successful assistant reply with the original message:
 * - If original was an error (or missing): replaces it cleanly — error versions are NEVER kept navigable.
 * - If original was a non-error reply: preserves all prior non-error versions and appends the new one,
 *   selecting the newest version as active.
 */
export function mergeRegeneratedAssistantReply(
  original: AiChatMessage | null,
  nextReply: AiChatMessage,
): AiChatMessage {
  if (!original || original.isError) {
    return {
      ...nextReply,
      isError: false,
      retryPrompt: undefined,
      retryImageUri: undefined,
      versions: undefined,
      activeVersionIndex: undefined,
    };
  }

  const priorVersions: AiChatMessageVersion[] =
    Array.isArray(original.versions) && original.versions.length > 0
      ? original.versions
      : [toMessageVersion(original)];
  const nextVersion = toMessageVersion(nextReply);
  const allVersions = [...priorVersions, nextVersion];
  const activeIdx = allVersions.length - 1;

  return applyVersionToMessage(
    { ...nextReply, id: original.id },
    nextVersion,
    allVersions,
    activeIdx,
  );
}

/**
 * Switches the displayed version of an assistant message (prev / next / index).
 */
export function switchMessageVersion(
  message: AiChatMessage,
  target: "prev" | "next" | number,
): AiChatMessage {
  if (
    message.isError ||
    !Array.isArray(message.versions) ||
    message.versions.length <= 1
  ) {
    return message;
  }

  const total = message.versions.length;
  const currentIdx =
    typeof message.activeVersionIndex === "number"
      ? Math.min(total - 1, Math.max(0, message.activeVersionIndex))
      : total - 1;

  const nextIdx =
    target === "prev"
      ? Math.max(0, currentIdx - 1)
      : target === "next"
        ? Math.min(total - 1, currentIdx + 1)
        : Math.min(total - 1, Math.max(0, target));

  if (nextIdx === currentIdx && message.text === message.versions[nextIdx].text) {
    return message;
  }

  // Keep any in-place edits (e.g. proposalStatus confirmed/cancelled or cached audioUri) on the outgoing version
  const syncedVersions = message.versions.map((v, idx) =>
    idx === currentIdx ? toMessageVersion(message) : v,
  );

  return applyVersionToMessage(
    message,
    syncedVersions[nextIdx],
    syncedVersions,
    nextIdx,
  );
}

export interface MessageVersionMeta {
  current: number;
  total: number;
  canPrev: boolean;
  canNext: boolean;
}

export function getMessageVersionMeta(
  message: AiChatMessage,
): MessageVersionMeta | null {
  if (
    message.role !== "assistant" ||
    message.isError ||
    !Array.isArray(message.versions) ||
    message.versions.length <= 1
  ) {
    return null;
  }
  const total = message.versions.length;
  const idx =
    typeof message.activeVersionIndex === "number"
      ? Math.min(total - 1, Math.max(0, message.activeVersionIndex))
      : total - 1;
  return {
    current: idx + 1,
    total,
    canPrev: idx > 0,
    canNext: idx < total - 1,
  };
}

/**
 * Anchors a floating long-press menu at the exact press point when space allows,
 * flipping above/inward and clamping cleanly to screen edges when near boundaries.
 * Never jumps to center-screen.
 */
export function computeClampedMenuPosition(params: {
  anchor: {
    x: number;
    y: number;
    width: number;
    height: number;
    pressX?: number;
    pressY?: number;
  };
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
  const minTop = params.insetTop + margin;
  const maxTop = Math.max(
    minTop,
    params.viewportHeight - params.insetBottom - params.menuHeight - margin,
  );

  const hasPressPoint =
    typeof params.anchor.pressX === "number" &&
    Number.isFinite(params.anchor.pressX) &&
    typeof params.anchor.pressY === "number" &&
    Number.isFinite(params.anchor.pressY);

  if (hasPressPoint) {
    const pressX = params.anchor.pressX!;
    const pressY = params.anchor.pressY!;
    const offset = 8;

    // Horizontal: anchor at pressX (opening right when space allows, or left for right-aligned / near right edge)
    const rightOpenLeft = pressX;
    const leftOpenLeft = pressX - params.menuWidth;
    let chosenLeft: number;
    if (params.alignRight) {
      chosenLeft =
        leftOpenLeft >= minLeft
          ? leftOpenLeft
          : rightOpenLeft <= maxLeft
            ? rightOpenLeft
            : Math.min(maxLeft, Math.max(minLeft, leftOpenLeft));
    } else {
      chosenLeft =
        rightOpenLeft <= maxLeft
          ? rightOpenLeft
          : leftOpenLeft >= minLeft
            ? leftOpenLeft
            : Math.min(maxLeft, Math.max(minLeft, rightOpenLeft));
    }
    const left = Math.min(maxLeft, Math.max(minLeft, chosenLeft));

    // Vertical: open directly below pressY when space allows; flip above pressY when near bottom; clamp to edges
    const belowPressTop = pressY + offset;
    const abovePressTop = pressY - params.menuHeight - offset;
    const chosenTop =
      belowPressTop <= maxTop
        ? Math.max(minTop, belowPressTop)
        : abovePressTop >= minTop
          ? abovePressTop
          : Math.min(maxTop, Math.max(minTop, belowPressTop));

    return {
      left: Math.round(left),
      top: Math.round(chosenTop),
    };
  }

  // Fallback when only bubble bounds are available
  const preferredLeft = params.alignRight
    ? params.anchor.x + params.anchor.width - params.menuWidth
    : params.anchor.x;
  const left = Math.min(maxLeft, Math.max(minLeft, preferredLeft));

  const belowTop = params.anchor.y + params.anchor.height + 6;
  const aboveTop = params.anchor.y - params.menuHeight - 6;
  const chosenTop =
    belowTop <= maxTop
      ? Math.max(minTop, belowTop)
      : aboveTop >= minTop
        ? aboveTop
        : Math.min(maxTop, Math.max(minTop, belowTop));

  return {
    left: Math.round(left),
    top: Math.round(chosenTop),
  };
}

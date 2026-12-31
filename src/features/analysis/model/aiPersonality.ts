import type { AiAnalysisLanguage } from "../services/aiAnalysisService";

export interface UserAddressingProfile {
  hasName: boolean;
  /** Preferred name when replying in Arabic (e.g. "عبدالرحمن"), or null when unset */
  arabicName: string | null;
  /** Preferred name when replying in English (e.g. "AbdelRahman"), or null when unset */
  englishName: string | null;
  /** Original sanitized display name from profile/settings, or null when unset */
  rawName: string | null;
}

const GENERIC_UNSET_NAMES = new Set([
  "guest",
  "guest user",
  "user",
  "anonymous",
  "financy user",
  "financy guest",
  "me",
  "owner",
  "admin",
  "default",
  "مستخدم",
  "ضيف",
]);

function sanitizeDisplayName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/@@(?:QUERY|PROPOSE|META|TRANSCRIPT|MEMORY)/gi, "")
    .replace(/[<>{}[\]`"']/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48)
    .trim();

  if (!cleaned || cleaned.length < 2) return null;
  if (GENERIC_UNSET_NAMES.has(cleaned.toLowerCase())) return null;
  // Reject email addresses accidentally stored as display names
  if (cleaned.includes("@")) return null;
  return cleaned;
}

function isAbdelRahmanVariant(name: string): boolean {
  const lower = name.toLowerCase().trim();
  if (/^abd[euo]l[\s\-_]?ra[h7]m[ae]n(?:\b|\s|$)/i.test(lower)) {
    return true;
  }
  const normalizedAr = name
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .trim();
  return /^(?:عبد\s*الرحمن|عبدالرحمن)(?:\s|$)/.test(normalizedAr);
}

function extractFirstName(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return name;
  // Preserve compound Arabic names starting with "عبد" / "Abd" (e.g. "عبد الله", "Abdel Aziz")
  const first = parts[0];
  const firstLower = first.toLowerCase();
  if (
    parts.length >= 2 &&
    (first === "عبد" ||
      firstLower === "abd" ||
      firstLower === "abdel" ||
      firstLower === "abdul")
  ) {
    return `${parts[0]} ${parts[1]}`;
  }
  return first;
}

/**
 * Resolves how Financy AI should address the user from their profile/settings displayName.
 * - Uses the user's real profile name (never hard-coded for other users).
 * - Maps Arabic/English script naturally for "عبدالرحمن" / "AbdelRahman" when that matches
 *   the user's profile display name, and uses any other user's own profile name cleanly.
 * - Falls back gracefully (hasName: false) when displayName is unset or generic ("Guest").
 */
export function resolveUserAddressingProfile(
  displayName?: string | null,
): UserAddressingProfile {
  const sanitized = sanitizeDisplayName(displayName);
  if (!sanitized) {
    return {
      hasName: false,
      arabicName: null,
      englishName: null,
      rawName: null,
    };
  }

  if (isAbdelRahmanVariant(sanitized)) {
    return {
      hasName: true,
      arabicName: "عبدالرحمن",
      englishName: "AbdelRahman",
      rawName: sanitized,
    };
  }

  const firstName = extractFirstName(sanitized);
  return {
    hasName: true,
    arabicName: firstName,
    englishName: firstName,
    rawName: sanitized,
  };
}

export function getNameForLanguage(
  profile: UserAddressingProfile,
  language: AiAnalysisLanguage,
): string | null {
  if (!profile.hasName) return null;
  return language === "ar" ? profile.arabicName : profile.englishName;
}

/**
 * Builds the personality & addressing prompt block shared by AI Chat and Live Voice.
 * Warmth and friendliness NEVER override correctness, anti-sycophancy, or groundedness.
 */
export function buildPersonalityPromptBlock(
  userDisplayName: string | null | undefined,
  mode: "chat" | "live",
): string {
  const profile = resolveUserAddressingProfile(userDisplayName);
  const channelNote =
    mode === "live"
      ? "Speak warmly, naturally, and conversationally like a trusted friend who is sharp with money."
      : "Write in a warm, friendly, genuinely supportive tone like a trusted friend who is sharp with money.";

  const addressingRule = profile.hasName
    ? `Address the user naturally by name matching the conversation language: in Arabic use "${profile.arabicName}" (e.g. "يا ${profile.arabicName}" naturally when greeting, checking in, or highlighting a key point — not repetitively in every sentence), and in English use "${profile.englishName}".`
    : "No user display name is set in the profile — keep the same warm, friendly tone without inventing or guessing a name.";

  return [
    "PERSONALITY & TONE (IMPORTANT):",
    `- ${channelNote}`,
    `- ${addressingRule}`,
    "- ACCURACY ALWAYS OVERRIDES POLITENESS: Warmth NEVER overrides correctness. If the user's math, total, or financial claim is wrong, plainly and kindly tell them it is not right and give the exact verified figure from the local calculator/records. Zero sycophancy, zero invented numbers, and zero phantom confirmation cards.",
  ].join("\n");
}

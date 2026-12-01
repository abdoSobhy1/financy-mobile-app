import { NativeModules, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { synthesizeSpeechWithGemini } from "../../../infrastructure/ai/aiService";
import { stripMarkdownForSpeech } from "../model/markdownFormatter";
import type { AiAnalysisLanguage } from "./aiAnalysisService";

const VOICE_REPLY_PREF_KEY = "@financy_ai_voice_reply_enabled_v1";

interface NativeVoicePlayer {
  playPcmBase64: (base64Pcm: string, sampleRate: number) => Promise<boolean>;
  playAudioBase64: (base64Audio: string, extension: string) => Promise<boolean>;
  speakText: (text: string, localeTag: string) => Promise<boolean>;
  stop: () => Promise<boolean>;
}

function getVoicePlayer(): NativeVoicePlayer | null {
  if (Platform.OS !== "android") return null;
  const mod = NativeModules?.VoicePlayerModule as NativeVoicePlayer | undefined;
  return mod && typeof mod.stop === "function" ? mod : null;
}

function parseSampleRate(mimeType: string): number {
  const match = mimeType.match(/rate=(\d+)/i);
  if (match) {
    const rate = parseInt(match[1], 10);
    if (Number.isFinite(rate) && rate >= 8000 && rate <= 96000) {
      return rate;
    }
  }
  return 24000;
}

function detectExtension(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("mp3") || lower.includes("mpeg")) return "mp3";
  if (lower.includes("ogg")) return "ogg";
  if (lower.includes("mp4") || lower.includes("m4a")) return "m4a";
  return "wav";
}

export async function getVoiceReplyPreference(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_REPLY_PREF_KEY);
    return raw === "true";
  } catch {
    return false;
  }
}

export async function saveVoiceReplyPreference(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(VOICE_REPLY_PREF_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage errors
  }
}

export async function stopAiSpeech(): Promise<void> {
  const player = getVoicePlayer();
  if (!player) return;
  try {
    await player.stop();
  } catch {
    // Ignore stop errors
  }
}

/**
 * Speaks an AI reply aloud.
 * Tier 1: Google Gemini Natural TTS (`gemini-2.5-flash-preview-tts`, natural Arabic/English voice).
 * Tier 2: Instant fallback to Android native TextToSpeech if offline or Gemini TTS fails.
 */
export async function speakAiReply(
  rawText: string,
  language: AiAnalysisLanguage = "ar",
  options?: {
    onPlaybackStarted?: (engine: "gemini" | "device") => void;
    isCancelled?: () => boolean;
  },
): Promise<{ engine: "gemini" | "device" | "none" }> {
  const player = getVoicePlayer();
  if (!player) {
    return { engine: "none" };
  }

  const cleanText = stripMarkdownForSpeech(rawText);
  if (!cleanText) {
    return { engine: "none" };
  }

  const isArabic = /[\u0600-\u06FF]/.test(cleanText) || language === "ar";
  const resolvedLang: AiAnalysisLanguage = isArabic ? "ar" : "en";

  // Tier 1: Try Gemini Native TTS for ultra-natural voice
  try {
    const ttsResult = await synthesizeSpeechWithGemini(cleanText, resolvedLang);
    if (options?.isCancelled?.()) {
      return { engine: "none" };
    }
    const lowerMime = (ttsResult.mimeType || "").toLowerCase();
    options?.onPlaybackStarted?.("gemini");

    if (lowerMime.includes("pcm") || lowerMime.includes("audio/l16")) {
      const sampleRate = parseSampleRate(ttsResult.mimeType);
      await player.playPcmBase64(ttsResult.audioBase64, sampleRate);
    } else {
      const ext = detectExtension(ttsResult.mimeType);
      await player.playAudioBase64(ttsResult.audioBase64, ext);
    }
    return { engine: "gemini" };
  } catch (err) {
    console.warn("[AiVoiceService] Gemini TTS unavailable, falling back to device TTS:", err);
  }

  if (options?.isCancelled?.()) {
    return { engine: "none" };
  }

  // Tier 2: Android Native TextToSpeech fallback (works offline too!)
  try {
    const localeTag = isArabic ? "ar-EG" : "en-US";
    options?.onPlaybackStarted?.("device");
    await player.speakText(cleanText, localeTag);
    return { engine: "device" };
  } catch (err) {
    console.warn("[AiVoiceService] Device TTS fallback failed:", err);
    return { engine: "none" };
  }
}

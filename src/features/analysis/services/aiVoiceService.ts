import { NativeModules, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { synthesizeSpeechWithGemini } from "../../../infrastructure/ai/aiService";
import { stripMarkdownForSpeech } from "../model/markdownFormatter";
import type { AiAnalysisLanguage } from "./aiAnalysisService";

const VOICE_REPLY_PREF_KEY = "@financy_ai_voice_reply_enabled_v1";
const VOICE_NAME_PREF_KEY = "@financy_ai_voice_name_v1";

export interface AiVoiceOption {
  name: string;
  label: string;
  style: string;
  gender: "F" | "M";
}

export const AI_VOICE_OPTIONS: AiVoiceOption[] = [
  { name: "Kore", label: "Kore", style: "Clear", gender: "F" },
  { name: "Aoede", label: "Aoede", style: "Warm", gender: "F" },
  { name: "Zephyr", label: "Zephyr", style: "Bright", gender: "F" },
  { name: "Leda", label: "Leda", style: "Soft", gender: "F" },
  { name: "Puck", label: "Puck", style: "Upbeat", gender: "M" },
  { name: "Charon", label: "Charon", style: "Calm", gender: "M" },
  { name: "Orus", label: "Orus", style: "Confident", gender: "M" },
  { name: "Fenrir", label: "Fenrir", style: "Deep", gender: "M" },
];

export const DEFAULT_AI_VOICE_NAME = "Kore";

export interface VoicePlaybackStatus {
  isPlaying: boolean;
  isPaused: boolean;
  uri: string | null;
  positionMs: number;
  durationMs: number;
}

interface NativeVoicePlayer {
  startRecording: () => Promise<{ uri: string }>;
  stopRecording: () => Promise<{ uri: string; durationMs: number }>;
  cancelRecording: () => Promise<boolean>;
  playFile: (
    uri: string,
    startPositionMs: number,
  ) => Promise<{ uri: string; durationMs: number; positionMs: number }>;
  pause: () => Promise<{ positionMs: number; durationMs: number }>;
  resume: () => Promise<{ positionMs: number; durationMs: number }>;
  seekTo: (
    positionMs: number,
  ) => Promise<{ positionMs: number; durationMs: number } | false>;
  getStatus: () => Promise<VoicePlaybackStatus>;
  playPcmBase64: (base64Pcm: string, sampleRate: number) => Promise<boolean>;
  savePcmChunksToWav: (
    chunks: string[],
    sampleRate: number,
    fileName: string,
  ) => Promise<{ uri: string; durationMs: number }>;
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

/**
 * Splits text into natural 1–2 sentence chunks (~120–240 chars) so TTS starts playing
 * the first chunk quickly while subsequent chunks synthesize in parallel.
 */
export function splitTextIntoSpeechChunks(rawText: string): string[] {
  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return [];
  if (clean.length <= 210) return [clean];

  const sentences = clean
    .split(/(?<=[.!?؟!؛\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";

  for (const sentence of sentences) {
    const candidate = current ? `${current} ${sentence}` : sentence;
    // Keep the first chunk compact so playback begins as fast as possible
    const maxLen = chunks.length === 0 ? 150 : 250;
    if (candidate.length <= maxLen) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      if (sentence.length > 280) {
        // Split very long sentence on commas/spaces
        let rem = sentence;
        while (rem.length > 260) {
          let splitAt = rem.lastIndexOf("،", 250);
          if (splitAt < 80) splitAt = rem.lastIndexOf(",", 250);
          if (splitAt < 80) splitAt = rem.lastIndexOf(" ", 250);
          if (splitAt < 60) splitAt = 250;
          chunks.push(rem.slice(0, splitAt + 1).trim());
          rem = rem.slice(splitAt + 1).trim();
        }
        current = rem;
      } else {
        current = sentence;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, 8);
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
  }
}

export async function getSelectedVoiceName(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_NAME_PREF_KEY);
    if (raw && AI_VOICE_OPTIONS.some((v) => v.name === raw)) {
      return raw;
    }
  } catch {
  }
  return DEFAULT_AI_VOICE_NAME;
}

export async function saveSelectedVoiceName(voiceName: string): Promise<void> {
  try {
    await AsyncStorage.setItem(VOICE_NAME_PREF_KEY, voiceName);
  } catch {
  }
}

export async function previewAiVoice(
  voiceName: string,
  language: AiAnalysisLanguage = "ar",
  isCancelled?: () => boolean,
): Promise<void> {
  const player = getVoicePlayer();
  if (!player) return;

  const sampleText =
    language === "ar"
      ? "أهلاً بيك! أنا مساعدك المالي في فاينانسي، وده صوتي الجديد."
      : "Hey there! I'm your Financy AI assistant, and this is how I sound.";

  const res = await synthesizeSpeechWithGemini(sampleText, language, voiceName);
  if (isCancelled?.()) return;

  const lowerMime = (res.mimeType || "").toLowerCase();
  const isPcm = lowerMime.includes("pcm") || lowerMime.includes("audio/l16");
  if (isPcm) {
    await player.playPcmBase64(res.audioBase64, parseSampleRate(res.mimeType));
  } else {
    await player.playAudioBase64(res.audioBase64, "wav");
  }
}

export async function startVoiceRecording(): Promise<{ uri: string }> {
  const player = getVoicePlayer();
  if (!player) {
    throw new Error("Voice recording is only available on Android devices.");
  }
  return player.startRecording();
}

export async function stopVoiceRecording(): Promise<{
  uri: string;
  durationMs: number;
}> {
  const player = getVoicePlayer();
  if (!player) {
    throw new Error("Voice recording is only available on Android devices.");
  }
  return player.stopRecording();
}

export async function cancelVoiceRecording(): Promise<void> {
  const player = getVoicePlayer();
  if (!player) return;
  try {
    await player.cancelRecording();
  } catch {
  }
}

export async function playVoiceFile(
  uri: string,
  startPositionMs = 0,
): Promise<{ uri: string; durationMs: number; positionMs: number }> {
  const player = getVoicePlayer();
  if (!player) {
    throw new Error("Audio playback unavailable.");
  }
  return player.playFile(uri, Math.max(0, Math.round(startPositionMs)));
}

export async function pauseVoicePlayback(): Promise<{
  positionMs: number;
  durationMs: number;
} | null> {
  const player = getVoicePlayer();
  if (!player) return null;
  return player.pause();
}

export async function resumeVoicePlayback(): Promise<{
  positionMs: number;
  durationMs: number;
} | null> {
  const player = getVoicePlayer();
  if (!player) return null;
  return player.resume();
}

export async function seekVoicePlayback(positionMs: number): Promise<{
  positionMs: number;
  durationMs: number;
} | null> {
  const player = getVoicePlayer();
  if (!player) return null;
  const res = await player.seekTo(Math.max(0, Math.round(positionMs)));
  return res || null;
}

export async function getVoicePlaybackStatus(): Promise<VoicePlaybackStatus> {
  const player = getVoicePlayer();
  if (!player) {
    return {
      isPlaying: false,
      isPaused: false,
      uri: null,
      positionMs: 0,
      durationMs: 0,
    };
  }
  return player.getStatus();
}

export async function stopAiSpeech(): Promise<void> {
  const player = getVoicePlayer();
  if (!player) return;
  try {
    await player.stop();
  } catch {
  }
}

/**
 * Progressively synthesizes & speaks an AI reply chunk-by-chunk:
 * - Chunk 1 starts playing immediately while Chunks 2..N synthesize in parallel.
 * - Once all PCM chunks complete, stitches them into ONE persistent `.wav` voice recording
 *   so the user can replay, pause, and seek forward/backward anytime!
 * - Falls back seamlessly to Android native TTS if Gemini TTS is unavailable.
 */
export async function speakAiReplyProgressively(
  rawText: string,
  language: AiAnalysisLanguage = "ar",
  options?: {
    fileName?: string;
    voiceName?: string;
    onChunkStarted?: (chunkIndex: number, totalChunks: number) => void;
    onAudioSaved?: (saved: { uri: string; durationMs: number }) => void;
    isCancelled?: () => boolean;
  },
): Promise<{
  engine: "gemini" | "device" | "none";
  savedAudio?: { uri: string; durationMs: number };
}> {
  const player = getVoicePlayer();
  if (!player) {
    return { engine: "none" };
  }

  const chunks = splitTextIntoSpeechChunks(rawText);
  if (chunks.length === 0) {
    return { engine: "none" };
  }

  const fullClean = chunks.join(" ");
  const isArabic = /[\u0600-\u06FF]/.test(fullClean) || language === "ar";
  const resolvedLang: AiAnalysisLanguage = isArabic ? "ar" : "en";

  try {
    // Kick off prefetching of chunks (sliding window of 2 ahead) while playing chunk i immediately
    const chunkPromises: Array<
      Promise<{ audioBase64: string; mimeType: string } | null> | undefined
    > = new Array(chunks.length);

    const startChunkFetch = (index: number) => {
      if (index < 0 || index >= chunks.length || chunkPromises[index] !== undefined) return;
      chunkPromises[index] = synthesizeSpeechWithGemini(
        chunks[index],
        resolvedLang,
        options?.voiceName,
      ).catch(() => null);
    };

    startChunkFetch(0);
    if (chunks.length > 1) startChunkFetch(1);

    const pcmChunks: string[] = [];
    let sampleRate = 24000;
    let playedAnyGeminiChunk = false;

    for (let i = 0; i < chunks.length; i += 1) {
      if (options?.isCancelled?.()) {
        return { engine: playedAnyGeminiChunk ? "gemini" : "none" };
      }
      // Prefetch next chunks while current one plays
      startChunkFetch(i + 1);
      startChunkFetch(i + 2);

      const res = await chunkPromises[i];
      if (options?.isCancelled?.()) {
        return { engine: playedAnyGeminiChunk ? "gemini" : "none" };
      }

      if (!res || !res.audioBase64) {
        if (!playedAnyGeminiChunk) {
          throw new Error("Gemini TTS first chunk failed");
        }
        continue;
      }

      const lowerMime = (res.mimeType || "").toLowerCase();
      const isPcm = lowerMime.includes("pcm") || lowerMime.includes("audio/l16");
      if (isPcm) {
        sampleRate = parseSampleRate(res.mimeType);
        pcmChunks.push(res.audioBase64);
      }

      options?.onChunkStarted?.(i, chunks.length);
      playedAnyGeminiChunk = true;

      if (isPcm) {
        await player.playPcmBase64(res.audioBase64, sampleRate);
      } else {
        await player.playAudioBase64(res.audioBase64, "wav");
      }
    }

    if (pcmChunks.length > 0) {
      try {
        const saved = await player.savePcmChunksToWav(
          pcmChunks,
          sampleRate,
          options?.fileName || `ai_reply_${Date.now()}.wav`,
        );
        options?.onAudioSaved?.(saved);
        return { engine: "gemini", savedAudio: saved };
      } catch (saveErr) {
        console.warn("[AiVoiceService] Could not persist stitched WAV:", saveErr);
      }
    }

    if (playedAnyGeminiChunk) {
      return { engine: "gemini" };
    }
  } catch (err) {
    console.warn("[AiVoiceService] Gemini progressive TTS fallback to device TTS:", err);
  }

  if (options?.isCancelled?.()) {
    return { engine: "none" };
  }

  // Fallback: Android Native TextToSpeech
  try {
    const localeTag = isArabic ? "ar-EG" : "en-US";
    options?.onChunkStarted?.(0, 1);
    await player.speakText(fullClean, localeTag);
    return { engine: "device" };
  } catch (err) {
    console.warn("[AiVoiceService] Device TTS fallback failed:", err);
    return { engine: "none" };
  }
}

/**
 * Helper for live sentence-by-sentence streaming voice while the text itself is still streaming in!
 * Feeds completed sentences into Gemini TTS immediately, plays them in order as they arrive,
 * and saves the full combined `.wav` voice recording when finished.
 */
export function createLiveVoiceStreamer(
  language: AiAnalysisLanguage,
  fileName: string,
  callbacks: {
    voiceName?: string;
    onChunkStarted?: (chunkIndex: number) => void;
    onAudioSaved?: (saved: { uri: string; durationMs: number }) => void;
    onPlaybackDone?: () => void;
  },
) {
  const player = getVoicePlayer();
  let cancelled = false;
  let finishedInput = false;
  let cursorIndex = 0;
  let chunkCounter = 0;
  let sampleRate = 24000;
  const pcmChunks: string[] = [];
  const queue: Array<Promise<{ audioBase64: string; mimeType: string } | null>> = [];
  let draining = false;
  let playedCount = 0;

  const enqueueTextChunk = (rawChunk: string) => {
    if (cancelled || !player) return;
    const clean = stripMarkdownForSpeech(rawChunk);
    if (!clean || clean.length < 3) return;
    const isArabic = /[\u0600-\u06FF]/.test(clean) || language === "ar";
    const resolvedLang: AiAnalysisLanguage = isArabic ? "ar" : "en";
    const fetchPromise = synthesizeSpeechWithGemini(
      clean,
      resolvedLang,
      callbacks.voiceName,
    ).catch(() => null);
    queue.push(fetchPromise);
    drainQueue().catch(() => {});
  };

  const drainQueue = async () => {
    if (draining || !player) return;
    draining = true;
    try {
      while (queue.length > 0 && !cancelled) {
        const nextPromise = queue.shift()!;
        const res = await nextPromise;
        if (cancelled) break;
        if (!res || !res.audioBase64) continue;

        const lowerMime = (res.mimeType || "").toLowerCase();
        const isPcm = lowerMime.includes("pcm") || lowerMime.includes("audio/l16");
        if (isPcm) {
          sampleRate = parseSampleRate(res.mimeType);
          pcmChunks.push(res.audioBase64);
        }
        callbacks.onChunkStarted?.(chunkCounter);
        chunkCounter += 1;
        playedCount += 1;

        if (isPcm) {
          await player.playPcmBase64(res.audioBase64, sampleRate);
        } else {
          await player.playAudioBase64(res.audioBase64, "wav");
        }
      }

      if (finishedInput && queue.length === 0 && !cancelled) {
        if (pcmChunks.length > 0) {
          try {
            const saved = await player.savePcmChunksToWav(
              pcmChunks,
              sampleRate,
              fileName,
            );
            callbacks.onAudioSaved?.(saved);
          } catch (err) {
            console.warn("[LiveVoiceStreamer] Save WAV failed:", err);
          }
        }
        callbacks.onPlaybackDone?.();
      }
    } finally {
      draining = false;
      if (!cancelled && (queue.length > 0 || (finishedInput && pcmChunks.length > 0 && !playedCount))) {
        if (queue.length > 0) {
          drainQueue().catch(() => {});
        }
      }
    }
  };

  return {
    pushStreamedText(fullVisibleText: string) {
      if (cancelled || !player) return;
      const unseen = fullVisibleText.slice(cursorIndex);
      if (unseen.length < 45) return;

      // Find a clean sentence or newline boundary to start speaking ASAP!
      const boundaryRegex = /([.!?؟!؛\n]+)\s+/g;
      let match: RegExpExecArray | null;
      let lastEnd = -1;
      while ((match = boundaryRegex.exec(unseen)) !== null) {
        const endPos = match.index + match[0].length;
        if (endPos >= (chunkCounter === 0 ? 45 : 95)) {
          lastEnd = endPos;
          if (chunkCounter === 0) break; // Speak chunk 1 as early as possible!
        }
      }
      if (lastEnd > 0) {
        const piece = unseen.slice(0, lastEnd).trim();
        cursorIndex += lastEnd;
        enqueueTextChunk(piece);
      }
    },
    async finish(fullVisibleText: string) {
      if (cancelled || !player) {
        callbacks.onPlaybackDone?.();
        return;
      }
      const remaining = fullVisibleText.slice(cursorIndex).trim();
      cursorIndex = fullVisibleText.length;
      if (remaining) {
        for (const piece of splitTextIntoSpeechChunks(remaining)) {
          enqueueTextChunk(piece);
        }
      }
      finishedInput = true;
      if (!draining && queue.length === 0) {
        if (pcmChunks.length > 0) {
          try {
            const saved = await player.savePcmChunksToWav(
              pcmChunks,
              sampleRate,
              fileName,
            );
            callbacks.onAudioSaved?.(saved);
          } catch {
          }
        } else if (playedCount === 0 && fullVisibleText.trim()) {
          // If Gemini TTS failed completely, fall back to Android TTS
          const clean = stripMarkdownForSpeech(fullVisibleText);
          const isArabic = /[\u0600-\u06FF]/.test(clean) || language === "ar";
          callbacks.onChunkStarted?.(0);
          await player.speakText(clean, isArabic ? "ar-EG" : "en-US").catch(() => {});
        }
        callbacks.onPlaybackDone?.();
      } else {
        drainQueue().catch(() => {});
      }
    },
    cancel() {
      cancelled = true;
      queue.length = 0;
      stopAiSpeech().catch(() => {});
    },
  };
}

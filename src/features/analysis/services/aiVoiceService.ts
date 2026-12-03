import { NativeModules, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  fetchAvailableGeminiVoices,
  synthesizeSpeechWithGemini,
} from "../../../infrastructure/ai/aiService";
import { stripMarkdownForSpeech } from "../model/markdownFormatter";
import type { AiAnalysisLanguage } from "./aiAnalysisService";

const VOICE_REPLY_PREF_KEY = "@financy_ai_voice_reply_enabled_v1";
const VOICE_NAME_PREF_KEY = "@financy_ai_voice_name_v1";
const VOICE_CATALOG_CACHE_KEY = "@financy_ai_voice_catalog_v2";
const VOICE_CATALOG_LAST_CHECK_KEY = "@financy_ai_voice_catalog_checked_at_v2";
const VOICE_SAMPLE_CACHE_KEY = "@financy_ai_voice_sample_cache_v1";
const VOICE_REPLY_CACHE_KEY = "@financy_ai_tts_reply_cache_v1";
const MAX_CACHED_REPLY_ENTRIES = 80;
const VOICE_CATALOG_CHECK_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Check once per week

interface CachedVoiceSampleEntry {
  uri: string;
  durationMs: number;
  updatedAt: number;
}

export interface AiVoiceOption {
  name: string;
  label: string;
  style: string;
  gender: "F" | "M";
}

// Curated bilingual Gemini TTS voices that sound natural in both Egyptian Arabic & English
export const AI_VOICE_OPTIONS: AiVoiceOption[] = [
  { name: "Kore", label: "Kore", style: "Clear & Natural", gender: "F" },
  { name: "Aoede", label: "Aoede", style: "Warm & Friendly", gender: "F" },
  { name: "Sulafat", label: "Sulafat", style: "Soft & Conversational", gender: "F" },
  { name: "Puck", label: "Puck", style: "Upbeat & Lively", gender: "M" },
  { name: "Charon", label: "Charon", style: "Calm & Steady", gender: "M" },
  { name: "Orus", label: "Orus", style: "Confident & Deep", gender: "M" },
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
  fileExists?: (uri: string) => Promise<boolean>;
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
  saveAudioBase64ToFile?: (
    base64Audio: string,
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

export function getVoiceSampleCacheKey(
  voiceName: string,
  language: AiAnalysisLanguage,
): string {
  return `${voiceName.toLowerCase()}:${language}`;
}

function mergeVoiceOptions(
  base: AiVoiceOption[],
  incoming: AiVoiceOption[],
): { merged: AiVoiceOption[]; addedCount: number } {
  const result: AiVoiceOption[] = [];
  const seen = new Set<string>();

  for (const v of base) {
    if (!v?.name || !/^[a-zA-Z]{2,20}$/.test(v.name)) continue;
    const key = v.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      name: v.name,
      label: v.label || v.name,
      style: v.style || "Natural",
      gender: v.gender === "M" ? "M" : "F",
    });
  }

  let addedCount = 0;
  for (const v of incoming) {
    if (!v?.name || !/^[a-zA-Z]{2,20}$/.test(v.name)) continue;
    const key = v.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    addedCount += 1;
    result.push({
      name: v.name,
      label: v.label || v.name,
      style: v.style || "Natural",
      gender: v.gender === "M" ? "M" : "F",
    });
  }

  return { merged: result, addedCount };
}

export async function getCachedVoiceOptions(): Promise<AiVoiceOption[]> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_CATALOG_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return mergeVoiceOptions(AI_VOICE_OPTIONS, parsed).merged;
      }
    }
  } catch {
  }
  return AI_VOICE_OPTIONS;
}

export async function refreshAvailableVoices(): Promise<{
  voices: AiVoiceOption[];
  addedCount: number;
  ttsModels: string[];
}> {
  const currentCached = await getCachedVoiceOptions();
  const remote = await fetchAvailableGeminiVoices();
  const { merged, addedCount } = mergeVoiceOptions(
    currentCached,
    remote.voices || [],
  );
  try {
    await AsyncStorage.setItem(VOICE_CATALOG_CACHE_KEY, JSON.stringify(merged));
    await AsyncStorage.setItem(VOICE_CATALOG_LAST_CHECK_KEY, String(Date.now()));
  } catch {
  }
  return {
    voices: merged,
    addedCount,
    ttsModels: remote.ttsModels || [],
  };
}

/**
 * Automatically checks for new Gemini TTS voices at most once every 7 days.
 * Returns updated voices if a sync ran, or null if cache is still fresh / offline.
 */
export async function syncVoiceCatalogIfStale(): Promise<{
  voices: AiVoiceOption[];
  addedCount: number;
} | null> {
  try {
    const [lastCheckedRaw, cachedCatalogRaw] = await Promise.all([
      AsyncStorage.getItem(VOICE_CATALOG_LAST_CHECK_KEY),
      AsyncStorage.getItem(VOICE_CATALOG_CACHE_KEY),
    ]);
    const lastCheckedAt = lastCheckedRaw ? Number(lastCheckedRaw) : 0;
    const hasCachedCatalog = Boolean(cachedCatalogRaw);
    if (
      hasCachedCatalog &&
      Number.isFinite(lastCheckedAt) &&
      lastCheckedAt > 0 &&
      Date.now() - lastCheckedAt < VOICE_CATALOG_CHECK_TTL_MS
    ) {
      return null;
    }

    const res = await refreshAvailableVoices();
    return { voices: res.voices, addedCount: res.addedCount };
  } catch {
    // Offline or transient failure: stay on cached catalog and retry next open
    return null;
  }
}

async function readVoiceSampleCache(): Promise<
  Record<string, CachedVoiceSampleEntry>
> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_SAMPLE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, CachedVoiceSampleEntry>;
    }
  } catch {
  }
  return {};
}

async function writeVoiceSampleCache(
  cache: Record<string, CachedVoiceSampleEntry>,
): Promise<void> {
  try {
    await AsyncStorage.setItem(VOICE_SAMPLE_CACHE_KEY, JSON.stringify(cache));
  } catch {
  }
}

export async function getCachedVoiceSampleKeys(): Promise<string[]> {
  const cache = await readVoiceSampleCache();
  const player = getVoicePlayer();
  const keys = Object.keys(cache);
  if (!player?.fileExists || keys.length === 0) {
    return keys;
  }
  const validKeys: string[] = [];
  let pruned = false;
  for (const key of keys) {
    const uri = cache[key]?.uri;
    if (!uri) {
      delete cache[key];
      pruned = true;
      continue;
    }
    const exists = await player.fileExists(uri).catch(() => false);
    if (exists) {
      validKeys.push(key);
    } else {
      delete cache[key];
      pruned = true;
    }
  }
  if (pruned) {
    await writeVoiceSampleCache(cache);
  }
  return validKeys;
}

function hashSpeechCacheText(text: string): string {
  // Deterministic 53-bit FNV-1a-style hash for compact disk cache keys
  let h1 = 0x811c9dc5;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x5bd1e995);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

function buildReplyAudioCacheKey(rawText: string, voiceName?: string): string | null {
  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return null;
  const safeVoice = (voiceName || DEFAULT_AI_VOICE_NAME).toLowerCase().trim();
  return `${safeVoice}:${hashSpeechCacheText(clean)}`;
}

async function readReplyAudioCache(): Promise<Record<string, CachedVoiceSampleEntry>> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_REPLY_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, CachedVoiceSampleEntry>;
    }
  } catch {
  }
  return {};
}

async function writeReplyAudioCache(
  cache: Record<string, CachedVoiceSampleEntry>,
): Promise<void> {
  try {
    const entries = Object.entries(cache);
    if (entries.length > MAX_CACHED_REPLY_ENTRIES) {
      entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHED_REPLY_ENTRIES));
      await AsyncStorage.setItem(VOICE_REPLY_CACHE_KEY, JSON.stringify(trimmed));
      return;
    }
    await AsyncStorage.setItem(VOICE_REPLY_CACHE_KEY, JSON.stringify(cache));
  } catch {
  }
}

export async function getCachedAiReplyAudio(
  rawText: string,
  voiceName?: string,
): Promise<{ uri: string; durationMs: number } | null> {
  const key = buildReplyAudioCacheKey(rawText, voiceName);
  if (!key) return null;
  const cache = await readReplyAudioCache();
  const entry = cache[key];
  if (entry?.uri) {
    return { uri: entry.uri, durationMs: entry.durationMs || 0 };
  }
  return null;
}

export async function saveCachedAiReplyAudio(
  rawText: string,
  voiceName: string | undefined,
  saved: { uri: string; durationMs: number },
): Promise<void> {
  const key = buildReplyAudioCacheKey(rawText, voiceName);
  if (!key || !saved?.uri) return;
  const cache = await readReplyAudioCache();
  cache[key] = {
    uri: saved.uri,
    durationMs: saved.durationMs || 0,
    updatedAt: Date.now(),
  };
  await writeReplyAudioCache(cache);
}

export async function removeCachedAiReplyAudio(
  rawText: string,
  voiceName?: string,
): Promise<void> {
  const key = buildReplyAudioCacheKey(rawText, voiceName);
  if (!key) return;
  const cache = await readReplyAudioCache();
  if (cache[key]) {
    delete cache[key];
    await writeReplyAudioCache(cache);
  }
}

async function waitForFilePlaybackToFinish(
  player: NativeVoicePlayer,
  uri: string,
  expectedDurationMs: number,
  isCancelled?: () => boolean,
): Promise<void> {
  const maxWaitMs = Math.max(expectedDurationMs + 2500, 12000);
  const startedAt = Date.now();
  while (Date.now() - startedAt < maxWaitMs) {
    if (isCancelled?.()) return;
    await new Promise((resolve) => setTimeout(resolve, 140));
    if (isCancelled?.()) return;
    try {
      const status = await player.getStatus();
      if (!status.isPlaying || status.uri !== uri) {
        return;
      }
    } catch {
      return;
    }
  }
}

export async function getSelectedVoiceName(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_NAME_PREF_KEY);
    if (raw && /^[a-zA-Z]{2,20}$/.test(raw)) {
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
): Promise<{ fromCache: boolean; savedToCache: boolean; cacheKey: string }> {
  const cacheKey = getVoiceSampleCacheKey(voiceName, language);
  const player = getVoicePlayer();
  if (!player) return { fromCache: false, savedToCache: false, cacheKey };

  // 1. Check local cached .wav/.mp3 sample first (100% instant & offline!)
  const cache = await readVoiceSampleCache();
  const cached = cache[cacheKey];
  if (cached?.uri) {
    const exists = player.fileExists
      ? await player.fileExists(cached.uri).catch(() => true)
      : true;
    if (exists) {
      try {
        const started = await player.playFile(cached.uri, 0);
        await waitForFilePlaybackToFinish(
          player,
          cached.uri,
          started.durationMs || cached.durationMs || 4000,
          isCancelled,
        );
        return { fromCache: true, savedToCache: true, cacheKey };
      } catch {
        // Cached file corrupt on disk — remove stale entry and re-fetch
        delete cache[cacheKey];
        await writeVoiceSampleCache(cache);
      }
    } else {
      delete cache[cacheKey];
      await writeVoiceSampleCache(cache);
    }
  }

  if (isCancelled?.()) return { fromCache: false, savedToCache: false, cacheKey };

  // 2. First time only: synthesize sample via Gemini TTS & cache permanently on disk!
  const sampleText =
    language === "ar"
      ? "أهلاً بيك! أنا مساعدك المالي في فاينانسي، وده صوتي الجديد."
      : "Hey there! I'm your Financy AI assistant, and this is how I sound.";

  const res = await synthesizeSpeechWithGemini(sampleText, language, voiceName);
  const lowerMime = (res.mimeType || "").toLowerCase();
  const isPcm = lowerMime.includes("pcm") || lowerMime.includes("audio/l16");
  const sampleRate = parseSampleRate(res.mimeType || "");
  const ext = lowerMime.includes("mp3") || lowerMime.includes("mpeg")
    ? "mp3"
    : lowerMime.includes("ogg")
      ? "ogg"
      : "wav";
  const safeFileName = `voice_sample_${voiceName.toLowerCase()}_${language}.${isPcm ? "wav" : ext}`;

  // ALWAYS persist to disk even if user tapped another voice mid-download so the sample is cached!
  let saved: { uri: string; durationMs: number } | null = null;
  try {
    if (isPcm) {
      saved = await player.savePcmChunksToWav(
        [res.audioBase64],
        sampleRate,
        safeFileName,
      );
    } else if (player.saveAudioBase64ToFile) {
      saved = await player.saveAudioBase64ToFile(res.audioBase64, safeFileName);
    } else {
      saved = await player.savePcmChunksToWav(
        [res.audioBase64],
        sampleRate,
        safeFileName,
      );
    }
  } catch (saveErr) {
    console.warn("[AiVoiceService] Could not cache voice sample:", saveErr);
  }

  if (saved?.uri) {
    // Re-read cache so concurrent sample downloads don't overwrite each other!
    const latestCache = await readVoiceSampleCache();
    latestCache[cacheKey] = {
      uri: saved.uri,
      durationMs: saved.durationMs,
      updatedAt: Date.now(),
    };
    await writeVoiceSampleCache(latestCache);

    if (isCancelled?.()) {
      return { fromCache: false, savedToCache: true, cacheKey };
    }
    const started = await player.playFile(saved.uri, 0);
    await waitForFilePlaybackToFinish(
      player,
      saved.uri,
      started.durationMs || saved.durationMs || 4000,
      isCancelled,
    );
    return { fromCache: false, savedToCache: true, cacheKey };
  }

  // Fallback playback if disk save somehow failed — do NOT claim savedToCache!
  if (!isCancelled?.()) {
    if (isPcm) {
      await player.playPcmBase64(res.audioBase64, sampleRate);
    } else {
      await player.playAudioBase64(res.audioBase64, ext);
    }
  }
  return { fromCache: false, savedToCache: false, cacheKey };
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
function resolveSpeechLanguage(
  text: string,
  fallback: AiAnalysisLanguage,
): AiAnalysisLanguage {
  if (/[\u0600-\u06FF]/.test(text)) return "ar";
  if (/[a-zA-Z]/.test(text)) return "en";
  return fallback;
}

export async function speakAiReplyProgressively(
  rawText: string,
  language: AiAnalysisLanguage = "ar",
  options?: {
    fileName?: string;
    voiceName?: string;
    onChunkStarted?: (chunkIndex: number, totalChunks: number) => void;
    onAudioSaved?: (saved: { uri: string; durationMs: number }) => void;
    onPlayCachedFileStarted?: (started: { uri: string; durationMs: number; positionMs: number }) => void;
    isCancelled?: () => boolean;
  },
): Promise<{
  engine: "gemini" | "device" | "none";
  savedAudio?: { uri: string; durationMs: number };
  fromCache?: boolean;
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
  const resolvedLang: AiAnalysisLanguage = resolveSpeechLanguage(
    fullClean,
    language,
  );
  const isArabic = resolvedLang === "ar";
  const resolvedVoice = options?.voiceName || DEFAULT_AI_VOICE_NAME;
  const persistentFileName =
    options?.fileName || `ai_tts_${hashSpeechCacheText(fullClean)}.wav`;

  // 0. Check persistent disk TTS cache FIRST — instant playback, zero regeneration!
  const cachedEntry = await getCachedAiReplyAudio(rawText, resolvedVoice);
  if (cachedEntry?.uri) {
    try {
      const started = await player.playFile(cachedEntry.uri, 0);
      const normalizedSaved = {
        uri: cachedEntry.uri,
        durationMs: started.durationMs || cachedEntry.durationMs || 0,
      };
      options?.onAudioSaved?.(normalizedSaved);
      options?.onPlayCachedFileStarted?.({
        uri: cachedEntry.uri,
        durationMs: normalizedSaved.durationMs,
        positionMs: started.positionMs || 0,
      });
      return { engine: "gemini", savedAudio: normalizedSaved, fromCache: true };
    } catch {
      await removeCachedAiReplyAudio(rawText, resolvedVoice);
    }
  }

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
        resolvedVoice,
      ).catch(() => null);
    };

    startChunkFetch(0);
    if (chunks.length > 1) startChunkFetch(1);

    const pcmChunks: string[] = [];
    let firstNonPcmAudio: { base64: string; ext: string } | null = null;
    let sampleRate = 24000;
    let playedAnyGeminiChunk = false;
    let playbackCancelled = false;

    for (let i = 0; i < chunks.length; i += 1) {
      if (options?.isCancelled?.()) {
        playbackCancelled = true;
      }

      // Even if user paused/stopped playback mid-way, keep fetching the remaining chunks silently
      // so the complete seekable WAV still finishes caching and the player NEVER disappears!
      startChunkFetch(i + 1);
      startChunkFetch(i + 2);

      const res = await chunkPromises[i];
      if (!res || !res.audioBase64) {
        if (!playedAnyGeminiChunk && !playbackCancelled) {
          throw new Error("Gemini TTS first chunk failed");
        }
        continue;
      }

      const lowerMime = (res.mimeType || "").toLowerCase();
      const isPcm = lowerMime.includes("pcm") || lowerMime.includes("audio/l16");
      if (isPcm) {
        sampleRate = parseSampleRate(res.mimeType);
      } else if (!firstNonPcmAudio) {
        const ext = lowerMime.includes("mp3") || lowerMime.includes("mpeg") ? "mp3" : "wav";
        firstNonPcmAudio = { base64: res.audioBase64, ext };
      }
      // savePcmChunksToWav natively handles raw PCM16, RIFF WAV, and MP3/OGG magic bytes!
      pcmChunks.push(res.audioBase64);

      if (options?.isCancelled?.()) {
        playbackCancelled = true;
      }

      // Single-chunk fast path: persist audio BEFORE playing so seek/pause/timer work immediately!
      if (chunks.length === 1) {
        try {
          const saved = await player.savePcmChunksToWav(
            pcmChunks,
            sampleRate,
            persistentFileName,
          );
          await saveCachedAiReplyAudio(rawText, resolvedVoice, saved);
          options?.onAudioSaved?.(saved);
          if (!playbackCancelled && !options?.isCancelled?.()) {
            const started = await player.playFile(saved.uri, 0);
            options?.onPlayCachedFileStarted?.({
              uri: saved.uri,
              durationMs: started.durationMs || saved.durationMs || 0,
              positionMs: started.positionMs || 0,
            });
          }
          return { engine: "gemini", savedAudio: saved };
        } catch (singleSaveErr) {
          console.warn("[AiVoiceService] Single-chunk WAV save failed:", singleSaveErr);
        }
      }

      if (!playbackCancelled) {
        options?.onChunkStarted?.(i, chunks.length);
        playedAnyGeminiChunk = true;

        try {
          if (isPcm) {
            await player.playPcmBase64(res.audioBase64, sampleRate);
          } else {
            await player.playAudioBase64(res.audioBase64, firstNonPcmAudio?.ext || "wav");
          }
        } catch {
          // Playback interrupted/stopped — continue gathering remaining chunks for cache
          playbackCancelled = true;
        }
      }
    }

    if (pcmChunks.length > 0) {
      try {
        const saved = await player.savePcmChunksToWav(
          pcmChunks,
          sampleRate,
          persistentFileName,
        );
        await saveCachedAiReplyAudio(rawText, resolvedVoice, saved);
        options?.onAudioSaved?.(saved);
        return { engine: "gemini", savedAudio: saved };
      } catch (saveErr) {
        console.warn("[AiVoiceService] Could not persist stitched WAV:", saveErr);
      }
    } else if (firstNonPcmAudio && player.saveAudioBase64ToFile) {
      try {
        const outName = persistentFileName.replace(/\.wav$/i, `.${firstNonPcmAudio.ext}`);
        const saved = await player.saveAudioBase64ToFile(firstNonPcmAudio.base64, outName);
        await saveCachedAiReplyAudio(rawText, resolvedVoice, saved);
        options?.onAudioSaved?.(saved);
        return { engine: "gemini", savedAudio: saved };
      } catch (saveErr) {
        console.warn("[AiVoiceService] Could not persist non-PCM audio:", saveErr);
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
  let playbackMuted = false;
  let finishedInput = false;
  let fullMessageText = "";
  let cursorIndex = 0;
  let chunkCounter = 0;
  let sampleRate = 24000;
  const pcmChunks: string[] = [];
  const queue: Array<Promise<{ audioBase64: string; mimeType: string } | null>> = [];
  let draining = false;
  let playedCount = 0;
  let didSaveWav = false;

  const persistStitchedWav = async () => {
    if (didSaveWav || !player || pcmChunks.length === 0) return;
    didSaveWav = true;
    try {
      const saved = await player.savePcmChunksToWav(
        pcmChunks,
        sampleRate,
        fileName,
      );
      if (fullMessageText.trim()) {
        await saveCachedAiReplyAudio(
          fullMessageText,
          callbacks.voiceName || DEFAULT_AI_VOICE_NAME,
          saved,
        );
      }
      callbacks.onAudioSaved?.(saved);
    } catch (err) {
      didSaveWav = false;
      console.warn("[LiveVoiceStreamer] Save WAV failed:", err);
    }
  };

  const enqueueTextChunk = (rawChunk: string) => {
    if (!player) return;
    const clean = stripMarkdownForSpeech(rawChunk);
    if (!clean || clean.length < 3) return;
    const resolvedLang = resolveSpeechLanguage(clean, language);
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
      while (queue.length > 0) {
        const nextPromise = queue.shift()!;
        const res = await nextPromise;
        if (!res || !res.audioBase64) continue;

        const lowerMime = (res.mimeType || "").toLowerCase();
        const isPcm = lowerMime.includes("pcm") || lowerMime.includes("audio/l16");
        if (isPcm) {
          sampleRate = parseSampleRate(res.mimeType);
        }
        pcmChunks.push(res.audioBase64);

        if (!playbackMuted) {
          callbacks.onChunkStarted?.(chunkCounter);
          chunkCounter += 1;
          playedCount += 1;

          try {
            if (isPcm) {
              await player.playPcmBase64(res.audioBase64, sampleRate);
            } else {
              await player.playAudioBase64(res.audioBase64, "wav");
            }
          } catch {
            playbackMuted = true;
          }
        }
      }

      if (finishedInput && queue.length === 0) {
        await persistStitchedWav();
        callbacks.onPlaybackDone?.();
      }
    } finally {
      draining = false;
      if (queue.length > 0) {
        drainQueue().catch(() => {});
      }
    }
  };

  return {
    pushStreamedText(fullVisibleText: string) {
      if (!player) return;
      fullMessageText = fullVisibleText;
      if (playbackMuted) return;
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
      fullMessageText = fullVisibleText;
      if (!player) {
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
          await persistStitchedWav();
        } else if (!playbackMuted && playedCount === 0 && fullVisibleText.trim()) {
          // If Gemini TTS failed completely, fall back to Android TTS
          const clean = stripMarkdownForSpeech(fullVisibleText);
          const fallbackLang = resolveSpeechLanguage(clean, language);
          callbacks.onChunkStarted?.(0);
          await player.speakText(clean, fallbackLang === "ar" ? "ar-EG" : "en-US").catch(() => {});
        }
        callbacks.onPlaybackDone?.();
      } else {
        drainQueue().catch(() => {});
      }
    },
    cancel() {
      // Stop playback immediately, but allow already-queued chunks to finish caching to WAV
      playbackMuted = true;
      stopAiSpeech().catch(() => {});
      if (pcmChunks.length > 0 && queue.length === 0) {
        void persistStitchedWav();
      }
    },
  };
}

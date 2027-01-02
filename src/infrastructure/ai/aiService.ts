/**
 * AI Service — Cloud Fallback & Hybrid AI for Transaction & Receipt Parsing
 *
 * Supports:
 * - Direct Multimodal Vision: Sends resized receipt images (capped at 1080w/1920h)
 *   directly to Google Gemini for 100% accurate OCR + item extraction.
 * - Google Gemini (Gemini-3.6-Flash / 500 requests per day)
 * - Groq (Llama 3.3 70B)
 * - OpenAI (GPT-4o-mini)
 */

import { Image } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import NetInfo from "@react-native-community/netinfo";
import { Category, ParsedTransaction, TransactionType } from "../../shared/types";
import { normalizeMoney, parseMoneyInput, sumMoney } from "../../shared/utils";
import { redactFinancialText, wrapUntrustedData } from "../../shared/utils/privacyRedactor";
import { guessCategoryId } from "../../features/categories/utils/categoryDictionary";
import { detectCategory } from "../../features/voice/services/voiceParser";
import { getAIConfig } from "./aiConfigService";
import {
  fetchHostedGeminiVoices,
  generateWithHostedGemini,
  streamWithHostedGemini,
  synthesizeWithHostedGemini,
  type HostedGeminiVoiceOption,
  type HostedGeminiVoicesResponse,
} from "./geminiGateway";
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_TTS_FALLBACK_MODELS,
  buildUnavailableGeminiModelsMessage,
  getAvailableGeminiModels,
  markModelRateLimited,
  markModelOverloadedForSession,
  recordModelSuccess,
  isRateLimitError,
  isOverloadOrPressureError,
} from "./geminiQuotaService";
import type { OcrReceiptItem, OcrReceiptResult, OcrDebugReport, OcrLineDebug } from "../../features/receipts/services/ocrService";

// ── Types ────────────────────────────────────────────────────────────────

export interface PreparedImage {
  base64: string;
  mimeType: string;
  width?: number;
  height?: number;
}

export interface PreparedAudio {
  base64: string;
  mimeType: string;
}

export type PreparedMedia = PreparedImage | PreparedAudio;

export interface VoiceAudioAIResult {
  transactions: ParsedTransaction[];
  transcript: string;
}

interface AIExtractedSingle {
  amount?: number;
  type?: "income" | "expense";
  description?: string;
  date?: string;
  categoryHint?: string;
}

interface AIExtractedItem {
  name: string;
  quantity?: number;
  price: number;
  unitPrice?: number;
  categoryHint?: string;
}

interface AIExtractedReceipt {
  merchant?: string | null;
  date?: string | null;
  total?: number | null;
  discount?: number | null;
  type?: "expense" | "income";
  items?: AIExtractedItem[];
}

// ── Connectivity check ──────────────────────────────────────────────────

export async function isOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch();
    return state.isConnected === true;
  } catch {
    return false;
  }
}

// ── Image Preprocessor (Cap at 1024w max / 1600h max, preserve aspect ratio) ─

export async function prepareReceiptImage(imageUri: string): Promise<PreparedImage> {
  const MAX_WIDTH = 1024;
  const MAX_HEIGHT = 1600;

  try {
    const { manipulateAsync, SaveFormat } = await import("expo-image-manipulator");

    // 1. Get original dimensions to compute proportional scale
    let originalWidth = 0;
    let originalHeight = 0;

    await new Promise<void>((resolve) => {
      Image.getSize(
        imageUri,
        (w, h) => {
          originalWidth = w;
          originalHeight = h;
          resolve();
        },
        () => resolve()
      );
    });

    const actions: any[] = [];

    if (originalWidth > 0 && originalHeight > 0) {
      const scaleW = MAX_WIDTH / originalWidth;
      const scaleH = MAX_HEIGHT / originalHeight;
      const scale = Math.min(scaleW, scaleH, 1); // Only downscale, never upscale

      if (scale < 1) {
        actions.push({
          resize: {
            width: Math.round(originalWidth * scale),
            height: Math.round(originalHeight * scale),
          },
        });
      }
    } else {
      // If dimensions could not be read, cap width at 1024 (expo auto-calculates height)
      actions.push({ resize: { width: MAX_WIDTH } });
    }

    const result = await manipulateAsync(imageUri, actions, {
      compress: 0.75,
      format: SaveFormat.JPEG,
      base64: true,
    });

    if (result.base64) {
      return {
        base64: result.base64,
        mimeType: "image/jpeg",
        width: result.width,
        height: result.height,
      };
    }
  } catch (err) {
    console.warn("[AIService] expo-image-manipulator failed, falling back to raw base64:", err);
  }

  // Fallback: read directly as base64
  const base64 = await FileSystem.readAsStringAsync(imageUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return { base64, mimeType: "image/jpeg" };
}

function detectAudioMimeType(audioUri: string): string {
  const clean = audioUri.split("?")[0].toLowerCase();
  if (clean.endsWith(".mp3")) return "audio/mp3";
  if (clean.endsWith(".m4a") || clean.endsWith(".mp4")) return "audio/mp4";
  if (clean.endsWith(".aac")) return "audio/aac";
  if (clean.endsWith(".ogg")) return "audio/ogg";
  if (clean.endsWith(".webm")) return "audio/webm";
  if (clean.endsWith(".flac")) return "audio/flac";
  if (clean.endsWith(".caf")) return "audio/x-caf";
  return "audio/wav";
}

export async function prepareVoiceAudio(audioUri: string): Promise<PreparedAudio> {
  const base64 = await FileSystem.readAsStringAsync(audioUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  if (!base64) {
    throw new Error("Voice recording file is empty.");
  }
  const approxBytes = Math.floor((base64.length * 3) / 4);
  if (approxBytes > 6.5 * 1024 * 1024) {
    throw new Error("Voice recording is too long to analyze. Please keep recordings under 1 minute.");
  }
  return {
    base64,
    mimeType: detectAudioMimeType(audioUri),
  };
}

function buildGeminiGenerationConfig(
  model: string,
  includeThinking = true,
  includeJsonMime = true,
): Record<string, unknown> {
  const isGemma = model.startsWith("gemma-");
  const generationConfig: Record<string, unknown> =
    includeJsonMime && !isGemma
      ? { responseMimeType: "application/json", temperature: 0.1, maxOutputTokens: 2048 }
      : { temperature: 0.1, maxOutputTokens: 2048 };
  if (includeThinking && !isGemma) {
    if (model.startsWith("gemini-3")) {
      generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
    } else if (model.startsWith("gemini-2.5-flash")) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
  }
  return generationConfig;
}

function extractGeminiResponseText(data: any): string | undefined {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return undefined;
  const nonThought = parts
    .filter((part: any) => !part?.thought && typeof part?.text === "string" && part.text.trim().length > 0)
    .map((part: any) => part.text);
  if (nonThought.length > 0) return nonThought.join("\n").trim();
  const fallback = parts
    .filter((part: any) => typeof part?.text === "string" && part.text.trim().length > 0)
    .map((part: any) => part.text);
  return fallback.length > 0 ? fallback.join("\n").trim() : undefined;
}

function extractGeminiStreamDelta(data: any): string | undefined {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return undefined;
  const nonThought = parts
    .filter((part: any) => !part?.thought && typeof part?.text === "string" && part.text.length > 0)
    .map((part: any) => part.text);
  return nonThought.length > 0 ? nonThought.join("") : undefined;
}

function isRetryableGeminiStatus(status: number): boolean {
  return status === 429 || status === 404 || status === 408 || status === 500 || status === 502 || status === 503 || status === 504;
}

function parseDatePreservingCurrentTime(dateStr?: string | null): Date {
  const now = new Date();
  if (!dateStr) return now;
  const trimmed = String(dateStr).trim();
  const isoDateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateOnly) {
    const year = parseInt(isoDateOnly[1], 10);
    const month = parseInt(isoDateOnly[2], 10) - 1;
    const day = parseInt(isoDateOnly[3], 10);
    const localDate = new Date(
      year,
      month,
      day,
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
      now.getMilliseconds(),
    );
    if (!isNaN(localDate.getTime())) {
      return localDate;
    }
  }
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    if (
      parsed.getUTCHours() === 0 &&
      parsed.getUTCMinutes() === 0 &&
      parsed.getUTCSeconds() === 0 &&
      parsed.getUTCMilliseconds() === 0
    ) {
      return new Date(
        parsed.getUTCFullYear(),
        parsed.getUTCMonth(),
        parsed.getUTCDate(),
        now.getHours(),
        now.getMinutes(),
        now.getSeconds(),
        now.getMilliseconds(),
      );
    }
    return parsed;
  }
  return now;
}

// ── Helper: Call LLM (Text or Multimodal Vision/Audio) ───────────────────

async function callDirectGeminiModel(
  apiKey: string,
  model: string,
  parts: any[],
  includeThinking = true,
): Promise<{ text?: string; retryable?: boolean; rateLimited?: boolean; overloaded?: boolean; errorMessage?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: buildGeminiGenerationConfig(model, includeThinking),
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const errMsg = formatDirectGeminiErrorMessage(errJson, res.status);
      if (includeThinking && res.status === 400 && /thinking/i.test(errMsg)) {
        return callDirectGeminiModel(apiKey, model, parts, false);
      }
      if (isRateLimitError(res.status, errJson.error, errMsg)) {
        return { retryable: true, rateLimited: true, overloaded: false, errorMessage: errMsg };
      }
      const overloaded = isOverloadOrPressureError(res.status, errJson.error, errMsg);
      return {
        retryable: isRetryableGeminiStatus(res.status) || overloaded,
        rateLimited: false,
        overloaded,
        errorMessage: `Gemini (${model}) error ${res.status}: ${errMsg}`,
      };
    }
    const data = await res.json();
    const text = extractGeminiResponseText(data);
    if (!text) {
      return { retryable: true, errorMessage: `Empty response from ${model}` };
    }
    return { text };
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") {
      return { retryable: true, overloaded: true, errorMessage: `${model} timed out (30s)` };
    }
    const msg = err.message || "Network error";
    return {
      retryable: true,
      overloaded: isOverloadOrPressureError(undefined, err, msg),
      errorMessage: msg,
    };
  }
}

async function callChatModel(
  systemPrompt: string,
  userPrompt: string,
  mediaInput?: PreparedMedia,
  preferredModelsOverride?: string[],
): Promise<string> {
  const config = await getAIConfig();
  const apiKey = config.apiKey ? config.apiKey.trim() : "";

  // 1. Google Gemini (Multi-model auto-fallback & daily quota management)
  if (config.provider === "gemini") {
    const preferredModel = config.model ? config.model.toLowerCase().trim() : DEFAULT_GEMINI_MODEL;
    let candidateModels = await getAvailableGeminiModels(preferredModel);
    if (Array.isArray(preferredModelsOverride) && preferredModelsOverride.length > 0) {
      const merged: string[] = [];
      for (const m of preferredModelsOverride) {
        const clean = m.toLowerCase().trim();
        if (clean && !merged.includes(clean)) merged.push(clean);
      }
      for (const m of candidateModels) {
        if (!merged.includes(m)) merged.push(m);
      }
      candidateModels = merged;
    }

    if (candidateModels.length === 0) {
      throw new Error(await buildUnavailableGeminiModelsMessage());
    }

    const parts: any[] = [
      { text: `${systemPrompt}\n\n[USER INSTRUCTION]:\n${userPrompt}` },
    ];

    if (mediaInput && mediaInput.base64) {
      parts.push({
        inlineData: {
          mimeType: mediaInput.mimeType,
          data: mediaInput.base64,
        },
      });
    }

    let lastError: Error | null = null;

    if (apiKey) {
      for (const model of candidateModels) {
        const result = await callDirectGeminiModel(apiKey, model, parts);
        if (result.text) {
          await recordModelSuccess(model);
          return result.text;
        }
        if (result.rateLimited) {
          await markModelRateLimited(model, result.errorMessage);
        } else if (result.overloaded) {
          markModelOverloadedForSession(model);
        }
        const errMsg = result.errorMessage || `Model ${model} failed`;
        console.warn(`[AIService] Request failed with model ${model}: ${errMsg}`);
        lastError = new Error(errMsg);
        if (result.retryable) continue;
        throw lastError;
      }

      throw lastError || new Error("Failed to get response from any Gemini model.");
    }

    // Hosted Gemini Gateway (Worker tries models server-side in a single media upload;
    // client also falls back if an older single-model worker deployment responds with retryable failure)
    for (let i = 0; i < candidateModels.length; i += 1) {
      const remainingModels = candidateModels.slice(i);
      const primaryModel = remainingModels[0];
      try {
        const response = await generateWithHostedGemini(remainingModels, [{ role: "user", parts }]);
        if (Array.isArray(response.rateLimitedModels)) {
          for (const limitedModel of response.rateLimitedModels) {
            await markModelRateLimited(
              limitedModel,
              response.rateLimitReasons?.[limitedModel] || "Quota exceeded (429)",
            );
          }
        }
        if (Array.isArray(response.overloadedModels)) {
          for (const overloadedModel of response.overloadedModels) {
            markModelOverloadedForSession(overloadedModel);
          }
        }
        const usedModel = response.model || primaryModel;
        if (!response.text) {
          throw new Error(`Empty response from ${usedModel}`);
        }
        await recordModelSuccess(usedModel);
        return response.text;
      } catch (err: any) {
        if (Array.isArray(err.details?.rateLimitedModels)) {
          for (const limitedModel of err.details.rateLimitedModels) {
            await markModelRateLimited(
              limitedModel,
              err.details?.rateLimitReasons?.[limitedModel] || err.message,
            );
          }
        }
        if (Array.isArray(err.details?.overloadedModels)) {
          for (const overloadedModel of err.details.overloadedModels) {
            markModelOverloadedForSession(overloadedModel);
          }
        }

        const hostedQuotaLimit = err.code === "resource-exhausted";
        const hostedModelRateLimit = hostedQuotaLimit && err.details?.model === primaryModel;
        if (hostedModelRateLimit) {
          await markModelRateLimited(primaryModel, err.message);
        } else if (isOverloadOrPressureError(err.details?.upstreamStatus, err.details, err.message, err.code)) {
          markModelOverloadedForSession(err.details?.model || primaryModel);
        }

        const errMsg = hostedModelRateLimit
          ? `${primaryModel} quota reached`
          : err.name === "AbortError"
            ? "Request timed out"
            : err.message || "Network error";
        console.warn(`[AIService] Hosted request failed (${primaryModel}): ${errMsg}`);
        lastError = err;

        if (err.code === "unauthenticated") {
          throw new Error("Sign in to use hosted Gemini, or add your own Gemini API key in Settings.");
        }
        if (hostedQuotaLimit && !hostedModelRateLimit && !Array.isArray(err.details?.rateLimitedModels)) {
          // User/global worker D1 daily limit reached
          throw err;
        }
        // If worker already tried server-side fallback (returns upstreamStatus or rateLimitedModels list),
        // don't re-upload the entire media payload in a client loop.
        const workerHandledFallback =
          Boolean(err.details?.upstreamStatus) ||
          Array.isArray(err.details?.rateLimitedModels);
        if (workerHandledFallback) {
          throw err;
        }

        const canRetryNextModel =
          hostedModelRateLimit ||
          err.code === "unavailable" ||
          err.code === "deadline-exceeded" ||
          err.code === "upstream-error";
        if (canRetryNextModel && i + 1 < candidateModels.length) {
          continue;
        }
        throw err;
      }
    }

    throw lastError || new Error("Failed to get response from any Gemini model.");
  }

  // 2. Groq (Free: Llama 3.3 70B)
  if (config.provider === "groq" && apiKey) {
    if (mediaInput && mediaInput.mimeType.startsWith("audio/")) {
      throw new Error("Direct voice audio analysis requires Google Gemini.");
    }
    const imageInput = mediaInput;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    let userContent: any = userPrompt;
    if (imageInput && imageInput.base64) {
      userContent = [
        { type: "text", text: userPrompt || "Extract all items from this receipt" },
        {
          type: "image_url",
          image_url: {
            url: `data:${imageInput.mimeType};base64,${imageInput.base64}`,
          },
        },
      ];
    }

    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: imageInput ? "llama-3.2-11b-vision-preview" : config.model || "llama-3.3-70b-versatile",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
          temperature: 0.1,
          response_format: { type: "json_object" },
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || `Groq API error ${res.status}`);
      }

      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error("Empty response from Groq");
      return content;
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err.name === "AbortError") throw new Error("Groq request timed out");
      throw err;
    }
  }

  // 3. OpenAI (GPT-4o-mini)
  if (config.provider === "openai" && apiKey) {
    if (mediaInput && mediaInput.mimeType.startsWith("audio/")) {
      throw new Error("Direct voice audio analysis requires Google Gemini.");
    }
    const imageInput = mediaInput;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    let userContent: any = userPrompt;
    if (imageInput && imageInput.base64) {
      userContent = [
        { type: "text", text: userPrompt || "Extract all items from this receipt" },
        {
          type: "image_url",
          image_url: {
            url: `data:${imageInput.mimeType};base64,${imageInput.base64}`,
          },
        },
      ];
    }

    try {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: config.model || "gpt-4o-mini",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
          temperature: 0.1,
          response_format: { type: "json_object" },
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || `OpenAI API error ${res.status}`);
      }

      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error("Empty response from OpenAI");
      return content;
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err.name === "AbortError") throw new Error("OpenAI request timed out");
      throw err;
    }
  }

  throw new Error(
    "Cloud AI requires an API key. Add your free Google Gemini key in Settings > Cloud AI Assistant (100% free at aistudio.google.com)."
  );
}

function cleanJsonContent(content: string): string {
  let cleaned = content.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  }
  return cleaned;
}

// ── Single Transaction Parser (Voice / Quick Text) ──────────────────────

const SINGLE_SYSTEM_PROMPT = `أنت مساعد مالي ذكي. مهمتك هي استخراج بيانات المعاملة المالية من النص المعطى.

أعد النتيجة كـ JSON فقط (بدون أي نص إضافي) بالحقول التالية:
{
  "amount": رقم (المبلغ),
  "type": "income" أو "expense",
  "description": "وصف المعاملة",
  "date": "YYYY-MM-DD" أو null,
  "categoryHint": "تلميح الفئة مثل: طعام، مواصلات، راتب..."
}

إذا لم تستطع استخراج حقل معين، اتركه null.
دائماً أعد JSON فقط بدون أي شرح.`;

export async function parseWithAI(rawText: string): Promise<ParsedTransaction> {
  const online = await isOnline();
  if (!online) {
    return {
      confidence: 0,
      rawText,
      note: "No internet connection",
    };
  }

  try {
    const safeInput = wrapUntrustedData("transaction_text", redactFinancialText(rawText), 1200);
    const content = await callChatModel(SINGLE_SYSTEM_PROMPT, safeInput);
    const cleaned = cleanJsonContent(content);
    const extracted: AIExtractedSingle = JSON.parse(cleaned);

    let fieldsFound = 0;
    if (extracted.amount) fieldsFound++;
    if (extracted.type) fieldsFound++;
    if (extracted.description) fieldsFound++;

    return {
      amount: extracted.amount ?? undefined,
      type: (extracted.type as TransactionType) ?? "expense",
      description: extracted.description ?? undefined,
      date: parseDatePreservingCurrentTime(extracted.date),
      categoryHint: extracted.categoryHint ?? undefined,
      confidence: Math.min(fieldsFound / 3 + 0.2, 1),
      rawText,
    };
  } catch (error) {
    console.error("[AIService] Parse single failed:", error);
    return {
      confidence: 0,
      rawText,
      note: `خطأ في الذكاء الاصطناعي: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

// ── Metadata & Exclusion Filter ──────────────────────────────────────────

/**
 * Returns true if a given line or extracted item name represents receipt metadata,
 * totals, tax, fees, payment info, cashier, or table info rather than an actual
 * purchased product or service.
 */
export function isReceiptMetadataOrTotal(text: string): boolean {
  if (!text) return true;
  const t = text.trim();
  if (t.length < 2) return true;

  // 1. Totals, subtotals, balance, net amounts, settlements
  if (
    /^(?:grand\s*)?total\b/i.test(t) ||
    /^sub\s*total\b/i.test(t) ||
    /^net\s*(?:total|amount|due)?\b/i.test(t) ||
    /^balance\s*(?:due)?\b/i.test(t) ||
    /^amount\s*due\b/i.test(t) ||
    /^(?:[0-9.,\s]+)?(?:total|grand\s*total|subtotal|net)\b/i.test(t) ||
    /^(?:المجموع|مجموع|الإجمالي|إجمالي|الاجمالي|اجمالي|الصافي|صافي|صافي\s*المبلغ|المبلغ\s*المطلوب|المطلوب\s*سداده|المجموع\s*الكلي|مجموع\s*كلي|جملة\s*الفاتورة|الجملة|جملة|المستحق|مستحق|صافي\s*الفاتورة|صافي\s*القيمة)(?:[\s:#\d]|$|\b)/i.test(t) ||
    /^[0-9.,\s]+(?:المجموع|مجموع|الإجمالي|إجمالي|الاجمالي|اجمالي|الصافي|صافي|الجملة|جملة|المستحق)(?:[\s:#]|$)/i.test(t)
  ) {
    return true;
  }

  // 2. Receipt / Invoice / Order / Slip / Dispatch / PO / Reference numbers & IDs
  if (
    /^(?:dispatch\s*slip|delivery\s*slip|packing\s*slip|delivery\s*note|purchase\s*order|sales\s*order|work\s*order|receipt|rec|invoice|inv|bill|order|chk|check|ticket|txn|trans|slip|dispatch|po|so|quote|quotation|ref|reference)\s*(?:#|no\.?|num\.?|number|id|code)?\s*[:#/-]?\s*\d+/i.test(t) ||
    /^(?:dispatch\s*slip|delivery\s*slip|packing\s*slip|receipt|rec|invoice|inv|bill|order|chk|check|ticket|slip|dispatch)\s*(?:#|no\.?|num\.?|number)\b/i.test(t) ||
    /^(?:رقم\s*(?:الفاتورة|الإيصال|الشيك|الطلب|العملية|الحساب|التسجيل|الملف|المسلسل|الشحنة|الإذن|الاذن)|فاتورة\s*رقم|إيصال\s*رقم|طلب\s*رقم|شيك\s*رقم|سند\s*رقم|حوالة\s*رقم)(?:[\s:#/=-]|$|\b)/i.test(t) ||
    /^(?:إذن|اذن)\s*(?:صرف|استلام|تسليم|إضافة|اضافة|دفع|قبض|توريد)?(?:\s*رقم)?(?:[\s:#/=-]|$|\b)/i.test(t) ||
    /^(?:أمر|امر)\s*(?:توريد|شراء|بيع|شغل|عمل|صرف)?(?:\s*رقم)?(?:[\s:#/=-]|$|\b)/i.test(t) ||
    /^(?:سند|حوالة|بوليصة)\s*(?:قبض|صرف|شحن|تسليم|استلام)?(?:\s*رقم)?(?:[\s:#/=-]|$|\b)/i.test(t) ||
    /^(?:كود\s*(?:العميل|المندوب|الحساب|المستودع)|مسلسل)(?:[\s:#/=-]|$|\b)/i.test(t)
  ) {
    return true;
  }

  // 3. Tax, VAT, service charges, delivery fees, discount
  if (
    /^(?:vat|tax|gst|hst|sales\s*tax|service\s*charge|service|delivery\s*fee|discount|promo|tip|surcharge)\b/i.test(t) ||
    /^(?:ضريبة(\s*القيمة\s*المضافة)?|الضريبة|خدمة|رسوم\s*خدمة|رسوم\s*توصيل|خصم|تخفيض)(?:[\s:#\d%]|$|\b)/i.test(t)
  ) {
    return true;
  }

  // 4. Payment / Tender methods & change
  if (
    /^(?:cash|visa|mastercard|mada|knet|credit\s*card|debit\s*card|paid|change\s*due|change|tendered|customer\s*paid)\b/i.test(t) ||
    /^(?:نقداً|كاش|فيزا|ماستركارد|مدى|المدفوع|المسدد|الباقي|متبقي|المدفوعات)(?:[\s:#\d]|$|\b)/i.test(t)
  ) {
    return true;
  }

  // 5. Timestamps, print metadata, staff, warehouse, terminal, tax ID, phone, URL, greetings
  if (
    /^(?:print\s*(?:date|time|ed)|printed\s*(?:on|at)|time\b|date\b)/i.test(t) ||
    /^(?:تاريخ\s*(?:الطباعة|الاصدار|الفاتورة)|وقت\s*(?:الطباعة|الاصدار)|طبع\s*في|توقيت)(?:[\s:#]|$|\b)/i.test(t) ||
    /^(?:cashier|server|waiter|operator|terminal|pos|table|guest|tbl|station|lane)\b/i.test(t) ||
    /^(?:sales\s*(?:rep|person|man)|driver|warehouse|depot|branch|store)\b/i.test(t) ||
    /^(?:كاشير|طاولة|ترابيزة|ويتر|مستخدم|نقطة\s*بيع|محطة|مندوب|سائق|بائع|مخزن|مستودع|معرض|فرع|صالة)(?:[\s:#]|$|\b)/i.test(t) ||
    /^(?:tel|phone|mobile|fax|cr\s*#|trn|tax\s*id|p\.?o\.?\s*box)\b/i.test(t) ||
    /^(?:س\.ت|ب\.ض|س\s*ت|ب\s*ض|الرقم\s*الضريبي|السجل\s*التجاري|البطاقة\s*الضريبية|الملف\s*الضريبي)(?:[\s:#\d]|$|\b)/i.test(t) ||
    /^(?:هاتف|تليفون|موبايل|فاكس|العنوان|ص\.ب)(?:[\s:#\d]|$|\b)/i.test(t) ||
    /^(?:thank\s*you|welcome)\b/i.test(t) ||
    /^(?:شكراً\s*(?:لزيارتكم)?|أهلاً\s*بكم)(?:[\s:#\d]|$|\b)/i.test(t)
  ) {
    return true;
  }

  // 6. Any line containing explicit time pattern at start e.g. "10:37:25 AM" or ending in separator /:#
  if (/^\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm|ص|م)?/i.test(t)) {
    return true;
  }

  return false;
}

// ── Multi-Entry Receipt Parser Prompt ────────────────────────────────────

const RECEIPT_SYSTEM_PROMPT = `You are an expert financial receipt, bill, and invoice parser with advanced document understanding and vision capabilities.
Your primary task is to understand the context and layout of the receipt and extract ONLY the actual purchased line items (products, goods, foods, beverages, or services).

DOCUMENT ARCHITECTURE & CONTEXTUAL UNDERSTANDING:
Every retail receipt or bill is structured into three distinct semantic zones. You must distinguish between them:

1. HEADER ZONE (Operational Metadata — NOT Items):
   - Contains: Store/business name, branch location, date, time, receipt/invoice #, order #, table #, cashier/operator name, and tax registration IDs (TRN/CR).
   - Context: These identify the transaction event and merchant. They are NEVER goods bought by the customer. Do not put them in "items".

2. BODY ZONE (Purchased Goods / Services — THE ONLY ITEMS):
   - Contains: The itemized rows of actual products, dishes, groceries, retail goods, or services bought by the customer.
   - The Customer Bag Test: "Did the customer pay for this specific merchandise to consume, own, or take with them?"
     Examples: "Milk 1L", "Latte", "Golden Sirt 3", "Beef Carpaccio", "Shampoo", "T-Shirt".
   - This Body Zone is the ONLY source for the "items" array!

3. FOOTER & SETTLEMENT ZONE (Financial Totals & Payment — NOT Items):
   - Contains: Subtotal, VAT / sales tax, service charge, delivery fee, discounts, final grand total, payment method (Cash, Visa, MasterCard, etc.), customer paid, change returned, and greetings/return policy.
   - Context: These represent financial accounting and payment settlement. They are the mathematical result of the items, NOT items themselves!
   - Mathematical Consistency: Line item prices add up to the total. Putting the total or subtotal into "items" doubles or corrupts the sum, which is mathematically invalid.

EXTRACTION RULES:
1. "items" Array:
   - Extract ONLY line items from the BODY ZONE.
   - "name": Clean item description (e.g., "Latte Large", "Beef Carpaccio", "Milk 1L"). Do not prepend numbering like "1." or append price text.
   - "quantity": Number of units purchased (default 1).
   - "price": Total final price for this line item.
   - "unitPrice": Unit price (or price / quantity).

2. Top-Level Root Fields:
   - "merchant": Business/store name from Header (or null).
   - "date": Date in "YYYY-MM-DD" format (or null).
   - "total": Final grand total / net amount to pay from the Footer (or null).
   - "discount": Explicit discount amount if printed separately (or null).
   - "type": "expense" (default) or "income".

Return ONLY valid JSON:
{
  "merchant": string or null,
  "date": "YYYY-MM-DD" or null,
  "total": number or null,
  "discount": number or null,
  "type": "expense" or "income",
  "items": [
    {
      "name": string,
      "quantity": number,
      "price": number,
      "unitPrice": number
    }
  ]
};`;

function buildOcrResultFromExtracted(
  extracted: AIExtractedReceipt,
  categories: Record<string, Category>,
  rawTextSource: string
): OcrReceiptResult {
  let fallbackGrandTotal: number | undefined;

  // Filter out any totals, receipt numbers, taxes or metadata lines that slipped into items
  const validExtractedItems = (extracted.items || []).filter((it) => {
    if (!it.name) return false;
    const nameTrimmed = it.name.trim();
    if (isReceiptMetadataOrTotal(nameTrimmed)) {
      if (!fallbackGrandTotal && /total|المجموع|الإجمالي|الصافي/i.test(nameTrimmed) && it.price > 0) {
        fallbackGrandTotal = it.price;
      }
      return false;
    }
    return true;
  });

  const items: OcrReceiptItem[] = validExtractedItems.map((it) => {
    const qty = it.quantity && it.quantity > 0 ? it.quantity : 1;
    const price = parseMoneyInput(it.price as any);
    const unitPrice =
      it.unitPrice || (qty > 1 && price > 0 ? normalizeMoney(price / qty) : undefined);

    return {
      id: `item_${Math.random().toString(36).substring(2, 9)}`,
      name: it.name.trim(),
      quantity: qty,
      price: Number.isFinite(price) && price > 0 ? normalizeMoney(price) : 0,
      unitPrice,
      categoryId: detectCategory(it.name, categories),
      selected: true,
    };
  });

  const itemsSum =
    items.length > 0 ? sumMoney(items, (it) => it.price) : undefined;

  const parsedExtractedTotal =
    extracted.total !== undefined && extracted.total !== null
      ? parseMoneyInput(extracted.total as any)
      : NaN;
  const parsedExtractedDiscount =
    extracted.discount !== undefined && extracted.discount !== null
      ? parseMoneyInput(extracted.discount as any)
      : NaN;
  const normalizedDiscount =
    Number.isFinite(parsedExtractedDiscount) && parsedExtractedDiscount > 0
      ? normalizeMoney(parsedExtractedDiscount)
      : undefined;

  let grandTotal =
    (Number.isFinite(parsedExtractedTotal) && parsedExtractedTotal > 0
      ? normalizeMoney(parsedExtractedTotal)
      : undefined) ||
    fallbackGrandTotal ||
    undefined;
  if (!grandTotal && itemsSum) {
    grandTotal = itemsSum;
  }

  const now = new Date();
  let parsedReceiptDate: Date = now;
  if (typeof extracted.date === "string" && extracted.date.trim()) {
    const rawDate = extracted.date.trim();
    const ymd = rawDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    let candidate: Date | null = null;
    if (ymd) {
      candidate = new Date(
        Number(ymd[1]),
        Number(ymd[2]) - 1,
        Number(ymd[3]),
        now.getHours(),
        now.getMinutes(),
        now.getSeconds(),
      );
    } else {
      const parsed = new Date(rawDate);
      if (!Number.isNaN(parsed.getTime())) candidate = parsed;
    }
    if (
      candidate &&
      !Number.isNaN(candidate.getTime()) &&
      candidate.getFullYear() >= 2015 &&
      candidate.getFullYear() <= now.getFullYear() + 1
    ) {
      parsedReceiptDate = candidate;
    }
  }

  const debugReport: OcrDebugReport = {
    totalLines: items.length,
    recognizedItemsCount: items.length,
    unrecognizedLinesCount: 0,
    detectedGrandTotal: grandTotal,
    computedItemsSum: itemsSum,
    discount: normalizedDiscount,
    merchant: extracted.merchant || undefined,
    date: parsedReceiptDate,
    type: extracted.type || "expense",
    items,
    unrecognizedLines: [],
    lines: items.map((it) => ({
      line: `${it.quantity}x ${it.name} - ${it.price}`,
      type: "item",
      reason: "Vision AI extracted item",
      item: it,
    })),
    rawText: rawTextSource,
  };

  return {
    amount: grandTotal,
    description: extracted.merchant || undefined,
    date: parsedReceiptDate,
    type: extracted.type || "expense",
    items,
    itemsSum,
    discount: normalizedDiscount,
    isMultiEntry: items.length > 1,
    parsedByAI: true,
    rawText: rawTextSource,
    confidence: 0.98,
    debugReport,
  };
}

// ── Multi-Entry Receipt: From Extracted Text ─────────────────────────────

export async function parseReceiptWithAI(
  rawText: string,
  categories: Record<string, Category> = {}
): Promise<OcrReceiptResult> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI enhancement");
  }

  const safeReceiptText = wrapUntrustedData("receipt_ocr", redactFinancialText(rawText), 4000);
  const userPrompt = `Understand the receipt layout and context. Extract ONLY the purchased goods/services from the line-item body into 'items'. Exclude all header metadata (receipt/invoice #, cashier, table) and footer settlement data (total, subtotal, tax, cash, change).\n\nReceipt Text:\n${safeReceiptText}`;

  const content = await callChatModel(RECEIPT_SYSTEM_PROMPT, userPrompt);
  const cleaned = cleanJsonContent(content);
  const extracted: AIExtractedReceipt = JSON.parse(cleaned);

  return buildOcrResultFromExtracted(extracted, categories, rawText);
}

// ── Multi-Entry Receipt: Direct Multimodal Image Vision ──────────────────

export async function parseReceiptImageWithAI(
  imageUri: string,
  categories: Record<string, Category> = {}
): Promise<OcrReceiptResult> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI vision scan");
  }
  const prepared = await prepareReceiptImage(imageUri);

  const userPrompt =
    "Understand the receipt layout and context. Extract ONLY the purchased goods/services from the line-item body into 'items'. Exclude all header metadata (receipt/invoice #, cashier, table) and footer settlement data (total, subtotal, tax, cash, change).";

  const content = await callChatModel(
    RECEIPT_SYSTEM_PROMPT,
    userPrompt,
    prepared
  );

  const cleaned = cleanJsonContent(content);
  const extracted: AIExtractedReceipt = JSON.parse(cleaned);

  const summaryText = (extracted.items || []).map((it) => `${it.quantity}x ${it.name} ${it.price}`).join("\n");
  return buildOcrResultFromExtracted(extracted, categories, summaryText);
}

// ── Spoken Voice Transcript Analyzer (Gemini AI) ─────────────────────────

const EASTERN_ARABIC_DIGITS: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
};

export function parseLocalizedAmount(raw: unknown): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? normalizeMoney(raw) : 0;
  }
  if (typeof raw !== "string") return 0;
  const parsed = parseMoneyInput(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function normalizeCategoryLookup(value: unknown): string {
  return typeof value === "string"
    ? value
        .toLowerCase()
        .replace(/[أإآ]/g, "ا")
        .replace(/ة/g, "ه")
        .replace(/ى/g, "ي")
        .replace(/\s+/g, " ")
        .trim()
    : "";
}

function formatCategoriesForVoicePrompt(categories: Record<string, Category>): string {
  const active = Object.values(categories || {})
    .filter((c) => c && !c.deleted && c.id && c.name)
    .slice(0, 40)
    .map((c) => ({ id: c.id, name: c.name, type: c.type }));
  if (active.length === 0) return "";
  return `\n\nفئات المستخدم المتاحة (اختر "categoryId" منها فقط إذا كانت مناسبة، أو اتركه null):\n${JSON.stringify(active)}`;
}

const VOICE_ANALYSIS_SYSTEM_PROMPT = `أنت مساعد مالي ذكي متخصص في استخراج المعاملات المالية من النصوص الصوتية المسجلة (بالعربية أو الإنجليزية).
مهمتك هي تحليل النص المنطوق واستخراج كل معاملة مالية مذكورة فيه بدقة.
قد يحتوي التسجيل على معاملة واحدة أو عدة معاملات منفصلة (مثل: "صرفت 50 سوبرماركت و 20 مواصلات وكمان 100 بنزين").

قواعد الاستخراج:
1. استخرج كل معاملة كعنصر مستقل في مصفوفة "transactions".
2. لكل معاملة استخرج:
   - "amount": رقم المبلغ كقيمة رقمية (مثل 50 أو 150.5). إذا لم يُذكر مبلغ ضع 0.
   - "type": "expense" أو "income" (المصروف هو الافتراضي، والدخل للمعاملات مثل: استلمت، راتب، قبضت، مكسب، تحويل لي).
   - "description": وصف واضح ونظيف للمعاملة (اسم المكان أو السلعة أو الغرض مثل: "سوبرماركت"، "بنزين"، "قهوة ومطعم")، احتفظ به بنفس لغة النص الأصلية بدون إضافة كلمات زائدة مثل "صرفت" أو "دفعت".
   - "categoryId": معرف الفئة المطابقة من قائمة فئات المستخدم المرفقة (حسب نفس الـ type)، أو null إذا لم تتطابق أي فئة. لا تخترع معرفات غير موجودة!
   - "date": تاريخ المعاملة بصيغة "YYYY-MM-DD" إذا ذكر تاريخ معين، أو null إذا لم يذكر تاريخ محدد.

تنبيه هام جداً:
- أعد النتيجة كـ JSON فقط (بدون أي علامات markdown أو شرح إضافي) بالشكل التالي:
{
  "transactions": [
    {
      "amount": 150,
      "type": "expense",
      "description": "سوبرماركت",
      "categoryId": null,
      "date": null
    }
  ]
}`;

const VOICE_AUDIO_ANALYSIS_SYSTEM_PROMPT = `أنت مساعد مالي ذكي متخصص في الاستماع للتسجيلات الصوتية (بالعربية المصرية أو العربية أو الإنجليزية) واستخراج كل معاملة مالية مذكورة فيها بدقة.
قد يحتوي التسجيل على معاملة واحدة أو عدة معاملات منفصلة (مثل: "صرفت 50 سوبرماركت و 20 مواصلات وكمان 100 بنزين").

قواعد الاستخراج:
1. استمع للتسجيل الصوتي مباشرة واكتب ما قيل في حقل "transcript".
2. استخرج كل معاملة كعنصر مستقل في مصفوفة "transactions".
3. لكل معاملة استخرج:
   - "amount": رقم المبلغ كقيمة رقمية (مثل 50 أو 150.5). إذا لم يُذكر مبلغ ضع 0.
   - "type": "expense" أو "income" (المصروف هو الافتراضي، والدخل للمعاملات مثل: استلمت، راتب، قبضت، مكسب، تحويل لي).
   - "description": وصف واضح ونظيف للمعاملة (اسم المكان أو السلعة أو الغرض مثل: "سوبرماركت"، "بنزين"، "قهوة") بدون إضافة كلمات زائدة مثل "صرفت" أو "دفعت". إذا لم يذكر المتحدث وصفًا محددًا، اتركه "" (نص فارغ).
   - "categoryId": معرف الفئة المطابقة من قائمة فئات المستخدم المرفقة (حسب نفس الـ type)، أو null إذا لم تتطابق أي فئة. لا تخترع معرفات غير موجودة!
   - "date": تاريخ المعاملة بصيغة "YYYY-MM-DD" إذا ذكر تاريخ معين فقط، أو null إذا لم يذكر تاريخ محدد.

تنبيه هام جداً:
- أعد النتيجة كـ JSON فقط (بدون أي علامات markdown أو شرح إضافي) بالشكل التالي:
{
  "transcript": "النص المنطوق في التسجيل",
  "transactions": [
    {
      "amount": 150,
      "type": "expense",
      "description": "سوبرماركت",
      "categoryId": null,
      "date": null
    }
  ]
}`;

export function buildParsedVoiceTransactions(
  cleanedJson: string,
  fallbackRawText: string,
  categories: Record<string, Category>,
  transactions: any[],
  budgets: any[],
): { transactions: ParsedTransaction[]; transcript: string } {
  let extractedItems: Array<{
    amount?: number | string;
    type?: string;
    description?: string | null;
    categoryId?: string | null;
    categoryName?: string | null;
    date?: string | null;
  }> = [];
  let aiTranscript = "";

  try {
    const parsedJson = JSON.parse(cleanedJson);
    if (typeof parsedJson.transcript === "string") {
      aiTranscript = parsedJson.transcript.trim();
    }
    if (Array.isArray(parsedJson.transactions)) {
      extractedItems = parsedJson.transactions;
    } else if (Array.isArray(parsedJson.items)) {
      extractedItems = parsedJson.items;
    } else if (parsedJson.amount !== undefined || parsedJson.description) {
      extractedItems = [parsedJson];
    }
  } catch (parseErr) {
    console.error("[AIService] Failed to parse JSON from AI response:", cleanedJson);
    throw new Error("Failed to interpret AI response as transactions");
  }

  if (extractedItems.length === 0) {
    throw new Error("AI could not detect any transactions in the recording");
  }

  const effectiveRawText = aiTranscript || fallbackRawText;
  const resultList: ParsedTransaction[] = [];
  const activeCategoriesList = Object.values(categories || {}).filter(
    (c): c is Category => Boolean(c && !c.deleted && c.id && c.name),
  );
  const activeCategoryById = new Map<string, Category>(
    activeCategoriesList.map((c) => [c.id, c]),
  );
  const activeBudgetsList = (Array.isArray(budgets) ? budgets : Object.values(budgets || {})).filter(
    (b: any) => Boolean(b && !b.deleted && b.id),
  );
  const activeBudgetIds = new Set<string>(activeBudgetsList.map((b: any) => b.id));

  const findAiSuggestedCategory = (
    rawCatId: unknown,
    rawCatName: unknown,
    txType: "income" | "expense",
  ): string | undefined => {
    const typedPool = activeCategoriesList.filter((c) => c.type === txType);
    const pool = typedPool.length > 0 ? typedPool : activeCategoriesList;
    if (typeof rawCatId === "string" && rawCatId.trim()) {
      const exact = activeCategoryById.get(rawCatId.trim());
      if (exact && (exact.type === txType || typedPool.length === 0)) {
        return exact.id;
      }
    }
    const needle = normalizeCategoryLookup(rawCatName || rawCatId);
    if (!needle) return undefined;
    const byName =
      pool.find((c) => normalizeCategoryLookup(c.name) === needle) ||
      pool.find((c) => {
        const cn = normalizeCategoryLookup(c.name);
        return cn.includes(needle) || needle.includes(cn);
      });
    return byName?.id;
  };

  const findFallbackOtherCategory = (txType: "income" | "expense"): string | undefined => {
    const typedPool = activeCategoriesList.filter((c) => c.type === txType);
    if (typedPool.length === 0) return undefined;
    const otherMatch = typedPool.find((c) =>
      /^(?:other|others|general|misc|miscellaneous|اخرى|أخرى|اخري|أخري|عام|متنوع|متفرقات)$/i.test(
        normalizeCategoryLookup(c.name),
      ),
    );
    return otherMatch?.id;
  };

  for (const item of extractedItems) {
    const amount = parseLocalizedAmount(item.amount);
    const type: "income" | "expense" = item.type === "income" ? "income" : "expense";
    const explicitDescription = (item.description || "").trim();

    const typedCategoriesMap: Record<string, Category> = {};
    for (const c of activeCategoriesList) {
      if (c.type === type) typedCategoriesMap[c.id] = c;
    }
    const detectionCategoriesMap =
      Object.keys(typedCategoriesMap).length > 0
        ? typedCategoriesMap
        : Object.fromEntries(activeCategoriesList.map((c) => [c.id, c]));

    const localFromDesc = explicitDescription
      ? detectCategory(explicitDescription, detectionCategoriesMap, transactions)
      : undefined;
    const aiSuggestedCatId = findAiSuggestedCategory(
      item.categoryId,
      item.categoryName,
      type,
    );
    const localFromFullText =
      !localFromDesc && !aiSuggestedCatId && extractedItems.length === 1 && effectiveRawText
        ? detectCategory(effectiveRawText, detectionCategoriesMap, transactions)
        : undefined;

    const rawCategoryId =
      localFromDesc ||
      aiSuggestedCatId ||
      localFromFullText ||
      findFallbackOtherCategory(type);
    const categoryId =
      rawCategoryId && activeCategoryById.has(rawCategoryId) ? rawCategoryId : undefined;
    const categoryName = categoryId ? activeCategoryById.get(categoryId)?.name || "" : "";
    const description =
      explicitDescription || categoryName || (type === "income" ? "Income" : "Expense");

    // Budget matching based on detected category (expenses only, active budgets only)
    let budgetId: string | undefined;
    if (type === "expense" && categoryId && activeBudgetsList.length > 0) {
      const directBudget = activeBudgetsList.find((b: any) => b.categoryId === categoryId);
      if (directBudget) {
        budgetId = directBudget.id;
      } else {
        const budgetScores: Record<string, number> = {};
        for (const tx of transactions) {
          if (tx.categoryId === categoryId && tx.budgetId && activeBudgetIds.has(tx.budgetId)) {
            budgetScores[tx.budgetId] = (budgetScores[tx.budgetId] || 0) + 1;
          }
        }
        let maxScore = 0;
        for (const [bId, score] of Object.entries(budgetScores)) {
          if (score > maxScore) {
            maxScore = score;
            budgetId = bId;
          }
        }
      }
    }

    const parsedDate = parseDatePreservingCurrentTime(item.date);

    resultList.push({
      amount,
      type,
      description,
      date: parsedDate,
      categoryId,
      budgetId,
      confidence: 0.98,
      rawText: `${description} ${amount > 0 ? amount : ""}`.trim() || effectiveRawText,
    });
  }

  return {
    transactions: resultList,
    transcript: effectiveRawText,
  };
}

export async function parseVoiceWithAI(
  rawText: string,
  categories: Record<string, Category> = {},
  transactions: any[] = [],
  budgets: any[] = []
): Promise<ParsedTransaction[]> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI enhancement");
  }

  const categoriesBlock = formatCategoriesForVoicePrompt(categories);
  const safeTranscript = wrapUntrustedData("voice_transcript", redactFinancialText(rawText), 1500);
  const userPrompt = `Analyze this voice transcript and extract the financial transactions from it:\n\n${safeTranscript}${categoriesBlock}`;
  const content = await callChatModel(VOICE_ANALYSIS_SYSTEM_PROMPT, userPrompt);
  const cleaned = cleanJsonContent(content);
  return buildParsedVoiceTransactions(cleaned, rawText, categories, transactions, budgets).transactions;
}

export async function parseVoiceAudioWithAI(
  audioUri: string,
  categories: Record<string, Category> = {},
  transactions: any[] = [],
  budgets: any[] = [],
  fallbackTranscript = ""
): Promise<VoiceAudioAIResult> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI voice analysis");
  }

  const preparedAudio = await prepareVoiceAudio(audioUri);
  const categoriesBlock = formatCategoriesForVoicePrompt(categories);
  const userPrompt =
    `استمع للتسجيل الصوتي المرفق واستخرج النص المنطوق وكل المعاملات المالية المذكورة فيه بدقة.${categoriesBlock}`;
  const content = await callChatModel(
    VOICE_AUDIO_ANALYSIS_SYSTEM_PROMPT,
    userPrompt,
    preparedAudio
  );
  const cleaned = cleanJsonContent(content);
  return buildParsedVoiceTransactions(cleaned, fallbackTranscript, categories, transactions, budgets);
}

export interface AIChatTurn {
  role: "user" | "assistant";
  content: string;
}

export async function generateStructuredAIResponse(
  systemPrompt: string,
  userPrompt: string,
  options?: { preferredModels?: string[] },
): Promise<string> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI analysis.");
  }

  const content = await callChatModel(
    systemPrompt,
    userPrompt,
    undefined,
    options?.preferredModels,
  );
  return cleanJsonContent(content);
}

function formatDirectGeminiErrorMessage(errJson: any, status: number): string {
  const base = errJson?.error?.message || `Gemini API error ${status}`;
  const details = Array.isArray(errJson?.error?.details) ? errJson.error.details : [];
  const tags: string[] = [];
  for (const detail of details) {
    if (Array.isArray(detail?.violations)) {
      for (const v of detail.violations) {
        if (typeof v?.quotaId === "string" && v.quotaId) tags.push(v.quotaId);
        if (typeof v?.quotaMetric === "string" && v.quotaMetric) tags.push(v.quotaMetric);
      }
    }
    if (typeof detail?.retryDelay === "string" && detail.retryDelay) {
      tags.push(`retryDelay:${detail.retryDelay}`);
    }
  }
  return tags.length > 0 ? `${base} [${tags.join(", ")}]` : base;
}

async function callDirectGeminiConversation(
  apiKey: string,
  model: string,
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  includeThinking = true,
): Promise<{ text?: string; retryable?: boolean; rateLimited?: boolean; overloaded?: boolean; errorMessage?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents,
        generationConfig: buildGeminiGenerationConfig(model, includeThinking),
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const errMsg = formatDirectGeminiErrorMessage(errJson, res.status);
      if (includeThinking && res.status === 400 && /thinking/i.test(errMsg)) {
        return callDirectGeminiConversation(apiKey, model, contents, false);
      }
      if (isRateLimitError(res.status, errJson.error, errMsg)) {
        return { retryable: true, rateLimited: true, overloaded: false, errorMessage: errMsg };
      }
      const overloaded = isOverloadOrPressureError(res.status, errJson.error, errMsg);
      return {
        retryable: isRetryableGeminiStatus(res.status) || overloaded,
        rateLimited: false,
        overloaded,
        errorMessage: `Gemini (${model}) error ${res.status}: ${errMsg}`,
      };
    }
    const data = await res.json();
    const text = extractGeminiResponseText(data);
    if (!text) {
      return { retryable: true, errorMessage: `Empty response from ${model}` };
    }
    return { text };
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") {
      return { retryable: true, overloaded: true, errorMessage: `${model} timed out (35s)` };
    }
    const msg = err.message || "Network error";
    return {
      retryable: true,
      overloaded: isOverloadOrPressureError(undefined, err, msg),
      errorMessage: msg,
    };
  }
}

/**
 * Fast synchronous 64-bit content hash (dual FNV-1a) over the ENTIRE base64
 * string — works identically in Hermes and Node with zero async/native deps.
 */
function hashImageBase64Content(base64: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < base64.length; i += 1) {
    const c = base64.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function collectUniquePreparedImages(
  single?: PreparedImage,
  list?: PreparedImage[],
): PreparedImage[] {
  const out: PreparedImage[] = [];
  const buckets = new Map<string, string[]>();
  const add = (img?: PreparedImage) => {
    if (!img || typeof img.base64 !== "string" || !img.base64) return;
    const key = `${img.mimeType || "image/jpeg"}::${img.base64.length}::${hashImageBase64Content(img.base64)}`;
    const bucket = buckets.get(key);
    if (bucket) {
      if (bucket.includes(img.base64)) return;
      bucket.push(img.base64);
    } else {
      buckets.set(key, [img.base64]);
    }
    out.push(img);
  };
  if (Array.isArray(list)) {
    for (const item of list) add(item);
  }
  add(single);
  return out;
}

export async function generateConversationAIResponse(
  systemPrompt: string,
  turns: AIChatTurn[],
  options?: { imageInput?: PreparedImage; imagesInput?: PreparedImage[]; plainText?: boolean },
): Promise<string> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI chat.");
  }

  const trimmedTurns = turns
    .filter((t) => typeof t.content === "string" && t.content.trim().length > 0)
    .slice(-14);

  if (trimmedTurns.length === 0) {
    throw new Error("Empty conversation.");
  }

  const config = await getAIConfig();
  const apiKey = config.apiKey ? config.apiKey.trim() : "";

  if (config.provider === "gemini") {
    const preferredModel = config.model ? config.model.toLowerCase().trim() : DEFAULT_GEMINI_MODEL;
    const candidateModels = await getAvailableGeminiModels(preferredModel);
    if (candidateModels.length === 0) {
      throw new Error(await buildUnavailableGeminiModelsMessage());
    }

    const geminiContents: Array<{ role: "user" | "model"; parts: Array<any> }> = [];
    for (let idx = 0; idx < trimmedTurns.length; idx += 1) {
      const turn = trimmedTurns[idx];
      const geminiRole: "user" | "model" = turn.role === "assistant" ? "model" : "user";
      const text =
        idx === 0 && geminiRole === "user"
          ? `${systemPrompt}\n\n[USER MESSAGE]:\n${turn.content}`
          : turn.content;

      const prev = geminiContents[geminiContents.length - 1];
      if (prev && prev.role === geminiRole) {
        prev.parts.push({ text });
      } else {
        geminiContents.push({ role: geminiRole, parts: [{ text }] });
      }
    }

    if (geminiContents[0]?.role !== "user") {
      geminiContents.unshift({
        role: "user",
        parts: [{ text: systemPrompt }],
      });
    }

    const attachedImages = collectUniquePreparedImages(
      options?.imageInput,
      options?.imagesInput,
    );
    if (attachedImages.length > 0) {
      const lastTurn = geminiContents[geminiContents.length - 1];
      if (lastTurn && lastTurn.role === "user") {
        for (const img of attachedImages) {
          lastTurn.parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64,
            },
          });
        }
      }
    }

    let lastError: Error | null = null;
    if (apiKey) {
      for (const model of candidateModels) {
        const result = await callDirectGeminiConversation(apiKey, model, geminiContents);
        if (result.text) {
          await recordModelSuccess(model);
          return cleanJsonContent(result.text);
        }
        if (result.rateLimited) {
          await markModelRateLimited(model, result.errorMessage);
        } else if (result.overloaded) {
          markModelOverloadedForSession(model);
        }
        lastError = new Error(result.errorMessage || `Model ${model} failed`);
        if (result.retryable) continue;
        throw lastError;
      }
      throw lastError || new Error("Failed to get response from any Gemini model.");
    }

    for (let i = 0; i < candidateModels.length; i += 1) {
      const remainingModels = candidateModels.slice(i);
      const primaryModel = remainingModels[0];
      try {
        const response = await generateWithHostedGemini(remainingModels, geminiContents);
        if (Array.isArray(response.rateLimitedModels)) {
          for (const limitedModel of response.rateLimitedModels) {
            await markModelRateLimited(
              limitedModel,
              response.rateLimitReasons?.[limitedModel] || "Quota exceeded (429)",
            );
          }
        }
        if (Array.isArray(response.overloadedModels)) {
          for (const overloadedModel of response.overloadedModels) {
            markModelOverloadedForSession(overloadedModel);
          }
        }
        const usedModel = response.model || primaryModel;
        if (!response.text) {
          throw new Error(`Empty response from ${usedModel}`);
        }
        await recordModelSuccess(usedModel);
        return cleanJsonContent(response.text);
      } catch (err: any) {
        if (Array.isArray(err.details?.rateLimitedModels)) {
          for (const limitedModel of err.details.rateLimitedModels) {
            await markModelRateLimited(
              limitedModel,
              err.details?.rateLimitReasons?.[limitedModel] || err.message,
            );
          }
        }
        if (Array.isArray(err.details?.overloadedModels)) {
          for (const overloadedModel of err.details.overloadedModels) {
            markModelOverloadedForSession(overloadedModel);
          }
        }
        const hostedQuotaLimit = err.code === "resource-exhausted";
        const hostedModelRateLimit = hostedQuotaLimit && err.details?.model === primaryModel;
        if (hostedModelRateLimit) {
          await markModelRateLimited(primaryModel, err.message);
        } else if (isOverloadOrPressureError(err.details?.upstreamStatus, err.details, err.message, err.code)) {
          markModelOverloadedForSession(err.details?.model || primaryModel);
        }
        lastError = err;
        if (err.code === "unauthenticated") {
          throw new Error("Sign in to use hosted Gemini, or add your own Gemini API key in Settings.");
        }
        if (hostedQuotaLimit && !hostedModelRateLimit && !Array.isArray(err.details?.rateLimitedModels)) {
          throw err;
        }
        const workerHandledFallback =
          Boolean(err.details?.upstreamStatus) ||
          Array.isArray(err.details?.rateLimitedModels);
        if (workerHandledFallback) {
          throw err;
        }
        const canRetryNextModel =
          hostedModelRateLimit ||
          err.code === "unavailable" ||
          err.code === "deadline-exceeded" ||
          err.code === "upstream-error";
        if (canRetryNextModel && i + 1 < candidateModels.length) {
          continue;
        }
        throw err;
      }
    }
    throw lastError || new Error("Failed to get response from any Gemini model.");
  }

  if ((config.provider === "groq" || config.provider === "openai") && apiKey) {
    const endpoint =
      config.provider === "groq"
        ? "https://api.groq.com/openai/v1/chat/completions"
        : "https://api.openai.com/v1/chat/completions";
    const model =
      config.model ||
      (config.provider === "groq" ? "llama-3.3-70b-versatile" : "gpt-4o-mini");

    const attachedImages = collectUniquePreparedImages(
      options?.imageInput,
      options?.imagesInput,
    );
    const formattedMessages = trimmedTurns.map((t, idx) => {
      if (
        attachedImages.length > 0 &&
        t.role === "user" &&
        idx === trimmedTurns.length - 1
      ) {
        return {
          role: t.role,
          content: [
            { type: "text", text: t.content },
            ...attachedImages.map((img) => ({
              type: "image_url",
              image_url: {
                url: `data:${img.mimeType};base64,${img.base64}`,
              },
            })),
          ],
        };
      }
      return { role: t.role, content: t.content };
    });

    const requestBody: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        ...formattedMessages,
      ],
      temperature: 0.2,
    };
    if (!options?.plainText) {
      requestBody.response_format = { type: "json_object" };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || `AI API error ${res.status}`);
      }
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error("Empty response from AI provider.");
      return cleanJsonContent(content);
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err.name === "AbortError") throw new Error("AI request timed out.");
      throw err;
    }
  }

  throw new Error("No AI provider configured. Add an API key in Settings or sign in for hosted Gemini.");
}

async function streamDirectGeminiConversation(
  apiKey: string,
  model: string,
  contents: Array<{ role: "user" | "model"; parts: Array<any> }>,
  onChunk: (delta: string) => void,
  includeThinking = true,
): Promise<{ text?: string; retryable?: boolean; rateLimited?: boolean; overloaded?: boolean; errorMessage?: string }> {
  const generationConfig: Record<string, unknown> = {
    temperature: 0.35,
  };
  if (includeThinking) {
    if (model.startsWith("gemini-3")) {
      generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
    } else if (model.startsWith("gemini-2.5-flash")) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
  }

  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
    let seenIndex = 0;
    let lineBuffer = "";
    let fullText = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          xhr.abort();
        } catch {
        }
        resolve({ retryable: true, overloaded: true, errorMessage: `${model} timed out (45s)` });
      }
    }, 45000);

    const finish = (res: { text?: string; retryable?: boolean; rateLimited?: boolean; overloaded?: boolean; errorMessage?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const parseSse = (rawNew: string) => {
      lineBuffer += rawNew;
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop() || "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload);
          const chunkText = extractGeminiStreamDelta(parsed);
          if (chunkText) {
            fullText += chunkText;
            onChunk(chunkText);
          }
        } catch {
        }
      }
    };

    xhr.open("POST", url, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("x-goog-api-key", apiKey);
    xhr.onprogress = () => {
      if (settled || xhr.status >= 400) return;
      const current = xhr.responseText || "";
      if (current.length > seenIndex) {
        parseSse(current.slice(seenIndex));
        seenIndex = current.length;
      }
    };
    xhr.onload = () => {
      if (settled) return;
      if (xhr.status < 200 || xhr.status >= 300) {
        let errJson: any = {};
        try {
          errJson = JSON.parse(xhr.responseText || "{}");
        } catch {
        }
        const errMsg = formatDirectGeminiErrorMessage(errJson, xhr.status);
        if (includeThinking && xhr.status === 400 && /thinking/i.test(errMsg)) {
          clearTimeout(timer);
          settled = true;
          streamDirectGeminiConversation(apiKey, model, contents, onChunk, false).then(resolve);
          return;
        }
        if (isRateLimitError(xhr.status, errJson.error, errMsg)) {
          finish({ retryable: true, rateLimited: true, overloaded: false, errorMessage: errMsg });
          return;
        }
        const overloaded = isOverloadOrPressureError(xhr.status, errJson.error, errMsg);
        finish({
          retryable: isRetryableGeminiStatus(xhr.status) || overloaded,
          rateLimited: false,
          overloaded,
          errorMessage: `Gemini (${model}) error ${xhr.status}: ${errMsg}`,
        });
        return;
      }
      const current = xhr.responseText || "";
      if (current.length > seenIndex) {
        parseSse(current.slice(seenIndex));
      }
      if (lineBuffer.trim()) parseSse("\n");
      if (!fullText) {
        finish({ retryable: true, errorMessage: `Empty response from ${model}` });
        return;
      }
      finish({ text: fullText });
    };
    xhr.onerror = () => {
      finish({ retryable: true, errorMessage: "Network error" });
    };
    xhr.send(JSON.stringify({ contents, generationConfig }));
  });
}

export async function streamConversationAIResponse(
  systemPrompt: string,
  turns: AIChatTurn[],
  options: {
    onChunk: (delta: string) => void;
    onResetStream?: () => void;
    audioInput?: PreparedAudio;
    imageInput?: PreparedImage;
    imagesInput?: PreparedImage[];
    preferredModel?: string;
    onModelResolved?: (
      model: string,
      info?: { requestedModel: string; isFallback: boolean },
    ) => void;
  },
): Promise<string> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection for AI chat.");
  }

  const trimmedTurns = turns
    .filter((t) => typeof t.content === "string" && t.content.trim().length > 0)
    .slice(-14);

  if (trimmedTurns.length === 0) {
    throw new Error("Empty conversation.");
  }

  const config = await getAIConfig();
  const apiKey = config.apiKey ? config.apiKey.trim() : "";

  if (config.provider === "gemini") {
    const requestedOverride =
      options.preferredModel && options.preferredModel !== "auto"
        ? options.preferredModel.toLowerCase().trim()
        : "";
    const preferredModel =
      requestedOverride ||
      (config.model ? config.model.toLowerCase().trim() : DEFAULT_GEMINI_MODEL);
    const candidateModels = await getAvailableGeminiModels(
      preferredModel,
      undefined,
      { allowOverloadedPreferred: Boolean(requestedOverride) },
    );
    if (candidateModels.length === 0) {
      throw new Error(await buildUnavailableGeminiModelsMessage());
    }

    const geminiContents: Array<{ role: "user" | "model"; parts: Array<any> }> = [];
    for (let idx = 0; idx < trimmedTurns.length; idx += 1) {
      const turn = trimmedTurns[idx];
      const geminiRole: "user" | "model" = turn.role === "assistant" ? "model" : "user";
      const text =
        idx === 0 && geminiRole === "user"
          ? `${systemPrompt}\n\n[USER MESSAGE]:\n${turn.content}`
          : turn.content;

      const prev = geminiContents[geminiContents.length - 1];
      if (prev && prev.role === geminiRole) {
        prev.parts.push({ text });
      } else {
        geminiContents.push({ role: geminiRole, parts: [{ text }] });
      }
    }

    if (geminiContents[0]?.role !== "user") {
      geminiContents.unshift({
        role: "user",
        parts: [{ text: systemPrompt }],
      });
    }

    // Attach raw user voice recording directly to the latest user turn!
    if (options.audioInput?.base64) {
      const lastTurn = geminiContents[geminiContents.length - 1];
      if (lastTurn && lastTurn.role === "user") {
        lastTurn.parts.push({
          inlineData: {
            mimeType: options.audioInput.mimeType,
            data: options.audioInput.base64,
          },
        });
      }
    }

    // Attach compressed EXIF-stripped user image(s) directly to the latest user turn — each attached strictly once!
    const attachedImages = collectUniquePreparedImages(
      options.imageInput,
      options.imagesInput,
    );
    if (attachedImages.length > 0) {
      const lastTurn = geminiContents[geminiContents.length - 1];
      if (lastTurn && lastTurn.role === "user") {
        for (const img of attachedImages) {
          lastTurn.parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64,
            },
          });
        }
      }
    }

    let lastError: Error | null = null;
    if (apiKey) {
      for (const model of candidateModels) {
        let attemptEmittedChunks = false;
        const result = await streamDirectGeminiConversation(
          apiKey,
          model,
          geminiContents,
          (delta) => {
            attemptEmittedChunks = true;
            options.onChunk(delta);
          },
        );
        if (result.text) {
          await recordModelSuccess(model);
          options.onModelResolved?.(model, {
            requestedModel: preferredModel,
            isFallback: model !== preferredModel,
          });
          return result.text;
        }
        if (attemptEmittedChunks) {
          options.onResetStream?.();
        }
        if (result.rateLimited) {
          await markModelRateLimited(model, result.errorMessage);
        } else if (result.overloaded) {
          markModelOverloadedForSession(model);
        }
        lastError = new Error(result.errorMessage || `Model ${model} failed`);
        if (result.retryable) continue;
        throw lastError;
      }
      throw lastError || new Error("Failed to stream response from any Gemini model.");
    }

    // Hosted Gemini Worker SSE stream (auto-retries lower models on overload/pressure if worker didn't already exhaust them)
    for (let i = 0; i < candidateModels.length; i += 1) {
      const remainingModels = candidateModels.slice(i);
      const primaryModel = remainingModels[0];
      try {
        const response = await streamWithHostedGemini(
          remainingModels,
          geminiContents,
          options.onChunk,
        );
        if (Array.isArray(response.rateLimitedModels)) {
          for (const limitedModel of response.rateLimitedModels) {
            await markModelRateLimited(
              limitedModel,
              response.rateLimitReasons?.[limitedModel] || "Quota exceeded (429)",
            );
          }
        }
        if (Array.isArray(response.overloadedModels)) {
          for (const overloadedModel of response.overloadedModels) {
            markModelOverloadedForSession(overloadedModel);
          }
        }
        const usedModel = response.model || primaryModel;
        if (!response.text) {
          throw new Error(`Empty response from ${usedModel}`);
        }
        await recordModelSuccess(usedModel);
        options.onModelResolved?.(usedModel, {
          requestedModel: preferredModel,
          isFallback: usedModel !== preferredModel,
        });
        return response.text;
      } catch (err: any) {
        if (Array.isArray(err.details?.rateLimitedModels)) {
          for (const limitedModel of err.details.rateLimitedModels) {
            await markModelRateLimited(
              limitedModel,
              err.details?.rateLimitReasons?.[limitedModel] || err.message,
            );
          }
        }
        if (Array.isArray(err.details?.overloadedModels)) {
          for (const overloadedModel of err.details.overloadedModels) {
            markModelOverloadedForSession(overloadedModel);
          }
        }
        if (err.code === "unauthenticated") {
          throw new Error("Sign in to use hosted Gemini, or add your own Gemini API key in Settings.");
        }
        const hostedQuotaLimit = err.code === "resource-exhausted";
        const hostedModelRateLimit = hostedQuotaLimit && err.details?.model === primaryModel;
        const overloaded = isOverloadOrPressureError(
          err.details?.upstreamStatus,
          err.details,
          err.message,
          err.code,
        );
        if (hostedModelRateLimit) {
          await markModelRateLimited(primaryModel, err.message);
        } else if (overloaded) {
          markModelOverloadedForSession(err.details?.model || primaryModel);
        }
        lastError = err;
        if (hostedQuotaLimit && !hostedModelRateLimit && !Array.isArray(err.details?.rateLimitedModels)) {
          throw err;
        }
        const workerHandledAllCandidates =
          (Array.isArray(err.details?.rateLimitedModels) && err.details.rateLimitedModels.length > 0) ||
          (Array.isArray(err.details?.overloadedModels) && err.details.overloadedModels.length >= remainingModels.length);
        if (!workerHandledAllCandidates && (hostedModelRateLimit || overloaded) && i + 1 < candidateModels.length) {
          continue;
        }
        throw err;
      }
    }
    throw lastError || new Error("Failed to stream response from any Gemini model.");
  }

  // Non-Gemini providers (Groq / OpenAI): fall back to standard conversation call and emit result
  if (options.audioInput?.base64) {
    throw new Error("Direct voice audio chat requires Google Gemini.");
  }
  const text = await generateConversationAIResponse(systemPrompt, trimmedTurns, {
    imageInput: options.imageInput,
    imagesInput: options.imagesInput,
    plainText: true,
  });
  options.onChunk(text);
  return text;
}

export async function synthesizeSpeechWithGemini(
  text: string,
  language: "ar" | "en" = "ar",
  preferredVoiceName?: string,
): Promise<{ audioBase64: string; mimeType: string; model?: string }> {
  const online = await isOnline();
  if (!online) {
    throw new Error("Offline");
  }

  const cleanText = text.trim().slice(0, 1800);
  if (!cleanText) {
    throw new Error("Empty text for speech synthesis.");
  }

  const config = await getAIConfig();
  const apiKey = config.apiKey ? config.apiKey.trim() : "";
  const voiceName =
    preferredVoiceName && /^[a-zA-Z]{2,20}$/.test(preferredVoiceName)
      ? preferredVoiceName
      : language === "ar"
        ? "Kore"
        : "Aoede";

  if (config.provider === "gemini" && apiKey) {
    let lastDirectErr: Error | null = null;
    for (const model of GEMINI_TTS_FALLBACK_MODELS) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 22000);
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: cleanText }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          }),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          lastDirectErr = new Error(errJson.error?.message || `Gemini TTS (${model}) error ${res.status}`);
          continue;
        }
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts;
        const audioPart = Array.isArray(parts)
          ? parts.find((p: any) => typeof p?.inlineData?.data === "string" && p.inlineData.data.length > 0)
          : null;
        if (!audioPart) {
          lastDirectErr = new Error(`Gemini TTS (${model}) returned no audio data.`);
          continue;
        }
        return {
          audioBase64: audioPart.inlineData.data,
          mimeType: audioPart.inlineData.mimeType || "audio/L16;codec=pcm;rate=24000",
          model,
        };
      } catch (err: any) {
        clearTimeout(timeoutId);
        lastDirectErr = err instanceof Error ? err : new Error(String(err || "Gemini TTS failed"));
      }
    }
    throw lastDirectErr || new Error("All Gemini TTS models failed.");
  }

  // Hosted Gemini Gateway TTS
  return synthesizeWithHostedGemini(cleanText, voiceName, language);
}

const FALLBACK_FULL_GEMINI_VOICES: HostedGeminiVoiceOption[] = [
  { name: "Kore", label: "Kore", style: "Clear & Natural", gender: "F" },
  { name: "Aoede", label: "Aoede", style: "Warm & Friendly", gender: "F" },
  { name: "Sulafat", label: "Sulafat", style: "Soft & Conversational", gender: "F" },
  { name: "Puck", label: "Puck", style: "Upbeat & Lively", gender: "M" },
  { name: "Charon", label: "Charon", style: "Calm & Steady", gender: "M" },
  { name: "Orus", label: "Orus", style: "Confident & Deep", gender: "M" },
];

export async function fetchAvailableGeminiVoices(): Promise<HostedGeminiVoicesResponse> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection to check for new voices.");
  }

  // Prefer the hosted Worker endpoint (checks live Gemini API + remote catalog)
  try {
    const res = await fetchHostedGeminiVoices();
    if (Array.isArray(res?.voices) && res.voices.length > 0) {
      return res;
    }
  } catch (err) {
    const config = await getAIConfig();
    if (!(config.provider === "gemini" && config.apiKey)) {
      throw err;
    }
    // Custom Gemini API key fallback: verify live TTS models directly against Google API
    const modelsUrl = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(modelsUrl, {
        headers: { "x-goog-api-key": config.apiKey },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!response.ok) {
        throw new Error(`Could not check Gemini voices (HTTP ${response.status}).`);
      }
      const data = await response.json().catch(() => null);
      const list = Array.isArray(data?.models) ? data.models : [];
      const ttsModels: string[] = [];
      for (const entry of list) {
        const raw = typeof entry?.name === "string" ? entry.name.replace(/^models\//, "") : "";
        if (raw && /tts/i.test(raw)) {
          ttsModels.push(raw);
        }
      }
      return {
        voices: FALLBACK_FULL_GEMINI_VOICES,
        ttsModels: ttsModels.length > 0 ? ttsModels : ["gemini-2.5-flash-preview-tts"],
        checkedAt: Date.now(),
      };
    } catch (directErr) {
      clearTimeout(timeoutId);
      throw directErr;
    }
  }

  return {
    voices: FALLBACK_FULL_GEMINI_VOICES,
    ttsModels: ["gemini-2.5-flash-preview-tts"],
    checkedAt: Date.now(),
  };
}

export async function transcribeChatAudioWithAI(
  audioUri: string,
  language: "ar" | "en" = "ar",
): Promise<string> {
  const online = await isOnline();
  if (!online) {
    throw new Error("No internet connection to transcribe voice audio.");
  }

  const preparedAudio = await prepareVoiceAudio(audioUri);
  const systemPrompt =
    language === "ar"
      ? `Listen to the attached voice recording (usually Egyptian Arabic or English about personal finances) and transcribe EXACTLY what the speaker said. Return ONLY raw JSON: {"transcript": "..."}`
      : `Listen to the attached voice recording about personal finances and transcribe EXACTLY what the speaker said. Return ONLY raw JSON: {"transcript": "..."}`;
  const userPrompt = "Transcribe the attached audio accurately.";
  const content = await callChatModel(systemPrompt, userPrompt, preparedAudio);
  const cleaned = cleanJsonContent(content);
  try {
    const parsed = JSON.parse(cleaned);
    if (typeof parsed?.transcript === "string" && parsed.transcript.trim()) {
      return parsed.transcript.trim();
    }
  } catch {
    // Fallback to raw text
  }
  return cleaned.trim();
}

export const AIService = {
  isOnline,
  prepareReceiptImage,
  prepareVoiceAudio,
  parseWithAI,
  parseVoiceWithAI,
  parseVoiceAudioWithAI,
  parseReceiptWithAI,
  parseReceiptImageWithAI,
  generateStructuredAIResponse,
  generateConversationAIResponse,
  streamConversationAIResponse,
  synthesizeSpeechWithGemini,
  transcribeChatAudioWithAI,
  isReceiptMetadataOrTotal,
};

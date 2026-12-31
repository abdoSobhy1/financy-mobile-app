/**
 * AI Configuration Service — Manages user API keys for Cloud AI
 *
 * Supports:
 * - Google Gemini (gemini-3.6-flash) — 100% Free at aistudio.google.com
 * - Groq (Llama 3.3 70B) — Free at console.groq.com
 * - OpenAI (GPT-4o-mini)
 * - Authenticated hosted Gemini through the Cloudflare Worker gateway
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import {
  DEFAULT_GEMINI_MODEL,
  getActiveGeminiModelInfo,
  getAvailableGeminiModels,
  markModelRateLimited,
  markModelOverloadedForSession,
  recordModelSuccess,
  isRateLimitError,
  isOverloadOrPressureError,
} from "./geminiQuotaService";
import { isInfiniteOcrUserSync } from "../../features/receipts/services/ocrRateLimitService";

export type AIProvider = "gemini" | "groq" | "openai" | "free";

export interface AIConfig {
  provider: AIProvider;
  apiKey: string;
  model?: string;
}

const AI_CONFIG_KEY = "@financy_ai_config";
const AI_KEY_STORAGE_KEY = "@financy_ai_provider_key";
const hostedGeminiConfigured = Boolean(process.env.EXPO_PUBLIC_GEMINI_WORKER_URL?.trim());

async function readSavedAIConfig(): Promise<AIConfig | null> {
  const raw = await AsyncStorage.getItem(AI_CONFIG_KEY);
  if (!raw) return null;

  const parsed = JSON.parse(raw) as Partial<AIConfig>;
  const legacyKey = typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "";
  let apiKey = await SecureStore.getItemAsync(AI_KEY_STORAGE_KEY);
  if (!apiKey && legacyKey) {
    await SecureStore.setItemAsync(AI_KEY_STORAGE_KEY, legacyKey, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    apiKey = legacyKey;
  }

  if (legacyKey) {
    await AsyncStorage.setItem(
      AI_CONFIG_KEY,
      JSON.stringify({ provider: parsed.provider, model: parsed.model }),
    );
  }

  return {
    provider: parsed.provider || "gemini",
    model: parsed.model,
    apiKey: apiKey?.trim() || "",
  };
}

/**
 * Returns metadata about the user's custom AI configuration WITHOUT ever returning the raw API key string for UI display.
 */
export async function getAIConfigStatus(): Promise<{
  provider: AIProvider;
  hasCustomKey: boolean;
  hasHostedKey: boolean;
  activeModel: string;
  isFallbackModel?: boolean;
  availableGeminiModelsCount?: number;
  totalGeminiModelsCount?: number;
  rateLimitedModels?: string[];
}> {
  try {
    const savedConfig = await readSavedAIConfig();
    let provider: AIProvider = "gemini";
    let isCustom = false;
    let preferredModel = DEFAULT_GEMINI_MODEL;

    if (savedConfig) {
      isCustom = savedConfig.apiKey.length > 0;
      provider = savedConfig.provider;
      preferredModel = savedConfig.model || (savedConfig.provider === "groq" ? "llama-3.3-70b-versatile" : DEFAULT_GEMINI_MODEL);
    }

    if (provider === "gemini") {
      const geminiInfo = await getActiveGeminiModelInfo(preferredModel);
      return {
        provider: "gemini",
        hasCustomKey: isCustom,
        hasHostedKey: hostedGeminiConfigured,
        activeModel: geminiInfo.activeModel,
        isFallbackModel: geminiInfo.isFallback,
        availableGeminiModelsCount: geminiInfo.availableCount,
        totalGeminiModelsCount: geminiInfo.totalModels,
        rateLimitedModels: geminiInfo.rateLimitedModels,
      };
    }

    return {
      provider,
      hasCustomKey: isCustom,
      hasHostedKey: hostedGeminiConfigured,
      activeModel: preferredModel,
    };
  } catch (e) {
    console.warn("[AIConfigService] Failed to read stored config status:", e);
  }
  const defaultInfo = await getActiveGeminiModelInfo(DEFAULT_GEMINI_MODEL);
  return {
    provider: "gemini",
    hasCustomKey: false,
    hasHostedKey: hostedGeminiConfigured,
    activeModel: defaultInfo.activeModel,
    isFallbackModel: defaultInfo.isFallback,
    availableGeminiModelsCount: defaultInfo.availableCount,
    totalGeminiModelsCount: defaultInfo.totalModels,
    rateLimitedModels: defaultInfo.rateLimitedModels,
  };
}

/**
 * Returns true if the user has explicitly configured their own personal API key (not the bundled fallback key).
 */
export async function hasCustomAIApiKey(): Promise<boolean> {
  const status = await getAIConfigStatus();
  return status.hasCustomKey;
}

export async function clearCustomAIConfig(): Promise<void> {
  await SecureStore.deleteItemAsync(AI_KEY_STORAGE_KEY);
  await AsyncStorage.removeItem(AI_CONFIG_KEY);
}

/**
 * Internal getter used by AIService to perform requests.
 * Uses the user's key from device secure storage, or the authenticated Worker gateway.
 */
export async function getAIConfig(): Promise<AIConfig> {
  try {
    const savedConfig = await readSavedAIConfig();
    if (savedConfig?.apiKey) return savedConfig;
  } catch (e) {
    console.warn("[AIConfigService] Failed to read stored config:", e);
  }

  return { provider: "gemini", apiKey: "", model: DEFAULT_GEMINI_MODEL };
}

export async function saveAIConfig(config: AIConfig): Promise<void> {
  const trimmedKey = config.apiKey?.trim() || "";
  if (!trimmedKey) {
    await SecureStore.deleteItemAsync(AI_KEY_STORAGE_KEY);
    await AsyncStorage.removeItem(AI_CONFIG_KEY);
    return;
  }
  await SecureStore.setItemAsync(AI_KEY_STORAGE_KEY, trimmedKey, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  await AsyncStorage.setItem(
    AI_CONFIG_KEY,
    JSON.stringify({
      provider: config.provider,
      model: config.model,
    }),
  );
}

export async function testAIConnection(
  config: AIConfig
): Promise<{ success: boolean; message: string }> {
  const { provider, apiKey } = config;

  if (provider === "gemini" && !apiKey?.trim()) {
    const preferred = config.model ? config.model.toLowerCase().trim() : "gemini-3.6-flash";
    const available = await getAvailableGeminiModels(preferred);
    const candidates = available.length > 0 ? available : [preferred];
    const { testHostedGeminiConnection } = require("./geminiGateway");

    let lastErr = "";
    for (let i = 0; i < candidates.length; i += 1) {
      const remainingModels = candidates.slice(i);
      const currentModel = remainingModels[0];
      try {
        const res = await testHostedGeminiConnection(remainingModels);
        if (Array.isArray(res.rateLimitedModels)) {
          for (const limited of res.rateLimitedModels) {
            await markModelRateLimited(
              limited,
              res.rateLimitReasons?.[limited] || "Quota exceeded (429)",
            );
          }
        }
        if (Array.isArray(res.overloadedModels)) {
          for (const overloaded of res.overloadedModels) {
            markModelOverloadedForSession(overloaded);
          }
        }
        const activeModel = res.model || currentModel;
        await recordModelSuccess(activeModel);
        const isDevOwner = isInfiniteOcrUserSync();
        const fallbackNote = activeModel !== preferred ? ` (Auto-fallback from ${preferred})` : "";
        return {
          success: true,
          message: isDevOwner
            ? `Hosted Google Gemini connected successfully! 🚀\nUsing: ${activeModel}${fallbackNote}`
            : "Hosted Google Gemini connection successful! 🚀",
        };
      } catch (err: any) {
        if (Array.isArray(err.details?.rateLimitedModels)) {
          for (const limited of err.details.rateLimitedModels) {
            await markModelRateLimited(
              limited,
              err.details?.rateLimitReasons?.[limited] || err.message,
            );
          }
          return {
            success: false,
            message: err.message || "Hosted Gemini is unavailable. Check the Cloudflare Worker deployment.",
          };
        }
        const isModelRateLimit = err.code === "resource-exhausted" && err.details?.model === currentModel;
        if (isModelRateLimit) {
          await markModelRateLimited(currentModel, err.message);
        } else if (isOverloadOrPressureError(err.details?.upstreamStatus, err.details, err.message, err.code)) {
          markModelOverloadedForSession(err.details?.model || currentModel);
        }
        if (err.code === "unauthenticated") {
          return {
            success: false,
            message: "Sign in to use hosted Gemini, or add your own Gemini API key.",
          };
        }
        if (err.code === "resource-exhausted" && !isModelRateLimit) {
          return { success: false, message: err.message || "Daily hosted AI limit reached." };
        }
        lastErr = err.message || "Hosted Gemini is unavailable.";
        const canRetryNext =
          isModelRateLimit ||
          err.code === "unavailable" ||
          err.code === "deadline-exceeded" ||
          err.code === "upstream-error";
        if (!canRetryNext) {
          return { success: false, message: lastErr };
        }
      }
    }
    return {
      success: false,
      message: lastErr || "Hosted Gemini is unavailable. Check the Cloudflare Worker deployment.",
    };
  }

  if (!apiKey || !apiKey.trim()) {
    return { success: false, message: "Please enter an API key first." };
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    if (provider === "gemini") {
      clearTimeout(timeoutId);
      const preferred = config.model ? config.model.toLowerCase().trim() : "gemini-3.6-flash";
      const available = await getAvailableGeminiModels(preferred);
      const candidates = available.length > 0 ? available : [preferred];

      let lastErr = "";
      for (const model of candidates) {
        const modelController = new AbortController();
        const modelTimeoutId = setTimeout(() => modelController.abort(), 15000);
        try {
          const generationConfig: Record<string, unknown> = {
            temperature: 0,
            maxOutputTokens: 16,
          };
          if (model.startsWith("gemini-3")) {
            generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
          } else if (model.startsWith("gemini-2.5")) {
            generationConfig.thinkingConfig = { thinkingBudget: 0 };
          }
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const res = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey.trim(),
            },
            body: JSON.stringify({
              contents: [{ parts: [{ text: "Respond with the word OK." }] }],
              generationConfig,
            }),
            signal: modelController.signal,
          });
          clearTimeout(modelTimeoutId);
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const err = data.error?.message || `HTTP ${res.status}`;
            if (isRateLimitError(res.status, data.error, err)) {
              await markModelRateLimited(model, err);
              lastErr = `${model} quota reached`;
              continue; // Try next fallback model
            }
            if (isOverloadOrPressureError(res.status, data.error, err)) {
              markModelOverloadedForSession(model);
            }
            lastErr = `${model} error (${res.status}): ${err}`;
            continue;
          }
          await recordModelSuccess(model);
          const isDevOwner = isInfiniteOcrUserSync();
          const fallbackNote = model !== preferred ? ` (Auto-fallback from ${preferred})` : "";
          return {
            success: true,
            message: isDevOwner
              ? `Google Gemini connected successfully! 🚀\nUsing: ${model}${fallbackNote}`
              : "Google Gemini connection successful! 🚀",
          };
        } catch (err: any) {
          clearTimeout(modelTimeoutId);
          lastErr = err.name === "AbortError" ? `${model} timed out` : err.message || "Network error";
        }
      }
      return { success: false, message: `Gemini Error: ${lastErr || "All candidate models failed"}` };
    }

    if (provider === "groq") {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          messages: [{ role: "user", content: "Respond with OK." }],
          max_tokens: 5,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (!res.ok) {
        const err = data.error?.message || `HTTP ${res.status}`;
        return { success: false, message: `Groq Error: ${err}` };
      }
      return { success: true, message: "Groq Llama 3.3 connection successful! ⚡" };
    }

    if (provider === "openai") {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: "Respond with OK." }],
          max_tokens: 5,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (!res.ok) {
        const err = data.error?.message || `HTTP ${res.status}`;
        return { success: false, message: `OpenAI Error: ${err}` };
      }
      return { success: true, message: "OpenAI connection verified." };
    }

    clearTimeout(timeoutId);
    return { success: false, message: "Unsupported AI provider selected." };
  } catch (err: any) {
    if (err.name === "AbortError") {
      return { success: false, message: "Connection timed out. Check your internet connection." };
    }
    return { success: false, message: `Connection failed: ${err.message || "Network error"}` };
  }
}

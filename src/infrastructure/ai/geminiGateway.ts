import { getFirebaseAuth } from "../firebase/client";
import { authService } from "../../features/auth/services/authService";

interface GatewayErrorBody {
  error?: string;
  message?: string;
  model?: string;
  upstreamStatus?: number;
  rateLimitedModels?: string[];
  rateLimitReasons?: Record<string, string>;
}

export interface GeminiGatewayErrorDetails {
  model?: string;
  upstreamStatus?: number;
  rateLimitedModels?: string[];
  rateLimitReasons?: Record<string, string>;
}

export interface HostedGeminiGenerateResponse {
  text: string;
  model?: string;
  rateLimitedModels?: string[];
}

export interface HostedGeminiTestResponse {
  success: boolean;
  message: string;
  model?: string;
  rateLimitedModels?: string[];
}

export interface HostedGeminiTtsResponse {
  audioBase64: string;
  mimeType: string;
  model?: string;
}

export class GeminiGatewayError extends Error {
  code: string;
  details?: GeminiGatewayErrorDetails;

  constructor(message: string, code: string, details?: GeminiGatewayErrorDetails) {
    super(message);
    this.name = "GeminiGatewayError";
    this.code = code;
    this.details = details;
  }
}

async function callWorker<T>(body: object, timeoutMs = 50000): Promise<T> {
  const endpoint = process.env.EXPO_PUBLIC_GEMINI_WORKER_URL?.trim();
  if (!endpoint) {
    throw new GeminiGatewayError(
      "Hosted Gemini is not configured. Add the Cloudflare Worker URL to the app environment.",
      "configuration/unavailable",
    );
  }

  let user = getFirebaseAuth().currentUser;
  if (!user) {
    user = await authService.ensureGuestFirebaseAuth();
  }
  if (!user) {
    throw new GeminiGatewayError(
      "Hosted Gemini needs Firebase Authentication. Enable Anonymous sign-in for guest access, or sign in to your account.",
      "unauthenticated",
    );
  }

  const token = await user.getIdToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new GeminiGatewayError("Hosted Gemini timed out. Please retry.", "deadline-exceeded");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
  const result = (await response.json().catch(() => ({}))) as GatewayErrorBody & T;

  if (!response.ok) {
    const details: GeminiGatewayErrorDetails = {};
    if (result.model) details.model = result.model;
    if (typeof result.upstreamStatus === "number") details.upstreamStatus = result.upstreamStatus;
    if (Array.isArray(result.rateLimitedModels) && result.rateLimitedModels.length > 0) {
      details.rateLimitedModels = result.rateLimitedModels;
    }
    if (result.rateLimitReasons && typeof result.rateLimitReasons === "object") {
      details.rateLimitReasons = result.rateLimitReasons;
    }
    throw new GeminiGatewayError(
      result.message || `Hosted Gemini request failed (HTTP ${response.status}).`,
      result.error || (response.status === 504 ? "deadline-exceeded" : "unavailable"),
      Object.keys(details).length > 0 ? details : undefined,
    );
  }

  return result;
}

export function generateWithHostedGemini(models: string | string[], contents: unknown[]) {
  const modelList = Array.isArray(models) ? models : [models];
  return callWorker<HostedGeminiGenerateResponse>(
    { action: "generate", model: modelList[0], models: modelList, contents },
    50000,
  );
}

export function testHostedGeminiConnection(models: string | string[]) {
  const modelList = Array.isArray(models) ? models : [models];
  return callWorker<HostedGeminiTestResponse>(
    { action: "test", model: modelList[0], models: modelList },
    25000,
  );
}

export function synthesizeWithHostedGemini(text: string, voiceName = "Kore") {
  return callWorker<HostedGeminiTtsResponse>(
    { action: "tts", text, voiceName },
    30000,
  );
}

import { getFirebaseAuth } from "../firebase/client";

interface GatewayErrorBody {
  error?: string;
  message?: string;
  model?: string;
  upstreamStatus?: number;
  rateLimitedModels?: string[];
  rateLimitReasons?: Record<string, string>;
  overloadedModels?: string[];
}

export interface GeminiGatewayErrorDetails {
  model?: string;
  upstreamStatus?: number;
  rateLimitedModels?: string[];
  rateLimitReasons?: Record<string, string>;
  overloadedModels?: string[];
}

export interface HostedGeminiGenerateResponse {
  text: string;
  model?: string;
  rateLimitedModels?: string[];
  rateLimitReasons?: Record<string, string>;
  overloadedModels?: string[];
}

export interface HostedGeminiTestResponse {
  success: boolean;
  message: string;
  model?: string;
  rateLimitedModels?: string[];
  rateLimitReasons?: Record<string, string>;
  overloadedModels?: string[];
}

export interface HostedGeminiTtsResponse {
  audioBase64: string;
  mimeType: string;
  model?: string;
}

export interface HostedGeminiVoiceOption {
  name: string;
  label: string;
  style: string;
  gender: "F" | "M";
}

export interface HostedGeminiVoicesResponse {
  voices: HostedGeminiVoiceOption[];
  ttsModels: string[];
  checkedAt: number;
}

export interface HostedGeminiEntitlementResponse {
  uid: string;
  isOwner: boolean;
  tier: "owner" | "standard";
  unlimitedOcr: boolean;
  dailyLimit: number;
  entitlementDocSynced: boolean;
  reason?: string;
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

  const user = getFirebaseAuth().currentUser;
  if (!user || user.isAnonymous) {
    throw new GeminiGatewayError(
      "Sign in with an account to use Financy AI. Guest mode does not include AI.",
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
    if (Array.isArray(result.overloadedModels) && result.overloadedModels.length > 0) {
      details.overloadedModels = result.overloadedModels;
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

export function synthesizeWithHostedGemini(
  text: string,
  voiceName = "Kore",
  language: "ar" | "en" = "ar",
) {
  return callWorker<HostedGeminiTtsResponse>(
    { action: "tts", text, voiceName, language },
    30000,
  );
}

export function fetchHostedGeminiVoices() {
  return callWorker<HostedGeminiVoicesResponse>(
    { action: "voices" },
    15000,
  );
}

export function fetchHostedGeminiEntitlement() {
  return callWorker<HostedGeminiEntitlementResponse>(
    { action: "entitlement" },
    15000,
  );
}

export async function streamWithHostedGemini(
  models: string | string[],
  contents: unknown[],
  onChunk: (delta: string) => void,
  timeoutMs = 55000,
): Promise<HostedGeminiGenerateResponse> {
  const endpoint = process.env.EXPO_PUBLIC_GEMINI_WORKER_URL?.trim();
  if (!endpoint) {
    throw new GeminiGatewayError(
      "Hosted Gemini is not configured. Add the Cloudflare Worker URL to the app environment.",
      "configuration/unavailable",
    );
  }

  const user = getFirebaseAuth().currentUser;
  if (!user || user.isAnonymous) {
    throw new GeminiGatewayError(
      "Sign in with an account to use Financy AI. Guest mode does not include AI.",
      "unauthenticated",
    );
  }

  const token = await user.getIdToken();
  const modelList = Array.isArray(models) ? models : [models];
  const body = JSON.stringify({
    action: "stream",
    model: modelList[0],
    models: modelList,
    contents,
  });

  // Use XMLHttpRequest.onprogress for reliable incremental SSE streaming on React Native Android Hermes
  return new Promise<HostedGeminiGenerateResponse>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let seenIndex = 0;
    let lineBuffer = "";
    let fullText = "";
    let resolvedModel: string | undefined = modelList[0];
    let rateLimitedModels: string[] = [];
    let rateLimitReasons: Record<string, string> = {};
    let overloadedModels: string[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          xhr.abort();
        } catch {
        }
        reject(new GeminiGatewayError("Hosted Gemini timed out. Please retry.", "deadline-exceeded"));
      }
    }, timeoutMs);

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        text: fullText,
        model: resolvedModel,
        rateLimitedModels,
        ...(Object.keys(rateLimitReasons).length > 0 ? { rateLimitReasons } : {}),
        overloadedModels,
      });
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const processDeltaText = (rawNew: string) => {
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
          if (parsed?.meta) {
            if (typeof parsed.meta.model === "string") resolvedModel = parsed.meta.model;
            if (Array.isArray(parsed.meta.rateLimitedModels)) {
              rateLimitedModels = parsed.meta.rateLimitedModels;
            }
            if (parsed.meta.rateLimitReasons && typeof parsed.meta.rateLimitReasons === "object") {
              rateLimitReasons = parsed.meta.rateLimitReasons;
            }
            if (Array.isArray(parsed.meta.overloadedModels)) {
              overloadedModels = parsed.meta.overloadedModels;
            }
          }
          if (typeof parsed?.text === "string" && parsed.text.length > 0) {
            fullText += parsed.text;
            onChunk(parsed.text);
          }
          if (typeof parsed?.model === "string") {
            resolvedModel = parsed.model;
          }
          if (typeof parsed?.error === "string" && parsed.error) {
            finishError(new GeminiGatewayError(parsed.error, "unavailable"));
            return;
          }
        } catch {
          // Ignore partial JSON line
        }
      }
    };

    xhr.open("POST", endpoint, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);

    xhr.onprogress = () => {
      if (settled) return;
      if (xhr.status >= 400) return;
      const current = xhr.responseText || "";
      if (current.length > seenIndex) {
        const delta = current.slice(seenIndex);
        seenIndex = current.length;
        processDeltaText(delta);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      if (xhr.status < 200 || xhr.status >= 300) {
        let parsedErr: GatewayErrorBody = {};
        try {
          parsedErr = JSON.parse(xhr.responseText || "{}");
        } catch {
        }
        const details: GeminiGatewayErrorDetails = {};
        if (parsedErr.model) details.model = parsedErr.model;
        if (typeof parsedErr.upstreamStatus === "number") {
          details.upstreamStatus = parsedErr.upstreamStatus;
        }
        if (Array.isArray(parsedErr.rateLimitedModels) && parsedErr.rateLimitedModels.length > 0) {
          details.rateLimitedModels = parsedErr.rateLimitedModels;
        }
        if (parsedErr.rateLimitReasons && typeof parsedErr.rateLimitReasons === "object") {
          details.rateLimitReasons = parsedErr.rateLimitReasons;
        }
        if (Array.isArray(parsedErr.overloadedModels) && parsedErr.overloadedModels.length > 0) {
          details.overloadedModels = parsedErr.overloadedModels;
        }
        finishError(
          new GeminiGatewayError(
            parsedErr.message || `Hosted Gemini stream failed (HTTP ${xhr.status}).`,
            parsedErr.error || (xhr.status === 504 ? "deadline-exceeded" : "unavailable"),
            Object.keys(details).length > 0 ? details : undefined,
          ),
        );
        return;
      }

      const current = xhr.responseText || "";
      if (current.length > seenIndex) {
        processDeltaText(current.slice(seenIndex));
        seenIndex = current.length;
      }
      if (lineBuffer.trim()) {
        processDeltaText("\n");
      }
      finishSuccess();
    };

    xhr.onerror = () => {
      finishError(
        new GeminiGatewayError(
          "Network request failed while streaming from Financy AI.",
          "unavailable",
        ),
      );
    };

    xhr.send(body);
  });
}

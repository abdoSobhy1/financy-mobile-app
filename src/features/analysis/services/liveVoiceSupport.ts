/**
 * Pure live-voice capability + connection helpers, shared by the deferred
 * provider stub and the real controller so isSupported can never claim a
 * platform/build the native module does not actually support.
 */

export interface LiveVoiceNativeModuleShape {
  startLiveMicStream?: unknown;
  startLiveAudioPlayback?: unknown;
  feedLiveAudioChunk?: unknown;
}

export function isLiveVoiceSupportedFor(
  platformOS: string,
  nativeModule: LiveVoiceNativeModuleShape | null | undefined,
): boolean {
  return (
    platformOS === "android" &&
    Boolean(nativeModule?.startLiveMicStream) &&
    Boolean(nativeModule?.startLiveAudioPlayback) &&
    Boolean(nativeModule?.feedLiveAudioChunk)
  );
}

export interface LiveVoiceConnection {
  url: string;
  headers: Record<string, string>;
}

/**
 * Direct Gemini Live connection. The API key travels in the x-goog-api-key
 * header (React Native WebSocket accepts a headers option), never in the
 * WebSocket URL, which ends up in logs and crash reports.
 */
export function buildDirectLiveVoiceConnection(apiKey: string): LiveVoiceConnection {
  return {
    url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    headers: { "x-goog-api-key": apiKey },
  };
}

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { NativeModules, Platform } from "react-native";
import { isLiveVoiceSupportedFor } from "../services/liveVoiceSupport";
import type { LiveVoiceStatus, LiveTranscriptTurn } from "../services/aiLiveVoiceService";
import type { AiAnalysisLanguage } from "../services/aiAnalysisService";
import type { AnalysisPeriodFilter } from "../model/financialContextBuilder";
import type { AiMemoryItem } from "../services/aiMemoryService";

export interface StartLiveSessionParams {
  voiceName: string;
  language: AiAnalysisLanguage;
  periodFilter: AnalysisPeriodFilter;
  includeSecretVaults: boolean;
  userDisplayName?: string | null;
  chatSessionId?: string;
  contextTurns?: LiveTranscriptTurn[];
  onSessionEnded?: (turns: LiveTranscriptTurn[], modelName: string) => void;
  onMemorySaved?: (memory: AiMemoryItem) => void;
}

export interface LiveVoiceContextValue {
  isSupported: boolean;
  isActive: boolean;
  isMinimized: boolean;
  status: LiveVoiceStatus;
  activeChatSessionId: string | null;
  startLiveSession: (params: StartLiveSessionParams) => Promise<void>;
  minimizeLiveSession: () => void;
  expandLiveSession: () => void;
  pauseLiveSession: () => Promise<void>;
  resumeLiveSession: () => Promise<void>;
  endLiveSession: () => Promise<void>;
}

export interface PendingLiveSessionRequest {
  params: StartLiveSessionParams;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export interface LiveVoiceControllerHostProps {
  onContextChange: (value: LiveVoiceContextValue) => void;
  pendingRequest: PendingLiveSessionRequest | null;
  onPendingConsumed: () => void;
}

export const LiveVoiceContext = createContext<LiveVoiceContextValue | null>(null);

/**
 * Zero-cost root wrapper: never imports or mounts LiveVoiceProvider, its modal,
 * orb visuals, or Redux selectors until the user explicitly opens Live AI Voice.
 *
 * Crucially, `{children}` remains mounted at a stable tree position inside a single
 * `<LiveVoiceContext.Provider>` so activating Live Voice never unmounts or resets
 * `NavigationContainer`.
 */
export const DeferredLiveVoiceProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [ControllerHost, setControllerHost] =
    useState<React.ComponentType<LiveVoiceControllerHostProps> | null>(null);
  const [liveContextValue, setLiveContextValue] = useState<LiveVoiceContextValue | null>(null);
  const [pendingRequest, setPendingRequest] = useState<PendingLiveSessionRequest | null>(null);
  const liveContextRef = useRef<LiveVoiceContextValue | null>(null);
  liveContextRef.current = liveContextValue;

  const startLiveSession = useCallback(async (params: StartLiveSessionParams) => {
    if (liveContextRef.current) {
      return liveContextRef.current.startLiveSession(params);
    }
    const mod = require("./LiveVoiceProvider");
    const Host = mod.LiveVoiceControllerHost as React.ComponentType<LiveVoiceControllerHostProps>;
    return new Promise<void>((resolve, reject) => {
      setPendingRequest({ params, resolve, reject });
      setControllerHost(() => Host);
    });
  }, []);

  const clearPending = useCallback(() => {
    setPendingRequest(null);
  }, []);

  const stubValue = useMemo<LiveVoiceContextValue>(
    () => ({
      // Reflect reality before the controller loads: Android + native module only.
      isSupported: isLiveVoiceSupportedFor(Platform.OS, NativeModules.VoicePlayerModule),
      isActive: false,
      isMinimized: false,
      status: "idle",
      activeChatSessionId: null,
      startLiveSession,
      minimizeLiveSession: () => {},
      expandLiveSession: () => {},
      pauseLiveSession: async () => {},
      resumeLiveSession: async () => {},
      endLiveSession: async () => {},
    }),
    [startLiveSession],
  );

  const activeValue = liveContextValue ?? stubValue;

  return (
    <LiveVoiceContext.Provider value={activeValue}>
      {children}
      {ControllerHost ? (
        <ControllerHost
          onContextChange={setLiveContextValue}
          pendingRequest={pendingRequest}
          onPendingConsumed={clearPending}
        />
      ) : null}
    </LiveVoiceContext.Provider>
  );
};

export function useLiveVoice(): LiveVoiceContextValue {
  const ctx = useContext(LiveVoiceContext);
  if (!ctx) {
    return {
      isSupported: false,
      isActive: false,
      isMinimized: false,
      status: "idle",
      activeChatSessionId: null,
      startLiveSession: async () => {},
      minimizeLiveSession: () => {},
      expandLiveSession: () => {},
      pauseLiveSession: async () => {},
      resumeLiveSession: async () => {},
      endLiveSession: async () => {},
    };
  }
  return ctx;
}

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { LiveVoiceStatus, LiveTranscriptTurn } from "../services/aiLiveVoiceService";
import type { AiAnalysisLanguage } from "../services/aiAnalysisService";
import type { AnalysisPeriodFilter } from "../model/financialContextBuilder";
import type { AiMemoryItem } from "../services/aiMemoryService";

export interface StartLiveSessionParams {
  voiceName: string;
  language: AiAnalysisLanguage;
  periodFilter: AnalysisPeriodFilter;
  includeSecretVaults: boolean;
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

export const LiveVoiceContext = createContext<LiveVoiceContextValue | null>(null);

interface PendingStarterProps {
  pendingParams: StartLiveSessionParams | null;
  onStarted: () => void;
  children: React.ReactNode;
}

const PendingSessionStarter: React.FC<PendingStarterProps> = ({
  pendingParams,
  onStarted,
  children,
}) => {
  const ctx = useContext(LiveVoiceContext);
  const startedRef = useRef(false);

  useEffect(() => {
    if (!pendingParams || !ctx || startedRef.current) return;
    startedRef.current = true;
    ctx.startLiveSession(pendingParams).finally(onStarted);
  }, [pendingParams, ctx, onStarted]);

  return <>{children}</>;
};

/**
 * Zero-cost root wrapper: never imports or mounts LiveVoiceProvider, its modal,
 * orb visuals, or Redux selectors until the user explicitly opens Live AI Voice.
 */
export const DeferredLiveVoiceProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [RealProvider, setRealProvider] = useState<React.ComponentType<{
    children: React.ReactNode;
  }> | null>(null);
  const [pendingParams, setPendingParams] = useState<StartLiveSessionParams | null>(null);

  const startLiveSession = useCallback(async (params: StartLiveSessionParams) => {
    const mod = require("./LiveVoiceProvider");
    setPendingParams(params);
    setRealProvider(() => mod.LiveVoiceProvider);
  }, []);

  const clearPending = useCallback(() => {
    setPendingParams(null);
  }, []);

  const stubValue = useMemo<LiveVoiceContextValue>(
    () => ({
      isSupported: true,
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

  if (RealProvider) {
    return (
      <RealProvider>
        <PendingSessionStarter pendingParams={pendingParams} onStarted={clearPending}>
          {children}
        </PendingSessionStarter>
      </RealProvider>
    );
  }

  return <LiveVoiceContext.Provider value={stubValue}>{children}</LiveVoiceContext.Provider>;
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

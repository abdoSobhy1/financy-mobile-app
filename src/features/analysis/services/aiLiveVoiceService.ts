import {
  DeviceEventEmitter,
  NativeModules,
  Platform,
  type EmitterSubscription,
} from "react-native";
import { getFirebaseAuth } from "../../../infrastructure/firebase/client";
import { authService } from "../../auth/services/authService";
import { getAIConfig } from "../../../infrastructure/ai/aiConfigService";
import type { FinancialContextSnapshot } from "../model/financialContextBuilder";
import {
  executeFinancialQuery,
  type FinancialQueryDataset,
  type FinancialQueryToolName,
} from "../model/financialQueryEngine";
import type { AiMemoryItem } from "./aiMemoryService";

const { VoicePlayerModule } = NativeModules;

export type LiveVoiceStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "speaking"
  | "thinking"
  | "error";

export interface LiveTranscriptTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
}

export interface LiveVoiceCallbacks {
  onStatusChange: (status: LiveVoiceStatus) => void;
  onModelReady?: (model: string) => void;
  onMicLevel?: (level: number) => void;
  onTranscriptUpdate?: (turns: LiveTranscriptTurn[]) => void;
  onError?: (message: string) => void;
  onEnded?: (turns: LiveTranscriptTurn[]) => void;
}

export interface StartLiveVoiceOptions {
  voiceName: string;
  language: "ar" | "en";
  context: FinancialContextSnapshot;
  dataset: FinancialQueryDataset;
  memories?: AiMemoryItem[];
  callbacks: LiveVoiceCallbacks;
}

const LIVE_FINANCIAL_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "searchTransactions",
        description:
          "Search the user's real local financial transactions by keyword, category, type, wallet, or date range.",
        parameters: {
          type: "OBJECT",
          properties: {
            query: { type: "STRING", description: "Search keyword in Arabic or English" },
            category: { type: "STRING", description: "Category name filter" },
            type: { type: "STRING", description: "expense, income, or transfer" },
            startDate: { type: "STRING", description: "YYYY-MM-DD" },
            endDate: { type: "STRING", description: "YYYY-MM-DD" },
            limit: { type: "INTEGER", description: "Max items to return (default 15)" },
          },
        },
      },
      {
        name: "getCategoryBreakdown",
        description:
          "Get exact spending or income totals grouped by category for a period.",
        parameters: {
          type: "OBJECT",
          properties: {
            period: {
              type: "STRING",
              description: "this_month, last_month, last_3_months, last_7_days, today, or all_time",
            },
            type: { type: "STRING", description: "expense or income" },
          },
        },
      },
      {
        name: "getBudgetAndDebtDetails",
        description:
          "Get the user's current budgets, remaining limits, active debts, and wallet balances.",
        parameters: {
          type: "OBJECT",
          properties: {},
        },
      },
    ],
  },
];

function buildLiveSystemInstruction(
  context: FinancialContextSnapshot,
  memories: AiMemoryItem[] = [],
): string {
  const isArabicCurrency =
    context.currency === "EGP" || context.currency === "GBP" || context.currency === "LE";
  const currencyRule = isArabicCurrency
    ? `Always speak amounts in Arabic as "جنيه" (Egyptian Pounds, NEVER say "جنيه إسترليني" or "GBP"). In English say "EGP".`
    : `Speak amounts in ${context.currency}.`;

  const topCategories = context.topExpenseCategories
    .slice(0, 6)
    .map((c) => `${c.name}: ${c.amount}`)
    .join(", ");

  const wallets = context.wallets.items
    .map((w) => `${w.name} (${w.type}): ${w.balance}`)
    .join(", ");

  const budgets = context.budgets
    .slice(0, 6)
    .map((b) => `${b.name}: spent ${b.used}/${b.limit} (remaining ${b.remaining})`)
    .join(", ");

  const memoryBlock = memories
    .slice(0, 15)
    .map((m) => `- [${m.category}] ${m.content}`)
    .join("\n");

  return [
    "You are Financy AI in Live Voice Mode — a warm, ultra-responsive personal finance coach speaking directly with the user.",
    "LANGUAGE: Automatically match the user's spoken language. When speaking Arabic, use natural, warm Egyptian Arabic (العامية المصرية) with short, clear spoken sentences.",
    "VOICE STYLE: Keep answers concise and conversational (1-3 crisp sentences) unless the user asks for a deep breakdown. Never read raw IDs, JSON, markdown asterisks, or code aloud.",
    `CURRENCY: ${currencyRule}`,
    "HONESTY: Only quote real numbers from the snapshot below or from calling your tools (searchTransactions, getCategoryBreakdown, getBudgetAndDebtDetails). Never invent transactions.",
    `TODAY: ${context.todaySummary.date} | Today spent: ${context.todaySummary.expenseTotal} (${context.todaySummary.transactionCount} tx) | Period (${context.period.label}): spent ${context.summary.totalExpenses}, income ${context.summary.totalIncome}, net ${context.summary.netCashFlow}, liquid balance ${context.wallets.totalLiquidBalance}.`,
    wallets ? `WALLETS: ${wallets}` : "",
    topCategories ? `TOP CATEGORIES: ${topCategories}` : "",
    budgets ? `BUDGETS: ${budgets}` : "",
    memoryBlock ? `USER MEMORIES:\n${memoryBlock}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function toWebSocketUrl(httpUrl: string): string {
  const trimmed = httpUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) {
    return `${trimmed.replace(/^https:\/\//, "wss://")}/live`;
  }
  if (trimmed.startsWith("http://")) {
    return `${trimmed.replace(/^http:\/\//, "ws://")}/live`;
  }
  return `${trimmed}/live`;
}

export function isLiveVoiceSupported(): boolean {
  return (
    Platform.OS === "android" &&
    Boolean(VoicePlayerModule?.startLiveMicStream) &&
    Boolean(VoicePlayerModule?.startLiveAudioPlayback) &&
    Boolean(VoicePlayerModule?.feedLiveAudioChunk)
  );
}

export class AiLiveVoiceController {
  private ws: WebSocket | null = null;
  private micSub: EmitterSubscription | null = null;
  private status: LiveVoiceStatus = "idle";
  private isMuted = false;
  private isClosed = false;
  private usingDirectApi = false;
  private turns: LiveTranscriptTurn[] = [];
  private activeUserTurnId: string | null = null;
  private activeAssistantTurnId: string | null = null;
  private speakingTimeout: ReturnType<typeof setTimeout> | null = null;
  private callbacks: LiveVoiceCallbacks | null = null;
  private dataset: FinancialQueryDataset | null = null;

  private setStatus(next: LiveVoiceStatus) {
    if (this.status === next) return;
    this.status = next;
    this.callbacks?.onStatusChange(next);
  }

  private appendTranscript(role: "user" | "assistant", deltaText: string) {
    const clean = deltaText;
    if (!clean) return;

    if (role === "user") {
      this.activeAssistantTurnId = null;
      if (!this.activeUserTurnId) {
        const id = `live_u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        this.activeUserTurnId = id;
        this.turns = [...this.turns, { id, role: "user", text: clean.trimStart(), createdAt: Date.now() }];
      } else {
        this.turns = this.turns.map((t) =>
          t.id === this.activeUserTurnId ? { ...t, text: `${t.text}${clean}` } : t,
        );
      }
    } else {
      this.activeUserTurnId = null;
      if (!this.activeAssistantTurnId) {
        const id = `live_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        this.activeAssistantTurnId = id;
        this.turns = [
          ...this.turns,
          { id, role: "assistant", text: clean.trimStart(), createdAt: Date.now() },
        ];
      } else {
        this.turns = this.turns.map((t) =>
          t.id === this.activeAssistantTurnId ? { ...t, text: `${t.text}${clean}` } : t,
        );
      }
    }

    this.callbacks?.onTranscriptUpdate?.([...this.turns]);
  }

  private async handleToolCalls(
    functionCalls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>,
  ) {
    if (!this.dataset || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.setStatus("thinking");

    const allowedTools = new Set<FinancialQueryToolName>([
      "searchTransactions",
      "getCategoryBreakdown",
      "comparePeriods",
      "getMonthlyTrend",
      "getBudgetAndDebtDetails",
    ]);

    const functionResponses = functionCalls.map((call) => {
      const toolName = String(call?.name || "") as FinancialQueryToolName;
      if (!allowedTools.has(toolName)) {
        return {
          id: call.id,
          name: call.name,
          response: { error: `Unknown tool: ${toolName}` },
        };
      }
      try {
        const result = executeFinancialQuery(this.dataset!, {
          tool: toolName,
          args: call.args || {},
        });
        return {
          id: call.id,
          name: call.name,
          response: { result: result.data },
        };
      } catch (err: any) {
        return {
          id: call.id,
          name: call.name,
          response: { error: err?.message || "Query failed" },
        };
      }
    });

    try {
      if (this.usingDirectApi) {
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
      } else {
        this.ws.send(JSON.stringify({ type: "toolResponse", functionResponses }));
      }
    } catch {
      // Ignore send error on closing socket
    }
  }

  private markSpeakingBurst() {
    this.setStatus("speaking");
    if (this.speakingTimeout) clearTimeout(this.speakingTimeout);
    this.speakingTimeout = setTimeout(() => {
      if (!this.isClosed && this.status === "speaking") {
        this.setStatus("listening");
      }
    }, 900);
  }

  public async start(options: StartLiveVoiceOptions): Promise<void> {
    if (!isLiveVoiceSupported()) {
      throw new Error("Live voice streaming is only supported on Android builds.");
    }

    await this.stop(false);
    this.isClosed = false;
    this.isMuted = false;
    this.turns = [];
    this.activeUserTurnId = null;
    this.activeAssistantTurnId = null;
    this.callbacks = options.callbacks;
    this.dataset = options.dataset;
    this.setStatus("connecting");

    const config = await getAIConfig();
    const customApiKey = config.provider === "gemini" ? config.apiKey?.trim() || "" : "";
    const systemInstruction = buildLiveSystemInstruction(options.context, options.memories);

    let wsUrl = "";
    let firebaseToken = "";

    if (customApiKey) {
      this.usingDirectApi = true;
      wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(customApiKey)}`;
    } else {
      this.usingDirectApi = false;
      const endpoint = process.env.EXPO_PUBLIC_GEMINI_WORKER_URL?.trim();
      if (!endpoint) {
        throw new Error("Hosted Gemini Live is not configured.");
      }
      let user = getFirebaseAuth().currentUser;
      if (!user) {
        user = await authService.ensureGuestFirebaseAuth();
      }
      if (!user) {
        throw new Error("Sign in to use Financy AI Live Voice.");
      }
      firebaseToken = await user.getIdToken();
      wsUrl = toWebSocketUrl(endpoint);
    }

    await VoicePlayerModule.startLiveAudioPlayback(24000);

    await new Promise<void>((resolve, reject) => {
      let readySettled = false;
      const connectTimeout = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          reject(new Error("Gemini Live connection timed out."));
        }
      }, 15000);

      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const onSessionReady = async (resolvedModel: string) => {
        if (readySettled || this.isClosed) return;
        readySettled = true;
        clearTimeout(connectTimeout);
        this.callbacks?.onModelReady?.(resolvedModel);

        try {
          this.micSub?.remove();
          this.micSub = DeviceEventEmitter.addListener(
            "onLiveMicChunk",
            (payload: { data?: string; level?: number }) => {
              if (this.isClosed) return;
              const lvl = typeof payload?.level === "number" ? payload.level : 0;
              this.callbacks?.onMicLevel?.(this.isMuted ? 0 : lvl);

              if (this.isMuted || !payload?.data) return;
              if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                try {
                  if (this.usingDirectApi) {
                    this.ws.send(
                      JSON.stringify({
                        realtimeInput: {
                          audio: {
                            data: payload.data,
                            mimeType: "audio/pcm;rate=16000",
                          },
                        },
                      }),
                    );
                  } else {
                    this.ws.send(
                      JSON.stringify({
                        type: "audio",
                        data: payload.data,
                        mimeType: "audio/pcm;rate=16000",
                      }),
                    );
                  }
                } catch {
                  // Ignore transient socket write errors
                }
              }
            },
          );
          await VoicePlayerModule.startLiveMicStream(16000);
          this.setStatus("listening");
          resolve();
        } catch (micErr: any) {
          this.setStatus("error");
          const msg = micErr?.message || "Could not start microphone.";
          this.callbacks?.onError?.(msg);
          reject(new Error(msg));
        }
      };

      ws.onopen = () => {
        if (this.isClosed) return;
        if (this.usingDirectApi) {
          ws.send(
            JSON.stringify({
              setup: {
                model: "models/gemini-2.5-flash-native-audio-dialog",
                generationConfig: {
                  responseModalities: ["AUDIO"],
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: options.voiceName || "Kore" },
                    },
                  },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                systemInstruction: { parts: [{ text: systemInstruction }] },
                tools: LIVE_FINANCIAL_TOOLS,
              },
            }),
          );
        } else {
          ws.send(
            JSON.stringify({
              type: "init",
              token: firebaseToken,
              voiceName: options.voiceName || "Kore",
              language: options.language,
              systemInstruction,
              tools: LIVE_FINANCIAL_TOOLS,
            }),
          );
        }
      };

      ws.onmessage = (event) => {
        if (this.isClosed) return;
        try {
          const raw = typeof event.data === "string" ? event.data : "";
          if (!raw) return;
          const msg = JSON.parse(raw);

          if (this.usingDirectApi) {
            if (msg.setupComplete) {
              void onSessionReady("gemini-2.5-flash-native-audio-dialog");
              return;
            }
            if (msg.toolCall?.functionCalls) {
              void this.handleToolCalls(msg.toolCall.functionCalls);
            }
            const sc = msg.serverContent;
            if (sc) {
              if (sc.interrupted) {
                VoicePlayerModule.clearLiveAudioPlayback?.();
                this.activeAssistantTurnId = null;
                this.setStatus("listening");
              }
              if (sc.inputTranscription?.text) {
                this.appendTranscript("user", sc.inputTranscription.text);
              }
              if (sc.outputTranscription?.text) {
                this.appendTranscript("assistant", sc.outputTranscription.text);
              }
              const parts = sc.modelTurn?.parts;
              if (Array.isArray(parts)) {
                for (const part of parts) {
                  if (part?.inlineData?.data) {
                    this.markSpeakingBurst();
                    VoicePlayerModule.feedLiveAudioChunk?.(part.inlineData.data);
                  }
                }
              }
              if (sc.turnComplete) {
                this.activeAssistantTurnId = null;
                this.setStatus("listening");
              }
            }
            return;
          }

          // Hosted Worker normalized protocol
          switch (msg.type) {
            case "ready":
              void onSessionReady(msg.model || "gemini-live");
              break;
            case "audio":
              if (typeof msg.data === "string" && msg.data.length > 0) {
                this.markSpeakingBurst();
                VoicePlayerModule.feedLiveAudioChunk?.(msg.data);
              }
              break;
            case "inputTranscript":
              if (typeof msg.text === "string") {
                this.appendTranscript("user", msg.text);
              }
              break;
            case "outputTranscript":
              if (typeof msg.text === "string") {
                this.appendTranscript("assistant", msg.text);
              }
              break;
            case "toolCall":
              if (Array.isArray(msg.functionCalls)) {
                void this.handleToolCalls(msg.functionCalls);
              }
              break;
            case "interrupted":
              VoicePlayerModule.clearLiveAudioPlayback?.();
              this.activeAssistantTurnId = null;
              this.setStatus("listening");
              break;
            case "turnComplete":
              this.activeAssistantTurnId = null;
              this.setStatus("listening");
              break;
            case "error": {
              const errMsg = msg.message || "Gemini Live error.";
              if (!readySettled) {
                readySettled = true;
                clearTimeout(connectTimeout);
                reject(new Error(errMsg));
              }
              this.setStatus("error");
              this.callbacks?.onError?.(errMsg);
              break;
            }
            case "closed":
              if (!this.isClosed) {
                void this.stop(true);
              }
              break;
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onerror = () => {
        if (this.isClosed) return;
        const errMsg = "Could not connect to Financy Live Voice. Check your internet connection.";
        if (!readySettled) {
          readySettled = true;
          clearTimeout(connectTimeout);
          reject(new Error(errMsg));
        }
        this.setStatus("error");
        this.callbacks?.onError?.(errMsg);
      };

      ws.onclose = () => {
        clearTimeout(connectTimeout);
        if (!readySettled && !this.isClosed) {
          readySettled = true;
          reject(new Error("Live voice session closed before connecting."));
        }
      };
    });
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    try {
      VoicePlayerModule?.setLiveMicMuted?.(muted);
    } catch {}
    if (muted) {
      this.callbacks?.onMicLevel?.(0);
    }
  }

  public interruptAi() {
    try {
      VoicePlayerModule?.clearLiveAudioPlayback?.();
    } catch {}
    this.activeAssistantTurnId = null;
    if (!this.isClosed) {
      this.setStatus("listening");
    }
  }

  public async stop(notifyEnded = true): Promise<LiveTranscriptTurn[]> {
    const finalTurns = this.turns
      .map((t) => ({ ...t, text: t.text.trim() }))
      .filter((t) => t.text.length > 0);

    this.isClosed = true;
    if (this.speakingTimeout) {
      clearTimeout(this.speakingTimeout);
      this.speakingTimeout = null;
    }

    this.micSub?.remove();
    this.micSub = null;

    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        if (!this.usingDirectApi && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "close" }));
        }
        socket.close(1000, "ended");
      } catch {}
    }

    try {
      await VoicePlayerModule?.stopLiveMicStream?.();
    } catch {}
    try {
      await VoicePlayerModule?.stopLiveAudioPlayback?.();
    } catch {}

    this.status = "idle";
    if (notifyEnded) {
      this.callbacks?.onEnded?.(finalTurns);
    }
    return finalTurns;
  }
}

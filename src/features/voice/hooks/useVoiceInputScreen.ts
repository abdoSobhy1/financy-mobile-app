import { useState, useCallback, useRef, useEffect } from "react";
import { NativeModules, Platform } from "react-native";

import { useNavigation, useRoute, RouteProp } from "@react-navigation/native";
import { StackNavigationProp } from "@react-navigation/stack";
import { TransactionStackParamList, ParsedTransaction } from "../../../shared/types";

import { useSharedValue, useAnimatedStyle, withRepeat, withSequence, withTiming, Easing, cancelAnimation, withDelay } from "react-native-reanimated";
import NetInfo from "@react-native-community/netinfo";
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "@jamsch/expo-speech-recognition";
import { parseVoiceInput } from "../services/voiceParser";
import { useSelector } from "react-redux";
import { selectAllCategories } from "../../categories/store/categoriesSlice";
import { RootState } from "../../../app/store";
import { findPrimaryCashWallet } from "../../wallets/services/widgetDataService";
import { walletService } from "../../wallets/services/walletService";
import {
  exactRuleCategoryId,
  resolveWithLearnedRules,
} from "../../transactions/services/learningRulesService";

type NavigationProp = StackNavigationProp<TransactionStackParamList>;

type VoiceInputRouteProp = RouteProp<TransactionStackParamList, "VoiceInput">;

const SILENCE_TIMEOUT_MS = 4500;
const INITIAL_SILENCE_TIMEOUT_MS = 10000;
const AUDIO_END_WAIT_MS = 650;

const { VoicePlayerModule } = NativeModules;

function requestVoiceInputAudioFocus() {
  if (Platform.OS === "android") {
    VoicePlayerModule?.requestAudioFocus?.(false)?.catch?.(() => {});
  }
}

function abandonVoiceInputAudioFocus() {
  if (Platform.OS === "android") {
    VoicePlayerModule?.abandonAudioFocus?.()?.catch?.(() => {});
  }
}

function supportsAudioRecording(): boolean {
  try {
    const mod = ExpoSpeechRecognitionModule as any;
    return typeof mod?.supportsRecording === "function" && Boolean(mod.supportsRecording());
  } catch {
    return false;
  }
}

/** Owns screen state and actions; rendering stays in VoiceInputScreen. */
export function useVoiceInputScreen() {
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<VoiceInputRouteProp>();
  const existingTransactions = (route.params as any)?.existingTransactions || [];

  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [isOffline, setIsOffline] = useState(false);

  const categoriesMap = useSelector((state: RootState) => state.categories.items);
  const categories = useSelector(selectAllCategories);
  const budgetsMap = useSelector((state: RootState) => state.budgets.items);
  const budgets = Object.values(budgetsMap);
  const transactionsMap = useSelector((state: RootState) => state.transactions.items);
  const transactions = Object.values(transactionsMap);

  const transcriptRef = useRef("");
  const finalizedSegmentsRef = useRef("");
  const interimSegmentRef = useRef("");
  const audioUriRef = useRef<string | null>(null);
  const audioEndedRef = useRef(false);
  const recordingEnabledRef = useRef(false);
  const pendingProcessRef = useRef(false);
  const isProcessingRef = useRef(false);
  const isNavigatingRef = useRef(false);
  const silenceTimeoutRef = useRef<any>(null);
  const audioWaitTimeoutRef = useRef<any>(null);

  // Animation values
  const pulseAnim = useSharedValue(1);
  const firstBar = useSharedValue(8);
  const secondBar = useSharedValue(8);
  const thirdBar = useSharedValue(8);
  const fourthBar = useSharedValue(8);
  const fifthBar = useSharedValue(8);
  const barHeights = [firstBar, secondBar, thirdBar, fourthBar, fifthBar];

  const clearSilenceTimeout = () => {
    if (silenceTimeoutRef.current) {
      clearTimeout(silenceTimeoutRef.current);
      silenceTimeoutRef.current = null;
    }
  };

  const clearAudioWaitTimeout = () => {
    if (audioWaitTimeoutRef.current) {
      clearTimeout(audioWaitTimeoutRef.current);
      audioWaitTimeoutRef.current = null;
    }
  };

  const processRecording = () => {
    if (isNavigatingRef.current || isProcessingRef.current) return;

    pendingProcessRef.current = false;
    clearSilenceTimeout();
    clearAudioWaitTimeout();
    stopAnimations();

    const textToProcess = transcriptRef.current.trim();
    const audioUri = audioUriRef.current;

    if (!audioUri && !textToProcess) {
      if (existingTransactions.length > 0) {
        isNavigatingRef.current = true;
        navigation.replace("VoiceVerify", { parsedTransactions: existingTransactions });
      } else {
        isNavigatingRef.current = true;
        navigation.goBack();
      }
      return;
    }

    isProcessingRef.current = true;

    // Default: parse locally for instant results, and pass audioUri to VoiceVerify
    // so tapping "Re-parse with AI" sends the actual recording to Gemini Cloud.
    if (textToProcess) {
      isNavigatingRef.current = true;
      const categoriesList = categories.map((c) => ({ id: c.id, name: c.name }));
      const parsed = parseVoiceInput(textToProcess, categoriesList, undefined, budgets, transactions);

      if (parsed && parsed.length > 0) {
        const normalizedParsed = parsed.map((tx) => ({
          ...tx,
          description:
            tx.description?.trim() ||
            (tx.categoryId ? categoriesMap[tx.categoryId]?.name : "") ||
            "",
        }));

        // Owner hard rule: NOTHING auto-saves without explicit user
        // confirm — not even an exact learned-rule match. Learned rules
        // only prefill category/wallet/confidence; every voice capture
        // goes to the verify screen, where Confirm is the save action
        // (speech recognition can also mishear amounts/merchants).
        const cashWallet = findPrimaryCashWallet(walletService.getCachedWallets());
        void (async () => {
          const withRules = await Promise.all(
            normalizedParsed.map(async (tx, i) => {
              const originalDescription = parsed[i]?.description?.trim() || "";
              try {
                const [decision, exactCategoryId] = await Promise.all([
                  resolveWithLearnedRules({
                    description: originalDescription || tx.description,
                    isForeignCurrency: tx.isForeignCurrency,
                    parsedCategoryId: tx.categoryId,
                    parsedWalletId: cashWallet?.id,
                    type: tx.type,
                  }),
                  exactRuleCategoryId({
                    description: originalDescription || tx.description,
                    parsedCategoryId: tx.categoryId,
                    parsedWalletId: cashWallet?.id,
                  }),
                ]);
                return {
                  ...tx,
                  categoryId: exactCategoryId || decision.categoryId || tx.categoryId,
                  accountId: decision.walletId || cashWallet?.id,
                  confidence: Math.max(tx.confidence, decision.confidence),
                };
              } catch {
                return tx;
              }
            }),
          );

          navigation.replace("VoiceVerify", {
            parsedTransactions: [...existingTransactions, ...withRules],
            source: "voice",
            rawText: textToProcess,
            audioUri: audioUri || undefined,
            parsedByAI: false,
          });
        })();
        return;
      }

      const fallbackTx: ParsedTransaction = {
        amount: 0,
        type: "expense",
        description: textToProcess,
        date: new Date(),
        confidence: 0.5,
        rawText: textToProcess,
      };
      const merged = [...existingTransactions, fallbackTx];
      navigation.replace("VoiceVerify", {
        parsedTransactions: merged,
        source: "voice",
        rawText: textToProcess,
        audioUri: audioUri || undefined,
        parsedByAI: false,
      });
      return;
    }

    // Recording exists even if local STT produced no transcript: user can press "Re-parse with AI"
    if (audioUri) {
      isNavigatingRef.current = true;
      const draftTx: ParsedTransaction = {
        amount: 0,
        type: "expense",
        description: "",
        date: new Date(),
        confidence: 0.2,
        rawText: "",
      };
      navigation.replace("VoiceVerify", {
        parsedTransactions: [...existingTransactions, draftTx],
        source: "voice",
        rawText: "",
        audioUri,
        parsedByAI: false,
      });
      return;
    }

    if (existingTransactions.length > 0) {
      isNavigatingRef.current = true;
      navigation.replace("VoiceVerify", { parsedTransactions: existingTransactions });
    } else {
      isNavigatingRef.current = true;
      navigation.goBack();
    }
  };

  const scheduleProcessAfterAudioEnd = () => {
    if (isNavigatingRef.current || isProcessingRef.current) return;
    pendingProcessRef.current = true;

    if (!recordingEnabledRef.current || audioEndedRef.current) {
      processRecording();
      return;
    }

    clearAudioWaitTimeout();
    audioWaitTimeoutRef.current = setTimeout(() => {
      if (pendingProcessRef.current && !isProcessingRef.current) {
        processRecording();
      }
    }, AUDIO_END_WAIT_MS);
  };

  const resetSilenceTimeout = (durationMs = SILENCE_TIMEOUT_MS) => {
    clearSilenceTimeout();
    silenceTimeoutRef.current = setTimeout(() => {
      handleStop();
    }, durationMs);
  };

  useSpeechRecognitionEvent("start", () => {
    setIsListening(true);
    resetSilenceTimeout(INITIAL_SILENCE_TIMEOUT_MS);
  });

  useSpeechRecognitionEvent("audiostart", (event: any) => {
    if (event?.uri) {
      audioUriRef.current = event.uri;
    }
  });

  useSpeechRecognitionEvent("audioend", (event: any) => {
    if (event?.uri) {
      audioUriRef.current = event.uri;
    }
    audioEndedRef.current = true;
    if (pendingProcessRef.current) {
      clearAudioWaitTimeout();
      processRecording();
    }
  });

  useSpeechRecognitionEvent("end", () => {
    setIsListening(false);
    abandonVoiceInputAudioFocus();
    clearSilenceTimeout();
    stopAnimations();
    if (transcriptRef.current.trim() || audioUriRef.current || pendingProcessRef.current) {
      scheduleProcessAfterAudioEnd();
    }
  });

  useSpeechRecognitionEvent("result", (event) => {
    const incomingRaw = event.results[0]?.transcript || "";
    const incoming = incomingRaw.trim();
    if (!incoming) {
      return;
    }

    const isFinal = Boolean(event.isFinal);
    const finalized = finalizedSegmentsRef.current.trim();

    const normalizedFinal = finalized.replace(/[.,!?:;،؟\s]+$/, "").trim();
    const isCumulative =
      normalizedFinal.length > 0 &&
      (incoming.startsWith(finalized) ||
        incoming.startsWith(normalizedFinal) ||
        incoming.toLowerCase().startsWith(normalizedFinal.toLowerCase()));

    let currentFullText = "";

    if (isCumulative) {
      currentFullText = incoming;
      if (isFinal) {
        finalizedSegmentsRef.current = incoming;
        interimSegmentRef.current = "";
      } else {
        interimSegmentRef.current = incoming;
      }
    } else {
      if (isFinal) {
        const updatedFinalized = finalized ? `${finalized} ${incoming}` : incoming;
        finalizedSegmentsRef.current = updatedFinalized;
        interimSegmentRef.current = "";
        currentFullText = updatedFinalized;
      } else {
        interimSegmentRef.current = incoming;
        currentFullText = finalized ? `${finalized} ${incoming}` : incoming;
      }
    }

    transcriptRef.current = currentFullText;
    setTranscript(currentFullText);

    resetSilenceTimeout(SILENCE_TIMEOUT_MS);
  });

  useSpeechRecognitionEvent("error", (event) => {
    console.warn("Speech recognition error:", event.error, event.message);

    if (transcriptRef.current.trim() || audioUriRef.current) {
      setIsListening(false);
      abandonVoiceInputAudioFocus();
      clearSilenceTimeout();
      stopAnimations();
      scheduleProcessAfterAudioEnd();
      return;
    }

    if (event.error === "network" && !isOffline) {
      setIsOffline(true);
      try {
        const canRecord = supportsAudioRecording();
        recordingEnabledRef.current = canRecord;
        audioEndedRef.current = false;
        ExpoSpeechRecognitionModule.start({
          lang: "ar-EG",
          interimResults: true,
          maxAlternatives: 1,
          continuous: true,
          requiresOnDeviceRecognition: true,
          addsPunctuation: true,
          ...(canRecord ? { recordingOptions: { persist: true } } : {}),
          androidIntentOptions: {
            EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 5000,
            EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 5000,
            EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS: 30000,
          },
        } as any);
        return;
      } catch (err) {
        console.warn("Fallback on-device speech recognition failed:", err);
      }
    }
    setIsListening(false);
    abandonVoiceInputAudioFocus();
    clearSilenceTimeout();
    stopAnimations();
  });

  const startAnimations = () => {
    pulseAnim.value = withRepeat(
      withSequence(
        withTiming(1.2, { duration: 1000, easing: Easing.inOut(Easing.ease) }),
        withTiming(1, { duration: 1000, easing: Easing.inOut(Easing.ease) })
      ),
      -1,
      true
    );

    barHeights.forEach((bar, i) => {
      bar.value = withRepeat(
        withSequence(
          withDelay(
            i * 100,
            withTiming(24 + Math.random() * 24, { duration: 400 })
          ),
          withTiming(8, { duration: 400 })
        ),
        -1,
        true
      );
    });
  };

  const stopAnimations = () => {
    cancelAnimation(pulseAnim);
    pulseAnim.value = withTiming(1);
    barHeights.forEach((bar) => {
      cancelAnimation(bar);
      bar.value = withTiming(8);
    });
  };

  const startListening = useCallback(async () => {
    try {
      const netInfo = await NetInfo.fetch();
      const offline = !netInfo.isConnected;
      setIsOffline(offline);

      const result = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!result.granted) {
        return;
      }

      const canRecord = supportsAudioRecording();
      recordingEnabledRef.current = canRecord;
      audioUriRef.current = null;
      audioEndedRef.current = false;
      pendingProcessRef.current = false;
      isProcessingRef.current = false;
      isNavigatingRef.current = false;

      setTranscript("");
      transcriptRef.current = "";
      finalizedSegmentsRef.current = "";
      interimSegmentRef.current = "";

      startAnimations();
      requestVoiceInputAudioFocus();

      ExpoSpeechRecognitionModule.start({
        lang: "ar-EG",
        interimResults: true,
        maxAlternatives: 1,
        continuous: true,
        requiresOnDeviceRecognition: offline,
        addsPunctuation: true,
        ...(canRecord ? { recordingOptions: { persist: true } } : {}),
        androidIntentOptions: {
          EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 5000,
          EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 5000,
          EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS: 30000,
        },
      } as any);
    } catch (error) {
      console.error("[VoiceInput] Start error:", error);
      abandonVoiceInputAudioFocus();
      stopAnimations();
      setIsListening(false);
    }
  }, []);

  useEffect(() => {
    startListening();
    return () => {
      try {
        ExpoSpeechRecognitionModule.stop();
      } catch (e) { }
      abandonVoiceInputAudioFocus();
      stopAnimations();
      clearSilenceTimeout();
      clearAudioWaitTimeout();
    };
  }, [startListening]);

  const handleStop = async () => {
    clearSilenceTimeout();
    pendingProcessRef.current = true;
    try {
      await ExpoSpeechRecognitionModule.stop();
    } catch (e) { }
    abandonVoiceInputAudioFocus();
    scheduleProcessAfterAudioEnd();
  };

  const handleContentPress = () => {
    if (isListening) {
      handleStop();
    } else if (transcriptRef.current.trim() || audioUriRef.current) {
      scheduleProcessAfterAudioEnd();
    } else {
      startListening();
    }
  };

  const ringAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulseAnim.value }],
    opacity: 1.2 - pulseAnim.value,
  }));

  const handleClose = () => {
    isNavigatingRef.current = true;
    pendingProcessRef.current = false;
    transcriptRef.current = "";
    finalizedSegmentsRef.current = "";
    interimSegmentRef.current = "";
    audioUriRef.current = null;
    clearSilenceTimeout();
    clearAudioWaitTimeout();
    try {
      ExpoSpeechRecognitionModule.stop();
    } catch (e) { }
    if (existingTransactions.length > 0) {
      navigation.replace("VoiceVerify", { parsedTransactions: existingTransactions });
    } else {
      navigation.goBack();
    }
  };

  return {
    handleClose,
    isListening,
    transcript,
    isOffline,
    barHeights,
    handleContentPress,
    ringAnimStyle,
  };
}

export type VoiceInputScreenController = ReturnType<typeof useVoiceInputScreen>;

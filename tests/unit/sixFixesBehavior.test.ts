import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  bytesToBase64,
  resolveChatImagesForUpload,
} from "../../src/features/analysis/services/aiChatMediaService";
import {
  getAiChatSessions,
  sendAiChatMessage,
} from "../../src/features/analysis/services/aiChatService";
import {
  loadLiveVoiceRecoveryState,
  recoverInterruptedLiveSessionIntoChat,
  saveLiveVoiceRecoveryState,
} from "../../src/features/analysis/services/aiLiveVoiceService";
import {
  buildFinancialContext,
  type FinancialContextSnapshot,
} from "../../src/features/analysis/model/financialContextBuilder";
import {
  validateContextualFinancialClaims,
  validateGroundedNumbers,
} from "../../src/features/analysis/model/aiMathAndVerification";
import { saveAIConfig } from "../../src/infrastructure/ai/aiConfigService";
import {
  collectUniquePreparedImages,
  streamConversationAIResponse,
} from "../../src/infrastructure/ai/aiService";
import { GeminiGatewayError } from "../../src/infrastructure/ai/geminiGateway";
import {
  GEMINI_MODEL_METADATA,
  GEMINI_MODEL_RANKING,
  buildUnavailableGeminiModelsMessage,
  getAvailableGeminiModels,
  isModelOverloadedInSession,
  markModelOverloadedForSession,
  markModelRateLimited,
  resetDailyGeminiUsage,
  resetSessionOverloadedModels,
} from "../../src/infrastructure/ai/geminiQuotaService";
import {
  isNotificationResponseCompleted,
  releaseNotificationResponseKey,
  tryBeginNotificationResponseKey,
} from "../../src/infrastructure/notifications/nudgeBackgroundTask";
import {
  drainPendingNativeNudgeActions,
  processNativeNudgeAction,
} from "../../src/infrastructure/notifications/nudgeActionBackground";
import NotificationService, {
  NUDGE_ACTION_QUICK_REPLY,
} from "../../src/infrastructure/notifications/notificationService";

function buildJpegWithSameHeader(bodyByte: number): string {
  // Identical SOI + JFIF/APP0 + SOS header (>64 base64 chars!) and identical length,
  // differing only after byte 60 (past the old slice(0, 64) dedupe key).
  const sharedHeader = Buffer.alloc(64, 0xaa);
  sharedHeader[0] = 0xff;
  sharedHeader[1] = 0xd8;
  sharedHeader[2] = 0xff;
  sharedHeader[3] = 0xe0;
  sharedHeader[4] = 0x00;
  sharedHeader[5] = 0x10;
  const payload = Buffer.from([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x11, 0x22, bodyByte, 0x44, 0x55, 0x66,
    0xff, 0xd9,
  ]);
  return bytesToBase64(new Uint8Array(Buffer.concat([sharedHeader, payload])));
}

function makeSnapshot(): { snapshot: FinancialContextSnapshot; dataset: any } {
  const refDate = new Date(2026, 11, 31, 16, 0, 0);
  const transactions: any[] = [
    {
      id: "tx_inc",
      amount: 10_000,
      type: "income",
      description: "Salary",
      categoryId: "cat_salary",
      accountId: "w_cash",
      date: new Date(2026, 11, 25, 10, 0, 0).toISOString(),
    },
    {
      id: "tx_today",
      amount: 120,
      type: "expense",
      description: "Lunch",
      categoryId: "cat_food",
      accountId: "w_cash",
      date: new Date(2026, 11, 31, 12, 0, 0).toISOString(),
    },
  ];
  const categories: any[] = [
    { id: "cat_salary", name: "Salary", type: "income" },
    { id: "cat_food", name: "Food", type: "expense" },
  ];
  const wallets: any[] = [
    { id: "w_cash", name: "Cash", type: "cash", initialBalance: 90, isSecret: false },
  ];
  const snapshot = buildFinancialContext({
    periodLabel: "This Month",
    startDate: new Date(2026, 11, 1, 0, 0, 0),
    endDate: new Date(2026, 11, 31, 23, 59, 59),
    transactions,
    categories,
    budgets: [],
    debts: [],
    debtPayments: [],
    wallets,
    currency: "EGP",
    billingPeriodStartDay: 1,
    includeSecretVaults: false,
    referenceDate: refDate,
  });
  return {
    snapshot,
    dataset: {
      transactions,
      categories,
      budgets: [],
      debts: [],
      debtPayments: [],
      wallets,
      currency: "EGP",
      billingPeriodStartDay: 1,
      includeSecretVaults: false,
    },
  };
}

export async function runSixFixesBehaviorTests(): Promise<void> {
  console.log("Running 6-item behavioral test suite...");
  const repoRoot = path.resolve(__dirname, "..", "..");
  const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

  // ── 1a. EDIT + ADD IMAGE resends ALL images (and blocks honestly if old image unreadable) ──
  {
    const oldImgB64 = buildJpegWithSameHeader(0x11);
    const newImgB64 = buildJpegWithSameHeader(0x22);
    const fakeDisk = new Map<string, string>([
      ["file:///docs/old_receipt.jpg", oldImgB64],
    ]);

    // Draft simulates editing old message (base64: "") + adding new image (base64 in memory)
    const resolvedAll = await resolveChatImagesForUpload(
      [
        { localUri: "file:///docs/old_receipt.jpg", base64: "", mimeType: "image/jpeg" },
        { localUri: "file:///docs/new_receipt.jpg", base64: newImgB64, mimeType: "image/jpeg" },
      ],
      {
        readBase64File: async (uri) => {
          const data = fakeDisk.get(uri);
          if (!data) throw new Error("Missing file on disk");
          return data;
        },
      },
    );
    assert.equal(resolvedAll.length, 2, "Edit + add image must resolve BOTH old and new images");
    assert.equal(resolvedAll[0].base64, oldImgB64, "Old image must be loaded from disk and preserved");
    assert.equal(resolvedAll[1].base64, newImgB64, "New image must be preserved");

    // Missing old image must throw honestly instead of silently dropping it
    await assert.rejects(
      () =>
        resolveChatImagesForUpload(
          [
            { localUri: "file:///docs/deleted_old.jpg", base64: "", mimeType: "image/jpeg" },
            { localUri: "file:///docs/new_receipt.jpg", base64: newImgB64, mimeType: "image/jpeg" },
          ],
          {
            readBase64File: async () => "",
          },
        ),
      /no longer available/i,
      "Unreadable old image must block edit honestly",
    );

    // Direct sendAiChatMessage guard: if caller passes 2 URIs but only 1 preparedImage,
    // it MUST load both URIs from disk rather than sending only the 1 new image!
    await AsyncStorage.clear();
    resetSessionOverloadedModels();
    await saveAIConfig({ provider: "gemini", apiKey: "", model: "gemini-helium" });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fileSystemMod: any = require("expo-file-system/legacy");
    const origReadAsString = fileSystemMod.readAsStringAsync;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    let sentInlineCount = 0;
    try {
      fileSystemMod.readAsStringAsync = async (uri: string) => {
        if (uri.includes("old_receipt")) return oldImgB64;
        if (uri.includes("new_receipt")) return newImgB64;
        return "";
      };
      geminiGateway.streamWithHostedGemini = async (
        _models: string[],
        contents: any[],
        onChunk: (d: string) => void,
      ) => {
        const lastTurn = contents[contents.length - 1];
        sentInlineCount = (lastTurn?.parts || []).filter((p: any) => Boolean(p?.inlineData?.data)).length;
        onChunk("Reviewed both receipts.");
        return { text: "Reviewed both receipts.", model: "gemini-helium" };
      };
      const { snapshot, dataset } = makeSnapshot();
      await sendAiChatMessage({
        history: [],
        userText: "Check both receipts",
        userImageUris: ["file:///docs/old_receipt.jpg", "file:///docs/new_receipt.jpg"],
        preparedImages: [{ base64: newImgB64, mimeType: "image/jpeg" }], // intentionally partial!
        snapshot,
        dataset,
        language: "en",
        preferredModel: "gemini-helium",
      });
      assert.equal(sentInlineCount, 2, "sendAiChatMessage must load and resend ALL 2 images when preparedImages is partial");
    } finally {
      fileSystemMod.readAsStringAsync = origReadAsString;
      geminiGateway.streamWithHostedGemini = origStream;
    }
    console.log("✓ 1a. Edit + add image resends all images and blocks honestly when old image is missing");
  }

  // ── 1b. DISTINCT SIMILAR IMAGES BOTH KEPT (full content hash, not slice(0,64)+len) ──
  {
    const imgA = buildJpegWithSameHeader(0x31);
    const imgB = buildJpegWithSameHeader(0x99);
    assert.equal(imgA.slice(0, 64), imgB.slice(0, 64), "Test precondition: identical first 64 base64 chars");
    assert.equal(imgA.length, imgB.length, "Test precondition: identical base64 length");
    assert.notEqual(imgA, imgB, "Test precondition: distinct image payloads");

    const deduped = collectUniquePreparedImages(undefined, [
      { base64: imgA, mimeType: "image/jpeg" },
      { base64: imgB, mimeType: "image/jpeg" },
      { base64: imgA, mimeType: "image/jpeg" }, // exact duplicate MUST still collapse
    ]);
    assert.equal(deduped.length, 2, "Two distinct images sharing header+length must BOTH be kept while true duplicate collapses");
    assert.equal(deduped[0].base64, imgA);
    assert.equal(deduped[1].base64, imgB);
    console.log("✓ 1b. Distinct similar images both kept via full content hash");
  }

  // ── 2. CONCURRENT LIVE RESTORE = ONE SESSION + shared idempotency key ──
  {
    await AsyncStorage.clear();
    await saveLiveVoiceRecoveryState({
      chatSessionId: null,
      periodFilter: "This Month",
      language: "en",
      modelName: "gemini-3.8-live",
      turns: [
        { id: "lt_1", role: "user", text: "Add 60 EGP tea", createdAt: 1735650001000 },
        { id: "lt_2", role: "assistant", text: "Card ready.", createdAt: 1735650002000 },
      ],
      pendingProposals: [
        {
          id: "live_prop_race_1",
          kind: "add_transaction",
          type: "expense",
          amount: 60,
          description: "Tea",
          accountId: "w_cash",
          accountName: "Cash",
          date: "2026-12-31",
        },
      ],
      updatedAt: 1735650003000,
    });

    const [resA, resB, resC] = await Promise.all([
      recoverInterruptedLiveSessionIntoChat(),
      recoverInterruptedLiveSessionIntoChat(),
      recoverInterruptedLiveSessionIntoChat(),
    ]);
    assert.equal(resA.recovered, true);
    assert.equal(resB.recovered, true, "Concurrent callers share the same single-flight restore result");
    assert.equal(resA.sessionId, resB.sessionId, "Concurrent restores must resolve to ONE sessionId");
    assert.equal(resA.sessionId, resC.sessionId);
    assert.equal(await loadLiveVoiceRecoveryState(), null, "Recovery buffer cleared once");

    const sessions = await getAiChatSessions();
    assert.equal(sessions.length, 1, "Concurrent startup restore must create strictly ONE chat session");
    const cards = sessions[0].messages.filter((m) => (m.proposedActions?.length || 0) > 0);
    assert.equal(cards.length, 1, "Concurrent restore must create strictly ONE proposal card message");
    assert.equal(cards[0].proposalStatus, "pending", "Recovered card stays pending (never auto-saved)");

    // Shared idempotency key check between LiveVoiceProvider and useAiChatScreen
    const chatHookSrc = read("src/features/analysis/hooks/useAiChatScreen.ts");
    const liveProvSrc = read("src/features/analysis/providers/LiveVoiceProvider.tsx");
    assert.ok(
      chatHookSrc.includes('action.id.startsWith("live_prop_")') &&
        chatHookSrc.includes("ai_live_${action.id}") &&
        liveProvSrc.includes("ai_live_${proposal.id}") &&
        liveProvSrc.includes("confirmingProposalRef"),
      "Recovered live proposals share ai_live_<id> idempotency key and LiveVoiceProvider has sync double-tap guard",
    );
    console.log("✓ 2. Concurrent live restore creates one session/card with idempotent confirm key");
  }

  // ── 3a. KILL MID-ACTION does NOT lose notification action (two-phase JS claim) ──
  {
    await AsyncStorage.clear();
    const key = "nudge_killed_mid_handle::NUDGE_QUICK_REPLY";
    // Simulate handler starting (Phase 1) and OS killing process BEFORE Phase 2 / ack
    const began = await tryBeginNotificationResponseKey(key);
    assert.equal(began, true);
    assert.equal(
      await isNotificationResponseCompleted(key),
      false,
      "In-flight claim must NOT persist to AsyncStorage before handling succeeds",
    );
    // Simulate fresh JS runtime after process death (in-memory Set cleared)
    await releaseNotificationResponseKey(key);

    const acked: string[] = [];
    let handledCount = 0;
    const origHandle = NotificationService.getInstance().handleNudgeResponse;
    try {
      (NotificationService.getInstance() as any).handleNudgeResponse = async () => {
        handledCount += 1;
        return { route: null, pendingAdded: 1 };
      };
      const drainRes = await drainPendingNativeNudgeActions({
        getPendingActions: async () =>
          JSON.stringify([
            {
              responseKey: key,
              nudgeId: "nudge_killed_mid_handle",
              actionIdentifier: NUDGE_ACTION_QUICK_REPLY,
              userText: "Coffee 40",
            },
          ]),
        acknowledgePendingAction: async (k) => {
          acked.push(k);
          return true;
        },
      });
      assert.equal(drainRes.processed, 1, "Action killed mid-handle must retry cleanly after restart");
      assert.equal(handledCount, 1);
      assert.equal(await isNotificationResponseCompleted(key), true, "Key persisted only AFTER success");
      assert.deepEqual(acked, [key], "Native queue acked only AFTER success");
    } finally {
      (NotificationService.getInstance() as any).handleNudgeResponse = origHandle;
    }
    console.log("✓ 3a. Kill mid-action does not lose notification action");
  }

  // ── 3b. QUICK LOG INSERT FAILURE not reported as success (claim released, native queue NOT acked) ──
  {
    await AsyncStorage.clear();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pendingCaptureMod: any = require("../../src/features/transactions/services/pendingCaptureService");
    const origEnqueue = pendingCaptureMod.enqueueNotificationQuickReplyToPending;
    const key = "nudge_db_fail::NUDGE_QUICK_REPLY";
    const acked: string[] = [];
    let attempts = 0;
    try {
      pendingCaptureMod.enqueueNotificationQuickReplyToPending = async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("SQLITE_FULL: database or disk is full");
        }
        return { ok: true, created: [{ id: "pp_retry_1" }] };
      };
      const mockBridge = {
        acknowledgePendingAction: async (k: string) => {
          acked.push(k);
          return true;
        },
      };
      await assert.rejects(
        () =>
          processNativeNudgeAction(
            {
              responseKey: key,
              nudgeId: "nudge_db_fail",
              actionIdentifier: NUDGE_ACTION_QUICK_REPLY,
              userText: "Transport 50",
            },
            mockBridge,
          ),
        /SQLITE_FULL/,
        "Quick Log DB insert failure must propagate instead of returning success",
      );
      assert.equal(acked.length, 0, "Failed insert must NOT ack native queue");
      assert.equal(
        await isNotificationResponseCompleted(key),
        false,
        "Failed insert must NOT mark response completed",
      );

      // Next retry succeeds and only then marks completed + acks native queue
      const retry = await processNativeNudgeAction(
        {
          responseKey: key,
          nudgeId: "nudge_db_fail",
          actionIdentifier: NUDGE_ACTION_QUICK_REPLY,
          userText: "Transport 50",
        },
        mockBridge,
      );
      assert.equal(retry.handled, true);
      assert.equal(retry.pendingAdded, 1);
      assert.equal(await isNotificationResponseCompleted(key), true);
      assert.deepEqual(acked, [key]);
    } finally {
      pendingCaptureMod.enqueueNotificationQuickReplyToPending = origEnqueue;
    }
    console.log("✓ 3b. Quick Log insert failure propagates, never fakes success, and retries cleanly");
  }

  // ── 5. MANUAL PICK OF BUSY MODEL attempted immediately; AUTO still skips; repeated 503 keeps skip ──
  {
    await AsyncStorage.clear();
    const refDate = new Date("2026-12-31T14:00:00Z");
    await resetDailyGeminiUsage(refDate);
    resetSessionOverloadedModels();
    await saveAIConfig({ provider: "gemini", apiKey: "", model: "gemini-4-hydrogen" });

    markModelOverloadedForSession("gemini-helium");
    assert.equal(isModelOverloadedInSession("gemini-helium"), true);

    // Automatic routing MUST still skip gemini-helium
    const autoList = await getAvailableGeminiModels("gemini-helium", refDate);
    assert.equal(autoList.includes("gemini-helium"), false, "Automatic routing must still skip session-overloaded model");
    assert.equal(autoList[0], "gemini-3.8-flash");

    // Manual selection via streamConversationAIResponse MUST try gemini-helium immediately
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origStream = geminiGateway.streamWithHostedGemini;
    let tried: string[] = [];
    try {
      // Case A: Manual pick fails overloaded again -> falls back to 3.8-flash and KEEPS skip
      tried = [];
      geminiGateway.streamWithHostedGemini = async (
        models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        tried.push(models[0]);
        if (models[0] === "gemini-helium") {
          throw new GeminiGatewayError("Overloaded (503)", "unavailable", {
            model: "gemini-helium",
            upstreamStatus: 503,
          });
        }
        onChunk("Fallback answer");
        return { text: "Fallback answer", model: models[0] };
      };
      let resolvedModel = "";
      await streamConversationAIResponse("sys", [{ role: "user", content: "hi" }], {
        preferredModel: "gemini-helium",
        onChunk: () => {},
        onModelResolved: (m) => {
          resolvedModel = m;
        },
      });
      assert.deepEqual(tried, ["gemini-helium", "gemini-3.8-flash"], "Manual pick tries busy model immediately, then falls back");
      assert.equal(resolvedModel, "gemini-3.8-flash");
      assert.equal(isModelOverloadedInSession("gemini-helium"), true, "Failed manual attempt keeps session skip");

      // Case B: Auto mode STILL skips gemini-helium afterwards
      tried = [];
      geminiGateway.streamWithHostedGemini = async (
        models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        tried.push(models[0]);
        onChunk("Auto answer");
        return { text: "Auto answer", model: models[0] };
      };
      await streamConversationAIResponse("sys", [{ role: "user", content: "auto hi" }], {
        preferredModel: "auto",
        onChunk: () => {},
      });
      assert.equal(tried[0] !== "gemini-helium", true, "Auto routing must keep skipping gemini-helium");

      // Case C: Manual pick succeeds when model recovered -> no restart needed!
      tried = [];
      geminiGateway.streamWithHostedGemini = async (
        models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        tried.push(models[0]);
        onChunk("Helium recovered!");
        return { text: "Helium recovered!", model: models[0] };
      };
      await streamConversationAIResponse("sys", [{ role: "user", content: "manual retry" }], {
        preferredModel: "gemini-helium",
        onChunk: () => {},
      });
      assert.equal(tried[0], "gemini-helium", "Manual pick reaches recovered busy model immediately without restart");
    } finally {
      geminiGateway.streamWithHostedGemini = origStream;
      resetSessionOverloadedModels();
      await resetDailyGeminiUsage(refDate);
    }
    console.log("✓ 5. Manual pick bypasses session skip; auto routing still skips; repeated 503 keeps skip");
  }

  // ── 6. HELIUM QUOTA APPROXIMATION matches Hydrogen and is clearly labeled approximate ──
  {
    const hydrogen = GEMINI_MODEL_METADATA["gemini-4-hydrogen"];
    const helium = GEMINI_MODEL_METADATA["gemini-helium"];
    assert.equal(helium.rpm, hydrogen.rpm, "Helium approx RPM matches Hydrogen");
    assert.equal(helium.rpd, hydrogen.rpd, "Helium approx RPD matches Hydrogen");
    assert.equal(helium.tpm, hydrogen.tpm, "Helium approx TPM matches Hydrogen");
    assert.equal(helium.isApproximateQuota, true, "Helium quota is explicitly flagged approximate");

    const drawerSrc = read("src/features/analysis/components/AiChatDrawer.tsx");
    const pickerSrc = read("src/features/analysis/components/AiModelPickerModal.tsx");
    const hookSrc = read("src/features/analysis/hooks/useAiChatScreen.ts");
    assert.ok(drawerSrc.includes("m.isApproximateQuota") && drawerSrc.includes("`${m.used}/~${m.rpd}`"));
    assert.ok(pickerSrc.includes("item.isApproximateQuota") && pickerSrc.includes("(approx.)"));
    assert.ok(hookSrc.includes("isApproximateQuota: meta?.isApproximateQuota"));
    console.log("✓ 6. Helium quota row uses Hydrogen-approx value labeled approximate");
  }

  // ── Minor fixes behavioral checks ──
  {
    const { snapshot } = makeSnapshot();

    // Spelled-out Arabic ungrounded amount rejected; matching real value allowed
    const badSpelled = validateGroundedNumbers("صرفت خمسة آلاف جنيه النهاردة", { snapshot });
    assert.equal(badSpelled.valid, false, "Ungrounded spelled-out Arabic amount must be caught");
    const okSpelled = validateGroundedNumbers("مصاريفك حوالي مية جنيه", {
      snapshot: { ...snapshot, todaySummary: { ...snapshot.todaySummary, expenseTotal: 100 } },
    });
    assert.equal(okSpelled.valid, true, "Spelled-out Arabic amount matching allowed data must pass");

    // Natural-phrasing wrong context caught (EN + AR)
    const natEn = validateContextualFinancialClaims(
      "Today's spend came to 10,000 EGP.",
      snapshot,
    );
    assert.equal(natEn.valid, false, "Natural phrasing wrong context (EN) must fail");
    const natAr = validateContextualFinancialClaims(
      "مصاريفك النهاردة عاملة 10,000 جنيه",
      snapshot,
    );
    assert.equal(natAr.valid, false, "Natural phrasing wrong context (AR) must fail");

    // Calendar/duration phrasing must NOT false-positive replace correct replies
    const validCalendar = validateGroundedNumbers(
      "Over the last 30 days through 31 ديسمبر, you spent 120 EGP today.",
      { snapshot },
    );
    assert.equal(validCalendar.valid, true, "Calendar dates and durations without currency must not trigger false positives");

    // Cooldown-only error message must NOT falsely say daily limit
    await AsyncStorage.clear();
    const refDate = new Date("2026-12-31T14:00:00Z");
    await resetDailyGeminiUsage(refDate);
    resetSessionOverloadedModels();
    for (const model of GEMINI_MODEL_RANKING) {
      await markModelRateLimited(
        model,
        "Quota exceeded [GenerateRequestsPerMinutePerProjectPerModel, retryDelay:25s]",
        refDate,
      );
    }
    const cooldownMsg = await buildUnavailableGeminiModelsMessage(refDate);
    assert.ok(
      /cooldown/i.test(cooldownMsg) && !/daily usage limit/i.test(cooldownMsg),
      `Cooldown-only message must say cooldown, not daily limit: ${cooldownMsg}`,
    );
    await resetDailyGeminiUsage(refDate);
    console.log("✓ Minor items: spelled-out Arabic, natural wrong-context, calendar false positives, cooldown-only message");
  }

  console.log("PASS: all 6 targeted fixes + minor items behavioral tests passed");
}

if (require.main === module) {
  runSixFixesBehaviorTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

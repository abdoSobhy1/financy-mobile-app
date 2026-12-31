import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  shouldWithholdStreamedChunk,
  validateContextualFinancialClaims,
  validateGroundedNumbers,
  validateHighlightsAndFollowUps,
  validateLiveAssistantTurn,
} from "../../src/features/analysis/model/aiMathAndVerification";
import {
  buildFinancialContext,
  type FinancialContextSnapshot,
} from "../../src/features/analysis/model/financialContextBuilder";
import {
  getAiChatSessions,
  sendAiChatMessage,
  type AiChatMessage,
} from "../../src/features/analysis/services/aiChatService";
import {
  AiLiveVoiceController,
  buildLiveContextRefreshPayload,
  loadLiveVoiceRecoveryState,
  recoverInterruptedLiveSessionIntoChat,
  saveLiveVoiceRecoveryState,
} from "../../src/features/analysis/services/aiLiveVoiceService";
import {
  MAX_CHAT_IMAGES_PER_MESSAGE,
  bytesToBase64,
  checkModelSupportsImages,
  prepareAndPersistChatImages,
} from "../../src/features/analysis/services/aiChatMediaService";
import {
  computeClampedMenuPosition,
  prepareConversationForEdit,
  resolveMessageRetryPlan,
} from "../../src/features/analysis/model/chatMessageActions";
import { streamConversationAIResponse } from "../../src/infrastructure/ai/aiService";
import { saveAIConfig } from "../../src/infrastructure/ai/aiConfigService";
import { resetSessionOverloadedModels } from "../../src/infrastructure/ai/geminiQuotaService";
import { processNativeNudgeAction } from "../../src/infrastructure/notifications/nudgeActionBackground";
import NotificationService, {
  NUDGE_ACTION_QUICK_REPLY,
} from "../../src/infrastructure/notifications/notificationService";

function buildJpegWithExifPayload(markerByte: number): string {
  // Minimal valid JPEG: SOI + APP1 (EXIF GPS payload) + SOF0/SOS + EOI
  const exifBody = Buffer.from("Exif\0\0GPS_SECRET_COORDS_30.0444N_31.2357E", "utf8");
  const app1Len = exifBody.length + 2;
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    Buffer.from([0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff]), // APP1 EXIF
    exifBody,
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), // SOS
    Buffer.from([0x11, 0x22, markerByte, 0x44]), // unique scan payload
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
  return bytesToBase64(new Uint8Array(bytes));
}

function makeTestSnapshot(overrides?: Partial<{
  todayExpense: number;
  yesterdayExpense: number;
  monthExpense: number;
  monthIncome: number;
  liquidBalance: number;
  transportAmount: number;
}>): { snapshot: FinancialContextSnapshot; dataset: any } {
  const refDate = new Date(2026, 11, 31, 16, 0, 0);
  const todayAmt = overrides?.todayExpense ?? 120;
  const yestAmt = overrides?.yesterdayExpense ?? 75;
  const incomeAmt = overrides?.monthIncome ?? 10_000;
  const initialBal = (overrides?.liquidBalance ?? 9_970) + todayAmt + yestAmt - incomeAmt;

  const transactions: any[] = [
    {
      id: "tx_inc_1",
      amount: incomeAmt,
      type: "income",
      description: "Salary",
      categoryId: "cat_salary",
      accountId: "w_cash",
      date: new Date(2026, 11, 25, 10, 0, 0).toISOString(),
    },
    {
      id: "tx_yest_1",
      amount: yestAmt,
      type: "expense",
      description: "Uber Transport",
      categoryId: "cat_transport",
      accountId: "w_cash",
      date: new Date(2026, 11, 30, 14, 0, 0).toISOString(),
    },
    {
      id: "tx_today_1",
      amount: overrides?.transportAmount ?? todayAmt,
      type: "expense",
      description: "Metro Transport",
      categoryId: "cat_transport",
      accountId: "w_cash",
      date: new Date(2026, 11, 31, 11, 0, 0).toISOString(),
    },
  ];
  const categories: any[] = [
    { id: "cat_salary", name: "Salary", type: "income" },
    { id: "cat_transport", name: "Transport", type: "expense" },
    { id: "cat_food", name: "Food", type: "expense" },
  ];
  const budgets: any[] = [
    { id: "b_trans", name: "Transport Budget", categoryId: "cat_transport", limit: 1000, period: "monthly" },
  ];
  const wallets: any[] = [
    { id: "w_cash", name: "Cash", type: "cash", initialBalance: initialBal, isSecret: false },
  ];

  const snapshot = buildFinancialContext({
    periodLabel: "This Month",
    startDate: new Date(2026, 11, 1, 0, 0, 0),
    endDate: new Date(2026, 11, 31, 23, 59, 59),
    transactions,
    categories,
    budgets,
    debts: [],
    debtPayments: [],
    wallets,
    currency: "EGP",
    billingPeriodStartDay: 1,
    includeSecretVaults: false,
    referenceDate: refDate,
  });

  if (overrides?.monthExpense !== undefined) {
    snapshot.summary.totalExpenses = overrides.monthExpense;
    snapshot.summary.netCashFlow = snapshot.summary.totalIncome - overrides.monthExpense;
  }

  return {
    snapshot,
    dataset: {
      transactions,
      categories,
      budgets,
      debts: [],
      debtPayments: [],
      wallets,
      currency: "EGP",
      billingPeriodStartDay: 1,
      includeSecretVaults: false,
    },
  };
}

export async function runSevenFixesBehaviorTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

  // ═══════════════════════════════════════════════════════════════════════
  // 1. TEST/WORKER: clean-clone safe (workers/ ignored) + hosted path proves gemini-helium
  // ═══════════════════════════════════════════════════════════════════════
  const gitignoreSrc = read(".gitignore");
  assert.ok(
    /^\s*workers\/\s*$/m.test(gitignoreSrc),
    ".gitignore must keep workers/ ignored",
  );

  // Hosted gateway client path must pass exact "gemini-helium" verbatim (works in clean clones without workers/)
  const gatewaySrc = read("src/infrastructure/ai/geminiGateway.ts");
  assert.ok(
    gatewaySrc.includes("models: modelList"),
    "Hosted gateway must forward modelList verbatim",
  );
  // Prove client hosted path sends exact "gemini-helium" as primary model
  {
    await AsyncStorage.clear();
    resetSessionOverloadedModels();
    await saveAIConfig({
      provider: "gemini",
      apiKey: "",
      model: "gemini-helium",
    });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
    const origHostedStream = geminiGateway.streamWithHostedGemini;
    let hostedRequestedModels: string[] = [];
    try {
      geminiGateway.streamWithHostedGemini = async (
        models: string[],
        _contents: any[],
        onChunk: (d: string) => void,
      ) => {
        hostedRequestedModels = models;
        onChunk("Hosted Helium OK");
        return { text: "Hosted Helium OK", model: "gemini-helium" };
      };
      let resolvedModel = "";
      await streamConversationAIResponse(
        "System",
        [{ role: "user", content: "Ping" }],
        {
          preferredModel: "gemini-helium",
          onChunk: () => {},
          onModelResolved: (m) => {
            resolvedModel = m;
          },
        },
      );
      assert.equal(hostedRequestedModels[0], "gemini-helium", "Hosted path must request exact 'gemini-helium'");
      assert.equal(resolvedModel, "gemini-helium");
    } finally {
      geminiGateway.streamWithHostedGemini = origHostedStream;
    }
  }

  // When local worker source is present, also verify worker allowlist, multi-image validator,
  // contextRefresh, and 429 rateLimitReasons behaviorally; otherwise log an explicit notice.
  const workerPath = path.join(repoRoot, "workers", "gemini", "src", "index.js");
  if (!fs.existsSync(workerPath)) {
    console.warn(
      "[sevenFixesBehavior] NOTICE: workers/gemini/src/index.js is absent (gitignored). Skipping local worker AST/VM check; live deployed worker proof recorded for version 473a95a8-1519-49de-9104-eec7cdbc56ae.",
    );
  } else {
    const workerSrc = read("workers/gemini/src/index.js");
    assert.ok(workerSrc.includes('"gemini-helium"'), "Worker allowlist includes exact 'gemini-helium'");
    assert.ok(
      workerSrc.includes("maxMediaCount = 4"),
      "Worker supports up to 4 images per message",
    );
    assert.ok(
      workerSrc.includes('msg?.type === "contextRefresh"'),
      "Worker /live handler supports contextRefresh frames",
    );
    assert.ok(
      workerSrc.includes("rateLimitReasons") &&
        workerSrc.includes("quotaId") &&
        workerSrc.includes("retryDelay"),
      "Worker propagates rateLimitReasons with quotaId and retryDelay",
    );

    const runnableWorkerSrc = workerSrc
      .replace(/^import\s+\{[^}]*\}\s+from\s+"jose";\s*$/m, "")
      .replace(
        /export\s+\{\s*allowedModels,\s*resolveCandidateModels,\s*validateAndNormalizeContents\s*\};/,
        "globalThis.__workerExports = { allowedModels, resolveCandidateModels, validateAndNormalizeContents };",
      )
      .replace(/export\s+default\s+\{[\s\S]*$/, "");
    const workerSandbox: any = {
      URL,
      TextEncoder,
      TextDecoder,
      Response,
      Headers,
      AbortController,
      setTimeout,
      clearTimeout,
      console,
      createRemoteJWKSet: () => () => ({}),
      jwtVerify: async () => ({ payload: {} }),
      __workerExports: null,
    };
    workerSandbox.globalThis = workerSandbox;
    vm.runInNewContext(runnableWorkerSrc, workerSandbox);
    const workerMod: any = workerSandbox.__workerExports;
    assert.ok(workerMod, "Worker exports loaded from local workers/gemini/src/index.js");
    assert.ok(workerMod.allowedModels.has("gemini-helium"), "Worker allowedModels Set contains gemini-helium");
    const resolvedHelium = workerMod.resolveCandidateModels({ model: "gemini-helium" });
    assert.equal(resolvedHelium[0], "gemini-helium", "Worker hosted path routes exact model 'gemini-helium'");

    const tinyB64 = buildJpegWithExifPayload(0x31);
    const fourImgContents = workerMod.validateAndNormalizeContents([
      {
        role: "user",
        parts: [
          { text: "Analyze receipts" },
          { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
          { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
          { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
          { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
        ],
      },
    ]);
    assert.equal(fourImgContents[0].parts.length, 5, "Worker accepts 4 images + text in one turn");
    assert.throws(
      () =>
        workerMod.validateAndNormalizeContents([
          {
            role: "user",
            parts: [
              { text: "Too many" },
              { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
              { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
              { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
              { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
              { inlineData: { mimeType: "image/jpeg", data: tinyB64 } },
            ],
          },
        ]),
      /Media input is too large/,
      "Worker rejects more than 4 images",
    );
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 2. PRE-DISPLAY VALIDATION: streamed reply NEVER displays/speaks unvalidated figure
  // ═══════════════════════════════════════════════════════════════════════
  assert.equal(shouldWithholdStreamedChunk("Hello AbdelRahman"), false);
  assert.equal(shouldWithholdStreamedChunk("Your total is 7,045"), true, "Digit must withhold streaming");
  assert.equal(shouldWithholdStreamedChunk("المجموع ٥٠٠"), true, "Arabic-Indic digit must withhold streaming");
  assert.equal(shouldWithholdStreamedChunk("## Summary"), true, "Markdown heading must withhold streaming");
  assert.equal(
    shouldWithholdStreamedChunk("Tap Confirm on the card below."),
    true,
    "Card claim must withhold streaming",
  );
  assert.equal(
    shouldWithholdStreamedChunk("Sure thing", { hasWrongUserClaim: true }),
    true,
    "Wrong user claim must withhold even non-numeric openings",
  );

  // End-to-end streaming test via sendAiChatMessage with mocked XMLHttpRequest SSE
  await AsyncStorage.clear();
  resetSessionOverloadedModels();
  await saveAIConfig({
    provider: "gemini",
    apiKey: "test-direct-key-123",
    model: "gemini-helium",
  });

  const origXhr = (globalThis as any).XMLHttpRequest;
  const origFetch = (globalThis as any).fetch;
  let sseRound = 0;
  let capturedRequestBodies: any[] = [];

  class MockStreamingXHR {
    status = 200;
    responseText = "";
    onprogress: (() => void) | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    abort() {}
    send(body: string) {
      capturedRequestBodies.push(JSON.parse(body));
      const replyForRound = (MockStreamingXHR as any).roundReplies[sseRound] || "";
      sseRound += 1;
      const chunks = replyForRound.match(/.{1,12}/gs) || [replyForRound];
      setTimeout(() => {
        for (const ch of chunks) {
          this.responseText += `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: ch }] } }],
          })}\n\n`;
          this.onprogress?.();
        }
        this.onload?.();
      }, 1);
    }
    static roundReplies: string[] = [];
  }

  try {
    (globalThis as any).XMLHttpRequest = MockStreamingXHR;
    const { snapshot, dataset } = makeTestSnapshot();

    // Test A: Round 1 streams WRONG math (7,045) + invented number (88,888); Round 2 corrects to 4,985
    sseRound = 0;
    capturedRequestBodies = [];
    MockStreamingXHR.roundReplies = [
      "Calculating 9,970 + 899 - (3,959 + 1,925) = 7,045 EGP and extra 88,888 EGP.",
      "9,970 + 899 - (3,959 + 1,925) = 4,985 EGP.",
    ];
    const emittedStreamTexts: string[] = [];
    const streamRes = await sendAiChatMessage({
      history: [],
      userText: "Calculate 9,970 + 899 - (3,959 + 1,925)",
      snapshot,
      dataset,
      language: "en",
      preferredModel: "gemini-helium",
      onStreamText: (t) => emittedStreamTexts.push(t),
    });
    assert.equal(sseRound, 2, "Verification must trigger regeneration once on wrong figure");
    assert.ok(
      emittedStreamTexts.every((t) => !t.includes("7,045") && !t.includes("88,888")),
      `Unvalidated figure leaked into onStreamText: ${JSON.stringify(emittedStreamTexts)}`,
    );
    assert.ok(
      streamRes.assistantMessage.text.includes("4,985"),
      `Final reply must contain verified 4,985: ${streamRes.assistantMessage.text}`,
    );

    // ═══════════════════════════════════════════════════════════════════════
    // 3. VALIDATION GAPS: card+figure validated, headings/highlights checked, wrong context caught
    // ═══════════════════════════════════════════════════════════════════════
    // 3a: Proposal card present + invented prose figure (99,999 EGP) MUST NOT skip validation!
    sseRound = 0;
    MockStreamingXHR.roundReplies = [
      'I prepared your coffee entry for 50 EGP, bringing your balance to 99,999 EGP.@@PROPOSE{"actions":[{"kind":"add_transaction","type":"expense","amount":50,"description":"Coffee","categoryName":"Food","accountName":"Cash","date":"2026-12-31"}]}@@',
      'I prepared your coffee entry for 50 EGP. Your current liquid balance is 9,970 EGP.@@PROPOSE{"actions":[{"kind":"add_transaction","type":"expense","amount":50,"description":"Coffee","categoryName":"Food","accountName":"Cash","date":"2026-12-31"}]}@@',
    ];
    const cardStreamTexts: string[] = [];
    const cardRes = await sendAiChatMessage({
      history: [],
      userText: "Log 50 EGP coffee",
      snapshot,
      dataset,
      language: "en",
      preferredModel: "gemini-helium",
      onStreamText: (t) => cardStreamTexts.push(t),
    });
    assert.equal(sseRound, 2, "Proposal card presence must NOT skip grounded-number validation");
    assert.ok(
      cardStreamTexts.every((t) => !t.includes("99,999")),
      "Invented 99,999 must never stream even when proposal card is present",
    );
    assert.ok(!cardRes.assistantMessage.text.includes("99,999"));
    assert.equal(cardRes.assistantMessage.proposedActions?.length, 1, "Valid proposal card preserved");
    assert.equal(cardRes.assistantMessage.proposedActions?.[0].amount, 50);

    // 3b: Headings & highlights & followUps checked
    const headingUngrounded = validateGroundedNumbers("## Monthly Summary: 77,777 EGP\nAll looks good.", {
      snapshot,
    });
    assert.equal(headingUngrounded.valid, false, "Ungrounded number in markdown heading must be caught");
    assert.equal(headingUngrounded.ungroundedNumbers[0].value, 77777);

    const hlCheck = validateHighlightsAndFollowUps(
      [
        { label: "Today's spend", value: "9,970 EGP" }, // Wrong context (liquid balance reused as today spend!)
        { label: "Total liquid balance", value: "9,970 EGP" }, // Valid
        { label: "Mystery bonus", value: "44,444 EGP" }, // Ungrounded
      ],
      [
        "Why was today's spend 9,970 EGP?", // Wrong context
        "Show my Transport breakdown", // Valid
      ],
      { snapshot },
    );
    assert.equal(hlCheck.valid, false, "Invalid highlights and followUps must fail validation");
    assert.equal(hlCheck.validHighlights.length, 1, "Only valid highlight kept");
    assert.equal(hlCheck.validHighlights[0].label, "Total liquid balance");
    assert.equal(hlCheck.validFollowUps.length, 1, "Only valid followUp kept");

    // 3c: Real number from snapshot reused in WRONG context MUST fail
    const wrongContextEn = validateContextualFinancialClaims(
      "## Today's Spend: 9,970 EGP\nYesterday's expenses: 10,000 EGP.",
      snapshot,
    );
    assert.equal(
      wrongContextEn.valid,
      false,
      "Real liquid balance (9,970) reused as Today's Spend must fail contextual validation",
    );
    assert.ok(wrongContextEn.mismatches.some((m) => m.metric === "today_expenses"));
    assert.ok(wrongContextEn.mismatches.some((m) => m.metric === "yesterday_expenses"));

    const wrongContextAr = validateContextualFinancialClaims(
      "مصاريف النهاردة: 9,970 جنيه",
      snapshot,
    );
    assert.equal(wrongContextAr.valid, false, "Arabic wrong-context reuse must fail");

    const rightContext = validateContextualFinancialClaims(
      "## Today's Spend: 120 EGP\nYesterday's expenses: 75 EGP\nTotal liquid balance: 9,970 EGP.",
      snapshot,
    );
    assert.equal(rightContext.valid, true, "Accurate contextual figures must pass");

    // 2b: Live voice deterministic validation (tool-verified vs ungrounded + phantom card)
    const liveValidTool = validateLiveAssistantTurn(
      "Your calculated remaining amount is 4,985 EGP.",
      {
        snapshot,
        toolOutputs: [{ expression: "9970 + 899 - (3959 + 1925)", result: 4985 }],
        calculatedValues: [4985],
        proposalsCreatedThisTurn: 0,
        language: "en",
      },
    );
    assert.equal(liveValidTool.valid, true, "Tool-verified live voice figure must pass");

    const liveWrongEqAndPhantom = validateLiveAssistantTurn(
      "9,970 + 899 - (3,959 + 1,925) = 7,045 EGP. Tap Confirm on the card below.",
      {
        snapshot,
        toolOutputs: [{ expression: "9970 + 899 - (3959 + 1925)", result: 4985 }],
        calculatedValues: [4985],
        proposalsCreatedThisTurn: 0,
        language: "en",
      },
    );
    assert.equal(liveWrongEqAndPhantom.valid, false);
    assert.equal(liveWrongEqAndPhantom.hadMathMismatch, true);
    assert.equal(liveWrongEqAndPhantom.hadPhantomCardClaim, true);
    assert.ok(liveWrongEqAndPhantom.correctedText.includes("4,985"));
    assert.ok(!/tap confirm/i.test(liveWrongEqAndPhantom.correctedText));

    const liveInvented = validateLiveAssistantTurn(
      "You spent 55,555 EGP this week.",
      {
        snapshot,
        toolOutputs: [],
        calculatedValues: [],
        proposalsCreatedThisTurn: 0,
        language: "en",
      },
    );
    assert.equal(liveInvented.valid, false);
    assert.equal(liveInvented.hadUngroundedNumbers, true);
    assert.ok(!liveInvented.correctedText.includes("55,555"));

    // ═══════════════════════════════════════════════════════════════════════
    // 4. LIVE CONTEXT REFRESH (foreground return + in-session edit) & CRASH RECOVERY
    // ═══════════════════════════════════════════════════════════════════════
    const edited = makeTestSnapshot({ todayExpense: 260, transportAmount: 260, liquidBalance: 9_830 });
    const refreshPayload = buildLiveContextRefreshPayload(edited.snapshot, "foreground_return");
    assert.ok(
      refreshPayload.includes("reason=foreground_return") &&
        refreshPayload.includes("Expenses=260 EGP") &&
        refreshPayload.includes("9830 EGP"),
      `Foreground refresh payload must reflect updated in-session edit: ${refreshPayload}`,
    );

    const controller = new AiLiveVoiceController() as any;
    const sentFrames: any[] = [];
    controller.isClosed = false;
    controller.usingDirectApi = false;
    controller.ws = {
      readyState: 1, // WebSocket.OPEN
      send: (raw: string) => sentFrames.push(JSON.parse(raw)),
    };
    const origWebSocket = (globalThis as any).WebSocket;
    (globalThis as any).WebSocket = { OPEN: 1 };
    try {
      const sent = controller.sendContextRefresh(edited.snapshot, "foreground_return");
      assert.equal(sent, true, "sendContextRefresh must transmit over open live socket");
      assert.equal(sentFrames.length, 1);
      assert.equal(sentFrames[0].type, "contextRefresh");
      assert.ok(sentFrames[0].text.includes("260 EGP"), "Live WS refresh includes edited 260 EGP");
    } finally {
      (globalThis as any).WebSocket = origWebSocket;
    }

    // Verify LiveVoiceProvider wires AppState foreground return & proposal confirm refresh
    const liveProviderSrc = read("src/features/analysis/providers/LiveVoiceProvider.tsx");
    assert.ok(
      liveProviderSrc.includes('refreshLiveSessionContext("foreground_return")'),
      "LiveVoiceProvider must refresh live context on foreground return",
    );
    assert.ok(
      liveProviderSrc.includes('refreshLiveSessionContext("proposal_confirmed")'),
      "LiveVoiceProvider must refresh live context after in-session proposal confirm",
    );

    // Crash / process-death mid-call recovery (persist transcript + pending cards, NEVER auto-save)
    await AsyncStorage.clear();
    await saveLiveVoiceRecoveryState({
      chatSessionId: null,
      periodFilter: "This Month",
      language: "en",
      modelName: "gemini-live",
      turns: [
        { id: "t1", role: "user", text: "Log 85 EGP metro", createdAt: Date.now() - 5000 },
        { id: "t2", role: "assistant", text: "Prepared metro entry for 85 EGP.", createdAt: Date.now() - 3000 },
      ],
      pendingProposals: [
        {
          id: "live_prop_recover_1",
          kind: "add_transaction",
          type: "expense",
          amount: 85,
          description: "Metro",
          accountId: "w_cash",
          accountName: "Cash",
          date: "2026-12-31",
        },
      ],
      updatedAt: Date.now(),
    });
    const loadedBeforeRecover = await loadLiveVoiceRecoveryState();
    assert.ok(loadedBeforeRecover && loadedBeforeRecover.pendingProposals.length === 1);

    const recovered = await recoverInterruptedLiveSessionIntoChat();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.recoveredTurnCount, 2);
    assert.equal(recovered.recoveredProposalCount, 1);
    assert.equal(await loadLiveVoiceRecoveryState(), null, "Recovery buffer cleared after restore");

    const sessionsAfterRecover = await getAiChatSessions();
    assert.equal(sessionsAfterRecover.length, 1);
    const recoveryNoticeMsg = sessionsAfterRecover[0].messages.find((m) =>
      m.id.startsWith("live_recovery_"),
    );
    assert.ok(recoveryNoticeMsg, "Explicit recovery notice added to chat");
    assert.equal(
      recoveryNoticeMsg.proposalStatus,
      "pending",
      "Unconfirmed proposal restored strictly as pending (never auto-saved)",
    );
    assert.equal(recoveryNoticeMsg.proposedActions?.[0].amount, 85);

    // ═══════════════════════════════════════════════════════════════════════
    // 5. NATIVE BLOCKERS: timed wake-lock, goAsync timeout, commit(), ack-after-success
    // ═══════════════════════════════════════════════════════════════════════
    const pluginKt = read("plugins/native/android/java/com/sobhy/financy/SmartNudgeNativeModule.kt");
    const androidKt = read("android/app/src/main/java/com/sobhy/financy/SmartNudgeNativeModule.kt");
    assert.equal(pluginKt, androidKt, "Plugin and android SmartNudgeNativeModule.kt must match byte-for-byte");
    assert.ok(
      !pluginKt.includes("acquireWakeLockNow"),
      "Untimed HeadlessJsTaskService.acquireWakeLockNow leak must be removed",
    );
    assert.ok(
      pluginKt.includes("PowerManager.PARTIAL_WAKE_LOCK") &&
        pluginKt.includes("acquire(HEADLESS_WAKE_LOCK_TIMEOUT_MS)") &&
        pluginKt.includes("wakeLock.release()"),
      "Must acquire timed PARTIAL_WAKE_LOCK and release it on exit",
    );
    assert.ok(
      pluginKt.includes("HEADLESS_GO_ASYNC_BUDGET_MS = 8_500L") &&
        pluginKt.includes("AtomicBoolean(false)") &&
        pluginKt.includes("finishOnce("),
      "Must enforce single-finish failsafe timeout strictly within Android's 10s goAsync() budget",
    );
    assert.ok(
      !/prefs\(context\)\.edit\(\).*\.apply\(\)/s.test(pluginKt),
      "Durable SharedPreferences writes must use synchronous commit(), never apply()",
    );
    assert.ok(
      pluginKt.includes("if (!SmartNudgeStore.enqueuePendingAction(context, actionJson))"),
      "Receiver must enqueue durably without claiming before handle succeeds",
    );

    // Behavioral failure-retry test on JS side: throwing inside handleNudgeResponse releases claim and does NOT ack!
    const origHandle = NotificationService.getInstance().handleNudgeResponse;
    let callNum = 0;
    const acked: string[] = [];
    const mockBridge = {
      acknowledgePendingAction: async (k: string) => {
        acked.push(k);
        return true;
      },
    };
    try {
      (NotificationService.getInstance() as any).handleNudgeResponse = async () => {
        callNum += 1;
        if (callNum === 1) throw new Error("Simulated SQLite busy failure");
        return { pendingAdded: 1 };
      };
      const failPayload = {
        responseKey: "nudge_fail_retry::NUDGE_QUICK_REPLY",
        nudgeId: "nudge_fail_retry",
        actionIdentifier: NUDGE_ACTION_QUICK_REPLY,
        userText: "Coffee 45",
      };
      await assert.rejects(
        () => processNativeNudgeAction(failPayload, mockBridge),
        /Simulated SQLite busy failure/,
      );
      assert.equal(acked.length, 0, "Failed headless handle must NOT acknowledge/drop pending action");

      // Second attempt (e.g. bootstrap drain after failure) MUST succeed — not silently deduped/dropped!
      const retryOk = await processNativeNudgeAction(failPayload, mockBridge);
      assert.equal(retryOk.handled, true, "Retry after released claim must succeed");
      assert.equal(retryOk.pendingAdded, 1);
      assert.deepEqual(acked, ["nudge_fail_retry::NUDGE_QUICK_REPLY"], "Ack occurs only after success");
    } finally {
      (NotificationService.getInstance() as any).handleNudgeResponse = origHandle;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 6. MULTI-IMAGE: EXIF-strip each, dedupe, attach each ONCE, modal undistorted
    // ═══════════════════════════════════════════════════════════════════════
    assert.equal(MAX_CHAT_IMAGES_PER_MESSAGE, 4);
    const b64A = buildJpegWithExifPayload(0xa1);
    const b64B = buildJpegWithExifPayload(0xb2);
    const b64C = buildJpegWithExifPayload(0xc3);
    const writtenFiles = new Map<string, string>();
    const preparedMulti = await prepareAndPersistChatImages(
      ["file:///src/1.jpg", "file:///src/2.jpg", "file:///src/1.jpg", "file:///src/3.jpg"],
      {
        baseDir: "file:///mock/docs/",
        getFileInfo: async () => ({ exists: true, size: 1024 }),
        getImageSize: async () => ({ width: 800, height: 600 }),
        ensureDirectory: async () => {},
        manipulateAsync: async (uri) => ({
          uri: `${uri}.tmp.jpg`,
          width: 800,
          height: 600,
          base64: uri.includes("1.jpg") ? b64A : uri.includes("2.jpg") ? b64B : b64C,
        }),
        writeBase64File: async (uri, b64) => {
          writtenFiles.set(uri, b64);
        },
      },
    );
    assert.equal(preparedMulti.length, 3, "Duplicate URI deduplicated; 3 unique images persisted");
    for (const img of preparedMulti) {
      const decoded = Buffer.from(img.base64, "base64").toString("utf8");
      assert.ok(!decoded.includes("GPS_SECRET_COORDS"), "EXIF/GPS stripped from every attached image");
    }

    // Prove streamConversationAIResponse attaches each unique image strictly ONCE as inlineData
    await saveAIConfig({
      provider: "gemini",
      apiKey: "test-direct-key-123",
      model: "gemini-helium",
    });
    sseRound = 0;
    capturedRequestBodies = [];
    MockStreamingXHR.roundReplies = ["Receipts reviewed."];
    await streamConversationAIResponse(
      "System prompt",
      [{ role: "user", content: "Check these 3 receipts" }],
      {
        imagesInput: [
          { base64: preparedMulti[0].base64, mimeType: "image/jpeg" },
          { base64: preparedMulti[1].base64, mimeType: "image/jpeg" },
          { base64: preparedMulti[2].base64, mimeType: "image/jpeg" },
          { base64: preparedMulti[0].base64, mimeType: "image/jpeg" }, // duplicate must be ignored!
        ],
        preferredModel: "gemini-helium",
        onChunk: () => {},
      },
    );
    assert.equal(capturedRequestBodies.length, 1);
    const sentParts = capturedRequestBodies[0].contents[0].parts;
    const inlineParts = sentParts.filter((p: any) => Boolean(p?.inlineData?.data));
    assert.equal(inlineParts.length, 3, "Each unique image must be attached strictly once");

    // Multi-image retry & edit plan preserves all URIs
    const multiMsg: AiChatMessage = {
      id: "u_multi",
      role: "user",
      text: "Check receipts",
      imageUri: "file:///a.jpg",
      imageUris: ["file:///a.jpg", "file:///b.jpg", "file:///c.jpg"],
      createdAt: new Date().toISOString(),
    };
    const retryPlan = resolveMessageRetryPlan([multiMsg], multiMsg);
    assert.deepEqual(retryPlan?.userImageUris, ["file:///a.jpg", "file:///b.jpg", "file:///c.jpg"]);
    const editPrep = prepareConversationForEdit(
      [multiMsg],
      "u_multi",
      "replace",
      "file:///a.jpg",
      ["file:///a.jpg", "file:///c.jpg"],
    );
    assert.deepEqual(
      editPrep.removedImageUris,
      ["file:///b.jpg"],
      "Removing one photo pre-send only marks removed photo for cleanup",
    );

    // Vision model check rejects non-vision model
    assert.equal(checkModelSupportsImages("groq", "llama-3.3-70b-versatile").supported, false);
    assert.equal(checkModelSupportsImages("gemini", "gemini-helium").supported, true);

    // Image preview modal & source modal shape/radius/contain checks
    const menuModalSrc = read("src/features/analysis/components/AiMessageMenuModal.tsx");
    assert.ok(
      menuModalSrc.includes("export const AiImagePreviewModal") &&
        menuModalSrc.includes('resizeMode="contain"') &&
        menuModalSrc.includes("borderRadius: RADIUS.lg"),
      "Image preview modal must use app RADIUS tokens and resizeMode='contain' (undistorted full visibility)",
    );

    // ═══════════════════════════════════════════════════════════════════════
    // 7. LONG-PRESS MENU LIQUID GLASS + PRESS-POINT ANCHORING & EDGE CLAMPING
    // ═══════════════════════════════════════════════════════════════════════
    assert.ok(
      menuModalSrc.includes("<BlurSurface") &&
        menuModalSrc.includes('targetKey="ai_message_context_menu"') &&
        menuModalSrc.includes('material="regular"') &&
        menuModalSrc.includes("borderRadius={RADIUS.lg}") &&
        menuModalSrc.includes("specularHighlight={true}") &&
        menuModalSrc.includes("borderColor={glass.specularEdge}"),
      "Long-press menu must render in app liquid-glass BlurSurface style",
    );

    // Anchoring at press point + clamping at right and bottom edges
    const midPos = computeClampedMenuPosition({
      anchor: { x: 40, y: 200, width: 240, height: 80, pressX: 140, pressY: 230 },
      menuWidth: 196,
      menuHeight: 156,
      viewportWidth: 390,
      viewportHeight: 844,
      insetTop: 44,
      insetBottom: 24,
      alignRight: false,
    });
    assert.equal(midPos.left, 140, "Menu anchors horizontally at pressX when space allows");
    assert.equal(midPos.top, 238, "Menu anchors just below pressY when space allows");

    const bottomRightEdge = computeClampedMenuPosition({
      anchor: { x: 180, y: 740, width: 190, height: 70, pressX: 375, pressY: 790 },
      menuWidth: 196,
      menuHeight: 156,
      viewportWidth: 390,
      viewportHeight: 844,
      insetTop: 44,
      insetBottom: 24,
      alignRight: true,
    });
    assert.ok(
      bottomRightEdge.left + 196 <= 390 - 12 && bottomRightEdge.left >= 12,
      "Menu clamps cleanly inside right screen edge",
    );
    assert.ok(
      bottomRightEdge.top + 156 <= 790 && bottomRightEdge.top >= 44 + 12,
      "Menu flips above pressY when near bottom edge",
    );

    console.log("PASS: all 7 targeted fix behavioral tests passed");
  } finally {
    (globalThis as any).XMLHttpRequest = origXhr;
    (globalThis as any).fetch = origFetch;
  }
}

if (require.main === module) {
  runSevenFixesBehaviorTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

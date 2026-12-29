import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AsyncStorage from "@react-native-async-storage/async-storage";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const FileSystem: any = require("expo-file-system/legacy");
import {
  base64ToBytes,
  bytesToBase64,
  checkModelSupportsImages,
  clearAllChatImages,
  deleteChatImageFiles,
  getChatImagesDirectory,
  loadChatImageForUpload,
  MAX_CHAT_IMAGE_BYTES,
  prepareAndPersistChatImage,
  stripJpegExifBytes,
} from "../../src/features/analysis/services/aiChatMediaService";
import {
  computeClampedMenuPosition,
  executeGuardedEditSubmission,
  formatMessageForCopy,
  getMessageMenuActions,
  hasFollowingAiReplies,
  prepareConversationForEdit,
  resolveMessageRetryPlan,
  resolveRegenerateFailureMessages,
} from "../../src/features/analysis/model/chatMessageActions";
import { streamConversationAIResponse } from "../../src/infrastructure/ai/aiService";
import {
  clearAllAiChatSessions,
  deleteAiChatSession,
  getAiChatSessions,
  saveAiChatSession,
  type AiChatMessage,
  type AiChatSession,
} from "../../src/features/analysis/services/aiChatService";
import { authService } from "../../src/features/auth/services/authService";

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

/**
 * Builds a minimal syntactically valid JPEG containing:
 * - SOI (FF D8)
 * - APP0 JFIF header (FF E0) — should survive
 * - APP1 EXIF segment (FF E1) containing GPS coordinates & camera tag — MUST be stripped
 * - COM comment segment (FF FE) — MUST be stripped
 * - SOS (FF DA) + scan payload + EOI (FF D9) — should survive
 */
function buildJpegWithLocationExif(): Uint8Array {
  const soi = [0xff, 0xd8];

  // APP0 JFIF segment
  const jfifPayload = [
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
  ];
  const app0Len = jfifPayload.length + 2;
  const app0 = [0xff, 0xe0, (app0Len >> 8) & 0xff, app0Len & 0xff, ...jfifPayload];

  // APP1 EXIF with embedded GPS location string
  const exifText = "Exif\0\0GPSLatitude=30.0444N,GPSLongitude=31.2357E,Device=Pixel9";
  const exifPayload = Array.from(Buffer.from(exifText, "utf8"));
  const app1Len = exifPayload.length + 2;
  const app1 = [0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...exifPayload];

  // COM comment segment
  const comPayload = Array.from(Buffer.from("SecretHomeAddressComment", "utf8"));
  const comLen = comPayload.length + 2;
  const com = [0xff, 0xfe, (comLen >> 8) & 0xff, comLen & 0xff, ...comPayload];

  // SOS + dummy entropy scan + EOI
  const sos = [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x11, 0x22, 0x33, 0x44];
  const eoi = [0xff, 0xd9];

  return new Uint8Array([...soi, ...app0, ...app1, ...com, ...sos, ...eoi]);
}

function fileUriToPath(uri: string): string {
  return uri.replace(/^file:\/\//i, "");
}

export async function runAiChatImagesAndMenuTests(): Promise<void> {
  // ── 1. Long-press menu contents by sender & failure state (zero emojis, English) ──
  const userMsg: AiChatMessage = {
    id: "u1",
    role: "user",
    text: "How much did I spend on **food** this week?",
    imageUri: "file:///tmp/receipt1.jpg",
    createdAt: "2026-12-29T10:00:00.000Z",
  };
  const aiMsg: AiChatMessage = {
    id: "a1",
    role: "assistant",
    text: "### Food Summary\nYou spent **1,250.50 EGP** on *food* (check [details](https://example.com)).",
    createdAt: "2026-12-29T10:00:05.000Z",
  };
  const errorMsg: AiChatMessage = {
    id: "e1",
    role: "assistant",
    text: "No internet connection for AI chat.",
    isError: true,
    retryPrompt: "How much did I spend on food?",
    retryImageUri: "file:///tmp/receipt1.jpg",
    createdAt: "2026-12-29T10:01:00.000Z",
  };

  const ownerActions = getMessageMenuActions(userMsg);
  assert.deepEqual(
    ownerActions.map((a) => a.id),
    ["copy", "edit", "retry"],
    "Owner message menu must offer Copy, Edit, Retry",
  );

  const aiActions = getMessageMenuActions(aiMsg);
  assert.deepEqual(
    aiActions.map((a) => a.id),
    ["copy", "retry"],
    "AI message menu must offer Copy, Retry and NO Edit",
  );

  const errorActions = getMessageMenuActions(errorMsg);
  assert.deepEqual(
    errorActions.map((a) => a.id),
    ["retry", "copy"],
    "Failed message menu must present Retry as primary first action plus Copy",
  );
  assert.equal(errorActions[0].primary, true, "Retry must be primary on error message");

  for (const act of [...ownerActions, ...aiActions, ...errorActions]) {
    assert.ok(!EMOJI_RE.test(act.label), `Menu label "${act.label}" must contain no emojis`);
    assert.ok(!/[\u0600-\u06FF]/.test(act.label), `Menu label "${act.label}" must be English`);
    assert.ok(act.accessibilityLabel.length > 0, "Menu item needs accessibilityLabel");
  }

  // ── 2. Copy format strips markdown while preserving amounts & text ──
  const copiedAi = formatMessageForCopy(aiMsg.text);
  assert.equal(
    copiedAi,
    "Food Summary\nYou spent 1,250.50 EGP on food (check details).",
    "formatMessageForCopy strips markdown markers and keeps exact amounts",
  );
  assert.equal(
    formatMessageForCopy("صرفت **450 جنيه** على `الأكل` النهاردة"),
    "صرفت 450 جنيه على الأكل النهاردة",
  );

  // ── 3. Anchored menu viewport clamping (never overflows top/bottom/sides) ──
  const topEdgePos = computeClampedMenuPosition({
    anchor: { x: 5, y: 10, width: 200, height: 48 },
    menuWidth: 196,
    menuHeight: 156,
    viewportWidth: 360,
    viewportHeight: 740,
    insetTop: 40,
    insetBottom: 24,
    alignRight: false,
  });
  assert.ok(topEdgePos.left >= 12 && topEdgePos.left + 196 <= 348, "Menu stays within horizontal bounds");
  assert.ok(topEdgePos.top >= 52 && topEdgePos.top + 156 <= 704, "Menu stays within vertical bounds at top");

  const bottomEdgePos = computeClampedMenuPosition({
    anchor: { x: 180, y: 690, width: 170, height: 48 },
    menuWidth: 196,
    menuHeight: 156,
    viewportWidth: 360,
    viewportHeight: 740,
    insetTop: 40,
    insetBottom: 24,
    alignRight: true,
  });
  assert.ok(bottomEdgePos.top + 156 <= 704, "Menu flips above bottom bubble instead of overflowing");
  assert.ok(bottomEdgePos.left >= 12 && bottomEdgePos.left + 196 <= 348);

  // ── 4. Edit flow: replace-vs-append detection & history preparation ──
  const u2: AiChatMessage = {
    id: "u2",
    role: "user",
    text: "Second question",
    imageUri: "file:///tmp/receipt2.jpg",
    createdAt: "2026-12-29T10:02:00.000Z",
  };
  const a2: AiChatMessage = {
    id: "a2",
    role: "assistant",
    text: "Second answer",
    createdAt: "2026-12-29T10:02:05.000Z",
  };
  const convo = [userMsg, aiMsg, u2, a2];

  assert.equal(hasFollowingAiReplies(convo, "u1"), true, "u1 has following AI replies");
  assert.equal(hasFollowingAiReplies([userMsg], "u1"), false, "lone user msg has no following AI replies");

  const appendPrep = prepareConversationForEdit(convo, "u1", "append", userMsg.imageUri);
  assert.equal(appendPrep.baseMessages.length, 4, "append mode preserves entire existing conversation");
  assert.equal(appendPrep.removedImageUris.length, 0, "append mode removes zero files");

  const replacePrep = prepareConversationForEdit(convo, "u1", "replace", userMsg.imageUri);
  assert.equal(replacePrep.baseMessages.length, 0, "replace mode truncates from edited message forward");
  assert.deepEqual(
    replacePrep.removedImageUris,
    ["file:///tmp/receipt2.jpg"],
    "replace mode marks dropped messages' images for cleanup while preserving retained image",
  );

  // ── 5. Retry & Regenerate plans (text + image payload preserved) ──
  const ownerRetry = resolveMessageRetryPlan(convo, userMsg);
  assert.ok(ownerRetry);
  assert.equal(ownerRetry.kind, "resend_user_turn");
  assert.equal(ownerRetry.promptText, userMsg.text);
  assert.equal(ownerRetry.userImageUri, userMsg.imageUri, "Owner retry preserves imageUri");

  const aiRegen = resolveMessageRetryPlan(convo, aiMsg);
  assert.ok(aiRegen);
  assert.equal(aiRegen.kind, "regenerate_in_place");
  assert.equal(aiRegen.replaceAssistantMessageId, "a1");
  assert.equal(aiRegen.promptText, userMsg.text);
  assert.equal(aiRegen.userImageUri, userMsg.imageUri, "AI regenerate carries preceding user image");
  assert.equal(aiRegen.historyBeforeTurn.length, 0, "AI regenerate uses history prior to that user turn");

  const errRetry = resolveMessageRetryPlan([userMsg, errorMsg], errorMsg);
  assert.ok(errRetry);
  assert.equal(errRetry.kind, "regenerate_in_place");
  assert.equal(errRetry.replaceAssistantMessageId, "e1");
  assert.equal(errRetry.promptText, "How much did I spend on food?");
  assert.equal(errRetry.userImageUri, "file:///tmp/receipt1.jpg", "Error retry preserves image payload");

  // ── 6. Unsupported model check before upload ──
  const groqTextOnly = checkModelSupportsImages("groq", "llama-3.3-70b-versatile");
  assert.equal(groqTextOnly.supported, false);
  assert.ok(groqTextOnly.reason && /does not support images/i.test(groqTextOnly.reason));

  const openaiOld = checkModelSupportsImages("openai", "gpt-3.5-turbo");
  assert.equal(openaiOld.supported, false);

  const geminiEmbed = checkModelSupportsImages("gemini", "text-embedding-004");
  assert.equal(geminiEmbed.supported, false);

  assert.equal(checkModelSupportsImages("gemini", "auto").supported, true);
  assert.equal(checkModelSupportsImages("gemini", "gemini-3.8-flash").supported, true);
  assert.equal(checkModelSupportsImages("openai", "gpt-4o-mini").supported, true);
  assert.equal(checkModelSupportsImages("groq", "llama-4-scout-17b-16e-instruct").supported, true);

  // ── 7. Compress + EXIF/GPS strip + oversize rejection on real disk temp dir ──
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "financy-chat-img-test-"));
    const prevDocDir = FileSystem.documentDirectory;
    const prevDeleteAsync = FileSystem.deleteAsync;
  try {
    const tmpBaseUri = `${tmpRoot.replace(/\\/g, "/")}/`;
    const jpegWithExif = buildJpegWithLocationExif();
    const rawUtf8 = Buffer.from(jpegWithExif).toString("utf8");
    assert.ok(rawUtf8.includes("GPSLatitude=30.0444N"), "Fixture must contain GPS EXIF before strip");
    assert.ok(rawUtf8.includes("SecretHomeAddressComment"), "Fixture must contain COM before strip");

    const strippedDirect = stripJpegExifBytes(jpegWithExif);
    const strippedUtf8 = Buffer.from(strippedDirect).toString("utf8");
    assert.equal(strippedDirect[0], 0xff);
    assert.equal(strippedDirect[1], 0xd8, "Valid JPEG SOI preserved");
    assert.equal(strippedDirect[strippedDirect.length - 2], 0xff);
    assert.equal(strippedDirect[strippedDirect.length - 1], 0xd9, "Valid JPEG EOI preserved");
    assert.ok(strippedUtf8.includes("JFIF"), "JFIF APP0 header preserved");
    assert.ok(!strippedUtf8.includes("GPSLatitude"), "GPS location EXIF must be completely stripped");
    assert.ok(!strippedUtf8.includes("Exif"), "EXIF APP1 segment must be completely stripped");
    assert.ok(!strippedUtf8.includes("SecretHomeAddressComment"), "COM comment must be stripped");

    const exifBase64 = bytesToBase64(jpegWithExif);
    const persisted = await prepareAndPersistChatImage("file:///source/receipt_gps.jpg", {
      baseDir: tmpBaseUri,
      getFileInfo: async () => ({ exists: true, size: jpegWithExif.length }),
      getImageSize: async () => ({ width: 3000, height: 2000 }),
      manipulateAsync: async (_uri, actions) => {
        assert.ok(
          actions.some((a) => a.resize?.width === 1280),
          "Large landscape photo must be resized to max 1280px",
        );
        return {
          uri: "file:///source/manipulated.jpg",
          width: 1280,
          height: 853,
          // Even if the native encoder copied EXIF, our binary stripper must remove it
          base64: exifBase64,
        };
      },
      ensureDirectory: async (dirUri) => {
        fs.mkdirSync(fileUriToPath(dirUri), { recursive: true });
      },
      writeBase64File: async (fileUri, b64) => {
        fs.writeFileSync(fileUriToPath(fileUri), Buffer.from(base64ToBytes(b64)));
      },
    });

    assert.equal(persisted.width, 1280);
    assert.equal(persisted.height, 853);
    const diskBytes = fs.readFileSync(fileUriToPath(persisted.localUri));
    const diskUtf8 = diskBytes.toString("utf8");
    assert.ok(!diskUtf8.includes("GPSLatitude"), "Persisted JPEG on disk must have zero GPS EXIF");
    assert.ok(!diskUtf8.includes("Exif"), "Persisted JPEG on disk must have zero EXIF header");

    // Oversize compressed image must reject with clear English error (valid JPEG magic bytes)
    const hugeFakeBytes = new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1024);
    hugeFakeBytes[0] = 0xff;
    hugeFakeBytes[1] = 0xd8;
    hugeFakeBytes[2] = 0xff;
    hugeFakeBytes[3] = 0xda;
    hugeFakeBytes[hugeFakeBytes.length - 2] = 0xff;
    hugeFakeBytes[hugeFakeBytes.length - 1] = 0xd9;
    const hugeB64 = bytesToBase64(hugeFakeBytes);
    await assert.rejects(
      () =>
        prepareAndPersistChatImage("file:///source/huge.jpg", {
          baseDir: tmpBaseUri,
          getFileInfo: async () => ({ exists: true, size: hugeFakeBytes.length }),
          getImageSize: async () => ({ width: 2000, height: 2000 }),
          manipulateAsync: async () => ({
            uri: "file:///source/huge_out.jpg",
            width: 1280,
            height: 1280,
            base64: hugeB64,
          }),
          ensureDirectory: async () => {},
          writeBase64File: async () => {},
        }),
      /too large/i,
      "Oversize compressed image must be rejected with clear English error",
    );

    // ── 8. History persistence across restart + conversation delete + sign-out wipe (zero orphans) ──
    FileSystem.documentDirectory = tmpBaseUri;
    FileSystem.deleteAsync = async (uri: string) => {
      const p = fileUriToPath(uri);
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    };

    const imgDirPath = fileUriToPath(getChatImagesDirectory(tmpBaseUri));
    fs.mkdirSync(imgDirPath, { recursive: true });
    const img1Path = path.join(imgDirPath, "session1_receipt.jpg");
    const img2Path = path.join(imgDirPath, "session2_receipt.jpg");
    fs.writeFileSync(img1Path, diskBytes);
    fs.writeFileSync(img2Path, diskBytes);

    const session1: AiChatSession = {
      id: "sess_img_1",
      title: "Receipt 1",
      periodFilter: "This Month",
      language: "en",
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:10.000Z",
      messages: [
        {
          id: "u_s1",
          role: "user",
          text: "Log this receipt",
          imageUri: `file://${img1Path.replace(/\\/g, "/")}`,
          imageWidth: 1280,
          imageHeight: 853,
          createdAt: "2026-12-29T10:00:00.000Z",
        },
        {
          id: "a_s1",
          role: "assistant",
          text: "Prepared 250 EGP at Carrefour.",
          createdAt: "2026-12-29T10:00:05.000Z",
        },
      ],
    };
    const session2: AiChatSession = {
      id: "sess_img_2",
      title: "Receipt 2",
      periodFilter: "This Month",
      language: "en",
      createdAt: "2026-12-29T11:00:00.000Z",
      updatedAt: "2026-12-29T11:00:10.000Z",
      messages: [
        {
          id: "u_s2",
          role: "user",
          text: "Second receipt",
          imageUri: `file://${img2Path.replace(/\\/g, "/")}`,
          createdAt: "2026-12-29T11:00:00.000Z",
        },
      ],
    };

    await AsyncStorage.clear();
    await saveAiChatSession(session1);
    await saveAiChatSession(session2);

    // Simulated restart: reload sessions from AsyncStorage
    const reloaded = await getAiChatSessions();
    const s1Reloaded = reloaded.find((s) => s.id === "sess_img_1");
    assert.ok(s1Reloaded, "Image session must survive restart");
    assert.equal(
      s1Reloaded.messages[0].imageUri,
      `file://${img1Path.replace(/\\/g, "/")}`,
      "Image URI preserved across restart",
    );
    assert.equal(fs.existsSync(img1Path), true, "Persisted image file exists after restart");

    // Delete conversation 1 -> deletes ONLY session 1's image file
    await deleteAiChatSession("sess_img_1");
    assert.equal(fs.existsSync(img1Path), false, "Deleting conversation removes its image file");
    assert.equal(fs.existsSync(img2Path), true, "Other conversation's image file stays intact");

    // Sign-out wipe -> removes ALL remaining chat sessions & image files (zero orphans)
    await authService.wipeUserScopedLocalState();
    const afterWipe = await getAiChatSessions();
    assert.equal(afterWipe.length, 0, "Sign-out wipe clears chat sessions");
    assert.equal(fs.existsSync(img2Path), false, "Sign-out wipe deletes remaining chat image files");
    const leftoverFiles = fs.existsSync(imgDirPath) ? fs.readdirSync(imgDirPath) : [];
    assert.equal(leftoverFiles.length, 0, "Zero orphan image files after sign-out wipe");

    // Explicit clearAllAiChatSessions & clearAllChatImages check
    fs.mkdirSync(imgDirPath, { recursive: true });
    const orphanPath = path.join(imgDirPath, "orphan.jpg");
    fs.writeFileSync(orphanPath, diskBytes);
    await clearAllAiChatSessions();
    assert.equal(fs.existsSync(orphanPath), false, "clearAllAiChatSessions clears entire chat image dir");

    // deleteChatImageFiles helper check
    fs.mkdirSync(imgDirPath, { recursive: true });
    const tempDraft = path.join(imgDirPath, "draft.jpg");
    fs.writeFileSync(tempDraft, diskBytes);
    await deleteChatImageFiles([`file://${tempDraft.replace(/\\/g, "/")}`]);
    assert.equal(fs.existsSync(tempDraft), false);

    // ── Regression Bug 1: streamConversationAIResponse attaches image ONCE as inlineData ──
    {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const geminiGateway: any = require("../../src/infrastructure/ai/geminiGateway");
      const origStreamHosted = geminiGateway.streamWithHostedGemini;
      let capturedContents: any[] = [];
      try {
        geminiGateway.streamWithHostedGemini = async (
          _models: string[],
          contents: any[],
          onChunk: (delta: string) => void,
        ) => {
          capturedContents = contents;
          onChunk("Receipt looks good");
          return { text: "Receipt looks good", model: "gemini-3.8-flash" };
        };
        await streamConversationAIResponse(
          "System prompt",
          [{ role: "user", content: "Check this receipt" }],
          {
            imageInput: { base64: persisted.base64, mimeType: "image/jpeg" },
            onChunk: () => {},
          },
        );
        const lastTurn = capturedContents[capturedContents.length - 1];
        const imageParts = (lastTurn?.parts || []).filter(
          (p: any) => p?.inlineData?.mimeType === "image/jpeg",
        );
        assert.equal(
          imageParts.length,
          1,
          "Bug 1: streaming path must attach image exactly ONCE as inlineData",
        );
      } finally {
        geminiGateway.streamWithHostedGemini = origStreamHosted;
      }
    }

    // ── Regression Bug 2: edit-replace validates vision model BEFORE clearing state or deleting files ──
    {
      fs.mkdirSync(imgDirPath, { recursive: true });
      const droppedImgPath = path.join(imgDirPath, "dropped_later.jpg");
      fs.writeFileSync(droppedImgPath, diskBytes);
      const droppedUri = `file://${droppedImgPath.replace(/\\/g, "/")}`;
      const editConvo: AiChatMessage[] = [
        { id: "eu1", role: "user", text: "First", imageUri: persisted.localUri, createdAt: "2026-12-29T10:00:00.000Z" },
        { id: "ea1", role: "assistant", text: "First reply", createdAt: "2026-12-29T10:00:05.000Z" },
        { id: "eu2", role: "user", text: "Second", imageUri: droppedUri, createdAt: "2026-12-29T10:01:00.000Z" },
      ];
      let cleared = false;
      let sentCalled = false;
      const failValidation = await executeGuardedEditSubmission({
        messages: editConvo,
        targetMessageId: "eu1",
        mode: "replace",
        textToSend: "Edited",
        retainedImageUri: persisted.localUri,
        validateBeforeSend: async () => {
          const check = checkModelSupportsImages("groq", "llama-3.3-70b-versatile");
          return { ok: check.supported, error: check.reason };
        },
        onClearDraft: () => {
          cleared = true;
        },
        onSend: async () => {
          sentCalled = true;
          return true;
        },
        onDeleteFiles: async (imgs) => {
          await deleteChatImageFiles(imgs);
        },
      });
      assert.equal(failValidation.ok, false, "Bug 2: unsupported vision model must fail validation");
      assert.equal(cleared, false, "Bug 2: composer/edit state must NOT be cleared on validation failure");
      assert.equal(sentCalled, false, "Bug 2: send must NOT run on validation failure");
      assert.equal(fs.existsSync(droppedImgPath), true, "Bug 2: files must NOT be deleted on validation failure");

      // Send failure must also not delete dropped files
      const failSend = await executeGuardedEditSubmission({
        messages: editConvo,
        targetMessageId: "eu1",
        mode: "replace",
        textToSend: "Edited",
        retainedImageUri: persisted.localUri,
        validateBeforeSend: async () => ({ ok: true }),
        onClearDraft: () => {},
        onSend: async () => false,
        onDeleteFiles: async (imgs) => {
          await deleteChatImageFiles(imgs);
        },
      });
      assert.equal(failSend.ok, false);
      assert.equal(fs.existsSync(droppedImgPath), true, "Bug 2: files must NOT be deleted when send fails");
    }

    // ── Regression Bug 3: regenerate keeps original AI reply intact when regeneration fails ──
    {
      const origAi: AiChatMessage = {
        id: "ai_keep",
        role: "assistant",
        text: "Your original helpful financial answer.",
        createdAt: "2026-12-29T10:00:05.000Z",
      };
      const regenErr: AiChatMessage = {
        id: "ai_keep",
        role: "assistant",
        text: "No internet connection for AI chat.",
        isError: true,
        createdAt: "2026-12-29T10:01:00.000Z",
      };
      const outcome = resolveRegenerateFailureMessages(
        [userMsg, { ...origAi, text: "Partial streamed..." }],
        "ai_keep",
        origAi,
        regenErr,
      );
      assert.equal(outcome.preservedOriginal, true, "Bug 3: original non-error AI reply must survive failure");
      assert.equal(outcome.messages[1].text, origAi.text);
      assert.equal(outcome.messages[1].isError, undefined);
    }

    // ── Regression Bug 4: EXIF strip rejects non-JPEG & never falls back to original sourceUri with GPS ──
    {
      const fakePngWithGps = new Uint8Array(Buffer.from("\x89PNG\r\n\x1a\nGPSLatitude=30.0444N", "binary"));
      assert.throws(
        () => stripJpegExifBytes(fakePngWithGps),
        /invalid JPEG/i,
        "Bug 4: stripJpegExifBytes must reject non-JPEG bytes instead of returning them untouched",
      );

      let readSourceCalled = false;
      await assert.rejects(
        () =>
          prepareAndPersistChatImage("file:///source/original_with_gps.jpg", {
            baseDir: tmpBaseUri,
            getFileInfo: async () => ({ exists: true, size: 1024 }),
            getImageSize: async () => ({ width: 800, height: 600 }),
            manipulateAsync: async () => ({
              uri: "file:///source/original_with_gps.jpg",
              width: 800,
              height: 600,
              base64: "",
            }),
            readBase64File: async () => {
              readSourceCalled = true;
              return exifBase64;
            },
          }),
        /metadata removal/i,
        "Bug 4: must error out instead of falling back to reading original sourceUri",
      );
      assert.equal(readSourceCalled, false, "Bug 4: original sourceUri must never be read when manipulation fails");

      await assert.rejects(
        () =>
          loadChatImageForUpload("file:///corrupt.bin", {
            readBase64File: async () => bytesToBase64(fakePngWithGps),
          }),
        /invalid JPEG/i,
        "Bug 4: loadChatImageForUpload must assert JPEG magic bytes before upload",
      );
    }

    // ── Regression Bug 5: user retry historyBeforeTurn (no dup), image-only retry strips placeholder, session switch clears draft ──
    {
      // 5a. Owner retry passes history strictly BEFORE the retried turn (question sent once, not twice)
      const u2Retry = resolveMessageRetryPlan(convo, u2);
      assert.ok(u2Retry);
      assert.deepEqual(
        u2Retry.historyBeforeTurn.map((m) => m.id),
        ["u1", "a1"],
        "Bug 5: owner retry historyBeforeTurn must exclude the retried message itself",
      );

      // 5b. Image-only retry must NOT send literal text "Photo attachment"
      const imgOnlyUser: AiChatMessage = {
        id: "u_img_only",
        role: "user",
        text: "Photo attachment",
        imageUri: persisted.localUri,
        createdAt: "2026-12-29T10:05:00.000Z",
      };
      const imgOnlyAi: AiChatMessage = {
        id: "a_img_only",
        role: "assistant",
        text: "Parsed receipt",
        createdAt: "2026-12-29T10:05:05.000Z",
      };
      const imgOnlyErr: AiChatMessage = {
        id: "e_img_only",
        role: "assistant",
        text: "Network error",
        isError: true,
        retryPrompt: "Photo attachment",
        retryImageUri: persisted.localUri,
        createdAt: "2026-12-29T10:05:10.000Z",
      };
      const ownerImgRetry = resolveMessageRetryPlan([imgOnlyUser, imgOnlyAi], imgOnlyUser);
      assert.equal(ownerImgRetry?.promptText, "", "Bug 5: owner image-only retry must not send literal 'Photo attachment'");
      assert.equal(ownerImgRetry?.userImageUri, persisted.localUri);
      const aiImgRetry = resolveMessageRetryPlan([imgOnlyUser, imgOnlyAi], imgOnlyAi);
      assert.equal(aiImgRetry?.promptText, "", "Bug 5: AI regenerate on image-only turn must not send 'Photo attachment'");
      const errImgRetry = resolveMessageRetryPlan([imgOnlyUser, imgOnlyErr], imgOnlyErr);
      assert.equal(errImgRetry?.promptText, "", "Bug 5: error retry on image-only turn must not send 'Photo attachment'");

      // 5c. Session switch clears edit/attachment state in useAiChatScreen
      const hookSrc = fs.readFileSync(
        path.resolve(__dirname, "../../src/features/analysis/hooks/useAiChatScreen.ts"),
        "utf8",
      );
      for (const fnName of ["handleNewChat", "handleSelectSession", "handleDeleteSession", "handleClearAllSessions"]) {
        const fnStart = hookSrc.indexOf(`const ${fnName} =`);
        assert.ok(fnStart >= 0, `${fnName} must exist`);
        const slice = hookSrc.slice(fnStart, fnStart + 500);
        assert.ok(slice.includes("clearComposerDraftState()"), `Bug 5: ${fnName} must clear attachment/edit draft state`);
      }
    }

    await clearAllChatImages(tmpBaseUri);
  } finally {
    FileSystem.documentDirectory = prevDocDir;
    FileSystem.deleteAsync = prevDeleteAsync;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log("aiChatImagesAndMenu tests passed");
}

if (require.main === module) {
  runAiChatImagesAndMenuTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

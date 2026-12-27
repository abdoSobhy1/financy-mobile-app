import { Budget, Category, ParsedTransaction, WalletAccount } from "../../../shared/types";
import { parseAtmTransferSms, parseSmsTransaction } from "../../sms/services/smsParser";
import { parseVoiceInput } from "../../voice/services/voiceParser";
import { scanReceiptFile } from "../../receipts/services/ocrService";

export interface SharePayload {
  kind: "text" | "image";
  text?: string;
  uri?: string;
}

export interface ShareIntakeResult {
  status: "auto_save_ready" | "needs_review" | "invalid";
  transactions: ParsedTransaction[];
  reason?: string;
  source: "share_text" | "share_image";
}

const MAX_SHARED_TEXT_LENGTH = 4000;
const HIGH_CONFIDENCE_AUTO_SAVE_THRESHOLD = 0.9;

/**
 * Parses text shared into Financy (bank/InstaPay notification text, SMS copy, or cash phrase).
 * Handles malformed, empty, or oversized shares gracefully without throwing.
 */
export function parseSharedText(
  rawText: unknown,
  options?: {
    categories?: { id: string; name: string; type?: string }[];
    budgets?: Record<string, Budget> | Budget[] | null;
    wallets?: WalletAccount[];
  },
): ShareIntakeResult {
  if (typeof rawText !== "string") {
    return { status: "invalid", transactions: [], reason: "empty_or_non_string", source: "share_text" };
  }
  const trimmed = rawText.trim().slice(0, MAX_SHARED_TEXT_LENGTH);
  if (trimmed.length < 2) {
    return { status: "invalid", transactions: [], reason: "too_short", source: "share_text" };
  }

  const categories = options?.categories || [];
  const budgets = options?.budgets || null;
  const wallets = (options?.wallets || []).filter((w) => w && !w.deleted && !w.archived && !w.isSecret);

  // 1. Try ATM transfer SMS first
  const atm = parseAtmTransferSms("SHARED", trimmed, wallets);
  if (atm && atm.amount && atm.amount > 0) {
    return {
      status: atm.confidence >= HIGH_CONFIDENCE_AUTO_SAVE_THRESHOLD ? "auto_save_ready" : "needs_review",
      transactions: [atm],
      source: "share_text",
    };
  }

  // 2. Try bank / InstaPay SMS parser
  const smsTx = parseSmsTransaction(trimmed, categories, budgets);
  if (smsTx && smsTx.amount && smsTx.amount > 0) {
    const hasCategory = Boolean(smsTx.categoryId);
    const highConf = smsTx.confidence >= HIGH_CONFIDENCE_AUTO_SAVE_THRESHOLD && hasCategory;
    return {
      status: highConf ? "auto_save_ready" : "needs_review",
      transactions: [smsTx],
      source: "share_text",
    };
  }

  // 3. Fall back to Arabic/English cash phrase parser
  const voiceTxs = parseVoiceInput(trimmed, categories, undefined, budgets ? (Array.isArray(budgets) ? budgets : Object.values(budgets)) : undefined);
  const validVoice = voiceTxs.filter((tx) => typeof tx.amount === "number" && tx.amount > 0);
  if (validVoice.length > 0) {
    const allHighConf = validVoice.every(
      (tx) => tx.confidence >= HIGH_CONFIDENCE_AUTO_SAVE_THRESHOLD && Boolean(tx.categoryId),
    );
    return {
      status: allHighConf ? "auto_save_ready" : "needs_review",
      transactions: validVoice,
      source: "share_text",
    };
  }

  return {
    status: "invalid",
    transactions: [],
    reason: "no_financial_amount_detected",
    source: "share_text",
  };
}

/**
 * Processes an image shared into Financy (InstaPay screenshot or paper receipt) via OCR.
 */
export async function processSharedImage(
  imageUri: unknown,
  options?: {
    categories?: Category[];
    budgets?: Record<string, Budget> | Budget[] | null;
  },
): Promise<ShareIntakeResult> {
  if (typeof imageUri !== "string" || !imageUri.trim()) {
    return { status: "invalid", transactions: [], reason: "missing_image_uri", source: "share_image" };
  }

  try {
    const categoriesMap: Record<string, Category> = {};
    for (const c of options?.categories || []) {
      if (c && c.id) categoriesMap[c.id] = c;
    }
    const ocr = await scanReceiptFile(
      {
        uri: imageUri.trim(),
        name: "shared_receipt.jpg",
        mimeType: "image/jpeg",
      },
      categoriesMap,
    );
    const parsedItems: ParsedTransaction[] =
      Array.isArray(ocr.items) && ocr.items.length > 1
        ? ocr.items
            .filter((item) => typeof item.price === "number" && item.price > 0)
            .map((item) => ({
              amount: item.price,
              type: ocr.type || "expense",
              description: item.name || ocr.description || "Receipt",
              date: ocr.date || new Date(),
              categoryId: item.categoryId || ocr.categoryId,
              note: ocr.note,
              confidence: ocr.confidence,
              rawText: ocr.rawText,
              parsedByAI: ocr.parsedByAI,
            }))
        : typeof ocr.amount === "number" && ocr.amount > 0
          ? [
              {
                amount: ocr.amount,
                type: ocr.type || "expense",
                description: ocr.description || (ocr.isInstaPay ? "InstaPay" : "Receipt"),
                date: ocr.date || new Date(),
                categoryId: ocr.categoryId,
                note: ocr.note,
                confidence: ocr.confidence,
                rawText: ocr.rawText,
                parsedByAI: ocr.parsedByAI,
              },
            ]
          : [];

    const validItems = parsedItems.filter(
      (tx: ParsedTransaction) => typeof tx.amount === "number" && tx.amount > 0,
    );
    if (validItems.length === 0) {
      return {
        status: "invalid",
        transactions: [],
        reason: "ocr_no_amount",
        source: "share_image",
      };
    }

    const allHigh =
      validItems.length === 1 &&
      validItems[0].confidence >= HIGH_CONFIDENCE_AUTO_SAVE_THRESHOLD &&
      Boolean(validItems[0].categoryId);

    return {
      status: allHigh ? "auto_save_ready" : "needs_review",
      transactions: validItems,
      source: "share_image",
    };
  } catch (err) {
    console.warn("[ShareIntake] Shared image OCR failed gracefully:", err);
    return {
      status: "invalid",
      transactions: [],
      reason: "ocr_failed",
      source: "share_image",
    };
  } finally {
    try {
      const FileSystem = require("expo-file-system");
      if (imageUri.trim().startsWith("file://") && imageUri.includes("shared_receipt_")) {
        await FileSystem.deleteAsync(imageUri.trim(), { idempotent: true });
      }
    } catch {
      // Non-fatal temp cleanup
    }
  }
}

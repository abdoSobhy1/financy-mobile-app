import { Image } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import type { AIProvider } from "../../../infrastructure/ai/aiConfigService";
import type { PreparedImage } from "../../../infrastructure/ai/aiService";

export const CHAT_IMAGES_DIR_NAME = "financy_chat_images";
export const MAX_CHAT_IMAGE_DIMENSION = 1280;
export const CHAT_IMAGE_JPEG_QUALITY = 0.78;
/** Maximum number of images that can be attached to a single AI chat message. */
export const MAX_CHAT_IMAGES_PER_MESSAGE = 4;
/** Maximum allowed compressed image size (2 MB) before uploading to an AI provider. */
export const MAX_CHAT_IMAGE_BYTES = 2 * 1024 * 1024;
/** Reject absurd raw files early before decoding (20 MB). */
export const MAX_RAW_CHAT_IMAGE_BYTES = 20 * 1024 * 1024;

export interface PersistedChatImage {
  localUri: string;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  sizeBytes: number;
  base64: string;
}

export interface VisionSupportResult {
  supported: boolean;
  reason?: string;
}

export function getChatImagesDirectory(
  baseDir: string | null | undefined = FileSystem.documentDirectory,
): string {
  const root = (baseDir || "file:///").replace(/\/?$/, "/");
  return `${root}${CHAT_IMAGES_DIR_NAME}/`;
}

/**
 * Pure base64 <-> Uint8Array helpers that work identically in Hermes/React Native
 * and Node.js without extra polyfills.
 */
const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const len = clean.length;
  if (len === 0) return new Uint8Array(0);
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outLen = Math.max(0, Math.floor((len * 3) / 4) - pad);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const a = BASE64_CHARS.indexOf(clean[i]);
    const b = BASE64_CHARS.indexOf(clean[i + 1]);
    const c = clean[i + 2] === "=" ? 0 : BASE64_CHARS.indexOf(clean[i + 2]);
    const d = clean[i + 3] === "=" ? 0 : BASE64_CHARS.indexOf(clean[i + 3]);
    if (a < 0 || b < 0 || c < 0 || d < 0) continue;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >> 18) & 0x3f];
    out += BASE64_CHARS[(triple >> 12) & 0x3f];
    out += has1 ? BASE64_CHARS[(triple >> 6) & 0x3f] : "=";
    out += has2 ? BASE64_CHARS[triple & 0x3f] : "=";
  }
  return out;
}

export function isValidJpegMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

/**
 * Strips all JPEG EXIF / XMP / ICC / COM metadata segments (APP1..APP15, COM)
 * from raw JPEG bytes while keeping SOI, JFIF (APP0), quantization/Huffman tables,
 * SOF, and SOS entropy-coded scan data untouched.
 *
 * Strictly asserts valid JPEG magic bytes (FF D8 FF) and refuses non-JPEG or
 * corrupted input so unstripped original photos can never be uploaded.
 */
export function stripJpegExifBytes(input: Uint8Array): Uint8Array {
  if (!isValidJpegMagic(input)) {
    throw new Error(
      "Image processing failed: invalid JPEG data. Photo was not uploaded.",
    );
  }

  const chunks: Uint8Array[] = [input.subarray(0, 2)]; // SOI (FF D8)
  let offset = 2;

  while (offset + 1 < input.length) {
    if (input[offset] !== 0xff) {
      // Unexpected stream bytes: append remainder safely
      chunks.push(input.subarray(offset));
      break;
    }
    // Skip fill 0xFF bytes
    while (offset < input.length && input[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= input.length) break;
    const marker = input[offset];
    offset += 1;

    // EOI (FF D9) or standalone markers (RST0..RST7, TEM)
    if (marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(new Uint8Array([0xff, marker]));
      if (marker === 0xd9) break;
      continue;
    }

    // SOS (FF DA): header + entropy-coded image data until EOI
    if (marker === 0xda) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(input.subarray(offset));
      break;
    }

    if (offset + 1 >= input.length) break;
    const segLen = (input[offset] << 8) | input[offset + 1];
    if (segLen < 2 || offset + segLen > input.length) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(input.subarray(offset));
      break;
    }

    // Strip APP1 (EXIF/XMP/GPS), APP2..APP15, and COM (0xFE) comments
    const shouldStrip =
      (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;

    if (!shouldStrip) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(input.subarray(offset, offset + segLen));
    }

    offset += segLen;
  }

  let total = 0;
  for (const c of chunks) total += c.length;
  const output = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    output.set(c, pos);
    pos += c.length;
  }
  if (!isValidJpegMagic(output)) {
    throw new Error(
      "Image processing failed: output is not a valid JPEG. Photo was not uploaded.",
    );
  }
  return output;
}

export function stripJpegExifFromBase64(base64: string): {
  base64: string;
  sizeBytes: number;
} {
  const rawBytes = base64ToBytes(base64);
  const cleaned = stripJpegExifBytes(rawBytes);
  return {
    base64: bytesToBase64(cleaned),
    sizeBytes: cleaned.length,
  };
}

/**
 * Checks BEFORE sending whether the currently configured provider & model
 * supports image inputs, so the user gets a clear English message upfront
 * instead of wasting a failing API request.
 */
export function checkModelSupportsImages(
  provider: AIProvider | string,
  modelId: string | null | undefined,
): VisionSupportResult {
  const p = (provider || "gemini").toLowerCase().trim();
  const m = (modelId || "auto").toLowerCase().trim();

  if (p === "gemini") {
    if (!m || m === "auto") return { supported: true };
    const unsupportedGemini =
      m.startsWith("text-") ||
      m.includes("embedding") ||
      m.startsWith("gemma-2") ||
      m.startsWith("gemma-1");
    if (unsupportedGemini) {
      return {
        supported: false,
        reason: `The selected model (${modelId}) does not support images. Switch to Auto or a Gemini vision model before sending photos.`,
      };
    }
    return { supported: true };
  }

  if (p === "openai") {
    const supportsVision =
      m.includes("gpt-4o") ||
      m.includes("gpt-4.1") ||
      m.includes("gpt-4-turbo") ||
      m.includes("gpt-4-vision") ||
      m.startsWith("o1") ||
      m.startsWith("o3") ||
      m.startsWith("o4") ||
      m.startsWith("gpt-5");
    if (!supportsVision) {
      return {
        supported: false,
        reason: `The selected OpenAI model (${modelId || "default"}) does not support images. Switch to gpt-4o-mini or Gemini in Settings to send photos.`,
      };
    }
    return { supported: true };
  }

  if (p === "groq") {
    const supportsVision =
      m.includes("vision") ||
      m.includes("llama-4") ||
      m.includes("maverick") ||
      m.includes("scout");
    if (!supportsVision) {
      return {
        supported: false,
        reason: `The selected Groq model (${modelId || "llama-3.3-70b-versatile"}) does not support images. Switch to Gemini or a vision model in Settings to send photos.`,
      };
    }
    return { supported: true };
  }

  return {
    supported: false,
    reason: `The configured AI provider (${provider}) does not support image attachments.`,
  };
}

export interface PrepareChatImageDeps {
  manipulateAsync?: (
    uri: string,
    actions: Array<{ resize: { width?: number; height?: number } }>,
    saveOptions: { compress?: number; format?: any; base64?: boolean },
  ) => Promise<{ uri: string; width: number; height: number; base64?: string }>;
  getImageSize?: (uri: string) => Promise<{ width: number; height: number }>;
  getFileInfo?: (uri: string) => Promise<{ exists: boolean; size?: number }>;
  ensureDirectory?: (dirUri: string) => Promise<void>;
  writeBase64File?: (fileUri: string, base64: string) => Promise<void>;
  readBase64File?: (fileUri: string) => Promise<string>;
  baseDir?: string;
  maxBytes?: number;
}

async function defaultGetImageSize(
  uri: string,
): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    try {
      Image.getSize(
        uri,
        (w, h) => resolve({ width: w, height: h }),
        () => resolve({ width: 0, height: 0 }),
      );
    } catch {
      resolve({ width: 0, height: 0 });
    }
  });
}

/**
 * Resizes & compresses a selected chat photo, strips all EXIF/GPS metadata,
 * enforces the upload size limit, and saves a clean local JPEG inside
 * `${documentDirectory}/financy_chat_images/` so history renders offline
 * and across restarts.
 */
export async function prepareAndPersistChatImage(
  sourceUri: string,
  deps: PrepareChatImageDeps = {},
): Promise<PersistedChatImage> {
  if (!sourceUri || !sourceUri.trim()) {
    throw new Error("No image selected. Please choose a photo and try again.");
  }

  const maxBytes = deps.maxBytes ?? MAX_CHAT_IMAGE_BYTES;

  // Reject huge raw inputs before decoding
  const getFileInfo =
    deps.getFileInfo ??
    (async (uri: string) => {
      if (typeof FileSystem.getInfoAsync !== "function") {
        return { exists: true };
      }
      const info: any = await FileSystem.getInfoAsync(uri).catch(() => ({
        exists: true,
      }));
      return {
        exists: Boolean(info?.exists ?? true),
        size: typeof info?.size === "number" ? info.size : undefined,
      };
    });

  const rawInfo = await getFileInfo(sourceUri);
  if (rawInfo.exists === false) {
    throw new Error("The selected image could not be found on this device.");
  }
  if (typeof rawInfo.size === "number" && rawInfo.size > MAX_RAW_CHAT_IMAGE_BYTES) {
    throw new Error(
      "This image is too large to process (max 20 MB original). Choose a smaller photo and try again.",
    );
  }

  const dims = await (deps.getImageSize ?? defaultGetImageSize)(sourceUri);
  const actions: Array<{ resize: { width?: number; height?: number } }> = [];
  if (dims.width > 0 && dims.height > 0) {
    if (dims.width >= dims.height && dims.width > MAX_CHAT_IMAGE_DIMENSION) {
      actions.push({ resize: { width: MAX_CHAT_IMAGE_DIMENSION } });
    } else if (dims.height > dims.width && dims.height > MAX_CHAT_IMAGE_DIMENSION) {
      actions.push({ resize: { height: MAX_CHAT_IMAGE_DIMENSION } });
    }
  } else {
    actions.push({ resize: { width: MAX_CHAT_IMAGE_DIMENSION } });
  }

  let runManipulate: NonNullable<PrepareChatImageDeps["manipulateAsync"]>;
  let jpegFormat: any = "jpeg";
  if (deps.manipulateAsync) {
    runManipulate = deps.manipulateAsync;
  } else {
    const mod = await import("expo-image-manipulator");
    runManipulate = mod.manipulateAsync;
    jpegFormat = mod.SaveFormat.JPEG;
  }

  const manipulated = await runManipulate(sourceUri, actions, {
    compress: CHAT_IMAGE_JPEG_QUALITY,
    format: jpegFormat,
    base64: true,
  });

  let rawBase64 = manipulated.base64 || "";
  if (!rawBase64) {
    // Never fall back to reading sourceUri (the original unmanipulated photo with GPS EXIF)
    if (!manipulated.uri || manipulated.uri === sourceUri) {
      throw new Error(
        "Image processing failed before metadata removal. Photo was not uploaded.",
      );
    }
    const readB64 =
      deps.readBase64File ??
      ((uri: string) =>
        FileSystem.readAsStringAsync(uri, {
          encoding: FileSystem.EncodingType.Base64,
        }));
    rawBase64 = await readB64(manipulated.uri);
  }

  if (!rawBase64) {
    throw new Error("Could not read the processed image. Please try another photo.");
  }

  // Strip any EXIF / GPS / XMP segments at the binary level (asserts JPEG magic bytes)
  let cleaned = stripJpegExifFromBase64(rawBase64);

  // If still slightly above limit, retry once with tighter compression
  if (cleaned.sizeBytes > maxBytes) {
    const tighter = await runManipulate(
      manipulated.uri || sourceUri,
      [{ resize: { width: 960 } }],
      { compress: 0.6, format: jpegFormat, base64: true },
    );
    const tighterB64 = tighter.base64 || "";
    if (!tighterB64) {
      throw new Error(
        "Image compression failed. Photo was not uploaded.",
      );
    }
    cleaned = stripJpegExifFromBase64(tighterB64);
  }

  if (cleaned.sizeBytes > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(0);
    throw new Error(
      `Image is too large (max ${mb} MB after compression). Choose a smaller photo and try again.`,
    );
  }

  const dirUri = getChatImagesDirectory(deps.baseDir);
  const ensureDir =
    deps.ensureDirectory ??
    (async (dir: string) => {
      if (typeof FileSystem.makeDirectoryAsync === "function") {
        await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(
          () => {},
        );
      }
    });
  await ensureDir(dirUri);

  const fileName = `chat_img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
  const localUri = `${dirUri}${fileName}`;

  const writeB64 =
    deps.writeBase64File ??
    ((uri: string, b64: string) =>
      FileSystem.writeAsStringAsync(uri, b64, {
        encoding: FileSystem.EncodingType.Base64,
      }));
  await writeB64(localUri, cleaned.base64);

  return {
    localUri,
    mimeType: "image/jpeg",
    width: manipulated.width || dims.width || 0,
    height: manipulated.height || dims.height || 0,
    sizeBytes: cleaned.sizeBytes,
    base64: cleaned.base64,
  };
}

/**
 * Loads a previously persisted local chat image for upload (e.g., on Retry or Edit),
 * defensively stripping EXIF and verifying size before returning PreparedImage.
 */
export async function loadChatImageForUpload(
  localUri: string,
  deps: {
    readBase64File?: (uri: string) => Promise<string>;
    maxBytes?: number;
  } = {},
): Promise<PreparedImage> {
  const maxBytes = deps.maxBytes ?? MAX_CHAT_IMAGE_BYTES;
  const readB64 =
    deps.readBase64File ??
    ((uri: string) =>
      FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      }));

  const rawBase64 = await readB64(localUri);
  if (!rawBase64) {
    throw new Error("The attached image is no longer available on this device.");
  }

  const cleaned = stripJpegExifFromBase64(rawBase64);
  if (cleaned.sizeBytes > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(0);
    throw new Error(
      `Image is too large (max ${mb} MB after compression). Choose a smaller photo and try again.`,
    );
  }

  return {
    base64: cleaned.base64,
    mimeType: "image/jpeg",
  };
}

export function dedupeImageUris(
  uris: Array<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of uris) {
    const uri = typeof raw === "string" ? raw.trim() : "";
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    out.push(uri);
  }
  return out;
}

/**
 * Prepares & persists up to `maxCount` unique chat images, stripping EXIF/GPS
 * metadata from every single photo and ensuring each source URI is processed once.
 */
export async function prepareAndPersistChatImages(
  sourceUris: string[],
  deps: PrepareChatImageDeps & { maxCount?: number } = {},
): Promise<PersistedChatImage[]> {
  const maxCount = Math.max(1, deps.maxCount ?? MAX_CHAT_IMAGES_PER_MESSAGE);
  const uniqueUris = dedupeImageUris(sourceUris).slice(0, maxCount);
  const results: PersistedChatImage[] = [];
  for (const uri of uniqueUris) {
    results.push(await prepareAndPersistChatImage(uri, deps));
  }
  return results;
}

/**
 * Loads multiple previously persisted local chat images for upload (e.g., on
 * Send, Retry, or Edit), deduplicating URIs so every photo is attached once.
 */
export async function loadChatImagesForUpload(
  localUris: string[],
  deps: {
    readBase64File?: (uri: string) => Promise<string>;
    maxBytes?: number;
    maxCount?: number;
  } = {},
): Promise<PreparedImage[]> {
  const maxCount = Math.max(1, deps.maxCount ?? MAX_CHAT_IMAGES_PER_MESSAGE);
  const uniqueUris = dedupeImageUris(localUris).slice(0, maxCount);
  const results: PreparedImage[] = [];
  for (const uri of uniqueUris) {
    results.push(await loadChatImageForUpload(uri, deps));
  }
  return results;
}

/**
 * Resolves a mixed list of draft images (newly picked images with base64 in
 * memory + existing edited message images whose base64 may be empty until
 * read from disk). Throws honestly if any image cannot be loaded so old
 * images are never silently dropped while claiming all were sent.
 */
export async function resolveChatImagesForUpload(
  images: Array<{ localUri: string; base64?: string; mimeType?: string }>,
  deps: {
    readBase64File?: (uri: string) => Promise<string>;
    maxBytes?: number;
    maxCount?: number;
  } = {},
): Promise<PreparedImage[]> {
  const maxCount = Math.max(1, deps.maxCount ?? MAX_CHAT_IMAGES_PER_MESSAGE);
  const seen = new Set<string>();
  const uniqueImages: Array<{ localUri: string; base64?: string; mimeType?: string }> = [];
  for (const img of images) {
    const uri = typeof img?.localUri === "string" ? img.localUri.trim() : "";
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    uniqueImages.push({ ...img, localUri: uri });
    if (uniqueImages.length >= maxCount) break;
  }

  const resolved: PreparedImage[] = [];
  for (const img of uniqueImages) {
    if (typeof img.base64 === "string" && img.base64.trim().length > 0) {
      resolved.push({
        base64: img.base64,
        mimeType: img.mimeType || "image/jpeg",
      });
    } else {
      resolved.push(await loadChatImageForUpload(img.localUri, deps));
    }
  }
  return resolved;
}

export async function deleteChatImageFiles(
  uris: Iterable<string>,
  deleteFn: (uri: string) => Promise<void> = async (uri) => {
    if (typeof FileSystem.deleteAsync === "function") {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    }
  },
): Promise<void> {
  const unique = Array.from(
    new Set(
      Array.from(uris)
        .map((u) => (typeof u === "string" ? u.trim() : ""))
        .filter(Boolean),
    ),
  );
  if (unique.length === 0) return;
  await Promise.all(unique.map((uri) => deleteFn(uri).catch(() => {})));
}

/**
 * Deletes the entire local chat images directory (used by Clear All Chats,
 * Clear All Data, and Sign-Out / Account Switch wipe so zero orphan files survive).
 */
export async function clearAllChatImages(
  baseDir: string | null | undefined = FileSystem.documentDirectory,
  deleteDirFn?: (dirUri: string) => Promise<void>,
): Promise<void> {
  const dirUri = getChatImagesDirectory(baseDir);
  if (deleteDirFn) {
    await deleteDirFn(dirUri).catch(() => {});
    return;
  }
  if (typeof FileSystem.deleteAsync === "function") {
    await FileSystem.deleteAsync(dirUri, { idempotent: true }).catch(() => {});
  }
}

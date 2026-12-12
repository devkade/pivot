import { createHash } from "node:crypto";
import type { ImageLimits } from "@earendil-works/pi-durable/tools";

// Images a person sends. A Source (the host's own routes, a messenger) prepares them at its boundary: decoded, turned
// upright, scaled with Durable's `fitImage` and its processor, and re-encoded into a format every provider takes inline.
// What crosses into the core is the prepared base64, and the core keys it by its own hash and stores it as it is, so the
// limits below are the deployment's decisions rather than a model's: `preparationLimits` never goes above them, and one
// image is prepared once and reads the same whatever model is configured later.

/** The formats every provider takes inline. A BMP is not one: it is converted before it gets here. */
export const INLINE_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export type ImageMimeType = (typeof INLINE_IMAGE_MIME_TYPES)[number];

/** The long edge a prepared image may keep, Anthropic's recommendation: beyond it tokens grow and nothing improves. */
export const IMAGE_MAX_EDGE = 1568;

/** The most base64 one prepared image may take (2 MiB). Well below the 4.5 MiB a model would allow, because storage,
 * the queue while Main is busy, and every later request all pay for it. */
export const IMAGE_MAX_BASE64_BYTES = 2 * 1024 * 1024;

/** The most images one message may carry. */
export const IMAGES_PER_MESSAGE_MAX = 4;

/** The most bytes one upload may carry before it is prepared (8 MiB); anything larger is refused, never cut. */
export const IMAGE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

/** The most decoded pixels one upload may allocate (50 MP), checked before the decoder sees it. */
export const IMAGE_UPLOAD_MAX_PIXELS = 50_000_000;

/** The most bytes a request carrying images may take (12 MiB): base64 is 4/3 of the bytes, with room for the text. */
export const IMAGE_REQUEST_MAX_BYTES = 12 * 1024 * 1024;

/** One image as the core keeps it: the key of the bytes, and what a reader needs to name them. */
export interface ImageRef {
  /** sha256 of the prepared bytes in base64url: the attachment document's key and a cache key for the console. */
  readonly ref: string;
  readonly mimeType: string;
  /** The base64 length of the bytes, so a reader can size a placeholder before fetching them. Not the file's size. */
  readonly base64Length: number;
  /** Pixels, read from the image's own header by `imageDimensions`, never taken from the sender's word. */
  readonly width: number;
  readonly height: number;
}

/**
 * One image a message carries, in either of its two states. A Source hands `receive` the prepared bytes and the type its
 * processor produced; a Trigger rebuilt from its record (the one an extension sees again, through `openThread` or a
 * Ticket's pointsAt) keeps the ref metadata alone, because the bytes are the attachment family's.
 */
export type TriggerImage = { readonly data: string; readonly mimeType: string; readonly ref?: string } | ImageRef;

const matchesAt = (bytes: Uint8Array, offset: number, signature: readonly number[]): boolean =>
  signature.every((byte, index) => bytes[offset + index] === byte);

const ascii = (text: string): number[] => [...text].map((character) => character.charCodeAt(0));
const asciiAt = (bytes: Uint8Array, offset: number, text: string): boolean => matchesAt(bytes, offset, ascii(text));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = ascii("RIFF");

const uint16Be = (bytes: Uint8Array, offset: number): number => ((bytes[offset] ?? 0) << 8) + (bytes[offset + 1] ?? 0);
const uint16Le = (bytes: Uint8Array, offset: number): number => (bytes[offset] ?? 0) + ((bytes[offset + 1] ?? 0) << 8);
const uint32Be = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] ?? 0) * 0x1000000 + ((bytes[offset + 1] ?? 0) << 16) + ((bytes[offset + 2] ?? 0) << 8) + (bytes[offset + 3] ?? 0);
const uint32Le = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] ?? 0) + ((bytes[offset + 1] ?? 0) << 8) + ((bytes[offset + 2] ?? 0) << 16) + (bytes[offset + 3] ?? 0) * 0x1000000;

// A PNG is one only with its IHDR chunk where the format puts it (length 13, then "IHDR"); a signature over anything
// else is a file no provider takes.
const isPng = (bytes: Uint8Array): boolean => bytes.length >= 16 && uint32Be(bytes, PNG_SIGNATURE.length) === 13 && asciiAt(bytes, 12, "IHDR");

// Animated PNGs are refused: providers take a still frame, and Durable refuses them too.
function isAnimatedPng(bytes: Uint8Array): boolean {
  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= bytes.length) {
    if (asciiAt(bytes, offset + 4, "acTL")) return true;
    if (asciiAt(bytes, offset + 4, "IDAT")) return false;
    const next = offset + 8 + uint32Be(bytes, offset) + 4;
    if (next <= offset || next > bytes.length) return false;
    offset = next;
  }
  return false;
}

/**
 * The type the bytes are, read from them and never from the name a sender gave, because a provider rejects a declared
 * type that disagrees. `undefined`: not a format a model takes inline, an SVG among them.
 *
 * These are Durable's own rules (`detectSupportedImageMimeType`), copied because that package exports no subpath for
 * them and a provider rejects what it would: JPEG-LS, an animated PNG, and a PNG whose header is not where the format
 * puts it. `packages/extension-api/test/image.test.ts` pins each of them.
 */
export function sniffImageMimeType(bytes: Uint8Array): ImageMimeType | undefined {
  if (matchesAt(bytes, 0, [0xff, 0xd8, 0xff])) return bytes[3] === 0xf7 ? undefined : "image/jpeg";
  if (matchesAt(bytes, 0, PNG_SIGNATURE)) return isPng(bytes) && !isAnimatedPng(bytes) ? "image/png" : undefined;
  if (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a")) return "image/gif";
  if (matchesAt(bytes, 0, RIFF) && asciiAt(bytes, 8, "WEBP")) return "image/webp";
  return undefined;
}

/**
 * The width and height the image's own header declares, without decoding it: PNG's IHDR, GIF's screen, WebP's VP8, VP8L
 * or VP8X chunk, JPEG's first SOF segment. `undefined` when the header cannot be read, which is a reason to refuse the
 * bytes: an image whose size nobody can state cannot be checked against `IMAGE_MAX_EDGE` either.
 */
export function imageDimensions(bytes: Uint8Array, mimeType: ImageMimeType): { readonly width: number; readonly height: number } | undefined {
  switch (mimeType) {
    case "image/png":
      return bytes.length < 24 ? undefined : { width: uint32Be(bytes, 16), height: uint32Be(bytes, 20) };
    case "image/gif":
      return bytes.length < 10 ? undefined : { width: uint16Le(bytes, 6), height: uint16Le(bytes, 8) };
    case "image/webp":
      if (bytes.length < 30) return undefined;
      if (asciiAt(bytes, 12, "VP8 ")) return { width: uint16Le(bytes, 26) & 0x3fff, height: uint16Le(bytes, 28) & 0x3fff };
      if (asciiAt(bytes, 12, "VP8L")) {
        const bits = uint32Le(bytes, 21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
      if (asciiAt(bytes, 12, "VP8X")) {
        const uint24 = (offset: number): number => uint16Le(bytes, offset) + ((bytes[offset + 2] ?? 0) << 16);
        return { width: uint24(24) + 1, height: uint24(27) + 1 };
      }
      return undefined;
    case "image/jpeg":
      for (let offset = 2; offset + 9 <= bytes.length; ) {
        if (bytes[offset] !== 0xff) return undefined;
        const marker = bytes[offset + 1];
        // Fill bytes before a marker are skipped rather than read as a segment.
        if (marker === 0xff) {
          offset++;
          continue;
        }
        // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC), which share the range.
        if (marker !== undefined && marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: uint16Be(bytes, offset + 7), height: uint16Be(bytes, offset + 5) };
        }
        offset += 2 + uint16Be(bytes, offset + 2);
      }
      return undefined;
  }
}

/**
 * The bytes standard base64 `data` carries, or `undefined` when it is not one exact spelling of them: the same bytes
 * spelled two ways would otherwise be two keys for one image.
 */
export function decodeImageData(data: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  const bytes = Buffer.from(data, "base64");
  return bytes.toString("base64") === data ? new Uint8Array(bytes) : undefined;
}

/** The key of `bytes`: sha256 in base64url, the attachment document's key and the ref every record carries. */
export function imageRefOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("base64url");
}

/**
 * The limits to prepare an image to: the model's own, never above this deployment's caps. The narrower of the models
 * that will read the image decides once, so a handoff never re-encodes it (which would be another hash and another
 * copy) for a model with a wider limit than the one it was prepared for.
 */
export function preparationLimits(limits: ImageLimits): ImageLimits {
  return {
    maxWidth: Math.min(IMAGE_MAX_EDGE, limits.maxWidth),
    maxHeight: Math.min(IMAGE_MAX_EDGE, limits.maxHeight),
    maxBytes: Math.min(IMAGE_MAX_BASE64_BYTES, limits.maxBytes),
  };
}

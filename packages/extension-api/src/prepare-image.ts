import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import type { ImageLimits, ImageProcessor } from "@earendil-works/pi-durable/tools";
import { initSync, PhotonImage, resize, SamplingFilter } from "@silvia-odwyer/photon/photon_rs.js";
import { decodeImageData, imageDimensions, IMAGE_UPLOAD_MAX_BYTES, IMAGE_UPLOAD_MAX_PIXELS, preparationLimits, sniffImageMimeType } from "./image.ts";

const MIN_SHORT_EDGE = 200;
const TARGET_BASE64_BYTES = 1_000_000;
let photonReady: Promise<void> | undefined;
type Image = { readonly data: string; readonly mimeType: string };

async function enlarge(bytes: Uint8Array, maxBytes: number): Promise<Image> {
  photonReady ??= readFile(createRequire(import.meta.url).resolve("@silvia-odwyer/photon/photon_rs_bg.wasm")).then((wasm) => {
    initSync({ module: wasm });
  });
  await photonReady;
  const source = PhotonImage.new_from_byteslice(bytes);
  try {
    const scale = MIN_SHORT_EDGE / Math.min(source.get_width(), source.get_height());
    const target = resize(source, Math.ceil(source.get_width() * scale), Math.ceil(source.get_height() * scale), SamplingFilter.Lanczos3);
    try {
      const png = { data: Buffer.from(target.get_bytes()).toString("base64"), mimeType: "image/png" };
      if (png.data.length <= Math.min(maxBytes, TARGET_BASE64_BYTES)) return png;
      let fallback = png.data.length <= maxBytes ? png : undefined;
      for (const quality of [80, 70, 55, 40]) {
        const jpeg = { data: Buffer.from(target.get_bytes_jpeg(quality)).toString("base64"), mimeType: "image/jpeg" };
        if (jpeg.data.length <= Math.min(maxBytes, TARGET_BASE64_BYTES)) return jpeg;
        if (fallback === undefined && jpeg.data.length <= maxBytes) fallback = jpeg;
      }
      if (fallback !== undefined) return fallback;
      throw new Error("enlarged image exceeds the base64 hard cap");
    } finally {
      target.free();
    }
  } finally {
    source.free();
  }
}

function bmpDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 26) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dibSize = view.getUint32(14, true);
  if (dibSize === 12) return { width: view.getUint16(18, true), height: view.getUint16(20, true) };
  if (dibSize < 40) return undefined;
  return { width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
}

/** Prepare once at intake. Failure is a refusal, never permission to persist the original bytes. */
export async function prepareImage(bytes: Uint8Array, processor: ImageProcessor, limits: ImageLimits): Promise<Image> {
  if (bytes.length === 0 || bytes.length > IMAGE_UPLOAD_MAX_BYTES) throw new Error("image upload must be at most 8 MiB");
  const sniffed = sniffImageMimeType(bytes);
  const mimeType = sniffed ?? (bytes[0] === 0x42 && bytes[1] === 0x4d ? "image/bmp" : undefined);
  if (mimeType === undefined) throw new Error("unsupported image bytes (SVG is not accepted)");
  const declared = sniffed === undefined ? bmpDimensions(bytes) : imageDimensions(bytes, sniffed);
  if (declared === undefined || declared.width < 1 || declared.height < 1 || declared.width * declared.height > IMAGE_UPLOAD_MAX_PIXELS) {
    throw new Error("image upload must declare a valid size of at most 50 megapixels");
  }
  const caps = preparationLimits(limits);
  const fitted = await fitImage(bytes, mimeType, { ...caps, maxBytes: Math.min(caps.maxBytes, TARGET_BASE64_BYTES) }, processor);
  if (fitted.kind !== "fitted") throw new Error("image could not be decoded or prepared within the image limits");
  let result: Image = { data: fitted.image.data, mimeType: fitted.image.mimeType };
  const output = decodeImageData(result.data);
  const type = output === undefined ? undefined : sniffImageMimeType(output);
  let size = output === undefined || type === undefined ? undefined : imageDimensions(output, type);
  if (output === undefined || type !== result.mimeType || size === undefined || size.width < 1 || size.height < 1 ||
    size.width > caps.maxWidth || size.height > caps.maxHeight || result.data.length > caps.maxBytes) {
    throw new Error("prepared image is outside the image limits");
  }
  // Durable decodes and orients every image but only scales down. Enlarge the already-upright result here, before
  // persistence, so tiny inputs do not poison every later provider request. Impossible aspect ratios are refused.
  if (Math.min(size.width, size.height) < MIN_SHORT_EDGE) {
    const scale = MIN_SHORT_EDGE / Math.min(size.width, size.height);
    if (Math.ceil(size.width * scale) > caps.maxWidth || Math.ceil(size.height * scale) > caps.maxHeight) {
      throw new Error("image cannot fit the maximum edge and minimum short edge of 200 px");
    }
    try {
      result = await enlarge(output, caps.maxBytes);
    } catch {
      throw new Error("image could not be enlarged within the image limits");
    }
    size = imageDimensions(Buffer.from(result.data, "base64"), result.mimeType === "image/png" ? "image/png" : "image/jpeg");
  }
  if (size === undefined || Math.min(size.width, size.height) < MIN_SHORT_EDGE ||
    size.width > caps.maxWidth || size.height > caps.maxHeight || result.data.length > caps.maxBytes) {
    throw new Error("prepared image is outside the image limits (minimum short edge is 200 px)");
  }
  return result;
}

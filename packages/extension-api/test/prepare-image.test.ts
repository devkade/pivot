import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { initSync, PhotonImage } from "@silvia-odwyer/photon/photon_rs.js";
import { imageDimensions, IMAGE_MAX_EDGE, IMAGE_MAX_BASE64_BYTES, IMAGE_UPLOAD_MAX_BYTES, sniffImageMimeType } from "../src/image.ts";
import { prepareImage } from "../src/prepare-image.ts";

// The fixture generator needs Photon even when the processor runs in Pi Images.
initSync({ module: await readFile(createRequire(import.meta.url).resolve("@silvia-odwyer/photon/photon_rs_bg.wasm")) });
const processor = await createNodePiImages({ worker: false });
function png(width: number, height: number, noisy = false): Uint8Array {
  const pixels = new Uint8Array(width * height * 4).fill(200);
  if (noisy) {
    let seed = 123456;
    for (let i = 0; i < pixels.length; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      pixels[i] = i % 4 === 3 ? 255 : seed & 255;
    }
  }
  const image = new PhotonImage(pixels, width, height);
  try { return image.get_bytes(); } finally { image.free(); }
}
function size(data: string) {
  const bytes = Buffer.from(data, "base64");
  return imageDimensions(bytes, sniffImageMimeType(bytes)!);
}

test("prepareImage decodes, upscales tiny images and caps the long edge before storage", async () => {
  const tiny = await prepareImage(png(1, 1), processor, DEFAULT_IMAGE_LIMITS);
  assert.deepEqual(size(tiny.data), { width: 200, height: 200 });
  const large = await prepareImage(png(3200, 2000), processor, DEFAULT_IMAGE_LIMITS);
  assert.deepEqual(size(large.data), { width: IMAGE_MAX_EDGE, height: 980 });
  assert.ok(large.data.length <= 1_000_000 && large.data.length <= IMAGE_MAX_BASE64_BYTES);
  const narrow = await prepareImage(png(2000, 1000), processor, { maxWidth: 800, maxHeight: 800, maxBytes: 500_000 });
  assert.deepEqual(size(narrow.data), { width: 800, height: 400 });
});

test("an in-bounds noisy PNG keeps every byte through intake", async () => {
  const original = png(320, 240, true);
  const result = await prepareImage(original, processor, DEFAULT_IMAGE_LIMITS);
  assert.equal(result.mimeType, "image/png");
  assert.equal(result.data, Buffer.from(original).toString("base64"));
});

test("prepareImage refuses SVG, corrupt and over-limit uploads instead of falling back", async () => {
  const corrupt = png(400, 400).slice(0, 40);
  for (const bytes of [new TextEncoder().encode("<svg/>"), corrupt, new Uint8Array(IMAGE_UPLOAD_MAX_BYTES + 1), png(1, 20)]) {
    await assert.rejects(prepareImage(bytes, processor, DEFAULT_IMAGE_LIMITS));
  }
  await assert.rejects(prepareImage(png(400, 400), { prepare: async () => undefined }, DEFAULT_IMAGE_LIMITS));
  await assert.rejects(prepareImage(png(400, 400), { prepare: async () => { throw new Error("broken"); } }, DEFAULT_IMAGE_LIMITS));
});

test("prepareImage refuses a pixel bomb before invoking the decoder", async () => {
  const bytes = Buffer.from(png(1, 1));
  bytes.writeUInt32BE(30_000, 16);
  bytes.writeUInt32BE(30_000, 20);
  let called = false;
  await assert.rejects(prepareImage(bytes, { prepare: async () => { called = true; throw new Error("unexpected decode"); } }, DEFAULT_IMAGE_LIMITS), /50 megapixels/);
  assert.equal(called, false);
});

test("prepareImage converts and enlarges a tiny BMP", async () => {
  const bmp = Buffer.alloc(58);
  bmp.write("BM"); bmp.writeUInt32LE(58, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18); bmp.writeInt32LE(1, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  bmp[56] = 255;
  const result = await prepareImage(bmp, processor, DEFAULT_IMAGE_LIMITS);
  assert.equal(result.mimeType, "image/png");
  assert.deepEqual(size(result.data), { width: 200, height: 200 });
});

test("prepareImage compresses an enlarged narrow photo instead of refusing its PNG bytes", async () => {
  const result = await prepareImage(png(1176, 150, true), processor, DEFAULT_IMAGE_LIMITS);
  assert.deepEqual(size(result.data), { width: 1568, height: 200 });
  assert.ok(result.data.length <= 1_000_000);
});

test("prepareImage reduces a noisy upload below the base64 target", async () => {
  const bytes = png(1600, 1000, true);
  assert.ok(bytes.length > 1_000_000);
  const result = await prepareImage(bytes, processor, DEFAULT_IMAGE_LIMITS);
  assert.ok(result.data.length <= 1_000_000);
  assert.ok(Math.min(size(result.data)!.width, size(result.data)!.height) >= 200);
});

test("prepareImage distrusts an out-of-bounds processor result", async () => {
  const original = png(300, 300);
  for (const result of [png(2000, 1000)]) {
    await assert.rejects(prepareImage(original, { prepare: async () => ({ data: Buffer.from(result).toString("base64"), mimeType: "image/png" }) }, DEFAULT_IMAGE_LIMITS));
  }
});

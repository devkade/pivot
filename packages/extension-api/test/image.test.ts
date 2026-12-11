import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { decodeImageData, IMAGE_MAX_BASE64_BYTES, IMAGE_MAX_EDGE, IMAGE_REQUEST_MAX_BYTES, IMAGE_UPLOAD_MAX_BYTES, imageDimensions, imageRefOf, preparationLimits, sniffImageMimeType } from "../src/index.ts";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// A real 1x1 PNG: the smallest image a processor hands back unchanged.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

const png = (): Uint8Array => {
  const bytes = decodeImageData(PNG);
  assert.ok(bytes !== undefined, "the fixture is base64");
  return bytes;
};

/** A PNG chunk as the format writes one: a length, its type, its body, and a CRC the core never reads. */
const chunk = (type: string, body: Uint8Array): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  return Buffer.concat([head, body, Buffer.alloc(4)]);
};

// An animated PNG (an `acTL` chunk before the first `IDAT`) and a JPEG in its lossless form: both real images that a
// provider refuses, and both refused by Durable's own type check.
const apng = (): Uint8Array => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  return new Uint8Array(Buffer.concat([Buffer.from(PNG_SIGNATURE), chunk("IHDR", header), chunk("acTL", Buffer.alloc(8))]));
};

test("an image's ref is the sha256 of its bytes, in base64url", () => {
  const bytes = png();
  assert.equal(imageRefOf(bytes), createHash("sha256").update(bytes).digest("base64url"));
  // The shape an attachment route may take as a path segment.
  assert.match(imageRefOf(bytes), /^[A-Za-z0-9_-]{43}$/);
});

test("the type comes from the bytes, never from the name a sender used", () => {
  assert.equal(sniffImageMimeType(png()), "image/png");
  assert.equal(sniffImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), "image/jpeg");
  assert.equal(sniffImageMimeType(bytesOf("GIF89a\u0001\u0000\u0001\u0000")), "image/gif");
  assert.equal(sniffImageMimeType(bytesOf("GIF87a\u0001\u0000\u0001\u0000")), "image/gif");
  assert.equal(sniffImageMimeType(bytesOf("RIFF\u0010\u0000\u0000\u0000WEBPVP8 ")), "image/webp");
  // An SVG can carry script and no provider takes it inline, so it is not one of the types here.
  assert.equal(sniffImageMimeType(bytesOf('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), undefined);
  assert.equal(sniffImageMimeType(bytesOf("not an image at all")), undefined);
  // A BMP is a real image, and the boundary converts it before it gets here.
  assert.equal(sniffImageMimeType(new Uint8Array([0x42, 0x4d, 0x36, 0x00])), undefined);
});

test("what a provider refuses of a real image is refused here too", () => {
  // JPEG-LS: a valid JPEG signature, and a coding a provider does not take.
  assert.equal(sniffImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xf7, 0x00, 0x10])), undefined);
  // Animated PNG: the first frame alone is not what a provider receives, so the file is not an inline image.
  assert.equal(sniffImageMimeType(apng()), undefined, "an animated png");
  // A PNG signature with no IHDR chunk where the format puts it.
  assert.equal(sniffImageMimeType(new Uint8Array([...PNG_SIGNATURE, 0, 0, 0, 0, 0, 0, 0, 0])), undefined, "no IHDR");
  assert.equal(sniffImageMimeType(new Uint8Array(PNG_SIGNATURE)), undefined, "a signature alone is not an image");
});

test("the size is read from the image's own header", () => {
  assert.deepEqual(imageDimensions(png(), "image/png"), { width: 1, height: 1 });
  assert.deepEqual(imageDimensions(bytesOf("GIF89a\u0007\u0000\u0005\u0000"), "image/gif"), { width: 7, height: 5 });
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x05, 0x00, 0x07, 0x03]);
  assert.deepEqual(imageDimensions(jpeg, "image/jpeg"), { width: 7, height: 5 });
  // A header too short to hold a size is a reason to refuse the bytes, not to guess one.
  assert.equal(imageDimensions(new Uint8Array(PNG_SIGNATURE), "image/png"), undefined);
  assert.equal(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"), undefined);
});

test("base64 spelled loosely is refused instead of decoded differently", () => {
  assert.equal(decodeImageData("not base64!"), undefined);
  assert.equal(decodeImageData("iVBORw0KGgo"), undefined, "its length is not a multiple of four");
  assert.equal(decodeImageData(PNG.slice(0, -1)), undefined, "one character short");
  assert.equal(decodeImageData(`${PNG}AAAA`), undefined, "padding may only end a string");
});

test("a model's own limits only lower the deployment's, never raise them", () => {
  // Durable's default is what a model without its own limits gets, so this is the widest a model can ask for.
  assert.deepEqual(preparationLimits(DEFAULT_IMAGE_LIMITS), { maxWidth: IMAGE_MAX_EDGE, maxHeight: IMAGE_MAX_EDGE, maxBytes: IMAGE_MAX_BASE64_BYTES });
  const narrow = { maxWidth: 800, maxHeight: 600, maxBytes: 1024 * 1024 };
  assert.deepEqual(preparationLimits(narrow), narrow, "a narrower model keeps its own limits");
});

test("the caps leave room for the largest upload once it is base64, and stay below what a model would allow", () => {
  assert.ok(IMAGE_REQUEST_MAX_BYTES > Math.ceil((IMAGE_UPLOAD_MAX_BYTES * 4) / 3), "a request can carry the base64 of any upload it allows");
  assert.ok(IMAGE_MAX_BASE64_BYTES < DEFAULT_IMAGE_LIMITS.maxBytes, "one prepared image stays below the model default Durable would allow");
  assert.ok(IMAGE_MAX_EDGE < DEFAULT_IMAGE_LIMITS.maxWidth, "one prepared image stays below the model default Durable would allow");
});

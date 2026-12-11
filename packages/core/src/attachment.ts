import type { ImageContent } from "@earendil-works/pi-ai";
import type { Tx } from "@earendil-works/pi-durable";
import type { ImageRef, TriggerImage } from "@pivot/extension-api";
import { decodeImageData, IMAGES_PER_MESSAGE_MAX, IMAGE_MAX_BASE64_BYTES, IMAGE_MAX_EDGE, imageDimensions, imageRefOf, sniffImageMimeType } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { AttachmentDoc, type AttachmentState } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";

/** One image, keyed and checked: the ref a record keeps, and the image a model is sent. */
export interface PreparedImage {
  readonly ref: ImageRef;
  readonly content: ImageContent;
}

/** What one message's prepared images become, in the order the person sent them. */
export interface PreparedAttachments {
  readonly images: readonly PreparedImage[];
}

const SVG_PREFIX = "image/svg";

/**
 * Keys and checks the images a Source prepared, refusing anything the entry could not hold for good. Everything this
 * reads comes from the bytes: the type, the size and the key. The one thing it cannot read is whether the image decodes,
 * because the core has no processor (the host's is handed to extensions, not to the core) and a damaged image in an
 * Entry would fail every later request with no way to remove it; that is the Source's promise, made by `fitImage` before
 * the image ever gets here. Returns `undefined` for a message without images, so the text path is untouched.
 */
export function preparedAttachments(images: readonly TriggerImage[] | undefined): PreparedAttachments | undefined {
  if (images === undefined || images.length === 0) return undefined;
  if (images.length > IMAGES_PER_MESSAGE_MAX) {
    throw new CoreError("invalid_input", `receive: at most ${IMAGES_PER_MESSAGE_MAX} images may accompany one message, and this one carries ${images.length}`);
  }
  const prepared: PreparedImage[] = [];
  for (const [index, image] of images.entries()) {
    const which = `receive: image ${index + 1} of ${images.length}`;
    // An SVG can carry script and no provider takes it inline, so it never becomes an attachment at all.
    if (image.mimeType.toLowerCase().startsWith(SVG_PREFIX)) {
      throw new CoreError("invalid_input", `${which} is an SVG, which is never an attachment: it can carry script and no provider takes it inline`);
    }
    if (!("data" in image) || typeof image.data !== "string") {
      throw new CoreError("invalid_input", `${which} carries no bytes: only the Trigger a Source sends has them, and one rebuilt from its record names the refs alone`);
    }
    const data = image.data;
    // Before anything decodes it: a Source that sends a hundred megabytes of base64 is refused for its size, not after
    // the work of decoding it.
    if (data.length > IMAGE_MAX_BASE64_BYTES) {
      throw new CoreError("invalid_input", `${which} is larger than one prepared image may be: ${data.length} bytes of base64, over ${IMAGE_MAX_BASE64_BYTES}`);
    }
    const bytes = decodeImageData(data);
    if (bytes === undefined) throw new CoreError("invalid_input", `${which} is not standard base64`);
    const mimeType = sniffImageMimeType(bytes);
    if (mimeType === undefined) throw new CoreError("invalid_input", `${which} is not an image in a format a model takes inline (png, jpeg, gif, webp)`);
    const size = imageDimensions(bytes, mimeType);
    if (size === undefined) throw new CoreError("invalid_input", `${which} is a ${mimeType} whose header names no size, so nothing can vouch for it`);
    // The long edge is checked on the bytes, not on what a Source claims: a 10 000 px image is one providers refuse, and
    // it would arrive under any byte limit.
    if (size.width > IMAGE_MAX_EDGE || size.height > IMAGE_MAX_EDGE) {
      throw new CoreError("invalid_input", `${which} is ${size.width}×${size.height}, and a prepared image may keep no edge over ${IMAGE_MAX_EDGE} pixels`);
    }
    const ref = imageRefOf(bytes);
    if (image.ref !== undefined && image.ref !== ref) {
      throw new CoreError("invalid_input", `${which} names ref ${image.ref}, but its bytes hash to ${ref}: a ref must be the hash of the bytes under it`);
    }
    prepared.push({
      ref: { ref, mimeType, base64Length: data.length, width: size.width, height: size.height },
      content: { type: "image", data, mimeType },
    });
  }
  return { images: prepared };
}

/**
 * One line per image in the relayed text, so a summary made after compaction still says an image was sent: Durable's
 * summariser keeps text alone, and without this the picture would leave no trace at all.
 */
export function imageNotes(refs: readonly ImageRef[]): string[] {
  return refs.map((image, index) => `[image ${index + 1}: ${image.width}×${image.height} ${typeWord(image.mimeType)}]`);
}

const typeWord = (mimeType: string): string => (mimeType.startsWith("image/") ? mimeType.slice("image/".length) : mimeType);

/** The stored image under `ref`, or undefined when nothing was stored under it. */
export async function attachmentOf(rt: Runtime, ref: string): Promise<Readonly<AttachmentState> | undefined> {
  return rt.harness.snapshot(AttachmentDoc, ref, CTX);
}

/** One image a commit is storing: its ref metadata, its bytes, and the document a family read of its ref handed back. */
export interface AttachmentDraft {
  readonly image: ImageRef;
  readonly data: string;
  readonly doc: AttachmentState;
}

/**
 * The document each image's ref names, read in a commit's read phase (a family read of an unknown ref creates the seed,
 * so an absent image reads as `ref: ""`). Reads only: `storeAttachments` must come after every other read of the commit.
 */
export async function attachmentDrafts(tx: Tx, prepared: PreparedAttachments | undefined): Promise<AttachmentDraft[]> {
  const drafts: AttachmentDraft[] = [];
  for (const { ref, content } of prepared?.images ?? []) {
    const doc: AttachmentState = await tx.doc(AttachmentDoc, ref.ref, null);
    drafts.push({ image: ref, data: content.data, doc });
  }
  return drafts;
}

/**
 * Stores what is not stored yet. A document is written once and never rewritten: the same bytes sent twice reach the
 * same document under their hash, so a screenshot quoted in five messages is one copy, and no reader can see a
 * half-written value because the write lands in the same commit as the entry that names it.
 */
export function storeAttachments(drafts: readonly AttachmentDraft[], now: number): void {
  for (const { image, data, doc } of drafts) {
    if (doc.ref !== "") continue;
    doc.ref = image.ref;
    doc.mimeType = image.mimeType;
    doc.data = data;
    doc.base64Length = image.base64Length;
    doc.width = image.width;
    doc.height = image.height;
    doc.createdAt = now;
  }
}

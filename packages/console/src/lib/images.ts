// The pictures a person pastes into a composer, read as the host's image intake takes them: the file's own type and its
// bytes as base64. Nothing is decoded or resized here; the host sniffs, prepares and refuses, and one file that cannot be
// read is reported rather than dropped in silence.

import { IMAGE_MAX_BYTES, MESSAGE_MAX_BASE64, type ReadImage } from "../state/attachments.ts";

/** A file's bytes as canonical base64, with the `data:` prefix a data URL carries taken off. */
async function base64Of(file: File): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)), { once: true });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("the file could not be read")), { once: true });
    reader.readAsDataURL(file);
  });
  const comma = url.indexOf(",");
  return comma === -1 ? "" : url.slice(comma + 1);
}

/** What a paste came to: the pictures read, and how many files were left out (too large to send, or unreadable). */
export interface PastedImages {
  readonly images: readonly ReadImage[];
  readonly refused: number;
}

/**
 * The image files among `files`, read. A file that is not an image is left to the browser (a text paste, a dropped file the
 * page has no use for). A file bigger than one picture may be, or one the browser will not read, is counted as refused
 * rather than dropped in silence; one bad file never costs the others their place.
 */
export async function readImages(files: readonly File[], used = 0): Promise<PastedImages> {
  const images = files.filter((file) => file.type.startsWith("image/"));
  const read: ReadImage[] = [];
  let refused = 0;
  let total = used;
  for (const file of images) {
    // Base64 is four thirds of the bytes, and one request carries all of them: refuse before reading what would not fit.
    if (file.size > IMAGE_MAX_BYTES || total + 4 * Math.ceil(file.size / 3) > MESSAGE_MAX_BASE64) {
      refused += 1;
      continue;
    }
    try {
      const data = await base64Of(file);
      if (data === "") {
        refused += 1;
        continue;
      }
      total += data.length;
      read.push({ name: file.name, mimeType: file.type, data });
    } catch {
      refused += 1;
    }
  }
  return { images: read, refused };
}

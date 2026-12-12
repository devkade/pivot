// A composer's pictures: the label a message names one by, and the bytes the host receives with it. A message carries the
// labels in its own text and the pictures beside it, so what an Executor reads is what the person typed — `[Image #1]`
// where they put it — and the picture itself travels as data, never as a path the agent would have to resolve.

/** The host takes at most this many images with one message (`IMAGES_PER_MESSAGE_MAX` in the extension API). */
export const IMAGES_MAX = 4;

/** One picture's bytes, before it is base64: the host's `IMAGE_UPLOAD_MAX_BYTES`, said here so a paste is refused at once. */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
/** What one request may carry as base64: the host's `IMAGE_REQUEST_MAX_BYTES`, less the room its JSON envelope needs. */
export const MESSAGE_MAX_BASE64 = 11 * 1024 * 1024;

/** One picture waiting in a message. `data` is canonical base64, with no `data:` prefix: what `/api/say` takes. */
export interface Attachment {
  readonly id: string;
  /** The number the message's text names it by, `[Image #n]`. */
  readonly label: number;
  /** The file's own name, for the tile's title. */
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

/** A file read, before the store gives it an id and a label. */
export interface ReadImage {
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

/**
 * The label a message names a picture by. Not translated and not shortened: it is the text the agent reads, inside the
 * message, and it is what ties the words to the picture that travels beside them.
 */
export const imageLabel = (n: number): string => `[Image #${n}]`;

/** Every label a text names, in the order they appear. */
export function labelsIn(text: string): readonly number[] {
  return [...text.matchAll(/\[Image #(\d+)\]/g)].map((match) => Number(match[1]));
}

/**
 * The next label in a message: one past the highest the pictures or the words already name. A draft restored after a reload
 * keeps its labels but not its pictures, so counting the words too is what stops a fresh paste taking a name already in the
 * text.
 */
export function nextLabel(kept: readonly Attachment[], text = ""): number {
  const highest = Math.max(0, ...kept.map((item) => item.label), ...labelsIn(text));
  return highest + 1;
}

/**
 * The message with the picture at `label` taken out of it: that label's own mention goes, and every label above it comes
 * down one, so the words name the pictures that are actually being sent, in the order they are sent. A label the person
 * typed without a picture is left where it is.
 */
export function dropLabel(text: string, label: number): string {
  const token = imageLabel(label);
  const at = text.indexOf(token);
  // The space the label leaves behind goes with it: the one it used to sit beside its words, never a leading one, which a
  // message reads as its own (a draft that opens with a space is sent as words, not as a command).
  const joined = at === -1
    ? text
    : text.slice(0, at) === ""
      ? text.slice(at + token.length).replace(/^[ \t]/, "")
      : `${text.slice(0, at).replace(/[ \t]$/, "")}${text.slice(at + token.length)}`;
  return joined.replace(/\[Image #(\d+)\]/g, (match, digits: string) => (Number(digits) > label ? `[Image #${Number(digits) - 1}]` : match));
}

/**
 * What a paste leaves in the field: the labels where the person was writing, spaced from the words already there rather
 * than run into them. The selection the paste replaces is what is between `start` and `end`.
 */
export function insertLabels(value: string, at: { readonly start: number; readonly end: number }, labels: readonly string[]): string {
  if (labels.length === 0) return value;
  const before = value.slice(0, at.start);
  const after = value.slice(at.end);
  const text = labels.join(" ");
  const lead = before === "" || /\s$/.test(before) ? "" : " ";
  const trail = after === "" || /^\s/.test(after) ? "" : " ";
  return `${before}${lead}${text}${trail}${after}`;
}

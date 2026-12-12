// A paste too long to sit in a field: a log, a stack trace, a whole file. It waits beside the field as the message's own
// text — the field stays readable, the words the person wrote stay in front — and it is sent after them, so what Main reads
// is the message plus what was pasted into it.

/** A paste over this many characters, or over this many lines, is kept as a chip instead of run into the field. */
export const PASTE_CHARS_MAX = 1_500;
/** The line count that makes a paste a chip on its own, however few characters it holds. */
export const PASTE_LINES_MAX = 25;

/** The first line of a paste, for the chip's title: enough to tell one paste from another. */
export function pasteHint(paste: Paste): string {
  const line = paste.text.split("\n").find((piece) => piece.trim() !== "") ?? "";
  return line.length > 80 ? `${line.slice(0, 80)}\u2026` : line;
}

/** One pasted block waiting to be sent with a message. `chars` is what the person is told it holds. */
export interface Paste {
  readonly id: string;
  readonly text: string;
  readonly chars: number;
}

/** Whether a paste is too long to sit in the field: recounting characters and lines is what a person feels as "too much". */
export function tooLongToPaste(text: string): boolean {
  if (text.length > PASTE_CHARS_MAX) return true;
  return text.split("\n").length > PASTE_LINES_MAX;
}

/** The words on the chip: what it is and how much of it there is. */
export function pasteLabel(paste: Paste): string {
  return `붙여넣은 텍스트 \u00b7 ${paste.chars.toLocaleString("ko-KR")}자`;
}

/**
 * The message as it is sent: what the person wrote, then what they pasted, each block after a blank line so the two never run
 * together. Nothing is sent when the person wrote nothing at all and pasted nothing.
 */
export function withPastes(body: string, pastes: readonly Paste[]): string {
  if (pastes.length === 0) return body;
  return [body, ...pastes.map((paste) => paste.text)].filter((part) => part !== "").join("\n\n");
}

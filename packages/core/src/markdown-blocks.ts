// The top-level Markdown blocks of one text part of the answer being written, split with the same parser the page
// draws it with. Settled blocks are never lexed again; only the growing tail is, so a snapshot that adds a few
// characters costs the tail's length, not the whole answer's.
import { Marked, type Token } from "marked";

// The page's own options (packages/console/src/parts/markdown.tsx): a server boundary must fall where the page's
// parser puts one, or a closed block would be drawn differently from the open one it came out of.
const parser = new Marked();
parser.setOptions({ gfm: true, breaks: true });

/** One top-level Markdown block: a paragraph, heading, list, table, fence, quote or raw HTML. */
export interface MarkdownBlock {
  /** The block's own source text, exactly as it stands in the part. */
  readonly text: string;
  /** False for the last block while the part is still being written. */
  readonly closed: boolean;
}

/** Splits one growing text part into top-level Markdown blocks. */
export class MarkdownBlocks {
  #text = "";
  // Where the settled blocks end in `#text`. The tail from here is lexed again on each update.
  #offset = 0;
  #settled: string[] = [];
  #blocks: readonly MarkdownBlock[] = [];

  /** The blocks of `text`, all but the last closed. Text that is not an extension of the old text starts over. */
  update(text: string): readonly MarkdownBlock[] {
    if (text === this.#text) return this.#blocks;
    if (!text.startsWith(this.#text)) {
      this.#offset = 0;
      this.#settled = [];
    }
    this.#text = text;
    const tokens = parser.lexer(text.slice(this.#offset)) as Token[];
    // A block is settled once a later top-level token exists; the last one still grows, so it stays open.
    let last = -1;
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
      const token = tokens[index];
      if (token !== undefined && token.type !== "space") {
        last = index;
        break;
      }
    }
    if (last < 0) {
      this.#blocks = this.#settled.map((block) => ({ text: block, closed: true }));
      return this.#blocks;
    }
    let consumed = 0;
    const settling: string[] = [];
    // A settled block keeps the blank lines after it, so the text a consumer already received never has to be taken
    // back when the next block starts.
    let block = "";
    for (const token of tokens.slice(0, last)) {
      consumed += token.raw.length;
      if (token.type === "space") {
        if (block !== "") block += token.raw;
        continue;
      }
      if (block !== "") settling.push(block);
      block = token.raw;
    }
    if (block !== "") settling.push(block);
    this.#settled.push(...settling);
    this.#offset += consumed;
    this.#blocks = [...this.#settled.map((block) => ({ text: block, closed: true })), { text: text.slice(this.#offset), closed: false }];
    return this.#blocks;
  }
}

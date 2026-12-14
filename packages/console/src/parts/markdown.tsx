// Assistant, Report and Ticket-result text as marked tokens mapped straight onto React elements. No HTML string, no
// sanitizer: raw HTML is a token whose text React escapes, and every link and image is checked before it becomes one.
// While an answer streams, only the open last block is lexed again; the blocks before it keep their raw text and their
// element tree (the shape pi's web transcript uses).
import { createContext, useContext, Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Marked, type Token, type Tokens } from "marked";
import cjkFriendly from "marked-cjk-friendly";
import { highlight as sugarHighlight, type LanguageName } from "sugar-high";
import { ProseText, ProseViews } from "./surface.tsx";
import { PeleDiagram } from "./pele.tsx";
import type { TicketFile } from "../state/types.ts";

/** Local paths are resolved by the host, never by the browser or a file: URL. */
export const MarkdownFiles = createContext<((path: string) => Promise<TicketFile>) | undefined>(undefined);

function MarkdownImage({ href, alt, title }: { readonly href: string; readonly alt: string; readonly title?: string | null }) {
  const read = useContext(MarkdownFiles);
  const [loaded, setLoaded] = useState<{ href: string; src?: string; error?: string }>();
  const local = href.startsWith("/") && !href.startsWith("//");
  useEffect(() => {
    if (!local || read === undefined) return;
    let active = true;
    read(href).then((file) => {
      if (!active) return;
      setLoaded(file.kind === "image" && file.data !== undefined && /^image\//.test(file.mime)
        ? { href, src: `data:${file.mime};base64,${file.data}` }
        : { href, error: "Not an image" });
    }, (error: unknown) => {
      if (active) setLoaded({ href, error: error instanceof Error ? error.message : String(error) });
    });
    return () => { active = false; };
  }, [href, local, read]);
  const source = local ? (loaded?.href === href ? loaded.src : undefined)
    : /^(https?:\/\/|data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml|bmp|x-icon)(?:;|,))/i.test(href) ? href : undefined;
  if (source === undefined) return <span className="image-note" title={loaded?.href === href ? loaded.error : undefined}>{alt || href}{local ? " (image unavailable or loading)" : ""}</span>;
  return <a className="image-link" href={source} target="_blank" rel="noopener noreferrer"><img className="markdown-image" src={source} alt={alt} title={title ?? undefined} loading="lazy" referrerPolicy="no-referrer" style={{ maxWidth: "100%", height: "auto" }} /></a>;
}

type Block = { readonly raw: string; readonly token: Token };

const parser = new Marked(cjkFriendly());
parser.setOptions({ gfm: true, breaks: true });

/** The top-level tokens of `text`, with a last line that is only part of a closing fence trimmed away. */
function lexMarkdown(text: string): Token[] {
  return parser.lexer(text) as Token[];
}

/**
 * A growing Markdown document. Each update lexes from where the settled blocks ended; every block before the last one
 * becomes fixed, and only the last block is lexed again. A document that is not the old one with text appended starts
 * over, so one component can be reused for another row.
 */
class StreamingBlocks {
  #text = "";
  #streaming = false;
  #offset = 0;
  #settled: Block[] = [];
  #blocks: readonly Block[] = [];

  update(text: string, streaming = false): readonly Block[] {
    if (text === this.#text && streaming === this.#streaming) return this.#blocks;
    if (!text.startsWith(this.#text)) {
      this.#offset = 0;
      this.#settled = [];
    }
    this.#text = text;
    this.#streaming = streaming;
    const tail = text.slice(this.#offset);
    // While an answer is written, the marker that closes its open block may not have arrived yet. Close the one it would
    // close with, so `**bold` is bold now instead of literal asterisks; a committed answer keeps its text as it is. The
    // lexer says which block is open, so a fence's own lines are code and never scanned for a marker.
    let tokens = lexMarkdown(tail);
    const openBlock = streaming ? openBlockOf(tokens) : undefined;
    const closing = openBlock === undefined ? undefined : trailingMarker(openBlock.raw);
    if (closing !== undefined) tokens = lexMarkdown(`${tail}${closing}`);
    const last = tokens.findLastIndex((token) => token.type !== "space");
    if (last < 0) {
      this.#blocks = this.#settled;
      return this.#blocks;
    }

    let consumed = 0;
    const settling: Block[] = [];
    for (const token of tokens.slice(0, last)) {
      consumed += token.raw.length;
      if (token.type !== "space") settling.push({ raw: token.raw, token });
    }
    this.#settled = [...this.#settled, ...settling];
    this.#offset += consumed;

    const open = tokens[last] as Token;
    trimPartialClosingFence(open);
    this.#blocks = [...this.#settled, { raw: open.raw, token: open }];
    return this.#blocks;
  }
}

// Blocks whose source carries inline markers; every other block is literal text (a code block, a table, raw HTML).
const INLINE_BLOCKS = new Set(["paragraph", "text", "heading"]);

/**
 * The block a growing document is still inside: the last leaf block of the last token. A blockquote or a list hides it
 * one level down; a code block, table or rule is itself. Undefined when nothing is open.
 */
function openBlockOf(tokens: readonly Token[]): Token | undefined {
  const last = tokens.findLastIndex((token) => token.type !== "space");
  const token = tokens[last];
  if (token === undefined) return undefined;
  if (token.type === "blockquote") return openBlockOf((token as Tokens.Blockquote).tokens);
  if (token.type === "list") {
    const item = (token as Tokens.List).items.at(-1);
    return item === undefined ? undefined : openBlockOf(item.tokens);
  }
  return INLINE_BLOCKS.has(token.type) ? token : undefined;
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * The emphasis or code-span marker a block's text would close with: the last unmatched opener that has text after it.
 * It is given one inline block's source, never a code block's, so backticks are the only fence it can see. Used only
 * while an answer streams (`StreamingBlocks`), so a finished answer's literal `**`, `*`, `~~` or backtick stay as written.
 */
export function trailingMarker(text: string): string | undefined {
  const open: string[] = [];
  let code = 0;
  let at = 0;
  while (at < text.length) {
    if (text[at] === "\\") {
      at += 2;
      continue;
    }
    if (text[at] === "`") {
      let run = 1;
      while (text[at + run] === "`") run += 1;
      if (code === 0) code = run;
      else if (code === run) code = 0;
      at += run;
      continue;
    }
    const char = text[at];
    // Inside an inline code span every character is literal, so a `**` in it is never an opener.
    if (code === 0 && (char === "*" || char === "_" || char === "~")) {
      let run = 1;
      while (text[at + run] === char) run += 1;
      // A single `~` is a literal; GFM deletion is always a pair.
      const unit = char === "~" ? 2 : 1;
      const before = text[at - 1];
      const after = text[at + run];
      const canOpen = after !== undefined && !/\s/.test(after) && (char !== "_" || before === undefined || !WORD.test(before));
      const canClose = before !== undefined && !/\s/.test(before);
      // A closing run can close several spans written one inside another (`**outer *inner***`).
      let rest = run;
      if (canClose) {
        while (rest > 0 && open.length > 0) {
          const top = open[open.length - 1] as string;
          if (top[0] !== char || top.length > rest) break;
          rest -= top.length;
          open.pop();
        }
      }
      if (rest === run && rest >= unit && canOpen) open.push(char.repeat(rest));
      at += run;
      continue;
    }
    at += 1;
  }
  // A code span is closed by as many backticks as opened it; an emphasis run by the same run.
  if (code > 0) return "`".repeat(code);
  return open.at(-1);
}

/** Drop the last line of an open code block while it is a strict prefix of the opening fence (` ````, ` `` `). */
function trimPartialClosingFence(token: Token): void {
  if (token.type !== "code") return;
  const code = token as Tokens.Code;
  const marker = /^\s*(`{3,}|~{3,})/.exec(token.raw)?.[1];
  const lastLine = token.raw.split("\n").pop();
  if (!marker || !lastLine || lastLine.length >= marker.length || lastLine !== marker[0]?.repeat(lastLine.length)) return;
  code.text = code.text.slice(0, -lastLine.length).replace(/\n$/, "");
}

// One growing document per row, so a render of the transcript keeps every settled block instead of lexing all of it
// again. The key names the row (a view and an entry), not the text; the store starts over when the text is not an
// append to what it held. Bounded so a page that scrolls through many answers does not keep them all.
const stores = new Map<string, StreamingBlocks>();

function storeFor(key: string): StreamingBlocks {
  const found = stores.get(key);
  if (found !== undefined) {
    stores.delete(key);
    stores.set(key, found);
    return found;
  }
  const store = new StreamingBlocks();
  stores.set(key, store);
  if (stores.size > 200) {
    const oldest = stores.keys().next().value;
    if (oldest !== undefined) stores.delete(oldest);
  }
  return store;
}

/**
 * The Markdown in `text`, as elements. The caller gives it a `.prose` box; this adds no wrapper of its own. `cacheKey`
 * names the row whose text grows (`<view>:<entry id>:<entry time>`); two documents must not share one.
 */
export function Markdown({ text, cacheKey = "", streaming = false }: { readonly text: string; readonly cacheKey?: string; readonly streaming?: boolean }) {
  const blocks = storeFor(cacheKey).update(text, streaming);
  return blocks.map((block, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: top-level blocks are positional, and only the last one grows.
    <BlockView key={index} block={block} />
  ));
}

const BlockView = memo(
  function BlockView({ block }: { readonly block: Block }) {
    return blockOf(block.token);
  },
  (before, after) => before.block.raw === after.block.raw,
);

function blockOf(token: Token): ReactNode {
  switch (token.type) {
    case "heading": {
      const heading = token as Tokens.Heading;
      const Tag = `h${Math.min(Math.max(heading.depth, 1), 6)}` as "h2";
      return <Tag>{inlinesOf(heading.tokens)}</Tag>;
    }
    case "paragraph":
      return <p>{inlinesOf((token as Tokens.Paragraph).tokens)}</p>;
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens === undefined ? (text.text.includes("{{") ? <ProseText text={text.text} /> : text.text) : inlinesOf(text.tokens);
    }
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional in the source.
        <li key={index} className={item.task ? "task-item" : undefined}>
          {item.task ? <input type="checkbox" checked={Boolean(item.checked)} disabled readOnly /> : null}
          {item.tokens.map((child, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a list item's blocks are positional in the source.
            <Fragment key={at}>{blockOf(child)}</Fragment>
          ))}
        </li>
      ));
      return list.ordered ? <ol start={typeof list.start === "number" && list.start !== 1 ? list.start : undefined}>{items}</ol> : <ul>{items}</ul>;
    }
    case "blockquote":
      return (
        <blockquote>
          {(token as Tokens.Blockquote).tokens.map((child, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a quote's blocks are positional in the source.
            <Fragment key={index}>{blockOf(child)}</Fragment>
          ))}
        </blockquote>
      );
    case "code":
      return <CodeBlock token={token as Tokens.Code} />;
    case "table":
      return tableOf(token as Tokens.Table);
    case "hr":
      return <hr />;
    case "html":
      return <div className="raw-html">{(token as Tokens.HTML).raw}</div>;
    case "checkbox":
    case "space":
      return null;
    default:
      return <div className="raw-html">{token.raw}</div>;
  }
}

function codeLanguage(token: Tokens.Code): string | undefined {
  return token.lang?.trim().split(/\s+/)[0] || undefined;
}

/** A fence whose closing marker is the last line of its raw text; an open fence has not got one yet. */
function fenceClosed(raw: string): boolean {
  const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!marker) return false;
  const lastLine = raw.replace(/\n+$/, "").split("\n").pop() ?? "";
  return lastLine.trim() === marker;
}

function CodeBlock({ token }: { readonly token: Tokens.Code }) {
  const lang = codeLanguage(token);
  const closed = fenceClosed(token.raw);
  const highlighted = useMemo(() => (closed ? highlightCode(token.text, lang) : undefined), [closed, token.text, lang]);
  // A closed Mermaid fence is a diagram; an open one keeps its source as text until the closing fence arrives.
  if (lang === "mermaid" && closed) {
    return (
      <div className="code-block" data-lang="mermaid" data-diagram="mermaid">
        <span className="code-lang">mermaid</span>
        <CopyButton text={token.text} />
        <PeleDiagram source={token.text} fallback={<pre><code>{token.text}</code></pre>} />
      </div>
    );
  }
  return (
    <div className="code-block" data-lang={lang ?? ""} data-diagram={lang === "mermaid" ? "mermaid" : undefined}>
      <span className="code-lang">{lang ?? ""}</span>
      <CopyButton text={token.text} />
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: sugar-high escapes the code and emits only span, class and a color variable. */}
      <pre>{highlighted === undefined ? <code>{token.text}</code> : <code dangerouslySetInnerHTML={{ __html: highlighted }} />}</pre>
    </div>
  );
}

function CopyButton({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      className="copy"
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1200);
      }}
    >
      {copied ? "복사됨" : "복사"}
    </button>
  );
}

const LANG: Readonly<Record<string, LanguageName>> = {
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
  py: "python",
  python: "python",
  sh: "shell",
  bash: "shell",
  shell: "shell",
  zsh: "shell",
  json: "json",
  yml: "yaml",
  yaml: "yaml",
  css: "css",
  html: "html",
};

const highlighted = new Map<string, string>();

/** sugar-high's HTML for a closed fence, escaped by the library; `undefined` when its language is not mapped. */
function highlightCode(code: string, lang: string | undefined): string | undefined {
  const mapped = lang === undefined ? undefined : LANG[lang.toLowerCase()];
  if (mapped === undefined) return undefined;
  const key = `${mapped}\u0000${code}`;
  const hit = highlighted.get(key);
  if (hit !== undefined) return hit;
  let html: string;
  try {
    html = sugarHighlight(code, { lang: mapped });
  } catch {
    return undefined;
  }
  if (highlighted.size > 400) highlighted.clear();
  highlighted.set(key, html);
  return html;
}

/**
 * A table in its sideways scroller. When the rows are wider than the box, a hint says so instead of leaving the right edge
 * silently cut (#378); it is measured after every render, so a streaming table gains it as soon as it overflows.
 */
export function TableWrap({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const wrap = ref.current;
    if (wrap !== null) setWide(wrap.scrollWidth > wrap.clientWidth + 1);
  });
  useEffect(() => {
    const wrap = ref.current;
    if (wrap === null || typeof ResizeObserver === "undefined") return;
    const measure = (): void => setWide(wrap.scrollWidth > wrap.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="tableblock">
      <div className="tablewrap" ref={ref}>
        {children}
      </div>
      {wide ? <span className="table-hint" aria-hidden="true">{"옆으로 넘겨 보기 ↔"}</span> : null}
    </div>
  );
}

function tableOf(table: Tokens.Table) {
  return (
    <TableWrap>
      <table className="markdown-table">
        <thead>
          <tr>
            {table.header.map((cell, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
              <th key={index} style={{ textAlign: table.align[index] ?? undefined }}>
                {inlinesOf(cell.tokens)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a Data row is positional in the source.
            <tr key={at}>
              {row.map((cell, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
                <td key={index} style={{ textAlign: table.align[index] ?? undefined }}>
                  {inlinesOf(cell.tokens)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

const SAFE_LINK = /^(https?:|mailto:)/i;

/** Cell-sized text shares the safe link renderer without admitting images, block Markdown or embedded diagrams. */
export function InlineMarkdown({ text }: { readonly text: string }) {
  return inlinesOf(parser.Lexer.lexInline(text, parser.defaults), false);
}

function inlinesOf(tokens: readonly Token[] | undefined, images = true): ReactNode {
  return tokens?.map((token, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: inline tokens are positional in the source.
    <Fragment key={index}>{inlineOf(token, images)}</Fragment>
  ));
}

function inlineOf(token: Token, images: boolean): ReactNode {
  switch (token.type) {
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens === undefined ? (text.text.includes("{{") ? <ProseText text={text.text} /> : text.text) : inlinesOf(text.tokens, images);
    }
    case "escape":
      return (token as Tokens.Escape).text;
    case "strong":
      return <strong>{inlinesOf((token as Tokens.Strong).tokens, images)}</strong>;
    case "em":
      return <em>{inlinesOf((token as Tokens.Em).tokens, images)}</em>;
    case "codespan":
      return <code>{(token as Tokens.Codespan).text}</code>;
    case "del":
      return <del>{inlinesOf((token as Tokens.Del).tokens, images)}</del>;
    case "br":
      return <br />;
    case "link": {
      const link = token as Tokens.Link;
      return <ProseViews.Provider value={undefined}>{SAFE_LINK.test(link.href) ? (
        <a href={link.href} target="_blank" rel="noopener noreferrer">
          {inlinesOf(link.tokens, images)}
        </a>
      ) : (
        inlinesOf(link.tokens, images)
      )}</ProseViews.Provider>;
    }
    case "image": {
      const image = token as Tokens.Image;
      return images ? <MarkdownImage href={image.href} alt={image.text} title={image.title} /> : image.text;
    }
    case "html":
      return (token as Tokens.HTML).raw;
    default:
      return token.raw;
  }
}

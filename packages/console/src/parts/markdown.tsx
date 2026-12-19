// Assistant, Report and Ticket-result text as marked tokens mapped straight onto React elements. No HTML string, no
// sanitizer: raw HTML is a token whose text React escapes, and every link and image is checked before it becomes one.
// While an answer streams, only the open last block is lexed again; the blocks before it keep their raw text and their
// element tree (the shape pi's web transcript uses).
import { createContext, useCallback, useContext, Fragment, memo, useEffect, useMemo, useRef, useState, type ContextType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { EMPHASIS_MARKER, leadingEmphasisMarker } from "@pivot/extension-api/emphasis";
import { Marked, type Token, type Tokens } from "marked";
import cjkFriendly from "marked-cjk-friendly";
import { highlight as sugarHighlight, type LanguageName } from "sugar-high";
import { ProseText, ProseViews } from "./surface.tsx";
import { PeleDiagram } from "./pele.tsx";
import { withPolicy } from "./file-policy.ts";
import type { TicketFile } from "../state/types.ts";

/** A local path in prose, resolved to the file it names. */
export interface ResolvedFile {
  /** The path handed to this context's reader. */
  readonly path: string;
  /** The Ticket and the path inside its folder, when the reference names one; an opened Markdown resolves its own links from it. */
  readonly ticket?: { readonly ticketId: string; readonly path: string };
}

/**
 * What a Markdown body needs to open the local files its prose names. Main's conversation knows only absolute paths under
 * the instance's Ticket work root, read by the absolute path; a Ticket's body also knows relative paths, read inside that
 * Ticket's folder. `absolute` says which kind of path `read` takes, so a Report row drawn inside Main's conversation can
 * resolve its relative paths into absolute ones for the same reader.
 */
export interface MarkdownFilesValue {
  readonly read: (path: string) => Promise<TicketFile>;
  readonly absolute: boolean;
  readonly workRoot?: string;
  readonly ticketId?: string;
  readonly base?: string;
}

/** Local paths are read by the host, never by the browser or a file: URL. */
export const MarkdownFiles = createContext<MarkdownFilesValue | undefined>(undefined);

const trimSlash = (path: string): string => path.replace(/\/+$/, "");
const trimDot = (path: string): string => path.replace(/^\.\//, "").replace(/\/+$/, "");

/** Main's conversation: only an absolute path under the instance's Ticket work root names a file. */
export function mainFiles(read: (path: string) => Promise<TicketFile>, workRoot: string | undefined): MarkdownFilesValue {
  return { read, absolute: true, ...(workRoot === undefined || workRoot === "" ? {} : { workRoot: trimSlash(workRoot) }) };
}

/** A Ticket's own body: a relative path resolves in its folder, or in `base`, a folder within it. */
export function ticketFiles(
  read: (path: string) => Promise<TicketFile>,
  options: { readonly ticketId: string; readonly workRoot?: string; readonly base?: string },
): MarkdownFilesValue {
  const base = options.base === undefined ? "" : trimDot(options.base);
  return {
    read,
    absolute: false,
    ticketId: options.ticketId,
    ...(options.workRoot === undefined || options.workRoot === "" ? {} : { workRoot: trimSlash(options.workRoot) }),
    ...(base === "" ? {} : { base }),
  };
}

/** The same body seen from inside a Markdown document opened from `folder` of its Ticket: its links resolve there. */
export function insideFolder(files: MarkdownFilesValue, ticketId: string | undefined, folder: string): MarkdownFilesValue {
  if (ticketId === undefined) return files;
  const base = trimDot(folder);
  return { ...files, ticketId, ...(base === "" ? { base: undefined } : { base }) };
}

/**
 * A Report's own body belongs to the Ticket it names, so its relative paths resolve in that Ticket's folder even when it
 * is drawn inside Main's conversation. The reader is never swapped: only the Ticket a path resolves against.
 */
export function MarkdownTicket({ ticketId, children }: { readonly ticketId?: string; readonly children: ReactNode }) {
  const files = useContext(MarkdownFiles);
  const scoped = useMemo(
    () => (files === undefined || ticketId === undefined || files.ticketId === ticketId || !files.absolute ? undefined : { ...files, ticketId }),
    [files, ticketId],
  );
  return scoped === undefined ? children : <MarkdownFiles.Provider value={scoped}>{children}</MarkdownFiles.Provider>;
}

// A path's own characters. Anything outside one stops a candidate: the Korean prose a path sits in, a sentence's brackets,
// a quote and a Markdown marker are never part of it.
const PATH_RUN = /[A-Za-z0-9._~\-/+%@]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const TICKET_ID = /^[A-Za-z0-9_-]+$/;
// A file name ends in an extension that starts with a letter, so `1.2` and `v3.x` are never files.
const FILE_NAME = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*\.[A-Za-z][A-Za-z0-9]{1,7}$/;
// A bare file name in prose is linked only for a kind of file a Ticket makes, so `Node.js` stays a word.
const KNOWN_FILES = new Set(["html", "htm", "md", "markdown", "txt", "log", "json", "csv", "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "pdf", "mp4", "webm"]);

/** The Ticket folder an absolute path is under: `<root>/<ticketId>/<path>`. */
function namedUnder(root: string | undefined, path: string): { readonly ticketId: string; readonly path: string } | undefined {
  if (root === undefined || !path.startsWith(`${trimSlash(root)}/`)) return undefined;
  const rest = path.slice(trimSlash(root).length + 1);
  const slash = rest.indexOf("/");
  if (slash <= 0) return undefined;
  const ticketId = rest.slice(0, slash);
  const inside = rest.slice(slash + 1);
  return TICKET_ID.test(ticketId) && inside !== "" ? { ticketId, path: inside } : undefined;
}

type FileSource = "link" | "prose";

/** A path inside a Ticket's folder that names a file: no climb out, no empty segment, and a file name at its end. */
function filePathLike(path: string, source: FileSource): boolean {
  if (path === "" || path.startsWith("/") || path.startsWith("~") || path.includes("//") || path.includes("://")) return false;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  const name = segments.at(-1) ?? "";
  if (!FILE_NAME.test(name)) return false;
  if (source === "link" || segments.length > 1) return true;
  return KNOWN_FILES.has(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
}

/** The file a local path written in this body names, or undefined when it names none this body can open. */
export function resolveFile(files: MarkdownFilesValue, path: string, source: FileSource = "prose"): ResolvedFile | undefined {
  const named = namedUnder(files.workRoot, path);
  if (named !== undefined) {
    // Inside a Ticket only its own folder opens; Main's reader is confined to the whole tree by the host.
    if (!filePathLike(named.path, source) || (files.ticketId !== undefined && named.ticketId !== files.ticketId)) return undefined;
    return { path: files.absolute ? path : named.path, ticket: named };
  }
  if (files.ticketId === undefined) return undefined;
  if (files.absolute && files.workRoot === undefined) return undefined;
  const relative = path.replace(/^\.\//, "");
  if (!filePathLike(relative, source)) return undefined;
  const inside = files.base === undefined || files.base === "" ? relative : `${files.base}/${relative}`;
  const ticket = { ticketId: files.ticketId, path: inside };
  // A Main reader takes an absolute path; a Ticket's reader takes the path inside its folder.
  return { path: files.absolute ? `${trimSlash(files.workRoot ?? "")}/${files.ticketId}/${inside}` : inside, ticket };
}

/** One local path in prose, and where in the text it sits. */
export interface MarkdownFileMatch {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly file: ResolvedFile;
}

/**
 * The local paths plain prose names, in order. Code spans, fences and links are other tokens and never reach this, so a
 * path written in code stays code and a link's own label is never rewritten.
 */
export function findMarkdownFiles(text: string, files: MarkdownFilesValue): readonly MarkdownFileMatch[] {
  if (files.absolute && files.workRoot === undefined) return [];
  const matches: MarkdownFileMatch[] = [];
  for (const found of text.matchAll(PATH_RUN)) {
    const written = found[0].replace(TRAILING_PUNCTUATION, "");
    if (written === "" || written.includes("://")) continue;
    const file = resolveFile(files, written);
    if (file === undefined) continue;
    const start = found.index ?? 0;
    matches.push({ start, end: start + written.length, text: written, file });
  }
  return matches;
}

/** What a click on a local file link shows: the file, the note it could not be read, or that it is on its way. */
type FileOpen =
  | { readonly state: "loading"; readonly text: string; readonly resolved: ResolvedFile }
  | { readonly state: "ready"; readonly text: string; readonly resolved: ResolvedFile; readonly file: TicketFile }
  | { readonly state: "note"; readonly text: string; readonly message: string };

/** The note a failed read leaves: a missing or refused file is said plainly, never thrown. */
function fileNote(error: unknown): string {
  const status = typeof error === "object" && error !== null && "status" in error ? (error as { readonly status?: unknown }).status : undefined;
  if (status === 404) return "파일을 찾을 수 없습니다. Ticket이 끝났거나 작업 폴더가 사라졌을 수 있습니다.";
  if (status === 403) return "Ticket 폴더 밖의 파일이라 열 수 없습니다.";
  return `파일을 열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * A local path in prose, as the link it is: a tap reads the file through the host and shows it by its kind in a dialog
 * over the page, so the reading place stays where it was. Its label is the path as written, or a Markdown link's own
 * label; either way the dialog names the file the path points at.
 */
function MarkdownFileLink({ path, file, files, label }: { readonly path: string; readonly file: ResolvedFile; readonly files: MarkdownFilesValue; readonly label?: ReactNode }) {
  const [opened, setOpened] = useState<FileOpen>();
  const button = useRef<HTMLButtonElement>(null);
  const opening = useRef(0);
  const close = useCallback((): void => {
    opening.current += 1;
    setOpened(undefined);
    button.current?.focus();
  }, []);
  const show = (): void => {
    const token = ++opening.current;
    setOpened({ state: "loading", text: path, resolved: file });
    files.read(file.path).then(
      (read) => {
        if (token === opening.current) setOpened({ state: "ready", text: path, resolved: file, file: read });
      },
      (error: unknown) => {
        if (token === opening.current) setOpened({ state: "note", text: path, message: fileNote(error) });
      },
    );
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="file-link cursor-pointer border-0 bg-transparent p-0 font-[inherit] leading-[inherit] text-inherit underline underline-offset-2 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        onClick={show}
      >
        {label ?? path}
      </button>
      {opened === undefined ? null : <MarkdownFileDialog opened={opened} files={files} onClose={close} />}
    </>
  );
}

// The dialogs open on the page, innermost last: one Escape closes the innermost alone, and a link opened from inside an
// opened Markdown stacks over the document it came from.
const dialogStack: symbol[] = [];

/** The file a person asked to open, over the page: its own kind's viewer, and a close that gives focus back to its link. */
function MarkdownFileDialog({ opened, files, onClose }: { readonly opened: FileOpen; readonly files: MarkdownFilesValue; readonly onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState(false);
  const markdown = opened.state === "ready" && opened.file.kind === "markdown";
  useEffect(() => {
    closeButton.current?.focus();
    const mine = Symbol("file-dialog");
    dialogStack.push(mine);
    const key = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || dialogStack[dialogStack.length - 1] !== mine) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      const at = dialogStack.indexOf(mine);
      if (at !== -1) dialogStack.splice(at, 1);
    };
  }, [onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="file-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 phone:p-0"
      role="dialog"
      aria-modal="true"
      aria-label={opened.text}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-paper text-ink shadow-xl phone:rounded-none">
        <header className="flex items-center gap-2 border-b border-soft px-3 py-2">
          <code className="min-w-0 flex-1 truncate font-mono text-xs leading-auto text-mute">{opened.text}</code>
          {markdown ? (
            <button
              type="button"
              className="min-h-(--target) shrink-0 rounded-sm border border-solid border-soft px-2 text-xs text-ink"
              aria-pressed={source}
              onClick={() => setSource((shown) => !shown)}
            >
              {"\uc6d0\ubb38 \ubcf4\uae30"}
            </button>
          ) : null}
          <button ref={closeButton} type="button" className="min-h-(--target) shrink-0 rounded-sm border border-solid border-soft px-2 text-xs text-ink" onClick={onClose}>
            {"\ub2eb\uae30"}
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto">{fileBodyOf(opened, files, source)}</div>
      </div>
    </div>,
    document.body,
  );
}

/** The opened file drawn by its kind: HTML in a frame that runs no script, an image, Markdown rendered or as its own source, anything else as text. */
function fileBodyOf(opened: FileOpen, files: MarkdownFilesValue, source: boolean): ReactNode {
  if (opened.state === "loading") return <p className="m-0 p-4 text-sm text-mute" role="status">{"\ud30c\uc77c\uc744 \uc77d\ub294 \uc911\u2026"}</p>;
  if (opened.state === "note") return <p className="m-0 p-4 text-sm text-mute" role="note">{opened.message}</p>;
  const file = opened.file;
  if (file.kind === "html") return <iframe className="h-[70vh] w-full border-0 bg-white" title={opened.text} sandbox="" srcDoc={withPolicy(file.text ?? "")} />;
  if (file.kind === "image") return <div className="p-3"><img className="mx-auto block h-auto max-w-full" src={`data:${file.mime};base64,${file.data ?? ""}`} alt={opened.text} /></div>;
  if (file.kind === "video") {
    return (
      <div className="p-3">
        {/* biome-ignore lint/a11y/useMediaCaption: a Ticket's video file supplies no caption asset. */}
        <video className="mx-auto block h-auto max-w-full" controls preload="metadata" playsInline src={`data:${file.mime};base64,${file.data ?? ""}`} />
      </div>
    );
  }
  if (file.kind === "markdown" && !source) {
    const path = opened.resolved.ticket?.path ?? opened.resolved.path;
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    return (
      <div className="prose p-4">
        <MarkdownFiles.Provider value={insideFolder(files, opened.resolved.ticket?.ticketId ?? files.ticketId, folder)}>
          <Markdown text={file.text ?? ""} cacheKey={`file:${opened.resolved.ticket?.ticketId ?? ""}:${path}`} />
        </MarkdownFiles.Provider>
      </div>
    );
  }
  return <pre className="m-0 overflow-auto px-4 py-3 font-mono text-xs leading-[1.6] whitespace-pre-wrap">{file.text ?? ""}</pre>;
}

function MarkdownImage({ href, alt, title, link = true }: { readonly href: string; readonly alt: string; readonly title?: string | null; readonly link?: boolean }) {
  const files = useContext(MarkdownFiles);
  const [loaded, setLoaded] = useState<{ href: string; src?: string; error?: string }>();
  const local = useMemo(() => (files === undefined ? undefined : resolveFile(files, href)), [files, href]);
  useEffect(() => {
    if (local === undefined || files === undefined) return;
    let active = true;
    files.read(local.path).then((file) => {
      if (!active) return;
      setLoaded(file.kind === "image" && file.data !== undefined && /^image\//.test(file.mime)
        ? { href, src: `data:${file.mime};base64,${file.data}` }
        : { href, error: "Not an image" });
    }, (error: unknown) => {
      if (active) setLoaded({ href, error: error instanceof Error ? error.message : String(error) });
    });
    return () => { active = false; };
  }, [href, local, files]);
  const source = local !== undefined ? (loaded?.href === href ? loaded.src : undefined)
    : /^(https?:\/\/|data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml|bmp|x-icon)(?:;|,))/i.test(href) ? href : undefined;
  if (source === undefined) return <span className="image-note" title={loaded?.href === href ? loaded.error : undefined}>{alt || href}{local !== undefined ? " (image unavailable or loading)" : ""}</span>;
  const image = <img className="markdown-image" src={source} alt={alt} title={title ?? undefined} loading="lazy" referrerPolicy="no-referrer" style={{ maxWidth: "100%", height: "auto" }} />;
  // A thumbnail inside a link's own control draws without an anchor of its own: a button cannot hold one.
  return link ? <a className="image-link" href={source} target="_blank" rel="noopener noreferrer">{image}</a> : image;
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

type EmphasisViews = NonNullable<ContextType<typeof ProseViews>>;

/** What an inline tree is drawn with: whether images draw, whether prose links local files, and the files it reads. */
interface Views {
  readonly images: boolean;
  readonly files: MarkdownFilesValue | undefined;
  readonly linkify: boolean;
  /** Whether an image wraps itself in the link to its own source; false inside a file link's control. */
  readonly imageLink: boolean;
  /** The active live vocabulary; absent inside links, where markers stay literal source. */
  readonly emphasis: EmphasisViews | undefined;
}

/** Whether the current visual line already has actual prose (not only emphasis markers). */
interface LineState {
  hasProse: boolean;
}

/**
 * The Markdown in `text`, as elements. The caller gives it a `.prose` box; this adds no wrapper of its own. `cacheKey`
 * names the row whose text grows (`<view>:<entry id>:<entry time>`); two documents must not share one.
 */
export function Markdown({ text, cacheKey = "", streaming = false }: { readonly text: string; readonly cacheKey?: string; readonly streaming?: boolean }) {
  const files = useContext(MarkdownFiles);
  const emphasis = useContext(ProseViews);
  const blocks = storeFor(cacheKey).update(text, streaming);
  return blocks.map((block, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: top-level blocks are positional, and only the last one grows.
    <BlockView key={index} block={block} files={files} linkify={!streaming} emphasis={emphasis} />
  ));
}

const BlockView = memo(
  function BlockView({ block, files, linkify, emphasis }: { readonly block: Block; readonly files: MarkdownFilesValue | undefined; readonly linkify: boolean; readonly emphasis: EmphasisViews | undefined }) {
    return blockOf(block.token, { images: true, files, linkify, imageLink: true, emphasis });
  },
  (before, after) => before.block.raw === after.block.raw && before.files === after.files && before.linkify === after.linkify && before.emphasis === after.emphasis,
);

function blockOf(token: Token, views: Views): ReactNode {
  switch (token.type) {
    case "heading": {
      const heading = token as Tokens.Heading;
      const Tag = `h${Math.min(Math.max(heading.depth, 1), 6)}` as "h2";
      return <Tag>{inlinesOf(heading.tokens, views)}</Tag>;
    }
    case "paragraph":
      return <p>{inlinesOf((token as Tokens.Paragraph).tokens, views)}</p>;
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens === undefined ? proseOf(text.text, views) : inlinesOf(text.tokens, views);
    }
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional in the source.
        <li key={index} className={item.task ? "task-item" : firstVisible(item.tokens, views) === "marker" ? "marker-led list-none" : undefined}>
          {item.task ? <input type="checkbox" checked={Boolean(item.checked)} disabled readOnly /> : null}
          {item.tokens.map((child, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a list item's blocks are positional in the source.
            <Fragment key={at}>{blockOf(child, views)}</Fragment>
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
            <Fragment key={index}>{blockOf(child, views)}</Fragment>
          ))}
        </blockquote>
      );
    case "code":
      return <CodeBlock token={token as Tokens.Code} />;
    case "table":
      return tableOf(token as Tokens.Table, views);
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

function tableOf(table: Tokens.Table, views: Views) {
  return (
    <TableWrap>
      <table className="markdown-table">
        <thead>
          <tr>
            {table.header.map((cell, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
              <th key={index} style={{ textAlign: table.align[index] ?? undefined }}>
                {inlinesOf(cell.tokens, views)}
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
                  {inlinesOf(cell.tokens, views)}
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
  const files = useContext(MarkdownFiles);
  const emphasis = useContext(ProseViews);
  return inlinesOf(parser.Lexer.lexInline(text, parser.defaults), { images: false, files, linkify: true, imageLink: true, emphasis });
}

/**
 * Whether a text token's first visible content is a drawn emphasis marker; anything before it, even another marker's
 * text, is content. Whitespace is not visible content.
 */
function firstVisible(tokens: readonly Token[] | undefined, views: Views): "marker" | "content" | "none" {
  for (const token of tokens ?? []) {
    if (token.type === "space" || token.type === "br") continue;
    if (token.type === "list" || token.type === "blockquote" || token.type === "code" || token.type === "table" || token.type === "hr") return "content";
    if (token.type === "text" || token.type === "strong" || token.type === "em" || token.type === "del" || token.type === "paragraph" || token.type === "heading") {
      const nested = (token as { readonly tokens?: readonly Token[] }).tokens;
      if (nested !== undefined) {
        const inner = firstVisible(nested, views);
        if (inner !== "none") return inner;
        continue;
      }
      if (token.type === "text") {
        const raw = (token as Tokens.Text).text;
        if (!/\S/u.test(raw)) continue;
        const leading = leadingEmphasisMarker(raw);
        return leading !== undefined && views.emphasis?.draws(leading.body) === true ? "marker" : "content";
      }
      continue;
    }
    if (token.raw.trim() === "") continue;
    return "content";
  }
  return "none";
}

/** What the text after a piece says about the current visual line: a newline starts one, visible text fills it. */
function advanceLine(text: string, line: LineState): void {
  const rows = text.split(/\r\n|\r|\n/);
  if (rows.length > 1) line.hasProse = false;
  if (/\S/u.test(rows.at(-1) ?? "")) line.hasProse = true;
}

function inlinesOf(tokens: readonly Token[] | undefined, views: Views, line: LineState = { hasProse: false }): ReactNode {
  return tokens?.map((token, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: inline tokens are positional in the source.
    <Fragment key={index}>{inlineOf(token, views, line)}</Fragment>
  ));
}

/**
 * The inline span a prose marker is read into: `{{...}}` stays the emphasis extension's text, and plain prose is itself.
 * Only when the text names no local file is the whole span handed over at once.
 */
function proseText(text: string): ReactNode {
  return text.includes("{{") ? <ProseText text={text} /> : text;
}

/**
 * Plain prose with every local file path in it drawn as a link. A path inside a code span, a fence or a link is never
 * here to begin with, because those are other tokens.
 */
function proseWithFiles(text: string, views: Views): ReactNode {
  const files = views.files;
  const matches = views.linkify && files !== undefined ? findMarkdownFiles(text, files) : [];
  if (matches.length === 0 || files === undefined) return proseText(text);
  const pieces: ReactNode[] = [];
  let at = 0;
  for (const match of matches) {
    if (match.start > at) pieces.push(proseText(text.slice(at, match.start)));
    pieces.push(<MarkdownFileLink key={match.start} path={match.text} file={match.file} files={files} />);
    at = match.end;
  }
  if (at < text.length) pieces.push(proseText(text.slice(at)));
  return <>{pieces}</>;
}

/**
 * Prose with drawn emphasis markers: a marker before actual prose opens a line, while consecutive markers at a line's
 * start stay together with their spacing (for example `{{Done}} {{Observed}}`). Existing line breaks are tokens or
 * preserved text, and only text, code, links or other prose, never another marker, triggers a break before a marker.
 */
function proseOf(text: string, views: Views, line: LineState = { hasProse: false }): ReactNode {
  const emphasis = views.emphasis;
  if (emphasis === undefined || !text.includes("{{")) {
    advanceLine(text, line);
    return proseWithFiles(text, views);
  }
  const parts: ReactNode[] = [];
  let at = 0;
  let key = 0;
  for (const match of text.matchAll(EMPHASIS_MARKER)) {
    const [raw, body] = match;
    if (body === undefined || !emphasis.draws(body)) continue;
    const start = match.index ?? 0;
    if (start > at) {
      const before = text.slice(at, start);
      advanceLine(before, line);
      const shown = line.hasProse ? before.replace(/[ \t]+$/u, "") : before;
      if (shown !== "") parts.push(<Fragment key={`text-${key++}`}>{proseWithFiles(shown, views)}</Fragment>);
    }
    if (line.hasProse) {
      parts.push(<br key={`break-${key++}`} />);
      line.hasProse = false;
    }
    parts.push(<ProseText key={`marker-${key++}`} text={raw} />);
    at = start + raw.length;
  }
  if (at < text.length) {
    const rest = text.slice(at);
    parts.push(<Fragment key={`text-${key++}`}>{proseWithFiles(rest, views)}</Fragment>);
    advanceLine(rest, line);
  }
  return <>{parts}</>;
}

/** The Ticket file a code span or a link target names, when this body links local files at all. */
function localFile(path: string, views: Views, source: FileSource): ResolvedFile | undefined {
  if (!views.linkify || views.files === undefined || path === "") return undefined;
  return resolveFile(views.files, path, source);
}

function inlineOf(token: Token, views: Views, line: LineState): ReactNode {
  switch (token.type) {
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens === undefined ? proseOf(text.text, views, line) : inlinesOf(text.tokens, views, line);
    }
    case "escape": {
      const text = (token as Tokens.Escape).text;
      if (/\S/u.test(text)) line.hasProse = true;
      return text;
    }
    case "strong":
      return <strong>{inlinesOf((token as Tokens.Strong).tokens, views, line)}</strong>;
    case "em":
      return <em>{inlinesOf((token as Tokens.Em).tokens, views, line)}</em>;
    case "codespan": {
      // A code span that is exactly a Ticket file keeps its own text and becomes the link to that file; any other code
      // stays code, and a fenced block never reaches here.
      const text = (token as Tokens.Codespan).text;
      if (/\S/u.test(text)) line.hasProse = true;
      const file = localFile(text.trim(), views, "prose");
      return file === undefined ? <code>{text}</code> : (
        <code className="file-link-code">
          <MarkdownFileLink path={text.trim()} file={file} files={views.files as MarkdownFilesValue} />
        </code>
      );
    }
    case "del":
      return <del>{inlinesOf((token as Tokens.Del).tokens, views, line)}</del>;
    case "br":
      line.hasProse = false;
      return <br />;
    case "link": {
      const link = token as Tokens.Link;
      // A Markdown link whose target is a Ticket file opens that file; an external link keeps its own destination, and a
      // scheme that is not http stays its label alone.
      const file = SAFE_LINK.test(link.href) ? undefined : localFile(link.href.trim(), views, "link");
      // A link is already a link: a path in its label is never rewritten into another one inside it, and an image in a
      // link's label draws without an anchor of its own inside that one. Markers inside a link stay literal source.
      const label = inlinesOf(link.tokens, { ...views, linkify: false, imageLink: false, emphasis: undefined }, { hasProse: false });
      line.hasProse = true;
      return <ProseViews.Provider value={undefined}>{file !== undefined ? (
        <MarkdownFileLink path={link.href.trim()} file={file} files={views.files as MarkdownFilesValue} label={label} />
      ) : SAFE_LINK.test(link.href) ? (
        <a href={link.href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ) : (
        label
      )}</ProseViews.Provider>;
    }
    case "image": {
      const image = token as Tokens.Image;
      line.hasProse = true;
      return views.images ? <MarkdownImage href={image.href} alt={image.text} title={image.title} link={views.imageLink} /> : image.text;
    }
    case "html": {
      const raw = (token as Tokens.HTML).raw;
      if (/\S/u.test(raw)) line.hasProse = true;
      return raw;
    }
    default: {
      if (/\S/u.test(token.raw)) line.hasProse = true;
      return token.raw;
    }
  }
}

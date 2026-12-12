// What a Report's diagram has to pass before the Report is accepted: the same parse the console's renderer runs before
// it draws, applied to a picture's source and to the closed `mermaid` fences its prose carries, so a diagram nothing
// could draw is refused where its author can still fix it.
import { Marked, type Tokens } from "marked";
import { parse, PeleError } from "pele";

/** The limits the page draws with (`packages/console/src/parts/diagram.ts`); `report-pele.test.ts` holds the two together. */
export const DIAGRAM_LIMITS = { limit: 20_000, maxEdges: 500 } as const;

// The page's own Markdown options (packages/core/src/markdown-blocks.ts): a fence must fall where the page's parser puts
// one, or this would read a different fence than the one the page draws.
const markdown = new Marked();
markdown.setOptions({ gfm: true, breaks: true });

const QUOTE_EDGE_LABEL = 'quote an edge label that carries punctuation, as in A -->|"watch (new, optional)"| B';
const QUOTE_NODE_LABEL = 'write a node label carrying punctuation in quotes, as in A["y (z)"]';
const ESCAPE_QUOTE = 'write a quote mark inside an edge label as #quot;, as in A -->|say #quot;hi#quot;| B';

/** Why the page's renderer would refuse this source, or `undefined` when it draws. */
export function diagramSourceProblem(source: string): string | undefined {
  try {
    parse(source, DIAGRAM_LIMITS);
    return undefined;
  } catch (error) {
    return reasonOf(error);
  }
}

/** The first closed mermaid fence in this Markdown that the page could not draw, or `undefined`. */
export function diagramFenceProblem(text: string): string | undefined {
  let problem: string | undefined;
  markdown.walkTokens(markdown.lexer(text), (token) => {
    if (problem !== undefined || token.type !== "code") return;
    const fence = token as Tokens.Code;
    if (codeLanguage(fence) !== "mermaid" || !fenceClosed(fence.raw)) return;
    const reason = diagramSourceProblem(fence.text);
    if (reason !== undefined) problem = `a mermaid fence ${reason}`;
  });
  return problem;
}

/** A fence's language is the first word of its info string. */
function codeLanguage(token: Tokens.Code): string | undefined {
  return token.lang?.trim().split(/\s+/)[0] || undefined;
}

/** Whether a fence's closing marker is its raw text's last line: an open fence is drawn as text, not as a diagram. */
function fenceClosed(raw: string): boolean {
  const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
  if (!marker) return false;
  const lastLine = raw.replace(/\n+$/, "").split("\n").pop() ?? "";
  return lastLine.trim() === marker;
}

// The parser says what it wanted where it stopped: a closing pipe is an edge label, a closing bracket a node's shape.
// The fix named below follows that, so a hint never sends an author after a cause the source does not have.
function reasonOf(error: unknown): string {
  if (!(error instanceof PeleError)) return `cannot be drawn: ${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim()}`;
  if (error.code === "unsupported-diagram") return "names no diagram type: start it with one, such as `flowchart LR`";
  const detail = error.message.split("\n").pop()?.trim() ?? "";
  const [line = ""] = error.snippet.split("\n");
  return `does not parse (line ${error.line}) on \`${line.trim()}\`: ${detail}${hintFor(detail)}`;
}

function hintFor(detail: string): string {
  const tokens = /^Expecting (.*), got '([^']*)'$/.exec(detail);
  const expected = tokens?.[1];
  const got = tokens?.[2];
  if (expected === undefined) return "";
  const inEdgeLabel = expected.includes("'PIPE'");
  if (inEdgeLabel && (got === "PS" || got === "SQS" || got === "DIAMOND_START")) return `; ${QUOTE_EDGE_LABEL}`;
  if (inEdgeLabel && got === "STR") return `; ${ESCAPE_QUOTE}`;
  if (/'(?:PE|SQE|DIAMOND_STOP)'/.test(expected) && got === "PS") return `; ${QUOTE_NODE_LABEL}`;
  return "";
}

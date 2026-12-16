// Present live views at delivery without changing stored text.
import { viewRenderer } from "@pivot/extension-api/render";
import { parse, postprocess, preprocess } from "micromark";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";

const labels = { ok: "성공", fail: "실패", attention: "주의", consequence: "영향", work: "작업", ownership: "소유", context: "맥락" };

/** Plain text for prose and ordered semantic trees. */
export function textViews(catalogs: unknown) {
  return viewRenderer<string>(catalogs, ({ role, level }, content) => {
    const text = typeof content === "string" ? content : content.map(item => role === "list" ? `- ${item}` : item).join("\n");
    if (!level) return text;
    return role === "prose" ? `[${text}]` : `${labels[level]} — ${text}`;
  });
}

/** Keep Markdown byte for byte outside prose, including reference definitions and both halves of a link. */
export function messageText(text: string, catalogs: unknown): string {
  if (!text.includes("{{")) return text;
  // No catalog still reads Pivot's own fallback markers as their plain label; declared words stay as written.
  const { prose } = textViews(catalogs);
  const parser = parse({ extensions: [gfmAutolinkLiteral()] });
  const events = postprocess(parser.document().write(preprocess()(text, undefined, true)));
  let protectedDepth = 0;
  let start = 0;
  let result = "";
  for (const [event, token] of events) {
    if (token.type === "link" || token.type === "image" || token.type === "literalAutolink") protectedDepth += event === "enter" ? 1 : -1;
    if (protectedDepth || event !== "enter" || token.type !== "data") continue;
    result += text.slice(start, token.start.offset) + prose(text.slice(token.start.offset, token.end.offset)).join("");
    start = token.end.offset;
  }
  return result + text.slice(start);
}

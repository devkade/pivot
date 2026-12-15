// The policy a Ticket's HTML document carries wherever the console shows it: an empty-sandbox frame that runs no
// script, inside markup that loads nothing either. Both are the viewer's promise (#180/#226), not the file's.
const FILE_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;

/**
 * A document carrying the policy that confines it. The policy goes right after the doctype and before every other byte: a
 * `<meta>` policy covers only the markup that follows it, and looking for the document's own `<head>` to insert it into is
 * fooled by a `<header>` or a comment that spells `<head>`, which leaves the policy where a browser ignores it and the
 * document free to load what it likes (#421). The doctype stays first, so the document keeps its standards mode, and the
 * parser reads a leading `<meta>` into the head it makes for it, which is what makes the policy apply at all.
 */
export function withPolicy(html: string): string {
  const at = insertionPoint(html);
  return html.slice(0, at) + FILE_POLICY + html.slice(at);
}

const WHITESPACE = /[\t\n\f\r ]/;

/**
 * Where the policy goes: right after the doctype, before every other byte. Whitespace and a comment may legally come
 * before a doctype and neither is content, so they stay in front of the policy; a document whose doctype cannot be placed
 * this way keeps the policy as its first byte instead, which costs its standards mode but never its confinement.
 */
function insertionPoint(html: string): number {
  // Only ASCII whitespace is skipped, because that is all the parser skips: any other space-like character is content, and
  // a doctype after it is ignored, which would leave the policy in the body where its policy counts for nothing. A leading
  // byte order mark is stripped as the stream is read, so it may stay in front of the policy too.
  let at = html.startsWith("\ufeff") ? 1 : 0;
  for (;;) {
    while (at < html.length && WHITESPACE.test(html[at] ?? "")) at += 1;
    if (!html.startsWith("<!--", at)) break;
    const end = commentEnd(html, at + 4);
    if (end === -1) return 0;
    at = end;
  }
  const doctype = /^<!doctype[^>]*>/i.exec(html.slice(at));
  return doctype === null ? 0 : at + doctype[0].length;
}

/**
 * The index after a comment's close, read as a browser reads one: `-->`, then `--!>`, and at once for `<!-->` and
 * `<!--->`. A comment read as longer than the parser read it would leave the policy behind content the parser had already
 * opened, so each of those ends the comment here too.
 */
function commentEnd(html: string, from: number): number {
  if (html.startsWith(">", from)) return from + 1;
  if (html.startsWith("->", from)) return from + 2;
  const dash = html.indexOf("-->", from);
  const bang = html.indexOf("--!>", from);
  if (dash === -1) return bang === -1 ? -1 : bang + 4;
  if (bang === -1 || dash < bang) return dash + 3;
  return bang + 4;
}

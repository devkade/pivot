// What the Markdown renderer draws: GFM structure, CJK emphasis, safe links, inline images and no raw HTML.
// The page renders elements, not an HTML string, so these tests read the real component's server-rendered HTML.
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { after, test } from "node:test";
import type * as MarkdownModule from "../src/parts/markdown.tsx";
import { closeLoader, load } from "./tree.ts";

const markdown = await load<typeof MarkdownModule>("parts/markdown.tsx");
after(closeLoader);
const render = (text: string): string => renderToStaticMarkup(createElement(markdown.Markdown, { text }));

test("raw HTML, quotes and ampersands in prose, headings, quotes and lists are text", () => {
  const html = render('<img src=x onerror=alert(1)> & "q"');
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;q&quot;/);
  for (const source of ["# <script>x</script>", "> <script>x</script>", "- <script>x</script>", "1. <script>x</script>"]) {
    assert.doesNotMatch(render(source), /<script/i, source);
  }
});

test("a code span and a fenced block hold their text as it is, formats and tags included", () => {
  const html = render("`<b>*a*</b>` and **x**");
  assert.match(html, /<code>&lt;b&gt;\*a\*&lt;\/b&gt;<\/code> and <strong>x<\/strong>/);
  const block = render("```html\n<script>alert(1)</script>\n**no**\n```");
  assert.match(block, /<span class="code-lang">html<\/span>/);
  assert.match(block, /<button class="copy" type="button">복사<\/button>/);
  const code = block.replace(/<[^>]*>/g, "");
  assert.match(code, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(code, /\*\*no\*\*/);
});

test("a link is opened only for http, https or mailto, in a new tab, with its destination escaped", () => {
  assert.doesNotMatch(render("[x](javascript:alert(1))"), /<a /, "javascript: is not a link");
  const quoted = render('[x](https://a.test/?q="onmouseover=alert(1))');
  assert.doesNotMatch(quoted, / onmouseover=/, "a quote in the destination cannot start an attribute");
  assert.match(quoted, /href="https:\/\/a\.test\/\?q=&quot;onmouseover=alert\(1\)"/);
  assert.match(quoted, /target="_blank"/);
  assert.match(quoted, /rel="noopener noreferrer"/);
  const tagged = render("[x](https://a.test/'><script>)");
  assert.doesNotMatch(tagged, /<script/i);
  assert.doesNotMatch(render("[x](./relative)"), /<a /, "a relative destination stays text");
});

test("a link's label is Markdown, but its destination never becomes one", () => {
  assert.match(render("[**bold** `code`](https://a.test/p)"), /<a href="https:\/\/a\.test\/p"[^>]*><strong>bold<\/strong> <code>code<\/code><\/a>/);
  assert.match(render("[x](https://a.test/**b**)"), /href="https:\/\/a\.test\/\*\*b\*\*"/);
  assert.match(render("[x](https://a.test/a_b_c) and _em_"), /<a [^>]*>x<\/a> and <em>em<\/em>/);
});

test("a GFM table sits in a sideways-scrolling wrapper with its header and cells", () => {
  const html = render(["| a | b | c | d | e | f | g | h |", "| --- | --- | --- | --- | --- | --- | --- | --- |", "| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |"].join("\n"));
  assert.match(html, /<div class="tablewrap"><table class="markdown-table">/);
  assert.match(html, /<thead><tr><th[^>]*>a<\/th>/);
  assert.match(html, /<td>8<\/td><\/tr><\/tbody>/);
});

test("nested lists, a fence inside a list, an ordered list's start and a task list keep their structure", () => {
  const nested = render("- one\n  - two\n");
  assert.match(nested, /<ul><li>one<ul><li>two<\/li><\/ul><\/li><\/ul>/);
  const fenced = render("- item\n\n  ```ts\n  const a = 1;\n  ```\n");
  assert.match(fenced, /<li><p>item<\/p><div class="code-block" data-lang="ts">/);
  assert.match(render("5. five\n6. six\n"), /<ol start="5"><li>five<\/li><li>six<\/li><\/ol>/);
  const tasks = render("- [x] done\n- [ ] todo\n");
  assert.equal((tasks.match(/type="checkbox"/g) ?? []).length, 2);
  assert.match(tasks, /checked=""/);
});

test("tilde and four-backtick fences, strikethrough and a bare URL are GFM", () => {
  assert.match(render("~~~py\nprint(1)\n~~~\n"), /<span class="code-lang">py<\/span>/);
  assert.match(render("````md\n```\ninner\n```\n````\n"), /<span class="code-lang">md<\/span>/);
  assert.match(render("~~gone~~"), /<del>gone<\/del>/);
  assert.match(render("https://a.test/path"), /<a href="https:\/\/a\.test\/path"[^>]*>https:\/\/a\.test\/path<\/a>/);
});

test("Korean bold closes up to the following particle", () => {
  assert.match(render("**압축(compaction)**은 문맥을 줄인다"), /<strong>압축\(compaction\)<\/strong>은 문맥을 줄인다/);
  assert.match(render("**이 별표는 강조 표시로 인식되지 않고 그대로 표시됩니다(이 괄호 때문에)**이 문장 때문에."), /<strong>이 별표는/);
});

test("HTTP(S) and image data URLs draw inline, with safe links and no referrer", () => {
  for (const src of ["https://a.test/d.png", "http://a.test/d.png", "data:image/png;base64,aGVsbG8="]) {
    const html = render(`![a diagram](${src} "Diagram")`);
    assert.match(html, /<img class="markdown-image"/);
    assert.ok(html.includes(`src="${src}"`));
    assert.match(html, /alt="a diagram" title="Diagram"/);
    assert.match(html, /referrerPolicy="no-referrer"/);
  }
});

test("unsafe image URLs and local paths never load directly in the browser", () => {
  for (const src of ["javascript:alert(1)", "data:text/html;base64,eA==", "file:///tmp/shot.png", "//a.test/shot.png", "/tmp/shot.png", "../shot.png", "mailto:x@example.test"]) {
    assert.doesNotMatch(render(`![x](${src})`), /<(?:img|a) /, src);
  }
});

test("a mermaid fence is marked for the diagram step and shows its source meanwhile", () => {
  const html = render("```mermaid\nflowchart LR\n  A --> B\n```");
  assert.match(html, /data-lang="mermaid"/);
  assert.match(html, /data-diagram="mermaid"/);
  assert.match(html, /flowchart LR\n\s{2}A --&gt; B/);
});

const renderStreaming = (text: string, cacheKey = `stream:${text}`): string => renderToStaticMarkup(createElement(markdown.Markdown, { text, cacheKey, streaming: true }));

test("an answer still being written draws the marker it has not closed yet as what it will be", () => {
  assert.match(renderStreaming("Here is **bold"), /<strong>bold<\/strong>/);
  assert.match(renderStreaming("Use *it and _it"), /<em>it<\/em>/);
  assert.match(renderStreaming("a ~~gone"), /<del>gone<\/del>/);
  assert.match(renderStreaming("run `pnpm test"), /<code>pnpm test<\/code>/);
});

test("a committed answer keeps a marker that never closed as text", () => {
  assert.doesNotMatch(render("Here is **bold"), /<strong>/);
  assert.match(render("Here is **bold"), /\*\*bold/);
  assert.doesNotMatch(render("run `pnpm test"), /<code>pnpm test<\/code>/);
  assert.match(render("run `pnpm test"), /`pnpm test/);
});

test("an open fence is a code block while it streams, with no closing marker invented inside it", () => {
  for (const html of [renderStreaming("```ts\nconst a = 1"), render("```ts\nconst a = 1")]) {
    assert.match(html, /data-lang="ts"/);
    assert.match(html, /const a = 1/);
    assert.doesNotMatch(html, /```/);
  }
});

test("a marker a finished answer would not close stays literal while streaming", () => {
  assert.doesNotMatch(renderStreaming("2 ** 3 = 8"), /<strong>/);
  assert.doesNotMatch(renderStreaming("read_entries and write_entries"), /<em>/);
  assert.doesNotMatch(renderStreaming("escape \\*\\*not bold"), /<strong>/);
});

test("a streamed answer closes its marker when the answer writes it, and leaves no stray one", () => {
  const key = "stream:grow";
  assert.match(renderStreaming("Here is **bol", key), /<strong>bol<\/strong>/);
  assert.match(renderStreaming("Here is **bold** and `co", key), /<strong>bold<\/strong> and <code>co<\/code>/);
  const done = "Here is **bold** and `code`";
  assert.equal(renderStreaming(done, key), render(done), "the finished answer draws as its committed entry");
});

test("an open fence inside a quote or a list draws as code, and no marker lands in its text", () => {
  for (const text of ["> ```ts\n> const a = 1", "- ```ts\n  const a = 1"]) {
    const html = renderStreaming(text);
    assert.match(html, /const a = 1/, text);
    assert.doesNotMatch(html, /```/, text);
  }
  assert.match(renderStreaming("> ```ts\n> const a = 1"), /<blockquote[\s\S]*code-block/, "the quote keeps its code block");
  // An indented code block's ticks are its text: the scan must not add a closer to what the person copies.
  const indented = "    ```ts\n    const a = 1";
  assert.equal(renderStreaming(indented), render(indented));
});

test("code text shaped like a list and a fence never closes the fence or gains a marker", () => {
  // Inside an open fence, `- ```` is code, not a closing fence; the lines after it must stay literal, so no provisional
  // emphasis marker may be appended to what the person reads and copies.
  const text = "```js\nconst a = 1;\n- ```\n**not bold";
  const html = renderStreaming(text);
  assert.equal(html, render(text), "the open fence draws as its committed code, with no invented closer");
  assert.match(html, /\*\*not bold/, "the code keeps its own text");
  assert.doesNotMatch(html, /<strong>/, "no synthetic marker lands in the code");
});

test("a single asterisk opens italics while it streams, and its closer ends it", () => {
  const key = "stream:star";
  assert.match(renderStreaming("Use *it", key), /<em>it<\/em>/, "an unfinished single-asterisk span draws as italics");
  assert.equal(renderStreaming("Use *it*", key), render("Use *it*"), "its closer ends it at the committed rendering");
});

test("a literal emphasis run inside inline code adds no closer", () => {
  const code = "a `**literal` b";
  assert.equal(renderStreaming(code, "stream:code"), render(code), "the closed code span keeps its text");
  assert.doesNotMatch(renderStreaming(code, "stream:code"), /\*\*b/, "no marker lands after the closed code span");
});

test("nested emphasis whose closers arrive together is seen as closed, so no marker is added", () => {
  const done = "**outer *inner***";
  assert.equal(markdown.trailingMarker(done), undefined, "the run closes both openers");
  assert.equal(renderStreaming(done), render(done), "a finished nesting draws as its committed text");
  assert.match(renderStreaming(done), /<strong>outer <em>inner<\/em><\/strong>/);
  const key = "stream:nested";
  assert.match(renderStreaming("**outer *in", key), /<em>in<\/em>/, "the inner opener alone still draws provisionally");
  assert.equal(renderStreaming(done, key), render(done), "and the growth ends at the committed rendering");
});

test("a closing fence that arrives in pieces is trimmed; an open fence is not highlighted", () => {
  const partial = render("```ts\nconst a = 1\n``");
  assert.match(partial, /const a = 1/);
  assert.doesNotMatch(partial, /``/);
  assert.doesNotMatch(partial, /sh__token/, "an open fence has no highlighting");
  const closed = render("```ts\nconst a = 1;\n```");
  assert.match(closed, /sh__token--keyword[^>]*>const</);
  assert.match(closed, /sh__token--identifier[^>]*>a</);
});

// A Ticket's file written in answer or Report prose is a link. Main's conversation knows only absolute paths under the
// instance's ticket root; a Ticket's own body also knows relative paths, resolved inside its folder.
const ROOT = "/srv/pivot/tickets";
const TICKET = "abcdef0123456789";
const ticketScope = markdown.ticketFiles(async () => ({ path: "demo/index.html", kind: "html", mime: "text/html", text: "<p>x</p>" }), { ticketId: TICKET, workRoot: ROOT });
const mainScope = markdown.mainFiles(async () => ({ path: "demo/index.html", kind: "html", mime: "text/html", text: "<p>x</p>" }), ROOT);

const renderIn = (text: string, files: typeof ticketScope): string =>
  renderToStaticMarkup(createElement(markdown.MarkdownFiles.Provider, { value: files }, createElement(markdown.Markdown, { text })));

test("a Ticket-relative path in a Ticket's prose is a link; Main leaves the same words as text", () => {
  for (const written of ["demo/index.html", "./demo/index.html", "shots/shot.png", "README.md"]) {
    assert.match(renderIn(`see ${written} for the result`, ticketScope), new RegExp(`<button[^>]*class="file-link[^"]*"[^>]*>${written.replace(/[.]/g, "\\.")}</button>`), written);
  }
  const main = renderIn("see demo/index.html for the result", mainScope);
  assert.doesNotMatch(main, /file-link/, "Main's conversation has no Ticket to resolve a relative path in");
  assert.match(main, /see demo\/index\.html for the result/);
});

test("an absolute path under the instance's ticket root is a link in Main and in a Ticket, and nothing else is", () => {
  const path = `${ROOT}/${TICKET}/demo/index.html`;
  assert.match(renderIn(`the page is ${path} .`, mainScope), /<button[^>]*class="file-link[^"]*"[^>]*>[^<]*demo\/index\.html<\/button>/);
  assert.match(renderIn(`the page is ${path} .`, ticketScope), /class="file-link/);
  assert.doesNotMatch(renderIn(`the secret is /etc/hosts and /tmp/notes.md`, ticketScope), /file-link/, "an absolute path outside the root stays text");
  assert.doesNotMatch(renderIn(`the other ticket is ${ROOT}/0123456789abcdef/demo/index.html`, ticketScope), /file-link/, "a Ticket reads only its own folder");
  assert.doesNotMatch(renderIn("Node.js is not a file and 1.2/3.4 is no path", ticketScope), /file-link/);
  assert.doesNotMatch(renderIn("a climb out ../secret.md stays text", ticketScope), /file-link/);
});

test("a Ticket file written in a code span or as a relative Markdown link opens too, with its own text kept", () => {
  // #304's two formatted acceptance forms: a code span naming the path, and a relative Markdown link in a Report.
  const code = renderIn("run `demo/index.html` now", ticketScope);
  assert.match(code, /<code class="file-link-code"><button[^>]*class="file-link[^"]*"[^>]*>demo\/index\.html<\/button><\/code>/);
  const spanAbsolute = renderIn(`open \`${ROOT}/${TICKET}/demo/index.html\``, mainScope);
  assert.match(spanAbsolute, /<code class="file-link-code"><button[^>]*class="file-link[^"]*"[^>]*>/);
  assert.doesNotMatch(renderIn("run `demo/index.html` now", mainScope), /file-link/, "Main has no Ticket to resolve a relative code span in");

  const linked = renderIn("[the demo](demo/index.html)", ticketScope);
  assert.match(linked, /<button[^>]*class="file-link[^"]*"[^>]*>the demo<\/button>/);
  assert.doesNotMatch(linked, /<a /);
  assert.doesNotMatch(renderIn("[the demo](demo/index.html)", mainScope), /file-link/, "a relative link in Main stays its label");
  assert.match(renderIn("[the demo](demo/index.html)", mainScope), /the demo/);
  assert.doesNotMatch(renderIn("[x](javascript:alert(1))", ticketScope), /file-link/, "a scheme that is not a file is never opened");
  assert.doesNotMatch(renderIn("[x](file:///etc/hosts)", ticketScope), /file-link/, "a file: URL is never a local file link");
});

test("an image inside a file link's label draws without a second control inside the link", () => {
  const html = renderIn("[![a shot](https://example.org/shot.png)](demo/index.html)", ticketScope);
  assert.match(html, /<button[^>]*class="file-link[^"]*"[^>]*><img class="markdown-image"[^>]*src="https:\/\/example\.org\/shot\.png"/);
  assert.doesNotMatch(html, /<a /, "no anchor sits inside the file link's button");
  assert.match(renderIn("![a shot](https://example.org/shot.png)", ticketScope), /<a class="image-link" href="https:\/\/example\.org\/shot\.png"/, "a standalone image keeps its own link");
});

test("a fenced block and a link's own label are never rewritten", () => {
  const fenced = renderIn("```\ncat demo/index.html\n```", ticketScope);
  assert.doesNotMatch(fenced, /file-link/);
  assert.match(fenced, /cat demo\/index\.html/);
  const linked = renderIn("[demo/index.html](https://example.org/x)", ticketScope);
  assert.match(linked, /<a href="https:\/\/example\.org\/x"[^>]*>demo\/index\.html<\/a>/);
  assert.doesNotMatch(linked, /file-link/);
  const url = renderIn("https://example.org/demo/index.html", ticketScope);
  assert.match(url, /<a href="https:\/\/example\.org\/demo\/index\.html"[^>]*>/);
  assert.doesNotMatch(url, /file-link/);
});

test("a relative path resolves against the opened document's folder, and an absolute one names its Ticket and path", () => {
  const absolute = `${ROOT}/${TICKET}/demo/index.html`;
  assert.deepEqual(markdown.resolveFile(mainScope, absolute), { path: absolute, ticket: { ticketId: TICKET, path: "demo/index.html" } });
  assert.deepEqual(markdown.resolveFile(ticketScope, "demo/index.html"), { path: "demo/index.html", ticket: { ticketId: TICKET, path: "demo/index.html" } });
  const inside = markdown.ticketFiles(async () => ({ path: "", kind: "text", mime: "text/plain" }), { ticketId: TICKET, workRoot: ROOT, base: "docs" });
  assert.deepEqual(markdown.resolveFile(inside, "notes.md"), { path: "docs/notes.md", ticket: { ticketId: TICKET, path: "docs/notes.md" } });
  assert.equal(markdown.resolveFile(mainScope, "demo/index.html"), undefined, "Main has no Ticket to resolve against");
  assert.equal(markdown.resolveFile(ticketScope, `${ROOT}/0123456789abcdef/demo/index.html`), undefined);
  const found = markdown.findMarkdownFiles("see (demo/index.html), then shots/shot.png.", ticketScope);
  assert.deepEqual(found.map((match) => match.text), ["demo/index.html", "shots/shot.png"], "sentence punctuation is not part of the path");
});

test("prose with no file links renders as it did before", () => {
  const text = "A **plain** answer with `code`, https://example.org/x and [a link](https://example.org/y).";
  assert.equal(renderIn(text, ticketScope), render(text));
});

test("an autolink URL and a bare URL are links in either scope, and a scheme that is not http stays text", () => {
  for (const files of [mainScope, ticketScope]) {
    assert.match(renderIn("<https://example.org/x>", files), /<a href="https:\/\/example\.org\/x"[^>]*>/);
    assert.match(renderIn("<https://example.org/x>", files), /target="_blank"/);
  }
  assert.doesNotMatch(renderIn("[x](javascript:alert(1))", ticketScope), /<a /);
  assert.doesNotMatch(renderIn("[x](javascript:alert(1))", ticketScope), /file-link/);
});

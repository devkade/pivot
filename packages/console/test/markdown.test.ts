// The assistant's text is the one place the page assigns HTML (`dangerouslySetInnerHTML`): everything is escaped first,
// and a link's destination or a code span is text even when it holds the characters other formats use.
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderMarkdown } from "../src/parts/markdown.ts";

test("raw HTML, quotes and ampersands in prose, headings, quotes and lists are text", () => {
  assert.equal(renderMarkdown('<img src=x onerror=alert(1)> & "q"'), "<p>&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;</p>");
  for (const source of ["# <script>x</script>", "> <script>x</script>", "- <script>x</script>", "1. <script>x</script>"]) {
    assert.doesNotMatch(renderMarkdown(source), /<script/i, source);
  }
});

test("a code span and a fenced block hold their text as it is, formats and tags included", () => {
  assert.equal(renderMarkdown("`<b>*a*</b>` and **x**"), "<p><code>&lt;b&gt;*a*&lt;/b&gt;</code> and <strong>x</strong></p>");
  const block = renderMarkdown("```html\n<script>alert(1)</script>\n**no**\n```");
  assert.match(block, /<code>&lt;script&gt;alert\(1\)&lt;\/script&gt;\n\*\*no\*\*<\/code>/);
  assert.doesNotMatch(block, /<script|<strong>/);
});

test("only an http(s) destination becomes a link, and its quote or tag characters cannot leave the attribute", () => {
  assert.equal(renderMarkdown("[x](javascript:alert(1))"), "<p>[x](javascript:alert(1))</p>");
  const quoted = renderMarkdown('[x](https://a.test/?q="onmouseover=alert(1))');
  assert.match(quoted, /^<p><a href="https:\/\/a\.test\/\?q=&quot;onmouseover=alert\(1" target="_blank" rel="noopener noreferrer">x<\/a>\)<\/p>$/);
  const tagged = renderMarkdown("[x](https://a.test/'><script>)");
  assert.doesNotMatch(tagged, /<script/);
  assert.match(tagged, /href="https:\/\/a\.test\/&#39;&gt;&lt;script&gt;"/);
});

test("emphasis marks inside a link destination stay in the destination; the label keeps its own", () => {
  assert.equal(renderMarkdown("[x](https://a.test/**b**)"), '<p><a href="https://a.test/**b**" target="_blank" rel="noopener noreferrer">x</a></p>');
  assert.equal(renderMarkdown("[x](https://a.test/_a_)"), '<p><a href="https://a.test/_a_" target="_blank" rel="noopener noreferrer">x</a></p>');
  assert.equal(renderMarkdown("[**bold** `code`](https://a.test/p)"), '<p><a href="https://a.test/p" target="_blank" rel="noopener noreferrer"><strong>bold</strong> <code>code</code></a></p>');
  assert.equal(renderMarkdown("[x](https://a.test/a_b_c) and _em_"), '<p><a href="https://a.test/a_b_c" target="_blank" rel="noopener noreferrer">x</a> and <em>em</em></p>');
});

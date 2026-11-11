import assert from "node:assert/strict";
import { test } from "node:test";

// The page's modules are plain ES modules the browser loads unbuilt; node imports the same files.
const load = (name: string): Promise<Record<string, Function>> => import(new URL(`../src/static/${name}`, import.meta.url).href) as Promise<Record<string, Function>>;

const { renderMarkdown } = await load("markdown.js");
const { toolSummary, prettyArgs, shortPath } = await load("tools.js");
const { abbreviate, buildRows, cacheHitRate, contextTone, contextUsePercent, formatContext, formatCost, formatPrice, formatUsage, nextLevel, TICKET_SECTION: RAW_TICKET_SECTION } = await load("model.js");
const TICKET_SECTION = RAW_TICKET_SECTION as unknown as Record<string, string>;

interface Entry {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly text: string;
  readonly tool?: string;
  readonly args?: string;
  readonly callId?: string;
  readonly isError?: boolean;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: number };
}

const entry = (parts: Partial<Entry> & { kind: string; id: string }): Entry => ({ at: 1, text: "", ...parts }) as Entry;

test("markdown escapes every tag and attribute a model could write", () => {
  const html = renderMarkdown("<script>alert(1)</script>\n\n<img src=x onerror=\"alert(1)\">");
  assert.ok(!html.includes("<script"), "no script tag survives");
  assert.ok(!html.includes("<img"), "no img tag survives");
  assert.ok(html.includes("&lt;script&gt;"), "the text is shown escaped instead");
  assert.ok(html.includes("onerror=&quot;alert(1)&quot;") || html.includes("onerror="), "the attribute text is inert");
  assert.ok(!/<[a-z]+ [^>]*onerror/i.test(html), "no element carries an onerror attribute");
});

test("markdown links only http and https, with rel=noopener", () => {
  const safe = renderMarkdown("[docs](https://example.com/a)");
  assert.match(safe, /<a href="https:\/\/example\.com\/a" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  const unsafe = renderMarkdown("[x](javascript:alert(1)) and [y](data:text/html,hi)");
  assert.ok(!unsafe.includes("<a "), "a javascript: or data: link stays plain text");
  assert.ok(unsafe.includes("javascript:alert(1)"), "its text is still readable");
});

test("markdown renders code fences with a copy button, plus inline code, headings, lists and quotes", () => {
  const html = renderMarkdown("# Title\n\nsome `code` and **bold**\n\n- one\n- two\n\n1. first\n\n> quoted\n\n```js\nconst x = 1 < 2;\n```");
  assert.ok(html.includes("<h2>Title</h2>"));
  assert.ok(html.includes("<code>code</code>") && html.includes("<strong>bold</strong>"));
  assert.ok(html.includes("<ul><li>one</li><li>two</li></ul>"));
  assert.ok(html.includes("<ol><li>first</li></ol>"));
  assert.ok(html.includes("<blockquote>quoted</blockquote>"));
  assert.ok(html.includes('<button class="copy" type="button" data-copy>copy</button>'));
  assert.ok(html.includes("const x = 1 &lt; 2;"), "code bodies are escaped too");
});

test("a tool summary says what each Pivot tool did, and falls back to key=value", () => {
  const summary = (tool: string, args: unknown): string => toolSummary(tool, JSON.stringify(args));
  assert.equal(summary("bash", { command: "ls -la\nsecond line" }), "$ ls -la");
  assert.equal(summary("read", { path: "/Users/someone/src/pivot/README.md" }), "~/src/pivot/README.md");
  assert.equal(summary("write", { path: "/home/someone/a.txt" }), "~/a.txt");
  assert.equal(summary("edit", { file_path: "/tmp/b.ts" }), "/tmp/b.ts");
  assert.equal(summary("create_ticket", { title: "write hello.txt", brief: "long brief" }), "write hello.txt");
  assert.equal(summary("create_ticket", { brief: "write hello.txt\nand more" }), "write hello.txt");
  assert.equal(summary("deliver", { ticketId: "tk-1", text: "go on" }), "ticket tk-1");
  assert.equal(summary("reply", { text: "on it\nsecond" }), "on it");
  assert.equal(summary("report", { state: "ready", text: "done\nmore" }), "ready: done");
  assert.equal(summary("progress", { step: "reading the code" }), "reading the code");
  for (const tool of ["stop_ticket", "retry_ticket", "read_ticket"]) assert.equal(summary(tool, { ticketId: "tk-9" }), "ticket tk-9");
  assert.equal(summary("find_tickets", { text: "deploy", status: ["working"] }), 'text=deploy status=["working"]');
  assert.equal(summary("list_tickets", { limit: 5 }), "limit=5");
  assert.equal(summary("unknown_tool", { a: 1, b: "two words" }), "a=1 b=two words");
  assert.equal(toolSummary("bash", '{"command":"ls -la","timeout":5...'), "$ ls -la", "a call whose arguments the core cut still gets its line");
  assert.equal(toolSummary("report", '{"state":"ready","text":"Fixed: times are local now and the rest of t...'), "ready: Fixed: times are local now and the rest of t...");
  assert.equal(toolSummary("bash", "not json at all"), "not json at all", "arguments that hold no field at all are shown as they came");
  assert.equal(shortPath("/Users/someone/x"), "~/x");
});

test("arguments are pretty JSON when they parse and raw with a truncated flag when they do not", () => {
  assert.deepEqual(prettyArgs('{"a":1}'), { text: '{\n  "a": 1\n}', truncated: false, pretty: true });
  const cut = prettyArgs('{"a":"bbb...');
  assert.equal(cut.pretty, false, "a cut object is never re-printed as whole JSON");
  assert.equal(cut.truncated, true);
  assert.equal(cut.text, '{"a":"bbb...');
});

test("the row model pairs a call with its result by call id, even out of order", () => {
  const { rows } = buildRows([
    entry({ id: "1", kind: "trigger", text: "hello" }),
    entry({ id: "2.0", kind: "tool_call", tool: "bash", args: '{"command":"ls"}', callId: "c1" }),
    entry({ id: "2.1", kind: "tool_call", tool: "bash", args: '{"command":"pwd"}', callId: "c2" }),
    entry({ id: "3", kind: "tool_result", tool: "bash", text: "/home", callId: "c2" }),
  ]);
  const steps = rows.find((row: { kind: string }) => row.kind === "steps") as { items: { callId: string; status: string; result?: { text: string } }[] };
  assert.equal(steps.items.length, 2, "a result folds into its call, never its own row");
  assert.equal(steps.items[0]!.status, "running", "the call with no result yet is running");
  assert.equal(steps.items[1]!.status, "done");
  assert.equal(steps.items[1]!.result!.text, "/home");
});

test("without call ids a result closes the oldest open call of the same tool", () => {
  const { rows } = buildRows([
    entry({ id: "2.0", kind: "tool_call", tool: "bash", args: '{"command":"ls"}' }),
    entry({ id: "2.1", kind: "tool_call", tool: "read", args: '{"path":"/a"}' }),
    entry({ id: "3", kind: "tool_result", tool: "read", text: "file body" }),
    entry({ id: "4", kind: "tool_result", tool: "bash", text: "listing" }),
  ]);
  const items = (rows[0] as { items: { tool: string; status: string; result?: { text: string } }[] }).items;
  assert.equal(items.length, 2);
  assert.equal(items[0]!.result!.text, "listing", "the bash result went to the bash call, not the newest call");
  assert.equal(items[1]!.result!.text, "file body");
});

test("a call is marked failed only when the core said isError", () => {
  const { rows } = buildRows([
    entry({ id: "1.0", kind: "tool_call", tool: "bash", args: "{}", callId: "a" }),
    entry({ id: "2", kind: "tool_result", tool: "bash", text: "Error: no such file", callId: "a" }),
    entry({ id: "3.0", kind: "tool_call", tool: "read", args: "{}", callId: "b" }),
    entry({ id: "4", kind: "tool_result", tool: "read", text: "nope", callId: "b", isError: true }),
  ]);
  const items = (rows[0] as { items: { status: string }[] }).items;
  assert.equal(items[0]!.status, "done", "text that reads like an error is not red");
  assert.equal(items[1]!.status, "error");
});

test("runs of calls and thinking fold into one steps row, and thinking alone stays its own row", () => {
  const { rows, working } = buildRows([
    entry({ id: "1", kind: "trigger", text: "do it" }),
    entry({ id: "2.0", kind: "thinking", text: "weighing it" }),
    entry({ id: "2.1", kind: "assistant", text: "on it" }),
    entry({ id: "2.2", kind: "tool_call", tool: "bash", args: '{"command":"ls"}', callId: "c1" }),
    entry({ id: "3", kind: "tool_result", tool: "bash", text: "ok", callId: "c1" }),
    entry({ id: "4.0", kind: "tool_call", tool: "read", args: '{"path":"/a"}', callId: "c2" }),
    entry({ id: "5", kind: "assistant", text: "done" }),
  ]);
  assert.deepEqual(
    rows.map((row: { kind: string }) => row.kind),
    ["user", "thinking", "assistant", "steps", "assistant"],
  );
  assert.equal((rows[3] as { items: unknown[] }).items.length, 2, "the two calls of one run share a steps row");
  assert.equal(working, true, "the newest call has no result yet");
});

test("a result whose call is older than the page still shows its output", () => {
  const { rows } = buildRows([entry({ id: "9", kind: "tool_result", tool: "bash", text: "late", callId: "gone" })]);
  const items = (rows[0] as { items: { status: string; result: { text: string } }[] }).items;
  assert.equal(items[0]!.status, "done");
  assert.equal(items[0]!.result.text, "late");
});

test("a divider row appears only before an assistant row whose model or thinking level changed", () => {
  const { rows } = buildRows([
    entry({ id: "1", kind: "assistant", text: "one", model: "p/a", thinkingLevel: "high" }),
    entry({ id: "2", kind: "assistant", text: "two", model: "p/a", thinkingLevel: "high" }),
    entry({ id: "3", kind: "assistant", text: "three", model: "p/b", thinkingLevel: "max" }),
  ]);
  assert.deepEqual(
    rows.map((row: { kind: string }) => row.kind),
    ["assistant", "assistant", "divider", "assistant"],
    "the unchanged second response draws no divider; the third, which changed both fields, does",
  );
  assert.equal((rows[2] as { text: string }).text, "model a \u2192 b \u00b7 thinking high \u2192 max");
});

test("a divider names only the field that changed", () => {
  const { rows } = buildRows([
    entry({ id: "1", kind: "assistant", text: "one", model: "p/a", thinkingLevel: "high" }),
    entry({ id: "2", kind: "assistant", text: "two", model: "p/a", thinkingLevel: "max" }),
  ]);
  assert.equal((rows[1] as { text: string }).text, "thinking high \u2192 max", "the model did not change, so it is not named");
});

test("the first assistant response in a conversation never draws a divider", () => {
  const { rows } = buildRows([entry({ id: "1", kind: "assistant", text: "one", model: "p/a", thinkingLevel: "high" })]);
  assert.deepEqual(
    rows.map((row: { kind: string }) => row.kind),
    ["assistant"],
    "nothing to compare against yet",
  );
});

test("the cache hit rate and the context use percentage compute from usage against a fixed window", () => {
  const usage = { input: 400, output: 100, cacheRead: 600, cacheWrite: 0, totalTokens: 1100, cost: 0.02 };
  assert.equal(cacheHitRate(usage), 60, "600 / (400 + 600) = 60%");
  assert.equal(contextUsePercent(usage, 2000), 50, "(400 + 600) / 2000 = 50%");
  assert.equal(contextUsePercent(usage, undefined), undefined, "an unknown window is omitted, not guessed");
  assert.equal(cacheHitRate({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 }), 0, "no tokens at all is 0%, not NaN");
});

test("counts abbreviate the way a footer reads: 278k, 17M, and one decimal under ten", () => {
  assert.equal(abbreviate(0), "0");
  assert.equal(abbreviate(999), "999", "below a thousand stays exact");
  assert.equal(abbreviate(1000), "1.0k");
  assert.equal(abbreviate(59000), "59k");
  assert.equal(abbreviate(278000), "278k");
  assert.equal(abbreviate(1_000_000), "1.0M");
  assert.equal(abbreviate(17_000_000), "17M");
  assert.equal(abbreviate(9_950_000), "10M", "rounding past ten drops the decimal rather than printing 9.95");
  assert.equal(abbreviate(Number.NaN), "0", "a missing count never prints NaN");
});

test("the status line reads input, output, cache, hit rate, cost and the share of a known window", () => {
  const usage = { input: 278000, output: 88000, cacheRead: 17_000_000, cacheWrite: 59000, totalTokens: 17_366_000, cost: 0.8471 };
  assert.equal(formatUsage(usage), "\u2191278k \u219388k R17M W59k");
  assert.equal(formatCost(usage.cost), "$0.847", "three decimals, the granularity a footer shows");
  assert.equal(formatContext(26, 1_000_000), "26.0%/1.0M", "the share and the window it is a share of");
  assert.equal(formatContext(26.04, 200_000), "26.0%/200k");
});

test("the context percentage crosses into the warning tone above 70% and the error tone above 90%", () => {
  assert.equal(contextTone(50), undefined);
  assert.equal(contextTone(70), undefined, "70 itself is not yet the warning tone");
  assert.equal(contextTone(71), "warn");
  assert.equal(contextTone(90), "warn", "90 itself is not yet the error tone");
  assert.equal(contextTone(91), "err");
});

test("a model's price per million tokens reads as $in/$out, rounded to at most two decimals", () => {
  assert.equal(formatPrice({ input: 3, output: 15 }), "$3/$15");
  assert.equal(formatPrice({ input: 0.15, output: 0.6 }), "$0.15/$0.6");
  assert.equal(formatPrice({ input: 3.005, output: 0 }), "$3.01/$0", "rounded, not truncated");
});

test("the thinking level cycle wraps, skips nothing to cycle, and recovers from a level the list does not hold", () => {
  assert.equal(nextLevel(["off", "low", "high"], "low"), "high");
  assert.equal(nextLevel(["off", "low", "high"], "high"), "off", "wraps to the first");
  assert.equal(nextLevel(["off", "low", "high"], "max"), "off", "a level not in the list wraps to the first too");
  assert.equal(nextLevel(["off"], "off"), undefined, "one level alone is nothing to cycle to");
  assert.equal(nextLevel(undefined, "off"), undefined, "no levels at all");
});

test("the sidebar split table maps every Ticket status to exactly one section", () => {
  const IN_FLIGHT = ["working", "attention", "blocked", "idle", "faulted"];
  const FINISHED = ["completed", "dropped", "stopped"];
  for (const status of IN_FLIGHT) assert.equal(TICKET_SECTION[status], "inFlight", status);
  for (const status of FINISHED) assert.equal(TICKET_SECTION[status], "finished", status);
  assert.equal(Object.keys(TICKET_SECTION).length, IN_FLIGHT.length + FINISHED.length, "every status maps, and only those statuses");
});

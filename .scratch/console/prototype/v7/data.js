// Fake data for prototype v5. Everything here is simulated; nothing reaches Pivot.
// Times are simulated minutes after 09:00. A Ticket script is a list of [delay, action]: the delay is in minutes after
// the previous step. A question or a review blocks the script until a person (or Main) answers it.

export const BASE = new Date(2026, 10, 25, 9, 0, 0).getTime();
const EXEC = { model: "anthropic/claude-sonnet-5-5", thinkingLevel: "medium" };
export const MAIN_MODEL = { model: "anthropic/claude-opus-5-5", thinkingLevel: "medium" };

// --- tiny DSL for Executor entries -------------------------------------------------------------------------------
const say = (text) => ({ e: [{ kind: "assistant", text, ...EXEC }] });
const think = (text) => ({ e: [{ kind: "thinking", text }] });
const fromMain = (text) => ({ e: [{ kind: "user", text, tag: "from Main" }] });
const call = (tool, args, result, isError = false) => ({ e: [{ kind: "tool_call", tool, args: JSON.stringify(args) }, { kind: "tool_result", tool, text: result, isError }] });
const prog = (step) => call("progress", { step }, "ok");
const term = (...lines) => ({ term: lines });
const report = (state, body) => ({ e: [{ kind: "report", text: `[report ticket] state: ${state}; reply in thread\n${body}` }] });

export const HOSTS = { central: "Mac mini", node: "MacBook" };

// --- Tickets -----------------------------------------------------------------------------------------------------
export const TICKETS = {
  "T-101": {
    title: "Console reconnects after a host restart",
    host: "central",
    start: 1,
    cwd: "~/.pivot/agent/tickets/T-101/work",
    files: [["NOTES", "T-101-notes"]],
    steps: [
      [0, fromMain("Brief: when the host restarts, an open console page must reconnect by itself and resume the transcript without duplicate lines. Done when: (1) an open page recovers without reload after the host is SIGKILLed and restarted, (2) no duplicate transcript lines after the stream resumes, (3) unit tests cover the backoff.")],
      [0, think("The follow socket closes on restart and nothing reopens it. I need the reconnect path in follow.ts and the entry id the stream resumes from, so resumed lines are not drawn twice.")],
      [1, call("read", { path: "/Users/devkade/src/pivot/packages/console/src/follow.ts" }, "export function follow(url, onEntry) {\n  const socket = connect(url);\n  socket.onmessage = (event) => onEntry(JSON.parse(event.data));\n  socket.onclose = () => {};\n}")],
      [0, call("read", { path: "/Users/devkade/src/pivot/packages/console/src/socket.ts" }, "export function connect(url) {\n  return new WebSocket(url);\n}")],
      [1, prog("reconnect with backoff, resume from the last entry id")],
      [1, call("edit", { path: "/Users/devkade/src/pivot/packages/console/src/follow.ts", oldText: "socket.onclose = () => {};", newText: "socket.onclose = () => retry(lastId);" }, "Applied 1 edit (+7 -1)")],
      [0, call("edit", { path: "/Users/devkade/src/pivot/packages/console/src/follow.test.ts", oldText: "", newText: "test(\"no duplicate after resume\", …)" }, "Applied 1 edit (+2 -1)")],
      [1, term("$ npm test -w @pivot/console -- follow", "", "> @pivot/console@0.9.0 test", "> node --test src/follow.test.ts", "")],
      [0, call("bash", { command: "npm test -w @pivot/console -- follow" }, "✔ reconnects after close (412 ms)\n✔ backs off 0.5 s, 1 s, 2 s … 8 s\n✔ resumes from the last entry id\n✔ no duplicate after resume\n✔ stops after dispose\n✔ keeps one socket per page\nℹ tests 6  pass 6  fail 0")],
      [0, term("✔ reconnects after close (412 ms)", "✔ backs off 0.5 s, 1 s, 2 s … 8 s", "✔ resumes from the last entry id", "✔ no duplicate after resume", "✔ stops after dispose", "✔ keeps one socket per page", "ℹ tests 6  pass 6  fail 0", "")],
      [1, say("Reconnect now backs off from **0.5 s to 8 s** and resumes from the last entry id the page saw, so resumed lines are not drawn twice.\n\n| Check | Result |\n|---|---|\n| `follow.test.ts` | 6 passed, 0 failed |\n| restart journey | not run |\n\nI did not run the restart journey: the unit test covers a closed socket, not a real host restart.")],
      [1, report("ready", "Reconnect with backoff and resume from the last entry id. Unit tests pass; the restart journey was not run.")],
      [0, { review: {
        topic: "review: reconnect after a host restart",
        summary: "Reconnect backs off 0.5 s → 8 s and resumes from the last entry id. Two files changed: [diff +10 −3](pane:diff/T-101) · [terminal](pane:term/T-101)",
        criteria: [
          ["Open page recovers without reload after the host is SIGKILLed and restarted", "met", "Not run: the verify-pivot restart journey was skipped; only the unit test covers reconnect", true],
          ["No duplicate transcript lines after the stream resumes", "met", "`follow.test.ts` \"no duplicate after resume\" passed"],
          ["Unit tests cover the backoff", "met", "`follow.test.ts`: 6 passed, 0 failed"],
        ],
        sendBack: "Run the verify-pivot restart journey; a closed socket in a unit test is not a host restart.",
      } }],
    ],
    sendBack: [
      [0, prog("running the verify-pivot restart journey")],
      [1, term("$ node .agents/skills/verify-pivot/scripts/journey.ts restart-host", "journey restart-host · central (Mac mini)", "  start host ………………… ok   1.9 s", "  open console page …… ok   0.6 s", "  SIGKILL host ……………… ok", "  restart host ……………… ok   2.2 s", "  page reconnects ………… ok   3.1 s (backoff 0.5, 1, 2)", "  transcript duplicates  0", "journey passed in 12.4 s", "")],
      [0, call("bash", { command: "node .agents/skills/verify-pivot/scripts/journey.ts restart-host" }, "journey passed in 12.4 s\npage reconnects: ok (3.1 s)\ntranscript duplicates: 0")],
      [1, say("The restart journey passed: the page reconnected **3.1 s** after the host came back, with no duplicate lines.")],
      [0, report("ready", "Restart journey passed (12.4 s); unit tests pass.")],
      [0, { review: {
        topic: "review round 2: the restart journey ran",
        summary: "The restart journey now ran. Same diff as before: [diff +10 −3](pane:diff/T-101) · [terminal](pane:term/T-101)",
        criteria: [
          ["Open page recovers without reload after the host is SIGKILLed and restarted", "met", "verify-pivot `restart-host` passed in 12.4 s; reconnect after 3.1 s"],
          ["No duplicate transcript lines after the stream resumes", "met", "journey: 0 duplicates; `follow.test.ts` passed"],
          ["Unit tests cover the backoff", "met", "`follow.test.ts`: 6 passed, 0 failed"],
        ],
        sendBack: "",
      } }],
    ],
    done: "T-101 is closed as done. The console reconnects after a host restart; the journey and the unit tests both pass.",
  },

  "T-102": {
    title: "Summarize ADL lecture 9: attention and memory",
    host: "central",
    start: 1.5,
    cwd: "~/.pivot/agent/tickets/T-102/work",
    files: [],
    steps: [
      [0, fromMain("Brief: summarize ADL lecture 9 (attention and memory) for exam review. Source: courses/adl/lecture-09.pdf. Put the result in the vault next to lecture 8.")],
      [1, call("read", { path: "/Users/devkade/src/pkm/Kadisian/1_project/KHU26-4-2/adl/lecture-09.pdf" }, "41 slides · 6,812 words\n1 Why attention · 2 Scaled dot-product · 3 Multi-head · 4 Memory networks · 5 Transformers recap")],
      [1, think("Two study formats fit this lecture: a one-page outline or question-and-answer cards. The brief says 'for exam review' but not which format, and lecture 8 has no summary to copy.")],
      [1, { ask: {
        topic: "lecture 9 summary format",
        question: "Which format should the lecture 9 summary take?",
        context: "The Executor read all **41 slides** (five sections). Lecture 8 has no summary to copy the format from.",
        why: "Main could not answer: it is a study-format preference, and neither the brief nor your vault rules decide it.",
        options: ["One-page outline", "Q&A flashcards", "Both, outline first"],
      } }],
      [2, call("write", { path: "/Users/devkade/src/pkm/Kadisian/1_project/KHU26-4-2/adl/lecture-09-summary.md", content: "# ADL 9 …" }, "Wrote 2,140 bytes")],
      [1, say("The summary is in the vault: [lecture-09-summary.md](pane:file/adl-09). Five sections, one table of the attention variants and a diagram of the memory read.")],
      [0, { done: "T-102 is done: the lecture 9 summary is in the vault, [lecture-09-summary.md](pane:file/adl-09)." }],
    ],
  },

  "T-105": {
    title: "Caption every figure in report.pdf",
    host: "central",
    start: 3.5,
    cwd: "~/.pivot/agent/tickets/T-105/work",
    files: [],
    steps: [
      [0, fromMain("Brief: every figure in report.pdf gets a caption, in the same style as the rest of the report. Done when each figure has a caption and the PDF builds.")],
      [1, call("read", { path: "/Users/devkade/src/pkm/Kadisian/1_project/KHU26-4-2/report/report.tex" }, "12 figures · 8 captioned · 4 without a caption: 3.1, 3.2, 3.3, 3.4")],
      [2, { self: {
        question: "Which caption style: sentence case or title case, and does the figure number come first?",
        answer: "Sentence case, number first: *Figure 3.2. Attention weights over input tokens.*",
        reason: "Your vault rules fix it ([vault rules](pane:file/vault-rules), line 3), and figures 1.1–2.4 already follow it.",
        alternatives: ["Title case, number first"],
      } }],
      [1, call("edit", { path: "/Users/devkade/src/pkm/Kadisian/1_project/KHU26-4-2/report/report.tex", oldText: "\\includegraphics{fig-3-2}", newText: "\\caption{Attention weights over input tokens.}" }, "Applied 4 edits (+4 -0)")],
      [1, term("$ latexmk -pdf report.tex", "Latexmk: applying rule 'pdflatex'...", "This is pdfTeX, Version 3.141592653-2.6-1.40.27", "(./report.tex  [1] [2] [3] [4] [5] [6] [7] [8] [9] [10] [11] [12] )", "Output written on report.pdf (12 pages, 1,284,112 bytes).", "Latexmk: All targets (report.pdf) are up-to-date", "")],
      [0, call("bash", { command: "latexmk -pdf report.tex" }, "Output written on report.pdf (12 pages, 1,284,112 bytes).")],
      [1, call("bash", { command: "pdftoppm -png -f 7 -l 7 report.pdf fig-3-2" }, "fig-3-2.png 1200×640")],
      [1, report("ready", "4 captions added; report.pdf builds (12 pages).")],
      [0, { done: "T-105 is done: all **12** figures have a caption and `report.pdf` builds.\n\n| Figure | Caption |\n|---|---|\n| 3.1 | Scaled dot-product attention. |\n| 3.2 | Attention weights over input tokens. |\n| 3.3 | Multi-head attention with four heads. |\n| 3.4 | Memory read and write over six steps. |\n\nPage 7 as built: [fig-3-2.png](pane:image/fig-3-2) · [diff +4](pane:diff/T-105)" }],
    ],
  },

  "T-108": {
    title: "Bench the durable store against bench-6",
    host: "node",
    start: 1,
    cwd: "~/.pivot/agent/tickets/T-108/work",
    files: [["brief", "T-108-brief"]],
    steps: [
      [0, fromMain("Brief: run the durable store bench on the node and compare with bench-6. See [brief](pane:file/T-108-brief).")],
      [1, call("read", { path: "/Users/devkade/src/pivot/bench/results.csv" }, "run,date,load_rps,minutes,p50_ms,p99_ms\nbench-5,2026-11-12,200,10,4.1,31.0\nbench-6,2026-11-19,200,10,3.8,27.5")],
      [1, think("bench-6 ran at 200 rps for 10 minutes. The brief says compare, so I should probably keep the load, but doubling it would show headroom.")],
      [1, { self: {
        question: "Which load for this run: the same as bench-6, or double it?",
        answer: "The same as bench-6: **200 rps for 10 minutes**.",
        reason: "The brief says \"compare with bench-6\" ([brief](pane:file/T-108-brief), line 4), and `bench/results.csv` has bench-6 at 200 rps. A different load would not compare.",
        alternatives: ["Double it: 400 rps"],
      } }],
      [1, term("$ npm run bench -w @pivot/durable -- --rps 200 --minutes 10", "bench-7 · node (MacBook) · 200 rps · 10 min", "")],
      [0, call("bash", { command: "npm run bench -w @pivot/durable -- --rps 200 --minutes 10" }, "")],
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((m) => [1, term(`  min ${String(m).padStart(2)}  ${(200 * 60 * m).toLocaleString("en-US").padStart(7)} writes  p50 ${(3.1 + (m % 3) * 0.1).toFixed(1)} ms  p99 ${(21 + (m % 4) * 1.3).toFixed(1)} ms`)]),
      [0, term("bench-7 done: p50 3.2 ms · p99 22.9 ms · 0 errors", "")],
      [1, call("bash", { command: "node bench/plot.ts bench-6 bench-7 > out/latency.png" }, "out/latency.png 1200×700")],
      [1, say("bench-7 is faster than bench-6 at the same load. The latency plot: [latency.png](pane:image/bench-latency).")],
      [0, { done: "T-108 is done: at the same load as bench-6, the store is faster at both percentiles.\n\n| Run | Load | p50 | p99 | Errors |\n|---|---:|---:|---:|---:|\n| bench-6 | 200 rps | 3.8 ms | 27.5 ms | 0 |\n| bench-7 | 200 rps | 3.2 ms | 22.9 ms | 0 |\n\n```mermaid\nflowchart LR\n  L[200 rps load] --> S[(durable store)]\n  S --> W[WAL fsync]\n  W --> R[results.csv: bench-7]\n  R --> P[latency.png]\n```\n\n[latency.png](pane:image/bench-latency) · [results.csv diff](pane:diff/T-108) · [terminal](pane:term/T-108)" }],
    ],
  },
};

// --- the global Main conversation's own script --------------------------------------------------------------------
export const MAIN_SCRIPT = [
  [0, { user: "Three things today: the console should reconnect after the host restarts; summarize ADL lecture 9; and bench the durable store on the node against bench-6." }],
  [0.2, { mainCalls: [["create_ticket", { title: "Console reconnects after a host restart", host: "central" }, "T-101 created"], ["create_ticket", { title: "Summarize ADL lecture 9: attention and memory", host: "central" }, "T-102 created"], ["create_ticket", { title: "Bench the durable store against bench-6", host: "node" }, "T-108 created"]] }],
  [0.3, { main: "Started three Tickets:\n\n| Ticket | Host | Work |\n|---|---|---|\n| T-101 | central · Mac mini | Console reconnects after a host restart |\n| T-102 | central · Mac mini | ADL lecture 9 summary |\n| T-108 | node · MacBook | Durable store bench against bench-6 |\n\nWhen an Executor asks something, I answer it myself if the brief, the repo or an earlier answer of yours settles it, and I say so here with the reason. Everything else comes to you.\n\n```mermaid\nflowchart LR\n  E[Executor asks] --> M{Settled?}\n  M -- yes --> A[Main answers here]\n  M -- no --> Y[Needs you]\n  A -.-> R[You may reconsider]\n```\n\nThe whole path, direct intervention included: [who answers an Executor's question](pane:mermaid/ticket-flow)." }],
  [3, { user: "Also caption every figure in report.pdf, same style as the rest." }],
  [3.2, { mainCalls: [["create_ticket", { title: "Caption every figure in report.pdf", host: "central" }, "T-105 created"]] }],
  [3.3, { main: "T-105 is on it, on central." }],
];

// --- files (rendered markdown panes) ------------------------------------------------------------------------------
export const FILES = {
  "adl-09": {
    name: "lecture-09-summary.md",
    path: "~/src/pkm/Kadisian/1_project/KHU26-4-2/adl/lecture-09-summary.md",
    tid: "T-102",
    text: "# ADL 9: attention and memory\n\n## 1. Why attention\nA fixed-size context vector forgets long inputs. Attention lets each output step look at every input step and weigh it.\n\n## 2. Scaled dot-product\nScores are `q · k / sqrt(d)`; a softmax turns them into weights over the values. The `sqrt(d)` keeps the softmax from saturating as `d` grows.\n\n## 3. Variants\n\n| Variant | Query from | Keys and values from | Used in |\n|---|---|---|---|\n| Self-attention | the sequence | the same sequence | encoders |\n| Cross-attention | the decoder | the encoder output | translation |\n| Multi-head | h projections | h projections | transformers |\n\n## 4. Memory networks\nAn external memory is read by attention and written by a learned gate.\n\n```mermaid\nflowchart LR\n  Q[query] --> S[scores over memory slots]\n  S --> W[softmax weights]\n  W --> R[read vector]\n  R --> O[output]\n```\n\n## 5. Exam points\n- Why divide by `sqrt(d)`\n- Self versus cross-attention: where the keys come from\n- What a memory write gate decides",
  },
  "T-108-brief": {
    name: "brief.md",
    path: "~/.pivot/agent/tickets/T-108/brief.md",
    tid: "T-108",
    text: "# T-108: bench the durable store\n\nRun the durable store bench on the node (MacBook).\n\nCompare with bench-6.\n\nAppend the run to `bench/results.csv` as bench-7 and plot p50 and p99 against bench-6.",
  },
  "vault-rules": {
    name: "kadisian-vault-conventions.md",
    path: "~/.omp-cataly/archive/dori-memory/reference/kadisian-vault-conventions.md",
    tid: "T-105",
    text: "# Vault conventions\n\n- Captions are sentence case, number first: *Figure 3.2. Attention weights over input tokens.*\n- Frontmatter keeps type, status, title, aliases, publish, tags, created, modified.\n- Timestamps are KST.",
  },
  "T-101-notes": {
    name: "NOTES.md",
    path: "~/.pivot/agent/tickets/T-101/work/NOTES.md",
    tid: "T-101",
    text: "# T-101 notes\n\n- The follow socket had no close handler: a host restart left the page silent.\n- Resume uses the last entry id the page drew; the server already accepts `?after=`.\n- Backoff: 0.5 s, 1 s, 2 s, 4 s, 8 s, then 8 s.",
  },
};

// --- images ---------------------------------------------------------------------------------------------------------
export const IMAGES = {
  "bench-latency": { name: "latency.png", src: "assets/bench-latency.png", tid: "T-108", path: "~/src/pivot/bench/out/latency.png", size: "1200×700", by: "bash · node bench/plot.ts" },
  "fig-3-2": { name: "fig-3-2.png", src: "assets/fig-3-2.png", tid: "T-105", path: "~/src/pkm/Kadisian/1_project/KHU26-4-2/report/fig-3-2.png", size: "1200×640", by: "bash · pdftoppm, page 7" },
};

// --- diffs ----------------------------------------------------------------------------------------------------------
export const DIFFS = {
  "T-101": [
    { path: "packages/console/src/follow.ts", hunks: [{ old: 1, new: 1, lines: [
      " import { connect } from \"./socket.ts\";",
      "+import { backoff } from \"./backoff.ts\";",
      " ",
      " export function follow(url, onEntry) {",
      "-  const socket = connect(url);",
      "+  let lastId;",
      "+  const open = () => {",
      "+    const socket = connect(lastId ? `${url}?after=${lastId}` : url);",
      "+    socket.onmessage = (event) => { const entry = JSON.parse(event.data); lastId = entry.id; onEntry(entry); };",
      "+    socket.onclose = () => backoff.next(open);",
      "+  };",
      "+  open();",
      "-  socket.onmessage = (event) => onEntry(JSON.parse(event.data));",
      " }",
    ] }] },
    { path: "packages/console/src/follow.test.ts", hunks: [{ old: 40, new: 40, lines: [
      " test(\"resumes from the last entry id\", async () => {",
      "   const page = await openFollow();",
      "-  // TODO: duplicates",
      "+  await page.restart();",
      "+  assert.equal(page.duplicates(), 0, \"no duplicate after resume\");",
      " });",
    ] }] },
  ],
  "T-105": [
    { path: "report/report.tex", hunks: [{ old: 212, new: 212, lines: [
      " \\begin{figure}[t]",
      "   \\includegraphics[width=\\linewidth]{fig-3-1}",
      "+  \\caption{Scaled dot-product attention.}",
      " \\end{figure}",
      " \\begin{figure}[t]",
      "   \\includegraphics[width=\\linewidth]{fig-3-2}",
      "+  \\caption{Attention weights over input tokens.}",
      " \\end{figure}",
    ] }, { old: 241, new: 243, lines: [
      "   \\includegraphics[width=\\linewidth]{fig-3-3}",
      "+  \\caption{Multi-head attention with four heads.}",
      " \\end{figure}",
      "   \\includegraphics[width=\\linewidth]{fig-3-4}",
      "+  \\caption{Memory read and write over six steps.}",
    ] }] },
  ],
  "T-108": [
    { path: "bench/results.csv", hunks: [{ old: 1, new: 1, lines: [
      " run,date,load_rps,minutes,p50_ms,p99_ms",
      " bench-5,2026-11-12,200,10,4.1,31.0",
      " bench-6,2026-11-19,200,10,3.8,27.5",
      "+bench-7,2026-11-25,200,10,3.2,22.9",
    ] }] },
  ],
};

// --- a diagram that exists only as a pane --------------------------------------------------------------------------
export const DIAGRAMS = {
  "ticket-flow": { title: "Who answers an Executor's question", source: "flowchart LR\n  P[Person] -- message --> M[Main]\n  M -- brief --> E[Executor]\n  E -- question --> M\n  M -- settled by the brief, repo or an earlier answer --> A[Main answers in the Main chat]\n  M -- not settled --> Q[Needs-you card]\n  Q -- your answer --> M\n  P -. last resort .-> E" },
};

// --- v5: what the floating form windows list ------------------------------------------------------------------------
export const MODELS = [
  { group: "Pi login · anthropic", items: [
    { id: "anthropic/claude-opus-5-5", role: "Main", thinking: "medium", ctx: "1M", price: "$5 / $25 per M" },
    { id: "anthropic/claude-sonnet-5-5", role: "Executor", thinking: "medium", ctx: "1M", price: "$3 / $15 per M" },
  ] },
  { group: "opencodex key · from Pi", items: [
    { id: "opencodex/combo/deepseek-v4.1-flash", role: "helpers", thinking: "high", ctx: "256k", price: "$0.3 / $1.2 per M" },
    { id: "opencodex/zai/glm-5.3-flash", role: "unused", thinking: "high", ctx: "200k", price: "$0.4 / $1.6 per M" },
  ] },
];
export const SKILLS = [
  { id: "verify-pivot", what: "Run the host, core, messenger or Executor journey a change reaches", used: 14 },
  { id: "programming", what: "Code and tests in .ts, .py, .rs, .go", used: 31 },
  { id: "debugging", what: "Diagnose a runtime failure, test a hypothesis, verify the fix", used: 6 },
  { id: "kadisian-vault", what: "Vault frontmatter, KST timestamps, the report log", used: 9 },
  { id: "verify-codebase", what: "Size, tangles and verification branches before and after a change", used: 3 },
  { id: "re0-memo", what: "Record what a build or a complaint taught before the next attempt", used: 2 },
];
// A Ticket a person creates from the New Ticket form runs this short generic script.
export const NEW_TICKET_STEPS = (brief) => [
  [0, { e: [{ kind: "user", text: `Brief: ${brief}`, tag: "from Main" }] }],
  [0.5, { e: [{ kind: "thinking", text: "Reading the brief and the files it names before changing anything." }] }],
  [1, { e: [{ kind: "tool_call", tool: "progress", args: JSON.stringify({ step: "reading the brief" }) }, { kind: "tool_result", tool: "progress", text: "ok" }] }],
  [2, { e: [{ kind: "assistant", text: "Started. I will report when there is something to judge.", model: "anthropic/claude-sonnet-5-5", thinkingLevel: "medium" }] }],
];

// What the transcript draws, at each level, without a browser: `tree.ts` expands the real row components into plain
// nodes. Structure and visibility are what a fold bug lives in, so this is where the design's assertions sit: no
// pixels, no driver, the real renderer.

import assert from "node:assert/strict";
import fc from "fast-check";
import { after, test } from "node:test";
import { createElement } from "react";
import { cardsFor, createActions } from "../src/state/actions/index.ts";
import type * as TicketHeadModule from "../src/parts/ticket-head.tsx";
import type * as TranscriptModule from "../src/parts/transcript.tsx";
import { createStore, initialState, MAIN } from "../src/state/store.ts";
import { buildRows, defaultLevel, type Entry, entry, toggleFold, workedTurn } from "./kit.ts";
import { reportKind, reportKindLabel, reportKindWord } from "../src/state/model.ts";
import { classes, closeLoader, draw as drawTree, type Fake, load, mount, only, tagged, walk } from "./tree.ts";

const transcript = await load<typeof TranscriptModule>("parts/transcript.tsx");
const ticketHead = await load<typeof TicketHeadModule>("parts/ticket-head.tsx");
after(closeLoader);

interface DrawOptions {
  readonly overrides?: Map<string, string>;
  readonly runningRowId?: string;
  readonly onToggle?: (id: string, role: string | undefined, kind: string) => void;
  readonly cards?: Map<string, boolean>;
  readonly onCard?: (id: string, open: boolean) => void;
  readonly role?: string;
  /** Draw every row at this level, as if each had been clicked to it. */
  readonly level?: "folded" | "lines";
  /** The Ticket's open question ids, as the conversation reads them from the Ticket list. */
  readonly openQuestions?: (ticketId: string | undefined) => readonly string[] | undefined;
  /** The Ticket's open question records, for a question a Report carried before Interviews existed. */
  readonly ticketQuestions?: (ticketId: string | undefined) => readonly { readonly id?: string; readonly reportSeq?: number; readonly text?: string; readonly blocking?: boolean; readonly askedAt: number }[] | undefined;
  readonly ticketNames?: ReadonlyMap<string, { readonly title?: string; readonly displayId?: string }>;
  readonly onOpenReport?: (ticketId: string, seq: number) => void;
  /** Who answers here, as the conversation passes it: Main in Main's view, the Ticket's Executor in its own. */
  readonly speaker?: { readonly name: string; readonly kind: "you" | "main" | "executor" };
  /** How a Main question's answer is sent. */
  readonly sendMain?: (text: string) => Promise<boolean>;
}

/** Builds the rows with `buildRows` and draws them with the real `RowList`, exactly as the conversation does. */
function draw(entries: readonly Entry[], options: DrawOptions = {}) {
  const { rows, element } = rowList(entries, options);
  return { rows, root: drawTree(element) };
}

function rowList(entries: readonly Entry[], options: DrawOptions = {}) {
  const built = buildRows(entries, { role: options.role ?? "main", groups: true });
  const element = createElement(transcript.RowList, {
    rows: built.rows,
    overrides: options.overrides ?? new Map(options.level === undefined ? [] : built.rows.map((row) => [row.key ?? row.id, options.level as string])),
    runningRowId: built.runningRowId,
    onToggle: (id, role, kind) => options.onToggle?.(id, role, kind),
    cards: options.cards ?? new Map(),
    onCard: (id, open) => options.onCard?.(id, open),
    openQuestions: options.openQuestions ?? (() => undefined),
    ticketQuestions: options.ticketQuestions ?? (() => undefined),
    answerInterview: async () => undefined,
    newAnswerId: () => "test-answer",
    sendMain: options.sendMain ?? (async () => false),
    ...(options.ticketNames === undefined ? {} : { ticketNames: options.ticketNames }),
    ...(options.onOpenReport === undefined ? {} : { onOpenReport: options.onOpenReport }),
    ...(options.speaker === undefined ? {} : { speaker: options.speaker }),
  });
  return { rows: built.rows, element };
}

/** One turn: a thought, then three tool calls, the last of which failed. */
const TURN = [
  entry({ id: "1.0", kind: "thinking", text: "Let me check the fold rules again\nsecond line of the same thought" }),
  entry({ id: "1.1", kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "grep -rn fold packages" }) }),
  entry({ id: "2", kind: "tool_result", tool: "bash", callId: "c1", text: "12 matches" }),
  entry({ id: "1.2", kind: "tool_call", tool: "read", callId: "c2", args: JSON.stringify({ path: "/tmp/test-project/x.ts" }) }),
  entry({ id: "3", kind: "tool_result", tool: "read", callId: "c2", text: "const a = 1;" }),
  entry({ id: "1.3", kind: "tool_call", tool: "bash", callId: "c3", args: JSON.stringify({ command: "sqlite3 pivot.sqlite 'select kind'" }) }),
  entry({ id: "4", kind: "tool_result", tool: "bash", callId: "c3", isError: true, text: "Error: no such table: entries\n  at Database.prepare" }),
];

test("Main folded: one line per run, and it still says the counts and the error, but no thought's text", () => {
  const { root, rows } = draw(TURN);
  assert.equal(rows.length, 1);
  assert.equal(tagged(root, "steps-body").length, 0, "a folded run builds no body at all");
  const head = only(root, "steps-head");
  assert.match(head.textContent, /4단계 · 도구 3개 · 사고 1개/, "the counts are on the line, not only in a preview");
  assert.match(head.textContent, /bash에서 오류 1건/, "the error is named at the collapsed level");
  assert.match(head.textContent, /Error: no such table: entries/, "and its own first output line, so it is never only a count");
  assert.doesNotMatch(root.textContent, /Let me check the fold rules/, "a folded run shows no thought's text");
  assert.equal(head.getAttribute("aria-expanded"), "false");
  assert.equal(head.getAttribute("data-row-key"), undefined, "the key belongs to the run, not its head");
  assert.equal(only(root, "steps").getAttribute("data-row-key"), "1.0");
});

test("a folded run says what it did and how long it took: the edits, the commands, the span", () => {
  const { root } = draw(workedTurn);
  const head = only(root, "steps-head");
  assert.match(head.textContent, /5단계 · 도구 5개/, "the counts stay first, as they were");
  assert.match(head.textContent, /파일 2개 편집/, "two files edited, counted as files");
  assert.match(head.textContent, /명령 2개/, "two commands run");
  assert.match(head.textContent, /소요 2분 9초/, "and what it took, from the first step to the last");
  assert.equal(tagged(root, "steps-body").length, 0, "still one folded line: the numbers never open the run");
});

test("a run that edited nothing and ran nothing keeps one line and no empty counts", () => {
  const { root } = draw([
    entry({ id: "r1", kind: "tool_call", tool: "read", callId: "r1", args: JSON.stringify({ path: "/tmp/project/a.ts" }) }),
    entry({ id: "r2", kind: "tool_result", tool: "read", callId: "r1", text: "const a = 1;" }),
  ]);
  const line = only(root, "steps-head").textContent ?? "";
  assert.doesNotMatch(line, /편집/, "no edit count when nothing was edited");
  assert.doesNotMatch(line, /소요/, "and no span when the run has none to speak of");
  assert.doesNotMatch(line, /명령/, "no command count when nothing ran");
  assert.match(line, /1단계 · 도구 1개/, "the counts it has are the ones it says");
});

test("an Executor's run starts folded too: one line, no body, until a click opens it", () => {
  const { root } = draw(TURN, { role: "executor" });
  assert.equal(tagged(root, "steps-body").length, 0, "a folded run builds no body at all");
  assert.equal(only(root, "steps-head").getAttribute("aria-expanded"), "false");
  assert.match(only(root, "steps-head").textContent, /4단계 · 도구 3개 · 사고 1개/);
  assert.match(only(root, "steps-head").textContent, /bash에서 오류 1건/, "the error is still named while shut");
});

test("an opened Executor run: every step in order, a thought shut with its text behind the open, an error open by default", () => {
  const { root } = draw(TURN, { role: "executor", level: "lines" });
  const body = only(root, "steps-body");
  const cards = tagged(body, "tool");
  assert.equal(cards.length, 3, "one card per tool call");
  assert.deepEqual(
    cards.map((card) => only(card, "tool-name").textContent),
    ["bash", "read", "bash"],
  );
  assert.equal(cards[2]?.open, true, "an error is never behind a second click");
  assert.equal(cards[0]?.open, false);
  assert.equal(tagged(cards[2]!, "tool-section").some((section) => classes(section.className).includes("error")), true);

  const thought = only(body, "thought");
  assert.doesNotMatch(only(thought, "thought-head").textContent, /Let me check the fold rules/, "a shut thought's head carries no text");
  assert.match(only(thought, "thought-head").textContent, /사고/);
  assert.equal(thought.open, false);
  assert.match(only(thought, "thought-body").textContent, /second line of the same thought/, "the whole text is one click away");

  const head = only(root, "steps-head");
  assert.equal(head.getAttribute("aria-expanded"), "true");
  assert.match(head.textContent, /4단계 · 도구 3개 · 사고 1개/);
  assert.match(head.textContent, /bash에서 오류 1건/);
});

test("at lines, every card and thought inside a run starts shut except an errored card", () => {
  const { root } = draw(TURN, { role: "executor", level: "lines" });
  const cards = tagged(root, "tool");
  assert.deepEqual(cards.map((card) => card.open), [false, false, true], "only the errored card opens on its own");
  assert.equal(only(root, "thought").open, false, "a thought inside the run starts shut too");
});

test("a shut thought row says it is thinking and how long, and shows its text only when opened", () => {
  const thoughtOnly = [entry({ id: "5.0", kind: "thinking", text: "I should read the fold rules first" })];
  for (const role of ["main", "executor"]) {
    const { root } = draw(thoughtOnly, { role });
    const head = only(root, "thought-head");
    assert.doesNotMatch(head.textContent, /I should read the fold rules first/, `a shut head carries no text, role ${role}`);
    assert.match(head.textContent, /사고\s*34자/, "the head is a label and its size, not a bare count");
    assert.equal(only(root, "thought-row").open, false);
    assert.match(only(root, "thought-body").textContent, /I should read the fold rules first/, "the text is one click away");
  }
});

test("a whitespace-only thinking part draws no row and no blank line", () => {
  const { root, rows } = draw([entry({ id: "1.0", kind: "thinking", text: " " })]);
  assert.equal(rows.length, 0);
  assert.equal(tagged(root, "thought-head").length, 0);
  assert.doesNotMatch(root.textContent, /\d+자/);
});

test("a run bigger than any preview keeps every step at lines, and hides none of it at folded", () => {
  const many = [];
  for (let index = 0; index < 30; index += 1) {
    many.push(entry({ id: `${100 + index}.1`, kind: "tool_call", tool: "bash", callId: `c${index}`, args: JSON.stringify({ command: `step ${index}` }) }));
    many.push(entry({ id: `${200 + index}`, kind: "tool_result", tool: "bash", callId: `c${index}`, text: index === 2 ? "the third failed" : "ok", ...(index === 2 ? { isError: true } : {}) }));
  }
  const lines = draw(many, { role: "executor", level: "lines" });
  assert.equal(tagged(lines.root, "tool").length, 30, "every step, not the last eight");
  assert.equal(tagged(lines.root, "tool").filter((card) => card.open).length, 1, "only the failing card is open");

  const folded = draw(many, { role: "main" });
  const head = only(folded.root, "steps-head");
  assert.match(head.textContent, /30단계 · 도구 30개/);
  assert.doesNotMatch(head.textContent, /사고/, "a run with no thought does not say `0 thoughts`");
  assert.match(head.textContent, /bash에서 오류 1건/, "an error 28 items from the end is still named");
  assert.match(head.textContent, /the third failed/);
});

test("a row's own override beats its role's default, and its head flips that row alone", () => {
  const overrides = new Map([["1.0", "lines"]]);
  const toggled: string[] = [];
  const { root } = draw(TURN, { overrides, onToggle: (id, _role, kind) => toggled.push(`${id}:${kind}`) });
  assert.equal(only(root, "steps-body").children.length > 0, true, "the override opened this run to lines");
  assert.equal(tagged(root, "tool").length, 3, "one card per step");
  only(root, "steps-head").click();
  assert.deepEqual(toggled, ["1.0:steps"], "a click names exactly the row it belongs to, and that it is a run");
});

test("a run's own line toggles folded to lines and back, one click each way, without opening the thought inside it", () => {
  // The actions' `toggleRow` is this exact sequence: look up the override else the default, call `toggleFold`, drop the
  // override when it lands back on the default. Drives it through two renders, the regression the owner hit: a second
  // click on an opened run used to go on and unfold the thought inside instead of shutting the run.
  const role = "main";
  const overrides = new Map<string, string>();
  const click = () => {
    const base = defaultLevel("steps", role);
    const current = overrides.get("1.0") ?? base;
    const next = toggleFold(current);
    if (next === base) overrides.delete("1.0");
    else overrides.set("1.0", next);
  };

  const shut = draw(TURN, { role, overrides });
  assert.equal(tagged(shut.root, "steps-body").length, 0, "folded by default");

  click();
  const open = draw(TURN, { role, overrides });
  assert.equal(tagged(open.root, "tool").length, 3, "one click opens the run to lines");
  assert.equal(only(open.root, "thought").open, false, "the thought inside stays shut, not opened by the run's own click");

  click();
  const shutAgain = draw(TURN, { role, overrides });
  assert.equal(tagged(shutAgain.root, "steps-body").length, 0, "the second click shuts the run again, not a third level");
});

test("a thought row's own line sets its level, rather than opening an element the next re-render would close", () => {
  const toggled: string[] = [];
  const { root } = draw([entry({ id: "5.0", kind: "thinking", text: "a thought about the fold" })], { onToggle: (id, _role, kind) => toggled.push(`${id}:${kind}`) });
  const head = only(root, "thought-head");
  head.click();
  assert.deepEqual(toggled, ["5.0:thought"]);
  assert.equal(head.defaultPrevented, true, "the native toggle is suppressed, so the level is the one source of truth");
});

test("a thought row toggles shut to open and back, one click each way", () => {
  const thoughtOnly = [entry({ id: "5.0", kind: "thinking", text: "a thought about the fold" })];
  const role = "main";
  const overrides = new Map<string, string>();
  const click = () => {
    const base = defaultLevel("thought", role);
    const current = overrides.get("5.0") ?? base;
    const next = toggleFold(current);
    if (next === base) overrides.delete("5.0");
    else overrides.set("5.0", next);
  };

  assert.equal(draw(thoughtOnly, { role, overrides }).root.children[0]?.open, false, "shut by default");
  click();
  assert.equal(draw(thoughtOnly, { role, overrides }).root.children[0]?.open, true, "one click opens it");
  click();
  assert.equal(draw(thoughtOnly, { role, overrides }).root.children[0]?.open, false, "the next click shuts it again");
});

test("a run that ended is never drawn as working", () => {
  const finished = draw(TURN);
  assert.doesNotMatch(only(finished.root, "steps-head").textContent, /진행 중/);

  const running = draw(TURN.slice(0, -1));
  assert.match(only(running.root, "steps-head").textContent, /진행 중 · 4단계/, "an unanswered call is the one thing that may say working");
});

test("a run still working says so and leaves the span out, and the whole line is on the button", () => {
  // The last call is unanswered, so the run is working: what it took is not known until its last step lands.
  const running = draw(workedTurn.slice(0, -1));
  const head = only(running.root, "steps-head");
  assert.match(head.textContent, /진행 중 · 5단계/, "the run says it is working");
  assert.doesNotMatch(head.textContent, /소요/, "and does not claim a span it does not have");
  assert.match(head.getAttribute("title") ?? "", /진행 중 · 5단계 · 도구 5개 · 파일 2개 편집 · 명령 2개 · 이번 실행/, "the whole line is on the button, for a screen too narrow to draw it");
});

test("a 12 kB output shows its head and offers the rest, and the button is the whole of it", () => {
  const big = "x".repeat(12_352);
  const entries = [entry({ id: "1.1", kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "cat big" }) }), entry({ id: "2", kind: "tool_result", tool: "bash", callId: "c1", text: big })];
  const { root } = draw(entries, { role: "executor", level: "lines" });
  const output = tagged(only(root, "tool"), "tool-section").find((section) => section.textContent.startsWith("출력"));
  assert.notEqual(output, undefined);
  assert.equal(only(output!, "show-all").textContent, "전체 12,352자 보기");

  // What the button does to the mounted card is a browser test (packages/e2e/test/console/mounted.e2e.test.ts): the
  // card holds the expansion in its own state, and this view is a pure function of it.
  const view = (open: boolean) => drawTree(createElement(transcript.OutputView, { text: big, error: false, expanded: open, onExpand: () => undefined }));
  assert.equal(only(view(false), "code").textContent.length, 2_000, "the head of the body, not all of it");
  const whole = view(true);
  assert.equal(only(whole, "code").textContent.length, 12_352, "once expanded, the whole output");
  assert.equal(tagged(whole, "show-all").length, 0, "and the button is gone, not left as a dead control");
});

test("a short output grows no button", () => {
  assert.equal(tagged(draw(TURN, { role: "executor", level: "lines" }).root, "show-all").length, 0);
});

test("the progress report rides on the folded line and is pinned at lines", () => {
  const entries = [
    entry({ id: "1.1", kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "ls" }) }),
    entry({ id: "2", kind: "tool_result", tool: "bash", callId: "c1", text: "ok" }),
    entry({ id: "1.2", kind: "tool_call", tool: "progress", callId: "c2", args: JSON.stringify({ text: "The DB retains old rows; keep their reader." }) }),
    entry({ id: "3", kind: "tool_result", tool: "progress", callId: "c2", text: "noted" }),
  ];
  const folded = draw(entries);
  assert.match(only(folded.root, "step-progress").textContent, /마지막 진행: “The DB retains old rows; keep their reader.”/);
  const lines = draw(entries, { role: "executor", level: "lines" });
  const body = only(lines.root, "steps-body");
  assert.equal(body.children[0]?.className.includes("pinned"), true, "the progress report sits directly under the run line");
  assert.equal(tagged(lines.root, "tool").length, 2, "and is not drawn twice");
});

test("a Ticket's reports are one card headed by its kind, its short id, its title and its count", () => {
  const ticketId = "0123456789abcdef";
  const entries = [
    entry({ id: "10", at: 10, kind: "report", text: "Work directly in /private/repository", report: { ticketId, seq: 1, state: "progress", text: "Work directly in /private/repository" } }),
    entry({ id: "11", at: 11, kind: "report", text: "still going", report: { ticketId, seq: 2, state: "progress", text: "still going" } }),
  ];
  const { root } = draw(entries, { ticketNames: new Map([[ticketId, { displayId: "T-11", title: "Main 알림 사이드바 표시" }]]), onOpenReport: () => {} });
  const head = only(root, "report-group-head");
  assert.match(head.textContent, /T-11/, "the Ticket's short id, not its canonical key");
  assert.match(head.textContent, /Main 알림 사이드바 표시/, "its title, not the Report's prose");
  assert.match(head.textContent, /진행/, "the kind of the last Report");
  assert.match(head.textContent, /2건/);
  assert.match(head.textContent, /열기/, "the line says what pressing it does");
  // What a Report is, then whose it is, then what it is called: the kind goes in front of the Ticket's alias.
  const kind = only(head, "report-kind");
  const alias = only(head, "group-ticket");
  const title = only(head, "group-title");
  const order = [kind, alias, title].map((node) => head.children.indexOf(node));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "the kind is read before the alias, and the title after it");
  assert.equal(kind.textContent, "진행");
  assert.equal(head.getAttribute("aria-expanded"), "false", "a group starts shut");
  assert.doesNotMatch(root.textContent, /private|0123456789abcdef|Work directly/, "shut, it holds nothing of the Reports");
  assert.equal(tagged(root, "report-item").length, 0, "a shut group builds no body at all");
});

test("a group opens to its Reports in order, each with its own state, body and link to its document", () => {
  const ticketId = "T1";
  const opened: string[] = [];
  const entries = [
    entry({ id: "r1", kind: "report", report: { ticketId, seq: 1, state: "progress", text: "first step" } }),
    entry({ id: "r2", kind: "report", report: { ticketId, seq: 2, state: "ready", text: "Write-up: done", evidence: "ran it" } }),
  ];
  const { root } = draw(entries, { level: "lines", ticketNames: new Map([[ticketId, { displayId: "T1", title: "A run" }]]), onOpenReport: (ticket, seq) => opened.push(`${ticket}#${seq}`) });
  const items = tagged(root, "report-item");
  assert.deepEqual(items.map((item) => item.getAttribute("data-report-key")), ["r1", "r2"], "oldest first, each keyed by its entry");
  assert.match(items[1]?.textContent ?? "", /Write-up: done/, "a finished Report is read the moment the group is open");
  assert.equal(tagged(items[0] as Fake, "report-item-more").length, 1, "a progress body waits one more click");
  // A group and its first Report would share one row key, so an item says its own: a Report inside a group is found by it.
  assert.deepEqual(walk(root).map((node) => node.getAttribute("data-row-key")).filter((key) => key !== undefined), ["r1"], "one row key per drawn row");
  const links = tagged(root, "report-ref");
  assert.deepEqual(links.map((link) => link.textContent), ["T1 / Report #2 \u2197"], "a result keeps its way into its document; a progress body is read here");
  for (const link of links) link.click();
  assert.deepEqual(opened, ["T1#2"]);
  assert.match(only(root, "report-group-head").textContent, /완료/, "the head says where the run last stood, not what was opened");
});

test("the second group of one Ticket says it is a resumption, and a finished run's group is never rewritten", () => {
  const entries = [
    entry({ id: "a1", at: 1, kind: "report", report: { ticketId: "T1", seq: 1, state: "blocked", text: "approve?" } }),
    entry({ id: "person", at: 2, kind: "trigger", text: "go on" }),
    entry({ id: "a2", at: 3, kind: "report", report: { ticketId: "T1", seq: 2, state: "ready", text: "done" } }),
  ];
  const { root } = draw(entries);
  const heads = tagged(root, "report-group-head");
  assert.equal(heads.length, 2);
  assert.match(heads[0]?.textContent ?? "", /승인 대기/, "the earlier run keeps the state it ended at");
  assert.doesNotMatch(heads[0]?.textContent ?? "", /계속/);
  assert.match(heads[1]?.textContent ?? "", /계속/, "the run after the person's message is a resumption");
  assert.match(heads[1]?.textContent ?? "", /완료/);
});

test("a question is drawn outside the fold, in amber while it waits and as answered once it does not", () => {
  const asked = (id: string, questionId: string) => entry({ id, kind: "report", report: { ticketId: "T1", seq: 1, state: "blocked", text: "which one?", interview: { messages: [
    { version: "1.0", createSurface: { surfaceId: `interview:T1:1`, catalogId: "https://example.org/pivot/catalogs/interview/v1" } },
    { version: "1.0", updateComponents: { surfaceId: `interview:T1:1`, components: [
      { id: "root", component: "Interview", children: ["q1"] },
      { id: "q1", component: "Question", questionId, kind: "text", text: "Which release?", blocking: true },
    ] } },
    { version: "1.0", updateDataModel: { surfaceId: `interview:T1:1`, path: "/", value: {} } },
  ] } } });
  const waiting = draw([asked("q", "q1")], { openQuestions: () => ["q1"] });
  const pointer = only(waiting.root, "report-pointer");
  assert.equal(pointer.getAttribute("data-pointer"), "waiting");
  assert.match(pointer.textContent, /답변 대기/);
  assert.match(pointer.textContent, /Which release?/, "a shut group still says what is being asked");
  assert.equal(tagged(waiting.root, "report-item").length, 0, "and its body is still behind the fold");

  const answered = only(draw([asked("q", "q1")], { openQuestions: () => [] }).root, "report-pointer");
  assert.equal(answered.getAttribute("data-pointer"), "closed");
  assert.match(answered.textContent, /답함/);

  const unknown = only(draw([asked("q", "q1")], { openQuestions: () => undefined }).root, "report-pointer");
  assert.equal(unknown.getAttribute("data-pointer"), "unknown", "a Ticket the page holds no record of is not decided either way");
  assert.match(unknown.textContent, /질문 상태 미확인/);
});

test("a stored note is a progress report and a failure keeps its own kind, inside the group", () => {
  const { root } = draw([
    entry({ id: "n", kind: "report", report: { ticketId: "T1", seq: 1, state: "progress", text: "news", note: true } }),
    entry({ id: "f", kind: "report", report: { ticketId: "T1", seq: 2, state: "failed", text: "it broke" } }),
    entry({ id: "p", kind: "report", report: { ticketId: "T1", seq: 3, state: "progress", text: "carrying on" } }),
  ], { level: "lines" });
  const [note, failed, plain] = tagged(root, "report-item");
  assert.equal(classes(note?.className ?? "").includes("report-note"), false);
  assert.equal(classes(plain?.className ?? "").includes("report-note"), false, "no mark is inferred for an unmarked progress Report");
  assert.deepEqual([note, failed, plain].map((item) => only(item as Fake, "report-kind").textContent), ["진행", "실패", "진행"]);
  assert.equal(only(failed as Fake, "report-kind").getAttribute("data-report-kind"), "failed", "the badge carries the kind its colour is drawn from");
  assert.equal(tagged(note as Fake, "report-item-more").length, 1, "a stored note keeps the same progress-body fold");
  const heads = tagged(root, "report-group-head");
  assert.match(heads[0]?.textContent ?? "", /실패/, "a failed Report ended its run, so the head says so");
  assert.match(heads[1]?.textContent ?? "", /진행/, "the run after it carries on as a resumption");
  assert.match(heads[1]?.textContent ?? "", /계속/);
});

test("every kind of Report says which kind it is, and asks the person for what that kind asks", () => {
  const of = (id: string, state: string, extra: Record<string, unknown> = {}) => entry({ id, kind: "report", report: { state, text: id, ...extra } });
  const interview = (questionId: string) => ({ messages: [
    { version: "1.0", createSurface: { surfaceId: "interview:T1:4", catalogId: "https://example.org/pivot/catalogs/interview/v1" } },
    { version: "1.0", updateComponents: { surfaceId: "interview:T1:4", components: [
      { id: "root", component: "Interview", children: [questionId] },
      { id: questionId, component: "Question", questionId, kind: "text", text: "Which release?", blocking: true },
    ] } },
    { version: "1.0", updateDataModel: { surfaceId: "interview:T1:4", path: "/", value: {} } },
  ] });
  const { root } = draw([
    of("p", "progress"), of("n", "progress", { note: true }), of("q", "blocked", { interview: interview("q1") }),
    of("r", "ready"), of("b", "blocked"), of("a", "attention"), of("i", "idle"),
    of("f", "failed"), of("d", "dropped"), of("x", "faulted"), of("u", "wrapped"),
    // A finished Report that asks something asks for an answer first: the run can end and its question stay open.
    of("qr", "ready", { interview: interview("q1") }),
    // A question the Ticket no longer lists open has been answered: the Report is named by what it did, as the pointer
    // under it already says 답함.
    of("qa", "blocked", { interview: interview("q2") }),
    // A Report from a core that sent no structured fields has only the state its relay line named.
    entry({ id: "legacy", kind: "report", text: "[report ticket t1] state: dropped; reply in thread discord:1\nWrite-up: done" }),
  ], { openQuestions: () => ["q1"] });
  const expected: readonly (readonly [string, string])[] = [
    ["progress", "진행"], ["progress", "진행"], ["question", "질문"], ["ready", "완료"], ["blocked", "승인 대기"],
    ["attention", "확인 필요"], ["idle", "대기"], ["failed", "실패"], ["dropped", "중단"], ["faulted", "오류"],
    ["report", "Report"], ["question", "질문"], ["blocked", "승인 대기"], ["dropped", "중단"],
  ];
  const chips = tagged(root, "report-kind");
  assert.deepEqual(chips.map((chip) => [chip.getAttribute("data-report-kind"), chip.textContent]), expected.map((each) => [...each]), "the word is what says which kind it is");
  // One colour class per badge, naming its kind: the colour itself lives in `index.css`, never in the drawing code.
  assert.deepEqual(
    chips.map((chip) => classes(chip.className).filter((name) => name.startsWith("report-kind-"))),
    expected.map(([kind]) => [`report-kind-${kind}`]),
    "each badge names its kind's colour class, and no other",
  );
});

test("a stored question with no Interview still points at its Report from a shut card", () => {
  const ticketId = "T1";
  // A Report from before Interviews: its question lives in the Ticket's record, not in the Report's own surface.
  const { root } = draw([entry({ id: "r1", kind: "report", report: { ticketId, seq: 1, state: "blocked", text: "Merge 전 확인" } })], {
    openQuestions: () => ["q1"],
    ticketQuestions: () => [{ id: "q1", reportSeq: 1, text: "어느 브랜치로 머지할까요?", blocking: true, askedAt: 1 }],
    ticketNames: new Map([[ticketId, { displayId: "T1", title: "A run" }]]),
    onOpenReport: () => {},
  });
  const pointer = only(root, "report-pointer");
  assert.equal(pointer.getAttribute("data-pointer"), "waiting", "the Ticket still lists it open");
  assert.match(pointer.textContent, /어느 브랜치로 머지할까요\?/, "the question itself, from the Ticket's record");
  assert.match(pointer.textContent, /질문 보고 #1/, "and the way into the Report that asked it");
  assert.equal(tagged(root, "report-item").length, 0, "a shut card still draws none of its Reports");
});

test("a person's turn and Main's are told apart by their own mark and colour", () => {
  const { root } = draw([entry({ id: "1", kind: "trigger", text: "go" }), entry({ id: "2", kind: "assistant", text: "going" })], { speaker: { name: "Main", kind: "main" } });
  const marks = tagged(root, "speaker-mark");
  assert.deepEqual(marks.map((mark) => mark.textContent), ["나", "M"], "each turn is headed by its speaker's own character");
  assert.equal(classes(marks[0]?.className ?? "").includes("speaker-you"), true);
  assert.equal(classes(marks[1]?.className ?? "").includes("speaker-main"), true);
  assert.deepEqual(tagged(root, "turn-who").map((who) => who.textContent), ["나", "Main"], "and names them where their name was");
});

test("a Report from a core that sent no structured fields is still its own card, with no link to a document it has no place in", () => {
  const relay = "[report ticket t1] state: progress; reply in thread discord:1\nWrite-up: done";
  const { root } = draw([entry({ id: "13", kind: "report", text: relay })]);
  const row = only(root, "report");
  assert.equal(tagged(root, "report-group").length, 0, "it names no Ticket this page can group");
  assert.equal(tagged(root, "report-ref").length, 0, "and no place in a count to open");
  assert.equal(only(row, "report-kind").textContent, "진행", "its state is the one Main's own header line named");
  assert.equal(only(row, "report-text").textContent, "Write-up: done", "and its body is what follows that line");
});

test("a report is never folded, and a failed one carries its own kind", () => {
  const ready = entry({ id: "10", kind: "report", text: "[report ticket t1] state: ready; reply in thread discord:1\nWrite-up: done" });
  const failed = entry({ id: "11", kind: "report", text: "[report ticket t1] state: failed; reply in thread discord:1\nit broke" });
  const { root } = draw([ready, failed]);
  const reports = tagged(root, "report");
  assert.equal(reports.length, 2, "a report is its own row at every level");
  assert.equal(only(reports[0]!, "report-kind").textContent, "완료");
  assert.match(reports[0]!.textContent, /Write-up: done/, "the whole body, not a one-liner");
  assert.equal(classes(reports[1]!.className).includes("report-failed"), true);
  assert.equal(classes(only(reports[1]!, "report-kind").className).includes("report-kind-failed"), true);
});

test("a report draws the Executor's text as Markdown and its evidence apart, with none of Main's relay lines", () => {
  const relay = [
    "[report ticket t1] state: ready; reply in thread discord:1",
    "**Done**\n- one\n- two",
    "evidence: pnpm test: 3 pass",
    "question q1 (blocking): which one?",
    "status: working",
    "title: Fix the thing",
    "threads: start discord:1; attached discord:2",
  ].join("\n");
  const report = entry({ id: "12", kind: "report", text: relay, report: { state: "ready", text: "**Done**\n- one\n- two", evidence: "pnpm test: 3 pass" } });
  const { root } = draw([report]);
  const row = only(root, "report");
  assert.equal(only(row, "report-kind").textContent, "완료");
  const body = only(row, "report-text");
  assert.deepEqual(
    body.children.map((child) => child.tagName.toLowerCase()),
    ["p", "ul"],
    "the Report's Markdown draws as elements, not as an HTML string",
  );
  assert.equal(body.textContent, "Doneonetwo");
  assert.equal(only(row, "report-evidence").textContent, "근거pnpm test: 3 pass");
  for (const line of ["evidence:", "question q1", "status:", "title:", "threads:"]) assert.equal(row.textContent.includes(line), false, `no "${line}" line`);
});

test("an empty-body Report shows nothing of Main's relay lines either", () => {
  const relay = "[report ticket t1] state: progress; reply in thread discord:1\n\nstatus: working\ntitle: Fix the thing\nthreads: start discord:1";
  const { root } = draw([entry({ id: "13", kind: "report", text: relay, report: { state: "progress", text: "", ticketId: "T1", seq: 1 } })], { level: "lines" });
  const item = only(root, "report-item");
  assert.equal(item.textContent.includes("status:"), false);
  assert.equal(item.textContent.includes("threads:"), false);
  assert.equal(tagged(item, "report-evidence").length, 0, "no evidence, no block");
});

test("the answer being written is an assistant row with its tag and a writing line, not a committed row", () => {
  const partial = { gen: "task-1:0:1", since: 1_000, blocks: [{ index: 0, kind: "text" as const, text: "half a **word", closed: false }] };
  const root = drawTree(createElement(transcript.StreamingRow, { partial, tag: "T-9" }));
  const row = only(root, "streaming");
  assert.equal(row.getAttribute("data-row-key"), "partial:task-1:0:1");
  assert.equal(only(root, "tag").textContent, "T-9");
  const prose = only(root, "prose");
  assert.equal(prose.textContent, "half a word", "an open bold draws as bold, not as its markers, until it closes");
  assert.deepEqual(walk(prose).filter((node) => node.tagName === "strong").map((node) => node.textContent), ["word"]);
  assert.match(root.textContent, /작성 중…/);
});

test("the answer being written draws each text block once, in order, and no thinking or tool block", () => {
  const partial = {
    gen: "task-1:0:1",
    since: 1_000,
    blocks: [
      { id: "task-1:0:1#0.0", index: 0, kind: "text" as const, text: "first paragraph", closed: true },
      { id: "task-1:0:1#0.1", index: 0, kind: "text" as const, text: "| name | value |\n| --- | --- |\n| alpha | 1 |", closed: true },
      { id: "task-1:0:1#0.2", index: 0, kind: "text" as const, text: "```mermaid\ngraph TD; A-->B\n```", closed: false },
      { id: "task-1:0:1#0.3", index: 0, kind: "text" as const, text: "a closed **marker", closed: true },
      { id: "task-1:0:1#1", index: 1, kind: "thinking" as const, text: "not drawn", closed: true },
    ],
  };
  const root = drawTree(createElement(transcript.StreamingRow, { partial }));
  const prose = only(root, "prose");
  assert.equal(prose.children.length, 4, "one element per text block");
  assert.equal(prose.children[0]?.textContent, "first paragraph");
  assert.match(prose.children[1]?.textContent ?? "", /alpha/);
  assert.equal(tagged(prose.children[2] as Fake, "code-block").length, 1, "the fence is drawn as one code block of its own");
  assert.equal(prose.children[3]?.textContent, "a closed **marker", "a closed block keeps a marker the answer never closed as text");
  assert.equal(root.textContent.includes("not drawn"), false, "thinking is not prose");
});

test("a finished Ticket's result draws a code block with its own copy button", () => {
  const shown = { word: "Ready", endedAt: 0, ranFor: undefined, assignments: 1, cost: 0, partial: false, text: "Run:\n```sh\npnpm test\n```", evidence: undefined, resumes: false };
  const outcome = only(drawTree(createElement(ticketHead.TicketSummary, { finished: true, shown })), "ticket-outcome");
  const copy = only(outcome, "copy");
  assert.equal(copy.tagName.toLowerCase(), "button");
  assert.equal(copy.textContent, "복사");
  assert.equal(outcome.props.onClick, undefined, "the button carries its own handler");
});

test("an answer's turn names who answered and when in one head line, and its model line sits under the answer", () => {
  const { root } = draw([entry({ id: "7.0", kind: "assistant", text: "done", model: "faux/main-1", thinkingLevel: "medium" })]);
  const head = only(root, "turn-head");
  assert.equal(only(head, "turn-who").textContent, "Executor");
  assert.equal(only(head, "ts").tagName.toLowerCase(), "time");
  assert.match(only(root, "meta").textContent, /main-1 · 사고 수준 중간/);
});

test("the error phrase on a run's line is one unbreakable label, apart from the output line that may be cut", () => {
  const { root } = draw(TURN);
  assert.equal(only(root, "steps-error-label").textContent, "bash에서 오류 1건");
});

test("a card or thought opened by hand inside a run is drawn open again on the next redraw, and shut stays shut", () => {
  const reported: string[] = [];
  const first = draw(TURN, { role: "executor", level: "lines", onCard: (id, open) => reported.push(`${id}:${open}`) });
  const card = tagged(first.root, "tool").find((node) => node.textContent.includes("read"))!;
  card.open = true;
  card.fire("toggle");
  assert.deepEqual(reported, ["1.2:true"], "opening a card reports its item id");

  // What the actions keep from that report, handed back on the redraw a streamed entry causes.
  const again = draw(TURN, { role: "executor", level: "lines", cards: new Map([["1.2", true], ["1.3", false], ["1.0", true]]) });
  const tools = tagged(again.root, "tool");
  assert.equal(tools.find((node) => node.textContent.includes("read"))!.open, true, "the hand-opened card is open again");
  assert.equal(tools.find((node) => classes(node.className).includes("tool-error"))!.open, false, "an errored card the person shut stays shut");
  assert.equal(only(again.root, "thought").open, true, "a thought inside the run keeps its state too");
});

test("d93e70e3: a manual card choice survives new entries and a run redraw", () => {
  fc.assert(fc.property(fc.tuple(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean()), fc.nat(100), (choices, added) => {
    const store = createStore(initialState());
    const unexpected = () => { throw new Error("card toggles require no I/O"); };
    const actions = createActions({
      store,
      client: { request: unexpected, post: unexpected, follow: unexpected, buildTag: unexpected },
      storage: { getItem: unexpected, setItem: unexpected, removeItem: unexpected },
      setTimeout: unexpected,
      randomId: unexpected,
    });
    const drawRun = (entries: readonly Entry[]) => draw(entries, {
      level: "lines",
      cards: cardsFor(store.state, MAIN),
      onCard: (id, open) => actions.rememberCard(MAIN, id, open),
    }).root;
    const cards = (root: Fake) => [only(root, "thought"), ...tagged(root, "tool").slice(0, 3)];
    cards(drawRun(TURN)).forEach((card, index) => {
      card.open = choices[index]!;
      card.fire("toggle");
    });
    const redraw = drawRun([...TURN.map((item) => ({ ...item })),
      entry({ id: `${5 + added}.1`, kind: "tool_call", tool: "bash", callId: "new", args: '{"command":"pwd"}' }),
    ]);
    assert.deepEqual(cards(redraw).map((card) => card.open), choices);
    assert.equal(tagged(redraw, "tool").length, 4);
  }), { seed: 93, examples: [[[true, true, true, false], 0]] });
});

test("two Tickets with overlapping entry ids share one run without sharing a key or a card's open state", () => {
  const call = (tag: string, id: string, callId: string) => entry({ id, kind: "tool_call", tool: "bash", callId, args: JSON.stringify({ command: `from ${tag}` }), tag });
  const result = (tag: string, id: string, callId: string) => entry({ id, kind: "tool_result", tool: "bash", callId, text: "ok", tag });
  const said = (tag: string, id: string, model: string) => entry({ id, kind: "assistant", text: `${tag} says`, model, tag });
  const entries = [call("T1", "1.1", "c1"), result("T1", "2", "c1"), call("T2", "1.1", "c1"), result("T2", "2", "c1"), said("T1", "10", "p/a"), said("T2", "10", "p/b"), said("T1", "11", "p/c"), said("T2", "11", "p/d")];
  const { rows, root } = draw(entries, { role: "executor", level: "lines" });

  const run = rows.find((row) => row.kind === "steps");
  assert.deepEqual(run?.items?.map((item) => item.key), ["T1:1.1", "T2:1.1"], "one run holds both Tickets' calls, each under its own key");
  const dividers = rows.filter((row) => row.kind === "divider");
  assert.ok(dividers.length >= 2, "model changes are marked");
  const keys = rows.map((row) => row.key);
  assert.equal(new Set(keys).size, keys.length, `row keys are unique: ${keys.join(", ")}`);
  assert.ok(dividers.every((row) => row.key.includes(":")), "a divider says which Ticket's response changed the model");

  // Opening T2's card is remembered under T2's key, so an insertion above it does not move the state onto T1's card.
  const opened = draw(entries, { role: "executor", level: "lines", cards: new Map([["T2:1.1", true]]) });
  assert.deepEqual(tagged(opened.root, "tool").map((card) => card.open), [false, true]);
  assert.equal(tagged(root, "tool").length, 2);
});

test("a Report's picture is drawn under its summary, without hiding the summary when the picture is one this page cannot draw", () => {
  const picture = { type: "table", columns: ["step", "result"], rows: [["build", "pass"]] } as const;
  const withPicture = draw([entry({ id: "r1", kind: "report", text: "summary line", report: { state: "ready", text: "summary line", ticketId: "T1", picture } })], { level: "lines" }).root;
  assert.match(withPicture.textContent, /summary line/);
  assert.equal(tagged(withPicture, "picture-table").length, 1);
  assert.match(withPicture.textContent, /build/);

  // An older core, or a picture the page does not know, falls back to the summary alone.
  const unknown = draw([entry({ id: "r2", kind: "report", text: "summary line", report: { state: "ready", text: "summary line" } })]).root;
  assert.match(unknown.textContent, /summary line/);
  assert.equal(tagged(unknown, "report-picture").length, 0);
});

test("a Report surface fallback reads its bound copy and traces once per Report", () => {
  const messages = [
    { version: "1.0", createSurface: { surfaceId: "report:T1:merge", catalogId: "https://example.org/pivot/catalogs/report/v1" } },
    { version: "1.0", updateComponents: { surfaceId: "report:T1:merge", components: [{ id: "root", component: "Unknown" }] } },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:merge", path: "/", value: { content: { lead: "bound summary", evidence: "bound evidence" } } } },
  ] as const;
  const report = { state: "ready", text: "plain copy", evidence: "plain evidence", surface: { messages } };
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...parts: unknown[]) => { warnings.push(parts.map(String).join(" ")); };
  try {
    const entries = [entry({ id: "merge-fallback", kind: "report", text: "relay header", report })];
    const root = draw(entries).root;
    assert.match(root.textContent, /bound summary/);
    assert.match(root.textContent, /bound evidence/);
    assert.doesNotMatch(root.textContent, /plain copy|plain evidence|relay header/);
    assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
    draw(entries);
    draw([entry({ id: "merge-fallback-other", kind: "report", report })]);
    assert.equal(warnings.length, 2, "redraws trace once, distinct Reports sharing a surface each trace");
    assert.match(warnings[0] ?? "", /report=merge-fallback(?:\s|$)/);
    assert.match(warnings[1] ?? "", /report=merge-fallback-other(?:\s|$)/);
  } finally {
    console.warn = original;
  }
});

test("a refused surface keeps the summary, evidence and fallback note in its Report row", () => {
  const root = draw([entry({ id: "merge-unreadable", kind: "report", report: {
    state: "ready", text: "refused summary", evidence: "refused evidence",
    surfaceUnreadable: { surfaceId: "report:T1:refused", reason: "invalid" },
  } })]).root;
  assert.match(root.textContent, /refused summary/);
  assert.match(root.textContent, /refused evidence/);
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
});

test("a refused picture without a surface draws the unreadable picture beside its summary", () => {
  const root = draw([entry({ id: "merge-picture", kind: "report", report: {
    state: "ready", text: "picture summary", pictureUnreadable: "tree",
  } })]).root;
  assert.match(root.textContent, /picture summary/);
  assert.match(root.textContent, /표시할 수 없는 그림입니다 \(tree\)/);
});

test("/clear's reset draws a divider where the session started over, and the rows above it stay as history", () => {
  const entries = [
    entry({ id: "1", kind: "trigger", text: "before the clear" }),
    entry({ id: "2", kind: "assistant", text: "an answer" }),
    entry({ id: "3", kind: "reset", text: "" }),
    entry({ id: "4", kind: "trigger", text: "after the clear" }),
  ];
  const { rows, root } = draw(entries);
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["user", "assistant", "divider", "user"],
    "the divider sits where the reset was written",
  );
  const divider = only(root, "divider");
  assert.equal(divider.getAttribute("data-row-key"), "3");
  assert.match(divider.textContent, /세션 초기화/, "the divider says what it is");
  assert.match(root.textContent, /before the clear/, "the rows before it are still drawn");
  assert.match(root.textContent, /after the clear/);
});

test("interleaved tool activity in two Tickets pairs each result with its own Ticket's call", () => {
  // The All view merges the conversations by time, so two Tickets' calls and results interleave. A call id is only
  // unique inside one conversation, so pairing that ignores the Ticket hands A's result to B's call (#396).
  const call = (tag: string, id: string, callId: string, command: string) => entry({ id, at: 1_000, kind: "tool_call", tool: "bash", callId, args: JSON.stringify({ command }), tag });
  const result = (tag: string, id: string, callId: string, text: string) => entry({ id, at: 1_000, kind: "tool_result", tool: "bash", callId, text, tag });
  const entries = [call("T1", "1.1", "c1", "from T1"), call("T2", "1.1", "c1", "from T2"), result("T2", "2", "c1", "T2 said ok"), result("T1", "3", "c1", "T1 said ok")];
  const { rows } = draw(entries, { role: "executor", level: "lines" });
  const run = rows.find((row) => row.kind === "steps");
  const tools = run?.items?.filter((item) => item.kind === "tool") ?? [];
  assert.deepEqual(
    tools.map((item) => [item.key, item.status, item.result?.text]),
    [["T1:1.1", "done", "T1 said ok"], ["T2:1.1", "done", "T2 said ok"]],
    "each result closes its own Ticket's call, and neither Ticket's call is left running",
  );
  assert.equal(rows.filter((row) => row.kind === "steps").length, 1, "and no result became a row of its own");
});

test("a result whose call another Ticket shows is still its own row", () => {
  // T1's page has the call; T2's does not, so the result is an orphan rather than T1's answer.
  const call = entry({ id: "1.1", at: 1_000, kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "from T1" }), tag: "T1" });
  const orphan = entry({ id: "9", at: 1_000, kind: "tool_result", tool: "bash", callId: "c1", text: "T2's own", tag: "T2" });
  const { rows } = draw([call, orphan], { role: "executor", level: "lines" });
  const run = rows.find((row) => row.kind === "steps");
  const tools = run?.items?.filter((item) => item.kind === "tool") ?? [];
  assert.deepEqual(tools.map((item) => [item.key, item.status]), [["T1:1.1", "running"], ["T2:9", "done"]], "T1's call still waits for its own result, and T2's result is its own");
  assert.equal(tools[1]?.result?.text, "T2's own");
});

test("one Report's kind is one word: the chip says it, and a surface that names a Report builds from the same word", () => {
  // One Report at a time: a Ticket's consecutive Reports fold into one group, which would give one chip for eight.
  for (const state of ["progress", "ready", "failed", "blocked", "attention", "idle", "dropped", "faulted"] as const) {
    const { root } = draw([entry({ id: "r1", kind: "report", text: `Report ${state}`, report: { state, text: `Report ${state}`, receivedAt: 1_000, seq: 1, ticketId: "t1" } })], { role: "main" });
    const chip = only(root, "report-kind");
    assert.equal(chip.getAttribute("data-report-kind"), state, `${state}: the badge carries the kind its colour is drawn from`);
    assert.equal(chip.textContent, reportKindWord(state), `${state}: the chip says the kind's own word`);
    assert.equal(reportKindLabel(state), `${reportKindWord(state)} 보고`, `${state}: and a surface that names a Report builds its words from the same one`);
  }
  assert.equal(reportKindLabel("question"), "질문", "a question is not a Report that ended: it is the question");
  assert.equal(reportKindLabel(reportKind({ note: true })), "진행 보고", "and a stored note Report is the progress Report it always was, in the same words");
});

test("Main's decision ledger row without a question card is one collapsed ledger, never raw prose in the transcript", () => {
  const { root } = draw([
    entry({
      id: "d1",
      at: 2_000,
      kind: "decision",
      text: "",
      decision: {
        record: "pending",
        id: "d1",
        source: { kind: "main" },
        scope: { kind: "merge", target: "PR #742", into: "dev" },
        resultingAction: "merge PR #742 into dev",
        state: "pending",
        askedAt: 1_000,
        updatedAt: 2_000,
        at: 2_000,
      },
    }),
  ]);
  assert.equal(tagged(root, "decisions").length, 0, "no raw decisions row");
  assert.equal(tagged(root, "waiting").length, 0, "and no waiting list duplicated it");
  const ledger = only(root, "decisions-ledger");
  assert.equal(ledger.getAttribute("data-decision-count"), "1");
  assert.equal(classes(ledger.className).includes("quiet"), false, "not drawn as a quiet prose row");
  const details = walk(ledger).find((node) => node.tagName === "details");
  assert.ok(details !== undefined && details.open === false, "the audit detail starts folded");
  const summary = walk(ledger).find((node) => node.tagName === "summary");
  assert.equal(summary?.textContent, "결정·승인 기록 1건");
  assert.match(details.textContent, /결정 d1/);
  assert.match(details.textContent, /범위/);
  assert.match(details.textContent, /merge PR #742 into dev/);
});

test("Main's questions draw as Question Report cards with options, answer state and folded decision history", async () => {
  const asked = (id: string, at: number, text: string, over: Record<string, unknown> = {}) =>
    entry({ id: `a-${id}`, at, kind: "question", text: "", question: { event: "asked", id, text, kind: "choice", blocking: false, askedAt: at, ...over } });
  const closed = (id: string, at: number, by: "answer" | "withdrawn") =>
    entry({ id: `c-${id}`, at, kind: "question", text: "", question: { event: "closed", id, at, by } });
  const decision = (record: "pending" | "approval", id: string, state: string, at: number, over: Record<string, unknown>) =>
    entry({
      id: `${record}-${id}-${state}`,
      at,
      kind: "decision",
      text: "",
      decision: {
        record,
        id,
        source: record === "pending" ? { kind: "question", questionId: "m1" } : { kind: "message", triggerRef: "chat:1" },
        scope: { kind: "merge", target: "PR #772", into: "dev" },
        resultingAction: "PR #772을 dev에 리베이스 병합",
        state,
        updatedAt: at,
        at,
        ...over,
      },
    });
  const { element, rows } = rowList([
    entry({ id: "u1", at: 500, kind: "trigger", text: "질문을 question report 형태로 제시하는게 맞다고 보는대" }),
    asked("m1", 1_000, "PR #772 범위로 진행할까요?", { options: [{ key: "yes", number: 1, label: "진행", result: "dev에 병합", recommended: true, pros: "빠름", cons: "위험" }, { key: "no", number: 2, label: "보류", result: "병합 안 함" }] }),
    asked("m2", 2_000, "릴리스 노트에 적을까요?", { kind: "text", options: undefined }),
    asked("m3", 3_000, "리뷰어는 누구로 할까요?", { kind: "choice", blocking: true, options: [{ key: "yes", number: 1, label: "진행", result: "dev에 병합", recommended: true, pros: "빠름", cons: "위험" }, { key: "no", number: 2, label: "보류", result: "병합 안 함" }] }),
    closed("m1", 4_000, "withdrawn"),
    closed("m2", 5_000, "answer"),
    decision("pending", "d1", "pending", 1_100, { questionId: "m1", askedAt: 1_000 }),
    decision("pending", "d1", "withdrawn", 4_000, { questionId: "m1", askedAt: 1_000 }),
    decision("pending", "d2", "approved", 5_100, { questionId: "m2", askedAt: 2_000, decisionId: undefined }),
    decision("approval", "a1", "used", 6_000, { questionId: "m2", decisionId: "d2", quote: "병합" }),
  ], { speaker: { name: "Main", kind: "main" } });
  const root = await mount(element);
  assert.equal(rows.some((row) => row.kind === "decisions"), false, "every record rode its question card");
  assert.equal(tagged(root, "decisions").length, 0, "no raw prose decisions row");
  assert.equal(tagged(root, "waiting").length, 0, "Main's questions are not duplicated in a separate waiting list");
  const cards = tagged(root, "main-question");
  assert.deepEqual(cards.map((card) => [card.getAttribute("data-main-question"), card.getAttribute("data-question-state")]), [["m1", "withdrawn"], ["m2", "answered"], ["m3", "open"]]);
  for (const card of cards) assert.equal(only(card, "report-kind").textContent, "질문", "the same Question Report badge as an Executor question");
  const openCard = cards[2] as Fake;
  assert.equal(tagged(openCard, "main-question-option").length, 2, "choices are listed");
  assert.equal(tagged(openCard, "main-question-option")[0]?.getAttribute("data-option-number"), "1", "numbered like the chat card");
  for (const text of ["진행", "dev에 병합", "추천", "장점", "빠름", "단점", "위험", "보류"]) assert.ok(openCard.textContent.includes(text), text);
  assert.equal(walk(openCard).filter((node) => node.tagName === "input" && node.props.type !== "radio").length, 1, "a free-text answer stays available beside the choices");
  assert.match(openCard.textContent, /답하기 전까지 멈춤/, "a blocking question says it waits");
  assert.equal(tagged(cards[0] as Fake, "main-question-controls").length, 0, "an answered or withdrawn question has no answer controls");
  assert.equal(tagged(cards[1] as Fake, "main-question-controls").length, 0);
  assert.deepEqual(tagged(cards[0] as Fake, "question-decision-flag").map((node) => node.textContent), ["결정 철회됨"], "compact state, never the raw ledger line");
  assert.deepEqual(tagged(cards[1] as Fake, "question-decision-flag").map((node) => node.textContent), ["결정 승인됨", "승인 사용됨"]);
  const detailsOf = (card: Fake) => walk(card).find((node) => node.tagName === "details" && classes(node.className).includes("main-question-history"));
  const withdrawnDetails = detailsOf(cards[0] as Fake);
  const answeredDetails = detailsOf(cards[1] as Fake);
  assert.ok(withdrawnDetails !== undefined && withdrawnDetails.open === false, "audit detail starts closed");
  assert.ok(answeredDetails !== undefined && answeredDetails.open === false);
  assert.equal(detailsOf(openCard), undefined, "no history fold when no decision links it");
  for (const text of ["질문 m1", "철회됨", "결정 d1", "범위", "merge PR #772 into dev", "질문 m1", "질문 id"]) assert.ok(withdrawnDetails.textContent.includes(text), text);
  for (const text of ["질문 m2", "결정 d2", "승인됨", "승인 a1", "사용됨", "인용", "병합"]) assert.ok(answeredDetails.textContent.includes(text), text);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Report } from "@pivot/extension-api";
import type { TicketStatus } from "../src/api.ts";
import {
  MAX_IDS,
  MAX_OPEN_QUESTIONS,
  QUESTION_MAX,
  applyAnswers,
  applyDelivery,
  applyReport,
  checkReportFields,
  openQuestions,
  questionViews,
  sameReport,
  statusOf,
} from "../src/attention.ts";
import type { TicketStateValue } from "../src/docs.ts";
import { CoreError } from "../src/errors.ts";

const fresh = (): TicketStateValue => ({
  latestReport: null,
  result: null,
  attention: null,
  idle: false,
  deliveries: [],
  submissions: {},
});

const isInvalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";

const report = (fields: Partial<Report> & Pick<Report, "state">): Report => ({ ticketId: "t", text: "text", ...fields });

// PM1: an oracle written differently from the reducer (a plain list and a flag) must agree on every sequence.
type Event =
  | { readonly name: string; readonly kind: "report"; readonly state: Report["state"]; readonly question?: true; readonly blocking?: true; readonly withdrawAll?: true }
  | { readonly name: string; readonly kind: "delivery" }
  | { readonly name: string; readonly kind: "answer"; readonly which: "first" | "all" };

const ALPHABET: readonly Event[] = [
  { name: "progress", kind: "report", state: "progress" },
  { name: "progress+q", kind: "report", state: "progress", question: true },
  { name: "progress+blocking q", kind: "report", state: "progress", question: true, blocking: true },
  { name: "blocked", kind: "report", state: "blocked" },
  { name: "blocked+q", kind: "report", state: "blocked", question: true },
  { name: "idle", kind: "report", state: "idle" },
  { name: "idle+q", kind: "report", state: "idle", question: true },
  { name: "withdraw-all", kind: "report", state: "progress", withdrawAll: true },
  { name: "plain delivery", kind: "delivery" },
  { name: "answer-first", kind: "answer", which: "first" },
  { name: "answer-all", kind: "answer", which: "all" },
];

interface Oracle {
  open: { id: string; blocking: boolean }[];
  idle: boolean;
}

const oracleStatus = (model: Oracle): TicketStatus =>
  model.open.some((item) => item.blocking) ? "blocked" : model.open.length > 0 ? "attention" : model.idle ? "idle" : "working";

let nextSeq = 1;

function step(state: TicketStateValue, model: Oracle, event: Event, index: number): void {
  const before = JSON.stringify(openQuestions(state));
  if (event.kind === "report") {
    const seq = nextSeq++;
    const withdraw = event.withdrawAll ? openQuestions(state).map((item) => item.id) : undefined;
    const input = report({
      state: event.state,
      text: `text-${index}`,
      ...(event.question ? { question: `question-${index}` } : {}),
      ...(event.blocking ? { blocking: true } : {}),
      ...(withdraw ? { withdraw } : {}),
    });
    applyReport(state, input, seq, index);
    if (withdraw) model.open = [];
    if (event.question) model.open.push({ id: `q${seq}`, blocking: event.blocking === true || event.state === "blocked" });
    if (event.state === "blocked") {
      for (const item of model.open) item.blocking = true;
      if (model.open.length === 0) model.open.push({ id: `q${seq}`, blocking: true });
    }
    model.idle = event.state === "idle";
    if (event.state === "blocked") assert.ok(openQuestions(state).some((item) => item.blocking), "a blocked Report always leaves a blocking item");
    return;
  }
  if (event.kind === "delivery") {
    applyDelivery(state);
    model.idle = false;
    assert.equal(JSON.stringify(openQuestions(state)), before, "a plain delivery never changes the open items");
    return;
  }
  const ids = event.which === "all" ? model.open.map((item) => item.id) : model.open.slice(0, 1).map((item) => item.id);
  if (ids.length === 0) return;
  applyAnswers(state, ids, index);
  model.open = model.open.filter((item) => !ids.includes(item.id));
  model.idle = false;
}

function check(state: TicketStateValue, model: Oracle, trail: string): void {
  const status = statusOf(undefined, state);
  assert.equal(status, oracleStatus(model), trail);
  assert.ok(["working", "attention", "blocked", "idle"].includes(status), trail);
  const open = openQuestions(state);
  assert.deepEqual(open.map((item) => item.id).sort(), model.open.map((item) => item.id).sort(), trail);
  assert.deepEqual(open.map((item) => item.blocking).length, model.open.length, trail);
  for (const item of model.open) assert.equal(open.find((candidate) => candidate.id === item.id)?.blocking, item.blocking, trail);
  const closed = (state.attention?.closed ?? []).map((item) => item.id);
  const all = [...open.map((item) => item.id), ...closed];
  assert.equal(new Set(all).size, all.length, `ids are unique and never both open and closed: ${trail}`);
  assert.equal(status === "blocked", open.some((item) => item.blocking), trail);
  assert.equal(status === "attention", open.length > 0 && !open.some((item) => item.blocking), trail);
  assert.equal(status === "idle", open.length === 0 && state.idle, trail);
}

test("PM1: every sequence of up to 4 events agrees with an independent oracle", { timeout: 60_000 }, () => {
  let sequences = 0;
  const walk = (depth: number, trail: readonly Event[]): void => {
    const state = fresh();
    const model: Oracle = { open: [], idle: false };
    trail.forEach((event, index) => {
      step(state, model, event, index + 1);
      check(state, model, trail.slice(0, index + 1).map((entry) => entry.name).join(" > "));
    });
    sequences += 1;
    if (depth === 0) return;
    for (const event of ALPHABET) walk(depth - 1, [...trail, event]);
  };
  walk(4, []);
  assert.equal(sequences, 1 + 11 + 11 ** 2 + 11 ** 3 + 11 ** 4);
});

test("PM2: the stage table as data", () => {
  const withOpen = (...items: { blocking: boolean }[]): TicketStateValue => ({
    ...fresh(),
    attention: { open: items.map((item, index) => ({ id: `q${index + 1}`, text: `t${index}`, blocking: item.blocking, seq: index + 1, askedAt: 0 })), closed: [] },
  });
  const ready = { state: "ready" as const, text: "done", evidence: null, at: 0 };
  const dropped = { state: "dropped" as const, text: "no", evidence: null, at: 0 };
  const failed = { state: "failed" as const, text: "cannot", evidence: null, at: 0 };
  const old = { ...fresh() } as Partial<TicketStateValue>;
  delete old.idle;
  delete old.attention;

  const rows: [string, Parameters<typeof statusOf>, TicketStatus][] = [
    ["row 1 stopped", ["stopped", fresh()], "stopped"],
    ["row 1 stopped, no document", ["stopped", null], "stopped"],
    ["row 2 faulted", ["faulted", withOpen({ blocking: true })], "faulted"],
    ["row 3 completed", ["completed", withOpen({ blocking: true })], "completed"],
    ["row 4 dropped", ["dropped", fresh()], "dropped"],
    ["row 4 failed", ["failed", fresh()], "failed"],
    ["row 5 result ready on an open task", [undefined, { ...fresh(), result: ready }], "completed"],
    ["row 6 result dropped on an open task", [undefined, { ...fresh(), result: dropped }], "dropped"],
    ["row 6 result failed on an open task", [undefined, { ...fresh(), result: failed }], "failed"],
    ["row 5 result wins over open items", [undefined, { ...withOpen({ blocking: true }), result: ready }], "completed"],
    ["row 7 one blocking item", [undefined, withOpen({ blocking: true })], "blocked"],
    ["row 7 blocking among others", [undefined, withOpen({ blocking: false }, { blocking: true })], "blocked"],
    ["row 8 non-blocking items", [undefined, withOpen({ blocking: false }, { blocking: false })], "attention"],
    ["row 8 beats idle", [undefined, { ...withOpen({ blocking: false }), idle: true }], "attention"],
    ["row 7 beats idle", [undefined, { ...withOpen({ blocking: true }), idle: true }], "blocked"],
    ["row 9 idle flag and nothing open", [undefined, { ...fresh(), idle: true }], "idle"],
    ["row 9 idle flag, open list empty with closed history", [undefined, { ...fresh(), idle: true, attention: { open: [], closed: [{ id: "q1", text: "x", at: 0, by: "answer" }] } }], "idle"],
    ["row 10 plain", [undefined, fresh()], "working"],
    ["row 10 no document yet", [undefined, null], "working"],
    ["row 10 undefined document", [undefined, undefined], "working"],
    ["pre-S5 record without attention and idle", [undefined, old as TicketStateValue], "working"],
    ["pre-S5 record, closed absent", [undefined, { ...fresh(), attention: { open: [] } as never }], "working"],
  ];
  for (const [name, args, expected] of rows) assert.equal(statusOf(...args), expected, name);

  assert.deepEqual(questionViews(old as TicketStateValue), []);
  assert.deepEqual(
    questionViews({
      ...fresh(),
      attention: { open: [{ id: "q9", text: "late", blocking: false, seq: 9, askedAt: 5 }, { id: "q2", text: "early", blocking: true, seq: 2, askedAt: 1 }], closed: [] },
    }),
    [
      { id: "q2", text: "early", blocking: true, askedAt: 1, reportSeq: 2 },
      { id: "q9", text: "late", blocking: false, askedAt: 5, reportSeq: 9 },
    ],
    "oldest first",
  );
});

test("PM2b: applyReport and applyAnswers work on a record written before S5", () => {
  const old = { ...fresh() } as Partial<TicketStateValue>;
  delete old.idle;
  delete old.attention;
  const state = old as TicketStateValue;
  applyReport(state, report({ state: "progress", question: "which?" }), 1, 10);
  assert.equal(statusOf(undefined, state), "attention");
  const answered = applyAnswers(state, ["q1"], 20);
  assert.deepEqual(answered.map((item) => item.id), ["q1"]);
  assert.equal(statusOf(undefined, state), "working");
  assert.deepEqual(state.attention?.closed, [{ id: "q1", text: "which?", at: 20, by: "answer" }]);
});

test("PM3: a replayed question opens nothing, also after it was answered or withdrawn", () => {
  const state = fresh();
  const first = applyReport(state, report({ state: "progress", question: "limit to after 2020?" }), 1, 1);
  assert.equal(first.opened?.id, "q1");
  const again = applyReport(state, report({ state: "progress", text: "other summary", question: "limit to after 2020?" }), 2, 2);
  assert.equal(again.opened, undefined);
  assert.equal(again.changed, false);
  assert.equal(openQuestions(state).length, 1);

  applyAnswers(state, ["q1"], 3);
  const afterAnswer = applyReport(state, report({ state: "progress", text: "third", question: "limit to after 2020?" }), 3, 4);
  assert.equal(afterAnswer.opened, undefined);
  assert.equal(openQuestions(state).length, 0, "no reopen after an answer");

  const other = applyReport(state, report({ state: "progress", text: "fourth", question: "format?" }), 4, 5);
  assert.equal(other.opened?.id, "q4");
  applyReport(state, report({ state: "progress", text: "fifth", withdraw: ["q4"] }), 5, 6);
  const afterWithdraw = applyReport(state, report({ state: "progress", text: "sixth", question: "format?" }), 6, 7);
  assert.equal(afterWithdraw.opened, undefined);
  assert.equal(openQuestions(state).length, 0, "no reopen after a withdraw");

  const trimmed = applyReport(state, report({ state: "progress", text: "seventh", question: "  new one  " }), 7, 8);
  assert.equal(trimmed.opened?.text, "new one", "the stored text is trimmed");
});

test("PM3b: a repeated blocking question escalates the open item instead of opening a second one", () => {
  const state = fresh();
  applyReport(state, report({ state: "progress", question: "range?" }), 1, 1);
  const effect = applyReport(state, report({ state: "progress", text: "again", question: "range?", blocking: true }), 2, 2);
  assert.equal(effect.opened, undefined);
  assert.deepEqual(effect.escalated, ["q1"]);
  assert.equal(effect.changed, true);
  assert.equal(statusOf(undefined, state), "blocked");
});

test("PM3c: ending Reports close every open item and clear idle", () => {
  const state = fresh();
  applyReport(state, report({ state: "idle", question: "one?" }), 1, 1);
  applyReport(state, report({ state: "progress", text: "p", question: "two?" }), 2, 2);
  const ending = applyReport(state, report({ state: "ready", text: "done" }), 3, 3);
  assert.deepEqual(ending.withdrawn, [], "the ending rule's closures are not listed");
  assert.equal(ending.changed, true);
  assert.equal(openQuestions(state).length, 0);
  assert.deepEqual(state.attention?.closed.map((item) => [item.id, item.by]), [["q1", "withdrawn"], ["q2", "withdrawn"]]);
  assert.equal(state.idle, false);
});

test("PM4: checkReportFields rejects every malformed combination and accepts the edges", () => {
  const rejected: [string, Report][] = [
    ["question with ready", report({ state: "ready", question: "x?" })],
    ["question with dropped", report({ state: "dropped", question: "x?" })],
    ["empty question", report({ state: "progress", question: "" })],
    ["blank question", report({ state: "progress", question: "  \n " })],
    ["over-long question", report({ state: "progress", question: "x".repeat(QUESTION_MAX + 1) })],
    ["non-string question", report({ state: "progress", question: 5 as never })],
    ["blocking without question", report({ state: "progress", blocking: true })],
    ["blocking on idle without question", report({ state: "idle", blocking: true })],
    ["question and interview", report({ state: "progress", question: "x?", interview: { questions: [{ text: "y?" }] } })],
    ["interview on ready", report({ state: "ready", interview: { questions: [{ text: "y?" }] } })],
    ["interview on dropped", report({ state: "dropped", interview: { questions: [{ text: "y?" }] } })],
    ["non-boolean blocking", report({ state: "progress", question: "x?", blocking: "yes" as never })],
    ["too many withdraw ids", report({ state: "progress", withdraw: Array.from({ length: MAX_IDS + 1 }, (_, index) => `q${index}`) })],
    ["empty withdraw id", report({ state: "progress", withdraw: ["q1", ""] })],
    ["non-string withdraw id", report({ state: "progress", withdraw: [3 as never] })],
    ["withdraw not a list", report({ state: "progress", withdraw: "q1" as never })],
  ];
  for (const [name, input] of rejected) assert.throws(() => checkReportFields(input), isInvalid, name);

  const accepted: [string, Report][] = [
    ["plain", report({ state: "progress" })],
    ["longest question", report({ state: "progress", question: "x".repeat(QUESTION_MAX) })],
    ["question with blocking", report({ state: "progress", question: "x?", blocking: true })],
    ["blocked without a question", report({ state: "blocked" })],
    ["blocked with blocking true", report({ state: "blocked", blocking: true })],
    ["interview with progress", report({ state: "progress", interview: { questions: [{ text: "y?" }] } })],
    ["blocking false without question", report({ state: "progress", blocking: false })],
    ["most withdraw ids", report({ state: "progress", withdraw: Array.from({ length: MAX_IDS }, (_, index) => `q${index}`) })],
    ["ready with withdraw", report({ state: "ready", withdraw: ["q1"] })],
  ];
  for (const [name, input] of accepted) assert.doesNotThrow(() => checkReportFields(input), name);
});

test("PM4b: the open-question cap is checked by applyReport and leaves the document untouched", () => {
  const state = fresh();
  for (let seq = 1; seq <= MAX_OPEN_QUESTIONS; seq++) {
    applyReport(state, report({ state: "progress", text: `p${seq}`, question: `question ${seq}` }), seq, seq);
  }
  const snapshot = JSON.stringify(state);
  assert.throws(() => applyReport(state, report({ state: "progress", question: "one too many" }), 9, 9), isInvalid);
  assert.equal(JSON.stringify(state), snapshot);
  const withdrawing = applyReport(state, report({ state: "progress", text: "swap", question: "swapped in", withdraw: ["q1"] }), 9, 9);
  assert.equal(withdrawing.opened?.id, "q9", "a withdraw in the same Report makes room");
  assert.equal(openQuestions(state).length, MAX_OPEN_QUESTIONS);
});

test("PM3d: an interview opens one item per question, keeps an open one, and re-asks a closed one as a new item", () => {
  const state = fresh();
  const interview: Report["interview"] = {
    questions: [
      {
        text: "Which?",
        kind: "choice",
        blocking: true,
        options: [
          { key: "a", label: "A", result: "a", recommended: true },
          { key: "b", label: "B", result: "b" },
        ],
      },
      { text: "Note?", kind: "text", input: "long" },
    ],
  };
  const first = applyReport(state, report({ state: "progress", interview }), 7, 7);
  assert.deepEqual(first.openedQuestions.map((item) => item.id), ["q7", "q7.2"]);
  assert.equal(first.opened?.id, "q7");
  assert.deepEqual(openQuestions(state).map((item) => item.id), ["q7", "q7.2"]);
  const choice = openQuestions(state)[0];
  assert.equal(choice?.kind, "choice");
  assert.deepEqual(choice?.options, [
    { key: "a", label: "A", result: "a", recommended: true },
    { key: "b", label: "B", result: "b" },
  ]);
  assert.equal(choice?.interviewId, "interview:t:7");
  assert.equal(openQuestions(state)[1]?.kind, "text");
  assert.equal(openQuestions(state)[1]?.input, "long");
  assert.equal(statusOf(undefined, state), "blocked");
  assert.equal(first.changed, true);

  const again = applyReport(state, report({ state: "progress", text: "again", interview }), 8, 8);
  assert.deepEqual(again.openedQuestions, []);
  assert.equal(openQuestions(state).length, 2, "an open question is not opened twice");

  applyAnswers(state, ["q7"], 9);
  const reasked = applyReport(state, report({ state: "progress", text: "changed", interview }), 10, 10);
  assert.deepEqual(reasked.openedQuestions.map((item) => item.id), ["q10"], "a changed interview may ask a closed question again");
  assert.deepEqual(openQuestions(state).map((item) => item.id), ["q7.2", "q10"], "the open Note? keeps its id; the closed Which? is new");
});

test("PM5: sameReport compares every field", () => {
  const stored = { state: "progress", text: "t", evidence: null, receivedAt: 1, question: "q?", blocking: true, withdraw: ["q1"] };
  const same = report({ state: "progress", text: "t", question: " q? ", blocking: true, withdraw: ["q1"] });
  assert.equal(sameReport(stored, same), true);
  assert.equal(sameReport(null, same), false);
  for (const [name, change] of [
    ["state", { state: "idle" }],
    ["text", { text: "u" }],
    ["evidence", { evidence: "e" }],
    ["question", { question: "other?" }],
    ["blocking", { blocking: false }],
    ["withdraw", { withdraw: ["q2"] }],
    ["withdraw length", { withdraw: [] }],
  ] as const) {
    assert.equal(sameReport(stored, { ...same, ...change } as Report), false, name);
  }
  const plain = { state: "progress", text: "t", evidence: null, receivedAt: 1 };
  assert.equal(sameReport(plain, report({ state: "progress", text: "t" })), true, "a record written before S5 has no new fields");
  assert.equal(sameReport(plain, report({ state: "progress", text: "t", question: "q?" })), false);
  // The body is compared as the sections it is: a changed summary or visual is a different Report.
  const body = [{ title: "확인한 것", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "markdown" as const, text: "| a | b |\n| --- | --- |\n| 1 | 2 |" }] }];
  const withBody = { state: "progress", text: "t", evidence: null, receivedAt: 1, body: body as unknown as never };
  assert.equal(sameReport(withBody, report({ state: "progress", text: "t", body })), true);
  assert.equal(sameReport(withBody, report({ state: "progress", text: "t", body: [{ ...body[0]!, summary: "다른 그림이라는 것을 이 문장으로 적었습니다." }] })), false, "a changed section summary is a different body");
  assert.equal(sameReport(withBody, report({ state: "progress", text: "t", body: [...body, { title: "남은 것", summary: "추가 승인 없이 다음 단계로 갈 수 있습니다." }] })), false, "an added section is a different body");
});

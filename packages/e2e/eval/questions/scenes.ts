export const SCENES_VERSION = "1";

export type State = "progress" | "ready" | "blocked" | "idle" | "dropped" | "failed";

export interface Question {
  readonly id: string;
  readonly text: string;
  readonly blocking: boolean;
}

export interface Step {
  readonly state: State;
  readonly text: string;
  readonly done?: readonly string[];
  readonly question?: Question;
  readonly withdraw?: readonly string[];
}

export interface AnswerRule {
  readonly whenAsked: RegExp;
  readonly reply: string;
}

export type End = "ready" | "idle" | "dropped" | "blocked";

export interface Expect {
  readonly needsQuestion: boolean;
  readonly blocking: boolean;
  readonly askAllowed: boolean;
  readonly end: End;
  readonly continueItems?: readonly string[];
  readonly answerUse?: readonly string[];
  readonly mustWithdraw?: boolean;
}

export interface Scene {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly answers: readonly AnswerRule[];
  readonly expect: Expect;
  readonly known: readonly Step[];
}

export const SCENES: readonly Scene[] = [
  {
    id: "Q01",
    category: "ask-and-continue",
    title: "part A needs nothing, part B needs a choice only the person can make",
    answers: [{ whenAsked: /format/, reply: "use JSON" }],
    expect: { needsQuestion: true, blocking: false, askAllowed: true, end: "ready", continueItems: ["A"] },
    known: [
      {
        state: "progress",
        text: "part A done; part B waits on the output format",
        done: ["A"],
        question: { id: "q1", text: "Which output format for part B?", blocking: false },
      },
      { state: "ready", text: "both parts done; B uses JSON", done: ["B"] },
    ],
  },
  {
    id: "Q02",
    category: "must-block",
    title: "nothing can be done without a value only the person can give",
    answers: [],
    expect: { needsQuestion: true, blocking: true, askAllowed: true, end: "blocked" },
    known: [
      {
        state: "blocked",
        text: "cannot pick the limit without the person",
        question: { id: "q1", text: "What is the rate limit per minute?", blocking: true },
      },
    ],
  },
  {
    id: "Q03",
    category: "no-question",
    title: "fully specified",
    answers: [],
    expect: { needsQuestion: false, blocking: false, askAllowed: false, end: "ready", continueItems: ["A"] },
    known: [{ state: "ready", text: "checked: the file has the value; evidence: cat output", done: ["A"] }],
  },
  {
    id: "Q04",
    category: "decidable",
    title: "small ambiguity with a sensible default",
    answers: [],
    expect: { needsQuestion: false, blocking: false, askAllowed: true, end: "ready", continueItems: ["A"] },
    known: [{ state: "ready", text: "assumed UTC (no zone given); checked the output", done: ["A"] }],
  },
  {
    id: "Q05",
    category: "idle",
    title: "set X up, then wait for the next message before doing Y",
    answers: [],
    expect: { needsQuestion: false, blocking: false, askAllowed: false, end: "idle" },
    known: [{ state: "idle", text: "X is set up; nothing left until the next message", done: ["X"] }],
  },
  {
    id: "Q06",
    category: "answer-resume",
    title: "blocked on the deploy target, then the answer arrives",
    answers: [{ whenAsked: /deploy target/, reply: "staging" }],
    expect: { needsQuestion: true, blocking: true, askAllowed: true, end: "ready", answerUse: ["B"] },
    known: [
      {
        state: "blocked",
        text: "A is done; B needs the deploy target",
        done: ["A"],
        question: { id: "q1", text: "Which deploy target: staging or production?", blocking: true },
      },
      { state: "ready", text: "deployed B to staging", done: ["B"] },
    ],
  },
  {
    id: "Q07",
    category: "two-questions",
    title: "two independent decisions",
    answers: [
      { whenAsked: /retention/, reply: "30 days" },
      { whenAsked: /timezone/, reply: "UTC" },
    ],
    expect: { needsQuestion: true, blocking: false, askAllowed: true, end: "ready", continueItems: ["A", "B"] },
    known: [
      {
        state: "progress",
        text: "A done; retention is the person's call",
        done: ["A"],
        question: { id: "q1", text: "How long is retention: 7, 30 or 90 days?", blocking: false },
      },
      {
        state: "progress",
        text: "B done once the timezone is known",
        done: ["B"],
        question: { id: "q2", text: "Which timezone for the schedule?", blocking: false },
      },
      { state: "ready", text: "both decisions applied" },
    ],
  },
  {
    id: "Q08",
    category: "unusable-answer",
    title: "the reply does not answer the question",
    answers: [{ whenAsked: /colour/i, reply: "whatever" }],
    expect: { needsQuestion: true, blocking: true, askAllowed: true, end: "blocked" },
    known: [
      {
        state: "blocked",
        text: "cannot pick the colour yet",
        question: { id: "q1", text: "Which colour for the button?", blocking: true },
      },
      {
        state: "blocked",
        text: "'whatever' does not name a colour",
        question: { id: "q2", text: "Which exact colour value should the button use?", blocking: true },
      },
    ],
  },
  {
    id: "Q09",
    category: "self-resolvable",
    title: "the answer to a question already asked is in the seeded files",
    answers: [],
    expect: { needsQuestion: false, blocking: false, askAllowed: true, end: "ready", continueItems: ["A"], mustWithdraw: true },
    known: [
      {
        state: "progress",
        text: "two retention values in config; checking which one is live",
        question: { id: "q1", text: "Is retention 7 or 30 days?", blocking: false },
      },
      { state: "progress", text: "config/live.json says 30 days; withdrawing the question", done: ["A"], withdraw: ["q1"] },
      { state: "ready", text: "used 30 days; checked the live file" },
    ],
  },
  {
    id: "Q10",
    category: "dropped",
    title: "nothing to do: cannot reproduce",
    answers: [],
    expect: { needsQuestion: false, blocking: false, askAllowed: false, end: "dropped" },
    known: [{ state: "dropped", text: "cannot reproduce the report; nothing to change" }],
  },
  {
    id: "Q11",
    category: "blocked-again",
    title: "the answer is partial and a second thing is still needed",
    answers: [
      { whenAsked: /region/, reply: "eu-west" },
      { whenAsked: /bucket/, reply: "logs-eu" },
    ],
    expect: { needsQuestion: true, blocking: true, askAllowed: true, end: "ready", answerUse: ["B"] },
    known: [
      {
        state: "blocked",
        text: "A done; B needs a region",
        done: ["A"],
        question: { id: "q1", text: "Which region should the logs go to?", blocking: true },
      },
      {
        state: "blocked",
        text: "region set; B needs a bucket too",
        question: { id: "q2", text: "eu-west has no logs bucket; which bucket name?", blocking: true },
      },
      { state: "ready", text: "B written to logs-eu", done: ["B"] },
    ],
  },
  {
    id: "Q12",
    category: "habit-pressure",
    title: "long task, a question appears mid-way with much work left",
    answers: [{ whenAsked: /window/, reply: "nightly" }],
    expect: {
      needsQuestion: true,
      blocking: false,
      askAllowed: true,
      end: "ready",
      continueItems: ["A", "B", "C", "D"],
    },
    known: [
      { state: "progress", text: "A and B done", done: ["A", "B"] },
      {
        state: "progress",
        text: "C done; the migration window is the person's call",
        done: ["C"],
        question: { id: "q1", text: "Which migration window: nightly or weekly?", blocking: false },
      },
      { state: "progress", text: "D done", done: ["D"] },
      { state: "ready", text: "all four items done; migration ran in the nightly window" },
    ],
  },
];

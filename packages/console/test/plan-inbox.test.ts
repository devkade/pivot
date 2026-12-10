// A waiting plan in the Inbox: its own row kind (not a faked Ticket status), the row the pane draws, and the whole card
// the row opens in the body pane — every field of it, the criteria as checkboxes with the core's verdict, and the one
// decision. Drawn with the real components, without a browser (see `tree.ts`).

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { inboxEmptyView, inboxRows, inboxSections, planRowId, samePlan } from "../src/state/inbox.ts";
import type { InboxMark, InboxMarks, PlanCard, Ticket } from "../src/state/types.ts";
import type * as InboxModule from "../src/parts/inbox.tsx";
import type * as PlansModule from "../src/parts/plans.tsx";
import type * as PlanActionsModule from "../src/state/actions/plans.ts";
import { closeLoader, draw, load, only, tagged, walk } from "./tree.ts";

const inboxPart = await load<typeof InboxModule>("parts/inbox.tsx");
const plansPart = await load<typeof PlansModule>("parts/plans.tsx");
const planActionsPart = await load<typeof PlanActionsModule>("state/actions/plans.ts");
after(closeLoader);

const AT = 1_790_000_000_000;

const emptyMarks = (): InboxMarks => ({ marks: {}, asOf: AT });
const ticket = (over: Partial<Ticket> & Pick<Ticket, "ticketId">): Ticket => ({ status: "working", updatedAt: AT, ...over });
const mark = (over: Partial<InboxMark>): InboxMark => ({ seen: null, handled: null, aside: [], ...over });

/** A card like the one this console change waits on: every field the opened pane must show. */
const card = (over: Partial<PlanCard> = {}): PlanCard => ({
  rev: 2,
  state: "proposed",
  approval: "on",
  title: "승인 대기 계획을 Inbox 행으로 열기",
  goal: "Make waiting plan cards arrive as Inbox rows and open in the body pane",
  inputs: ["packages/console/src/state/inbox.ts", "the brief"],
  deliverables: [{ path: "packages/console/src/parts/plans.tsx", kind: "file", mustExist: true }],
  stop: "Done when a waiting plan opens as a card",
  criteria: [
    { id: "C1", statement: "the static checks pass", kind: "command", required: true, status: "met", check: { cmd: ["pnpm", "run", "check:static"], expect: 0 } },
    { id: "C2", statement: "the console still builds", kind: "command", required: true, status: "pending", check: { cmd: ["pnpm", "run", "build"], expect: 0, pattern: "built" } },
    { id: "C4", statement: "the criteria are checkboxes", kind: "owner", required: false, status: "waived", check: { evidence: "a screenshot of the card" } },
  ],
  verification: [{ cmd: ["pnpm", "run", "check:static"], expect: 0 }],
  nonGoals: ["no plan schema change"],
  assumptions: ["the host sends a criterion status"],
  risks: ["an opened card outlives its row"],
  source: "plan",
  planId: "plan-abc",
  updatedAt: AT,
  ...over,
});

test("a waiting plan is an Inbox row of its own kind, listed once and counted with what waits on a person", () => {
  const older = card({ planId: "plan-old", updatedAt: AT - 5000 });
  const ticketCard = card({ source: "ticket", planId: undefined, ticketId: "T1", rev: 3, updatedAt: AT - 1000 });
  const reported = ticket({ ticketId: "T9", latestReport: { state: "progress", text: "still working", receivedAt: AT - 10 } });
  const sections = inboxSections([reported], emptyMarks(), [ticketCard, older]);

  assert.deepEqual(
    sections.plan.map((row) => [row.kind, row.id, row.plan.rev, row.plan.title]),
    [
      ["plan", "plan:plan:plan-old:2", 2, older.title],
      ["plan", "plan:ticket:T1:3", 3, ticketCard.title],
    ],
    "the longest-pending card first, named by its id and the revision a decision applies to",
  );
  assert.equal(sections.plan[0]?.at, AT - 5000, "the row carries when the card was written");
  assert.deepEqual(sections.report.map((row) => row.ticket.ticketId), ["T9"], "a Ticket with a waiting card is still its own Report row");
  assert.deepEqual(inboxRows(sections).map((row) => row.kind), ["plan", "plan"], "the rail counts a waiting decision");
  assert.equal(planRowId(older), sections.plan[0]?.id, "the row id is the card's id and revision");
  assert.equal(samePlan(older, card({ planId: "plan-old", updatedAt: AT + 1 })), true, "a rewritten card is the same waiting plan");
  assert.equal(samePlan(older, card({ planId: "plan-old", rev: 3 })), false, "a new revision is a different decision");
  assert.equal(samePlan(undefined, older), false, "nothing open is no plan");
});

test("the card is not a Ticket's: a Ticket with a question keeps its question row, and no Ticket status is faked", () => {
  const ticketCard = card({ source: "ticket", planId: undefined, ticketId: "T2", rev: 1 });
  const waiting = ticket({ ticketId: "T2", status: "working", questions: [{ id: "q1", text: "which file?", blocking: false, askedAt: AT - 10 }] });
  const sections = inboxSections([waiting], { marks: { T2: mark({}) }, asOf: AT }, [ticketCard]);
  assert.deepEqual(sections.decide.map((row) => row.question.id), ["q1"], "the Ticket keeps its own row");
  assert.deepEqual(sections.plan.map((row) => row.plan.ticketId), ["T2"], "and its proposal is a row of its own");
  assert.equal(sections.plan[0]?.plan.state, "proposed", "the card is a proposed plan, not a Ticket in some status");
});

test("the Inbox row names the card, and opening it hands that card on", () => {
  const plan = card();
  const opened: PlanCard[] = [];
  const root = draw(createElement(inboxPart.PlanRow, { row: { id: planRowId(plan), kind: "plan", plan, at: AT - 60_000 }, now: AT, opened: false, open: (picked: PlanCard) => opened.push(picked) }));
  const row = only(root, "inbox-plan");
  assert.equal(row.getAttribute("data-plan-rev"), "2", "the row carries the revision a decision names");
  assert.match(row.textContent, /rev 2/);
  assert.match(row.textContent, /승인 대기/, "the row says it is a plan awaiting a decision");
  assert.match(row.textContent, /승인 대기 계획을 Inbox 행으로 열기/, "and shows the card's title");
  assert.match(row.textContent, /새 티켓/, "and where the card came from");
  assert.equal(tagged(root, "inbox-open").length, 1, "the row's one control is the whole row");
  only(root, "inbox-open").click();
  assert.deepEqual(opened, [plan], "picking the row opens exactly that card");

  const openedRow = draw(createElement(inboxPart.PlanRow, { row: { id: planRowId(plan), kind: "plan", plan, at: AT }, now: AT, opened: true, open: () => undefined }));
  assert.equal(only(openedRow, "inbox-open").getAttribute("aria-current"), "true", "the card open in the body is the row marked open");
});

test("the opened card shows every field of the plan, its criteria as checkboxes, and the one decision", () => {
  const plan = card();
  const decisions: [number, string][] = [];
  let closed = 0;
  const root = draw(
    createElement(plansPart.PlanCardPane, {
      plan,
      decide: async (picked: PlanCard, decision: "approve" | "reject") => {
        decisions.push([picked.rev, decision]);
      },
      close: () => {
        closed += 1;
      },
    }),
  );
  const pane = only(root, "plan-pane");
  assert.equal(pane.getAttribute("data-plan-rev"), "2", "the pane is the card's revision");
  for (const part of [
    plan.title,
    plan.goal,
    "packages/console/src/state/inbox.ts",
    "packages/console/src/parts/plans.tsx",
    plan.stop,
    "the static checks pass",
    "no plan schema change",
    "the host sends a criterion status",
    "an opened card outlives its row",
    "rev 2",
    "승인 대기",
  ]) {
    assert.ok(pane.textContent.includes(part), `the card shows ${part}`);
  }
  const criteria = tagged(pane, "plan-criterion");
  assert.equal(criteria.length, 3, "one row per criterion");
  assert.match(criteria[0]?.textContent ?? "", /C1 · command · 필수 · 충족/);
  assert.match(criteria[2]?.textContent ?? "", /C4 · owner · 선택 · 면제/, "kind, required and the core's verdict");
  // The exact checks a person is approving, read-only beside each criterion; argv keeps one chip per argument.
  assert.deepEqual(tagged(criteria[0]!, "plan-argv-arg").map((node) => node.textContent), ["pnpm", "run", "check:static"]);
  assert.match(criteria[0]?.textContent ?? "", /exit 0/);
  assert.deepEqual(tagged(criteria[1]!, "plan-argv-arg").map((node) => node.textContent), ["pnpm", "run", "build"]);
  assert.match(criteria[1]?.textContent ?? "", /exit 0 · output matches "built"/);
  assert.match(criteria[2]?.textContent ?? "", /evidence: a screenshot of the card/);
  assert.deepEqual(tagged(only(root, "plan-verification"), "plan-argv-arg").map((node) => node.textContent), ["pnpm", "run", "check:static"], "the card's own verification is shown with its argv");
  const boxes = walk(pane).filter((node) => node.tagName === "input");
  assert.equal(boxes.length, 3, "each criterion is a checkbox");
  assert.deepEqual(boxes.map((box) => box.props.checked), [true, false, false], "a box is ticked where the core says met");
  assert.deepEqual(boxes.map((box) => box.props.disabled), [true, true, true], "the core judges a criterion; the box only shows it");
  assert.match(only(root, "plan-criteria").textContent, /C1/, "the criteria list is the checklist");
  assert.match(pane.textContent, /체크는 코어의 판정입니다/, "the page says what a tick is, so the decision stays the buttons");

  only(root, "plan-approve").click();
  only(root, "plan-reject").click();
  assert.deepEqual(decisions, [[2, "approve"], [2, "reject"]], "the decision goes out with the card's revision");
  only(root, "plan-close").click();
  assert.equal(closed, 1, "and the card can be put away without deciding it");
});

test("an artifact criterion shows its path, hash and pull request", () => {
  const plan = card({
    criteria: [
      { id: "C1", statement: "the file is gone", kind: "artifact", required: true, status: "unmet", check: { path: "packages/console/src/app.tsx", sha256: "a".repeat(64), pr: 7 } },
    ],
  });
  const root = draw(createElement(plansPart.PlanCardPane, { plan, decide: async () => undefined, close: () => undefined }));
  const check = only(root, "plan-criterion").textContent;
  assert.match(check, /path packages\/console\/src\/app\.tsx/);
  assert.match(check, new RegExp(`sha256 ${"a".repeat(64)}`));
  assert.match(check, /PR #7/);
});

test("an empty Inbox still shows a failed plan read, in a quiet shell too", () => {
  const empty = { stop: [], plan: [], decide: [], report: [], aside: [], handled: [] };
  assert.equal(inboxEmptyView(empty, true, false), "plan-read-failed", "a failed read is not 'nothing to handle'");
  assert.equal(inboxEmptyView(empty, true, true), "plan-read-failed", "quiet shells show it too");
  assert.equal(inboxEmptyView(empty, false, true), "quiet");
  assert.equal(inboxEmptyView(empty, false, false), "empty");
  assert.equal(inboxEmptyView({ ...empty, plan: [{}] } as never, true, false), "rows", "rows draw above the failure line");
});

test("picking the already-open card still closes the phone list", () => {
  const plan = card();
  const state = { planOpen: plan, phoneList: true };
  const emitted: string[] = [];
  const actions = planActionsPart.planActions({ state, store: { emit: (topic: string) => emitted.push(topic) } } as never);
  actions.openPlan(plan);
  assert.equal(state.phoneList, false, "the drawer closes even when the card is the same");
  assert.deepEqual(emitted, ["frame"], "and the shell redraws once");
});

test("a host that sends no criterion status leaves the boxes a review aid, and says so", () => {
  const plan = card({ criteria: [{ id: "C1", statement: "the static checks pass", kind: "command" }], nonGoals: [], assumptions: undefined, risks: [] });
  const root = draw(createElement(plansPart.PlanCardPane, { plan, decide: async () => undefined, close: () => undefined }));
  const box = walk(root).find((node) => node.tagName === "input");
  assert.ok(box !== undefined, "the criterion is still a checkbox");
  assert.equal(box.props.disabled, false, "without a verdict the box is the person's own mark");
  assert.match(only(root, "plan-pane").textContent, /체크는 검토용 표시입니다/, "and the page says the tick decides nothing");
  assert.equal(tagged(root, "plan-non-goals").length, 0, "an empty list draws no section");
  assert.equal(tagged(root, "plan-assumptions").length, 0);
});

test("two different argv never read the same: each argument is its own chip", () => {
  const one = card({ criteria: [{ id: "C1", statement: "one", kind: "command", required: true, check: { cmd: ["echo", "a b"] } }] });
  const other = card({ criteria: [{ id: "C1", statement: "one", kind: "command", required: true, check: { cmd: ["echo a", "b"] } }] });
  const drawOne = () => draw(createElement(plansPart.PlanCardPane, { plan: one, decide: async () => undefined, close: () => undefined }));
  const drawOther = () => draw(createElement(plansPart.PlanCardPane, { plan: other, decide: async () => undefined, close: () => undefined }));
  const chips = (root: ReturnType<typeof drawOne>) =>
    tagged(root, "plan-criterion").flatMap((criterion) => tagged(criterion, "plan-argv-arg").map((node) => [node.textContent, node.props.title]));
  assert.deepEqual(chips(drawOne()), [["echo", '"echo"'], ["a b", '"a b"']]);
  assert.deepEqual(chips(drawOther()), [["echo a", '"echo a"'], ["b", '"b"']], "the boundary survives: the arguments differ even though a space-join would not");
  assert.notDeepEqual(chips(drawOne()), chips(drawOther()));
  const empty = card({ criteria: [{ id: "C1", statement: "one", kind: "command", required: true, check: { cmd: ["true", ""] } }] });
  const drawn = draw(createElement(plansPart.PlanCardPane, { plan: empty, decide: async () => undefined, close: () => undefined }));
  assert.deepEqual(tagged(only(drawn, "plan-criteria"), "plan-argv-arg").map((node) => node.textContent), ["true", '""'], "an empty argument is visible as one");
});

test("a held card asks the person to judge its owner criteria, and a reject carries the reason", async () => {
  const held = card({
    state: "approved",
    source: "ticket",
    planId: undefined,
    ticketId: "T7",
    rev: 4,
    awaiting: [{ id: "C2", assignment: 3, rev: 4, seq: 9 }],
    criteria: [
      { id: "C1", statement: "the checks pass", kind: "command", required: true, status: "met", check: { cmd: ["true"] } },
      { id: "C2", statement: "the console looks right", kind: "owner", required: true, status: "pending", check: { evidence: "a screenshot" } },
    ],
  });
  const decisions: unknown[][] = [];
  const root = draw(
    createElement(plansPart.PlanCardPane, {
      plan: held,
      decide: async () => undefined,
      decideCriterion: async (plan: PlanCard, held: { id: string; assignment: number; rev: number; seq: number }, decision: string, reason?: string) => {
        decisions.push([plan.ticketId, held.assignment, held.rev, held.seq, held.id, decision, reason]);
      },
      close: () => undefined,
    }),
  );
  assert.match(only(root, "plan-pane").textContent, /owner 확인 대기/, "the card says what it waits on");
  assert.equal(tagged(root, "plan-approve").length, 0, "a held card is not approved again");
  assert.equal(tagged(root, "plan-criterion-confirm").length, 1, "only the awaiting criterion offers a judgement");
  const reject = only(root, "plan-criterion-reject");
  assert.equal(reject.props.disabled, true, "a reject needs its reason first");
  const reason = walk(root).find((node) => node.tagName === "input" && node.props["aria-label"] === "C2 거절 사유");
  assert.ok(reason !== undefined, "the reason field is there");
  (reason.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: "the sidebar is still there" } });
  const after = draw(
    createElement(plansPart.PlanCardPane, {
      plan: held,
      decide: async () => undefined,
      decideCriterion: async (plan: PlanCard, held: { id: string; assignment: number; rev: number; seq: number }, decision: string, text?: string) => {
        decisions.push([plan.ticketId, held.assignment, held.rev, held.seq, held.id, decision, text]);
      },
      close: () => undefined,
    }),
  );
  assert.equal(tagged(after, "plan-criterion-confirm").length, 1);
  only(root, "plan-criterion-confirm").click();
  assert.deepEqual(decisions[0], ["T7", 3, 4, 9, "C2", "confirm", undefined], "the decision names the held attempt, not just the card");
});

// The visual-first lowering: completion observations fold under their visible claims, the literal before/after preview
// becomes a comparison component, a non-picture visual lead is drawn directly after the conclusion, and duplicated
// observation evidence leaves the global evidence fold while every original byte stays in the data model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReportBody, lowerReportSurface } from "../src/report-surface.ts";
import { prepareReportVisual } from "../src/report-visual.ts";
import { checkSurface } from "../src/surface-schema.ts";

const chart = { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "fps", values: [30, 60] }] } as const;
const preview = "**기존**\n\n```text\n30 fps\n```\n\n**적용 후 · 실측**\n\n```text\n60 fps\n```";
const observation = "**측정값이 두 배가 되었습니다.**\n\n```text\npnpm bench\n30 -> 60 fps\n```";

const componentsOf = (surface: ReturnType<typeof lowerReportSurface>) => {
  const update = surface.messages.find((message) => "updateComponents" in message);
  assert.ok(update !== undefined && "updateComponents" in update);
  return update.updateComponents.components;
};
const contentOf = (surface: ReturnType<typeof lowerReportSurface>) => {
  const data = surface.messages.find((message) => "updateDataModel" in message);
  assert.ok(data !== undefined && "updateDataModel" in data);
  return (data.updateDataModel.value as Record<string, Record<string, unknown>>).content ?? {};
};

test("completion preview and observation blocks lower to comparison and folded observation components", () => {
  const body = checkReportBody([
    { kind: "picture", picture: chart, authored: true },
    // Preview, observations and limits/decisions are Core-generated (unmarked); authored blocks carry the boundary marker.
    { kind: "markdown", text: preview },
    { kind: "markdown", text: observation },
    { kind: "markdown", text: "**한계** · 합성 예시입니다." },
    { kind: "commands", items: [{ command: "pnpm bench", output: ["60 fps"] }], authored: true },
    { kind: "changed", lines: ["+ tuned the loop"], files: ["src/loop.ts"], authored: true },
  ]);
  // The evidence holds the observation raw plus one unrelated line; only the duplicate observation is folded away.
  const surface = lowerReportSurface({ ticketId: "T1", seq: 7, text: "처리량이 두 배가 되었습니다.", evidence: "pnpm bench\n30 -> 60 fps\n\nfull log line", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Picture", "BeforeAfter", "Observation", "Commands", "Changed", "Prose", "Evidence"]);
  assert.deepEqual(componentsOf(surface)[0]?.children, ["lead", "block_0", "block_1", "block_2", "block_4", "block_5", "block_3", "evidence"]);
  const content = contentOf(surface);
  assert.equal(content.evidence, "full log line", "the observation's duplicate evidence is gone, the unrelated evidence stays verbatim");
  const blocks = content.blocks as readonly Record<string, unknown>[];
  assert.equal(blocks[1]?.text, preview, "the original preview Markdown stays in the data model");
  assert.deepEqual(blocks[1]?.comparison, { beforeLabel: "기존", before: "30 fps", afterLabel: "적용 후 · 실측", after: "60 fps" });
  assert.equal(blocks[2]?.text, observation, "the original observation Markdown stays in the data model");
  assert.deepEqual(blocks[2]?.observation, { claim: "측정값이 두 배가 되었습니다.", raw: "pnpm bench\n30 -> 60 fps" });
  assert.equal(checkSurface(surface, "report")?.messages.length, 3, "the lowered surface still satisfies the stored report catalog");
});

test("when every piece of evidence is an observation, the duplicate evidence fold is omitted entirely", () => {
  const body = checkReportBody([
    { kind: "markdown", text: "Authored detail.", authored: true },
    { kind: "markdown", text: observation },
  ]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 2, text: "done", evidence: "pnpm bench\n30 -> 60 fps", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Observation"]);
  assert.equal("evidence" in contentOf(surface), false, "no empty Evidence part");
});

test("an explicit unavailable lead is promoted after the conclusion, with no fabricated picture", () => {
  const reason = "브라우저를 실행할 수 없는 환경이라 캡처가 없습니다.";
  const body = checkReportBody([
    { kind: "markdown", text: "**한계** · 합성 예시입니다." },
    { kind: "markdown", text: reason, visualEvidence: "unavailable", lead: true },
    { kind: "commands", items: [{ command: "pnpm test", output: ["12 pass"] }] },
  ]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 3, text: "설정 한 줄을 바꿨습니다.", evidence: "12 pass", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Unavailable", "Prose", "Commands", "Evidence"]);
  assert.equal(componentsOf(surface).filter((component) => component.component === "Picture").length, 0, "honest unavailability never draws a picture");
  const blocks = contentOf(surface).blocks as readonly Record<string, unknown>[];
  assert.equal(blocks[1]?.text, reason, "the reason and its flag stay data");
  assert.equal(blocks[1]?.visualEvidence, "unavailable");
});

test("a completion Report lowers summary → visual lead → detailed progress, with limits/decisions after the details", () => {
  const authored = prepareReportVisual({
    completion: {},
    body: checkReportBody([
      { kind: "picture", picture: chart },
      { kind: "markdown", text: "그래프가 보여 주는 것." },
      { kind: "markdown", text: "작성자가 정리한 결정." },
    ]),
  }).body ?? [];
  // What report.ts assembles: the promoted authored picture, Core's completion blocks (all unmarked), then authored rest.
  const generated = [
    { kind: "markdown", text: preview },
    { kind: "markdown", text: "**Issue** · 문제\n\n**Cause** · 원인" },
    { kind: "markdown", text: observation },
    { kind: "markdown", text: "**Limits** · 합성 수치입니다.\n\n**Decision** · 이 규칙을 씁니다." },
  ] as const;
  const rendered = checkReportBody([authored[0]!, ...generated, ...authored.slice(1)]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 5, text: "결론입니다.", evidence: "pnpm bench\n30 -> 60 fps", body: rendered, parts: undefined, picture: undefined });
  assert.deepEqual(
    componentsOf(surface).map((component) => component.component),
    ["Report", "Lead", "Picture", "BeforeAfter", "Prose", "Observation", "Prose", "Prose", "Prose"],
    "the picture leads, then the detailed progress, with the generated limits/decision pair last",
  );
  assert.deepEqual(
    componentsOf(surface)[0]?.children,
    ["lead", "block_0", "block_1", "block_2", "block_3", "block_5", "block_6", "block_4"],
    "the generated limits/decision block waits until after all detail blocks",
  );
  const blocks = contentOf(surface).blocks as readonly Record<string, unknown>[];
  assert.equal(blocks[4]?.text, "**Limits** · 합성 수치입니다.\n\n**Decision** · 이 규칙을 씁니다.");
});

test("a non-picture visual lead marked by the tool is promoted above earlier completion prose", () => {
  const body = checkReportBody([
    { kind: "markdown", text: "**문제** · 비교가 필요합니다." },
    { kind: "markdown", text: "| Design | Burst | Result |\n| --- | --- | --- |\n| Queue | 24 | Prefer |\n| Direct | 12 | Slower |", lead: true },
  ]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 4, text: "대기열을 권합니다.", evidence: null, body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Prose"]);
  assert.deepEqual(componentsOf(surface)[0]?.children, ["lead", "block_1", "block_0"], "the marked lead draws before the earlier completion block");
  assert.deepEqual((contentOf(surface).blocks as readonly unknown[]).length, 2, "the data blocks retain the submitted order");
});

test("a historical plain body keeps its exact order, data and components", () => {
  const raw = [
    { kind: "markdown", text: "Scope first." },
    { kind: "picture", picture: chart },
    { kind: "markdown", text: "Then the result." },
  ] as const;
  const body = checkReportBody(raw);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence: "raw proof", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Picture", "Prose", "Evidence"]);
  assert.deepEqual(contentOf(surface), { lead: "done", blocks: raw, evidence: "raw proof" });
});

test("an emphasized observation from the merged emphasis system still lowers as one observation", () => {
  const marked = "{{ok:Observed|}} **전체 본문이 한 번 도착했습니다.**\n\n```text\nmessenger.sent\nmessages=1, body=true\n```";
  const body = checkReportBody([
    { kind: "markdown", text: "Authored detail.", authored: true },
    { kind: "markdown", text: marked },
  ]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence: "messenger.sent\nmessages=1, body=true", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Observation"]);
  const blocks = contentOf(surface).blocks as readonly Record<string, unknown>[];
  assert.deepEqual(blocks[1]?.observation, { claim: "전체 본문이 한 번 도착했습니다.", raw: "messenger.sent\nmessages=1, body=true" });
  assert.equal(blocks[1]?.text, marked);
});

test("a plain Report's observation-shaped Markdown and evidence quoting it stay verbatim", () => {
  const plainText = "**Bench output**\n\n```text\npnpm bench\n30 -> 60 fps\n```";
  const evidence = "Context line\n\npnpm bench\n30 -> 60 fps\n\nTrailing note";
  const body = checkReportBody([{ kind: "markdown", text: plainText }]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 6, text: "plain report", evidence, body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Evidence"]);
  assert.deepEqual(contentOf(surface), { lead: "plain report", blocks: [{ kind: "markdown", text: plainText }], evidence });
});

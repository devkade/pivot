// The section lowering and the old stored surfaces: a section body lowers each section's title, summary, visuals and
// folded proof in order; Core's own prose (question context, work line) draws after the lead and before the sections;
// an explicit unavailable note draws no picture; and a completion surface stored before sections still reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
import { checkReportBody, lowerReportSurface } from "../src/report-surface.ts";
import { checkSurface } from "../src/surface-schema.ts";

const chart = { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "fps", values: [30, 60] }] } as const;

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

test("a section body lowers to one numbered Section per section, with its visuals and folded proof in order", () => {
  const body = checkReportBody([
    {
      title: "처리량",
      summary: "그래프는 처리량이 두 배가 되었음을 보여 줍니다.",
      visuals: [
        { kind: "picture", picture: chart },
        { kind: "markdown", text: "그래프 아래에 읽는 한 줄." },
      ],
      proof: { kind: "commands", items: [{ command: "pnpm bench", output: ["30 -> 60 fps"] }] },
    },
    { title: "남은 것", summary: "추가 승인 없이 다음 단계로 갈 수 있습니다." },
  ]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 7, text: "처리량이 두 배가 되었습니다.", evidence: "pnpm bench\n30 -> 60 fps", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Picture", "Prose", "Commands", "Proof", "Section", "Section", "Evidence"]);
  assert.deepEqual(componentsOf(surface)[0]?.children, ["lead", "section-0", "section-1", "evidence"]);
  assert.deepEqual(componentsOf(surface).find((component) => component.id === "section-0")?.children, ["section-0-v0", "section-0-v1", "section-0-proof"]);
  const content = contentOf(surface);
  assert.equal(content.lead, "처리량이 두 배가 되었습니다.");
  const sections = content.sections as readonly Record<string, unknown>[];
  assert.equal(sections[0]?.title, "처리량");
  assert.equal(sections[0]?.summary, "그래프는 처리량이 두 배가 되었음을 보여 줍니다.");
  assert.deepEqual(sections[0]?.proof, { kind: "commands", items: [{ command: "pnpm bench", output: ["30 -> 60 fps"] }] });
  assert.equal(content.evidence, "pnpm bench\n30 -> 60 fps", "the writer's evidence stays verbatim in the fold, never deduplicated");
  assert.equal(checkSurface(surface, "report")?.messages.length, 3);
});

test("Core's own prose (question context and work line) draws after the lead and before the writer's sections", () => {
  const sections = checkReportBody([{ title: "제안", summary: "이 시각 자료가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "picture", picture: chart }] }]);
  const surface = lowerReportSurface({
    ticketId: "T1", seq: 5, text: "결론입니다.", evidence: null, parts: undefined, picture: undefined,
    blocks: [{ kind: "markdown", text: "**Goal** · Export the orders" }, { kind: "markdown", text: "feat/export · PR #42 · CI pass · open" }],
    body: sections,
  });
  assert.deepEqual(componentsOf(surface)[0]?.children, ["lead", "block-0", "block-1", "section-0"]);
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Prose", "Picture", "Section"]);
  assert.deepEqual(contentOf(surface).blocks, [{ kind: "markdown", text: "**Goal** · Export the orders" }, { kind: "markdown", text: "feat/export · PR #42 · CI pass · open" }]);
});

test("an explicit unavailable first visual lowers to the honest note, with no fabricated picture", () => {
  const reason = "브라우저를 실행할 수 없는 환경이라 캡처가 없습니다.";
  const body = checkReportBody([
    { title: "변경", summary: "설정 한 줄만 바뀌었고 그려 볼 화면이 없습니다.", visuals: [{ kind: "markdown", text: reason, visualEvidence: "unavailable" }] },
    { title: "검증", summary: "테스트 한 개가 통과했습니다.", visuals: [{ kind: "commands", items: [{ command: "pnpm test", output: ["12 pass"] }] }] },
  ]);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 3, text: "설정 한 줄을 바꿨습니다.", evidence: "12 pass", body, parts: undefined, picture: undefined });
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Unavailable", "Section", "Commands", "Section", "Evidence"]);
  assert.equal(componentsOf(surface).filter((component) => component.component === "Picture").length, 0, "honest unavailability never draws a picture");
  const sections = contentOf(surface).sections as readonly { readonly visuals: readonly Record<string, unknown>[] }[];
  assert.equal(sections[0]?.visuals[0]?.visualEvidence, "unavailable");
  assert.equal(sections[0]?.visuals[0]?.text, reason, "the reason stays data");
});

test("a completion surface stored before sections still satisfies the report catalog", () => {
  const preview = "**기존**\n\n```text\n30 fps\n```\n\n**적용 후 · 실측**\n\n```text\n60 fps\n```";
  const observation = "**측정값이 두 배가 되었습니다.**\n\n```text\npnpm bench\n30 -> 60 fps\n```";
  const surfaceId = "report:T1:1";
  const stored = {
    messages: [
      { version: "1.0", createSurface: { surfaceId, catalogId: SURFACE_CATALOGS.report } },
      {
        version: "1.0",
        updateComponents: {
          surfaceId,
          components: [
            { id: "root", component: "Report", children: ["lead", "block-0", "block-1", "block-2", "block-3", "evidence"] },
            { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
            { id: "block-0", component: "BeforeAfter", beforeLabel: { "@path": "/content/blocks/0/comparison/beforeLabel" }, before: { "@path": "/content/blocks/0/comparison/before" }, afterLabel: { "@path": "/content/blocks/0/comparison/afterLabel" }, after: { "@path": "/content/blocks/0/comparison/after" } },
            { id: "block-1", component: "Observation", claim: { "@path": "/content/blocks/1/observation/claim" }, raw: { "@path": "/content/blocks/1/observation/raw" } },
            { id: "block-2", component: "Commands", items: { "@path": "/content/blocks/2/items" } },
            { id: "block-3", component: "Prose", text: { "@path": "/content/blocks/3/text" } },
            { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
          ],
        },
      },
      {
        version: "1.0",
        updateDataModel: {
          surfaceId,
          path: "/",
          value: {
            content: {
              lead: "처리량이 두 배가 되었습니다.",
              blocks: [
                { kind: "markdown", text: preview, comparison: { beforeLabel: "기존", before: "30 fps", afterLabel: "적용 후 · 실측", after: "60 fps" } },
                { kind: "markdown", text: observation, observation: { claim: "측정값이 두 배가 되었습니다.", raw: "pnpm bench\n30 -> 60 fps" } },
                { kind: "commands", items: [{ command: "pnpm bench", output: ["60 fps"] }] },
                { kind: "markdown", text: "**검증 범위** · 실제 채널 발송은 검증하지 않았습니다." },
              ],
              evidence: "supplemental evidence",
            },
          },
        },
      },
    ],
  };
  assert.equal(checkSurface(stored, "report")?.messages.length, 3, "the stored completion surface keeps its comparison and observation components");
});

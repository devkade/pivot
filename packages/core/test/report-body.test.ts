// A new Report gives its body as sections: a title, one to three lines on what its visuals show, the visuals in the
// writer's order and an optional folded proof. The fixed section order and the one-picture rule are the older `parts`
// form, which keeps lowering to exactly what it did.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
import { checkReportBody, checkReportParts, lowerReportSurface } from "../src/report-surface.ts";
import { CoreError } from "../src/errors.ts";
import { checkSurface } from "../src/surface-schema.ts";

const flow = { type: "pele", source: "flowchart LR\nperson -->|asks| core" } as const;
const chart = { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "pass", values: [1, 2] }] } as const;

const sections = [
  {
    title: "제안 흐름",
    summary: "사람이 묻고 core가 답하는 한 흐름입니다.",
    visuals: [
      { kind: "picture", picture: flow },
      { kind: "markdown", text: "What the picture shows." },
    ],
  },
  {
    title: "바뀐 것",
    summary: "한 파일에 한 줄이 바뀌었습니다.",
    visuals: [
      { kind: "picture", picture: chart },
      { kind: "changed", lines: ["+ added.ts"], files: ["added.ts"] },
    ],
    proof: { kind: "commands", items: [{ command: "pnpm test", output: ["1 pass"] }] },
  },
  {
    title: "검증",
    summary: "테스트 하나가 통과했습니다.",
    visuals: [{ kind: "commands", items: [{ command: "node --test", output: ["pass 1"] }] }],
  },
  {
    title: "남은 것",
    summary: "추가 승인 없이 다음 단계로 갈 수 있습니다.",
  },
] as const;

const lowered = (body: unknown, evidence: string | null = null) =>
  lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence, body: checkReportBody(body), parts: undefined, picture: undefined });

const componentsOf = (surface: ReturnType<typeof lowerReportSurface>) => {
  const update = surface.messages.find((message) => "updateComponents" in message);
  assert.ok(update !== undefined && "updateComponents" in update);
  return update.updateComponents.components;
};

const contentOf = (surface: ReturnType<typeof lowerReportSurface>) => {
  const data = surface.messages.find((message) => "updateDataModel" in message);
  assert.ok(data !== undefined && "updateDataModel" in data);
  const value = data.updateDataModel.value as Record<string, Record<string, unknown>>;
  return value.content ?? {};
};

test("a section body lowers its sections in order, with every visual and its folded proof inside its section", () => {
  assert.deepEqual(checkReportBody(sections), sections, "the sections a model wrote are the sections the surface carries");
  const surface = lowered(sections);
  const components = componentsOf(surface);
  assert.deepEqual(components[0], { id: "root", component: "Report", children: ["lead", "section-0", "section-1", "section-2", "section-3"] });
  assert.deepEqual(
    components.filter((component) => component.component === "Section").map((component) => [component.id, component.children]),
    [
      ["section-0", ["section-0-v0", "section-0-v1"]],
      ["section-1", ["section-1-v0", "section-1-v1", "section-1-proof"]],
      ["section-2", ["section-2-v0"]],
      ["section-3", []],
    ],
  );
  assert.deepEqual(
    components.filter((component) => component.id.startsWith("section-")).map((component) => component.component),
    ["Picture", "Prose", "Section", "Picture", "Changed", "Commands", "Proof", "Section", "Commands", "Section", "Section"],
  );
  assert.deepEqual(components.find((component) => component.id === "section-1-proof")?.children, ["section-1-proof-block"]);
  const content = contentOf(surface);
  assert.equal(content.lead, "done");
  const stored = content.sections as readonly Record<string, unknown>[];
  assert.deepEqual(stored.map((section) => section.title), ["제안 흐름", "바뀐 것", "검증", "남은 것"]);
  assert.deepEqual(stored[0]?.visuals, [{ kind: "picture", picture: flow }, { kind: "markdown", text: "What the picture shows." }]);
  assert.deepEqual(stored[1]?.proof, { kind: "commands", items: [{ command: "pnpm test", output: ["1 pass"] }] }, "the proof stays data inside its section");
  assert.equal("visuals" in (stored[3] ?? {}), true, "a summary-only section keeps an empty visual list");
  assert.deepEqual(stored[3]?.visuals, []);
  assert.equal(checkSurface(surface, "report")?.messages.length, 3, "the lowered surface still satisfies the stored report catalog");
});

test("the evidence fold stays last after the sections, and a Report with no evidence has none", () => {
  const surface = lowered(sections, "ran it");
  assert.deepEqual(componentsOf(surface)[0]?.children, ["lead", "section-0", "section-1", "section-2", "section-3", "evidence"]);
  assert.equal(contentOf(surface).evidence, "ran it");
  assert.equal("evidence" in contentOf(lowered(sections)), false);
});

test("a section body's surface reads back through the one report catalog", () => {
  const surface = lowered(sections);
  assert.equal(checkSurface(surface, "report")?.messages.length, 3);
  const create = surface.messages[0];
  assert.equal(create !== undefined && "createSurface" in create ? create.createSurface.catalogId : undefined, SURFACE_CATALOGS.report);
});

test("a Report with no body lowers to exactly the parts it always did", () => {
  const picture = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] } as const;
  const parts = checkReportParts({ how: "Rebuilt the wrapper.", commands: [{ command: "pnpm test", output: ["1 pass"] }] }, picture);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 4, text: "The build passes.", evidence: "1 pass", parts, picture });
  assert.deepEqual(surface.messages[0], { version: "1.0", createSurface: { surfaceId: "report:T1:4", catalogId: SURFACE_CATALOGS.report } });
  assert.deepEqual(componentsOf(surface), [
    { id: "root", component: "Report", children: ["lead", "how", "picture", "commands", "evidence"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "how", component: "How", text: { "@path": "/content/how" } },
    { id: "picture", component: "Picture", picture: { "@path": "/content/picture" } },
    { id: "commands", component: "Commands", items: { "@path": "/content/commands" } },
    { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
  ]);
  assert.deepEqual(contentOf(surface), {
    lead: "The build passes.",
    how: "Rebuilt the wrapper.",
    picture,
    commands: [{ command: "pnpm test", output: ["1 pass"] }],
    evidence: "1 pass",
  });
});

test("anonymous blocks are refused and the refusal names the section shape", () => {
  const error = (value: unknown): string => {
    try {
      checkReportBody(value);
      assert.fail("expected a refusal");
    } catch (caught) {
      assert.ok(caught instanceof CoreError && caught.code === "invalid_input", String(caught));
      return caught.message;
    }
  };
  assert.match(error([{ kind: "markdown", text: "Only prose." }]), /body is a list of sections, not blocks/);
  assert.match(error([{ kind: "markdown", text: "Only prose." }]), /\{title, summary, visuals\?:\[block\], proof\?:block\}/);
  assert.match(error([{ summary: "A section with no title.", visuals: [{ kind: "markdown", text: "x" }] }]), /body\.0\.title missing/);
});

const invalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";

test("an empty body, an over-long title or summary, too many sections or visuals, or an empty block is refused", () => {
  const section = (over: Record<string, unknown> = {}) => ({ title: "확인한 것", summary: "이 시각 자료가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "markdown", text: "| a | b |\n| --- | --- |\n| 1 | 2 |" }], ...over });
  assert.throws(() => checkReportBody([]), invalid);
  assert.throws(() => checkReportBody([section({ title: "" })]), invalid);
  assert.throws(() => checkReportBody([section({ title: "x".repeat(81) })]), invalid);
  assert.throws(() => checkReportBody([section({ title: "   " })]), invalid);
  assert.throws(() => checkReportBody([section({ summary: "x".repeat(601) })]), invalid);
  assert.throws(() => checkReportBody(Array.from({ length: 13 }, (_, at) => section({ title: `섹션 ${at}` }))), invalid);
  assert.throws(() => checkReportBody([section({ visuals: Array.from({ length: 5 }, () => ({ kind: "markdown", text: "x" })) })]), invalid);
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "markdown", text: "" }] })]), invalid);
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "changed", lines: [], files: [] }] })]), invalid);
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "commands", items: [] }] })]), invalid);
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "summary", text: "x" }] })]), invalid, "the block kinds are closed");
});

test("a summary needs its own detail, and one section cannot repeat another's title or summary", () => {
  const section = (over: Record<string, unknown> = {}) => ({ title: "확인한 것", summary: "이 시각 자료가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "markdown", text: "| a | b |\n| --- | --- |\n| 1 | 2 |" }], ...over });
  for (const summary of ["", "  ", "완료", "verified", "https://example.org/proof", "see report.md"]) {
    assert.throws(() => checkReportBody([section({ summary })]), invalid, `summary ${JSON.stringify(summary)}`);
  }
  assert.throws(() => checkReportBody([section(), section()]), /repeats another section's title/);
  assert.throws(() => checkReportBody([section(), section({ title: "남은 것" })]), /body\.1\.summary.*inline detail/, "a copied summary is refused");
  assert.throws(
    () => checkReportBody([section({ title: "라이브러리가 대신하지 못하는 것" }), section({ title: "다음", summary: "라이브러리가 대신하지 못하는 것" })]),
    /body\.1\.summary.*inline detail/,
    "a summary that only repeats a title is refused",
  );
});

test("every commands block and proof carries verbatim observed output, not an assertion or a bare command", () => {
  const section = (over: Record<string, unknown> = {}) => ({ title: "검증", summary: "테스트 하나가 통과했습니다.", visuals: [{ kind: "commands", items: [{ command: "pnpm test", output: ["1 pass"] }] }], ...over });
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "commands", items: [{ command: "pnpm test", output: [] }] }] })]), /verbatim observed output/);
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "commands", items: [{ command: "pnpm test", output: ["테스트 통과"] }] }] })]), /verbatim observed output/);
  assert.throws(() => checkReportBody([section({ visuals: [{ kind: "commands", items: [{ command: "pnpm test", output: ["https://example.org/proof"] }] }] })]), /verbatim observed output/);
  assert.doesNotThrow(() => checkReportBody([section()]));
  assert.doesNotThrow(() => checkReportBody([section({ proof: { kind: "commands", items: [{ command: "pnpm test", output: ["1 pass"] }] } })]));
  assert.throws(() => checkReportBody([section({ proof: { kind: "markdown", text: "verified" } })]), /verbatim observed output/);
  assert.throws(() => checkReportBody([section({ proof: { kind: "next", question: "q", options: [{ key: "a", label: "A", result: "a" }, { key: "b", label: "B", result: "b" }] } })]), /display-only choices/);
});

test("a next block keeps 2–5 unique choices, at most one recommendation, and no preview picture", () => {
  const next = (options: readonly unknown[]) => checkReportBody([{ title: "다음", summary: "다음 단계 선택지가 둘 있습니다.", visuals: [{ kind: "commands", items: [{ command: "node --test", output: ["1 pass"] }] }, { kind: "next", question: "q", options }] }]);
  assert.throws(() => next([{ key: "a", label: "A", result: "a" }]), invalid);
  assert.throws(() => next([{ key: "a", label: "A", result: "a" }, { key: "a", label: "B", result: "b" }]), invalid);
  assert.throws(() => next([{ key: "a", label: "A", result: "a", recommended: true }, { key: "b", label: "B", result: "b", recommended: true }]), invalid);
  assert.throws(() => next([{ key: "a", label: "A", result: "a", preview: flow }, { key: "b", label: "B", result: "b" }]), invalid, "a new Report's next choices carry no preview");
  assert.doesNotThrow(() => next([{ key: "a", label: "A", result: "a", recommended: true }, { key: "b", label: "B", result: "b" }]));
});

test("a body is capped at 64 KiB, like the parts it replaces", () => {
  const table = (fill: string) => `| a | b |\n| --- | --- |\n| 1 | 2 |\n\n${fill}`.slice(0, 4_000);
  const big = Array.from({ length: 12 }, (_, at) => ({
    title: `섹션 ${at}`,
    summary: "이 시각 자료가 무엇을 보여 주는지 정리했습니다.",
    visuals: Array.from({ length: 4 }, () => ({ kind: "markdown", text: table("y".repeat(4_000)) })),
  }));
  assert.throws(() => checkReportBody(big), /larger than 64 KiB/);
});

test("a section's pictures are checked like any other picture", () => {
  const section = (picture: unknown) => [{ title: "그림", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "picture", picture }] }];
  assert.throws(() => checkReportBody(section({ type: "structure", nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "b" }] })), invalid);
  assert.throws(() => checkReportBody(section({ type: "structure", columns: [["api"]] })), /pele/);
  assert.throws(() => checkReportBody(section({ type: "table", columns: ["a"], rows: [["1"]] })), /Markdown/);
});

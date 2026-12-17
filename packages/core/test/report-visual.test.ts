// The visual-first section contract: a Report's first section holds meaningful visual evidence, or declares honest
// unavailability; the structural parser reads a Markdown table shape without language-specific rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportBlock, ReportSection } from "@pivot/extension-api";
import { blockProblem, hasMarkdownTable, visualLeadProblem } from "../src/report-visual.ts";

const section = (visuals: readonly ReportBlock[] | undefined): ReportSection => ({ title: "확인한 것", summary: "이 시각 자료가 무엇을 보여 주는지 정리했습니다.", ...(visuals === undefined ? {} : { visuals }) });
const chart = { kind: "picture", picture: { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "pass", values: [178, 181] }] } } as const;

test("a Report with no section at all, or whose first section holds no visual, names both ways to satisfy the rule", () => {
  for (const omitted of [undefined, []]) {
    const problem = visualLeadProblem(omitted);
    assert.ok(problem !== undefined);
    assert.match(problem, /body\.0\.visuals is required and must lead with meaningful visual evidence/);
    assert.match(problem, /\{kind:"picture", picture\}/);
    assert.match(problem, /visualEvidence:"unavailable"/);
  }
  assert.match(visualLeadProblem([section(undefined)]) ?? "", /body\.0\.visuals is required/);
  assert.match(visualLeadProblem([section([])]) ?? "", /body\.0\.visuals is required/);
});

test("prose without a table is not a visual lead; display-only choices are not evidence", () => {
  assert.match(visualLeadProblem([section([{ kind: "markdown", text: "The build passes." }])]) ?? "", /markdown without a table/);
  const display = [{ kind: "next", question: "Ship?", options: [{ key: "a", label: "Ship", result: "merges" }, { key: "b", label: "Hold", result: "waits" }] }] as const;
  assert.match(visualLeadProblem([section(display)]) ?? "", /display-only or not evidence/);
  assert.match(visualLeadProblem([section(undefined), section([chart])]) ?? "", /must lead with meaningful visual evidence/, "a visual in a later section is not the Report's lead");
});

test("a meaningful picture, changed block, observed commands or table leads, and later sections may be summary alone", () => {
  assert.equal(visualLeadProblem([section([chart]), section(undefined)]), undefined);
  assert.equal(visualLeadProblem([section([{ kind: "changed", lines: ["+ validated the empty archive"], files: ["src/archive.ts"] }])]), undefined);
  assert.equal(visualLeadProblem([section([{ kind: "commands", items: [{ command: "pnpm test", output: ["1932 pass"] }] }])]), undefined);
  assert.equal(visualLeadProblem([section([{ kind: "markdown", text: "| Design | Burst | Result |\n| --- | --- | --- |\n| Queue | 24 | Prefer |\n| Direct | 12 | Slower |" }])]), undefined);
  assert.equal(blockProblem({ kind: "markdown", text: "A later section may read as prose." }, "body.1.visuals[0]"), undefined);
});

test("blank text pictures, one-value charts and empty sequences are not meaningful evidence", () => {
  assert.match(visualLeadProblem([section([{ kind: "picture", picture: { type: "code", lines: ["  "] } }])]) ?? "", /blank lines/);
  assert.match(visualLeadProblem([section([{ kind: "picture", picture: { type: "tree", lines: [""] } }])]) ?? "", /blank lines/);
  assert.match(visualLeadProblem([section([{ kind: "picture", picture: { type: "chart", variant: "line", categories: ["only"], series: [{ name: "n", values: [1] }] } }])]) ?? "", /at least two categories/);
  assert.match(visualLeadProblem([section([{ kind: "picture", picture: { type: "sequence", actors: ["a", "b"], messages: [{ from: "a", to: "b", label: " " }] } }])]) ?? "", /labelled message/);
  const scatter = section([{ kind: "picture", picture: { type: "chart", variant: "scatter", series: [{ name: "s", points: [{ x: 1, y: 2 }, { x: 2, y: 3 }] }] } }]);
  assert.equal(visualLeadProblem([scatter]), undefined);
  const file = section([{ kind: "picture", picture: { type: "file", path: "shots/after-1440.png", kind: "image" } }]);
  assert.equal(visualLeadProblem([file]), undefined);
  const sequence = section([{ kind: "picture", picture: { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] } }]);
  assert.equal(visualLeadProblem([sequence]), undefined);
});

test("a commands block needs observed output and a changed block needs a line or file", () => {
  assert.match(visualLeadProblem([section([{ kind: "commands", items: [{ command: "pnpm test", output: [] }] }])]) ?? "", /observed output line/);
  assert.match(visualLeadProblem([section([{ kind: "changed", lines: [], files: ["   "] }])]) ?? "", /real changed line or file/);
  assert.match(blockProblem({ kind: "changed", lines: [], files: [] }, "body.1.visuals[0]") ?? "", /changed needs at least one real changed line or file/);
});

test("honest explicit unavailability is accepted without inventing a picture, and still needs a concrete reason", () => {
  for (const text of ["No visual artifact exists for this one-line config change.", "브라우저를 실행할 수 없어 화면 캡처가 없습니다."]) {
    const sections: readonly ReportSection[] = [
      section([{ kind: "markdown", text, visualEvidence: "unavailable" }]),
      section([{ kind: "markdown", text: "What changed instead." }]),
    ];
    assert.equal(visualLeadProblem(sections), undefined);
    assert.equal(sections.flatMap((item) => item.visuals ?? []).filter((block) => block.kind === "picture").length, 0, "no picture is fabricated");
  }
  assert.match(visualLeadProblem([section([{ kind: "markdown", text: "없음", visualEvidence: "unavailable" }])]) ?? "", /at least 8 letters or digits/);
  assert.match(visualLeadProblem([section([{ kind: "markdown", text: "  ", visualEvidence: "unavailable" }])]) ?? "", /at least 8 letters or digits/);
});

test("the table parser reads a GFM pipe table and ignores fences and prose with one pipe", () => {
  assert.equal(hasMarkdownTable("| a | b |\n| --- | --- |\n| 1 | 2 |"), true);
  assert.equal(hasMarkdownTable("| a | b |\n| --- | --- |\n\nno row"), false);
  assert.equal(hasMarkdownTable("prose | with a pipe\nnot a table"), false);
  assert.equal(hasMarkdownTable("```md\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```"), false, "a table inside a code fence is not a rendered table");
});

// The visual-first completion contract: a new completion Report leads with meaningful visual evidence, or declares
// honest unavailability; the structural parsers read Core's own completion markdown without language-specific rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportBlock, ReportCompletion } from "@pivot/extension-api";
import { CoreError } from "../src/errors.ts";
import { completionBlocks } from "../src/completion.ts";
import { checkReportBody } from "../src/report-surface.ts";
import { comparisonOf, dedupeObservationEvidence, hasMarkdownTable, observationOf, prepareReportVisual, visualLeadProblem } from "../src/report-visual.ts";

const invalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";
const body = (value: unknown): readonly ReportBlock[] => checkReportBody(value);
const leadOf = (block: ReportBlock | undefined): unknown => (block as { readonly lead?: unknown } | undefined)?.lead;
const code = { kind: "picture", picture: { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "pass", values: [178, 181] }] } } as const;

test("plain and legacy Reports without completion are never changed by the visual-first contract", () => {
  const legacy = { state: "ready", text: "legacy", body: body([{ kind: "markdown", text: "Only prose." }]) };
  assert.equal(prepareReportVisual(legacy), legacy, "no completion keeps the object and body as they were");
  assert.equal(visualLeadProblem(legacy.body)?.includes("markdown without a table"), true, "the helper judges a body only when a completion caller asks");
});

test("a completion Report without a visual lead is refused before any write, naming both ways to satisfy it", () => {
  for (const omitted of [undefined, []]) {
    assert.throws(
      () => prepareReportVisual({ completion: {}, body: omitted }),
      (error: unknown) => {
        assert.ok(invalid(error));
        assert.match((error as Error).message, /body is required and must lead with meaningful visual evidence/);
        assert.match((error as Error).message, /\{kind:"picture", picture\}/);
        assert.match((error as Error).message, /visualEvidence:"unavailable"/);
        return true;
      },
    );
  }
  const prose = body([{ kind: "markdown", text: "The build passes." }]);
  assert.throws(() => prepareReportVisual({ completion: {}, body: prose }), /markdown without a table/);
  const display = body([{ kind: "next", question: "Ship?", options: [{ key: "a", label: "Ship", result: "merges" }, { key: "b", label: "Hold", result: "waits" }] }]);
  assert.throws(() => prepareReportVisual({ completion: {}, body: display }), /display-only or not evidence/);
  assert.throws(() => prepareReportVisual({ state: "failed", completion: {}, body: [] }), /body is required/);
  assert.throws(() => prepareReportVisual({ state: "dropped", completion: {}, body: prose }), /markdown without a table/);
});

test("a meaningful picture lead passes, keeps its content, and marks authored blocks without a lead marker", () => {
  const lead = body([code, { kind: "markdown", text: "What it shows." }]);
  const input = { completion: {}, body: lead };
  const prepared = prepareReportVisual(input);
  assert.deepEqual(prepared.body?.map((block) => ({ kind: block.kind, authored: (block as { authored?: boolean }).authored })), [
    { kind: "picture", authored: true },
    { kind: "markdown", authored: true },
  ]);
  assert.equal(leadOf(prepared.body?.[0]), undefined, "the picture lead needs no lead marker");
  assert.equal((lead[0] as { authored?: boolean }).authored, undefined, "the caller's body is not mutated");
  assert.equal(visualLeadProblem(lead), undefined);
});

test("blank text pictures, one-value charts and empty sequences are not meaningful evidence", () => {
  assert.throws(() => prepareReportVisual({ completion: {}, body: body([{ kind: "picture", picture: { type: "code", lines: ["  "] } }]) }), /blank lines/);
  assert.throws(() => prepareReportVisual({ completion: {}, body: body([{ kind: "picture", picture: { type: "tree", lines: [""] } }]) }), /blank lines/);
  assert.throws(
    () => prepareReportVisual({ completion: {}, body: body([{ kind: "picture", picture: { type: "chart", variant: "line", categories: ["only"], series: [{ name: "n", values: [1] }] } }]) }),
    /at least two categories/,
  );
  assert.throws(
    () => prepareReportVisual({ completion: {}, body: body([{ kind: "picture", picture: { type: "sequence", actors: ["a", "b"], messages: [{ from: "a", to: "b", label: " " }] } }]) }),
    /labelled message/,
  );
  const scatter = body([{ kind: "picture", picture: { type: "chart", variant: "scatter", series: [{ name: "s", points: [{ x: 1, y: 2 }, { x: 2, y: 3 }] }] } }]);
  assert.equal(visualLeadProblem(scatter), undefined);
  const file = body([{ kind: "picture", picture: { type: "file", path: "shots/after-1440.png", kind: "image" } }]);
  assert.equal(visualLeadProblem(file), undefined);
  const sequence = body([{ kind: "picture", picture: { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] } }]);
  assert.equal(visualLeadProblem(sequence), undefined);
});

test("focused changed, observed commands and a Markdown table can lead, and are marked for lowering", () => {
  const cases: readonly unknown[] = [
    [{ kind: "changed", lines: ["+ validated the empty archive"], files: ["src/archive.ts"] }],
    [{ kind: "commands", items: [{ command: "pnpm test", output: ["1932 pass"] }] }],
    [{ kind: "markdown", text: "| Design | Burst | Result |\n| --- | --- | --- |\n| Queue | 24 | Prefer |\n| Direct | 12 | Slower |" }],
  ];
  for (const raw of cases) {
    const original = body(raw);
    const prepared = prepareReportVisual({ completion: {}, body: original });
    assert.equal(leadOf(prepared.body?.[0]), true, `${original[0]?.kind} gets the lead marker`);
    assert.equal(prepared.body?.[1], undefined, "no extra block is inserted");
    assert.equal((original[0] as { lead?: boolean }).lead, undefined, "the caller's body is not mutated");
    assert.equal(prepareReportVisual(prepared).body, prepared.body, "preparing twice is idempotent");
    assert.doesNotThrow(() => checkReportBody(prepared.body));
  }
  assert.throws(() => prepareReportVisual({ completion: {}, body: body([{ kind: "commands", items: [{ command: "pnpm test", output: [] }] }]) }), /observed output line/);
  assert.throws(() => prepareReportVisual({ completion: {}, body: body([{ kind: "changed", lines: [], files: ["   "] }]) }), /real changed line or file/);
});

test("honest explicit unavailability is accepted without inventing a picture, and still needs a concrete reason", () => {
  for (const text of ["No visual artifact exists for this one-line config change.", "브라우저를 실행할 수 없어 화면 캡처가 없습니다."]) {
    const original = body([{ kind: "markdown", text, visualEvidence: "unavailable" }, { kind: "markdown", text: "What changed instead." }]);
    const prepared = prepareReportVisual({ completion: {}, body: original });
    const first = prepared.body?.[0] as { readonly kind?: string; readonly visualEvidence?: string; readonly text?: string; readonly lead?: boolean } | undefined;
    assert.equal(first?.kind, "markdown");
    assert.equal(first?.visualEvidence, "unavailable");
    assert.equal(first?.text, text, "the reason is preserved verbatim");
    assert.equal(prepared.body?.filter((block) => block.kind === "picture").length, 0, "no picture is fabricated");
    assert.equal(first?.lead, true, "the explicit note is lowered after the conclusion");
  }
  assert.throws(() => prepareReportVisual({ completion: {}, body: body([{ kind: "markdown", text: "없음", visualEvidence: "unavailable" }]) }), /at least 8 letters or digits/);
  assert.throws(() => prepareReportVisual({ completion: {}, body: body([{ kind: "markdown", text: "  ", visualEvidence: "unavailable" }]) }), /at least 8 letters or digits/);
});

test("the parsers read completionBlocks' literal preview and observation structure, with or without emphasis markers", () => {
  const completion: ReportCompletion = {
    version: "completion/1", kind: "implementation", issue: "보고 원문이 전달되지 않습니다.", cause: "카드에 요약만 들어갔습니다.",
    observations: [{ claim: "전체 본문이 한 번 도착했습니다.", source: "messenger.sent", output: "messages=1, body=true" }],
    preview: { before: "본문 누락", after: "본문 전체 표시", mode: "observed" },
    decision: "추가 승인은 필요하지 않습니다.", limits: "실제 채널 발송은 검증하지 않았습니다.",
  };
  const blocks = completionBlocks(completion, true).filter((block) => block.kind === "markdown");
  const comparison = blocks.map((block) => (block.kind === "markdown" ? comparisonOf(block.text) : undefined)).find((value) => value !== undefined);
  assert.deepEqual(comparison, { beforeLabel: "기존", before: "본문 누락", afterLabel: "적용 후 · 실측", after: "본문 전체 표시" });
  const observation = blocks.map((block) => (block.kind === "markdown" ? observationOf(block.text) : undefined)).find((value) => value !== undefined);
  assert.deepEqual(observation, { claim: "전체 본문이 한 번 도착했습니다.", raw: "messenger.sent\nmessages=1, body=true" });
  // The merged emphasis system prefixes an observation with its level marker; the same observation still parses.
  assert.deepEqual(observationOf("{{ok:Observed|}} **전체 본문이 한 번 도착했습니다.**\n\n```text\nmessenger.sent\nmessages=1, body=true\n```"), {
    claim: "전체 본문이 한 번 도착했습니다.",
    raw: "messenger.sent\nmessages=1, body=true",
  });
  // Ordinary prose, a single fenced code block, and authored tables are not observations or comparisons.
  assert.equal(observationOf("**Claim**\n\n```text\nraw\n```\n\nfollow-up"), undefined);
  assert.equal(comparisonOf("**Before**\n\n```text\na\n```"), undefined);
  assert.equal(hasMarkdownTable("| a | b |\n| --- | --- |\n| 1 | 2 |"), true);
  assert.equal(hasMarkdownTable("| a | b |\n| --- | --- |\n\nno row"), false);
  assert.equal(hasMarkdownTable("prose | with a pipe\nnot a table"), false);
  assert.equal(hasMarkdownTable("```md\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```"), false, "a table inside a code fence is not a rendered table");
});

test("exact duplicate observation evidence is removed only as a standalone unit, never from annotated evidence", () => {
  const raw = "node --test test/report-visual.test.ts\n12 pass 0 fail";
  assert.equal(dedupeObservationEvidence(`${raw}\n\npnpm run check:static\n1 exit 0`, [raw]), "pnpm run check:static\n1 exit 0");
  assert.equal(dedupeObservationEvidence(`prefix\n\n${raw}\n\nsuffix`, [raw]), "prefix\n\nsuffix");
  assert.equal(dedupeObservationEvidence(`prefix\n\n${raw}`, [raw]), "prefix");
  assert.equal(dedupeObservationEvidence(raw, [raw]), null, "only duplicated observation evidence leaves no empty fold");
  assert.equal(dedupeObservationEvidence(`annotated: ${raw}`, [raw]), `annotated: ${raw}`, "a quoted substring is not a standalone unit");
  assert.equal(dedupeObservationEvidence(`note\n${raw}\n\nother`, [raw]), `note\n${raw}\n\nother`, "a unit that starts with prose keeps its lines");
  assert.equal(dedupeObservationEvidence("supplemental\n\nline two", [raw]), "supplemental\n\nline two", "unrelated evidence stays byte for byte");
  assert.equal(dedupeObservationEvidence(null, [raw]), null);
});

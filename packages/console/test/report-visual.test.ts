// Visual-first Report blocks in the page's renderer: the completion preview and observations draw as compact folded
// components, long changes and command output start folded with verbatim content one disclosure away, and an explicit
// unavailable note never draws a picture.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { checkReportBody, lowerReportSurface } from "@pivot/core/testing";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import { closeLoader, load, mount, tagged, walk } from "./tree.ts";

const part = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
after(closeLoader);

const chart = { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "fps", values: [30, 60] }] } as const;
const preview = "**기존**\n\n```text\n30 fps\n```\n\n**적용 후 · 실측**\n\n```text\n60 fps\n```";
const observation = "**측정값이 두 배가 되었습니다.**\n\n```text\nbench-tool\nmeasured-output-unique\n```";
const longLines = Array.from({ length: 10 }, (_, index) => `+ changed line ${index + 1}`);

function render(body: Parameters<typeof checkReportBody>[0], evidence: string | null = null, text = "결론입니다.") {
  const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text, evidence, body: checkReportBody(body), parts: undefined, picture: undefined });
  return mount(createElement(part.ReportSurface, { messages: surface.messages, markdownKey: "test" }));
}

test("completion preview, observation, commands and long changes render compactly with folded verbatim detail", async () => {
  const root = await render([
    { kind: "picture", picture: chart, authored: true },
    { kind: "markdown", text: preview },
    { kind: "markdown", text: observation },
    { kind: "markdown", text: "What the measurement means.", authored: true },
    { kind: "commands", items: [{ command: "pnpm bench", output: ["measured-output-unique", "60 fps"] }], authored: true },
    { kind: "changed", lines: longLines, files: ["src/loop.ts", "src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"], authored: true },
  ], "bench-tool\nmeasured-output-unique\n\nsupplemental evidence line");

  const text = root.textContent;
  assert.match(text, /결론입니다/);
  assert.ok(text.indexOf("결론입니다") < text.indexOf("30 fps"), "the visual lead comes before the comparison");
  assert.equal(tagged(root, "report-picture").length, 1, "the chart picture still draws");
  const comparison = tagged(root, "report-comparison")[0];
  assert.ok(comparison !== undefined);
  for (const value of ["기존", "30 fps", "적용 후 · 실측", "60 fps"]) assert.match(comparison.textContent, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const observationNode = tagged(root, "report-observation")[0];
  assert.ok(observationNode !== undefined);
  assert.match(observationNode.textContent, /측정값이 두 배가 되었습니다/);
  const observationFold = walk(observationNode).find((node) => node.tagName === "details");
  assert.ok(observationFold !== undefined && observationFold.open === false, "the raw observation starts collapsed");
  assert.match(observationFold.textContent, /bench-tool\nmeasured-output-unique/, "the verbatim observation is still in its fold");

  const commandFold = walk(root).find((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "command");
  assert.ok(commandFold !== undefined && commandFold.open === false, "command output starts collapsed");
  assert.match(commandFold.textContent, /\$ pnpm bench/);
  assert.match(commandFold.textContent, /measured-output-unique/);
  const changeFold = walk(root).find((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "changed");
  assert.ok(changeFold !== undefined && changeFold.open === false, "a long change starts collapsed");
  assert.match(changeFold.textContent, /changed line 10/);
  assert.match(changeFold.textContent, /src\/d\.ts/);

  const evidence = tagged(root, "report-evidence")[0];
  assert.ok(evidence !== undefined);
  assert.match(evidence.textContent, /supplemental evidence line/);
  assert.doesNotMatch(evidence.textContent, /measured-output-unique/, "the observation's duplicate raw is not repeated in the evidence fold");
  assert.doesNotMatch(text, /구조화된 부분을 표시할 수 없습니다/);
});

test("short changes stay visible and an observation-only report has no empty evidence fold", async () => {
  const root = await render([
    { kind: "changed", lines: ["+ one line"], files: ["src/one.ts"], authored: true },
    { kind: "markdown", text: observation },
  ], "bench-tool\nmeasured-output-unique");
  assert.equal(walk(root).some((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "changed"), false, "a short change is not folded");
  assert.match(root.textContent, /one line/);
  assert.equal(tagged(root, "report-evidence").length, 0, "all evidence folded in the body leaves no duplicate evidence fold");
  assert.equal(tagged(root, "report-observation").length, 1);
});

test("explicit unavailable evidence shows an honest note and no picture", async () => {
  const reason = "브라우저를 실행할 수 없는 환경이라 캡처가 없습니다.";
  const root = await render([
    { kind: "markdown", text: reason, visualEvidence: "unavailable", lead: true, authored: true },
    { kind: "markdown", text: "설정 한 줄만 바뀌었습니다.", authored: true },
  ]);
  const note = tagged(root, "report-unavailable")[0];
  assert.ok(note !== undefined, "the unavailable note is drawn");
  assert.equal(note.getAttribute("role"), "note");
  assert.match(note.textContent, /시각 자료 없음/);
  assert.match(note.textContent, new RegExp(reason));
  assert.equal(tagged(root, "report-picture").length, 0, "no picture is fabricated for honest unavailability");
});

test("an observation keeps its claim visible even when raw detail is collapsed, and summaries are named controls", async () => {
  const root = await render([{ kind: "markdown", text: "Authored detail.", authored: true }, { kind: "markdown", text: observation }], null);
  const observationNode = tagged(root, "report-observation")[0];
  assert.ok(observationNode !== undefined);
  const summary = walk(observationNode).find((node) => node.tagName === "summary");
  assert.ok(summary?.textContent.includes("관찰 원문 보기"));
  const claim = walk(observationNode).find((node) => node.tagName === "strong");
  assert.equal(claim?.textContent, "측정값이 두 배가 되었습니다.");
});

test("a plain Report with observation-shaped Markdown keeps its evidence verbatim and draws no observation fold", async () => {
  const plainText = "**Bench output**\n\n```text\npnpm bench\n30 -> 60 fps\n```";
  const evidence = "Context line\n\npnpm bench\n30 -> 60 fps\n\nTrailing note";
  const root = await render([{ kind: "markdown", text: plainText }], evidence, "Plain report.");
  assert.equal(tagged(root, "report-observation").length, 0, "no generated observation is inferred from a plain Report");
  const evidenceFold = tagged(root, "report-evidence")[0];
  assert.ok(evidenceFold !== undefined);
  assert.match(evidenceFold.textContent, /Context line\n\npnpm bench\n30 -> 60 fps\n\nTrailing note/, "the evidence keeps the quoted lines verbatim");
});

// Section Reports in the page's renderer: each section draws its title, its summary and its visuals in order, its proof
// folds with verbatim content one disclosure away, long changes and command output start folded, and an explicit
// unavailable note never draws a picture.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { checkReportBody, lowerReportSurface } from "@pivot/core/testing";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import { closeLoader, draw, load, tagged, walk } from "./tree.ts";

const part = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
after(closeLoader);

const chart = { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "fps", values: [30, 60] }] } as const;
const longLines = Array.from({ length: 10 }, (_, index) => `+ changed line ${index + 1}`);

function render(body: Parameters<typeof checkReportBody>[0], evidence: string | null = null, text = "결론입니다.") {
  const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text, evidence, body: checkReportBody(body), parts: undefined, picture: undefined });
  return draw(createElement(part.ReportSurface, { messages: surface.messages, markdownKey: "test" }));
}

const section = (over: Record<string, unknown> = {}) => ({
  title: "처리량",
  summary: "이 그래프는 처리량이 두 배가 되었음을 보여 줍니다.",
  visuals: [{ kind: "picture" as const, picture: chart }],
  ...over,
});

test("a section body draws each title, summary and visual in the writer's order with its proof folded", () => {
  const root = render([
    section({ visuals: [{ kind: "picture", picture: chart }, { kind: "markdown", text: "What the measurement means." }] }),
    {
      title: "검증",
      summary: "명령 하나가 통과했고 그 출력을 근거로 접어 두었습니다.",
      visuals: [{ kind: "commands", items: [{ command: "pnpm bench", output: ["measured-output-unique", "60 fps"] }] }],
      proof: { kind: "markdown", text: "bench-tool: measured-output-unique" },
    },
    {
      title: "바뀐 것",
      summary: "파일 다섯 개에 열 줄이 바뀌어서 이 블록을 접어 둡니다.",
      visuals: [{ kind: "changed", lines: longLines, files: ["src/loop.ts", "src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"] }],
    },
  ], "supplemental evidence line");

  const text = root.textContent;
  assert.match(text, /결론입니다/);
  assert.ok(text.indexOf("결론입니다") < text.indexOf("처리량"), "the lead comes before the first section");
  assert.ok(text.indexOf("처리량") < text.indexOf("이 그래프는 처리량이 두 배가 되었음을"), "a section's title comes before its summary");
  assert.ok(text.indexOf("이 그래프는 처리량이 두 배가 되었음을") < text.indexOf("What the measurement means."), "the summary comes before its visuals");
  assert.ok(text.indexOf("What the measurement means.") < text.indexOf("검증"), "sections keep the writer's order");
  assert.equal(tagged(root, "report-section").length, 3, "one numbered section per body section");
  assert.equal(tagged(root, "report-picture").length, 1, "the chart picture still draws");

  const commandFold = walk(root).find((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "command");
  assert.ok(commandFold !== undefined && commandFold.open === false, "command output starts collapsed");
  assert.match(commandFold.textContent, /\$ pnpm bench/);
  assert.match(commandFold.textContent, /measured-output-unique/);
  const proofFold = walk(root).find((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "proof");
  assert.ok(proofFold !== undefined && proofFold.open === false, "the section's proof starts folded");
  assert.match(proofFold.textContent, /근거/);
  assert.match(proofFold.textContent, /bench-tool: measured-output-unique/);
  const changeFold = walk(root).find((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "changed");
  assert.ok(changeFold !== undefined && changeFold.open === false, "a long change starts collapsed");
  assert.match(changeFold.textContent, /changed line 10/);
  assert.match(changeFold.textContent, /src\/d\.ts/);

  const evidence = tagged(root, "report-evidence")[0];
  assert.ok(evidence !== undefined, "the writer's evidence folds last");
  assert.match(evidence.textContent, /supplemental evidence line/);
  assert.doesNotMatch(text, /구조화된 부분을 표시할 수 없습니다/);
});

test("short changes stay visible and a section body with no evidence has no empty evidence fold", () => {
  const root = render([
    section({ title: "바뀐 것", summary: "파일 하나에 한 줄만 바뀌어 접지 않고 보여 줍니다.", visuals: [{ kind: "changed", lines: ["+ one line"], files: ["src/one.ts"] }] }),
  ]);
  assert.equal(walk(root).some((node) => node.tagName === "details" && node.getAttribute("data-report-fold") === "changed"), false, "a short change is not folded");
  assert.match(root.textContent, /one line/);
  assert.equal(tagged(root, "report-evidence").length, 0);
});

test("explicit unavailable evidence shows an honest note and no picture", () => {
  const reason = "브라우저를 실행할 수 없는 환경이라 캡처가 없습니다.";
  const root = render([
    { title: "변경", summary: "설정 한 줄만 바뀌어 그려 볼 화면이 없다는 것을 이 절에 적었습니다.", visuals: [{ kind: "markdown", text: reason, visualEvidence: "unavailable" }] },
    { title: "다음", summary: "설정 한 줄만 바뀌었고 추가 승인은 필요하지 않습니다." },
  ]);
  const note = tagged(root, "report-unavailable")[0];
  assert.ok(note !== undefined, "the unavailable note is drawn");
  assert.equal(note.getAttribute("role"), "note");
  assert.match(note.textContent, /시각 자료 없음/);
  assert.match(note.textContent, new RegExp(reason));
  assert.equal(tagged(root, "report-picture").length, 0, "no picture is fabricated for honest unavailability");
});

test("a section whose summary carries emphasis markers draws the badges inside its summary", () => {
  const root = render([
    section({
      title: "남은 것",
      summary: "{{attention:미검증|검증 범위}} 실제 채널 발송은 검증하지 않았습니다.\n\n{{attention:결정 필요|다음 판단}} 추가 승인은 필요하지 않습니다.",
      visuals: [{ kind: "markdown", text: "| 확인 | 결과 |\n| --- | --- |\n| 채널 | 미검증 |" }],
    }),
  ]);
  const summary = tagged(root, "report-section")[0];
  assert.ok(summary !== undefined);
  assert.match(summary.textContent ?? "", /실제 채널 발송은 검증하지 않았습니다/);
  assert.doesNotMatch(summary.textContent ?? "", /\{\{attention:/, "markers are drawn, not printed");
});

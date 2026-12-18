// The Report macro: the lead and every part the core lowered in #165's order, the display-only next choices, and the
// whole-surface fallback when a component or a path is outside the report catalog.
import assert from "node:assert/strict";
import { reportOf } from "@pivot/core";
import { createElement } from "react";
import { after, test } from "node:test";
import type { SurfaceComponent, SurfaceMessage, SurfaceValue } from "@pivot/a2ui";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import { closeLoader, load, mount, tagged, walk } from "./tree.ts";

const part = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
after(closeLoader);

const surface = (components: readonly SurfaceComponent[], content: SurfaceValue, surfaceId = "report:T1:1"): SurfaceMessage[] => [
  { version: "1.0", createSurface: { surfaceId, catalogId: "https://example.org/pivot/catalogs/report/v1" } },
  { version: "1.0", updateComponents: { surfaceId, components: [...components] } },
  { version: "1.0", updateDataModel: { surfaceId, path: "/", value: { content } } },
];

const full = surface(
  [
    { id: "root", component: "Report", children: ["lead", "how", "changed", "picture", "commands", "evidence", "next", "differences"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "how", component: "How", text: { "@path": "/content/how" } },
    { id: "changed", component: "Changed", lines: { "@path": "/content/changed/lines" }, files: { "@path": "/content/changed/files" } },
    { id: "picture", component: "Picture", picture: { "@path": "/content/picture" } },
    { id: "commands", component: "Commands", items: { "@path": "/content/commands" } },
    { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
    { id: "next", component: "Next", question: { "@path": "/content/next/question" }, options: { "@path": "/content/next/options" } },
    { id: "differences", component: "Differences", text: { "@path": "/content/differences" } },
  ],
  {
    lead: "The build passes.",
    how: "Rebuilt the wrapper.",
    changed: { lines: ["+ added.ts", "- removed.ts"], files: ["added.ts", "removed.ts"] },
    picture: { type: "table", columns: ["step", "result"], rows: [["build", "pass"]] },
    commands: [{ command: "pnpm run check", output: ["2065 pass"] }],
    evidence: "the whole test log",
    next: {
      question: "Ship it?",
      options: [
        { label: "Ship", result: "merges after review", recommended: true, preview: { type: "tree", lines: ["preview line"] } },
        { label: "Hold", result: "waits" },
      ],
    },
    differences: "None.",
  },
);

const render = (messages: SurfaceMessage[] | undefined) =>
  mount(createElement(part.ReportSurface, { messages, text: "fallback summary", evidence: "fallback evidence" }));

// A body's surface says the order itself: prose and pictures are siblings of the root in the order the Executor sent them.
const bodySurface = surface(
  [
    { id: "root", component: "Report", children: ["lead", "block-0", "block-1", "block-2", "block-3", "evidence"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "block-0", component: "Prose", text: { "@path": "/content/blocks/0/text" } },
    { id: "block-1", component: "Picture", picture: { "@path": "/content/blocks/1/picture" } },
    { id: "block-2", component: "Prose", text: { "@path": "/content/blocks/2/text" } },
    { id: "block-3", component: "Picture", picture: { "@path": "/content/blocks/3/picture" } },
    { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
  ],
  {
    lead: "The build passes.",
    blocks: [
      { kind: "markdown", text: "The first claim." },
      { kind: "picture", picture: { type: "code", lines: ["$ first", "1 pass"] } },
      { kind: "markdown", text: "What the picture shows, with **weight**." },
      { kind: "picture", picture: { type: "tree", lines: ["+ second.ts"] } },
    ],
    evidence: "the whole test log",
  },
);

test("a body surface draws its prose and every picture in the stored order", async () => {
  const root = await render(bodySurface);
  const text = root.textContent;
  for (const part of ["The build passes.", "The first claim.", "$ first", "What the picture shows", "second.ts", "the whole test log"]) assert.match(text, new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.ok(text.indexOf("The first claim.") < text.indexOf("$ first"), "prose before the picture it introduces");
  assert.ok(text.indexOf("What the picture shows") < text.indexOf("second.ts"), "a second prose block follows the first picture");
  assert.equal(tagged(root, "report-picture").length, 2, "two pictures in one Report body");
  assert.equal(tagged(root, "picture-line").length, 3, "the code picture's two lines and the tree's one");
  assert.ok(walk(root).some((node) => node.tagName === "strong" && node.textContent === "weight"), "a prose block is Markdown");
  assert.equal(tagged(root, "report-section").length, 0, "prose is not forced into a numbered section");
});

test("a surface draws the lead and every part in the stored order", async () => {
  const root = await render(full);
  for (const text of ["The build passes.", "Rebuilt the wrapper.", "added.ts", "removed.ts", "2065 pass", "the whole test log", "Ship it?", "Ship", "Hold", "None."]) {
    assert.match(root.textContent, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.equal(tagged(root, "tablewrap").length, 1, "the picture keeps its table scroller");
  assert.match(root.textContent, /preview line/, "an option's preview picture is drawn inside its card");
  assert.equal(tagged(root, "picture-line").length, 4, "two changed lines, the command's folded output, and the preview line");
  assert.equal(tagged(root, "report-fold").length, 1, "command output starts folded");
});

test("a surface with an unknown component falls back to the whole summary", async () => {
  const unknown = surface(
    [
      { id: "root", component: "Report", children: ["lead", "mystery"] },
      { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
      { id: "mystery", component: "Mystery", text: "not in this catalog" },
    ],
    { lead: "The build passes." },
  );
  const root = await render(unknown);
  assert.match(root.textContent, /fallback summary/);
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
  assert.doesNotMatch(root.textContent, /The build passes\./, "the broken surface is not half-drawn");
});

test("a fallback with no plain copy reads the lead and evidence the surface binds", async () => {
  const unknown = surface(
    [
      { id: "root", component: "Report", children: ["lead", "mystery"] },
      { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
      { id: "mystery", component: "Mystery", text: "not in this catalog" },
    ],
    { lead: "The build passes.", evidence: "the whole test log" },
  );
  const root = await mount(createElement(part.ReportSurface, { messages: unknown }));
  assert.match(root.textContent, /The build passes\./);
  assert.match(root.textContent, /the whole test log/);
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
});

test("a surface with a dangling binding falls back whole", async () => {
  const dangling = surface(
    [
      { id: "root", component: "Report", children: ["lead", "how"] },
      { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
      { id: "how", component: "How", text: { "@path": "/content/missing" } },
    ],
    { lead: "The build passes." },
  );
  const root = await render(dangling);
  assert.match(root.textContent, /fallback summary/);
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
});

test("a fallback leaves one trace naming the surface id, the catalog and the reason", async () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...parts: unknown[]) => {
    warnings.push(parts.map((part) => String(part)).join(" "));
  };
  try {
    const broken = surface(
      [
        { id: "root", component: "Report", children: ["lead", "ghost"] },
        { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
        { id: "ghost", component: "Ghost", text: "not in this catalog" },
      ],
      { lead: "The build passes." },
      "report:T3:1",
    );
    assert.match((await render(broken)).textContent, /구조화된 부분을 표시할 수 없습니다/);
    await render(broken);
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1, "one trace per surface and reason, however often the row redraws");
  assert.match(warnings[0] ?? "", /surface=report:T3:1/);
  assert.match(warnings[0] ?? "", /catalog=https:\/\/example\.org\/pivot\/catalogs\/report\/v1/);
  assert.match(warnings[0] ?? "", /reason=invalid/);
});

test("a stored surface the core refused is traced with its id and the Report that fell back", async () => {
  // The real read boundary: the core refuses the stored surface and serves only its id and reason.
  const refused = {
    messages: [
      { version: "1.0", createSurface: { surfaceId: "report:T2:9", catalogId: "https://example.org/pivot/catalogs/report/v1" } },
      { version: "1.0", updateComponents: { surfaceId: "report:T2:9", components: [{ id: "root", component: "Mystery" }] } },
      { version: "1.0", updateDataModel: { surfaceId: "report:T2:9", path: "/", value: { content: {} } } },
    ],
  };
  const served = reportOf({ ticketId: "T2", state: "ready", text: "fallback summary", evidence: "fallback evidence", seq: 9, at: 1, surface: refused }).report;
  const messages = served?.surface?.messages;
  assert.equal(served?.surface, undefined, "the refused payload never reaches the page");
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...parts: unknown[]) => {
    warnings.push(parts.map((part) => String(part)).join(" "));
  };
  try {
    const root = await mount(createElement(part.ReportSurface, { messages, unreadable: served?.surfaceUnreadable, traceKey: "9.1", text: served?.text ?? "", evidence: served?.evidence }));
    assert.match(root.textContent, /fallback summary/);
    assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /surface=report:T2:9/);
  assert.match(warnings[0] ?? "", /reason=invalid/);
  assert.match(warnings[0] ?? "", /report=9\.1/);
});

test("a legacy Report's old picture form draws the unreadable note, not an empty picture", async () => {
  const served = reportOf({ ticketId: "T2", state: "ready", text: "old picture summary", seq: 4, at: 1, picture: { type: "tree" } }).report;
  const root = await mount(createElement(part.ReportSurface, { messages: served?.surface?.messages, unreadable: served?.surfaceUnreadable, traceKey: "4", text: served?.text ?? "" }));
  assert.match(root.textContent, /old picture summary/);
  assert.match(root.textContent, /표시할 수 없는 그림입니다 \(tree\)/);
  assert.equal(tagged(root, "picture-line").length, 0, "the tree renderer did not run on a payload without lines");
});

test("a missing surface falls back to the summary and evidence with a note", async () => {
  const root = await render(undefined);
  assert.match(root.textContent, /fallback summary/);
  assert.match(root.textContent, /fallback evidence/);
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다/);
});

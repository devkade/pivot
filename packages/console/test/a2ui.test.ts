// The A2UI frame the page draws every surface with: the stored messages pass the same `@pivot/a2ui` gate the core read
// them with, and the surface model the processor builds is what the page draws. A surface the gate refuses has no
// model, so the frame draws its fallback whole.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { SURFACE_CATALOGS } from "@pivot/extension-api/surface";
import type { SurfaceComponent, SurfaceMessage, SurfaceValue } from "@pivot/a2ui";
import type * as A2uiModule from "../src/parts/a2ui.tsx";
import type * as InterviewModule from "../src/parts/interview.tsx";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import { closeLoader, load } from "./tree.ts";

const frame = await load<typeof A2uiModule>("parts/a2ui.tsx");
const report = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
const interview = await load<typeof InterviewModule>("parts/interview.tsx");
after(closeLoader);

const surface = (components: readonly SurfaceComponent[], content: SurfaceValue, catalogId: string = SURFACE_CATALOGS.report): SurfaceMessage[] => [
  { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId } },
  { version: "1.0", updateComponents: { surfaceId: "report:T1:1", components: [...components] } },
  { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content } } },
];

const bodySurface = surface(
  [
    { id: "root", component: "Report", children: ["lead", "block-0"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "block-0", component: "Prose", text: { "@path": "/content/blocks/0/text" } },
  ],
  { lead: "The build passes.", blocks: [{ kind: "markdown", text: "The first claim." }] },
);

test("a stored surface reads into the surface model, with its component ids in the UAX #31 form", () => {
  const reading = frame.readSurface(bodySurface, report.reportCatalog);
  assert.ok(reading.ok, "a surface the core accepts reads");
  assert.equal(reading.surfaceId, "report:T1:1");
  assert.equal(reading.catalogId, SURFACE_CATALOGS.report);
  const model = frame.surfaceModel(bodySurface, report.reportCatalog);
  assert.ok(model !== undefined);
  assert.deepEqual([...model.componentsModel.values].map((component) => component.id).sort(), ["block_0", "lead", "root"]);
  assert.equal(model.componentsModel.get("block_0")?.type, "Prose");
  assert.equal(model.dataModel.get("/content/blocks/0/text"), "The first claim.");
});

test("one reading is kept per stored message array and catalog", () => {
  const first = frame.readSurface(bodySurface, report.reportCatalog);
  const second = frame.readSurface(bodySurface, report.reportCatalog);
  assert.equal(first, second, "a row that redraws does not rebuild the model");
});

test("a surface of another catalog, an unknown component or a dangling binding has no model", () => {
  const asInterview = frame.readSurface(bodySurface, interview.interviewCatalog);
  assert.equal(asInterview.ok, false);
  assert.equal(frame.surfaceModel(bodySurface, interview.interviewCatalog), undefined);

  const unknown = surface(
    [
      { id: "root", component: "Report", children: ["lead", "mystery"] },
      { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
      { id: "mystery", component: "Mystery", text: "x" },
    ],
    { lead: "The build passes." },
  );
  assert.deepEqual(frame.readSurface(unknown, report.reportCatalog), { ok: false, reason: "invalid", surfaceId: "report:T1:1", catalogId: SURFACE_CATALOGS.report });

  const dangling = surface(
    [
      { id: "root", component: "Report", children: ["lead"] },
      { id: "lead", component: "Lead", text: { "@path": "/content/missing" } },
    ],
    { lead: "The build passes." },
  );
  assert.equal(frame.readSurface(dangling, report.reportCatalog).ok, false);
});

test("a missing or truncated surface is refused, and an interview surface names its questions by the id a Ticket holds", () => {
  assert.deepEqual(frame.readSurface(undefined, report.reportCatalog), { ok: false, reason: "messages", surfaceId: "unknown", catalogId: SURFACE_CATALOGS.report });
  assert.equal(frame.readSurface(bodySurface.slice(0, 2), report.reportCatalog).ok, false);

  const asked: SurfaceMessage[] = [
    { version: "1.0", createSurface: { surfaceId: "interview:T1:1", catalogId: SURFACE_CATALOGS.interview } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "interview:T1:1",
        components: [
          { id: "root", component: "Interview", children: ["q7.2", "submit"] },
          { id: "q7.2", component: "Question", questionId: "q7.2", kind: "text", text: { "@path": "/content/questions/q7.2/text" }, value: { "@path": "/draft/q7.2" }, state: { "@path": "/state/q7.2/state" }, blocking: true },
          { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
        ],
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: "interview:T1:1",
        path: "/",
        value: { content: { questions: { "q7.2": { text: "Ship it?" } } }, draft: { "q7.2": "" }, state: { "q7.2": { state: "open" }, canSubmit: false } },
      },
    },
  ];
  assert.deepEqual(interview.askedQuestions(asked), [{ id: "q7.2", text: "Ship it?", blocking: true }]);
  assert.deepEqual(interview.askedQuestions(undefined), [], "an unreadable surface asked nothing the page can name");
});

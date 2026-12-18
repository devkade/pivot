// Component ids from before the migration: the UAX #31 form a new build writes, and the normalization a stored surface
// is read with, which renames the ids and their `children` references and leaves every prop and data path alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidUax31Identifier, normalizeSurfaceIds, uax31ComponentId } from "../src/index.ts";

const messages = [
  { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: "https://example.org/pivot/catalogs/report/v1" } },
  {
    version: "1.0",
    updateComponents: {
      surfaceId: "report:T1:1",
      components: [
        { id: "root", component: "Report", children: ["lead", "block-0", "block-1"] },
        { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
        { id: "block-0", component: "Prose", text: { "@path": "/content/blocks/0/text" } },
        { id: "block-1", component: "Picture", picture: { "@path": "/content/blocks/1/picture" } },
      ],
    },
  },
  { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content: { lead: "Done." } } } },
] as const;

const componentsOf = (surface: readonly Record<string, unknown>[]) =>
  (surface[1] as { updateComponents: { components: readonly Record<string, unknown>[] } }).updateComponents.components;

test("a component id takes its UAX #31 form and keeps one that already has it", () => {
  assert.equal(uax31ComponentId("block-0"), "block_0");
  assert.equal(uax31ComponentId("q12.1"), "q12_1");
  assert.equal(uax31ComponentId("block_1"), "block_1");
  assert.equal(uax31ComponentId("7days"), "_7days");
  assert.ok(isValidUax31Identifier(uax31ComponentId("block-0")));
  assert.ok(isValidUax31Identifier(uax31ComponentId("q12.1")));
});

test("a stored surface is read with its component ids and children renamed, and nothing else touched", () => {
  const normalized = normalizeSurfaceIds(messages as never);
  const components = componentsOf(normalized as never);
  assert.deepEqual(components.map((component) => component.id), ["root", "lead", "block_0", "block_1"]);
  assert.deepEqual(components[0]?.children, ["lead", "block_0", "block_1"]);
  assert.deepEqual(components[2]?.text, { "@path": "/content/blocks/0/text" }, "the data path keeps the index it was written at");
  assert.equal(normalized[0], messages[0], "the create message is unchanged");
  assert.equal(normalized[2], messages[2], "the data model is unchanged");
});

test("a surface whose ids already comply comes back as it is, and normalizing twice changes nothing", () => {
  const once = normalizeSurfaceIds(messages as never);
  assert.equal(normalizeSurfaceIds(once), once);
  const conformant = [
    messages[0],
    { ...messages[1], updateComponents: { surfaceId: "report:T1:1", components: [{ id: "root", component: "Report", children: ["lead"] }, { id: "lead", component: "Lead", text: "x" }] } },
    messages[2],
  ];
  assert.equal(normalizeSurfaceIds(conformant as never), conformant);
});

test("a question id keeps its dots in the props while the component id is the UAX #31 form", () => {
  const interview = [
    { version: "1.0", createSurface: { surfaceId: "interview:T1:4", catalogId: "https://example.org/pivot/catalogs/interview/v1" } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "interview:T1:4",
        components: [
          { id: "root", component: "Interview", children: ["q12.1", "submit"] },
          { id: "q12.1", component: "Question", questionId: "q12.1", kind: "text", text: { "@path": "/content/questions/q12.1/text" } },
          { id: "submit", component: "Submit", label: "답변 보내기", enabled: false },
        ],
      },
    },
    { version: "1.0", updateDataModel: { surfaceId: "interview:T1:4", path: "/", value: { content: { questions: { "q12.1": { text: "Ship it?" } } } } } },
  ];
  const components = componentsOf(normalizeSurfaceIds(interview as never) as never);
  assert.deepEqual(components[0]?.children, ["q12_1", "submit"]);
  assert.equal(components[1]?.id, "q12_1");
  assert.equal(components[1]?.questionId, "q12.1", "the id a Ticket and the data model name stays the question's id");
});

test("a renamed id that would collide with a taken one is numbered", () => {
  const colliding = [
    messages[0],
    {
      ...messages[1],
      updateComponents: {
        surfaceId: "report:T1:1",
        components: [
          { id: "root", component: "Report", children: ["block-0", "block_0"] },
          { id: "block-0", component: "Prose", text: "a" },
          { id: "block_0", component: "Prose", text: "b" },
        ],
      },
    },
    messages[2],
  ];
  const components = componentsOf(normalizeSurfaceIds(colliding as never) as never);
  assert.deepEqual(components.map((component) => component.id), ["root", "block_0_2", "block_0"]);
  assert.deepEqual(components[0]?.children, ["block_0_2", "block_0"]);
});

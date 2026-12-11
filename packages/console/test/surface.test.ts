// The A2UI frame shared by every catalog: three messages, known component names, resolved bindings, and the whole
// surface dropped when any of that is outside what this page can draw.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { SurfaceComponent, SurfaceMessages, SurfaceValue } from "../src/state/types.ts";
import type * as SurfaceModule from "../src/parts/surface.tsx";
import { closeLoader, load } from "./tree.ts";

const part = await load<typeof SurfaceModule>("parts/surface.tsx");
after(closeLoader);

const CATALOG = "https://example.org/pivot/catalogs/report/v1";
const KNOWN = ["Report", "Lead", "How"];

const surface = (components: readonly SurfaceComponent[], content: SurfaceValue): SurfaceMessages => [
  { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: CATALOG } },
  { version: "1.0", updateComponents: { surfaceId: "report:T1:1", components } },
  { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content } } },
];

const full = surface(
  [
    { id: "root", component: "Report", children: ["lead", "how"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "how", component: "How", text: { "@path": "/content/how" } },
  ],
  { lead: "The build passes.", how: "Rebuilt the wrapper." },
);

test("a stored surface reads when its catalog, components, bindings and graph all hold", () => {
  const read = part.readSurface(full, CATALOG, KNOWN);
  assert.equal(read?.components.get("root")?.component, "Report");
  assert.equal(part.valueAt(read?.data ?? {}, "/content/lead"), "The build passes.");
});

test("an unknown component, a wrong catalog, a broken graph or a dangling binding drops the surface", () => {
  assert.equal(part.readSurface(surface([{ id: "root", component: "Mystery" }], {}), CATALOG, KNOWN), undefined);
  assert.equal(part.readSurface(full, "https://example.org/pivot/catalogs/interview/v1", KNOWN), undefined);
  const dangling = surface(
    [
      { id: "root", component: "Report", children: ["lead"] },
      { id: "lead", component: "Lead", text: { "@path": "/content/missing" } },
    ],
    { lead: "The build passes." },
  );
  assert.equal(part.readSurface(dangling, CATALOG, KNOWN), undefined);
  const missingChild = surface([{ id: "root", component: "Report", children: ["lead"] }], {});
  assert.equal(part.readSurface(missingChild, CATALOG, KNOWN), undefined);
  const cycle = surface(
    [
      { id: "root", component: "Report", children: ["lead"] },
      { id: "lead", component: "Lead", text: "x", children: ["root"] },
    ],
    {},
  );
  assert.equal(part.readSurface(cycle, CATALOG, KNOWN), undefined);
});

test("a data model the core would refuse drops the whole surface: a non-root path, a bare value or a cap", () => {
  const withModel = (path: string | undefined, value: SurfaceValue): SurfaceMessages => [
    { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: CATALOG } },
    { version: "1.0", updateComponents: { surfaceId: "report:T1:1", components: [{ id: "root", component: "Report", children: [] }] } },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path, value } },
  ];
  assert.equal(part.readSurface(withModel("/content", { content: {} }), CATALOG, KNOWN), undefined, "the core writes one pointer at the root");
  assert.equal(part.readSurface(withModel("/", "text"), CATALOG, KNOWN), undefined, "a data model that is not an object");
  const wide = Object.fromEntries(Array.from({ length: 2_001 }, (_, index) => [`n${index}`, index]));
  assert.equal(part.readSurface(withModel("/", { content: wide }), CATALOG, KNOWN), undefined, "more than 2,000 data nodes");
  assert.equal(part.readSurface(withModel("/", { content: { lead: "x".repeat(70_000) } }), CATALOG, KNOWN), undefined, "over 64 KiB");
});

test("a surface without its three messages or over the component limit drops whole", () => {
  assert.equal(part.readSurface(undefined, CATALOG, KNOWN), undefined);
  assert.equal(part.readSurface(full.slice(0, 2), CATALOG, KNOWN), undefined);
  const many: SurfaceComponent[] = [{ id: "root", component: "Report", children: Array.from({ length: 129 }, (_, index) => `c${index}`) }];
  for (let index = 0; index < 129; index++) many.push({ id: `c${index}`, component: "Lead", text: "x" });
  assert.equal(part.readSurface(surface(many, {}), CATALOG, KNOWN), undefined);
  const deep: SurfaceComponent[] = [{ id: "root", component: "Report", children: ["c0"] }];
  for (let index = 0; index < 9; index++) deep.push({ id: `c${index}`, component: "Lead", text: "x", children: [`c${index + 1}`] });
  deep.push({ id: "c9", component: "Lead", text: "x" });
  assert.equal(part.readSurface(surface(deep, {}), CATALOG, KNOWN), undefined);
});
